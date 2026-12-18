import { READER_PANEL_WIDTHS } from "../lib/reader-panels";
import { memo, useEffect, useRef } from "react";
import type {
  HeadingItem,
  SceneItem,
  ScriptCharacterStats,
  ScriptSceneStats,
} from "../types";

export interface TableOfContentsProps {
  connections?: React.ReactNode;
  visible: boolean;
  headings: HeadingItem[];
  activeId: string | null;
  scenes?: SceneItem[];
  sceneStatsByHeadingId?: Record<string, ScriptSceneStats>;
  scriptCharacters?: ScriptCharacterStats[];
  focusedCharacter?: string | null;
  onToggleCharacterFocus?: (name: string) => void;
  isBookmarked?: (headingId: string) => boolean;
  onToggleBookmark?: (headingId: string, headingText: string) => void;
  onOpenHeading?: (headingId: string) => void;
  onOpenScene?: (scene: SceneItem) => void;
}

const indentByLevel: Record<number, string> = {
  1: "pl-3.5",
  2: "pl-3.5",
  3: "pl-7.5",
  4: "pl-9.5",
  5: "pl-11.5",
  6: "pl-13.5",
};

const TOC_AUTO_SCROLL_PADDING_PX = 10;

function formatCompactWordCount(count: number): string {
  if (count >= 1000) {
    const compact = Math.round((count / 1000) * 10) / 10;
    return `${compact}k words`;
  }
  return `${count} words`;
}

interface TOCItemProps {
  heading: HeadingItem;
  isActive: boolean;
  isBookmarked: boolean;
  onToggleBookmark?: (headingId: string, headingText: string) => void;
  onClick?: (id: string) => void;
  activeRef: React.RefObject<HTMLButtonElement | null>;
}

const TOCItem = memo(function TOCItem({
  heading,
  isActive,
  isBookmarked: bookmarked,
  onToggleBookmark,
  onClick,
  activeRef,
}: TOCItemProps) {
  return (
    <li className="group relative">
      <button
        type="button"
        ref={isActive ? activeRef : null}
        aria-current={isActive ? "location" : undefined}
        onClick={() => onClick?.(heading.id)}
        // The list's left border is a rail; the current item marks it with a short accent segment.
        className={`w-full -ml-px text-left py-1.5 pr-7 text-[13px] leading-snug rounded-r-control transition-colors duration-200 hover:text-text-primary ${
          indentByLevel[heading.level] || "pl-3.5"
        } ${
          isActive
            ? "text-text-primary font-medium border-l-2 border-l-accent-indicator"
            : "text-text-secondary border-l-2 border-l-transparent hover:bg-bg-hover"
        }`}
      >
        <span className="line-clamp-2">{heading.text}</span>
      </button>
      {onToggleBookmark && (
        <button
          type="button"
          aria-label={bookmarked ? "Remove bookmark" : "Add bookmark"}
          title={bookmarked ? "Remove bookmark" : "Bookmark"}
          onClick={(e) => {
            e.stopPropagation();
            onToggleBookmark(heading.id, heading.text);
          }}
          className={`absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded-control text-text-muted hover:text-accent-text transition-opacity duration-150 ${
            bookmarked ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          }`}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" fillOpacity={bookmarked ? 1 : 0} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={bookmarked ? "bookmark-icon text-accent-text" : "bookmark-icon"}>
            <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
          </svg>
        </button>
      )}
    </li>
  );
});

function TableOfContentsComponent({
  connections,
  visible,
  headings,
  activeId,
  scenes = [],
  sceneStatsByHeadingId = {},
  scriptCharacters = [],
  focusedCharacter,
  onToggleCharacterFocus,
  isBookmarked,
  onToggleBookmark,
  onOpenHeading,
  onOpenScene,
}: TableOfContentsProps) {
  const navRef = useRef<HTMLElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);
  const autoScrollFrameRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (autoScrollFrameRef.current !== null) {
        cancelAnimationFrame(autoScrollFrameRef.current);
      }
    };
  }, []);

  // Keep active TOC item visible, but avoid adding smooth animation churn.
  useEffect(() => {
    if (!activeRef.current || !navRef.current) {
      return;
    }

    if (autoScrollFrameRef.current !== null) {
      cancelAnimationFrame(autoScrollFrameRef.current);
    }

    autoScrollFrameRef.current = requestAnimationFrame(() => {
      autoScrollFrameRef.current = null;

      const container = navRef.current;
      const activeButton = activeRef.current;
      if (!container || !activeButton) {
        return;
      }

      const containerRect = container.getBoundingClientRect();
      const activeRect = activeButton.getBoundingClientRect();

      const outsideTop = activeRect.top < containerRect.top + TOC_AUTO_SCROLL_PADDING_PX;
      const outsideBottom = activeRect.bottom > containerRect.bottom - TOC_AUTO_SCROLL_PADDING_PX;

      if (outsideTop || outsideBottom) {
        activeButton.scrollIntoView({ block: "nearest", behavior: "auto" });
      }
    });
  }, [activeId]);

  if (!visible) return null;

  return (
    <nav
      ref={navRef}
      aria-label="Contents"
      className="print-hide shrink-0 overflow-y-auto py-4"
      data-reader-panel="toc"
      style={{ width: READER_PANEL_WIDTHS.toc, animation: "tocIn 250ms cubic-bezier(0.2, 0, 0, 1)" }}
    >
      <h2 className="px-4 pb-3 ui-section-label">
        Contents
      </h2>
      {scenes.length > 0 && (
        <div className="px-4 pb-3">
          <h3 className="ui-subsection-label mb-1.5">Scenes</h3>
          <ul className="space-y-1">
            {scenes.map((scene) => (
              <li key={scene.id}>
                <button
                  type="button"
                  disabled={!scene.headingId}
                  onClick={() => onOpenScene?.(scene)}
                  className="w-full text-left px-2 py-1 rounded-control text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  {scene.headingId && sceneStatsByHeadingId[scene.headingId]?.parsed.intExt && (
                    <span className="inline-block mr-1.5 rounded-control border border-border px-1 py-0 text-[9px] font-medium uppercase tracking-wide text-text-muted">
                      {sceneStatsByHeadingId[scene.headingId]?.parsed.intExt}
                    </span>
                  )}
                  <span className="inline-flex w-full items-baseline gap-2">
                    <span className="truncate">{scene.label}</span>
                    {scene.headingId && sceneStatsByHeadingId[scene.headingId] && (
                      <span className="ml-auto shrink-0 text-text-muted">
                        ~{sceneStatsByHeadingId[scene.headingId].pageEstimate.toFixed(1)} pg
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {scriptCharacters.length > 0 && (
        <div className="px-4 pb-3">
          <h3 className="ui-subsection-label mb-1.5">Characters</h3>
          <ul className="space-y-0.5">
            {scriptCharacters.map((char) => {
              return (
                <li key={char.name}>
                  <button
                    type="button"
                    onClick={() => onToggleCharacterFocus?.(char.name)}
                    aria-pressed={focusedCharacter === char.name}
                    className={`w-full text-left px-2 py-1 rounded-control text-xs flex items-start gap-1 transition-colors ${
                      focusedCharacter === char.name
                        ? "bg-accent/15 text-accent-text font-medium"
                        : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{char.name}</span>
                      {char.speakingTimeMinutes > 0 && (
                        <span className="block text-[10px] text-text-muted">
                          ~{char.speakingTimeMinutes.toFixed(1)} min
                        </span>
                      )}
                    </span>
                    <span className="text-text-muted shrink-0 ml-auto">
                      {formatCompactWordCount(char.dialogueWordCount)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {headings.length === 0 ? (
        <p className="px-4 text-sm text-text-muted">No headings</p>
      ) : (
        <ul className="list-none m-0 ml-4 mr-2 p-0 border-l border-hairline">
          {headings.map((heading) => (
            <TOCItem
              key={heading.id}
              heading={heading}
              isActive={heading.id === activeId}
              isBookmarked={isBookmarked?.(heading.id) ?? false}
              onToggleBookmark={onToggleBookmark}
              onClick={onOpenHeading}
              activeRef={activeRef}
            />
          ))}
        </ul>
      )}
      {connections}
    </nav>
  );
}

export const TableOfContents = memo(TableOfContentsComponent);
