import { memo, useRef, useEffect } from "react";
import { isImeCompositionKey } from "../lib/keyboard";
import { detectShortcutPlatform, isPrimaryModifier } from "../lib/shortcut-labels";

interface SearchBarProps {
  visible: boolean;
  focusRequest: number;
  query: string;
  matchCount: number;
  currentIndex: number;
  limited: boolean;
  /** Counts start at an opened workspace passage instead of the document top. */
  windowed?: boolean;
  onQueryChange: (q: string) => void;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}

function SearchBarComponent({
  visible,
  focusRequest,
  query,
  matchCount,
  currentIndex,
  limited,
  windowed = false,
  onQueryChange,
  onNext,
  onPrevious,
  onClose,
}: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isMac = detectShortcutPlatform() === "macos";

  useEffect(() => {
    if (visible && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [visible, focusRequest]);

  if (!visible) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isImeCompositionKey(e.nativeEvent)) return;
    const navigate = e.key === "Enter" || (isPrimaryModifier(e) && e.key.toLowerCase() === "g");
    if (navigate && e.shiftKey) {
      e.preventDefault();
      onPrevious();
    } else if (navigate) {
      e.preventDefault();
      onNext();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  const status = findStatus(matchCount, currentIndex, limited, windowed);

  return (
    // In-flow at every count, so crossing a limit or opening a passage never
    // moves the page, and the bar never covers the first line of a narrow page.
    <div className="search-bar print-hide relative self-end shrink-0 mt-2 mr-3.5 max-w-[calc(100%-1.75rem)] z-30 flex items-center gap-2 surface-raised rounded-surface px-3 py-2"
      style={{ animation: "searchBarIn 150ms cubic-bezier(0.2, 0, 0, 1)" }}
    >
      <input
        ref={inputRef}
        type="text"
        autoCorrect={isMac ? "off" : undefined}
        spellCheck={isMac ? false : undefined}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Search in document..."
        aria-label="Search in document"
        className="w-[200px] min-w-16 shrink bg-transparent text-sm font-ui text-text-primary placeholder-text-muted"
      />

      {/* The input gives up width first; the short status and the controls never wrap. */}
      {query.trim() && (
        <span className="shrink-0 whitespace-nowrap text-xs font-mono text-text-muted" aria-live="polite" title={status.detail}>
          <span aria-hidden={status.detail ? true : undefined}>{status.text}</span>
          {status.detail && <span className="sr-only">{status.detail}</span>}
        </span>
      )}

      <button
        type="button"
        onClick={onPrevious}
        aria-label="Previous match"
        className="shrink-0 p-1 rounded-control hover:bg-bg-hover text-text-muted hover:text-text-primary transition-colors duration-120"
        disabled={matchCount === 0}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="18 15 12 9 6 15" />
        </svg>
      </button>

      <button
        type="button"
        onClick={onNext}
        aria-label="Next match"
        className="shrink-0 p-1 rounded-control hover:bg-bg-hover text-text-muted hover:text-text-primary transition-colors duration-120"
        disabled={matchCount === 0}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      <button
        type="button"
        onClick={onClose}
        aria-label="Close search"
        className="shrink-0 p-1 rounded-control hover:bg-bg-hover text-text-muted hover:text-text-primary transition-colors duration-120"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );
}

/** A compact visible count plus, when results are incomplete, the full explanation for assistive technology. */
export function findStatus(matchCount: number, currentIndex: number, limited: boolean, windowed = false) {
  const count = matchCount.toLocaleString();
  if (windowed) {
    return matchCount > 0
      ? { text: `${currentIndex + 1} of ${count}+`, detail: `Match ${currentIndex + 1} of ${count}, counted from the opened passage. Refine search to count the whole document.` }
      : { text: "Refine search", detail: "Results counted from the opened passage. Refine search to count the whole document." };
  }
  if (limited) {
    return matchCount > 0
      ? { text: `${currentIndex + 1} of ${count}+`, detail: `Match ${currentIndex + 1} of the first ${count} shown. Refine search to see the rest.` }
      : { text: "Refine search", detail: "Results limited. Refine search to show matches." };
  }
  return { text: matchCount > 0 ? `${currentIndex + 1} of ${count}` : "No results", detail: undefined };
}

export const SearchBar = memo(SearchBarComponent);
