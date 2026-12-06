export const STORAGE_TIMEOUT_MS = 10_000;
/** Native requests that may be outstanding at once, including given-up ones. */
export const MAX_OUTSTANDING_REQUESTS = 16;
/** Given-up requests that, in total, stop every location that has one. */
export const MAX_STALLED_REQUESTS = 8;
/** Given-up requests one location may hold before its other files wait. */
export const MAX_STALLED_PER_LOCATION = 2;
const MAX_LATE_RESULTS = 64;

/**
 * A request that was not started, or was given up on, because its location
 * has not responded yet. It says nothing about whether the file is readable.
 */
export class StorageDeferredError extends Error {
  constructor(message = "This location hasn't responded yet. Bindars adds it when it does.") {
    super(message);
    this.name = "StorageDeferredError";
  }
}

export function isStorageDeferred(error: unknown): error is StorageDeferredError {
  return error instanceof StorageDeferredError;
}

type Settled = { ok: true; value: unknown } | { ok: false; reason: unknown };
interface Entry {
  result: Promise<unknown>;
  location: string;
  abandoned: boolean;
}

/**
 * Bounded native storage requests. A timeout releases the caller, but the OS
 * request can still be outstanding: it keeps its slot, later callers for the
 * same key share it instead of starting another, and its eventual result is
 * kept once for the next caller and announced through `onLate`.
 */
export class StorageRequests {
  private readonly pending = new Map<string, Entry>();
  private readonly late = new Map<string, Settled>();
  private waitingForSlot = false;

  constructor(
    private readonly onLate: () => void,
    private readonly timeoutMs = STORAGE_TIMEOUT_MS,
  ) {}

  /** True while a request for `key` is outstanding or its late result is unclaimed. */
  holds(key: string): boolean {
    return this.pending.has(key) || this.late.has(key);
  }

  request<T>(key: string, location: string, start: () => Promise<T>): Promise<T> {
    const late = this.late.get(key);
    if (late) {
      this.late.delete(key);
      return late.ok ? Promise.resolve(late.value as T) : Promise.reject(late.reason);
    }
    const existing = this.pending.get(key);
    if (existing) {
      return existing.abandoned
        ? Promise.reject(new StorageDeferredError())
        : (existing.result as Promise<T>);
    }
    let stalled = 0;
    let stalledHere = 0;
    for (const entry of this.pending.values()) {
      if (!entry.abandoned) continue;
      stalled++;
      if (entry.location === location) stalledHere++;
    }
    // Deferred, not failed. An unresponsive location holds a few slots and its
    // other files wait; a location that has answered every request is still
    // read after others stall, up to a hard ceiling on stuck OS requests.
    if (this.pending.size >= MAX_OUTSTANDING_REQUESTS) {
      this.waitingForSlot = true;
      return Promise.reject(new StorageDeferredError());
    }
    if (
      stalledHere >= MAX_STALLED_PER_LOCATION ||
      (stalledHere > 0 && stalled >= MAX_STALLED_REQUESTS)
    ) {
      return Promise.reject(new StorageDeferredError());
    }

    const entry: Entry = { location, abandoned: false, result: Promise.resolve() };
    let native: Promise<T>;
    try {
      native = start();
    } catch (error) {
      return Promise.reject(error);
    }
    entry.result = new Promise<T>((resolve, reject) => {
      let answered = false;
      const timer = setTimeout(() => {
        if (answered) return;
        entry.abandoned = true;
        reject(new StorageDeferredError());
      }, this.timeoutMs);
      const answer = () => { answered = true; clearTimeout(timer); };
      native.then(
        (value) => { answer(); resolve(value); },
        (reason) => { answer(); reject(reason); },
      );
    });
    // Callers that shared the result may all be gone by the time it settles.
    entry.result.catch(() => {});
    this.pending.set(key, entry);
    const settle = (outcome: Settled) => {
      if (this.pending.get(key) === entry) this.pending.delete(key);
      const wakeWaiting = this.waitingForSlot;
      this.waitingForSlot = false;
      if (!entry.abandoned) {
        if (wakeWaiting) this.onLate();
        return;
      }
      this.late.delete(key);
      this.late.set(key, outcome);
      for (const oldest of this.late.keys()) {
        if (this.late.size <= MAX_LATE_RESULTS) break;
        this.late.delete(oldest);
      }
      this.onLate();
    };
    native.then(
      (value) => settle({ ok: true, value }),
      (reason) => settle({ ok: false, reason }),
    );
    return entry.result as Promise<T>;
  }
}
