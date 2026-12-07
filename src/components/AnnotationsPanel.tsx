import { READER_PANEL_WIDTHS } from "../lib/reader-panels";
import { memo, useState, useRef, useEffect, useCallback, useLayoutEffect, useId } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { displayHighlightColor, readAnnotationRecord } from "../lib/annotation-record";
import type { Highlight, Bookmark, HeadingItem } from "../types";
import { useToast } from "./ToastProvider";
import { buildAnnotationMarkdown, type HighlightPlace } from "../lib/annotation-export";
import { COPY_FAILED_MESSAGE, copyText } from "../lib/clipboard";
import { normalizeFileError } from "../lib/native-file-error";
import type { AnnotationLoadStatus } from "../lib/annotation-state";
import { focusAfterRemoval } from "../lib/focus-after-removal";
import { isImeCompositionKey } from "../lib/keyboard";
import { detectShortcutPlatform } from "../lib/shortcut-labels";

interface AnnotationsPanelProps {
  onFindNotes?: () => void;
  visible: boolean;
  filePath?: string | null;
  onRestoreRecord?: (record: unknown) => void;
  saving?: boolean;
  mutationsDisabled?: boolean;
  dataWarning?: string | null;
  locations?: Record<string, string>;
  onRemoveBookmark?: (id: string) => void;
  flushNoteRef?: React.RefObject<(() => void) | null>;
  startNoteRef?: React.RefObject<((id: string) => void) | null>;
  annotationStatus: AnnotationLoadStatus;
  annotationsReady: boolean;
  loadError: string | null;
  saveError: string | null;
  canRetrySave: boolean;
  highlights: Highlight[];
  bookmarks: Bookmark[];
  onRetryLoad: () => void;
  onRetrySave: () => void;
  onRemoveHighlight: (id: string) => void;
  onUpdateHighlight: (id: string, updates: Partial<Pick<Highlight, "color" | "note">>) => void;
  onClickHighlight: (id: string) => void;
  onChoosePassage?: (id: string) => void;
  onClickBookmark: (headingId: string) => void;
  onClose: () => void;
  fileName: string | null;
  headings: HeadingItem[];
  /** Painted highlights in reading order. Passages without a mark go under "Location unavailable". */
  getHighlightPlaces?: () => HighlightPlace[];
}

/** Reading state only; the panel retains ownership of editing and saving. */
function NoteText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element) return;
    const measure = () => {
      // Measure the real three-line layout even while the note is expanded.
      // Restore the class before painting; never change the reading state here.
      element.classList.add("line-clamp-3");
      const overflows = element.scrollHeight > element.clientHeight;
      if (!overflows && !expanded && document.activeElement === toggleRef.current) element.focus({ preventScroll: true });
      setClipped(overflows);
      if (expanded) element.classList.remove("line-clamp-3");
    };
    measure();
    const observer = new window.ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <div className="flex-1 min-w-0 pl-4.5">
      <p ref={textRef} id={id} tabIndex={-1} className={`text-xs text-text-muted italic whitespace-pre-wrap [overflow-wrap:anywhere] ${expanded ? "" : "line-clamp-3"}`}>{text}</p>
      {(clipped || expanded) && (
        <button ref={toggleRef} type="button" aria-expanded={expanded} aria-controls={id}
          className="text-xs text-accent-text hover:underline mt-1"
          onClick={() => {
            if (expanded && !clipped) textRef.current?.focus({ preventScroll: true });
            setExpanded(value => !value);
          }}>
          {expanded ? "Show less" : "Read more"}
        </button>
      )}
    </div>
  );
}

export const AnnotationsPanel = memo(function AnnotationsPanel({
  visible, onFindNotes,
  saving, mutationsDisabled, dataWarning, locations, onRemoveBookmark, flushNoteRef, startNoteRef, filePath, onRestoreRecord,
  annotationStatus,
  annotationsReady,
  loadError,
  saveError,
  canRetrySave,
  highlights,
  bookmarks,
  onRetryLoad,
  onRetrySave,
  onRemoveHighlight,
  onUpdateHighlight,
  onClickHighlight,
  onChoosePassage,
  onClickBookmark,
  onClose,
  fileName,
  headings,
  getHighlightPlaces,
}: AnnotationsPanelProps) {
  const isMac = detectShortcutPlatform() === "macos";
  const [recoveryRecord, setRecoveryRecord] = useState<unknown>(null);
  // Recovery tools are rare: one discoverable control holds them, so healthy
  // notes come first. Actual problems still show as alerts above.
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const recoveryId = useId();
  const canRestore = !!filePath && !!onRestoreRecord;
  const recoveryActions = !!onFindNotes || canRestore;
  const [restoring, setRestoring] = useState(false);
  const restoreBusy = useRef(false);
  const [exporting, setExporting] = useState(false);
  const exportBusy = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const { toast } = useToast();
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteBuffer, setNoteBuffer] = useState("");
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  const draft = useRef<{ id: string; text: string; commit: AnnotationsPanelProps["onUpdateHighlight"] } | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const restoreNoteFocusRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    const id = restoreNoteFocusRef.current;
    if (editingNoteId || !id) return;
    restoreNoteFocusRef.current = null;
    const action = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>("[data-note-action]") ?? [])
      .find((button) => button.dataset.noteAction === id);
    (action ?? closeRef.current)?.focus();
  }, [editingNoteId]);

  // Auto-focus textarea when editing starts
  useEffect(() => {
    if (editingNoteId && noteRef.current) {
      noteRef.current.focus();
    }
  }, [editingNoteId]);

  const startNote = useCallback((id: string, text: string) => {
    const current = draft.current;
    if (current?.id === id) return;
    if (current) current.commit(current.id, { note: current.text.trim() || undefined });
    draft.current = { id, text, commit: onUpdateHighlight };
    setEditingNoteId(id);
    setNoteBuffer(text);
  }, [onUpdateHighlight]);

  const saveNote = useCallback(() => {
    const current = draft.current;
    draft.current = null;
    if (!current) return;
    current.commit(current.id, { note: current.text.trim() || undefined });
    setEditingNoteId(null);
    setNoteBuffer("");
  }, []);

  const cancelEditNote = useCallback(() => {
    draft.current = null;
    setEditingNoteId(null);
    setNoteBuffer("");
  }, []);

  useLayoutEffect(() => {
    if (flushNoteRef) flushNoteRef.current = saveNote;
    return () => { if (flushNoteRef?.current === saveNote) flushNoteRef.current = null; };
  }, [flushNoteRef, saveNote]);
  useLayoutEffect(() => {
    const startNewNote = (id: string) => startNote(id, "");
    if (startNoteRef) startNoteRef.current = startNewNote;
    return () => { if (startNoteRef?.current === startNewNote) startNoteRef.current = null; };
  }, [startNoteRef, startNote]);
  useEffect(() => { if (!visible) saveNote(); }, [visible, saveNote]);
  useEffect(() => () => {
    // The captured callback belongs to the document where editing began.
    const current = draft.current;
    draft.current = null;
    if (current) current.commit(current.id, { note: current.text.trim() || undefined });
  }, []);

  const handleNoteKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (isImeCompositionKey(e.nativeEvent)) return;
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        restoreNoteFocusRef.current = editingNoteId;
        saveNote();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        restoreNoteFocusRef.current = editingNoteId;
        cancelEditNote();
      }
    },
    [saveNote, cancelEditNote, editingNoteId],
  );

  const finishRecovery = () => {
    restoreBusy.current = false;
    if (alive.current) {
      setRecoveryRecord(null);
      setRestoring(false);
    }
  };

  const restoreRecovery = async () => {
    if (!filePath || !onRestoreRecord || !annotationsReady || mutationsDisabled || restoreBusy.current) return;
    // Hold ownership from the picker through confirmation, including before
    // React renders the disabled button. App keys this panel by document path.
    restoreBusy.current = true;
    setRestoring(true);
    let confirming = false;
    try {
      const path = await open({ multiple: false, filters: [{ name: "Highlights & notes recovery", extensions: ["json"] }] });
      if (!alive.current || !path || typeof path !== "string") return;
      const recovery = await invoke<{ documents: Record<string, unknown> }>("read_annotation_recovery", { path });
      if (!alive.current) return;
      const record = recovery.documents[filePath];
      if (!record) { toast("This recovery copy has no highlights or notes for this document.", "error"); return; }
      readAnnotationRecord(record);
      saveNote();
      setRecoveryRecord(record);
      confirming = true;
    } catch { if (alive.current) toast("Couldn't read the recovery copy. Your highlights and notes were not changed.", "error"); }
    finally { if (!confirming) finishRecovery(); }
  };

  // Include the note still being typed in both Copy and Export.
  const buildText = useCallback((name: string) => {
    const currentDraft = draft.current;
    const current = currentDraft ? highlights.map((hl) => hl.id === currentDraft.id
      ? { ...hl, note: currentDraft.text.trim() || undefined } : hl) : highlights;
    return buildAnnotationMarkdown({
      fileName: name,
      highlights: current,
      bookmarks,
      headings,
      places: getHighlightPlaces?.() ?? [],
    });
  }, [highlights, bookmarks, headings, getHighlightPlaces]);

  const handleCopy = useCallback(() => {
    if (!fileName) return;
    // Start the clipboard write before saving the note: WebKit accepts it only during the click.
    void copyText(buildText(fileName))
      .then(() => toast("Highlights and notes copied"))
      .catch(() => toast(COPY_FAILED_MESSAGE, "error"));
    saveNote();
  }, [fileName, buildText, saveNote, toast]);

  const handleExport = useCallback(async () => {
    if (!fileName || exportBusy.current) return;
    exportBusy.current = true;
    setExporting(true);
    const markdown = buildText(fileName);
    saveNote();
    const baseName = fileName.replace(/\.[^.]+$/, "");
    try {
      const savePath = await save({
        defaultPath: `${baseName}-highlights-and-notes.md`,
        filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
      });
      if (!savePath) return;
      await invoke("export_markdown_file", { path: savePath, content: markdown });
      toast("Highlights and notes exported");
    } catch (error) {
      toast(normalizeFileError(error, "Export failed").message, "error");
    } finally {
      exportBusy.current = false;
      if (alive.current) setExporting(false);
    }
  }, [fileName, buildText, saveNote, toast]);

  if (!visible) return null;

  const hasContent = highlights.length > 0 || bookmarks.length > 0;

  return (
    <aside
      ref={panelRef}
      className="print-hide shrink-0 overflow-y-auto"
      data-reader-panel="notes"
      style={{ width: READER_PANEL_WIDTHS.notes, animation: "tocIn 250ms cubic-bezier(0.2, 0, 0, 1)" }}
    >
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <h2 className="ui-section-label">
          Highlights &amp; notes
        </h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            // Keep a note being typed open until the click. Closing it on mouse
            // down made WebKit refuse the clipboard write on macOS.
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleCopy}
            disabled={!hasContent}
            aria-label="Copy highlights & notes"
            title="Copy highlights & notes as text"
            className="px-2 py-0.5 rounded-control text-xs font-medium text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-30 disabled:cursor-not-allowed"
          >
            Copy
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={!hasContent || exporting}
            aria-label="Export highlights & notes as Markdown"
            title="Export highlights & notes as Markdown"
            className="p-1 rounded-control hover:bg-bg-hover text-text-muted disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </button>
          <button
            type="button"
            onClick={onClose}
            ref={closeRef}
            aria-label="Close highlights & notes"
            className="p-1 rounded-control hover:bg-bg-hover text-text-muted"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {saving && <p className="px-4 pb-2 text-xs text-text-muted" role="status">Saving highlights and notes...</p>}
      {dataWarning && <p className="px-4 pb-2 text-xs text-text-muted" role="alert">{dataWarning}</p>}
      {loadError && (
        <div className="mx-4 mb-3 rounded-surface border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">
          <p>{loadError}</p>
          <button
            type="button"
            onClick={onRetryLoad}
            className="mt-2 text-xs font-medium underline underline-offset-2"
          >
            Retry
          </button>
        </div>
      )}

      {saveError && (
        <div className="mx-4 mb-3 rounded-surface border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">
          <p>{saveError}</p>
          <button
            type="button"
            onClick={onRetrySave}
            disabled={!canRetrySave}
            className="mt-2 text-xs font-medium underline underline-offset-2 disabled:opacity-50 disabled:no-underline"
          >
            Retry
          </button>
        </div>
      )}

      {annotationStatus === "idle" && (
        <p className="px-4 text-sm text-text-muted">
          Open a file to highlight passages and add notes.
        </p>
      )}

      {annotationStatus === "loading" && !loadError && (
        <p className="px-4 text-sm text-text-muted">
          Loading highlights and notes...
        </p>
      )}

      {annotationsReady && !hasContent && (
        <div className="px-4 mb-3 text-sm text-text-muted">
          <p className="text-text-secondary">Select text in the document to highlight it or add a note.</p>
          <p className="mt-1">You can also bookmark a heading in Contents.</p>
        </div>
      )}

      {bookmarks.length > 0 && (
        <div className="px-4 mb-4">
          <h3 className="ui-subsection-label mb-2">
            Bookmarks
          </h3>
          <ul className="space-y-1">
            {bookmarks.map((bm) => (
              <li key={bm.id} className="group relative pr-6">
                <button
                  type="button"
                  onClick={() => onClickBookmark(bm.headingId)}
                  className="w-full text-left flex items-center gap-2 px-2 py-1.5 rounded-control text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors duration-120"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-accent-text shrink-0">
                    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                  </svg>
                  <span className="truncate">{bm.headingText}</span>
                </button>
                {!headings.some((heading) => heading.id === bm.headingId) && <p className="px-2 text-xs text-text-muted">Location unavailable</p>}
                {onRemoveBookmark && <button type="button" aria-label="Remove bookmark" disabled={mutationsDisabled}
                  className="absolute right-0 top-2 text-text-muted hover:text-text-primary"
                  onClick={(event) => {
                    focusAfterRemoval(event.currentTarget.parentElement, closeRef.current);
                    onRemoveBookmark(bm.id);
                  }}>×</button>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {highlights.length > 0 && (
        <div className="px-4 mb-4">
          <h3 className="ui-subsection-label mb-2">
            Highlights
          </h3>
          <ul className="space-y-1">
            {highlights.map((hl) => (
              <li key={hl.id} className="group relative">
                <button
                  type="button"
                  onClick={() => onClickHighlight(hl.id)}
                  className="w-full text-left flex items-start gap-2 px-2 py-1.5 pr-8 rounded-control text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors duration-120"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0 mt-1"
                    style={{ backgroundColor: `var(--highlight-${displayHighlightColor(hl.color)})` }}
                  />
                  <span className="line-clamp-2 flex-1">&ldquo;{hl.exact}&rdquo;</span>
                </button>
                <button
                  type="button"
                  disabled={mutationsDisabled}
                  aria-label="Remove highlight"
                  className="absolute right-2 top-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-text-muted hover:text-text-primary shrink-0 p-0.5 rounded-control transition-opacity duration-100"
                  onClick={(event) => {
                    focusAfterRemoval(event.currentTarget.parentElement, closeRef.current);
                    onRemoveHighlight(hl.id);
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>

                {locations && locations[hl.id] !== "located" && <p className="px-2 text-xs text-text-muted">
                  {locations[hl.id] === "missing" ? "Location unavailable" : locations[hl.id] === "uncertain" ? "Location uncertain" : "Locating highlight..."}
                </p>}
                {onChoosePassage && <button type="button" disabled={mutationsDisabled || !annotationsReady}
                  data-passage-action={hl.id} className="px-2 py-1 text-xs text-accent-text hover:underline"
                  onClick={() => { saveNote(); onChoosePassage(hl.id); }}>Choose passage</button>}
                {typeof hl.originalExcerpt === "string" && <p className="px-2 pb-1 text-xs text-text-muted whitespace-pre-wrap [overflow-wrap:anywhere]">
                  Original excerpt: {hl.originalExcerpt}
                </p>}
                {/* Note display / edit */}
                {editingNoteId === hl.id ? (
                  <div className="px-2 pb-1.5">
                    <textarea
                      ref={noteRef}
                      autoCorrect={isMac ? "off" : undefined}
                      disabled={mutationsDisabled}
                      value={noteBuffer}
                      onChange={(e) => {
                        if (draft.current) draft.current.text = e.target.value;
                        setNoteBuffer(e.target.value);
                      }}
                      onBlur={saveNote}
                      onKeyDown={handleNoteKeyDown}
                      aria-label="Highlight note"
                      rows={3}
                      className="w-full text-xs bg-bg-primary text-text-primary border border-border rounded-control px-2 py-1 resize-none focus:outline-none focus:ring-1 focus:ring-accent-indicator"
                      placeholder="Add a note..."
                    />
                  </div>
                ) : hl.note ? (
                  <div className="px-2 pb-1.5 flex items-start gap-1">
                    <NoteText key={`${filePath}:${hl.id}`} text={hl.note} />
                    <button
                      type="button"
                      disabled={mutationsDisabled}
                      aria-label="Edit note"
                      data-note-action={hl.id}
                      onClick={() => startNote(hl.id, hl.note || "")}
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-text-muted hover:text-text-primary p-0.5 rounded-control transition-opacity duration-100 shrink-0"
                    >
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                      </svg>
                    </button>
                  </div>
                ) : (
                  <div className="px-2 pb-1 pl-6.5">
                    <button
                      type="button"
                      disabled={mutationsDisabled}
                      onClick={() => startNote(hl.id, hl.note || "")}
                      data-note-action={hl.id}
                      className="text-xs text-accent-text hover:underline"
                    >
                      Add note
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {recoveryActions && (
        <div className="px-4 mb-4">
          <button type="button" aria-expanded={recoveryOpen} aria-controls={recoveryId}
            onClick={() => setRecoveryOpen((open) => !open)}
            className="flex items-center gap-1 -ml-1 px-1 py-0.5 rounded-control text-xs text-text-muted hover:text-text-primary hover:bg-bg-hover">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
              className={`transition-transform duration-120 ${recoveryOpen ? "rotate-90" : ""}`}>
              <polyline points="9 6 15 12 9 18" />
            </svg>
            Missing notes?
          </button>
          {recoveryOpen && (
            <div id={recoveryId} className="mt-1 pl-4 text-xs text-text-muted space-y-2">
              {onFindNotes && (
                <div>
                  <p>Moved or renamed this document? Bring its notes over from the old location.</p>
                  <button type="button" className="mt-0.5 text-accent-text hover:underline" onClick={onFindNotes}>Reconnect notes…</button>
                </div>
              )}
              {canRestore && (
                <div>
                  <p>Saved a recovery copy when quitting? Restore this document’s highlights and notes from it.</p>
                  <button type="button" disabled={!annotationsReady || mutationsDisabled || restoring}
                    className="mt-0.5 text-accent-text hover:underline disabled:opacity-50 disabled:no-underline"
                    onClick={() => void restoreRecovery()}>Restore recovery copy</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {/* After its opener, so the opener is enabled again before focus returns to it. */}
      <ConfirmDialog visible={recoveryRecord !== null} title="Restore highlights & notes?"
        message="Replace this document's current highlights, notes, and bookmarks with the recovery copy? The copy itself will be kept."
        confirmLabel="Restore highlights & notes" cancelLabel="Cancel" initialFocus="cancel"
        onConfirm={() => {
          try { if (recoveryRecord) onRestoreRecord?.(recoveryRecord); }
          finally { finishRecovery(); }
        }}
        onCancel={finishRecovery} onDismiss={finishRecovery} />
    </aside>
  );
});
