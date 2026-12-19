import { ReconnectNotesDialog } from "./components/ReconnectNotesDialog";
import { useInterfaceZoom } from "./hooks/useInterfaceZoom";
import { fileName as pathFileName, parentPath } from "./lib/paths";
import { buildWorkspaceDoc } from "./lib/workspace-index";
import { textFingerprint } from "./lib/search-text";
import { useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo, useId } from "react";
import { flushSync } from "react-dom";
import type { CSSProperties, MouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { documentDir, homeDir } from "@tauri-apps/api/path";
import { save } from "@tauri-apps/plugin-dialog";
import { getActiveDialog } from "./components/DialogFrame";
import { Header } from "./components/Header";
import { Sidebar } from "./components/Sidebar";
import { ReaderNavigation } from "./components/ReaderNavigation";
import type { ReaderNavigationHandle } from "./components/ReaderNavigation";
import { EmptyState } from "./components/EmptyState";
import { HintBar } from "./components/HintBar";
import { ErrorBanner } from "./components/ErrorBanner";
import { DocumentNotice } from "./components/DocumentNotice";
import { DOCUMENT_COMPLEXITY_REASON } from "./lib/document-complexity";
import { MarkdownRenderer } from "./components/MarkdownRenderer";
import { ReaderControls } from "./components/ReaderControls";
import { DropZone } from "./components/DropZone";
import { ShortcutOverlay } from "./components/ShortcutOverlay";
import { FocusBar } from "./components/FocusBar";
import { SearchBar } from "./components/SearchBar";
import { FountainRenderer } from "./components/FountainRenderer";
import { computeScriptStats, isMarkdownSceneHeadingText } from "./lib/fountain";
import { MarkdownEditor } from "./components/MarkdownEditor";
import type { MarkdownEditorHandle } from "./components/MarkdownEditor";
import { AnnotationExitDialog } from "./components/AnnotationExitDialog";
import { useAnnotationExit } from "./hooks/useAnnotationExit";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { APP_VERSION } from "./lib/app-version";
import { HighlightToolbar } from "./components/HighlightToolbar";
import { AnnotationsPanel } from "./components/AnnotationsPanel";
import { documentTitle } from "./lib/document-title";
import { CommandPalette } from "./components/CommandPalette";
import { PresentationView } from "./components/PresentationView";
import { parseSlides } from "./lib/slide-parser";
import type { Slide } from "./lib/slide-parser";
import { useTheme } from "./hooks/useTheme";
import { useEditor } from "./hooks/useEditor";
import { useReaderSettings } from "./hooks/useReaderSettings";
import { useReaderPanels } from "./hooks/useReaderPanels";
import { hasVisibleReaderPanel, readerPanelBalance } from "./lib/reader-panels";
import { readerColumnWidthPx } from "./lib/reader-settings";
import { displayHighlightColor } from "./lib/annotation-record";
import { useMarkdownFile } from "./hooks/useMarkdownFile";
import type { OpenFilePathResult } from "./hooks/useMarkdownFile";
import { useDocumentReconciliation } from "./hooks/useDocumentReconciliation";
import type { ReconciliationSignal } from "./hooks/useDocumentReconciliation";
import { useReconciliationLifecycle } from "./hooks/useReconciliationLifecycle";
import { useHeadings } from "./hooks/useHeadings";
import { useDragDrop } from "./hooks/useDragDrop";
import { OPENABLE_FILE_TYPES_DESCRIPTION } from "./lib/openable-files";
import { useRecentFiles } from "./hooks/useRecentFiles";
import { useSteadyRecentOrder } from "./hooks/useSteadyRecentOrder";
import { useSessionRestore } from "./hooks/useSessionRestore";
import { useOneTimeHint } from "./hooks/useOneTimeHint";
import type { WelcomeRecovery } from "./lib/welcome-recovery";
import { useNativeOpen } from "./hooks/useNativeOpen";
import { useNativeQuit } from "./hooks/useNativeQuit";
import { useUpdates } from "./hooks/useUpdates";
import { installUpdateAndRestart } from "./lib/updates";
import { useNavigationHistory } from "./hooks/useNavigationHistory";
import { useSearch } from "./hooks/useSearch";
import { useReducedMotion } from "./hooks/useReducedMotion";
import { useFileWatcher } from "./hooks/useFileWatcher";
import type { WatcherUnavailableReason } from "./hooks/useFileWatcher";
import { useAnnotations, type PassageChoice } from "./hooks/useAnnotations";
import { useWorkspaceRoot } from "./hooks/useWorkspaceRoot";
import { useWorkspaceIndex } from "./hooks/useWorkspaceIndex";
import { useWorkspaceSearch } from "./hooks/useWorkspaceSearch";
import { useWorkspaceInsights } from "./hooks/useWorkspaceInsights";
import { useMarkdownFormatting } from "./hooks/useMarkdownFormatting";
import { usePersistenceCoordinator } from "./hooks/usePersistenceCoordinator";
import { usePersistedVisibility } from "./hooks/usePersistedVisibility";
import { HEADER_HEIGHT_PX, HEADING_SCROLL_MARGIN_PX } from "./lib/scroll-constants";
import { toPathIdentityKey } from "./lib/paths";
import { decideEditNavigation } from "./lib/edit-navigation";
import { AUTOSAVE_OUTSIDE_CHANGE_WARNING, adoptsWrittenDestination, decideSaveContinuation, isSuccessfulSave } from "./lib/editor-save";
import type { EditorSaveOutcome, EditorSaveResult, SavedFileSnapshot } from "./lib/editor-save";
import { normalizeFileError } from "./lib/native-file-error";
import { isDocumentOpen } from "./lib/document-state";
import type {
  ReconciliationDecision,
  ReconciliationProbeResult,
  ReconciliationSnapshot,
} from "./lib/document-reconciliation";
import { probeDocumentForReconciliation } from "./lib/document-reconciliation-probe";
import { canEnterEditMode, canEnterPresentationMode, canToggleEditMode, decideNativeCloseRequest, windowClosePolicy } from "./lib/app-flow";
import type { PendingAction, RetryablePendingAction } from "./lib/app-flow";
import { formatReadingStatsSummary } from "./lib/reading-stats";
import { prepareReaderDocument } from "./lib/document-processing";
import { resolveAnchor, prepareAnnotationDocument, wrapRange, clearAnnotationHighlights } from "./lib/text-anchoring";
import type { AnnotationDocument } from "./lib/text-anchoring";
import { sweepHighlight } from "./lib/highlight-sweep";
import { captureHighlightBlocks, departureClaims, refreshDepartureClaims, refreshHighlightBlocks, joinObservedChanges, type HighlightCapture, type ObservedEditorChanges } from "./lib/highlight-continuity";
import { createPrintCleanupController, preparePrintDocument } from "./lib/print-export";
import { hasNativePrintCompletion, invokePrint } from "./lib/print-invocation";
import { useToast } from "./components/ToastProvider";
import { initializeAnnotationStorage } from "./lib/annotation-storage";
import { readHighlightPlaces } from "./lib/annotation-export";
import { signalAppReady, STARTUP_TIMEOUT_MS } from "./lib/app-ready";
import {
  captureReaderAnchor,
  findFragmentElement,
  findHeadingElement,
  restoreReaderAnchor,
} from "./lib/editor-position";
import type { ReaderAnchor, SourcePoint } from "./lib/editor-position";
import { isImeCompositionKey } from "./lib/keyboard";
import { formatShortcutLabel, renderShortcutTemplate, detectShortcutPlatform, isGoHomeShortcut, isPrimaryModifier } from "./lib/shortcut-labels";
import type { TextAnchor } from "./lib/text-anchoring";
import type { DraftRetirement, FileRevision, HighlightColor, NavigationEntry, SceneItem, ScriptSceneStats, WorkspaceSearchHit } from "./types";
import welcomeTemplate from "./assets/welcome.md?raw";

type MenuAction = "new" | "open" | "search-documents" | "home" | "save" | "copy-document" | "print"
  | "find" | "find-next" | "find-previous" | "show-shortcuts" | "toggle-sidebar" | "check-for-updates"
  | "auto-check-updates";

type EditExitPositionOutcome = "none" | "clean" | "saved" | "discarded";
type SaveContinuationIntent = "stay-editing" | "continue";
type GuardAdmission = "accepted" | "busy";
type ActionAdmissionId = number;

interface AdmittedAction {
  action: PendingAction;
  admissionId: ActionAdmissionId;
}

type PendingReaderTarget =
  | {
      kind: "heading";
      headingId: string;
      documentKey: string;
      restoringSession?: boolean;
    }
  | {
      kind: "source";
      source: SourcePoint;
      viewportOffsetPx: number | null;
      /** After moving in Edit: where Edit showed the line on screen, applied if Read has a block on it. */
      screenTopPx: number | null;
      documentKey: string | null;
      editorSessionKey: number;
    };

interface EditTransition {
  editorSessionKey: number;
  initialEditorTarget: SourcePoint;
  originalReaderAnchor: ReaderAnchor | null;
}

interface PendingExitReconciliation {
  path: string;
  readerTarget: ReaderAnchor | null;
  screenTopPx: number | null;
  editorSessionKey: number;
}

interface SaveCurrentEditsOptions {
  forceOverwrite?: boolean;
  quiet?: boolean;
  saveAs?: boolean;
}

// A draft that Save As is moving elsewhere, captured before the save so that
// retirement can refuse once the draft on disk no longer holds these bytes.
interface RetiringDraft {
  path: string;
  revision: FileRevision | null;
}

function sameSourcePoint(left: SourcePoint, right: SourcePoint): boolean {
  return left.line === right.line && left.column === right.column;
}

// Whether the person has moved focus to a control that survives a change,
// other than what `replaced` covers. The page itself is not a choice.
function focusChosenElsewhere(replaced: (element: Element) => boolean): boolean {
  const focused = document.activeElement;
  return Boolean(focused?.isConnected && focused !== document.body
    && focused !== document.documentElement && !replaced(focused));
}

function samePlace(left: NavigationEntry, right: NavigationEntry | null): boolean {
  if (!right) return false;
  if (left.filePath === null || right.filePath === null) return left.filePath === right.filePath;
  return toPathIdentityKey(left.filePath) === toPathIdentityKey(right.filePath);
}

function App() {
  const [printPhase, setPrintPhase] = useState<"preparing" | "printing" | null>(null);
  const printSessionRef = useRef<{ invoked: boolean; nativePending: boolean } | null>(null);
  const printMountedRef = useRef(true);
  const printDisposeRef = useRef<(() => void) | null>(null);
  const isPrintInvoked = useCallback(() => Boolean(printSessionRef.current?.invoked), []);
  const printPause = { paused: printPhase === "printing", isPaused: isPrintInvoked };
  const { theme, setTheme, cycleTheme, themeChosen } = useTheme(printPause);
  const { settings, updateSettings, resetSettings } = useReaderSettings(printPause);
  const interfaceZoom = useInterfaceZoom();
  const markdownFormatting = useMarkdownFormatting();
  const markdownFormattingEnabled = markdownFormatting.loaded && markdownFormatting.enabled;
  const {
    content,
    filePath,
    fileName,
    fileRevision,
    fileType,
    imageDocumentPath,
    error,
    documentError,
    loading,
    openingPath,
    openingSlow,
    getPublishedDocument,
    getOpenOwnership,
    openFile,
    openFilePathWithStatus,
    reportMissingFile,
    setVirtualContent,
    closeDocument,
    adoptSavedFile,
    adoptReconciledDocument,
    refreshReconciledRevision,
    reportReconciliationError,
    clearReconciliationError,
    cancelPendingOpen,
    supersedePendingOpen,
    dismissError,
  } = useMarkdownFile();
  // Virtual drafts have no folder to authorize; a file waits for the native
  // acceptance of exactly the published path.
  const imagesAuthorized = filePath === null || imageDocumentPath === filePath;
  const { recentFiles, status: recentFilesStatus, addRecent, removeRecent, updateScrollPosition, getScrollPosition,
    removedRecent, restoreRemovedRecent, dismissRecentRemoval } = useRecentFiles();
  const { canGoBack, canGoForward, pushEntry, peekBack, commitBack, peekForward, commitForward } =
    useNavigationHistory();
  const workspaceRoot = useWorkspaceRoot();
  const workspaceIndex = useWorkspaceIndex(workspaceRoot.rootPath, recentFiles);
  const [searchFolderOnly, setSearchFolderOnly] = useState(false);
  const searchDocs = useMemo(() => searchFolderOnly ? workspaceIndex.docs.filter(doc => doc.sources?.includes("folder")) : workspaceIndex.docs, [workspaceIndex.docs, searchFolderOnly]);
  const incompleteCount = useMemo(() => searchDocs.filter(doc => doc.coverage !== "ready").length, [searchDocs]);
  const workspaceSearch = useWorkspaceSearch({ docs: searchDocs, recentFiles });
  const workspaceInsights = useWorkspaceInsights(workspaceIndex.docs, filePath);
  // Home names each recent document by its indexed title and the section it
  // was left at. The index's fallback title (the filename) is no title, and the
  // first heading is no section: the reader marks it as soon as a document opens.
  const recentDetails = useMemo(() => {
    const docs = new Map(workspaceIndex.docs.map(doc => [toPathIdentityKey(doc.path), doc]));
    return new Map(recentFiles.map(file => {
      const key = toPathIdentityKey(file.path);
      const doc = docs.get(key);
      const title = documentTitle(file.name, doc?.title, doc?.sources?.includes("draft") ? doc.draftLabel : undefined);
      const section = doc?.headings.find((heading, index) => index > 0 && heading.id === file.lastHeadingId)?.text || null;
      return [key, { title, section }];
    }));
  }, [workspaceIndex.docs, recentFiles]);

  const editorSurfaceRef = useRef<MarkdownEditorHandle | null>(null);
  const flushPendingBuffer = useCallback(() => {
    return editorSurfaceRef.current?.flushPendingChanges() ?? null;
  }, []);
  const editor = useEditor(flushPendingBuffer);
  const publishEditorBuffer = editor.updateBuffer;
  const flushAndReadDirty = useCallback(() => {
    return editor.captureSnapshotBuffer()?.dirty ?? false;
  }, [editor.captureSnapshotBuffer]);
  const { toast } = useToast();

  const preparedDocument = useMemo(
    () => isDocumentOpen(content) ? prepareReaderDocument(content, fileType) : null,
    [content, fileType],
  );
  const readerDocumentReady = preparedDocument?.status === "ready";
  const readingStats = readerDocumentReady ? preparedDocument.readingStats : null;
  const parsedFountain = readerDocumentReady ? preparedDocument.parsedFountain : null;

  const {
    reconnect: reconnectAnnotations,
    status: annotationStatus,
    ready: annotationsReady,
    loadError: annotationLoadError,
    saveError: annotationSaveError,
    saveErrorVersion: annotationSaveErrorVersion,
    canRetrySave: canRetryAnnotationSave,
    highlights,
    bookmarks,
    addHighlight,
    removeHighlight,
    updateHighlight,
    refreshPassages, recordDepartureClaims,
    beginPassageChoice,
    toggleBookmark,
    isBookmarked,
    removeBookmark,
    restoreRecord: restoreAnnotationRecord,
    dataWarning: annotationDataWarning,
    saving: annotationsSaving,
    waitForSaves: waitForAnnotationSaves,
    pendingRecords: pendingAnnotationRecords,
    recordState: annotationRecordState,
    setLocked: setAnnotationsLocked,
    getMutationVersion: getAnnotationMutationVersion,
    retryLoad: retryAnnotationLoad,
    retrySave: retryAnnotationSave,
  } = useAnnotations(filePath);

  const annotationExit = useAnnotationExit(pendingAnnotationRecords, waitForAnnotationSaves, retryAnnotationSave);
  const { visible: readingHintVisible, loaded: readingHintLoaded, dismiss: dismissReadingHint } = useOneTimeHint("reading-hint-dismissed", "bindars-reading-hint-dismissed");
  const { visible: sidebarHintAvailable, loaded: sidebarHintLoaded, dismiss: dismissSidebarHint } = useOneTimeHint("sidebar-hint-dismissed", "bindars-sidebar-hint-dismissed");
  const openedDocumentsRef = useRef(new Set<string>());
  const consideredHintPathRef = useRef<string | null>(null);
  const [sidebarHintRequested, setSidebarHintRequested] = useState(false);

  useEffect(() => {
    let active = true;
    void initializeAnnotationStorage().then((status) => {
      if (active && !status.settingsReady) toast("Settings storage is unavailable. Existing data was preserved; preference changes cannot be saved.", "error");
    }).catch(() => {
      if (active) toast("Couldn't open your saved highlights and notes. Your existing highlights, notes, and bookmarks were kept. Open a document, then choose Retry in Highlights & notes.", "error");
    });
    return () => { active = false; };
  }, [toast]);

  const [sidebarVisible, changeStoredSidebarVisibility] = usePersistedVisibility("bindars-sidebar-visible", "sidebar-visible", false);
  const sidebarRecentFiles = useSteadyRecentOrder(recentFiles, sidebarVisible);
  const [startupTimedOut, setStartupTimedOut] = useState(false);
  const [reconnectSource, setReconnectSource] = useState<string | null | undefined>(undefined);
  const [annotationsPanelVisible, setAnnotationsPanelVisible] = useState(false);
  const flushAnnotationNoteRef = useRef<(() => void) | null>(null);
  const startNoteRef = useRef<((id: string) => void) | null>(null);
  const pendingNoteScrollRef = useRef<{ id: string; path: string | null; content: string | null } | null>(null);
  const [annotationLocations, setAnnotationLocations] = useState<Record<string, string>>({});
  const [passageChoice, setPassageChoice] = useState<PassageChoice | null>(null);
  const passageChoiceTrigger = useRef<HTMLElement | null>(null);
  const [tocVisible, setTocVisible] = usePersistedVisibility("bindars-toc-visible", "toc-visible", true);
  const [readerControlsVisible, setReaderControlsVisible] = useState(false);
  const readerControlsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const readerControlsId = useId();
  const [isDragging, setIsDragging] = useState(false);
  const [shortcutsVisible, setShortcutsVisible] = useState(false);
  const [commandPaletteVisible, setCommandPaletteVisible] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  // Home reached inside the app, rather than the screen shown at launch.
  const [homeEntered, setHomeEntered] = useState(false);
  const [searchVisible, setSearchVisible] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const [editing, setEditing] = useState(false);
  const [currentFileIsDraft, setCurrentFileIsDraft] = useState(false);
  const [editorSessionKey, setEditorSessionKey] = useState(0);
  const [editorInitialPosition, setEditorInitialPosition] = useState<{ source: SourcePoint; screenTopPx: number | null } | null>(null);
  const [pendingReaderTarget, setPendingReaderTarget] = useState<PendingReaderTarget | null>(null);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [showConflictDialog, setShowConflictDialog] = useState(false);
  const [conflictOverwritePending, setConflictOverwritePending] = useState(false);
  const conflictOverwritePendingRef = useRef(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const printing = printPhase !== null;
  const [presentationMode, setPresentationMode] = useState(false);
  const [actionAdmissionInFlight, setActionAdmissionInFlight] = useState(false);
  const [documentTransitionInFlight, setDocumentTransitionInFlight] = useState(false);
  const [currentSlide, setCurrentSlide] = useState(0);
  const [focusedCharacter, setFocusedCharacter] = useState<string | null>(null);
  const slidesRef = useRef<Slide[]>([]);

  const documentOpen = isDocumentOpen(content);
  const welcomeContent = useMemo(
    () => renderShortcutTemplate(welcomeTemplate),
    [],
  );
  const canToggleEdit = canToggleEditMode({
    documentOpen,
    editing,
    loading,
    documentTransitionInFlight,
  });
  const canPresent = readerDocumentReady && canEnterPresentationMode({
    documentOpen,
    editing,
    loading,
    actionAdmissionInFlight,
    focusMode,
    fileType,
  });

  useEffect(() => {
    if (!annotationSaveError) return;
    toast(annotationSaveError, "error");
  }, [annotationSaveError, annotationSaveErrorVersion, toast]);

  useEffect(() => {
    if (!annotationLoadError) return;
    toast(annotationLoadError, "error");
  }, [annotationLoadError, toast]);

  // Pending action to run after confirm dialog resolves.
  const pendingActionRef = useRef<AdmittedAction | null>(null);
  // Each dialog owns its continuation, even if a later dialog has the same intent.
  const saveContinuationRef = useRef<{ intent: SaveContinuationIntent } | null>(null);
  const executePendingActionRef = useRef<(action: PendingAction, annotationVersion: number) => Promise<void>>(async () => {});
  const guardActionRef = useRef<(action: PendingAction) => GuardAdmission>(() => "busy");
  const admittedActionRef = useRef<PendingAction | null>(null);
  const nextOpenRef = useRef<PendingAction | null>(null);
  const actionAdmissionOwnerRef = useRef<ActionAdmissionId | null>(null);
  const documentTransitionInFlightRef = useRef(false);
  const nextActionAdmissionIdRef = useRef(0);
  const startupRestoreSupersededRef = useRef(false);
  const savedFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSuccessCountRef = useRef(0);

  const mainScrollRef = useRef<HTMLElement | null>(null);
  const { visible: visiblePanels, preparePanelChange } = useReaderPanels({
    sidebar: sidebarVisible && !focusMode && !presentationMode,
    toc: documentOpen && tocVisible && !focusMode && !editing && !presentationMode,
    notes: documentOpen && annotationsPanelVisible && !focusMode && !editing && !presentationMode,
  }, mainScrollRef);
  // One focus request, completed once after the next commit: the reader, or
  // Home's heading (or the recent row a Back or Forward entry left Home from).
  const focusRequestRef = useRef<{
    documentKey: string | null;
    editorSessionKey: number;
    openGeneration: number;
    actionId: number;
    searchVisible: boolean;
    home?: { rowPath: string | null };
  } | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const readerNavigationRef = useRef<ReaderNavigationHandle | null>(null);
  const activeHeadingIdRef = useRef<string | null>(null);
  const currentPositionRef = useRef<{ filePath: string | null; headingId: string | null }>({
    filePath: null,
    headingId: null,
  });
  // These mirrors support async App flows after React publishes a render.
  const currentFilePathRef = useRef(filePath);
  const currentFileIsDraftRef = useRef(currentFileIsDraft);
  const draftClassificationRef = useRef<{ path: string; promise: Promise<boolean> } | null>(null);
  const loadedContentRef = useRef(content);
  const pendingScrollSaveRef = useRef<{
    timer: ReturnType<typeof setTimeout>;
    path: string;
    headingId: string;
  } | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const progressTextRef = useRef<HTMLSpanElement | null>(null);
  const keyDownHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  const osReducedMotion = useReducedMotion();
  const reducedMotion = settings.reducedEffects || osReducedMotion;
  const motionScrollBehavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("reduced-motion", reducedMotion);
    root.classList.toggle("reduced-effects", settings.reducedEffects);
    return () => root.classList.remove("reduced-motion", "reduced-effects");
  }, [reducedMotion, settings.reducedEffects]);
  const editingRef = useRef(editing);
  const editorSessionKeyRef = useRef(0);
  const readerEvidenceRef = useRef<{
    source: string; path: string | null; container: HTMLElement; evidence: AnnotationDocument;
  } | null>(null);
  const editContinuityRef = useRef<{
    path: string; sessionKey: number; capture: HighlightCapture; previous: ObservedEditorChanges | null;
  } | null>(null);
  const pendingContinuityRef = useRef<{
    path: string; sessionKey: number; capture: HighlightCapture; changes: ObservedEditorChanges; openGeneration: number;
  } | null>(null);
  // A pending chain counts only for the file, edit session and open generation
  // that produced exactly this source.
  const ownedPendingContinuity = useCallback((path: string | null, source: string | null) => {
    const pending = pendingContinuityRef.current;
    return pending && pending.path === path && pending.changes.finalDocument === source
      && pending.sessionKey === editorSessionKeyRef.current
      && pending.openGeneration === getOpenOwnership().generation ? pending : null;
  }, [getOpenOwnership]);
  const editTransitionRef = useRef<EditTransition | null>(null);
  const editingFilePathRef = useRef<string | null>(null);
  const pendingExitReconciliationRef = useRef<PendingExitReconciliation | null>(null);
  const showConfirmDialogRef = useRef(showConfirmDialog);
  const showConflictDialogRef = useRef(showConflictDialog);
  const boundaryFlushInFlightRef = useRef(false);
  const flushBeforeContinuationRef = useRef<() => void>(() => {});
  const programmaticCloseRef = useRef<{ annotationVersion: number } | null>(null);
  const printCleanupControllerRef = useRef<ReturnType<typeof createPrintCleanupController> | null>(null);
  currentFilePathRef.current = filePath;
  currentFileIsDraftRef.current = currentFileIsDraft;
  loadedContentRef.current = content;
  currentPositionRef.current = {
    filePath,
    headingId: activeHeadingIdRef.current,
  };

  useEffect(() => {
    let active = true;
    currentFileIsDraftRef.current = false;
    setCurrentFileIsDraft(false);
    draftClassificationRef.current = null;
    if (!filePath) return;
    const promise = invoke<boolean>("is_draft_document", { path: filePath }).catch(() => false);
    draftClassificationRef.current = { path: filePath, promise };
    void promise.then((isDraft) => {
      if (!active || currentFilePathRef.current !== filePath) return;
      draftClassificationRef.current = null;
      currentFileIsDraftRef.current = isDraft;
      setCurrentFileIsDraft(isDraft);
    });
    return () => { active = false; };
  }, [filePath]);

  const handleCancelPendingOpen = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const keepFocus = focusChosenElsewhere(element => element === event.currentTarget);
    nextOpenRef.current = null;
    cancelPendingOpen();
    if (!keepFocus) mainScrollRef.current?.focus({ preventScroll: true });
    toast("Opening canceled.", "info");
  }, [cancelPendingOpen, toast]);

  useEffect(() => {
    const pending = pendingExitReconciliationRef.current;
    if (!pending) return;
    if (!filePath || toPathIdentityKey(filePath) !== toPathIdentityKey(pending.path)) {
      pendingExitReconciliationRef.current = null;
    }
  }, [filePath]);

  const getActiveHeadingId = useCallback(() => activeHeadingIdRef.current, []);

  // In-document search
  const search = useSearch(contentRef, reducedMotion);

  const [pendingSearchPassage, setPendingSearchPassage] = useState<{ path: string; passage: import("./types").SearchPassage } | null>(null);
  const [passageNotice, setPassageNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingSearchPassage || editing || pendingSearchPassage.path !== filePath || !contentRef.current) return;
    const frame = requestAnimationFrame(() => {
      const { passage } = pendingSearchPassage;
      let current = false;
      try {
        const doc = buildWorkspaceDoc({ path: filePath!, name: fileName!, relPath: fileName! }, content ?? "");
        current = textFingerprint(doc.bodyText) === passage.fingerprint;
      } catch { /* Reader may no longer support this document. */ }
      if (current && search.openPassage(passage)) {
        setSearchVisible(Boolean(passage.findQuery));
        setPassageNotice(passage.findQuery ? null : `Found words in this passage: ${passage.phrase}`);
        mainScrollRef.current?.focus({ preventScroll: true });
      } else {
        search.clear(); setSearchVisible(false);
        setPassageNotice(current
          ? "Search couldn't locate this passage in the displayed document. Try Find in Document to locate its text."
          : "This passage has changed since Search last read the document. Its search entry is being refreshed.");
        if (!current) workspaceIndex.reindex();
      }
      setPendingSearchPassage(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingSearchPassage, filePath, fileName, content, editing, search.openPassage, search.clear, workspaceIndex.reindex]);

  const requestFocus = useCallback((retainedSearchVisible: boolean, home?: { rowPath: string | null }) => {
    const path = getPublishedDocument().filePath;
    focusRequestRef.current = {
      documentKey: path ? toPathIdentityKey(path) : null,
      editorSessionKey: editorSessionKeyRef.current,
      openGeneration: getOpenOwnership().generation,
      actionId: nextActionAdmissionIdRef.current,
      searchVisible: retainedSearchVisible,
      home,
    };
  }, [getOpenOwnership, getPublishedDocument]);
  const requestReaderFocus = useCallback((retainedSearchVisible = false) => {
    requestFocus(retainedSearchVisible);
  }, [requestFocus]);

  const closeSearch = useCallback(() => {
    setSearchVisible(false);
    search.clear();
    if (!editingRef.current) requestReaderFocus();
  }, [requestReaderFocus, search.clear]);

  // --- Editing helpers ---

  const clearSavedFlash = useCallback(() => {
    if (savedFlashTimerRef.current) {
      clearTimeout(savedFlashTimerRef.current);
      savedFlashTimerRef.current = null;
    }
    setSavedFlash(false);
  }, []);

  const flashSaved = useCallback(() => {
    setSavedFlash(true);
    if (savedFlashTimerRef.current) clearTimeout(savedFlashTimerRef.current);
    savedFlashTimerRef.current = setTimeout(() => {
      savedFlashTimerRef.current = null;
      setSavedFlash(false);
    }, 1500);
  }, []);

  useEffect(() => {
    return () => {
      if (savedFlashTimerRef.current) clearTimeout(savedFlashTimerRef.current);
    };
  }, []);

  const openSaveConfirmation = useCallback((intent: SaveContinuationIntent) => {
    saveContinuationRef.current = { intent };
    showConfirmDialogRef.current = true;
    setShowConfirmDialog(true);
  }, []);

  const openConflictDialog = useCallback((intent: SaveContinuationIntent) => {
    saveContinuationRef.current = { intent };
    showConflictDialogRef.current = true;
    setShowConflictDialog(true);
  }, []);

  const clearPrintSession = useCallback(() => {
    if (printSessionRef.current?.nativePending || window.matchMedia?.("print").matches) return false;
    printSessionRef.current = null;
    printCleanupControllerRef.current?.disarm();
    if (printMountedRef.current) setPrintPhase(null);
    document.body.removeAttribute("data-printing");
    printDisposeRef.current?.();
    printDisposeRef.current = null;
    return true;
  }, []);

  const armPrintCleanup = useCallback(() => {
    if (!printCleanupControllerRef.current) {
      printCleanupControllerRef.current = createPrintCleanupController(clearPrintSession);
    }
    printCleanupControllerRef.current.arm();
  }, [clearPrintSession]);

  const handlePrint = useCallback(async () => {
    const root = contentRef.current;
    // Images are not in the DOM until authorized, so preparation would print
    // without them; refuse like any other in-flight transition.
    if (printSessionRef.current || !root || !isDocumentOpen(content)
      || editing || loading || presentationMode || documentTransitionInFlight
      || !imagesAuthorized) return;

    const session = { invoked: false, nativePending: false };
    printSessionRef.current = session;
    document.body.setAttribute("data-printing", "true");
    setPrintPhase("preparing");
    armPrintCleanup();

    try {
      await preparePrintDocument({ root });
      // Preparation belongs to this exact reader, even if a later operation
      // has already published a new document or entered the editor.
      if (printSessionRef.current !== session) return;
      if (contentRef.current !== root || !root.isConnected || editingRef.current
        || loadedContentRef.current !== content || currentFilePathRef.current !== filePath) {
        clearPrintSession();
        return;
      }
      const nativeCompletion = hasNativePrintCompletion();
      session.invoked = true;
      session.nativePending = nativeCompletion;
      flushSync(() => setPrintPhase("printing"));
      armPrintCleanup();
      await invokePrint(nativeCompletion);
      if (printSessionRef.current !== session) return;
      session.nativePending = false;
      if (nativeCompletion) printCleanupControllerRef.current?.check();
    } catch (err) {
      if (printSessionRef.current !== session) return;
      session.nativePending = false;
      console.warn("[print] Failed to print document:", err);
      printCleanupControllerRef.current?.check();
      if (printMountedRef.current) toast("Couldn't print document. Please try again.", "error");
    }
  }, [armPrintCleanup, clearPrintSession, content, filePath, editing, loading,
    presentationMode, documentTransitionInFlight, imagesAuthorized, toast]);

  // Invalidate pending preparation before a changed reader can be printed.
  useLayoutEffect(() => {
    if (!printSessionRef.current?.invoked) clearPrintSession();
  }, [content, filePath, fileType, editing, loading, presentationMode, documentTransitionInFlight, settings, theme, clearPrintSession]);

  const saveCurrentEdits = useCallback(async (
    options: SaveCurrentEditsOptions = {},
  ): Promise<EditorSaveOutcome> => {
    // Draft adoption can finish before the next render updates this callback.
    const filePath = editingFilePathRef.current;
    const result = filePath && !options.saveAs
      ? await editor.save(filePath, {
        force: options.forceOverwrite ?? false,
        quiet: options.quiet ?? false,
      })
      : !filePath && options.quiet
        ? await editor.createDraft()
        : await editor.saveAs(fileName || "Untitled.md", filePath);
    if (adoptsWrittenDestination(result)) {
      editingFilePathRef.current = result.file.canonicalPath;
      adoptSavedFile(result.file);
      workspaceIndex.updateSaved(result.file.canonicalPath, result.file.content, result.file.revision,
        (!filePath && !!options.quiet) || (result.file.canonicalPath === filePath && currentFileIsDraftRef.current));
      if (result.file.canonicalPath !== filePath) {
        // Record the destination here, not only from the effect on the
        // published path: a departure waiting on this save may replace that
        // path before the effect runs.
        if (recentFilesStatus === "ready") addRecent(result.file.canonicalPath, result.file.name);
        if (isSuccessfulSave(result.status)) {
          const path = result.file.canonicalPath;
          toast(`Saved in ${path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))) || path}`, "success");
        }
      }
    }

    return result;
  }, [workspaceIndex.updateSaved, addRecent, adoptSavedFile, editor.createDraft, editor.save, editor.saveAs, fileName, recentFilesStatus, toast]);

  const performAutosave = useCallback(async () => {
    const result = await saveCurrentEdits({ quiet: true });
    if (isSuccessfulSave(result.status)) {
      saveSuccessCountRef.current += 1;
      flashSaved();
    }
    return result.status;
  }, [flashSaved, saveCurrentEdits]);

  const editorPersistenceActive = editing
    && !showConfirmDialog
    && !showConflictDialog;

  const {
    autosaveIssue,
    flushAutosave,
    cancelAutosaveAndWait,
    clearAutosaveIssue,
    recordSaveResult,
    rearmAutosave,
  } = usePersistenceCoordinator({
    autosaveActive: editorPersistenceActive
      && editor.externalChange === null
      && editor.recoveryPath === null
      && !editor.savePathBlocked,
    dirty: editor.dirty,
    sessionKey: editorSessionKey,
    documentIdentity: documentOpen ? filePath ?? "new" : null,
    captureBuffer: editor.captureSnapshotBuffer,
    bufferVersion: editor.buffer,
    onAutosave: performAutosave,
    getSaveErrorRecovery: editor.getSaveErrorRecovery,
  });
  let saveWarning = autosaveIssue?.message ?? null;
  // The Save dialog holds the save lock without writing, and Make a copy runs
  // from Read, where the header has no save label.
  const showSaveProgress = editing && editor.saving && !editor.choosingSaveLocation;
  if (editor.externalChange) {
    saveWarning = AUTOSAVE_OUTSIDE_CHANGE_WARNING;
  } else if (autosaveIssue?.kind === "error" && (editor.saveErrorRecovery === "save-as" || editor.savePathBlocked)) {
    saveWarning = "Autosave is paused. Use Save As… to save.";
  }

  const getReconciliationSnapshot = useCallback((): ReconciliationSnapshot | null => {
    const published = getPublishedDocument();
    const path = published.filePath;
    if (path === null || published.content === null) return null;

    const ownership = getOpenOwnership();
    const common = {
      documentId: toPathIdentityKey(path),
      filePath: path,
      publishedRevision: published.fileRevision,
      ownershipToken: `${ownership.generation}:${nextActionAdmissionIdRef.current}:${editorSessionKeyRef.current}`,
      userOpenInFlight: ownership.userOpenInFlight,
      guardedActionInFlight: actionAdmissionOwnerRef.current !== null || isPrintInvoked(),
    };

    if (!editingRef.current) {
      return {
        ...common,
        sessionId: ownership.generation,
        mode: "reader",
        content: published.content,
        dirty: false,
        expectedRevision: null,
        saveInFlight: false,
      };
    }

    const editorState = editor.getReconciliationState();
    if (
      !editorState
      || !editingFilePathRef.current
      || toPathIdentityKey(editingFilePathRef.current) !== common.documentId
    ) {
      return null;
    }
    return {
      ...common,
      sessionId: editorState.sessionId,
      mode: "editor",
      content: editorState.content,
      dirty: editorState.dirty,
      expectedRevision: editorState.expectedRevision,
      saveInFlight: editorState.saveInFlight,
    };
  }, [editor.getReconciliationState, getOpenOwnership, getPublishedDocument]);

  const probeForReconciliation = useCallback(async (
    snapshot: ReconciliationSnapshot,
  ): Promise<ReconciliationProbeResult> => {
    return probeDocumentForReconciliation(snapshot.filePath);
  }, []);

  const applyReconciliationDecision = useCallback((
    decision: ReconciliationDecision,
    signal: ReconciliationSignal,
  ) => {
    // A watcher probe can already be active when watcher setup settles and
    // queues the editor-exit probe. Until that queued owner completes, every
    // reload for this document must preserve the captured editor source anchor.
    const pendingExit = pendingExitReconciliationRef.current;
    const preserveReaderPosition = (documentId: string) => {
      if (pendingExit?.readerTarget) {
        setPendingReaderTarget({
          kind: "source",
          source: pendingExit.readerTarget.source,
          viewportOffsetPx: pendingExit.readerTarget.viewportOffsetPx,
          screenTopPx: pendingExit.screenTopPx,
          documentKey: documentId,
          editorSessionKey: pendingExit.editorSessionKey,
        });
        return;
      }

      const headingId = activeHeadingIdRef.current;
      setPendingReaderTarget(headingId ? {
        kind: "heading",
        headingId,
        documentKey: documentId,
      } : null);
    };

    switch (decision.kind) {
      case "no-change":
        clearReconciliationError();
        break;
      case "refresh-equal-revision":
        if (decision.mode === "editor") {
          let refreshed: boolean;
          if (decision.dirty) {
            if (decision.capturedExpectedRevision === null) return;
            refreshed = editor.refreshDirtyExpectedRevision(
              decision.sessionId,
              decision.capturedExpectedRevision,
              decision.revision,
            );
          } else {
            refreshed = editor.refreshCleanExpectedRevision(
              decision.sessionId,
              decision.capturedContent,
              decision.capturedExpectedRevision,
              decision.revision,
            );
          }
          if (!refreshed) return;
        }
        refreshReconciledRevision(decision.revision);
        break;
      case "reload-reader":
        preserveReaderPosition(decision.documentId);
        adoptReconciledDocument(decision.document);
        break;
      case "refresh-clean-editor": {
        const refreshed = editor.refreshCleanBuffer(
          decision.sessionId,
          decision.capturedContent,
          decision.capturedExpectedRevision,
          decision.document.content,
          decision.document.revision,
          (capturedDocument, externalDocument) => (
            editorSurfaceRef.current?.adoptExternalDocument(
              capturedDocument,
              externalDocument,
            ) ?? false
          ),
        );
        if (!refreshed) return;
        adoptReconciledDocument(decision.document);
        break;
      }
      case "protect-dirty-editor":
        editor.protectFromExternalChange(decision.sessionId, "changed");
        clearReconciliationError();
        break;
      case "recover-unavailable":
        reportReconciliationError(decision.error);
        break;
      case "stale-noop":
        return;
    }

    if (signal === "editor-exit") pendingExitReconciliationRef.current = null;
  }, [
    adoptReconciledDocument,
    clearReconciliationError,
    editor.refreshDirtyExpectedRevision,
    editor.refreshCleanExpectedRevision,
    editor.refreshCleanBuffer,
    editor.protectFromExternalChange,
    refreshReconciledRevision,
    reportReconciliationError,
  ]);

  const {
    scheduleReconciliation,
    requestReconciliation,
    resumeDeferredReconciliation,
    supersedeReconciliation,
  } = useDocumentReconciliation({
    presentationActive: presentationMode,
    getSnapshot: getReconciliationSnapshot,
    probe: probeForReconciliation,
    applyDecision: applyReconciliationDecision,
  });

  useEffect(() => {
    if (printPhase === null && !editor.saving) resumeDeferredReconciliation();
  }, [printPhase, editor.saving, resumeDeferredReconciliation]);

  // An awaited step can outlast the editor session that requested it: the
  // document may have been swapped and a new session begun. Callers holding a
  // file path in their closure must recheck before acting on that path.
  const editorSessionIsCurrent = useCallback((sessionKey: number) =>
    editingRef.current && editorSessionKeyRef.current === sessionKey, []);

  const saveCurrentEditsForSession = useCallback(async (
    options: SaveCurrentEditsOptions = {},
  ): Promise<EditorSaveOutcome> => {
    const sessionKey = editorSessionKeyRef.current;
    const result = await saveCurrentEdits(options);
    if (!editorSessionIsCurrent(sessionKey)) return { status: "stale" };
    // Flush edits that arrived while the write resolved before a caller
    // treats the saved text as permission to leave.
    if (result.status === "saved" && flushAndReadDirty()) return { ...result, status: "saved-with-newer-edits" };
    return result;
  }, [editorSessionIsCurrent, flushAndReadDirty, saveCurrentEdits]);

  const retireDraft = useCallback(async (draft: RetiringDraft | null, saved: SavedFileSnapshot) => {
    if (!draft) return;
    const name = pathFileName(draft.path);
    // Annotations belong to the draft's path. Deleting an annotated draft would
    // hide its notes and let the next draft with that name inherit them.
    if (toPathIdentityKey(draft.path) !== toPathIdentityKey(saved.canonicalPath)) {
      const annotations = annotationRecordState(draft.path);
      if (annotations !== "empty") {
        toast(annotations === "annotated"
          ? `Your highlights, notes, and bookmarks remain in the kept draft ${name}.`
          : `Bindars kept the draft ${name} because it couldn't confirm whether it has highlights, notes, or bookmarks.`, "info");
        return;
      }
    }
    if (!draft.revision) {
      console.warn("[drafts] Kept the old draft because its last-known revision is unavailable:", draft.path);
      return;
    }
    try {
      // The native side retains the draft unless both files still hold the
      // bytes these revisions describe; a draft changed by another program may
      // be the only copy of that text.
      const retirement = await invoke<DraftRetirement>("delete_draft_document", {
        path: draft.path,
        savedPath: saved.canonicalPath,
        draftRevision: draft.revision,
        savedRevision: saved.revision,
      });
      if (retirement === "removed") { removeRecent(draft.path); workspaceIndex.removeDocument(draft.path); }
      if (retirement === "kept") {
        toast(`Bindars kept the draft ${name} because it or the new file changed outside Bindars during the save.`, "info");
      }
    } catch (error) {
      console.warn("[drafts] Saved the document but could not remove its old draft:", error);
    }
  }, [annotationRecordState, removeRecent, toast, workspaceIndex.removeDocument]);

  // Every manual save runs through here so a departure can wait until the save
  // has recorded its outcome. Overlapping saves join rather than replace: a
  // later Save that finishes first (clean buffer, or refused by the write lock)
  // must not release the wait for an earlier save still writing. Autosaves are
  // joined through the coordinator.
  const manualSaveRef = useRef<Promise<void> | null>(null);
  const runManualSave = useCallback(async (operation: () => Promise<void>) => {
    const run = operation();
    const settled = Promise.all([manualSaveRef.current, run.then(() => undefined, () => undefined)])
      .then(() => undefined);
    manualSaveRef.current = settled;
    void settled.then(() => {
      if (manualSaveRef.current === settled) manualSaveRef.current = null;
    });
    await run;
  }, []);

  // Shared tail of Save and Save As: record the outcome, report it, then retire
  // a draft the save moved elsewhere. A failed Save As away from a draft must
  // not pause the draft's own autosave; a failure writing the active document does.
  const finishManualSave = useCallback(async (result: EditorSaveOutcome, draft: RetiringDraft | null) => {
    const failedDraftSaveAs = draft !== null && (result.status === "error" || result.status === "conflict");
    if (!failedDraftSaveAs) recordSaveResult(result.status, { manual: true });
    if (result.status === "conflict" && !failedDraftSaveAs) openConflictDialog("stay-editing");
    if (!adoptsWrittenDestination(result)) return;
    if (isSuccessfulSave(result.status)) {
      saveSuccessCountRef.current += 1;
      flashSaved();
    }
    await retireDraft(draft, result.file);
  }, [flashSaved, openConflictDialog, recordSaveResult, retireDraft]);

  // The draft as Bindars last read or wrote it. Captured after autosave has
  // settled and before Save As moves the editor to its destination.
  const retiringDraft = useCallback((draftPath: string | null): RetiringDraft | null => (
    draftPath ? { path: draftPath, revision: getPublishedDocument().fileRevision } : null
  ), [getPublishedDocument]);

  const handleSave = useCallback(() => {
    // A save decision dialog owns the next save; starting another write under
    // it would leave its Save button nothing to do but cancel.
    if (
      actionAdmissionOwnerRef.current !== null
      || showConfirmDialogRef.current
      || showConflictDialogRef.current
    ) return;
    return runManualSave(async () => {
      let draftPath = currentFileIsDraftRef.current ? filePath : null;
      const sessionKey = editorSessionKeyRef.current;
      try {
        const pendingIssue = await cancelAutosaveAndWait();
        // Waiting on the autosave can outlast this session (undo to clean, open
        // another file, start editing it). This closure's file path belongs to
        // the old session, so a superseded Save must not run against it.
        if (!editorSessionIsCurrent(sessionKey) || actionAdmissionOwnerRef.current !== null) return;
        const pathAfterAutosave = getPublishedDocument().filePath;
        if (filePath && pathAfterAutosave !== filePath) return;
        // Handle pending classification, the first draft published before its
        // effect ran, or an already resolved flag. Ordinary saves reuse the
        // existing classification; only the first-draft gap needs a new lookup.
        if (pathAfterAutosave && !draftPath) {
          const classification = draftClassificationRef.current;
          if (classification?.path === pathAfterAutosave) {
            if (await classification.promise) draftPath = pathAfterAutosave;
          } else if (!filePath) {
            // Autosave may publish the first draft before its classification effect runs.
            try {
              if (await invoke<boolean>("is_draft_document", { path: pathAfterAutosave })) {
                draftPath = pathAfterAutosave;
              }
            } catch {
              // A failed lookup keeps the ordinary save behavior available.
            }
          } else if (currentFilePathRef.current === pathAfterAutosave && currentFileIsDraftRef.current) {
            draftPath = pathAfterAutosave;
          }
          if (!editorSessionIsCurrent(sessionKey) || actionAdmissionOwnerRef.current !== null) return;
          if (getPublishedDocument().filePath !== pathAfterAutosave) return;
        }
        if (pendingIssue?.kind === "conflict") {
          openConflictDialog("stay-editing");
          return;
        }
        if (filePath && !draftPath && !flushAndReadDirty()) {
          clearAutosaveIssue();
          flashSaved();
          return;
        }

        const draft = retiringDraft(draftPath);
        await finishManualSave(await saveCurrentEditsForSession({ saveAs: draft !== null }), draft);
      } finally {
        rearmAutosave();
      }
    });
  }, [cancelAutosaveAndWait, clearAutosaveIssue, editorSessionIsCurrent, filePath, finishManualSave, flashSaved, flushAndReadDirty, getPublishedDocument, openConflictDialog, rearmAutosave, retiringDraft, runManualSave, saveCurrentEditsForSession]);

  const handleSaveAsAfterError = useCallback(() => {
    if (actionAdmissionOwnerRef.current !== null) return;
    return runManualSave(async () => {
      const draftPath = currentFileIsDraftRef.current ? filePath : null;
      const sessionKey = editorSessionKeyRef.current;
      try {
        await cancelAutosaveAndWait();
        if (!editorSessionIsCurrent(sessionKey) || actionAdmissionOwnerRef.current !== null) return;

        const draft = retiringDraft(draftPath);
        await finishManualSave(await saveCurrentEditsForSession({ saveAs: true }), draft);
      } finally {
        rearmAutosave();
      }
    });
  }, [cancelAutosaveAndWait, editorSessionIsCurrent, filePath, finishManualSave, rearmAutosave, retiringDraft, runManualSave, saveCurrentEditsForSession]);

  const beginEditSession = useCallback((
    initialContent: string,
    revision: FileRevision | null,
    path: string | null,
    readerAnchor: ReaderAnchor | null = null,
  ) => {
    const reader = readerEvidenceRef.current;
    const sameReader = !editingRef.current && fileType === "markdown" && path !== null
      && getPublishedDocument().filePath === path && getPublishedDocument().content === initialContent;
    // A rapid toggle can precede reader hashing/painting. Carry only an exact,
    // still-owned observed chain; never infer identity from the new text.
    const previous = sameReader ? ownedPendingContinuity(path, initialContent) : null;
    const readyCapture = highlights.length > 0 && sameReader && reader?.path === path && reader.source === initialContent
      && reader.container === contentRef.current
      ? captureHighlightBlocks(reader.container, initialContent, reader.evidence, highlights)
      : null;
    const capture = readyCapture ?? previous?.capture ?? null;
    readerEvidenceRef.current = null;
    pendingContinuityRef.current = null;
    pendingNoteScrollRef.current = null;
    supersedeReconciliation();
    pendingExitReconciliationRef.current = null;
    supersedePendingOpen();
    const nextSessionKey = editorSessionKeyRef.current + 1;
    editorSessionKeyRef.current = nextSessionKey;
    editContinuityRef.current = capture && path ? {
      path, sessionKey: nextSessionKey, capture, previous: readyCapture ? null : previous?.changes ?? null,
    } : null;
    const initialEditorTarget = readerAnchor?.source ?? { line: 1, column: 1 };
    // Open Edit with the anchor at its height on screen in Read. Measuring from the
    // screen absorbs the hint strip and a header that wraps differently in Edit.
    const screenTopPx = readerAnchor && mainScrollRef.current
      ? mainScrollRef.current.getBoundingClientRect().top + readerAnchor.viewportOffsetPx : null;
    editor.enterEditMode(initialContent, revision);
    editingFilePathRef.current = path;
    editTransitionRef.current = {
      editorSessionKey: nextSessionKey,
      initialEditorTarget,
      originalReaderAnchor: readerAnchor,
    };
    setPendingReaderTarget(null);
    setEditorInitialPosition({ source: initialEditorTarget, screenTopPx });
    setEditing(true);
    setEditorSessionKey(nextSessionKey);
    editingRef.current = true;
    showConflictDialogRef.current = false;
    setShowConflictDialog(false);
    saveContinuationRef.current = null;
    clearSavedFlash();
    if (searchVisible) closeSearch();
  }, [clearSavedFlash, closeSearch, editor.enterEditMode, searchVisible, supersedePendingOpen, supersedeReconciliation, fileType, getPublishedDocument, ownedPendingContinuity, highlights]);

  const enterEditMode = useCallback(() => {
    if (
      documentTransitionInFlightRef.current
      || !isDocumentOpen(content)
      || !canEnterEditMode({
        documentOpen: true,
        editing,
        loading,
        documentTransitionInFlight,
      })
    ) return;
    const readerAnchor = contentRef.current && mainScrollRef.current
      ? captureReaderAnchor(contentRef.current, mainScrollRef.current, activeHeadingIdRef.current, content)
      : null;
    beginEditSession(content, fileRevision, filePath, readerAnchor);
  }, [beginEditSession, content, documentTransitionInFlight, editing, filePath, fileRevision, loading]);

  const resetEditSession = useCallback(() => {
    editContinuityRef.current = null;
    pendingContinuityRef.current = null;
    readerEvidenceRef.current = null;
    supersedeReconciliation();
    editor.exitEditMode();
    editingFilePathRef.current = null;
    editTransitionRef.current = null;
    setPendingReaderTarget(null);
    setEditorInitialPosition(null);
    setEditing(false);
    clearAutosaveIssue();
    clearSavedFlash();
    editingRef.current = false;
    saveContinuationRef.current = null;
  }, [clearAutosaveIssue, clearSavedFlash, editor.exitEditMode, supersedeReconciliation]);

  const publishSourceReaderTarget = useCallback((
    readerTarget: ReaderAnchor | null,
    screenTopPx: number | null,
    documentKey: string | null,
    editorSessionKey: number,
  ) => {
    if (!readerTarget || editorSessionKeyRef.current !== editorSessionKey) return;
    setPendingReaderTarget({
      kind: "source",
      source: readerTarget.source,
      viewportOffsetPx: readerTarget.viewportOffsetPx,
      screenTopPx,
      documentKey,
      editorSessionKey,
    });
  }, []);

  const captureOwnedEditContinuity = useCallback(() => {
    const continuity = editContinuityRef.current;
    const observed = editorSurfaceRef.current?.captureChanges();
    const changes = observed && continuity?.previous ? joinObservedChanges(continuity.previous, observed) : observed;
    const published = getPublishedDocument();
    if (!continuity || !changes || continuity.path !== editingFilePathRef.current
      || continuity.sessionKey !== editorSessionKeyRef.current || continuity.capture.source !== changes.initialDocument
      || published.filePath !== continuity.path || published.content !== changes.finalDocument) return null;
    return { ...continuity, changes, openGeneration: getOpenOwnership().generation };
  }, [getPublishedDocument, getOpenOwnership]);

  const exitEditMode = useCallback((positionOutcome: EditExitPositionOutcome = "none") => {
    const transition = editTransitionRef.current;
    const continuity = positionOutcome === "clean" || positionOutcome === "saved" ? captureOwnedEditContinuity() : null;
    const surfacePosition = positionOutcome === "clean" || positionOutcome === "saved"
      ? editorSurfaceRef.current?.capturePosition() ?? null
      : null;
    let readerTarget: ReaderAnchor | null = null;
    let movedScreenTopPx: number | null = null;
    if (transition && positionOutcome !== "none") {
      readerTarget = transition.originalReaderAnchor;
      if (surfacePosition && (surfacePosition.viewportMoved
        || !sameSourcePoint(surfacePosition.cursor, transition.initialEditorTarget))) {
        const viewport = surfacePosition.viewportMoved ? surfacePosition.viewport : null;
        readerTarget = {
          source: viewport ?? surfacePosition.cursor,
          // Moved positions restore by block because editor and reader wrapping differ: at the
          // line's height in Edit when Read's block starts on that line, else at the top.
          viewportOffsetPx: 0,
        };
        movedScreenTopPx = viewport ? surfacePosition.viewportTopPx : surfacePosition.cursorTopPx;
      }
    }

    const sessionKey = transition?.editorSessionKey ?? editorSessionKeyRef.current;
    const exitPath = editingFilePathRef.current;
    const documentKey = exitPath ? toPathIdentityKey(exitPath) : null;
    resetEditSession();
    pendingContinuityRef.current = continuity;

    publishSourceReaderTarget(readerTarget, movedScreenTopPx, documentKey, sessionKey);
    if (positionOutcome !== "none") requestReaderFocus();

    // Reconciliation starts only after the watcher attempt settles. That closes
    // the read-before-watch gap while still reconciling when watching fails.
    if (exitPath) {
      pendingExitReconciliationRef.current = {
        path: exitPath,
        readerTarget,
        screenTopPx: movedScreenTopPx,
        editorSessionKey: sessionKey,
      };
    }
  }, [captureOwnedEditContinuity, publishSourceReaderTarget, requestReaderFocus, resetEditSession]);

  // A clean or saved departure keeps its observed chain for the admitted action
  // to persist. The frozen changes outlive the editor, so it closes as before.
  const leaveEditKeepingContinuity = useCallback((leave: () => void) => {
    const continuity = captureOwnedEditContinuity();
    leave();
    pendingContinuityRef.current = continuity;
  }, [captureOwnedEditContinuity]);

  // Frozen for the app's lifetime: the running platform cannot change, and
  // the close guard's window policy must stay stable across re-renders.
  const closePolicy = useMemo(() => windowClosePolicy(detectShortcutPlatform()), []);

  const beginActionAdmission = useCallback((action: PendingAction): ActionAdmissionId | null => {
    if (actionAdmissionOwnerRef.current !== null) return null;
    pendingNoteScrollRef.current = null;
    const admissionId = nextActionAdmissionIdRef.current + 1;
    nextActionAdmissionIdRef.current = admissionId;
    actionAdmissionOwnerRef.current = admissionId;
    admittedActionRef.current = action;
    if (action.kind !== "close-window" && action.kind !== "quit-app") {
      startupRestoreSupersededRef.current = true;
    }
    const blocksDocumentEntry = action.kind !== "close-window";
    documentTransitionInFlightRef.current = blocksDocumentEntry;
    setActionAdmissionInFlight(true);
    setDocumentTransitionInFlight(blocksDocumentEntry);
    return admissionId;
  }, []);

  const finishActionAdmission = useCallback((admissionId: ActionAdmissionId) => {
    if (actionAdmissionOwnerRef.current !== admissionId) return;
    actionAdmissionOwnerRef.current = null;
    admittedActionRef.current = null;
    documentTransitionInFlightRef.current = false;
    setActionAdmissionInFlight(false);
    setDocumentTransitionInFlight(false);
    // Consume once, even if the guard refuses the replay.
    const nextOpen = nextOpenRef.current;
    nextOpenRef.current = null;
    if (nextOpen) guardActionRef.current(nextOpen);
    resumeDeferredReconciliation();
  }, [resumeDeferredReconciliation]);

  const cancelPendingAction = useCallback(() => {
    const admitted = pendingActionRef.current;
    pendingActionRef.current = null;
    if (admitted) finishActionAdmission(admitted.admissionId);
  }, [finishActionAdmission]);

  const persistDepartureContinuity = useCallback(async () => {
    const published = getPublishedDocument();
    const pending = ownedPendingContinuity(published.filePath, published.content);
    if (!pending) return;
    try {
      const claims = await departureClaims(pending.capture, pending.changes);
      if (getPublishedDocument() === published) recordDepartureClaims(claims);
    } catch {
      // Continuity is optional; the existing save/exit guard still owns departure.
    }
  }, [getPublishedDocument, ownedPendingContinuity, recordDepartureClaims]);

  const executeAdmittedAction = useCallback((admitted: AdmittedAction) => {
    void (async () => {
      const openedFromWelcome = Boolean(document.querySelector(".empty-state"));
      try {
        const terminating = admitted.action.kind === "quit-app" || (admitted.action.kind === "close-window" && closePolicy !== "hide");
        // Commit the note buffer while its originating document can still mutate.
        flushSync(() => flushAnnotationNoteRef.current?.());
        await persistDepartureContinuity();
        if (terminating) {
          setAnnotationsLocked(true);
          if (!await annotationExit.requestExit()) return;
        }
        await executePendingActionRef.current(admitted.action, getAnnotationMutationVersion());
        // Welcome disappears after any successful document entry. Preserve a
        // user's focus choice on a surviving control outside that surface.
        const focusMovedOutsideWelcome = focusChosenElsewhere(element => Boolean(element.closest(".empty-state")));
        if (openedFromWelcome && isDocumentOpen(getPublishedDocument().content)
          && actionAdmissionOwnerRef.current === admitted.admissionId && !focusMovedOutsideWelcome) {
          requestReaderFocus();
        }
      } catch (error) {
        console.error("[action-guard] Admitted action failed:", error);
      } finally {
        setAnnotationsLocked(false);
        finishActionAdmission(admitted.admissionId);
      }
    })();
  }, [persistDepartureContinuity, finishActionAdmission, closePolicy, annotationExit.requestExit, setAnnotationsLocked, getAnnotationMutationVersion, getPublishedDocument, requestReaderFocus]);

  const resolvePendingAction = useCallback(() => {
    const admitted = pendingActionRef.current;
    pendingActionRef.current = null;
    if (admitted) executeAdmittedAction(admitted);
  }, [executeAdmittedAction]);

  const continueAfterSuccessfulSave = useCallback((intent: SaveContinuationIntent, showSavedInRead = false) => {
    saveContinuationRef.current = null;
    if (intent === "stay-editing") return;
    const leavingToOtherAction = pendingActionRef.current !== null;
    if (editingRef.current) {
      if (leavingToOtherAction) leaveEditKeepingContinuity(() => exitEditMode("none"));
      else exitEditMode("saved");
    }
    editingRef.current = false;
    if (!leavingToOtherAction && showSavedInRead) flashSaved();
    resolvePendingAction();
  }, [exitEditMode, flashSaved, leaveEditKeepingContinuity, resolvePendingAction]);

  const discardEditsAndContinue = useCallback(() => {
    saveContinuationRef.current = null;
    // Exiting edit mode re-reads the current file from disk.
    exitEditMode(pendingActionRef.current ? "none" : "discarded");
    editingRef.current = false;
    resolvePendingAction();
  }, [exitEditMode, resolvePendingAction]);

  const flushBeforeContinuation = useCallback(async () => {
    if (boundaryFlushInFlightRef.current) return;
    boundaryFlushInFlightRef.current = true;
    const sessionKey = editorSessionKeyRef.current;
    const pending = pendingActionRef.current;
    const savesBeforeExit = saveSuccessCountRef.current;
    try {
      // Saves that began before or during this departure must finish first: a
      // manual save until it has recorded its outcome, an autosave by joining
      // it in flushAutosave. Leaving Edit takes no admission, so a Save pressed
      // while the autosave is joined can register meanwhile and starts another
      // round; admitted departures already refuse Save. Only after every write
      // has rebased the dirty comparison can the live buffer say whether
      // anything is still unsaved.
      let result: EditorSaveResult | null;
      do {
        while (manualSaveRef.current) await manualSaveRef.current;
        // A dialog's Save that settled meanwhile owns what happens next: it ran
        // or cancelled this departure, or asked its own question.
        if (pendingActionRef.current !== pending) return;
        if (showConflictDialogRef.current) {
          openConflictDialog("continue");
          return;
        }
        if (showConfirmDialogRef.current) {
          openSaveConfirmation("continue");
          return;
        }
        result = await flushAutosave();
      } while (manualSaveRef.current);
      if (!editorSessionIsCurrent(sessionKey)) {
        // The session ended while waiting. A Save continuation may already have
        // run the pending action; one still pending must not run over a newer
        // session, which wins as it does for a stale close or quit.
        if (editingRef.current) cancelPendingAction();
        else resolvePendingAction();
        return;
      }
      if (result === "conflict") {
        openConflictDialog("continue");
        return;
      }
      if (!flushAndReadDirty()) {
        const savedDuringExit = saveSuccessCountRef.current > savesBeforeExit
          || Boolean(result && isSuccessfulSave(result));
        continueAfterSuccessfulSave("continue", savedDuringExit);
        return;
      }
      openSaveConfirmation("continue");
    } catch (error) {
      console.error("[action-guard] Failed to flush before continuing:", error);
      cancelPendingAction();
      toast("Couldn't finish the current file action. Your document is still open.", "error");
    } finally {
      boundaryFlushInFlightRef.current = false;
    }
  }, [cancelPendingAction, continueAfterSuccessfulSave, editorSessionIsCurrent, flushAndReadDirty, flushAutosave, openConflictDialog, openSaveConfirmation, resolvePendingAction, toast]);
  // The native close listener is registered once; this mirror keeps its async
  // autosave boundary pointed at the current session and save callbacks.
  flushBeforeContinuationRef.current = () => {
    void flushBeforeContinuation();
  };

  // The one departure rule: leaving is immediate only when the live buffer is
  // clean and no save for this session is still running. Everything else goes
  // through flushBeforeContinuation, which waits, flushes, and decides.
  const departureNeedsSettlement = useCallback(
    () => flushAndReadDirty() || editor.saveInFlight() || manualSaveRef.current !== null,
    [editor.saveInFlight, flushAndReadDirty],
  );

  const guardedExitEditMode = useCallback(() => {
    if (
      !editing
      || actionAdmissionOwnerRef.current !== null
      || boundaryFlushInFlightRef.current
    ) return;
    if (!departureNeedsSettlement()) {
      exitEditMode("clean");
      return;
    }
    void flushBeforeContinuation();
  }, [departureNeedsSettlement, editing, exitEditMode, flushBeforeContinuation]);

  const toggleEditMode = useCallback(() => {
    if (isPrintInvoked()) return;
    if (editing) {
      guardedExitEditMode();
    } else {
      enterEditMode();
    }
  }, [editing, guardedExitEditMode, enterEditMode]);

  // Guard: run an action only if editor is clean, else flush pending autosave.
  const guardAction = useCallback((action: PendingAction): GuardAdmission => {
    // Quit is the one action admitted during an invoked print. Cmd-Q arrives
    // here from the native menu, not the keydown handler, and it is the only
    // escape if native completion never arrives. The quit continuation still
    // runs the unsaved-document decision and any pending annotation decision.
    if (isPrintInvoked() && action.kind !== "quit-app") return "busy";
    if (
      actionAdmissionOwnerRef.current !== null
      || pendingActionRef.current
      || boundaryFlushInFlightRef.current
      || showConfirmDialogRef.current
      || showConflictDialogRef.current
    ) {
      return "busy";
    }
    const decision = decideEditNavigation({
      editing: editingRef.current,
      dirty: departureNeedsSettlement(),
      confirmDialogOpen: showConfirmDialogRef.current,
      conflictDialogOpen: showConflictDialogRef.current,
    });

    if (decision === "ignore") return "busy";
    const admissionId = beginActionAdmission(action);
    if (admissionId === null) return "busy";
    const admitted = { action, admissionId };
    if (presentationMode) {
      // Exit presentation inline — navigation will replace content anyway,
      // so no deferred reload needed.
      setPresentationMode(false);
      setCurrentSlide(0);
      slidesRef.current = [];
      supersedeReconciliation();
    }
    if (decision === "run-after-exit") {
      leaveEditKeepingContinuity(resetEditSession);
      executeAdmittedAction(admitted);
      return "accepted";
    }
    if (decision === "run") {
      executeAdmittedAction(admitted);
      return "accepted";
    }
    pendingActionRef.current = admitted;
    void flushBeforeContinuation();
    return "accepted";
  }, [beginActionAdmission, departureNeedsSettlement, executeAdmittedAction, presentationMode, leaveEditKeepingContinuity, resetEditSession, flushBeforeContinuation, supersedeReconciliation]);
  // The native close and quit listeners are registered once; these mirrors
  // keep them pointed at the current guard admission.
  guardActionRef.current = guardAction;

  const guardSidebarOpen = useCallback((action: Extract<PendingAction, { kind: "open-recent" | "navigate" }>) => {
    if (guardAction(action) !== "busy") return;
    const admitted = admittedActionRef.current;
    if (actionAdmissionOwnerRef.current === null || !admitted
      || pendingActionRef.current || boundaryFlushInFlightRef.current
      || showConfirmDialogRef.current || showConflictDialogRef.current || isPrintInvoked()) return;

    switch (admitted.kind) {
      case "open-recent":
      case "navigate":
      case "open-workspace-hit":
      case "open-file-path":
      case "go-back":
      case "go-forward":
      case "go-home": {
        const target = "path" in admitted ? admitted.path : openingPath;
        nextOpenRef.current = target && toPathIdentityKey(target) === toPathIdentityKey(action.path) ? null : action;
        break;
      }
    }
  }, [guardAction, openingPath]);

  const handleConfirmDiscard = useCallback(() => {
    setShowConfirmDialog(false);
    setShowConflictDialog(false);
    showConfirmDialogRef.current = false;
    showConflictDialogRef.current = false;
    discardEditsAndContinue();
  }, [discardEditsAndContinue]);

  const confirmUsesSaveAs = editor.saveErrorRecovery === "save-as"
    || editor.savePathBlocked
    || Boolean(autosaveIssue?.requiresSaveAs);

  const handleConfirmSave = useCallback(() => {
    const continuation = saveContinuationRef.current;
    if (!continuation) return;
    const useSaveAs = confirmUsesSaveAs;
    setShowConfirmDialog(false);
    showConfirmDialogRef.current = false;

    return runManualSave(async () => {
      const sessionKey = editorSessionKeyRef.current;
      const draftPath = currentFileIsDraftRef.current ? filePath : null;
      const draft = useSaveAs ? retiringDraft(draftPath) : null;
      try {
        const result = await saveCurrentEditsForSession(useSaveAs ? { saveAs: true } : {});
        let { status } = result;
        if (status === "stale" || saveContinuationRef.current !== continuation) return;
        const failedDraftSaveAs = draft !== null && (status === "error" || status === "conflict");
        if (!failedDraftSaveAs) recordSaveResult(status, { manual: true });
        if (isSuccessfulSave(status)) saveSuccessCountRef.current += 1;
        if (draft && adoptsWrittenDestination(result)) {
          await retireDraft(draft, result.file);
          if (!editorSessionIsCurrent(sessionKey) || saveContinuationRef.current !== continuation) return;
          if (status === "saved" && flushAndReadDirty()) status = "saved-with-newer-edits";
        }
        const continuationDecision = decideSaveContinuation(status);
        if (continuationDecision === "continue") {
          if (continuation.intent === "stay-editing") flashSaved();
          continueAfterSuccessfulSave(continuation.intent, true);
          return;
        }
        if (continuationDecision === "reconfirm") {
          flashSaved();
          openSaveConfirmation(continuation.intent);
          return;
        }
        if (status === "conflict") {
          openConflictDialog(continuation.intent);
          return;
        }
        saveContinuationRef.current = null;
        cancelPendingAction();
      } finally {
        rearmAutosave();
      }
    });
  }, [cancelPendingAction, confirmUsesSaveAs, continueAfterSuccessfulSave, editorSessionIsCurrent, filePath, flashSaved, flushAndReadDirty, openConflictDialog, openSaveConfirmation, rearmAutosave, recordSaveResult, retireDraft, retiringDraft, runManualSave, saveCurrentEditsForSession]);

  const handleConfirmCancel = useCallback(() => {
    setShowConfirmDialog(false);
    showConfirmDialogRef.current = false;
    saveContinuationRef.current = null;
    cancelPendingAction();
  }, [cancelPendingAction]);

  const handleConflictOverwrite = useCallback(() => {
    const continuation = saveContinuationRef.current;
    if (!continuation || conflictOverwritePendingRef.current) return;
    // A native write cannot be cancelled. Keep its decision and continuation
    // alive until its outcome (including recovery or failure) is recorded.
    // The ref also covers clicks before React renders the disabled buttons.
    conflictOverwritePendingRef.current = true;
    setConflictOverwritePending(true);
    return runManualSave(async () => {
      try {
        const { status } = await saveCurrentEditsForSession({ forceOverwrite: true });
        if (status === "stale" || saveContinuationRef.current !== continuation) return;
        recordSaveResult(status, { manual: true });
        if (isSuccessfulSave(status)) saveSuccessCountRef.current += 1;
        const continuationDecision = decideSaveContinuation(status);
        if (continuationDecision === "stop") return;

        setShowConflictDialog(false);
        showConflictDialogRef.current = false;
        if (continuationDecision === "reconfirm") {
          flashSaved();
          openSaveConfirmation(continuation.intent);
          return;
        }
        if (continuation.intent === "stay-editing") flashSaved();
        continueAfterSuccessfulSave(continuation.intent, true);
      } finally {
        conflictOverwritePendingRef.current = false;
        setConflictOverwritePending(false);
      }
    });
  }, [recordSaveResult, runManualSave, saveCurrentEditsForSession, flashSaved, continueAfterSuccessfulSave, openSaveConfirmation]);

  const handleConflictReload = useCallback(async () => {
    if (conflictOverwritePendingRef.current) return;
    // "Reload" resolves conflict by discarding local edits and reading file content from disk.
    setShowConflictDialog(false);
    showConflictDialogRef.current = false;
    setShowConfirmDialog(false);
    showConfirmDialogRef.current = false;
    clearAutosaveIssue();

    if (saveContinuationRef.current?.intent === "continue") {
      discardEditsAndContinue();
      return;
    }

    exitEditMode("discarded");
  }, [clearAutosaveIssue, discardEditsAndContinue, exitEditMode]);

  const handleConflictCancel = useCallback(() => {
    if (conflictOverwritePendingRef.current) return;
    setShowConflictDialog(false);
    showConflictDialogRef.current = false;
    saveContinuationRef.current = null;
    cancelPendingAction();
  }, [cancelPendingAction]);

  useEffect(() => {
    editingRef.current = editing;
    showConfirmDialogRef.current = showConfirmDialog;
    showConflictDialogRef.current = showConflictDialog;
  }, [editing, showConfirmDialog, showConflictDialog]);

  useEffect(() => {
    if (!editing) return;
    if (editingFilePathRef.current === filePath) return;
    resetEditSession();
  }, [editing, filePath, resetEditSession]);

  // Guarded versions that don't depend on later declarations
  const createNewDocument = useCallback(() => {
    setVirtualContent("", "Untitled.md");
    beginEditSession("", null, null);
  }, [beginEditSession, setVirtualContent]);

  const guardedNewFile = useCallback(() => {
    guardAction({ kind: "new-file" });
  }, [guardAction]);

  // The one Home action: toolbar, menu and shortcut.
  const guardedGoHome = useCallback(() => {
    guardAction({ kind: "go-home" });
  }, [guardAction]);

  const guardedOpenFile = useCallback(() => {
    guardAction({ kind: "open-file-dialog" });
  }, [guardAction]);

  const admitExternalOpenPath = useCallback((path: string): GuardAdmission => {
    const admission = guardAction({ kind: "open-file-path", path });
    if (admission === "busy") {
      toast(
        isPrintInvoked() ? "Close the print dialog, then try opening the file again."
          : "Bindars is finishing another file action. Try opening the file again in a moment.",
        "error",
      );
    }
    return admission;
  }, [guardAction, toast]);

  const guardedOpenFilePath = useCallback((paths: string[]): GuardAdmission => {
    const path = paths[0];
    return path ? admitExternalOpenPath(path) : "busy";
  }, [admitExternalOpenPath]);

  const { waitForInitialNativeOpen } = useNativeOpen({
    onOpenPath: admitExternalOpenPath,
  });

  // Native quit requests (custom macOS Quit menu item / Command-Q) go through
  // the same admission guard as document actions. The process exits only from
  // the quit-app continuation, after document and annotation decisions resolve;
  // the native side never terminates on its own.
  // A repeated Quit or Close while the first one waits on a write gets told why.
  const tellQuitWaitsOnSave = useCallback((): boolean => {
    const waiting = pendingActionRef.current?.action.kind;
    if (!editor.saveInFlight() || (waiting !== "quit-app" && waiting !== "close-window")) return false;
    toast("Bindars is waiting for this document to finish saving.", "info");
    return true;
  }, [editor.saveInFlight, toast]);

  const requestGuardedQuit = useCallback(() => {
    const admission = guardActionRef.current({ kind: "quit-app" });
    if (admission === "busy" && !tellQuitWaitsOnSave()) {
      toast("Bindars is finishing another file action. Try quitting again in a moment.", "error");
    }
  }, [tellQuitWaitsOnSave, toast]);

  useNativeQuit({ onQuitRequested: requestGuardedQuit });

  const requestRestartForUpdate = useCallback(
    () => guardActionRef.current({ kind: "quit-app", restartForUpdate: true }),
    [],
  );
  const updates = useUpdates({ requestRestartForUpdate, notify: toast, currentVersion: APP_VERSION });
  // Home is memoized, so its version line gets a stable object.
  const { supported: updatesSupported, phase: updatePhase, problem: updateProblem, justUpdated,
    checkNow: checkForUpdatesNow, restart: restartForUpdate, retryDownload, openDownloadPage,
    askVisible: askAutomatic, answerQuestion: answerAutomatic } = updates;
  // The one-time automatic-update question lives here, under the version line.
  const updateLine = useMemo(() => updatesSupported ? {
    supported: true, phase: updatePhase, problem: updateProblem, justUpdated,
    checkNow: checkForUpdatesNow, restart: restartForUpdate, retryDownload, openDownloadPage,
    askAutomatic, answerAutomatic,
  } : undefined, [updatesSupported, updatePhase, updateProblem, justUpdated, checkForUpdatesNow, restartForUpdate,
    retryDownload, openDownloadPage, askAutomatic, answerAutomatic]);
  // The toolbar marker for an update: restart when it is ready, its progress
  // while it downloads, another download or the download page when it failed.
  const updatePill = updates.phase.kind === "ready" ? { label: "Restart to Update", busy: false, ready: true }
    : updates.phase.kind === "downloading"
      ? {
        label: updates.phase.percent === null ? "Downloading…" : `Downloading ${updates.phase.percent}%`,
        busy: true,
        ready: false,
        percent: updates.phase.percent,
      }
    : updates.phase.kind === "available" ? { label: "Update", busy: false, ready: false }
    : null;
  const updatePillAction = updates.phase.kind === "ready" ? updates.restart
    : updates.phase.kind === "available"
      ? (updates.phase.installable ? updates.retryDownload : updates.openDownloadPage)
    : undefined;
  const reportUpdateInstallFailureRef = useRef(updates.reportInstallFailure);
  reportUpdateInstallFailureRef.current = updates.reportInstallFailure;

  // Tauri window close guard. Every request is prevented and routed through
  // the action guard before the continuation hides the window (macOS, so the
  // process stays available for Dock reopen) or closes it (other platforms, exiting on the last close).
  // Register once and read live state from refs to avoid stale closures.
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let active = true;
    let unlisten: (() => void) | null = null;

    const handleCloseRequest = (event: { preventDefault: () => void }) => {
      if (isPrintInvoked()) { event.preventDefault(); return; }
      const decision = decideNativeCloseRequest({
        programmaticCloseInFlight: programmaticCloseRef.current !== null,
        actionAdmissionInFlight: actionAdmissionOwnerRef.current !== null,
      });

      switch (decision) {
        case "complete-programmatic-close": {
          const approvedClose = programmaticCloseRef.current;
          programmaticCloseRef.current = null;
          // `appWindow.close()` crosses the native IPC boundary before this
          // callback runs. Any editor active now belongs to a newer session and
          // must cancel the stale close, even if it is not dirty yet.
          flushSync(() => flushAnnotationNoteRef.current?.());
          // Consent covers only this close and this annotation revision. The
          // close IPC may already have returned, allowing newer edits meanwhile.
          const hasUnapprovedAnnotations = Object.keys(pendingAnnotationRecords()).length > 0
            && approvedClose?.annotationVersion !== getAnnotationMutationVersion();
          if (editingRef.current || hasUnapprovedAnnotations) {
            event.preventDefault();
          }
          return;
        }
        case "prevent-silently":
          // An admitted action owns the guard. Repeated native close requests
          // must not bypass its pending save or annotation decision.
          event.preventDefault();
          tellQuitWaitsOnSave();
          return;
        case "prevent-and-guard":
          // The request never destroys the window directly on any platform.
          // Clean and dirty requests converge on the same guard: a dirty
          // document saves or resolves Save/Discard/Cancel before the
          // continuation hides the window on macOS or closes it elsewhere.
          event.preventDefault();
          guardActionRef.current({ kind: "close-window" });
          return;
      }
    };

    const setup = async () => {
      try {
        const detach = await appWindow.onCloseRequested(handleCloseRequest);
        if (!active) {
          detach();
          return;
        }
        unlisten = detach;
      } catch (err) {
        console.warn("[close-guard] Failed to attach close handler:", err);
      }
    };

    void setup();

    return () => {
      active = false;
      if (unlisten) {
        unlisten();
        unlisten = null;
      }
    };
  }, [pendingAnnotationRecords, getAnnotationMutationVersion, tellQuitWaitsOnSave]);

  // beforeunload: publish any pending editor content before deciding whether to warn.
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (editingRef.current && flushAndReadDirty()) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [flushAndReadDirty]);

  // Exit edit mode when content changes (new file opened externally)
  useEffect(() => {
    if (editing && !isDocumentOpen(content)) {
      exitEditMode();
    }
  }, [content, editing, exitEditMode]);

  const openSearch = useCallback(() => {
    if (!isDocumentOpen(content) || editing || !readerDocumentReady) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      const text = selection.toString().trim();
      const ancestor = range.commonAncestorContainer;
      const element = ancestor.nodeType === Node.ELEMENT_NODE ? ancestor as Element : ancestor.parentElement;
      if (mainScrollRef.current?.contains(ancestor)
        && text.length > 0 && text.length <= 100 && !/[\r\n\u2028\u2029]/.test(text)
        && !element?.closest(".katex") && !range.cloneContents().querySelector(".katex")) {
        search.setQuery(text);
      }
    }
    setSearchVisible(true);
    setSearchFocusRequest((request) => request + 1);
  }, [content, editing, readerDocumentReady, search.setQuery]);

  // Reset search when the reader document changes, including identical text in another file.
  const prevSearchDocumentRef = useRef({ content, filePath });
  useEffect(() => {
    const previous = prevSearchDocumentRef.current;
    if (previous.content !== content || previous.filePath !== filePath) {
      if (document.activeElement?.closest(".search-bar")) {
        mainScrollRef.current?.focus({ preventScroll: true });
      }
      setSearchVisible(false);
      prevSearchDocumentRef.current = { content, filePath };
      setPassageNotice(null);
      setPendingSearchPassage(pending => pending?.path === filePath ? pending : null);
      if (search.query) {
        search.clear();
      }
    }
  }, [content, filePath, search.query, search.clear]);

  const updateReadingProgressNow = useCallback(() => {
    const scrollEl = mainScrollRef.current;
    const bar = progressBarRef.current;
    if (!scrollEl) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollEl;
    const max = scrollHeight - clientHeight;
    const pct = max > 0 ? Math.max(0, Math.min(scrollTop / max, 1)) : 0;
    if (bar) bar.style.transform = `scaleX(${pct})`;
    const textEl = progressTextRef.current;
    const progressText = `${Math.round(pct * 100)}%`;
    if (textEl && textEl.textContent !== progressText) {
      textEl.textContent = progressText;
    }
  }, []);

  // Reading progress bar — update via ref to avoid state churn on scroll.
  // Layout timing repopulates a remounted reader span before paint.
  useLayoutEffect(() => {
    const scrollEl = mainScrollRef.current;
    if (!scrollEl) return;

    let frame: number | null = null;

    const scheduleProgressUpdate = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        updateReadingProgressNow();
      });
    };

    scrollEl.addEventListener("scroll", scheduleProgressUpdate, { passive: true });
    updateReadingProgressNow();
    return () => {
      scrollEl.removeEventListener("scroll", scheduleProgressUpdate);
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [content, editing, focusMode, presentationMode, printing, updateReadingProgressNow]);

  const scrollToHeading = useCallback(
    (
      headingId: string,
      options: ScrollIntoViewOptions = {},
    ): boolean => {
      const root = contentRef.current;
      if (!root) return false;
      const node = findHeadingElement(root, headingId);
      if (!node) return false;
      const behavior = options.behavior ?? motionScrollBehavior;

      readerNavigationRef.current?.setActiveId(headingId, {
        suppressObserverMs: behavior === "smooth" ? 450 : 0,
      });
      node.scrollIntoView({
        block: "start",
        behavior,
        ...options,
      });
      return true;
    },
    [motionScrollBehavior],
  );

  const scrollToFragment = useCallback(
    (
      fragmentId: string,
      options: ScrollIntoViewOptions = {},
    ): boolean => {
      const root = contentRef.current;
      if (!root) return false;
      const target = findFragmentElement(root, fragmentId);
      if (!target) return false;
      if (findHeadingElement(root, target.id) === target) {
        return scrollToHeading(target.id, options);
      }

      target.scrollIntoView({
        block: "start",
        behavior: options.behavior ?? motionScrollBehavior,
        ...options,
      });
      return true;
    },
    [motionScrollBehavior, scrollToHeading],
  );

  const openMarkdownFragment = useCallback(
    (fragmentId: string) => scrollToFragment(fragmentId, { behavior: "auto" }),
    [scrollToFragment],
  );

  const scriptStats = useMemo(() => {
    if (!parsedFountain) return null;
    return computeScriptStats(parsedFountain);
  }, [parsedFountain]);

  const sceneStatsByHeadingId = useMemo<Record<string, ScriptSceneStats>>(() => {
    if (!scriptStats) return {};
    return Object.fromEntries(scriptStats.scenes.map((scene) => [scene.sceneId, scene]));
  }, [scriptStats]);

  const statsSummary = useMemo(() => {
    if (!readingStats) return null;

    if (fileType === "fountain" && scriptStats) {
      return formatReadingStatsSummary(readingStats, {
        pageCount: scriptStats.totalPages,
        runtimeMinutes: scriptStats.estimatedRuntimeMinutes,
      });
    }

    return formatReadingStatsSummary(readingStats);
  }, [fileType, readingStats, scriptStats]);

  // When the file changes, clear the focused character and show the new
  // document from its top. A remembered place is applied after this, by the
  // pending reader target below, in the same frame. Edit keeps its position:
  // a path adopted there (Save As, a new draft) is still the same document.
  const prevFilePathRef = useRef(filePath);
  useLayoutEffect(() => {
    if (filePath !== prevFilePathRef.current) {
      prevFilePathRef.current = filePath;
      setFocusedCharacter(null);
      if (!editing && mainScrollRef.current) mainScrollRef.current.scrollTop = 0;
    }
  }, [filePath]);

  const handleToggleCharacterFocus = useCallback((name: string) => {
    setFocusedCharacter((prev) => prev === name ? null : name);
  }, []);

  // Pending reader target: set before navigation or reader restoration and
  // consumed once by the newly mounted, correctly scoped reader DOM.
  const openAttemptIdRef = useRef(0);

  const rememberReopenedRemoval = useCallback(() => {
    const published = getPublishedDocument();
    if (removedRecent && published.filePath && published.filePath === filePath && published.fileName
      && toPathIdentityKey(removedRecent.path) === toPathIdentityKey(published.filePath)) {
      // Reopening the current file may leave filePath unchanged, so the usual
      // recent-history effect will not run. This is a fresh open, not Add Back.
      addRecent(published.filePath, published.fileName);
    }
  }, [removedRecent, filePath, getPublishedDocument, addRecent]);

  const openPathAndScroll = useCallback(
    async (
      path: string,
      headingId: string | null,
      retryAction: RetryablePendingAction,
    ): Promise<OpenFilePathResult> => {
      // Only the latest user navigation may clear pending scroll after a failed open.
      // Watcher reloads preserve the current heading separately and intentionally
      // bypass this supersession guard.
      const openAttemptId = ++openAttemptIdRef.current;
      clearSavedFlash();
      setPendingReaderTarget(null);
      const result = await openFilePathWithStatus(path, retryAction);
      if (openAttemptIdRef.current !== openAttemptId) return { status: "superseded" };

      // Until the observer reports, the place is the target, not the last document's heading.
      if (result.status === "opened") {
        activeHeadingIdRef.current = headingId;
        rememberReopenedRemoval();
      }
      if (result.status === "opened" && headingId) {
        setPendingReaderTarget({
          kind: "heading",
          headingId,
          documentKey: toPathIdentityKey(result.canonicalPath),
          restoringSession: retryAction.kind === "restore-session",
        });
      }
      return result;
    },
    [clearSavedFlash, openFilePathWithStatus, rememberReopenedRemoval],
  );

  // Session restore: reopen last file + scroll position on startup
  const handleSessionRestore = useCallback(
    async (session: { filePath: string; headingId: string | null }, knownMissing: boolean) => {
      // Settings can arrive after a newer document action has already finished or
      // been cancelled. Startup restoration only owns the untouched launch;
      // the open hook handles supersession once the restoration read starts.
      if (startupRestoreSupersededRef.current) return;
      const retryAction = { kind: "restore-session", path: session.filePath, headingId: session.headingId } as const;
      if (knownMissing) {
        reportMissingFile(session.filePath, retryAction);
        return;
      }
      const result = await openPathAndScroll(session.filePath, session.headingId, retryAction);
      if (result.status === "opened"
        && !focusChosenElsewhere(element => Boolean(mainScrollRef.current?.contains(element)))) {
        requestReaderFocus();
      }
      if (result.status === "failed" && result.error.category === "not-found") {
        return "not-found" as const;
      }
    },
    [openPathAndScroll, reportMissingFile, requestReaderFocus],
  );

  const {
    restored: sessionRestored,
    restoredHome,
    rememberHome,
    notifyPositionChanged: notifySessionPositionChanged,
    flushCurrentSession,
  } = useSessionRestore({
    filePath,
    getActiveHeadingId,
    onRestore: handleSessionRestore,
    waitForInitialNativeOpen,
  });

  // The deadline permits interaction, not storage writes. History and preference
  // hooks keep their own authority/user-intent guards while reads are pending.
  const appReady = startupTimedOut || (sessionRestored && recentFilesStatus !== "loading");

  // At launch, the first open (a restore or an explicit file) reads behind a
  // neutral view instead of Home, so Home never flashes before the document.
  const [launchSettled, setLaunchSettled] = useState(false);
  useEffect(() => {
    if (appReady && !loading) setLaunchSettled(true);
  }, [appReady, loading]);
  const launchOpening = !launchSettled && loading;
  // True exactly when <EmptyState> fills the page, so a menu check reports on
  // Home's version line instead of a toast. Mirrors the render chain below.
  const homeShowing = !(isDocumentOpen(content) && editing && editor.buffer !== null)
    && preparedDocument?.status !== "too-complex"
    && preparedDocument?.status !== "parse-failed"
    && !(preparedDocument?.status === "ready" && preparedDocument.format === "fountain")
    && !(isDocumentOpen(content) && preparedDocument?.status === "ready")
    && !launchOpening;

  // Home replaces the document; the guard has already settled its edits.
  // Focus mode would hide the toolbar Home lives in.
  const showHome = useCallback(() => {
    clearSavedFlash();
    closeDocument();
    setFocusMode(false);
    setHomeEntered(true);
    void rememberHome();
  }, [clearSavedFlash, closeDocument, rememberHome]);

  // Preparation can finish while startup still hides the reader. Wait for
  // the same readiness gate as the JSX so this effect sees its committed DOM.
  const headings = useHeadings(contentRef, content, appReady && !editing && readerDocumentReady, filePath);

  const sceneItems = useMemo(() => {
    if (!settings.sceneLensEnabled || !readerDocumentReady) return [];
    if (workspaceInsights.scenes.length > 0) return workspaceInsights.scenes;

    if (parsedFountain) {
      return parsedFountain.scenes.map((s) => ({
        id: s.id,
        label: s.text,
        line: s.index,
        headingId: s.id,
      }));
    }

    const fallbackScenes: SceneItem[] = [];
    for (let i = 0; i < headings.length; i += 1) {
      const heading = headings[i];
      if (!isMarkdownSceneHeadingText(heading.text)) continue;
      fallbackScenes.push({
        id: `scene-fallback-${heading.id}`,
        label: heading.text,
        line: i + 1,
        headingId: heading.id,
      });
    }
    return fallbackScenes;
  }, [settings.sceneLensEnabled, workspaceInsights.scenes, headings, parsedFountain, readerDocumentReady]);

  useLayoutEffect(() => {
    if (!appReady || editing || !pendingReaderTarget) return;
    const root = contentRef.current;
    const scrollRoot = mainScrollRef.current;
    if (!root || !scrollRoot) return;

    const currentDocumentKey = filePath ? toPathIdentityKey(filePath) : null;
    if (pendingReaderTarget.documentKey !== currentDocumentKey) {
      setPendingReaderTarget(null);
      return;
    }

    if (pendingReaderTarget.kind === "source") {
      if (pendingReaderTarget.editorSessionKey !== editorSessionKeyRef.current) return;
      const { screenTopPx } = pendingReaderTarget;
      restoreReaderAnchor(
        root,
        scrollRoot,
        pendingReaderTarget.source,
        pendingReaderTarget.viewportOffsetPx,
        // Through the screen, so the hint strip returning above Read does not lower the block.
        screenTopPx === null ? undefined : Math.max(0, screenTopPx - scrollRoot.getBoundingClientRect().top),
      );
      updateReadingProgressNow();
      setPendingReaderTarget(null);
      return;
    }

    // Links may target footnotes and other non-heading fragments; headings
    // still route through scrollToHeading inside scrollToFragment.
    if (!scrollToFragment(pendingReaderTarget.headingId, { behavior: "auto" })) {
      toast(`"${pendingReaderTarget.headingId}" was not found in this document — it may have been renamed or removed.`, "error");
    } else if (pendingReaderTarget.restoringSession) {
      // WebKit lays out the newly mounted article with fallback fonts first.
      // Re-align once after its own fonts settle, unless the reader has moved on.
      let active = true;
      const finish = () => setPendingReaderTarget(null);
      const cancel = () => { active = false; finish(); };
      const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
      for (const event of events) window.addEventListener(event, cancel, true);
      let frame = requestAnimationFrame(() => {
        void Promise.resolve(document.fonts?.ready).then(() => {
          if (!active) return;
          frame = requestAnimationFrame(() => {
            if (!active) return;
            scrollToFragment(pendingReaderTarget.headingId, { behavior: "auto" });
            finish();
          });
        });
      });
      return () => {
        active = false;
        cancelAnimationFrame(frame);
        for (const event of events) window.removeEventListener(event, cancel, true);
      };
    }
    setPendingReaderTarget(null);
  }, [appReady, content, editing, filePath, pendingReaderTarget, scrollToFragment, toast, updateReadingProgressNow]);

  // Deliberate returns already cause a render. Complete once, after the layout
  // restoration and child dialog cleanup; a blocked request must never linger.
  useEffect(() => {
    const request = focusRequestRef.current;
    // An action can render before it finishes (a click renders at once);
    // finishing renders again, and a newer action replaces the request.
    if (!request || !appReady || actionAdmissionOwnerRef.current !== null) return;
    focusRequestRef.current = null;
    const published = getPublishedDocument();
    const documentKey = published.filePath ? toPathIdentityKey(published.filePath) : null;
    const ownership = getOpenOwnership();
    if (
      request.documentKey !== documentKey
      || request.editorSessionKey !== editorSessionKeyRef.current
      || request.openGeneration !== ownership.generation
      || request.actionId !== nextActionAdmissionIdRef.current
      || ownership.userOpenInFlight
      || editingRef.current || printSessionRef.current
      || showConfirmDialogRef.current || showConflictDialogRef.current
      || shortcutsVisible || commandPaletteVisible || readerControlsVisible
    ) return;
    if (request.home) {
      if (isDocumentOpen(published.content)) return;
      const page = mainScrollRef.current?.querySelector(".empty-state");
      const row = [...(page?.querySelectorAll<HTMLElement>("[data-path]") ?? [])]
        .find(item => item.dataset.path === request.home?.rowPath);
      (row?.querySelector("button") ?? page?.querySelector<HTMLElement>("h1"))?.focus({ preventScroll: true });
      return;
    }
    if (searchVisible !== request.searchVisible || !readerDocumentReady || presentationMode) return;
    mainScrollRef.current?.focus({ preventScroll: true });
  });

  const removedRecentPath = removedRecent?.path;
  const handleActiveHeadingChange = useCallback((headingId: string | null) => {
    activeHeadingIdRef.current = headingId;
    currentPositionRef.current = {
      filePath: currentFilePathRef.current,
      headingId,
    };
    notifySessionPositionChanged();

    const path = currentFilePathRef.current;
    const pending = pendingScrollSaveRef.current;
    // A Recent notice can report the same heading again. Keep its original
    // save deadline unless this document now needs an immediate memory update.
    if (pending && pending.path === path && pending.headingId === headingId
      && path !== removedRecentPath) return;
    if (pending) clearTimeout(pending.timer);
    pendingScrollSaveRef.current = null;
    if (!path || !headingId || recentFilesStatus !== "ready") return;
    // The pending removal is memory-only. Keep it current even if Add Back or
    // another document is chosen before the normal persistence delay expires.
    if (path === removedRecentPath) {
      updateScrollPosition(path, headingId);
      return;
    }
    const timer = setTimeout(() => {
      pendingScrollSaveRef.current = null;
      if (currentFilePathRef.current !== path || activeHeadingIdRef.current !== headingId) return;
      updateScrollPosition(path, headingId);
    }, 1500);
    pendingScrollSaveRef.current = { timer, path, headingId };
  }, [notifySessionPositionChanged, updateScrollPosition, removedRecentPath, recentFilesStatus]);

  useEffect(() => {
    return () => {
      if (pendingScrollSaveRef.current) {
        clearTimeout(pendingScrollSaveRef.current.timer);
        pendingScrollSaveRef.current = null;
      }
    };
  }, []);

  // File watcher: auto-reload on external changes
  const handleFileChanged = useCallback((changedPath: string) => {
    const currentPath = currentPositionRef.current.filePath;
    if (!currentPath) return;

    const changedPathKey = toPathIdentityKey(changedPath);
    const currentPathKey = toPathIdentityKey(currentPath);
    if (!changedPathKey || changedPathKey !== currentPathKey) return;

    scheduleReconciliation("watcher");
  }, [scheduleReconciliation]);

  const handleWatcherUnavailable = useCallback((
    unavailablePath: string,
    reason: WatcherUnavailableReason,
  ) => {
    const currentPath = currentPositionRef.current.filePath;
    if (
      !currentPath
      || toPathIdentityKey(unavailablePath) !== toPathIdentityKey(currentPath)
    ) return;

    const pendingExit = pendingExitReconciliationRef.current;
    // Watch settlement already gave a setup failure for this path to the
    // higher-priority editor-exit reconciliation owner. A later native drop
    // is new information and must still reach the reconciliation controller.
    if (
      reason === "setup"
      && pendingExit
      && toPathIdentityKey(pendingExit.path) === toPathIdentityKey(unavailablePath)
    ) return;

    scheduleReconciliation(
      reason === "setup" ? "watcher-setup-fallback" : "watcher-drop-fallback",
    );
  }, [scheduleReconciliation]);

  const handleWatchSettled = useCallback((watchedPath: string) => {
    const pending = pendingExitReconciliationRef.current;
    if (!pending) return;
    if (toPathIdentityKey(pending.path) !== toPathIdentityKey(watchedPath)) {
      pendingExitReconciliationRef.current = null;
      return;
    }

    const currentPath = currentFilePathRef.current;
    if (
      editingRef.current
      || editorSessionKeyRef.current !== pending.editorSessionKey
      || !currentPath
      || toPathIdentityKey(currentPath) !== toPathIdentityKey(pending.path)
    ) {
      pendingExitReconciliationRef.current = null;
      return;
    }

    void requestReconciliation("editor-exit").then((result) => {
      if (result.kind === "stale-noop") {
        pendingExitReconciliationRef.current = null;
      }
    });
  }, [requestReconciliation]);

  const fileWatcher = useFileWatcher({
    filePath,
    isEditing: editing,
    onFileChanged: handleFileChanged,
    onWatchSettled: handleWatchSettled,
    onWatcherUnavailable: handleWatcherUnavailable,
  });

  useReconciliationLifecycle({
    onBlur: () => {
      // Native dialogs and departures retain ownership of their pending save.
      if (!editingRef.current || manualSaveRef.current || showConfirmDialogRef.current
        || showConflictDialogRef.current || actionAdmissionOwnerRef.current !== null
        || isPrintInvoked()) return;
      void flushAutosave();
    },
    onSignal: (signal) => {
      workspaceIndex.reconcile();
      fileWatcher.retry();
      scheduleReconciliation(signal);
    },
  });

  const hintPlace = readerDocumentReady && !editing && !!filePath && !printing && !presentationMode && !focusMode;
  const canShowDocumentHint = hintPlace && annotationsReady;
  // Highlights load a moment after the document. Keep the strip meanwhile so the
  // page does not jump up and back; it goes once this document has some.
  const showReadingHint = readingHintVisible && hintPlace && highlights.length === 0
    && (annotationsReady || annotationStatus === "loading");
  useEffect(() => {
    if (filePath) openedDocumentsRef.current.add(toPathIdentityKey(filePath));
  }, [filePath]);
  useEffect(() => {
    // Wait for both preferences and this document's annotations; a late read
    // must neither lose an earlier open nor show two hints for the same open.
    if (!filePath || !canShowDocumentHint || !readingHintLoaded || !sidebarHintLoaded
      || consideredHintPathRef.current === filePath) return;
    consideredHintPathRef.current = filePath;
    setSidebarHintRequested(openedDocumentsRef.current.size >= 2 && !sidebarVisible && !showReadingHint);
  }, [filePath, canShowDocumentHint, readingHintLoaded, sidebarHintLoaded, sidebarVisible, showReadingHint]);
  useEffect(() => {
    if (sidebarVisible && sidebarHintRequested && sidebarHintAvailable) dismissSidebarHint();
  }, [sidebarVisible, sidebarHintRequested, sidebarHintAvailable, dismissSidebarHint]);

  // Annotations: highlight handler
  const handleChoosePassage = useCallback((id: string) => {
    const choice = beginPassageChoice(id);
    if (!choice) return;
    passageChoice?.cancel();
    const snapshot = getPublishedDocument();
    const isCurrent = () => choice.isCurrent() && getPublishedDocument() === snapshot && !editingRef.current;
    passageChoiceTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPassageChoice({ ...choice, isCurrent,
      usePassage: (anchor, headingId) => isCurrent() && choice.usePassage(anchor, headingId) });
    window.getSelection()?.removeAllRanges();
    contentRef.current?.closest<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
  }, [beginPassageChoice, getPublishedDocument, passageChoice]);
  const endPassageChoice = useCallback((cancelled: boolean) => {
    passageChoice?.cancel();
    setPassageChoice(null);
    if (cancelled && passageChoiceTrigger.current?.isConnected) passageChoiceTrigger.current.focus({ preventScroll: true });
    passageChoiceTrigger.current = null;
  }, [passageChoice]);
  useEffect(() => {
    if (passageChoice && (!passageChoice.isCurrent() || actionAdmissionInFlight || presentationMode || !readerDocumentReady)) {
      passageChoice.cancel(); setPassageChoice(null); passageChoiceTrigger.current = null;
    }
  }, [passageChoice, highlights, content, filePath, editing, actionAdmissionInFlight, presentationMode, readerDocumentReady]);

  // Only a newly created highlight gets one sweep, on its first reader paint.
  // Loading a file, reconnecting notes and repainting diagrams share this path.
  const pendingInk = useRef<{ id: string; document: ReturnType<typeof getPublishedDocument> } | null>(null);
  const handleHighlight = useCallback((anchor: TextAnchor, color: HighlightColor, headingId: string | null) => {
    const id = addHighlight(anchor, color, headingId);
    if (!id) return;
    if (!reducedMotion) pendingInk.current = { id, document: getPublishedDocument() };
    dismissReadingHint();
  }, [addHighlight, dismissReadingHint, getPublishedDocument, reducedMotion]);

  const handleNote = useCallback((anchor: TextAnchor, headingId: string | null) => {
    const id = addHighlight(anchor, "yellow", headingId);
    if (!id) return;
    dismissReadingHint();
    pendingNoteScrollRef.current = { id, path: filePath, content };
    startNoteRef.current?.(id);
    preparePanelChange("notes", true);
    setAnnotationsPanelVisible(true);
    setFocusMode(false);
  }, [addHighlight, filePath, content, preparePanelChange, dismissReadingHint]);

  // Repaint for document identity changes, even when another file has identical text.
  const readerPublication = getPublishedDocument();
  useEffect(() => {
    const pending = pendingNoteScrollRef.current;
    if (pending && (pending.path !== filePath || pending.content !== content)) pendingNoteScrollRef.current = null;
    if (editing || pendingInk.current?.document !== readerPublication) pendingInk.current = null;
    if (editing || !readerDocumentReady) return;
    const container = contentRef.current;
    if (!container || !isDocumentOpen(content)) return;
    if (!highlights.length) {
      readerEvidenceRef.current = null;
      pendingContinuityRef.current = null;
      clearAnnotationHighlights(container);
      setAnnotationLocations({});
      return;
    }
    const published = readerPublication;
    const sessionKey = editorSessionKeyRef.current;
    const isCurrent = () => !editingRef.current && getPublishedDocument() === published
      && editorSessionKeyRef.current === sessionKey && contentRef.current === container;

    let cancelled = false;
    let paintVersion = 0;
    let frameId = 0;
    const repaint = () => {
      const version = ++paintVersion;
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        void prepareAnnotationDocument(container, content).then(async (evidence) => {
          const persisted = container.querySelector(".mermaid-loading") ? []
            : await refreshDepartureClaims(highlights, container, content, evidence);
          if (cancelled || version !== paintVersion || !isCurrent()) return;
          clearAnnotationHighlights(container);
          // Diagram completion changes reader text and requests another paint.
          // Keep the observed chain until all placeholders have settled.
          const settling = container.querySelector(".mermaid-loading") !== null;
          readerEvidenceRef.current = settling ? null : { source: content, path: filePath, container, evidence };
          const continuity = settling ? null : ownedPendingContinuity(filePath, content);
          if (!settling) pendingContinuityRef.current = null;
          const updates = continuity
            ? refreshHighlightBlocks(continuity.capture, continuity.changes, container, content, evidence) : [];
          const refreshed = refreshPassages([...persisted, ...updates]);
          const locations: Record<string, string> = {};
          const freshId = pendingInk.current?.id;
          pendingInk.current = null;
          for (const hl of highlights) {
            const result = resolveAnchor(refreshed.get(hl.id) ?? hl, container, evidence);
            locations[hl.id] = result.status;
            if (!result.range) continue;
            const marks = wrapRange(result.range, `annotation-highlight-${displayHighlightColor(hl.color)}`, hl.id);
            if (hl.id === freshId) sweepHighlight(marks);
          }
          setAnnotationLocations(locations);
          const pending = pendingNoteScrollRef.current;
          if (pending?.path === filePath && pending.content === content && highlights.some((hl) => hl.id === pending.id)) {
            pendingNoteScrollRef.current = null;
            const mark = Array.from(container.querySelectorAll<HTMLElement>("mark[data-highlight-id]"))
              .find((element) => element.dataset.highlightId === pending.id);
            const viewport = mainScrollRef.current?.getBoundingClientRect();
            const bounds = mark?.getBoundingClientRect();
            // Deliberate Note reflow can move its passage below the viewport.
            // Consume once after painting; later diagram repaints must not scroll.
            if (mark && viewport && bounds && (bounds.top < viewport.top || bounds.bottom > viewport.bottom)) {
              mark.scrollIntoView({ block: "center", behavior: "auto" });
            }
          }
        }).catch(() => {
          if (!cancelled && version === paintVersion && isCurrent()) {
            readerEvidenceRef.current = null;
            const pending = pendingNoteScrollRef.current;
            if (pending?.path === filePath && pending.content === content && highlights.some((hl) => hl.id === pending.id)) {
              pendingNoteScrollRef.current = null;
            }
            clearAnnotationHighlights(container);
            setAnnotationLocations(Object.fromEntries(highlights.map((h) => [h.id, "uncertain"])));
          }
        });
      });
    };
    container.addEventListener("bindars:diagram-rendered", repaint);
    repaint();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frameId);
      container.removeEventListener("bindars:diagram-rendered", repaint);
    };
  }, [content, filePath, editing, highlights, readerDocumentReady, readerPublication, refreshPassages, getPublishedDocument, ownedPendingContinuity]);

  const getHighlightPlaces = useCallback(() => readHighlightPlaces(contentRef.current), []);

  // Scroll to highlight when clicked in panel
  const handleClickHighlight = useCallback((id: string) => {
    const container = contentRef.current;
    if (!container) return;
    const mark = Array.from(container.querySelectorAll<HTMLElement>("mark[data-highlight-id]"))
      .find((element) => element.dataset.highlightId === id);
    if (mark) {
      mark.scrollIntoView({ behavior: motionScrollBehavior, block: "center" });
    }
  }, [motionScrollBehavior]);

  // Scroll to bookmark when clicked in panel
  const handleClickBookmark = useCallback((headingId: string) => {
    scrollToHeading(headingId);
  }, [scrollToHeading]);

  // Where the person is: a document position, or Home (an unsaved new
  // document counts as Home). Until launch settles nothing has been shown.
  const currentPlace = useCallback((): NavigationEntry | null => {
    if (!launchSettled) return null;
    const path = getPublishedDocument().filePath;
    if (path) return { filePath: path, headingId: activeHeadingIdRef.current };
    const row = document.activeElement?.closest?.<HTMLElement>(".empty-state [data-path]");
    return { filePath: null, rowPath: row?.dataset.path ?? null };
  }, [getPublishedDocument, launchSettled]);

  // Every user-initiated move records the place it leaves, once the move has
  // succeeded and really changed place. Launch restores never record.
  const leaveCurrentPlace = useCallback(() => {
    const left = currentPlace();
    return () => {
      if (left && !samePlace(left, currentPlace())) pushEntry(left);
    };
  }, [currentPlace, pushEntry]);

  const openAndRecordHistory = useCallback(async (
    path: string,
    anchor: string | null,
    retryAction: RetryablePendingAction,
  ) => {
    const recordLeft = leaveCurrentPlace();
    const result = await openPathAndScroll(path, anchor, retryAction);
    if (result.status === "opened") recordLeft();
    return result;
  }, [leaveCurrentPlace, openPathAndScroll]);

  // Navigate to a relative .md link
  const handleNavigateToFile = useCallback(
    async (
      path: string,
      anchor: string | null,
      retryAction: RetryablePendingAction = { kind: "navigate", path, anchor },
    ) => {
      // A replay can run after document publication but before React renders it.
      const { filePath } = getPublishedDocument();
      if (filePath && toPathIdentityKey(path) === toPathIdentityKey(filePath)) {
        rememberReopenedRemoval();
        if (anchor) {
          if (!scrollToFragment(anchor, { behavior: "auto" })) {
            toast(`Link target "#${anchor}" not found in this document`, "error");
          }
        }
        return;
      }

      await openAndRecordHistory(path, anchor, retryAction);
    },
    [getPublishedDocument, openAndRecordHistory, scrollToFragment, toast, rememberReopenedRemoval],
  );

  // Back and Forward share one move, to Home or to a document at its heading.
  // A document that is gone loses its entry, and the error's Retry opens that
  // file rather than whichever entry comes next.
  const moveThroughHistory = useCallback(async (
    entry: NavigationEntry | null,
    commit: (left: NavigationEntry | null) => void,
    retryAction: RetryablePendingAction,
  ) => {
    if (!entry) return;
    const left = currentPlace();
    if (entry.filePath === null) {
      showHome();
      requestFocus(false, { rowPath: entry.rowPath });
      commit(left);
      return;
    }
    const result = await openPathAndScroll(entry.filePath, entry.headingId, retryAction);
    if (result.status === "opened") commit(left);
    else if (result.status === "failed" && result.error.category === "not-found") {
      commit(null);
      reportMissingFile(entry.filePath, { kind: "navigate", path: entry.filePath, anchor: entry.headingId });
    }
  }, [currentPlace, openPathAndScroll, reportMissingFile, requestFocus, showHome]);

  const handleGoBack = useCallback((retryAction: RetryablePendingAction = { kind: "go-back" }) => (
    moveThroughHistory(peekBack(), commitBack, retryAction)
  ), [commitBack, moveThroughHistory, peekBack]);

  const handleGoForward = useCallback((retryAction: RetryablePendingAction = { kind: "go-forward" }) => (
    moveThroughHistory(peekForward(), commitForward, retryAction)
  ), [commitForward, moveThroughHistory, peekForward]);

  // Update window title with current filename
  useEffect(() => {
    const appWindow = getCurrentWindow();
    const title = fileName ? `${fileName} — Bindars` : "Bindars";
    void appWindow.setTitle(title).catch((err) => {
      console.warn("[window-title] Failed to set window title:", err);
    });
  }, [fileName]);

  // Auto-add to recent when a file is loaded
  useEffect(() => {
    if (recentFilesStatus === "ready" && filePath && fileName) {
      addRecent(filePath, fileName);
    }
  }, [filePath, fileName, recentFilesStatus, addRecent]);

  // Files an open has just failed to find, until they open again. Dismissing
  // the message must not make "Continue at" offer one of them.
  const [missingPaths, setMissingPaths] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const retry = documentError?.retryAction;
    if (documentError?.error.category !== "not-found" || !retry || !("path" in retry)) return;
    const key = toPathIdentityKey(retry.path);
    setMissingPaths(paths => paths.has(key) ? paths : new Set(paths).add(key));
  }, [documentError]);
  useEffect(() => {
    if (!filePath) return;
    const key = toPathIdentityKey(filePath);
    setMissingPaths(paths => paths.has(key) ? new Set([...paths].filter(path => path !== key)) : paths);
  }, [filePath]);

  const handleOpenRecent = useCallback(
    async (
      path: string,
      retryAction: RetryablePendingAction = { kind: "open-recent", path },
    ) => {
      const targetPathKey = toPathIdentityKey(path);
      const { filePath } = getPublishedDocument();
      const currentPathKey = filePath ? toPathIdentityKey(filePath) : "";
      const savedHeading = getScrollPosition(path);
      if (targetPathKey && currentPathKey === targetPathKey) {
        if (savedHeading && savedHeading !== getActiveHeadingId()) {
          scrollToHeading(savedHeading);
        }
        return;
      }

      await openAndRecordHistory(path, savedHeading, retryAction);
    },
    [getPublishedDocument, getActiveHeadingId, getScrollPosition, openAndRecordHistory, scrollToHeading],
  );

  // Guarded versions that depend on navigation/file handlers
  const guardedOpenRecent = useCallback(
    (path: string) => {
      guardSidebarOpen({ kind: "open-recent", path });
    },
    [guardSidebarOpen],
  );

  const guardedGoBack = useCallback(() => {
    guardAction({ kind: "go-back" });
  }, [guardAction]);

  const guardedGoForward = useCallback(() => {
    guardAction({ kind: "go-forward" });
  }, [guardAction]);

  // Stable across presentation transitions so the reader is not reparsed.
  const guardedNavigateToFile = useCallback(
    (path: string, anchor: string | null) => {
      guardActionRef.current({ kind: "navigate", path, anchor });
    },
    [],
  );

  const changeSidebarVisibility = useCallback((next: boolean) => {
    preparePanelChange("sidebar", next);
    changeStoredSidebarVisibility(next);
  }, [preparePanelChange, changeStoredSidebarVisibility]);
  const toggleSidebar = useCallback(() => {
    changeSidebarVisibility(!visiblePanels.sidebar);
  }, [visiblePanels.sidebar, changeSidebarVisibility]);
  // Suppressed panels retain the menu's existing preference behavior.
  const sidebarMenuVisible = focusMode || presentationMode ? sidebarVisible : visiblePanels.sidebar;
  useEffect(() => {
    void emit("bindars://sidebar-visible", sidebarMenuVisible).catch(error => {
      console.warn("[sidebar] Failed to update the menu title:", error);
    });
  }, [sidebarMenuVisible]);

  const toggleToc = useCallback(() => {
    if (!documentOpen) return;
    const next = !visiblePanels.toc;
    preparePanelChange("toc", next);
    setTocVisible(next);
  }, [documentOpen, visiblePanels.toc, preparePanelChange, setTocVisible]);

  const toggleReaderControls = useCallback(() => {
    setReaderControlsVisible((v) => !v);
  }, []);

  const closeReaderControls = useCallback(() => {
    setReaderControlsVisible(false);
  }, []);

  const toggleAnnotationsPanel = useCallback(() => {
    if (!documentOpen) return;
    pendingNoteScrollRef.current = null;
    const next = !visiblePanels.notes;
    preparePanelChange("notes", next);
    setAnnotationsPanelVisible(next);
  }, [documentOpen, visiblePanels.notes, preparePanelChange]);

  const closeAnnotationsPanel = useCallback(() => {
    pendingNoteScrollRef.current = null;
    preparePanelChange("notes", false);
    setAnnotationsPanelVisible(false);
  }, [preparePanelChange]);

  const closeShortcuts = useCallback(() => {
    setShortcutsVisible(false);
  }, []);

  const showShortcuts = useCallback(() => {
    setShortcutsVisible(true);
  }, []);

  const openCommandPalette = useCallback(() => {
    setSearchFolderOnly(false);
    setCommandPaletteVisible(true);
  }, []);

  const closeCommandPalette = useCallback(() => {
    setCommandPaletteVisible(false);
    workspaceSearch.reset();
  }, [workspaceSearch.reset]);

  const exitFocusMode = useCallback(() => {
    const removedControlHadFocus = Boolean(document.activeElement?.closest(".focus-bar"));
    setFocusMode(false);
    if (removedControlHadFocus) {
      if (editingRef.current) editorSurfaceRef.current?.focus();
      else requestReaderFocus(searchVisible);
    }
  }, [requestReaderFocus, searchVisible]);

  const enterPresentation = useCallback(() => {
    if (isPrintInvoked()) return;
    if (
      actionAdmissionOwnerRef.current !== null
      || !isDocumentOpen(content)
      || !readerDocumentReady
      || !canEnterPresentationMode({
        documentOpen: true,
        editing,
        loading,
        actionAdmissionInFlight,
        focusMode,
        fileType,
      })
    ) return;
    const slides = parseSlides(content);
    if (slides.length === 0) return;
    slidesRef.current = slides;
    setCurrentSlide(0);
    setPresentationMode(true);
  }, [actionAdmissionInFlight, content, editing, loading, focusMode, fileType, readerDocumentReady]);

  const exitPresentation = useCallback(() => {
    setPresentationMode(false);
    setCurrentSlide(0);
    slidesRef.current = [];
    requestReaderFocus(searchVisible);
  }, [requestReaderFocus, searchVisible]);

  const nextSlide = useCallback(() => {
    setCurrentSlide((i) => Math.min(i + 1, slidesRef.current.length - 1));
  }, []);

  const prevSlide = useCallback(() => {
    setCurrentSlide((i) => Math.max(i - 1, 0));
  }, []);

  const openWorkspacePath = useCallback(
    (path: string) => {
      guardSidebarOpen({ kind: "navigate", path, anchor: null });
    },
    [guardSidebarOpen],
  );

  // Memoised so the Contents panel does not re-render on every App render.
  const connections = useMemo(() => !workspaceInsights.backlinks.length && !workspaceInsights.mentions.length ? null : (
    <div className="navigation-help">
      {!!workspaceInsights.backlinks.length && <details><summary>Linked from ({workspaceInsights.backlinks.length})</summary>
        {workspaceInsights.backlinks.map(link => <button className="block py-2 break-all" key={link.fromPath} onClick={() => openWorkspacePath(link.fromPath)}>{link.relPath}</button>)}
      </details>}
      {!!workspaceInsights.mentions.length && <details><summary>Unlinked mentions ({workspaceInsights.mentions.length})</summary>
        <p>Documents that mention this document’s title without a link.</p>
        {workspaceInsights.mentions.map(link => <button className="block py-2 break-all" key={link.path} onClick={() => openWorkspacePath(link.path)}>{link.relPath}</button>)}
      </details>}
    </div>
  ), [workspaceInsights.backlinks, workspaceInsights.mentions, openWorkspacePath]);

  const openWorkspaceHit = useCallback(
    (hit: WorkspaceSearchHit) => {
      guardAction({ kind: "open-workspace-hit", path: hit.path, headingId: hit.headingId, passage: hit.passage });
      closeCommandPalette();
    },
    [guardAction, closeCommandPalette],
  );

  const retryDocumentOpen = useCallback(() => {
    if (
      !documentError?.retryAction
      || documentError.retryAvailability !== "ready"
    ) return;
    if (guardAction(documentError.retryAction) === "busy") {
      toast("Finish the current action before retrying this file.", "error");
    }
  }, [documentError, guardAction, toast]);

  const dismissDocumentError = useCallback(() => {
    dismissError(documentError?.ownerToken);
  }, [dismissError, documentError?.ownerToken]);

  executePendingActionRef.current = async (action, annotationVersion) => {
    switch (action.kind) {
      case "close-window": {
        const appWindow = getCurrentWindow();
        try {
          await flushCurrentSession();
          // Exiting for the original close leaves no active editor. If one
          // exists now, it is a newer session and wins over the stale close.
          if (editingRef.current) {
            return;
          }
          if (closePolicy === "hide") {
            // Hiding emits no close-requested event, so there is no
            // programmatic-close handshake to finish; the process simply
            // stays available for Dock reopen and Finder delivery.
            await appWindow.hide();
          } else {
            programmaticCloseRef.current = { annotationVersion };
            // The resulting close-requested callback performs the final
            // new-session and annotation checks.
            await appWindow.close();
          }
        } catch (err) {
          programmaticCloseRef.current = null;
          console.error("[close-guard] Programmatic close or hide failed:", err);
          toast("Couldn't close the window. Your document is still open.", "error");
        }
        return;
      }
      case "quit-app": {
        try {
          await flushCurrentSession();
          // Recheck after persistence: a newly entered edit session still wins
          // over the stale quit, including while the session write was pending.
          if (editingRef.current) {
            console.warn("[quit-guard] A new edit session started before the quit completed; keeping the app running.");
            return;
          }
          if (action.restartForUpdate) {
            try {
              await installUpdateAndRestart();
            } catch (installError) {
              reportUpdateInstallFailureRef.current(installError);
            }
            return;
          }
          await invoke("exit_after_guarded_quit");
        } catch (error) {
          console.error("[quit-guard] Failed to exit after the guard completed:", error);
          toast("Couldn't quit Bindars. Your document is still open.", "error");
        }
        return;
      }
      case "new-file": {
        const recordLeft = leaveCurrentPlace();
        createNewDocument();
        recordLeft();
        // Until it is saved, a new document counts as Home for the next launch.
        void rememberHome();
        return;
      }
      case "copy-document": {
        // The departing save publishes the document before this render closure updates.
        const published = getPublishedDocument();
        if (editingRef.current || !published.filePath || published.content === null || !published.fileRevision) return;
        const recordLeft = leaveCurrentPlace();
        // Prepare Save As's buffer without mounting an editor or enabling autosave.
        // The admitted action owns the picker; cancellation leaves the reader intact.
        const sourcePath = published.filePath;
        const sourceName = published.fileName ?? "Untitled.md";
        const dot = sourceName.lastIndexOf(".");
        const extension = dot > 0 ? sourceName.slice(dot + 1).toLowerCase() : "md";
        const name = `${dot > 0 ? sourceName.slice(0, dot) : sourceName} copy.${extension}`;
        editor.enterEditMode(published.content, published.fileRevision);
        let adopted = false;
        try {
          const result = await editor.saveAs(name, sourcePath, { copy: true, extension });
          if (adoptsWrittenDestination(result)) {
            adopted = true;
            adoptSavedFile(result.file);
            workspaceIndex.updateSaved(result.file.canonicalPath, result.file.content, result.file.revision);
            beginEditSession(result.file.content, result.file.revision, result.file.canonicalPath);
            recordLeft();
            toast(`Copy saved to ${result.file.canonicalPath}`, "success");
          } else if (result.status === "error") {
            toast(result.message ?? "Couldn't create the copy. Choose another name or folder.", "error");
          }
        } finally {
          if (!adopted) editor.exitEditMode();
        }
        return;
      }
      case "open-file-dialog":
        await openFile((path, retryAction) => openAndRecordHistory(path, null, retryAction));
        return;
      case "try-sample": {
        // The admitted action owns the dialog, write and ordinary open together.
        // Cancel an earlier startup read before waiting for the destination.
        supersedePendingOpen();
        const generation = getOpenOwnership().generation;
        const isCurrent = () => getOpenOwnership().generation === generation;
        let defaultPath = "Welcome to Bindars.md";
        for (const directory of [documentDir, homeDir]) {
          try {
            const path = await directory();
            if (path && !path.includes("\0") && /^(?:[/\\]|[A-Za-z]:[/\\])/.test(path)) {
              defaultPath = `${path.replace(/[/\\]$/, "")}/Welcome to Bindars.md`;
              break;
            }
          } catch {
            // Directory resolution is a suggestion; the user can choose any location.
          }
        }
        if (!isCurrent()) return;
        try {
          const path = await save({
            defaultPath,
            filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
          });
          if (!path || !isCurrent()) return;
          await invoke("export_markdown_file", { path, content: welcomeContent });
          if (!isCurrent()) return;
          const result = await openAndRecordHistory(path, null, { kind: "open-file-path", path });
          if (result.status === "failed") {
            toast(`The example was saved to ${path}, but couldn't be opened. Open that file to try again.`, "error");
          } else if (result.status === "opened") {
            toast(`Example saved to ${result.canonicalPath}`, "success");
          }
        } catch (error) {
          if (isCurrent()) {
            toast(normalizeFileError(error, "Couldn't save the example. Choose another location and try again.").message, "error");
          }
        }
        return;
      }
      case "open-file-path":
        await openAndRecordHistory(action.path, null, action);
        return;
      case "find-notes":
        flushSync(() => flushAnnotationNoteRef.current?.());
        await waitForAnnotationSaves();
        setReconnectSource(action.path ?? null);
        return;
      case "open-recent":
        await handleOpenRecent(action.path, action);
        return;
      case "go-back":
        await handleGoBack(action);
        return;
      case "go-forward":
        await handleGoForward(action);
        return;
      case "go-home":
        // Already Home: change nothing, but still land on its heading.
        if (isDocumentOpen(getPublishedDocument().content) || getOpenOwnership().userOpenInFlight) {
          const recordLeft = leaveCurrentPlace();
          showHome();
          recordLeft();
        }
        requestFocus(false, { rowPath: null });
        return;
      case "navigate":
        await handleNavigateToFile(action.path, action.anchor, action);
        return;
      case "open-workspace-hit": {
        await handleNavigateToFile(action.path, action.headingId, action);
        const published = getPublishedDocument();
        if (action.passage && published.filePath && toPathIdentityKey(published.filePath) === toPathIdentityKey(action.path)) {
          setPendingSearchPassage({ path: published.filePath, passage: action.passage });
        }
        return;
      }
      case "restore-session":
        // A Retry from Home: unlike the launch restore itself, it records Home.
        await openAndRecordHistory(action.path, action.headingId, action);
        return;
    }
  };

  const openScene = useCallback((scene: SceneItem) => {
    if (!scene.headingId) return;
    scrollToHeading(scene.headingId);
  }, [scrollToHeading]);

  const navigateScene = useCallback((direction: -1 | 1) => {
    if (sceneItems.length === 0) return;
    const activeHeadingId = getActiveHeadingId();
    const currentIdx = activeHeadingId
      ? sceneItems.findIndex((s) => s.headingId === activeHeadingId)
      : -1;
    let targetIdx: number;
    if (currentIdx === -1) {
      targetIdx = direction === 1 ? 0 : sceneItems.length - 1;
    } else {
      targetIdx = currentIdx + direction;
    }
    if (targetIdx < 0 || targetIdx >= sceneItems.length) return;
    const target = sceneItems[targetIdx];
    if (!target.headingId) return;
    scrollToHeading(target.headingId);
  }, [getActiveHeadingId, sceneItems, scrollToHeading]);

  const handleDragEnter = useCallback(() => {
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragging(false);
  }, []);

  const handleDropPaths = useCallback(
    (paths: string[]) => {
      guardedOpenFilePath(paths);
    },
    [guardedOpenFilePath],
  );

  // Drag and drop
  const handleUnsupportedDrop = useCallback(() => {
    toast(`Only ${OPENABLE_FILE_TYPES_DESCRIPTION} files can be opened.`, "error");
  }, [toast]);
  useDragDrop({
    onDragEnter: handleDragEnter,
    onDragLeave: handleDragLeave,
    onDrop: handleDropPaths,
    onUnsupportedDrop: handleUnsupportedDrop,
  });

  const dispatchMenuAction = (action: MenuAction) => {
    // macOS has already toggled the checkmark, so this one is never ignored,
    // not by the dialog gate below and not by the listener's either.
    if (action === "auto-check-updates") {
      updates.toggleAutoCheck();
      return;
    }
    if (printPhase !== null || isPrintInvoked() || documentTransitionInFlightRef.current
      || boundaryFlushInFlightRef.current || showConfirmDialogRef.current || showConflictDialogRef.current
      || loading || presentationMode) return;
    switch (action) {
      case "new": guardedNewFile(); break;
      case "open": guardedOpenFile(); break;
      case "search-documents": openCommandPalette(); break;
      case "home": guardedGoHome(); break;
      case "save": if (editing) handleSave(); break;
      case "copy-document": if (documentOpen) guardAction({ kind: "copy-document" }); break;
      case "print": if (documentOpen && !editing) handlePrint(); break;
      case "find":
        if (editing) editorSurfaceRef.current?.find();
        else openSearch();
        break;
      case "find-next":
      case "find-previous":
        if (editing) {
          if (action === "find-next") editorSurfaceRef.current?.findNext();
          else editorSurfaceRef.current?.findPrevious();
        } else if (!searchVisible) openSearch();
        else if (action === "find-next") search.next();
        else search.previous();
        break;
      case "show-shortcuts": setShortcutsVisible(true); break;
      case "toggle-sidebar": changeSidebarVisibility(!sidebarMenuVisible); break;
      case "check-for-updates": updates.checkNow(homeShowing ? "inline" : "toast"); break;
    }
  };
  const menuActionRef = useRef(dispatchMenuAction);
  menuActionRef.current = dispatchMenuAction;
  useEffect(() => {
    let active = true;
    const unsubscribe = listen<{ action: MenuAction }>("bindars://menu-action", event => {
      if (!active) return;
      // The macOS checkmark has already moved, so this action must never be
      // ignored, even with a dialog open.
      if (event.payload.action === "auto-check-updates") {
        menuActionRef.current(event.payload.action);
        return;
      }
      // Keys keep their per-dialog rules; a menu click acts only when no dialog is open.
      if (!getActiveDialog()) menuActionRef.current(event.payload.action);
    }).catch(() => () => {});
    return () => {
      active = false;
      void unsubscribe.then(fn => fn()).catch(() => {});
    };
  }, []);

  // Keyboard shortcuts
  keyDownHandlerRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || getActiveDialog()?.dataset.appShortcuts === "blocked") return;
    // Native sheet events do not enter the webview. While pagination owns this
    // reader, skip app shortcuts but let system keys such as Cmd-Q through;
    // only a second Cmd/Ctrl-P must lose its default action.
    if (isPrintInvoked()) {
      if (isPrimaryModifier(e) && e.key.toLowerCase() === "p") e.preventDefault();
      return;
    }
    if (showConfirmDialog || showConflictDialog) return;
    if (isImeCompositionKey(e)) return;

    const ctrl = isPrimaryModifier(e);
    const key = e.key.toLowerCase();
    const altGraph = e.getModifierState?.("AltGraph") ?? false;
    // Option changes the printable key on macOS (Option+M is µ). Keep the
    // existing physical shortcut without treating AltGraph text as a command.
    const formattingShortcut = ctrl && e.altKey && !altGraph && (key === "m"
      || detectShortcutPlatform() === "macos" && e.code === "KeyM");
    const target = e.target as HTMLElement | null;
    const inInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable || Boolean(target.closest?.("[data-markdown-controls]")));
    const inEditorPanel = editing && typeof target?.closest === "function" && Boolean(target.closest(".cm-panel"));

    // Presentation keys yield to controls; Escape still exits the mode.
    if (presentationMode) {
      if (key === "escape") { e.preventDefault(); exitPresentation(); return; }
      if (inInput || target?.closest?.("select")) return;
      if (key === "enter" && target?.closest?.("button, a[href]")) return;
      if (key === " " && target?.closest?.("button")) return;
      if (key === "arrowright" || key === "arrowdown" || key === " " || key === "enter") {
        e.preventDefault();
        nextSlide();
        return;
      }
      if (key === "arrowleft" || key === "arrowup" || key === "backspace") {
        e.preventDefault();
        prevSlide();
        return;
      }
      if (key === "home") { e.preventDefault(); setCurrentSlide(0); return; }
      if (key === "end") { e.preventDefault(); setCurrentSlide(slidesRef.current.length - 1); return; }
      return; // Block all other shortcuts while presenting
    }

    // CodeMirror owns its search panel except for the global save contract.
    // Ctrl/Cmd+S must flush the editor even while the panel input has focus.
    if (inEditorPanel && !(ctrl && key === "s")) {
      const appShortcutBeforeInput = isGoHomeShortcut(e) || ctrl && (
        key === "k"
        || key === "n"
        || key === "o"
        || key === "e"
        || formattingShortcut
        || (e.shiftKey && key === "t")
      );
      if (appShortcutBeforeInput) e.preventDefault();
      return;
    }

    if (ctrl && key === "k") {
      e.preventDefault();
      if (commandPaletteVisible) {
        closeCommandPalette();
      } else {
        dispatchMenuAction("search-documents");
      }
      return;
    }

    if (commandPaletteVisible) {
      // The input owns arrow selection; result buttons retain native keyboard behavior.
      if (target?.tagName !== "INPUT") return;
      if (key === "arrowdown") {
        e.preventDefault();
        workspaceSearch.moveNext();
      } else if (key === "arrowup") {
        e.preventDefault();
        workspaceSearch.movePrevious();
      } else if (key === "enter") {
        const hit = workspaceSearch.selectedHit;
        if (hit) {
          e.preventDefault();
          openWorkspaceHit(hit);
        }
      }
      return;
    }

    // App owns this persisted view preference. Reader and Fountain sessions
    // deliberately leave Ctrl+Alt+M inert rather than borrowing the Notes
    // shortcut's behavior.
    if (formattingShortcut) {
      if (editing && fileType === "markdown") {
        e.preventDefault();
        markdownFormatting.toggle();
      }
      return;
    }

    // Ctrl+N: create a document (must run before inInput bail-out)
    if (ctrl && key === "n") {
      e.preventDefault();
      dispatchMenuAction("new");
      return;
    }

    // Ctrl+O: open a file (must run before the editor input bail-out)
    if (ctrl && key === "o") {
      e.preventDefault();
      dispatchMenuAction("open");
      return;
    }

    // Home (must run before the editor input bail-out)
    if (isGoHomeShortcut(e)) {
      e.preventDefault();
      dispatchMenuAction("home");
      return;
    }

    // Ctrl+S: save in edit mode (must run before inInput bail-out)
    if (ctrl && key === "s") {
      e.preventDefault();
      dispatchMenuAction("save");
      return;
    }

    // Ctrl+E: toggle edit mode (must run before inInput bail-out)
    if (ctrl && key === "e") {
      e.preventDefault();
      if (canToggleEditMode({
        documentOpen: isDocumentOpen(content),
        editing,
        loading,
        documentTransitionInFlight,
      })) toggleEditMode();
      return;
    }

    // Ctrl+Shift+T: cycle theme (must run before the editor input bail-out)
    if (ctrl && e.shiftKey && key === "t") {
      e.preventDefault();
      cycleTheme();
      return;
    }

    // SearchBar owns Enter and primary-G in its field; Escape closes Find.
    if (inInput && searchVisible) {
      if (key === "escape") {
        e.preventDefault();
        closeSearch();
        return;
      }
      return;
    }

    if (editing && target?.closest?.("[data-markdown-controls]") && ctrl
      && ((key === "f" && !e.shiftKey) || key === "g")) {
      e.preventDefault();
      dispatchMenuAction(key === "f" ? "find" : e.shiftKey ? "find-previous" : "find-next");
      return;
    }

    // Escape in the editor surface
    if (inInput && editing) {
      if (key === "escape") {
        e.preventDefault();
        guardedExitEditMode();
        return;
      }
      if (ctrl && key === "p") {
        e.preventDefault();
        return;
      }
      return;
    }

    if (inInput) return;

    if (shortcutsVisible) {
      if (e.key === "?" && ctrl && !e.altKey && formatShortcutLabel("showShortcuts")) {
        e.preventDefault();
        closeShortcuts();
      }
      return;
    }

    if (ctrl && key === "d") {
      e.preventDefault();
      const activeHeadingId = getActiveHeadingId();
      if (activeHeadingId && isDocumentOpen(content) && !editing && annotationsReady) {
        const heading = headings.find((h) => h.id === activeHeadingId);
        if (heading) {
          toggleBookmark(heading.id, heading.text);
        }
      }
    } else if (ctrl && e.shiftKey && !e.altKey && key === "m") {
      e.preventDefault();
      if (documentOpen && !editing) toggleAnnotationsPanel();
    } else if (ctrl && key === "f" && !e.shiftKey) {
      e.preventDefault();
      dispatchMenuAction("find");
    } else if (ctrl && key === "g" && !editing && !target?.closest?.("select")) {
      e.preventDefault();
      dispatchMenuAction(e.shiftKey ? "find-previous" : "find-next");
    } else if (ctrl && key === "p") {
      e.preventDefault();
      dispatchMenuAction("print");
    } else if (key === "escape" && searchVisible) {
      e.preventDefault();
      closeSearch();
    } else if (ctrl && key === "b") {
      e.preventDefault();
      toggleSidebar();
    } else if (ctrl && key === "j") {
      e.preventDefault();
      if (documentOpen && !editing) toggleToc();
    } else if (ctrl && e.key === "\\") {
      e.preventDefault();
      toggleSidebar();
      if (documentOpen && !editing) toggleToc();
    } else if (ctrl && e.shiftKey && key === "f") {
      e.preventDefault();
      if (documentOpen && !editing) {
        if (focusMode) exitFocusMode();
        else {
          // Transfer focus only from UI that Focus mode removes.
          const active = document.activeElement;
          if (
            active?.closest("header, [data-reader-panel], [data-character-focus]")
            || document.getElementById(readerControlsId)?.contains(active)
          ) requestReaderFocus(searchVisible);
          closeReaderControls();
          setFocusMode(true);
        }
      }
    } else if (key === "escape" && !ctrl && !e.altKey && !e.shiftKey) {
      if (focusMode) {
        e.preventDefault();
        exitFocusMode();
      } else if (editing) {
        e.preventDefault();
        guardedExitEditMode();
      } else if (focusedCharacter) {
        e.preventDefault();
        setFocusedCharacter(null);
      } else if (documentOpen) {
        // Bring the keyboard back to the page after other Escape handlers.
        const main = mainScrollRef.current;
        if (main && !main.contains(document.activeElement)) {
          e.preventDefault();
          main.focus({ preventScroll: true });
        }
      }
    } else if (e.altKey && key === "arrowleft") {
      e.preventDefault();
      guardedGoBack();
    } else if (e.altKey && key === "arrowright") {
      e.preventDefault();
      guardedGoForward();
    } else if (e.altKey && key === "arrowup" && !ctrl && !e.shiftKey) {
      e.preventDefault();
      navigateScene(-1);
    } else if (e.altKey && key === "arrowdown" && !ctrl && !e.shiftKey) {
      e.preventDefault();
      navigateScene(1);
    } else if (e.key === "?" && ctrl && !e.altKey && formatShortcutLabel("showShortcuts")) {
      e.preventDefault();
      dispatchMenuAction("show-shortcuts");
    } else if (key === "f5") {
      e.preventDefault();
      if (isDocumentOpen(content) && !editing && !focusMode && fileType !== "fountain") {
        enterPresentation();
      }
    }
  };

  useEffect(() => {
    const stableKeyDownHandler = (e: KeyboardEvent) => keyDownHandlerRef.current(e);
    window.addEventListener("keydown", stableKeyDownHandler);
    return () => window.removeEventListener("keydown", stableKeyDownHandler);
  }, []);

  // All signals request the same guarded cleanup; no event can bypass active
  // print media or a native request still waiting for its completion callback.
  useEffect(() => {
    printMountedRef.current = true;
    const media = window.matchMedia?.("print");
    const beforePrint = () => {
      if (!printSessionRef.current?.invoked) {
        printSessionRef.current = { invoked: true, nativePending: false };
      }
      document.body.setAttribute("data-printing", "true");
      flushSync(() => setPrintPhase("printing"));
      armPrintCleanup();
    };
    const check = () => {
      if (printSessionRef.current?.invoked) printCleanupControllerRef.current?.check();
    };
    const mediaChanged = () => {
      if (media?.matches && !printSessionRef.current?.invoked) beforePrint();
      else if (!media?.matches) check();
    };
    const detach = () => {
      window.removeEventListener("afterprint", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      media?.removeEventListener("change", mediaChanged);
    };
    window.addEventListener("beforeprint", beforePrint);
    window.addEventListener("afterprint", check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    media?.addEventListener("change", mediaChanged);
    return () => {
      printMountedRef.current = false;
      window.removeEventListener("beforeprint", beforePrint);
      if (printSessionRef.current?.invoked) {
        // The native operation outlives React teardown. Retain only recovery
        // listeners until it ends; never update unmounted React state.
        printDisposeRef.current = detach;
      } else {
        detach();
        clearPrintSession();
      }
    };
  }, [armPrintCleanup, clearPrintSession]);

  useEffect(() => {
    if (appReady) {
      signalAppReady();
      return;
    }
    const timer = setTimeout(() => setStartupTimedOut(true), STARTUP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [appReady]);

  // Suppress render while startup state is settling — loading screen covers #root
  if (!appReady) return null;

  // The open error is the single source for file recovery; a persisted missing
  // session is reported into it at startup (handleSessionRestore).
  const recoveryAction = documentError?.source === "open" ? documentError.retryAction : null;
  const retryDisabled = documentError?.retryAvailability !== "ready" || loading || actionAdmissionInFlight;
  const recentRecovery: WelcomeRecovery | null = error && recoveryAction && "path" in recoveryAction
    ? { path: recoveryAction.path, error, retryDisabled }
    : null;
  const welcomeRecovery = !documentOpen ? recentRecovery : null;
  const recoveryPathKey = recentRecovery ? toPathIdentityKey(recentRecovery.path) : null;
  // The newest saved entry, never one known to be unavailable.
  const newestRecentPath = recentFiles[0]?.path ?? null;
  const continuePath = newestRecentPath && toPathIdentityKey(newestRecentPath) !== recoveryPathKey
    && !missingPaths.has(toPathIdentityKey(newestRecentPath)) ? newestRecentPath : null;
  const dismissRecentRecovery = () => {
    if (!recentRecovery) return;
    dismissDocumentError();
    if (!documentOpen) void rememberHome();
  };
  // Removing the unavailable entry also dismisses its recovery; Dismiss alone
  // keeps the entry in recent files.
  const removeRecentFile = (path: string) => {
    if (toPathIdentityKey(path) === recoveryPathKey) dismissRecentRecovery();
    removeRecent(path, { recoverable: true });
  };
  const recentRemoval = removedRecent ? {
    file: removedRecent,
    restore: () => {
      const restored = restoreRemovedRecent();
      if (restored) toast(`Added ‘${restored.name}’ back to Recent.`);
    },
    dismiss: dismissRecentRemoval,
  } : null;

  return (
    <div
      className={`app-shell h-screen flex flex-col bg-bg-desk text-text-primary overflow-hidden ${fileName ? "has-document" : ""}`}
      style={
        {
          "--header-row-height": `${HEADER_HEIGHT_PX}px`,
          "--heading-scroll-margin": `${HEADING_SCROLL_MARGIN_PX}px`,
        } as CSSProperties
      }
    >
      {printing && (
        <div className="print-status">
          <span role="status">{printPhase === "preparing" ? "Preparing print…" : "Print dialog requested"}</span>
          {printPhase === "preparing" && (
            <button type="button" onClick={() => {
              clearPrintSession();
              mainScrollRef.current?.focus({ preventScroll: true });
            }}>Cancel</button>
          )}
        </div>
      )}

      {!focusMode && !printing && !presentationMode && (
        <Header
          fileName={fileName}
          filePath={filePath}
          theme={theme}
          themeChosen={themeChosen}
          onCycleTheme={cycleTheme}
          onNewFile={guardedNewFile}
          onOpenFile={guardedOpenFile}
          onShowShortcuts={showShortcuts}
          onToggleSidebar={toggleSidebar}
          onToggleToc={toggleToc}
          sidebarVisible={visiblePanels.sidebar}
          tocVisible={visiblePanels.toc}
          notesVisible={visiblePanels.notes}
          onToggleReaderControls={toggleReaderControls}
          readerControlsVisible={readerControlsVisible}
          readerControlsId={readerControlsId}
          readerControlsTriggerRef={readerControlsTriggerRef}
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onGoBack={guardedGoBack}
          onGoForward={guardedGoForward}
          onGoHome={guardedGoHome}
          atHome={!documentOpen && !launchOpening}
          isEditing={editing}
          isSaving={showSaveProgress}
          isDirty={editor.dirty}
          isDraft={documentOpen && editing && !filePath}
          saveChoosesLocation={!filePath || currentFileIsDraft}
          isSavedFlash={savedFlash}
          saveWarning={saveWarning}
          canSave={!actionAdmissionInFlight && editing && (editor.dirty || !filePath || currentFileIsDraft)}
          canToggleEdit={canToggleEdit}
          onToggleEdit={toggleEditMode}
          onSave={handleSave}
          onFind={openSearch}
          onSearchDocuments={openCommandPalette}
          zoom={interfaceZoom.zoom}
          onZoom={interfaceZoom.change}
          onMakeCopy={() => guardAction({ kind: "copy-document" })}
          statsSummary={statsSummary}
          progressTextRef={progressTextRef}
          onToggleAnnotations={toggleAnnotationsPanel}
          hasAnnotations={highlights.length > 0 || bookmarks.length > 0}
          onPrint={handlePrint}
          onPresent={enterPresentation}
          canPresent={canPresent}
          fileType={fileType}
          updatePill={updatePill}
          onUpdatePill={updatePillAction}
        />
      )}

      <div className="flex flex-1 min-h-0 relative" data-side-panels={hasVisibleReaderPanel(visiblePanels) ? "shown" : "hidden"}>
        <Sidebar
          visible={visiblePanels.sidebar}
          recentFiles={sidebarRecentFiles}
          recentDetails={recentDetails}
          recentRemoval={recentRemoval}
          announceRecentRemoval={documentOpen}
          recentHistoryUnavailable={recentFilesStatus !== "ready"}
          currentFilePath={filePath}
          openingPath={openingPath}
          workspaceRootPath={workspaceRoot.rootPath}
          workspaceState={workspaceIndex.state}
          docs={workspaceIndex.docs}
          onRestoreFolder={workspaceRoot.setRootPath}
          onOpenRecent={guardedOpenRecent}
          onRemoveRecent={removeRecentFile}
          recovery={recentRecovery}
          onRetry={retryDocumentOpen}
          onChooseWorkspaceRoot={() => workspaceRoot.chooseRoot(filePath ? parentPath(filePath) : undefined)}
          onClearWorkspaceRoot={workspaceRoot.clearRoot}
          onReindexWorkspace={workspaceIndex.reindex}
          onShowDrafts={workspaceIndex.showDrafts}
          onOpenWorkspacePath={openWorkspacePath}
          onOpenCommandPalette={openCommandPalette}
          onFindNotes={path => guardAction({ kind: "find-notes", path })}
        />

        {/* Search stays above the scroller so navigating a match cannot hide it. */}
        <div className="reader-column flex flex-col flex-1 min-w-0 min-h-0 relative bg-bg-primary" inert={presentationMode}>
          {isDocumentOpen(content) && !focusMode && !printing && !presentationMode && (
            <div
              ref={progressBarRef}
              className="reading-progress print-hide origin-left"
              style={{
                transform: "scaleX(0)",
                transition: reducedMotion ? "none" : "transform 80ms linear",
              }}
            />
          )}
          {interfaceZoom.error && <p role="status" className="p-3 text-sm">{interfaceZoom.error}</p>}
          {passageNotice && <p role="status" className="p-3 text-sm">{passageNotice} <button onClick={() => { setPassageNotice(null); search.clear(); }}>Dismiss</button></p>}
          {!editing && (
            <SearchBar
              visible={searchVisible}
              focusRequest={searchFocusRequest}
              query={search.query}
              matchCount={search.matchCount}
              currentIndex={search.currentIndex}
              limited={search.limited}
              windowed={search.windowed}
              onQueryChange={search.setQuery}
              onNext={search.next}
              onPrevious={search.previous}
              onClose={closeSearch}
            />
          )}

          <div
            className="reading-pane flex flex-col flex-1 min-w-0 min-h-0 relative"
            style={{
              "--reader-column-width": `${readerColumnWidthPx(settings)}px`,
              ...(documentOpen ? { "--reader-panel-balance": `${readerPanelBalance(visiblePanels)}px` } : {}),
            } as CSSProperties}
          >
            {showReadingHint && (
              <HintBar text="Select text to highlight it or add a note." dismissLabel="Dismiss reading hint"
                icon={<><path d="m9 11 8-8 4 4-8 8-4-4Z" /><path d="m9 11-4 4 4 4 4-4M5 19l-2 2h6" /></>}
                onDismiss={dismissReadingHint} readerRef={mainScrollRef} hiddenForSearch={searchVisible} />
            )}
            {sidebarHintRequested && sidebarHintAvailable && !sidebarVisible && !showReadingHint && canShowDocumentHint && (
              <HintBar text="Your recent documents are in the sidebar." dismissLabel="Dismiss sidebar hint"
                icon={<><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /></>}
                action={{ label: "Show Sidebar", onClick: () => { dismissSidebarHint(); toggleSidebar(); } }}
                onDismiss={dismissSidebarHint} readerRef={mainScrollRef} hiddenForSearch={searchVisible} />
            )}
            <main
              ref={mainScrollRef}
              tabIndex={-1}
              aria-label="Document"
              className={`flex-1 ${documentOpen ? "overflow-y-scroll" : "overflow-y-auto"} reading-surface min-w-0 min-h-0 relative`}
            >
              {loading && (
                // Over a shown document a quick open stays off the page, so it cannot
                // push the text down; a slow one appears with Cancel.
                <div
                  className={documentOpen && !openingSlow ? "sr-only"
                    : "max-w-[65ch] mx-auto px-6 pt-6 text-sm text-text-muted flex flex-wrap items-center gap-x-3 gap-y-2"}
                >
                  <span role="status" aria-live="polite" aria-atomic="true">
                    {openingSlow
                      ? "Still opening. Cloud and external files can take longer to become available."
                      : launchOpening && openingPath ? `Opening ${pathFileName(openingPath)}…` : "Opening file..."}
                  </span>
                  {openingSlow && (
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={handleCancelPendingOpen}
                      className="min-h-6 px-2 rounded-control border border-border text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors duration-120 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-indicator"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              )}

              {error && !welcomeRecovery && (
                <ErrorBanner
                  error={error}
                  onDismiss={dismissDocumentError}
                  onAction={documentError?.retryAction ? retryDocumentOpen : undefined}
                  actionLabel={documentError?.retryAction ? "Retry" : undefined}
                  actionDisabled={retryDisabled}
                />
              )}

              {fileWatcher.unavailable && (
                <div role="status" className="max-w-[65ch] mx-auto px-6 pt-6 pb-3 text-sm text-text-secondary">
                  Automatic file watching is unavailable. Bindars checks for changes when you return to this window.{" "}
                  <button type="button" className="underline" onClick={fileWatcher.retry}>Retry file watching</button>
                </div>
              )}

              {isDocumentOpen(content) && editing && editor.buffer !== null ? (
                <MarkdownEditor
                  key={`${editorSessionKey}:${fileType}`}
                  ref={editorSurfaceRef}
                  buffer={editor.buffer}
                  initialPosition={editorInitialPosition?.source ?? null}
                  initialScreenTopPx={editorInitialPosition?.screenTopPx ?? null}
                  scrollRootRef={mainScrollRef}
                  fileType={fileType}
                  markdownFormattingEnabled={markdownFormattingEnabled}
                  filePath={filePath}
                  onToggleMarkdownFormatting={markdownFormatting.toggle}
                  onFormattingRefusal={reason => toast(reason, "info")}
                  settings={settings}
                  saveError={editor.saveError}
                  canSaveAsAfterError={editor.saveErrorRecovery === "save-as"}
                  canDismissSaveError={!editor.savePathBlocked}
                  recoveryPath={editor.recoveryPath}
                  onBufferChange={publishEditorBuffer}
                  onSaveAsAfterError={handleSaveAsAfterError}
                  onDismissSaveError={editor.dismissSaveError}
                />
              ) : preparedDocument?.status === "too-complex" ? (
                <DocumentNotice
                  contentRef={contentRef}
                  title={`Document ${DOCUMENT_COMPLEXITY_REASON}`}
                  message={preparedDocument.message}
                />
              ) : preparedDocument?.status === "parse-failed" ? (
                <DocumentNotice
                  contentRef={contentRef}
                  title="Screenplay could not be displayed"
                  message={preparedDocument.message}
                />
              ) : preparedDocument?.status === "ready" && preparedDocument.format === "fountain" ? (
                <FountainRenderer
                  // As with Markdown, discard marked DOM as a unit on source changes.
                  key={content}
                  parsed={preparedDocument.parsedFountain}
                  settings={settings}
                  contentRef={contentRef}
                  focusedCharacter={focusedCharacter}
                />
              ) : isDocumentOpen(content) && preparedDocument?.status === "ready" ? (
                <MarkdownRenderer
                  content={content}
                  filePath={filePath || ""}
                  imagesAuthorized={imagesAuthorized}
                  settings={settings}
                  contentRef={contentRef}
                  onOpenFragment={openMarkdownFragment}
                  onNavigateToFile={guardedNavigateToFile}
                />
              ) : homeShowing ? (
                <EmptyState
                  onOpenFile={guardedOpenFile}
                  onNewFile={guardedNewFile}
                  onTrySample={() => { guardAction({ kind: "try-sample" }); }}
                  onShowShortcuts={showShortcuts}
                  canTrySample={!actionAdmissionInFlight}
                  canFocus={sessionRestored && !loading && !actionAdmissionInFlight && !homeEntered
                    && !readerControlsVisible && !shortcutsVisible && !commandPaletteVisible}
                  preferHome={homeEntered || restoredHome}
                  recentFiles={recentFiles}
                  recentHistoryUnavailable={recentFilesStatus !== "ready"}
                  recentDetails={recentDetails}
                  recentRemoval={recentRemoval}
                  continuePath={continuePath}
                  onOpenRecent={guardedOpenRecent}
                  onRemoveRecent={removeRecentFile}
                  openingPath={openingPath}
                  recovery={welcomeRecovery}
                  onRetry={retryDocumentOpen}
                  onDismiss={dismissRecentRecovery}
                  appVersion={APP_VERSION}
                  updates={updateLine}
                />
              ) : null}
            </main>
          </div>
        </div>

        <ReaderNavigation
          connections={connections}
          ref={readerNavigationRef}
          visible={visiblePanels.toc}
          headings={headings}
          scrollRootRef={mainScrollRef}
          syncIntervalMs={visiblePanels.toc ? 100 : 250}
          useIntersectionObserver={visiblePanels.toc}
          onActiveHeadingChange={handleActiveHeadingChange}
          scenes={sceneItems}
          sceneStatsByHeadingId={sceneStatsByHeadingId}
          scriptCharacters={fileType === "fountain" ? scriptStats?.characters ?? [] : []}
          focusedCharacter={focusedCharacter}
          onToggleCharacterFocus={handleToggleCharacterFocus}
          isBookmarked={isBookmarked}
          onToggleBookmark={annotationsReady ? toggleBookmark : undefined}
          onOpenHeading={scrollToHeading}
          onOpenScene={openScene}
        />

        <AnnotationsPanel
          onFindNotes={() => guardAction({ kind: "find-notes" })}
          key={filePath}
          flushNoteRef={flushAnnotationNoteRef}
          startNoteRef={startNoteRef}
          visible={visiblePanels.notes}
          annotationStatus={annotationStatus}
          annotationsReady={annotationsReady}
          saving={annotationsSaving}
          mutationsDisabled={actionAdmissionInFlight}
          dataWarning={annotationDataWarning}
          locations={annotationLocations}
          onRemoveBookmark={removeBookmark}
          filePath={filePath}
          onRestoreRecord={restoreAnnotationRecord}
          loadError={annotationLoadError}
          saveError={annotationSaveError}
          canRetrySave={canRetryAnnotationSave}
          highlights={highlights}
          bookmarks={bookmarks}
          onRetryLoad={retryAnnotationLoad}
          onRetrySave={retryAnnotationSave}
          onRemoveHighlight={removeHighlight}
          onUpdateHighlight={updateHighlight}
          onClickHighlight={handleClickHighlight}
          onChoosePassage={handleChoosePassage}
          onClickBookmark={handleClickBookmark}
          onClose={closeAnnotationsPanel}
          fileName={fileName}
          headings={headings}
          getHighlightPlaces={getHighlightPlaces}
        />

        {!focusMode && !presentationMode && (
          <ReaderControls
            visible={readerControlsVisible}
            id={readerControlsId}
            triggerRef={readerControlsTriggerRef}
            settings={settings}
            theme={theme}
            onSetTheme={setTheme}
            onUpdate={updateSettings}
            onReset={resetSettings}
            onClose={closeReaderControls}
          />
        )}
      </div>

      {!editing && !actionAdmissionInFlight && readerDocumentReady && annotationsReady && isDocumentOpen(content) && !presentationMode && (
        <HighlightToolbar
          key={JSON.stringify([filePath, content])}
          source={content ?? ""}
          contentRef={contentRef}
          isEditing={editing}
          getActiveHeadingId={getActiveHeadingId}
          onHighlight={handleHighlight}
          onNote={handleNote}
          passageChoice={passageChoice?.isCurrent() ? passageChoice : null}
          onPassageChoiceEnd={endPassageChoice}
        />
      )}
      {focusMode && (
        <FocusBar
          fileName={fileName}
          isSaving={showSaveProgress}
          isDirty={editor.dirty}
          isDraft={documentOpen && editing && !filePath}
          isSavedFlash={savedFlash}
          saveWarning={saveWarning}
          onExit={exitFocusMode}
          statsSummary={statsSummary}
          progressTextRef={progressTextRef}
          reducedEffects={reducedMotion}
        />
      )}
      {focusedCharacter && parsedFountain && fileType === "fountain" && !focusMode && !presentationMode && (
        <div
          role="status"
          data-character-focus
          className="print-hide fixed bottom-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-4 py-2 rounded-full surface-raised select-none"
        >
          <span className="text-sm text-accent-text font-medium truncate max-w-[200px]">
            {focusedCharacter}
          </span>
          <button
            type="button"
            onClick={() => setFocusedCharacter(null)}
            className="text-xs text-text-secondary hover:text-text-primary cursor-pointer transition-colors duration-120"
            title={`Exit character focus (${formatShortcutLabel("escape")})`}
            aria-label="Exit character focus"
          >
            Exit
          </button>
        </div>
      )}
      {presentationMode && (
        <PresentationView
          slides={slidesRef.current}
          currentSlide={currentSlide}
          settings={settings}
          filePath={filePath || ""}
          imagesAuthorized={imagesAuthorized}
          onExit={exitPresentation}
          onNext={nextSlide}
          onPrev={prevSlide}
          onNavigateToFile={guardedNavigateToFile}
        />
      )}
      <DropZone visible={isDragging} />
      {reconnectSource !== undefined && <ReconnectNotesDialog sourcePath={reconnectSource} settings={settings}
        onClose={() => setReconnectSource(undefined)} onReconnect={reconnectAnnotations} onOpen={openWorkspacePath} />}
      <ShortcutOverlay visible={shortcutsVisible} onClose={closeShortcuts} />
      <CommandPalette
        visible={commandPaletteVisible}
        query={workspaceSearch.query}
        pending={workspaceSearch.pending}
        results={workspaceSearch.results}
        selectedIndex={workspaceSearch.selectedIndex}
        status={workspaceIndex.state.status}
        folderName={workspaceRoot.rootPath ? pathFileName(workspaceRoot.rootPath) : undefined}
        folderOnly={searchFolderOnly}
        onFolderOnly={setSearchFolderOnly}
        totalDocuments={workspaceSearch.totalDocuments}
        incompleteCount={incompleteCount}
        onQueryChange={workspaceSearch.setQuery}
        onClose={closeCommandPalette}
        onOpenHit={openWorkspaceHit}
        onHoverIndex={workspaceSearch.setSelectedIndex}
      />
      <AnnotationExitDialog paths={annotationExit.paths} waiting={annotationExit.waiting}
        onKeepOpen={annotationExit.keepOpen} onRetry={annotationExit.retry}
        onQuit={annotationExit.quitWithoutSaving} pendingRecords={pendingAnnotationRecords} />
      <ConfirmDialog
        visible={showConfirmDialog}
        title={fileName ? `Save changes to “${fileName}”?` : "Save changes to this document?"}
        message={
          editor.saveError
            ? `${editor.saveError} If you don't save, your changes can't be recovered.`
            : confirmUsesSaveAs
              ? "This document couldn't be saved to its current location. If you don't save a copy, your changes can't be recovered."
              : "If you don't save, your changes can't be recovered."
        }
        confirmLabel={confirmUsesSaveAs ? "Save As…" : "Save"}
        cancelLabel="Keep editing"
        secondaryLabel="Don't save"
        secondaryTone="danger"
        secondaryPlacement="start"
        onConfirm={handleConfirmSave}
        onCancel={handleConfirmCancel}
        onSecondary={handleConfirmDiscard}
        onDismiss={handleConfirmCancel}
      />
      <ConfirmDialog
        visible={showConflictDialog}
        busy={conflictOverwritePending}
        title={fileName ? `“${fileName}” changed outside Bindars` : "This document changed outside Bindars"}
        message="It changed while you were editing. If you use the other version, your changes here can't be recovered. If you keep your changes, they replace the other version."
        confirmLabel="Use other version"
        initialFocus="cancel"
        secondaryLabel="Keep my changes"
        secondaryTone="danger"
        cancelLabel="Cancel"
        onConfirm={handleConflictReload}
        onSecondary={handleConflictOverwrite}
        onCancel={handleConflictCancel}
        onDismiss={handleConflictCancel}
      />
    </div>
  );
}

export default App;
