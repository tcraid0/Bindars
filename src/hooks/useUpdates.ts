import { useCallback, useEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { storeGet, storeSet } from "../lib/store";
import { detectShortcutPlatform } from "../lib/shortcut-labels";
import { useOneTimeHint } from "./useOneTimeHint";
import {
  ASKED_KEY,
  ASKED_LOCAL_KEY,
  AUTO_CHECK_KEY,
  LAUNCH_COUNT_KEY,
  RELEASES_URL,
  UPDATED_FROM_KEY,
  UPDATE_PROGRESS_EVENT,
  checkForUpdate,
  downloadPercent,
  downloadUpdate,
  installFailureMessage,
  shouldAskAboutUpdates,
} from "../lib/updates";
import type { UpdateCheck } from "../lib/updates";

type AvailableUpdate = Extract<UpdateCheck, { kind: "available" }>;

export type UpdatePhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | Extract<UpdateCheck, { kind: "up-to-date" }>
  | AvailableUpdate
  | { kind: "downloading"; current: string; version: string; percent: number | null }
  | { kind: "ready"; current: string; version: string };

/** Where a check was asked for: the Home line shows it in place, a menu check also toasts. */
export type UpdateReport = "inline" | "toast";

const IDLE: UpdatePhase = { kind: "idle" };
const AUTOMATIC_CHECK_DELAY_MS = 10_000;
// Native code allows one automatic check a day. Asking more often than that
// keeps a long-running session from drifting past a day between checks.
const AUTOMATIC_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
// A manual up-to-date answer shows on the Home line, then makes way again.
const UP_TO_DATE_NOTICE_MS = 4000;

const CHECK_PROBLEM = "Couldn't check for updates.";
const CHECK_FAILED_TOAST = "Couldn't check for updates. Try again later.";
const DOWNLOAD_FAILED_TOAST = "Couldn't download the update. Try again later.";
const downloadingMessage = (version: string) =>
  `Downloading Bindars ${version}. Restart to Update will appear in the toolbar when it’s ready.`;
const RESTART_BUSY_MESSAGE = "Bindars is finishing another file action. Try again in a moment.";

interface ProgressPayload {
  downloaded: number;
  total: number | null;
}

interface UseUpdatesArgs {
  requestRestartForUpdate: () => "accepted" | "busy";
  notify: (message: string, variant: "success" | "error" | "info") => () => void;
  /** The running version, so a finished update can greet itself. */
  currentVersion: string | null;
}

function isBusy(error: unknown): boolean {
  return (error as { kind?: string } | null)?.kind === "busy";
}

/** Update checks, downloads and restarts. macOS only; elsewhere it stays idle and silent. */
export function useUpdates(args: UseUpdatesArgs) {
  const macos = detectShortcutPlatform() === "macos";
  const [phase, setPhaseState] = useState<UpdatePhase>(IDLE);
  const [problem, setProblem] = useState<string | null>(null);
  const [autoCheck, setAutoCheckState] = useState(false);
  const [justUpdated, setJustUpdated] = useState<string | null>(null);
  const [previousLaunchCount, setPreviousLaunchCount] = useState<number | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const { visible: questionVisible, dismiss: dismissQuestion } = useOneTimeHint(ASKED_KEY, ASKED_LOCAL_KEY);

  // Callbacks decide from these refs, which change with the state rather than
  // on the next render, so two quick clicks cannot both start an operation.
  const phaseRef = useRef<UpdatePhase>(IDLE);
  const dismissRetryError = useRef<(() => void) | null>(null);
  const autoCheckRef = useRef(false);
  const autoCheckChangedRef = useRef(false);
  const restartingRef = useRef(false);
  const upToDateTimerRef = useRef<number | null>(null);
  const activeRef = useRef(false);
  const argsRef = useRef(args);
  argsRef.current = args;

  const setPhase = useCallback((next: UpdatePhase) => {
    // Retrying from Home, the toolbar or the menu supersedes the last failure.
    if (dismissRetryError.current && (next.kind === "checking" || next.kind === "downloading")) {
      dismissRetryError.current();
      dismissRetryError.current = null;
    }
    phaseRef.current = next;
    setPhaseState(next);
  }, []);
  const applyAutoCheck = useCallback((value: boolean) => {
    autoCheckRef.current = value;
    setAutoCheckState(value);
  }, []);

  useEffect(() => {
    activeRef.current = true;
    return () => { activeRef.current = false; };
  }, []);

  // A manual up-to-date answer is a brief note, not a resting state.
  const scheduleUpToDateDismissal = useCallback(() => {
    if (upToDateTimerRef.current !== null) window.clearTimeout(upToDateTimerRef.current);
    upToDateTimerRef.current = window.setTimeout(() => {
      upToDateTimerRef.current = null;
      if (activeRef.current && phaseRef.current.kind === "up-to-date") setPhase(IDLE);
    }, UP_TO_DATE_NOTICE_MS);
  }, [setPhase]);
  useEffect(() => () => {
    if (upToDateTimerRef.current !== null) window.clearTimeout(upToDateTimerRef.current);
  }, []);

  // Read the saved settings once and count this launch. Nothing here talks to
  // the network; the decision to check stays in native code.
  useEffect(() => {
    if (!macos) return;
    void (async () => {
      const savedAutoCheck = await storeGet<boolean>(AUTO_CHECK_KEY);
      if (!activeRef.current) return;
      // A choice made while this read was pending is newer than its answer.
      if (!autoCheckChangedRef.current) applyAutoCheck(savedAutoCheck === true);
      const savedLaunchCount = await storeGet<number>(LAUNCH_COUNT_KEY);
      if (!activeRef.current) return;
      const previous = typeof savedLaunchCount === "number" ? savedLaunchCount : 0;
      setPreviousLaunchCount(previous);
      await storeSet(LAUNCH_COUNT_KEY, previous + 1);
      if (activeRef.current) setSettingsLoaded(true);
    })();
  }, [macos, applyAutoCheck]);

  // A finished update left a note about the version it replaced: greet the new
  // one once, and drop the note whether or not it names this version.
  useEffect(() => {
    if (!macos) return;
    void (async () => {
      const updatedFrom = await storeGet<string>(UPDATED_FROM_KEY);
      if (!activeRef.current || updatedFrom == null) return;
      void storeSet(UPDATED_FROM_KEY, null);
      const current = argsRef.current.currentVersion;
      if (typeof updatedFrom !== "string" || updatedFrom === current) return;
      setJustUpdated(current);
      argsRef.current.notify(`Bindars is updated to ${current}.`, "success");
    })();
  }, [macos]);

  // Download the update that was just found, quietly when the check was
  // automatic, with a report when the user started it. On failure the update
  // stays available, so it can be downloaded again.
  const startDownload = useCallback((current: string, version: string, report: boolean) => {
    setPhase({ kind: "downloading", current, version, percent: null });
    void (async () => {
      let stopProgress = () => {};
      try {
        stopProgress = await listen<ProgressPayload>(UPDATE_PROGRESS_EVENT, (event) => {
          const now = phaseRef.current;
          if (!activeRef.current || now.kind !== "downloading") return;
          setPhase({ ...now, percent: downloadPercent(event.payload.downloaded, event.payload.total) });
        });
        await downloadUpdate();
      } catch (error) {
        stopProgress();
        if (!activeRef.current) return;
        setPhase({ kind: "available", current, version, installable: true });
        if (isBusy(error)) return;
        console.warn("[updates] Download failed:", error);
        if (report) dismissRetryError.current = argsRef.current.notify(DOWNLOAD_FAILED_TOAST, "error");
        return;
      }
      stopProgress();
      if (!activeRef.current) return;
      setPhase({ kind: "ready", current, version });
    })();
  }, [setPhase]);

  // Automatic checks never report anything; finding an installable update
  // starts the download at once.
  const runAutomaticCheck = useCallback(() => {
    const before = phaseRef.current.kind;
    if (before !== "idle" && before !== "up-to-date") return;
    void checkForUpdate(false)
      .then((result) => {
        if (!activeRef.current) return;
        const now = phaseRef.current.kind;
        if (now !== "idle" && now !== "up-to-date") return;
        if (result.kind === "available") {
          if (result.installable) startDownload(result.current, result.version, false);
          else setPhase(result);
        }
      })
      .catch(() => {});
  }, [setPhase, startDownload]);

  useEffect(() => {
    if (!macos) return;
    const timeout = window.setTimeout(runAutomaticCheck, AUTOMATIC_CHECK_DELAY_MS);
    const interval = window.setInterval(runAutomaticCheck, AUTOMATIC_CHECK_INTERVAL_MS);
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [macos, runAutomaticCheck]);

  const handleCheckResult = useCallback((result: UpdateCheck, report: UpdateReport, previous: UpdatePhase) => {
    if (result.kind === "skipped") {
      setPhase(IDLE);
      return;
    }
    if (result.kind === "up-to-date") {
      setPhase(result);
      scheduleUpToDateDismissal();
      if (report === "toast") argsRef.current.notify(`Bindars ${result.current} is up to date.`, "info");
      return;
    }
    // Native code kept the package for the same version, so it stays ready.
    if (previous.kind === "ready" && previous.version === result.version) {
      setPhase(previous);
      if (report === "toast") {
        argsRef.current.notify(`Bindars ${previous.version} is ready. Choose Restart to Update in the toolbar.`, "info");
      }
      return;
    }
    if (result.installable) {
      if (report === "toast") argsRef.current.notify(downloadingMessage(result.version), "info");
      // The check itself was asked for, so a failed download is reported even
      // when its result shows on the Home line instead of a toast.
      startDownload(result.current, result.version, true);
      return;
    }
    setPhase(result);
    if (report === "toast") {
      argsRef.current.notify(
        `Bindars ${result.version} is available. Move Bindars to Applications to update from inside the app.`,
        "info",
      );
    }
  }, [setPhase, scheduleUpToDateDismissal, startDownload]);

  const checkNow = useCallback((report: UpdateReport) => {
    if (!macos) return;
    const previous = phaseRef.current;
    if (previous.kind === "checking") return;
    // Native code answers "busy" while a download runs, so asking again would
    // only hide the download. Say what is happening instead.
    if (previous.kind === "downloading") {
      if (report === "toast") argsRef.current.notify(downloadingMessage(previous.version), "info");
      return;
    }
    setProblem(null);
    setJustUpdated(null);
    setPhase({ kind: "checking" });
    void checkForUpdate(true)
      .then((result) => {
        if (!activeRef.current || phaseRef.current.kind !== "checking") return;
        handleCheckResult(result, report, previous);
      })
      .catch((error: unknown) => {
        if (!activeRef.current || phaseRef.current.kind !== "checking") return;
        setPhase(previous.kind === "ready" || previous.kind === "available" ? previous : IDLE);
        // Busy means another check is in flight; Try Again stays available.
        if (isBusy(error)) return;
        console.warn("[updates] Check failed:", error);
        setProblem(CHECK_PROBLEM);
        if (report === "toast") dismissRetryError.current = argsRef.current.notify(CHECK_FAILED_TOAST, "error");
      });
  }, [macos, setPhase, handleCheckResult]);

  const saveAutoCheck = useCallback(async (value: boolean): Promise<boolean> => {
    const previous = autoCheckRef.current;
    autoCheckChangedRef.current = true;
    applyAutoCheck(value);
    dismissQuestion();
    if (await storeSet(AUTO_CHECK_KEY, value)) return true;
    // Settings keeps an unsaved value in memory, and the native gate reads
    // it. Put the old value back so memory, disk and the checkmark agree.
    void storeSet(AUTO_CHECK_KEY, previous);
    if (activeRef.current) applyAutoCheck(previous);
    argsRef.current.notify("Couldn't save that choice. Try again.", "error");
    return false;
  }, [applyAutoCheck, dismissQuestion]);

  const setAutoCheck = useCallback((value: boolean) => {
    if (macos) void saveAutoCheck(value);
  }, [macos, saveAutoCheck]);

  const toggleAutoCheck = useCallback(() => {
    setAutoCheck(!autoCheckRef.current);
  }, [setAutoCheck]);

  const answerQuestion = useCallback((turnOn: boolean) => {
    if (!macos) return;
    if (!turnOn) {
      dismissQuestion();
      return;
    }
    // The native gate reads the saved setting, so the save comes first.
    void saveAutoCheck(true).then((saved) => {
      if (saved && activeRef.current) runAutomaticCheck();
    });
  }, [macos, dismissQuestion, saveAutoCheck, runAutomaticCheck]);

  // Only a finished download can restart. The saved note says which version
  // the update came from, so the next launch can greet the new one.
  const restart = useCallback(() => {
    if (!macos) return;
    const ready = phaseRef.current;
    if (ready.kind !== "ready" || restartingRef.current) return;
    restartingRef.current = true;
    void (async () => {
      try {
        await storeSet(UPDATED_FROM_KEY, ready.current);
        if (!activeRef.current) return;
        if (argsRef.current.requestRestartForUpdate() === "busy") {
          argsRef.current.notify(RESTART_BUSY_MESSAGE, "error");
        }
      } finally {
        restartingRef.current = false;
      }
    })();
  }, [macos]);

  // The update was found but its download failed; the user asks for it again.
  const retryDownload = useCallback(() => {
    if (!macos) return;
    const now = phaseRef.current;
    if (now.kind !== "available" || !now.installable) return;
    startDownload(now.current, now.version, true);
  }, [macos, startDownload]);

  const openDownloadPage = useCallback(() => {
    void openUrl(RELEASES_URL).catch(() => {});
  }, []);

  // The update stays available after a failed install: native code keeps the
  // downloaded package, so trying again does not download it a second time.
  const reportInstallFailure = useCallback((error: unknown) => {
    if (!macos || !activeRef.current) return;
    console.warn("[updates] Install failed:", error);
    argsRef.current.notify(installFailureMessage(error), "error");
  }, [macos]);

  // Keep the menu checkmark in step with the saved setting, including after a
  // failed save (which reverts) and while the Home question is still open.
  useEffect(() => {
    if (!macos || !settingsLoaded) return;
    void emit("bindars://auto-check", autoCheck).catch(() => {});
  }, [macos, settingsLoaded, autoCheck]);

  const askVisible = macos && settingsLoaded && questionVisible
    && shouldAskAboutUpdates(previousLaunchCount, autoCheck);

  return {
    /** This platform can check for and install updates from inside the app. */
    supported: macos,
    phase,
    problem,
    autoCheck,
    justUpdated,
    askVisible,
    checkNow,
    restart,
    retryDownload,
    setAutoCheck,
    toggleAutoCheck,
    answerQuestion,
    openDownloadPage,
    reportInstallFailure,
  };
}
