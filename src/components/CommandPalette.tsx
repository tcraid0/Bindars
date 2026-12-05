import { memo, useEffect, useRef, type MouseEvent } from "react";
import { DialogFrame } from "./DialogFrame";
import type { WorkspaceSearchHit, WorkspaceStatus } from "../types";
import { fileName, locationLabel } from "../lib/paths";
import { documentTitle } from "../lib/document-title";
import { MAX_WORKSPACE_BODY_CHARS } from "../lib/workspace-limits";
import { PathDetails } from "./PathDetails";
interface CommandPaletteProps {
  visible: boolean;
  query: string;
  pending: boolean;
  results: WorkspaceSearchHit[];
  selectedIndex: number;
  status: WorkspaceStatus;
  folderName?: string;
  folderOnly?: boolean;
  onFolderOnly?: (value: boolean) => void;
  totalDocuments?: number;
  incompleteCount?: number;
  onQueryChange: (value: string) => void;
  onClose: () => void;
  onOpenHit: (hit: WorkspaceSearchHit) => void;
  onHoverIndex: (index: number) => void;
}
function CommandPaletteComponent(props: CommandPaletteProps) {
  const {
    visible,
    query,
    pending,
    results,
    selectedIndex,
    status,
    onQueryChange,
    onClose,
    onOpenHit,
    onHoverIndex,
  } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  const pointerAt = useRef<string | null>(null);
  useEffect(() => {
    if (visible) inputRef.current?.select();
    pointerAt.current = null;
  }, [visible]);
  // WebKit also sends "mousemove" when the list scrolls under a resting pointer.
  // Only a changed position is the person moving it; the first event just records where it rests.
  const pointerMoved = (event: MouseEvent) => {
    const at = `${event.screenX},${event.screenY}`;
    const moved = pointerAt.current !== null && pointerAt.current !== at;
    pointerAt.current = at;
    return moved;
  };
  useEffect(() => {
    if (visible)
      document
        .getElementById(`document-result-${selectedIndex}`)
        ?.scrollIntoView({ block: "nearest" });
  }, [visible, selectedIndex]);
  const selected = results[selectedIndex];
  const typed = query.trim() !== "";
  const places = props.folderOnly && props.folderName
    ? props.folderName
    : props.folderName ? `Recent, Drafts and ${props.folderName}` : "Recent and Drafts";
  return (
    <DialogFrame
      appShortcuts
      visible={visible}
      title="Search documents"
      initialFocusRef={inputRef}
      onDismiss={onClose}
      backdropClassName="print-hide fixed inset-0 z-50 flex items-start justify-center"
      className="command-palette-shell mt-[5vh] w-full max-w-[720px] mx-3 rounded-surface surface-raised overflow-y-auto max-h-[90vh]"
      renderHeader={(title) => (
        <div className="p-4 border-b border-border">
          <div className="flex items-baseline justify-between gap-3">
            {title}
            <button className="navigation-action shrink-0" onClick={onClose}>
              Close
            </button>
          </div>
          {/* Screen readers hear the scope and the help; the placeholder shows the scope. */}
          <p id="document-search-scope" className="sr-only">
            Searching {places}. Other locations on your computer are not searched.
          </p>
          {props.folderName && (
            <label className="text-xs text-text-secondary block my-2">
              Search in{" "}
              <select
                className="max-w-full"
                value={props.folderOnly ? "folder" : "all"}
                onChange={(event) =>
                  props.onFolderOnly?.(event.target.value === "folder")
                }
              >
                <option value="all">Recent, Drafts and {props.folderName}</option>
                <option value="folder">{props.folderName} only</option>
              </select>
            </label>
          )}
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Search documents"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="document-search-results"
            aria-describedby="document-search-scope document-search-help"
            aria-activedescendant={
              selected ? `document-result-${selectedIndex}` : undefined
            }
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={`Search ${places} by name or words`}
            autoCorrect="off"
            spellCheck={false}
            className="w-full p-2 border border-border rounded-control text-sm bg-bg-primary placeholder:text-text-muted placeholder:opacity-100"
          />
          <p id="document-search-help" className="sr-only">
            Words match in any order. Use "double quotes" around a phrase. Arrow
            keys select a document; Enter opens it.
          </p>
          <p
            role="status"
            aria-live={status === "indexing" ? "off" : "polite"}
            className={typed || (props.totalDocuments ?? 0) > results.length ? "text-sm mt-2" : "sr-only"}
          >
            {pending
              ? "Updating results…"
              : `${props.totalDocuments ?? results.length} document${(props.totalDocuments ?? results.length) === 1 ? "" : "s"}${(props.totalDocuments ?? 0) > results.length ? ` · showing first ${results.length}` : ""}`}
            {status === "indexing" ? " · Checking content…" : ""}
            {/\S\s+\S/.test(query) && !query.includes('"') ? ' · Tip: put "quotes" around an exact phrase.' : ""}
          </p>
        </div>
      )}
    >
      <ul
        id="document-search-results"
        role="listbox"
        aria-label="Matching documents"
        className="max-h-[40vh] overflow-y-auto"
      >
        {results.map((hit, index) => {
          const name = hit.name || fileName(hit.path);
          const title = documentTitle(name, hit.title, hit.draftLabel);
          const label = title ?? name;
          return (
            <li
              key={hit.path}
              id={`document-result-${index}`}
              role="option"
              aria-selected={index === selectedIndex}
              onMouseMove={event => pointerMoved(event) && index !== selectedIndex && onHoverIndex(index)}
              onClick={() => onOpenHit(hit)}
              className="relative cursor-pointer px-4 py-3 border-b border-border text-sm aria-selected:bg-bg-hover before:absolute before:inset-y-0 before:left-0 before:border-l-accent-indicator aria-selected:before:border-l-2"
            >
              <strong className="break-words">
                {label}
              </strong>
              <p className="text-xs text-text-secondary break-all">
                {title && `${name} in `}{locationLabel(hit.path)}
              </p>
              {hit.snippet && hit.snippet !== label && <p className="my-1 break-words">{hit.snippet}</p>}
              {!!hit.passageCount && (
                <p className="text-xs text-text-secondary">
                  {hit.passageCount} matching passage
                  {hit.passageCount === 1 ? "" : "s"}
                </p>
              )}
              {hit.problem && <p className="text-xs">{hit.problem}</p>}
            </li>
          );
        })}
      </ul>
      {!results.length && (
        <p className="p-4 text-sm">
          {pending
            ? "Updating results…"
            : typed
              ? `No matching documents in ${places}. Try fewer or different words. The rest of your computer is not searched.`
              : "Nothing to search yet. Open a document or choose a folder first."}
        </p>
      )}
      {typed && selected && (
        <div className="px-4 py-2">
          <PathDetails
            key={selected.path}
            path={selected.path}
            label={`Location of ${selected.name || selected.relPath}`}
          />
        </div>
      )}
      {!!selected?.passages?.length && (
        <div
          className="p-3 border-t border-border"
          aria-label={`Passages in ${selected.name}`}
        >
          <p className="text-xs text-text-secondary">
            Open a passage in {selected.name}
            {(selected.passageCount ?? 0) > selected.passages.length
              ? ` · first ${selected.passages.length} shown`
              : ""}
          </p>
          {selected.passages.map((passage, index) => (
            <button
              className="block text-left text-sm w-full p-2 hover:bg-bg-hover"
              key={index}
              onClick={() => onOpenHit({ ...selected, passage })}
            >
              {index + 1}. {passage.snippet}
            </button>
          ))}
        </div>
      )}
      {typed && (
        <details className="p-3 text-xs text-text-secondary">
          <summary tabIndex={0}>
            What Search looks at
            {props.incompleteCount
              ? ` · ${props.incompleteCount} ${props.incompleteCount === 1 ? "document is" : "documents are"} only partly searchable`
              : ""}
          </summary>
          <p>
            The first {MAX_WORKSPACE_BODY_CHARS.toLocaleString()} characters of
            each document's text. Code, math and diagrams are left out; Find in
            Document searches those in the open document. Documents Bindars can't
            read are found by name only.
          </p>
        </details>
      )}
    </DialogFrame>
  );
}
export const CommandPalette = memo(CommandPaletteComponent);
