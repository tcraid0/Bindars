import type { RecentFile } from "../types";

export interface RecentRemovalRecovery {
  file: RecentFile;
  restore: () => void;
  dismiss: () => void;
}

/**
 * One inline removal notice: what was removed, a single untimed Undo, and a
 * way to put the notice away. Both actions hand focus to `onLeave` first,
 * because their own buttons disappear.
 */
export function RemovalNotice({ message, title, onUndo, onDismiss, onLeave, undoLabel, announce = true, className = "" }: {
  message: string;
  title?: string;
  onUndo: () => void;
  onDismiss: () => void;
  onLeave: () => void;
  /** Accessible name for Undo, naming what comes back. */
  undoLabel: string;
  announce?: boolean;
  className?: string;
}) {
  return (
    <div className={`navigation-help removal-notice flex items-start gap-2 ${className}`} role="status" aria-live={announce ? "polite" : "off"}>
      <p className="flex-1 min-w-0" title={title}>
        {message}{" "}
        <button type="button" aria-label={undoLabel} onClick={() => { onLeave(); onUndo(); }}>Undo</button>
      </p>
      <button type="button" aria-label="Dismiss" title="Dismiss"
        className="removal-notice-dismiss shrink-0 grid place-items-center size-6 rounded-control text-text-muted hover:text-text-primary hover:bg-bg-hover"
        onClick={() => { onLeave(); onDismiss(); }}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="m6 6 12 12M6 18 18 6" />
        </svg>
      </button>
    </div>
  );
}

/** Both Recent surfaces share one pending record owned by the history hook. */
export function RecentRemovalNotice({ recovery, onLeave, announce = true }: {
  recovery?: RecentRemovalRecovery | null;
  onLeave: () => void;
  announce?: boolean;
}) {
  if (!recovery) return null;
  const { file } = recovery;
  return (
    <RemovalNotice className="recent-removal-notice" message={`Removed ‘${file.name}’ from Recent.`} title={file.path}
      undoLabel={`Undo: add ‘${file.name}’ back to Recent`}
      onUndo={recovery.restore} onDismiss={recovery.dismiss} onLeave={onLeave} announce={announce} />
  );
}
