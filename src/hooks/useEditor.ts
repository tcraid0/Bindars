import { useState, useRef, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save as showSaveDialog } from "@tauri-apps/plugin-dialog";
import {
  actionableSaveError,
  AUTOSAVE_OUTSIDE_CHANGE_WARNING,
  isAnnotatedDestinationRefusal,
  normalizeDocumentSavePath,
  saveErrorBlocksCurrentPath,
  successfulSaveOutcome,
} from "../lib/editor-save";
import { OPENABLE_FILE_EXTENSIONS } from "../lib/openable-files";
import type {
  EditorSaveOutcome,
  EditorSaveResult,
  SaveErrorRecovery,
} from "../lib/editor-save";
import { sameContent, sameFileRevision, sameFolderIdentity } from "../lib/document-reconciliation";
import type { ConditionalWriteResult, FileRevision } from "../types";

export type EditorExternalChange = "changed";

interface EditorState {
  buffer: string | null;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  saveErrorRecovery: SaveErrorRecovery;
  externalChange: EditorExternalChange | null;
  recoveryPath: string | null;
  savePathBlocked: boolean;
}

interface BlockedSavePath {
  path: string;
  message: string;
}

interface SaveOptions {
  force?: boolean;
  quiet?: boolean;
}

export interface CapturedEditorBuffer {
  content: string;
  dirty: boolean;
}

export interface EditorReconciliationState extends CapturedEditorBuffer {
  sessionId: number;
  expectedRevision: FileRevision | null;
  saveInFlight: boolean;
}

type UnsuccessfulEditorSaveResult = Exclude<
  EditorSaveResult,
  "saved" | "saved-with-newer-edits" | "saved-with-recovery"
>;

export type EditorSaveAsResult = EditorSaveOutcome & { message?: string };

export type FlushPendingBuffer = () => boolean | null;
export type AdoptExternalDocument = (
  capturedDocument: string,
  externalDocument: string,
) => boolean;

// The editor banner has room for the reassurance the header label cannot fit.
const EXTERNAL_CHANGE_BANNER = `${AUTOSAVE_OUTSIDE_CHANGE_WARNING} Your edits are still open.`;

export function useEditor(flushPendingBuffer?: FlushPendingBuffer) {
  // True only while the Save dialog is open: the save lock is held, but no
  // write has started, so save progress must not be shown.
  const [choosingSaveLocation, setChoosingSaveLocation] = useState(false);
  const [state, setState] = useState<EditorState>({
    buffer: null,
    dirty: false,
    saving: false,
    saveError: null,
    saveErrorRecovery: null,
    externalChange: null,
    recoveryPath: null,
    savePathBlocked: false,
  });

  const originalContentRef = useRef<string>("");
  const bufferRef = useRef<string | null>(null);
  const expectedRevisionRef = useRef<FileRevision | null>(null);
  const recoveryRequiredRef = useRef(false);
  const blockedSaveRef = useRef<BlockedSavePath | null>(null);
  const saveErrorRecoveryRef = useRef<SaveErrorRecovery>(null);
  const editSessionRef = useRef(0);
  const savingSessionRef = useRef<number | null>(null);
  const flushPendingBufferRef = useRef(flushPendingBuffer);
  flushPendingBufferRef.current = flushPendingBuffer;

  const enterEditMode = useCallback((content: string, expectedRevision: FileRevision | null) => {
    editSessionRef.current += 1;
    originalContentRef.current = content;
    bufferRef.current = content;
    expectedRevisionRef.current = expectedRevision;
    recoveryRequiredRef.current = false;
    blockedSaveRef.current = null;
    saveErrorRecoveryRef.current = null;
    setState({
      buffer: content,
      dirty: false,
      saving: false,
      saveError: null,
      saveErrorRecovery: null,
      externalChange: null,
      recoveryPath: null,
      savePathBlocked: false,
    });
  }, []);

  const updateBuffer = useCallback((content: string): boolean => {
    const dirty = recoveryRequiredRef.current || content !== originalContentRef.current;
    bufferRef.current = content;
    const keepSaveError = recoveryRequiredRef.current
      || blockedSaveRef.current !== null
      || saveErrorRecoveryRef.current === "save-as";
    if (!keepSaveError) saveErrorRecoveryRef.current = null;
    setState((prev) => ({
      ...prev,
      buffer: content,
      dirty,
      saveError: prev.externalChange || keepSaveError ? prev.saveError : null,
      saveErrorRecovery: prev.externalChange || keepSaveError ? prev.saveErrorRecovery : null,
    }));
    return dirty;
  }, []);

  const syncCurrentSession = useCallback((editSession: number): boolean => {
    if (editSessionRef.current !== editSession) return false;
    flushPendingBufferRef.current?.();
    return editSessionRef.current === editSession;
  }, []);

  const flushAndReadBuffer = useCallback((): string | null => {
    flushPendingBufferRef.current?.();
    return bufferRef.current;
  }, []);

  const captureSnapshotBuffer = useCallback((): CapturedEditorBuffer | null => {
    flushPendingBufferRef.current?.();
    const content = bufferRef.current;
    if (content === null) return null;
    return {
      content,
      dirty: recoveryRequiredRef.current || content !== originalContentRef.current,
    };
  }, []);

  const getReconciliationState = useCallback((): EditorReconciliationState | null => {
    const captured = captureSnapshotBuffer();
    if (!captured) return null;
    return {
      ...captured,
      sessionId: editSessionRef.current,
      expectedRevision: expectedRevisionRef.current,
      saveInFlight: savingSessionRef.current === editSessionRef.current,
    };
  }, [captureSnapshotBuffer]);

  const ownsReconciliationSession = useCallback((
    sessionId: number,
    capturedExpectedRevision: FileRevision | null,
  ): boolean => {
    flushPendingBufferRef.current?.();
    return editSessionRef.current === sessionId
      && bufferRef.current !== null
      && sameFileRevision(expectedRevisionRef.current, capturedExpectedRevision);
  }, []);

  const ownsCleanReconciliation = useCallback((
    sessionId: number,
    capturedContent: string,
    capturedExpectedRevision: FileRevision | null,
  ): boolean => {
    return ownsReconciliationSession(sessionId, capturedExpectedRevision)
      && bufferRef.current === capturedContent
      && bufferRef.current === originalContentRef.current;
  }, [ownsReconciliationSession]);

  const refreshCleanExpectedRevision = useCallback((
    sessionId: number,
    capturedContent: string,
    capturedExpectedRevision: FileRevision | null,
    revision: FileRevision,
  ): boolean => {
    if (!ownsCleanReconciliation(sessionId, capturedContent, capturedExpectedRevision)) return false;
    expectedRevisionRef.current = revision;
    return true;
  }, [ownsCleanReconciliation]);

  const refreshDirtyExpectedRevision = useCallback((
    sessionId: number,
    capturedExpectedRevision: FileRevision,
    revision: FileRevision,
  ): boolean => {
    if (!ownsReconciliationSession(sessionId, capturedExpectedRevision)) return false;
    expectedRevisionRef.current = revision;
    return true;
  }, [ownsReconciliationSession]);

  const refreshCleanBuffer = useCallback((
    sessionId: number,
    capturedContent: string,
    capturedExpectedRevision: FileRevision | null,
    content: string,
    revision: FileRevision,
    adoptExternalDocument: AdoptExternalDocument,
  ): boolean => {
    if (!ownsCleanReconciliation(sessionId, capturedContent, capturedExpectedRevision)) return false;
    if (!adoptExternalDocument(capturedContent, content)) {
      if (editSessionRef.current === sessionId && bufferRef.current !== null) {
        recoveryRequiredRef.current = true;
        setState((prev) => ({
          ...prev,
          dirty: true,
          externalChange: "changed",
          saveError: prev.saveError ?? EXTERNAL_CHANGE_BANNER,
        }));
      }
      return false;
    }

    originalContentRef.current = content;
    bufferRef.current = content;
    expectedRevisionRef.current = revision;
    recoveryRequiredRef.current = false;
    setState((prev) => ({
      ...prev,
      buffer: content,
      dirty: false,
      externalChange: null,
    }));
    return true;
  }, [ownsCleanReconciliation]);

  const protectFromExternalChange = useCallback((
    sessionId: number,
    change: EditorExternalChange,
  ): boolean => {
    flushPendingBufferRef.current?.();
    if (editSessionRef.current !== sessionId || bufferRef.current === null) return false;
    recoveryRequiredRef.current = true;

    setState((prev) => ({
      ...prev,
      dirty: true,
      externalChange: change,
      saveError: prev.saveError ?? EXTERNAL_CHANGE_BANNER,
    }));
    return true;
  }, []);

  const beginSave = useCallback((): number | null => {
    const editSession = editSessionRef.current;
    if (savingSessionRef.current === editSession || bufferRef.current === null) return null;

    savingSessionRef.current = editSession;
    setState((prev) => ({
      ...prev,
      saving: true,
      saveError: null,
      saveErrorRecovery: null,
    }));
    return editSession;
  }, []);

  // True while a write started by the current session still holds the save
  // lock. Leaving then would abandon a write that cannot be cancelled.
  const saveInFlight = useCallback((): boolean => (
    savingSessionRef.current !== null && savingSessionRef.current === editSessionRef.current
  ), []);

  const completeWrite = useCallback((
    editSession: number,
    savedBuffer: string,
    result: ConditionalWriteResult,
    quiet: boolean,
  ): EditorSaveResult => {
    if (!syncCurrentSession(editSession)) return "stale";

    if (result.recoveryPath) {
      // The exchange finished. Remember the written revision and destination
      // so the next save follows them. The recovery path stays in state,
      // separate from the dismissible error string. Autosave stays paused
      // because this result is not a completed save.
      expectedRevisionRef.current = result.currentRevision;
      originalContentRef.current = savedBuffer;
      recoveryRequiredRef.current = true;
      blockedSaveRef.current = null;
      saveErrorRecoveryRef.current = null;
      setState((prev) => ({
        ...prev,
        saving: false,
        dirty: true,
        externalChange: null,
        saveError: null,
        saveErrorRecovery: null,
        recoveryPath: result.recoveryPath ?? null,
        savePathBlocked: false,
      }));
      return "saved-with-recovery";
    }

    if (result.conflict) {
      recoveryRequiredRef.current = true;
      saveErrorRecoveryRef.current = null;
      setState((prev) => ({
        ...prev,
        saving: false,
        dirty: true,
        saveError: quiet
          ? null
          : "This file changed outside Bindars. Save to choose which version to keep.",
        saveErrorRecovery: null,
      }));
      return "conflict";
    }

    originalContentRef.current = savedBuffer;
    expectedRevisionRef.current = result.currentRevision;
    recoveryRequiredRef.current = false;
    blockedSaveRef.current = null;
    saveErrorRecoveryRef.current = null;
    const hasNewerEdits = bufferRef.current !== savedBuffer;
    setState((prev) => ({
      ...prev,
      saving: false,
      dirty: hasNewerEdits,
      externalChange: null,
      saveError: null,
      saveErrorRecovery: null,
      recoveryPath: null,
      savePathBlocked: false,
    }));
    return hasNewerEdits ? "saved-with-newer-edits" : "saved";
  }, [syncCurrentSession]);

  const completeFailure = useCallback((
    editSession: number,
    error: unknown,
    quiet: boolean,
    currentPath?: string,
  ): UnsuccessfulEditorSaveResult => {
    if (!syncCurrentSession(editSession)) return "stale";

    const described = actionableSaveError(error);
    if (saveErrorBlocksCurrentPath(error)) {
      if (currentPath) {
        blockedSaveRef.current = { path: currentPath, message: described.message };
      }
      recoveryRequiredRef.current = true;
    }
    const blocked = blockedSaveRef.current !== null;
    const showError = !quiet || described.recovery !== null || blocked;
    const nextRecovery: SaveErrorRecovery = showError ? (blocked ? "save-as" : described.recovery) : null;
    saveErrorRecoveryRef.current = nextRecovery;
    setState((prev) => ({
      ...prev,
      saving: false,
      dirty: recoveryRequiredRef.current || prev.dirty,
      saveError: showError ? described.message : null,
      saveErrorRecovery: nextRecovery,
      savePathBlocked: blocked,
    }));
    return "error";
  }, [syncCurrentSession]);

  const outcomeForWrite = (
    status: EditorSaveResult,
    content: string,
    result: ConditionalWriteResult,
  ): EditorSaveOutcome => {
    if (status === "saved" || status === "saved-with-newer-edits") {
      return successfulSaveOutcome(status, content, result);
    }
    if (status === "saved-with-recovery" && result.recoveryPath) {
      return {
        status,
        recoveryPath: result.recoveryPath,
        file: {
          canonicalPath: result.canonicalPath,
          name: result.name,
          content,
          revision: result.currentRevision,
        },
      };
    }
    if (status === "saved-with-recovery") return { status: "error" };
    return { status };
  };

  const refuseBlockedSave = (filePath: string): EditorSaveOutcome | null => {
    const blocked = blockedSaveRef.current;
    if (!blocked || blocked.path !== filePath) return null;
    recoveryRequiredRef.current = true;
    saveErrorRecoveryRef.current = "save-as";
    setState((prev) => ({
      ...prev,
      saving: false,
      dirty: true,
      saveError: blocked.message,
      saveErrorRecovery: "save-as",
      savePathBlocked: true,
    }));
    return { status: "error" };
  };

  const releaseSave = useCallback((editSession: number) => {
    if (savingSessionRef.current === editSession) {
      savingSessionRef.current = null;
    }
  }, []);

  const save = useCallback(async (filePath: string, options?: SaveOptions): Promise<EditorSaveOutcome> => {
    const editSession = beginSave();
    if (editSession === null) return { status: "noop" };

    try {
      if (!syncCurrentSession(editSession)) return { status: "stale" };
      const refused = refuseBlockedSave(filePath);
      if (refused) return refused;
      const currentBuffer = bufferRef.current;
      if (currentBuffer === null) return { status: "stale" };

      const expectedRevision = expectedRevisionRef.current;
      if (!options?.force && expectedRevision === null) {
        saveErrorRecoveryRef.current = null;
        setState((prev) => ({
          ...prev,
          saving: false,
          saveError: "Bindars couldn't check whether this file changed. Your edits are still open.",
          saveErrorRecovery: null,
        }));
        return { status: "error" };
      }

      let result = await invoke<ConditionalWriteResult>("write_markdown_file_if_unmodified", {
        path: filePath,
        content: currentBuffer,
        expectedRevision,
        force: options?.force ?? false,
      });
      if (
        !options?.force
        && expectedRevision !== null
        && result.canonicalPath === filePath
        && result.conflict
        && sameContent(result.currentRevision, expectedRevision)
        && sameFolderIdentity(result.currentRevision, expectedRevision)
      ) {
        result = await invoke<ConditionalWriteResult>("write_markdown_file_if_unmodified", {
          path: filePath,
          content: currentBuffer,
          expectedRevision: result.currentRevision,
          force: false,
        });
      }
      const status = completeWrite(editSession, currentBuffer, result, options?.quiet ?? false);
      return outcomeForWrite(status, currentBuffer, result);
    } catch (err) {
      return {
        status: completeFailure(
          editSession,
          err,
          options?.quiet ?? false,
          filePath,
        ),
      };
    } finally {
      releaseSave(editSession);
    }
  }, [beginSave, completeFailure, completeWrite, releaseSave, syncCurrentSession]);

  const createDraft = useCallback(async (): Promise<EditorSaveOutcome> => {
    const editSession = beginSave();
    if (editSession === null) return { status: "noop" };

    try {
      if (!syncCurrentSession(editSession)) return { status: "stale" };
      const currentBuffer = bufferRef.current;
      if (currentBuffer === null) return { status: "stale" };

      const result = await invoke<ConditionalWriteResult>("create_draft_document", {
        content: currentBuffer,
      });
      const status = completeWrite(editSession, currentBuffer, result, true);
      return outcomeForWrite(status, currentBuffer, result);
    } catch (err) {
      return { status: completeFailure(editSession, err, true) };
    } finally {
      releaseSave(editSession);
    }
  }, [beginSave, completeFailure, completeWrite, releaseSave, syncCurrentSession]);

  const saveAs = useCallback(async (
    defaultPath: string,
    currentPath: string | null,
    options?: { copy: boolean; extension: string },
  ): Promise<EditorSaveAsResult> => {
    const previousSaveError = state.saveError;
    const previousSaveErrorRecovery = state.saveErrorRecovery;
    const editSession = beginSave();
    if (editSession === null) return { status: "noop" };

    let attemptedPath: string | undefined;
    try {
      setChoosingSaveLocation(true);
      let selectedPath: string | null;
      try {
        selectedPath = await showSaveDialog({
          defaultPath,
          filters: [{ name: "Bindars document", extensions: [...OPENABLE_FILE_EXTENSIONS] }],
        });
      } finally {
        setChoosingSaveLocation(false);
      }

      if (editSessionRef.current !== editSession) return { status: "stale" };
      if (!selectedPath) {
        if (!syncCurrentSession(editSession)) return { status: "stale" };
        saveErrorRecoveryRef.current = previousSaveErrorRecovery;
        setState((prev) => ({
          ...prev,
          saving: false,
          saveError: previousSaveError,
          saveErrorRecovery: previousSaveErrorRecovery,
        }));
        return { status: "cancelled" };
      }

      const normalizedPath = normalizeDocumentSavePath(selectedPath, options?.extension);
      if (normalizedPath.status === "error") {
        if (!syncCurrentSession(editSession)) return { status: "stale" };
        saveErrorRecoveryRef.current = "save-as";
        setState((prev) => ({
          ...prev,
          saving: false,
          saveError: normalizedPath.message,
          saveErrorRecovery: "save-as",
        }));
        return { status: "error", ...(options?.copy ? { message: normalizedPath.message } : {}) };
      }

      if (options?.copy || normalizedPath.path !== currentPath) {
        try {
          normalizedPath.path = await invoke<string>("check_copy_destination", {
            path: normalizedPath.path,
            currentPath: options?.copy ? null : currentPath,
          });
        } catch (error) {
          // An ordinary Save As is refused only for a destination with saved
          // annotations. Any other failure of this check, such as unreadable
          // annotation storage, must not stand between the text and a file;
          // the write below reports its own errors.
          if (options?.copy || isAnnotatedDestinationRefusal(error)) throw error;
        }
      }
      if (!syncCurrentSession(editSession)) return { status: "stale" };
      const currentBuffer = bufferRef.current;
      if (currentBuffer === null) return { status: "stale" };

      attemptedPath = normalizedPath.path;
      const result = await invoke<ConditionalWriteResult>("write_markdown_file_if_unmodified", {
        path: normalizedPath.path,
        content: currentBuffer,
        expectedRevision: null,
        force: !options?.copy && !normalizedPath.appendedExtension,
        createNew: options?.copy || normalizedPath.appendedExtension,
      });
      const status = completeWrite(editSession, currentBuffer, result, false);
      return outcomeForWrite(status, currentBuffer, result);
    } catch (err) {
      // A failed Save As does not adopt its destination. Only a failure at the
      // current pathname can update its block; other failures leave it intact.
      return {
        status: completeFailure(
          editSession, err, false, attemptedPath === currentPath ? attemptedPath : undefined,
        ),
        ...(options?.copy ? { message: actionableSaveError(err).message } : {}),
      };
    } finally {
      releaseSave(editSession);
    }
  }, [
    beginSave,
    completeFailure,
    completeWrite,
    releaseSave,
    state.saveError,
    state.saveErrorRecovery,
    syncCurrentSession,
  ]);

  const exitEditMode = useCallback(() => {
    editSessionRef.current += 1;
    originalContentRef.current = "";
    bufferRef.current = null;
    expectedRevisionRef.current = null;
    recoveryRequiredRef.current = false;
    blockedSaveRef.current = null;
    saveErrorRecoveryRef.current = null;
    setState({
      buffer: null,
      dirty: false,
      saving: false,
      saveError: null,
      saveErrorRecovery: null,
      externalChange: null,
      recoveryPath: null,
      savePathBlocked: false,
    });
  }, []);

  const dismissSaveError = useCallback(() => {
    if (blockedSaveRef.current) return;
    saveErrorRecoveryRef.current = null;
    setState((prev) => ({
      ...prev,
      saveError: null,
      saveErrorRecovery: null,
    }));
  }, []);

  const getSaveErrorRecovery = useCallback((): SaveErrorRecovery => (
    blockedSaveRef.current ? "save-as" : saveErrorRecoveryRef.current
  ), []);

  // Consumers should depend on the members they use, not this per-render result object.
  return {
    buffer: state.buffer,
    dirty: state.dirty,
    saving: state.saving,
    choosingSaveLocation,
    saveError: state.saveError,
    saveErrorRecovery: state.saveErrorRecovery,
    externalChange: state.externalChange,
    recoveryPath: state.recoveryPath,
    savePathBlocked: state.savePathBlocked,
    getSaveErrorRecovery,
    enterEditMode,
    updateBuffer,
    flushAndReadBuffer,
    captureSnapshotBuffer,
    getReconciliationState,
    refreshCleanExpectedRevision,
    refreshDirtyExpectedRevision,
    refreshCleanBuffer,
    protectFromExternalChange,
    save,
    createDraft,
    saveAs,
    saveInFlight,
    exitEditMode,
    dismissSaveError,
  };
}
