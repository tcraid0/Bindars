import { memo, useState, useRef, useEffect, useCallback, useId } from "react";
import type { Theme, FileType } from "../types";
import { revealDocument, revealDocumentLabel } from "../lib/reveal-document";
import { detectShortcutPlatform, formatShortcutLabel } from "../lib/shortcut-labels";
import { useToast } from "./ToastProvider";
import { SaveWhisper } from "./SaveWhisper";
import { useDismissiblePopover } from "../hooks/useDismissiblePopover";
import { DownloadProgress } from "./DownloadProgress";
import { FolderIcon } from "./icons";

const textButtonClass = "rounded-control text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors duration-120";
// A full-width row in a toolbar menu (Export, View).
const menuRowClass = "w-full text-left px-3 py-2 text-sm text-text-primary hover:bg-bg-hover transition-colors duration-120";

interface HeaderProps {
  onFind?: () => void;
  onSearchDocuments?: () => void;
  zoom?: number;
  onZoom?: (direction: number) => void;
  fileName: string | null;
  filePath: string | null;
  theme: Theme;
  themeChosen?: boolean;
  onCycleTheme: () => void;
  onNewFile: () => void;
  onOpenFile: () => void;
  onShowShortcuts: () => void;
  onToggleSidebar: () => void;
  onToggleToc: () => void;
  sidebarVisible: boolean;
  tocVisible: boolean;
  notesVisible: boolean;
  onToggleReaderControls: () => void;
  readerControlsVisible: boolean;
  readerControlsId: string;
  readerControlsTriggerRef: React.RefObject<HTMLButtonElement | null>;
  canGoBack: boolean;
  canGoForward: boolean;
  onGoBack: () => void;
  onGoForward: () => void;
  onGoHome: () => void;
  atHome: boolean;
  isEditing: boolean;
  isDraft?: boolean;
  saveChoosesLocation?: boolean;
  isSaving?: boolean;
  isDirty: boolean;
  isSavedFlash: boolean;
  saveWarning: string | null;
  canSave: boolean;
  canToggleEdit: boolean;
  onToggleEdit: () => void;
  onSave: () => void;
  onMakeCopy?: () => void;
  statsSummary: string | null;
  progressTextRef: React.RefObject<HTMLSpanElement | null>;
  onToggleAnnotations: () => void;
  hasAnnotations: boolean;
  onPrint: () => void;
  onPresent: () => void;
  canPresent: boolean;
  fileType: FileType;
  /** The update marker for the toolbar, or null for no pill. */
  updatePill?: { label: string; busy: boolean; ready: boolean; percent?: number | null } | null;
  onUpdatePill?: () => void;
}

const themeLabels: Record<Theme, string> = {
  light: "Light",
  sepia: "Sepia",
  dark: "Dark",
  "deep-dark": "Midnight",
};

function HeaderComponent({
  onFind, onSearchDocuments, zoom = 1, onZoom,
  fileName,
  filePath,
  theme,
  themeChosen,
  onCycleTheme,
  onNewFile,
  onOpenFile,
  onShowShortcuts,
  onToggleSidebar,
  onToggleToc,
  sidebarVisible,
  tocVisible,
  notesVisible,
  onToggleReaderControls,
  readerControlsVisible,
  readerControlsId,
  readerControlsTriggerRef,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onGoHome,
  atHome,
  isEditing,
  isDraft = false,
  saveChoosesLocation = isDraft,
  isSaving = false,
  isDirty,
  isSavedFlash,
  saveWarning,
  canSave,
  canToggleEdit,
  onToggleEdit,
  onSave,
  onMakeCopy,
  statsSummary,
  progressTextRef,
  onToggleAnnotations,
  hasAnnotations,
  onPrint,
  onPresent,
  canPresent,
  fileType,
  updatePill,
  onUpdatePill,
}: HeaderProps) {
  const { toast } = useToast();
  const isMac = detectShortcutPlatform() === "macos";
  const revealLabel = revealDocumentLabel();
  const hasSaveFeedback = Boolean(saveWarning || isDraft || isDirty || isSavedFlash);
  const [exportOpen, setExportOpen] = useState(false);
  const exportTriggerRef = useRef<HTMLButtonElement>(null);
  const exportPanelRef = useRef<HTMLDivElement>(null);
  const exportId = useId();
  const [viewOpen, setViewOpen] = useState(false);
  const viewTriggerRef = useRef<HTMLButtonElement>(null);
  const viewPanelRef = useRef<HTMLDivElement>(null);
  const viewId = useId();
  useDismissiblePopover({ open: viewOpen, triggerRef: viewTriggerRef, panelRef: viewPanelRef, onClose: () => setViewOpen(false) });
  const dismissExport = useDismissiblePopover({
    open: exportOpen && Boolean(fileName) && !isEditing,
    triggerRef: exportTriggerRef,
    panelRef: exportPanelRef,
    onClose: () => setExportOpen(false),
  });

  useEffect(() => {
    if (!fileName || isEditing) setExportOpen(false);
  }, [fileName, isEditing]);

  const handlePrint = useCallback(() => {
    dismissExport(true);
    onPrint();
  }, [dismissExport, onPrint]);

  const handlePresent = useCallback(() => {
    dismissExport(true);
    onPresent();
  }, [dismissExport, onPresent]);

  const handleRevealFile = useCallback(() => {
    if (!filePath) return;
    const fallback = isMac ? "Couldn't show this file in Finder" : "Couldn't show this file in its folder";
    void revealDocument(filePath, fallback).catch((error: Error) => toast(error.message, "error"));
  }, [filePath, isMac, toast]);

  return (
    <header
      className="document-header print-hide flex items-center px-4 shrink-0 select-none"
      style={{ height: "var(--header-height, 52px)" }}
      data-tauri-drag-region
    >
      {/* Left: sidebar toggle, back/forward, Home */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label="Sidebar"
          aria-expanded={sidebarVisible}
          className="p-1.5 rounded-control hover:bg-bg-hover text-text-secondary transition-colors duration-120"
          title={`${sidebarVisible ? "Hide" : "Show"} Sidebar (${formatShortcutLabel("toggleSidebar")})`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <line x1="9" y1="3" x2="9" y2="21" />
          </svg>
        </button>
        <button
          type="button"
          onClick={onGoBack}
          disabled={!canGoBack}
          aria-label="Go back"
          className="p-1.5 rounded-control hover:bg-bg-hover text-text-secondary transition-colors duration-120 disabled:opacity-30 disabled:pointer-events-none"
          title={`Go back (${formatShortcutLabel("goBack")})`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="19" y1="12" x2="5" y2="12" />
            <polyline points="12 19 5 12 12 5" />
          </svg>
        </button>
        <button
          type="button"
          onClick={onGoForward}
          disabled={!canGoForward}
          aria-label="Go forward"
          className="p-1.5 rounded-control hover:bg-bg-hover text-text-secondary transition-colors duration-120 disabled:opacity-30 disabled:pointer-events-none"
          title={`Go forward (${formatShortcutLabel("goForward")})`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="5" y1="12" x2="19" y2="12" />
            <polyline points="12 5 19 12 12 19" />
          </svg>
        </button>
        {/* Named by its visible label. On Home it stays focusable and says where you are. */}
        <button
          type="button"
          onClick={onGoHome}
          aria-current={atHome ? "page" : undefined}
          className="flex items-center gap-1.5 ml-1 px-2 py-1 rounded-control text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary aria-[current=page]:text-text-primary transition-colors duration-120"
          title={`Home (${formatShortcutLabel("goHome")})`}
        >
          <svg className="size-5 overflow-visible" aria-hidden="true"><use href="#bindars-symbol" /></svg>
          Home
        </button>
      </div>

      {/* Keep document identity and mode controls anchored as secondary content changes. */}
      <div className="document-header-context flex-1 flex items-center gap-1.5 px-4 min-w-0" data-tauri-drag-region>
        {fileName && (
          <>
            <div className="flex-1 min-w-0" data-tauri-drag-region>
              <div className="document-header-filename text-sm text-text-muted truncate" title={fileName}>
                {fileName}
              </div>
              <div className="document-header-detail h-4 flex items-center overflow-hidden text-[11px] text-text-muted whitespace-nowrap" data-tauri-drag-region>
                <SaveWhisper
                  isDraft={isDraft}
                  saving={isSaving}
                  dirty={isDirty}
                  saved={isSavedFlash}
                  warning={saveWarning}
                />
                {statsSummary && !isEditing && (
                  <span className={saveWarning ? "hidden" : "truncate"}>
                    {hasSaveFeedback && (
                      <span
                        className={`px-1${!saveWarning && !isDraft && !isDirty && isSavedFlash ? " save-whisper-saved" : ""}`}
                        aria-hidden="true"
                      >·</span>
                    )}
                    <span ref={progressTextRef} className="inline-block min-w-[2.5ch] text-right">0%</span>
                    {" · "}
                    {statsSummary}
                  </span>
                )}
              </div>
            </div>
            <div className="w-7 shrink-0">
              {filePath && (
                <button
                  type="button"
                  onClick={handleRevealFile}
                  aria-label={revealLabel}
                  className="p-1.5 rounded-control hover:bg-bg-hover text-text-muted hover:text-text-primary transition-colors duration-120"
                  title={`${revealLabel}\n${filePath}`}
                >
                  <FolderIcon />
                </button>
              )}
            </div>
            {/* The buttons use rounded (4px): the group's corner less its 2px padding, so the corners nest.
              A recessed track; the active half is a small raised piece. */}
            <div role="group" aria-label="Document mode" className="document-mode relative grid grid-cols-2 shrink-0 rounded-control border border-transparent bg-bg-hover p-0.5">
              <span key={filePath ?? fileName} aria-hidden="true" data-editing={isEditing} className="mode-slider absolute rounded surface-lifted" />
              <button
                type="button"
                onClick={() => { if (isEditing) onToggleEdit(); }}
                disabled={!canToggleEdit}
                aria-label="Read mode"
                aria-pressed={!isEditing}
                className={`relative px-2 py-1 rounded text-xs transition-colors duration-120 disabled:opacity-30 disabled:pointer-events-none ${!isEditing ? "text-text-primary" : "text-text-muted hover:text-text-primary"}`}
                title={`Read mode (${formatShortcutLabel("toggleEditMode")})`}
              >Read</button>
              <button
                type="button"
                onClick={() => { if (!isEditing) onToggleEdit(); }}
                disabled={!canToggleEdit}
                aria-label="Edit mode"
                aria-pressed={isEditing}
                className={`relative px-2 py-1 rounded text-xs transition-colors duration-120 disabled:opacity-30 disabled:pointer-events-none ${isEditing ? "text-text-primary" : "text-text-muted hover:text-text-primary"}`}
                title={`Edit mode (${formatShortcutLabel("toggleEditMode")})`}
              >Edit</button>
            </div>

          </>
        )}
      </div>

      {/* Right: controls */}
      <div className="document-header-actions flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onNewFile}
          className={`px-2.5 py-1.5 ${textButtonClass}`}
          title={`New file (${formatShortcutLabel("newFile")})`}
        >
          New
        </button>
        <button
          type="button"
          onClick={onOpenFile}
          className={`px-2.5 py-1.5 ${textButtonClass}`}
          title={`Open file (${formatShortcutLabel("openFile")})`}
        >
          Open
        </button>
        {/* Reading actions and Save share one fixed slot (three 30px icons + two 4px gaps)
            so mode changes and Save appearing never move other controls. */}
        {fileName && <div className="flex items-center gap-1 w-[98px] shrink-0">
          {isEditing ? (
            canSave && (
              <button
                type="button"
                onClick={onSave}
                className={`px-2.5 py-1.5 ${textButtonClass}`}
                title={`${saveChoosesLocation ? "Save to choose a filename and location" : "Save"} (${formatShortcutLabel("saveFile")})`}
              >
                Save
              </button>
            )
          ) : (
            <>
              {/* Export dropdown */}
              {fileName && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={(event) => {
                      // WebKit does not focus buttons on pointer activation.
                      // Keep Escape and subsequent Tab navigation in this disclosure.
                      event.currentTarget.focus();
                      setExportOpen((v) => !v);
                    }}
                    ref={exportTriggerRef}
                    aria-label="Export options"
                    aria-expanded={exportOpen}
                    aria-controls={exportOpen ? exportId : undefined}
                    className={`p-1.5 rounded-control hover:bg-bg-hover transition-colors duration-120 ${
                      exportOpen ? "text-accent-text" : "text-text-secondary hover:text-text-primary"
                    }`}
                    title={`Export (${formatShortcutLabel("print")})`}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="6 9 6 2 18 2 18 9" />
                      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                      <rect x="6" y="14" width="12" height="8" />
                    </svg>
                  </button>
                  {exportOpen && (
                    <div
                      id={exportId}
                      ref={exportPanelRef}
                      role="group"
                      aria-label="Export options"
                      className="document-header-popover absolute right-0 mt-1 w-[220px] surface-raised rounded-surface py-1 z-50"
                      style={{ animation: "fadeIn 100ms ease" }}
                    >
                      {onMakeCopy && filePath && (
                        <button
                          type="button"
                          disabled={!canToggleEdit}
                          onClick={() => { dismissExport(true); onMakeCopy(); }}
                          className={`${menuRowClass} disabled:opacity-50`}
                        >Make a copy…</button>
                      )}
                      <button
                        type="button"
                        onClick={handlePrint}
                        className={`${menuRowClass} flex items-center gap-2`}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="6 9 6 2 18 2 18 9" />
                          <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                          <rect x="6" y="14" width="12" height="8" />
                        </svg>
                        Print to PDF
                        <kbd className="shortcut-hint">{formatShortcutLabel("print")}</kbd>
                      </button>
                      {fileType !== "fountain" && (
                        <button
                          type="button"
                          onClick={handlePresent}
                          disabled={!canPresent}
                          className={`${menuRowClass} flex items-center gap-2 disabled:opacity-50 disabled:pointer-events-none`}
                        >
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="2" y="3" width="20" height="14" rx="2" />
                            <line x1="8" y1="21" x2="16" y2="21" />
                            <line x1="12" y1="17" x2="12" y2="21" />
                          </svg>
                          Present as Slides
                          <kbd className="shortcut-hint">{formatShortcutLabel("presentation")}</kbd>
                        </button>
                      )}
                      <div className="border-t border-border mt-1 pt-1 px-3 py-1.5">
                        <p className="text-[11px] text-text-muted leading-tight">
                          Tip: Uncheck "Headers and footers" in the print dialog for clean output.
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={onToggleAnnotations}
                aria-label="Highlights & notes"
                aria-expanded={notesVisible}
                className={`p-1.5 rounded-control hover:bg-bg-hover transition-colors duration-120 ${
                  hasAnnotations ? "text-accent-text" : "text-text-secondary hover:text-text-primary"
                }`}
                title={`${notesVisible ? "Hide" : "Show"} Highlights & notes (${formatShortcutLabel("toggleAnnotations")})`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                </svg>
              </button>
              <button
                type="button"
                onClick={onToggleToc}
                aria-label="Contents"
                aria-expanded={tocVisible}
                className="p-1.5 rounded-control text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors duration-120"
                title={`${tocVisible ? "Hide" : "Show"} Contents (${formatShortcutLabel("toggleTableOfContents")})`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              </button>
            </>
          )}
        </div>}
        {/* Find is a Read action. Edit keeps its place, hidden and inert, so the
          Read/Edit switch and the controls beside it never move. */}
        {fileName && <button type="button" disabled={isEditing}
          className={`p-1.5 ${textButtonClass}${isEditing ? " invisible" : ""}`} onClick={onFind} title={`Find in Document (${formatShortcutLabel("searchDocument")})`}>Find in Document</button>}
        <button type="button" className={`p-1.5 ${textButtonClass}`} onClick={onSearchDocuments} title={`Search documents (${formatShortcutLabel("workspaceSwitcher")})`}>Search</button>
        <div className="relative text-sm">
          <button ref={viewTriggerRef} aria-expanded={viewOpen} aria-controls={viewOpen ? viewId : undefined}
            title="Interface zoom" className={`p-1.5 ${textButtonClass}`} onClick={event => { event.currentTarget.focus(); setViewOpen(open => !open); }}>View</button>
          {viewOpen && <div id={viewId} ref={viewPanelRef} role="group" aria-label="Interface zoom" className="document-header-popover interface-zoom-controls absolute right-0 mt-1 z-50 surface-raised rounded-surface py-1 w-44">
            <p className="px-3 py-1.5 text-[11px] text-text-muted">Interface: {Math.round(zoom * 100)}%</p>
            <button className={menuRowClass} onClick={() => onZoom?.(1)}>Zoom In</button>
            <button className={menuRowClass} onClick={() => onZoom?.(-1)}>Zoom Out</button>
            <button className={menuRowClass} onClick={() => onZoom?.(0)}>Actual Size</button>
          </div>}
        </div>
        <button
          type="button"
          onClick={onToggleReaderControls}
          ref={readerControlsTriggerRef}
          aria-label="Reader settings"
          aria-haspopup="dialog"
          aria-expanded={readerControlsVisible}
          aria-controls={readerControlsVisible ? readerControlsId : undefined}
          className="p-1.5 rounded-control text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors duration-120"
          title={`${readerControlsVisible ? "Hide" : "Show"} Reader settings`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 7V4h16v3" />
            <path d="M9 20h6" />
            <path d="M12 4v16" />
          </svg>
        </button>
        <button
          type="button"
          onClick={onCycleTheme}
          aria-label={`Switch theme (current: ${themeLabels[theme]})`}
          className="px-2.5 py-1.5 rounded-control text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors duration-120"
          title={`Theme: ${themeLabels[theme]} (${formatShortcutLabel("cycleTheme")})`}
        >
          <span aria-hidden="true" className="theme-icons" data-transition={themeChosen}>
            <svg data-active={theme === "light"} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="5" />
              <line x1="12" y1="1" x2="12" y2="3" />
              <line x1="12" y1="21" x2="12" y2="23" />
              <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
              <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
              <line x1="1" y1="12" x2="3" y2="12" />
              <line x1="21" y1="12" x2="23" y2="12" />
              <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
              <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
            </svg>
            <svg data-active={theme === "sepia"} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 18a5 5 0 0 0-10 0" />
              <line x1="12" y1="9" x2="12" y2="3" />
              <line x1="4.22" y1="10.22" x2="5.64" y2="11.64" />
              <line x1="1" y1="18" x2="3" y2="18" />
              <line x1="21" y1="18" x2="23" y2="18" />
              <line x1="18.36" y1="11.64" x2="19.78" y2="10.22" />
              <line x1="23" y1="22" x2="1" y2="22" />
            </svg>
            <svg data-active={theme === "dark"} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
            <svg data-active={theme === "deep-dark"} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2l1.09 3.26L16 6l-2.91.74L12 10l-1.09-3.26L8 6l2.91-.74L12 2z" />
              <path d="M5 13l.72 2.17L8 16l-2.28.83L5 19l-.72-2.17L2 16l2.28-.83L5 13z" />
              <path d="M19 14l.6 1.8L21.4 16.6l-1.8.6-.6 1.8-.6-1.8-1.8-.6 1.8-.6.6-1.8z" />
            </svg>
          </span>
        </button>
        {updatePill && (
          <button
            type="button"
            onClick={onUpdatePill}
            disabled={updatePill.busy}
            aria-disabled={updatePill.busy || undefined}
            title={updatePill.ready ? "Restart Bindars to finish updating" : undefined}
            className={[
              "relative px-2 py-1 rounded-control text-xs font-medium border border-border transition-colors duration-120",
              updatePill.ready ? "text-accent-text" : "text-text-primary",
              updatePill.busy ? "" : "hover:bg-bg-hover",
            ].join(" ")}
          >
            {updatePill.label}
            {updatePill.busy && <DownloadProgress percent={updatePill.percent ?? null} />}
          </button>
        )}
        <button
          type="button"
          onClick={onShowShortcuts}
          aria-label="Keyboard Shortcuts"
          className="p-1.5 rounded-control text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors duration-120"
          title={`Keyboard Shortcuts${formatShortcutLabel("showShortcuts") ? ` (${formatShortcutLabel("showShortcuts")})` : ""}`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 0 1 5 .5c0 1.5-2.5 1.5-2.5 3M12 16h.01" />
          </svg>
        </button>
      </div>
    </header>
  );
}

export const Header = memo(HeaderComponent);
