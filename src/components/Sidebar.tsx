import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  RecentFile,
  WorkspaceDocIndex,
  WorkspaceState,
} from "../types";
import { RecentFiles, type RecentDetails } from "./RecentFiles";
import { DocumentList } from "./DocumentList";
import { FolderContext } from "./FolderContext";
import { fileName, toPosixPath } from "../lib/paths";
import { PathDetails } from "./PathDetails";
import { READER_PANEL_WIDTHS } from "../lib/reader-panels";
import { detectShortcutPlatform } from "../lib/shortcut-labels";
import type { WelcomeRecovery } from "../lib/welcome-recovery";
import { RecentRemovalNotice, RemovalNotice, type RecentRemovalRecovery } from "./RecentRemovalNotice";
import { FolderIcon, ChevronRightIcon, SearchIcon } from "./icons";

interface SidebarProps {
  visible: boolean;
  recentFiles: RecentFile[];
  recentDetails?: RecentDetails;
  recentRemoval?: RecentRemovalRecovery | null;
  announceRecentRemoval?: boolean;
  recentHistoryUnavailable?: boolean;
  currentFilePath: string | null;
  openingPath: string | null;
  recovery?: WelcomeRecovery | null;
  onRetry?: () => void;
  workspaceRootPath: string | null;
  workspaceState: WorkspaceState;
  docs?: WorkspaceDocIndex[];
  onOpenRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onChooseWorkspaceRoot: () => Promise<string | null>;
  onClearWorkspaceRoot: () => void;
  onRestoreFolder?: (path: string) => void;
  onReindexWorkspace: () => void;
  onShowDrafts: () => void;
  onOpenWorkspacePath: (path: string) => void;
  onOpenCommandPalette: () => void;
  onFindNotes?: (path: string) => void;
}
const views = ["Recent", "Drafts", "Folders"] as const;
function SidebarComponent(props: SidebarProps) {
  const {
    visible,
    workspaceRootPath: root,
    workspaceState: state,
    docs = [],
    onOpenWorkspacePath: onOpen,
  } = props;
  const [view, setView] = useState<(typeof views)[number]>("Recent");
  const [directory, setDirectory] = useState("");
  const [removed, setRemoved] = useState<string | null>(null);
  const [folderLimit, setFolderLimit] = useState(100);
  const panelRef = useRef<HTMLDivElement>(null);
  const foldersTabRef = useRef<HTMLButtonElement>(null);
  const directoryFocusPending = useRef(false);
  const isMac = detectShortcutPlatform() === "macos";
  useEffect(() => {
    setDirectory("");
    if (root) setRemoved(null);
  }, [root]);
  // The folder's Undo belongs to where it was removed; opening another
  // document moves on, so the notice does not stay behind indefinitely.
  useEffect(() => {
    setRemoved(null);
  }, [props.currentFilePath]);
  useEffect(() => {
    setFolderLimit(100);
  }, [directory]);
  useLayoutEffect(() => {
    if (!directoryFocusPending.current) return;
    directoryFocusPending.current = false;
    panelRef.current?.focus();
  }, [directory]);
  const occupied = useMemo(() => {
    const found = new Set<string>();
    for (const doc of docs) {
      if (!doc.sources?.includes("folder")) continue;
      let folder = "";
      for (const part of toPosixPath(doc.relPath).split("/").slice(0, -1)) {
        folder = folder ? `${folder}/${part}` : part;
        found.add(folder);
      }
    }
    return found;
  }, [docs]);
  if (!visible) return null;
  const folderDocs = docs.filter((doc) => doc.sources?.includes("folder"));
  const drafts = docs.filter((doc) => doc.sources?.includes("draft"));
  const firstListing = state.status === "indexing" && !state.indexedAt;
  const draftsLocation = state.draftsRootPath;
  const normalizedDir = toPosixPath(directory);
  const prefix = normalizedDir ? `${normalizedDir}/` : "";
  const subfolders = (state.directories ?? [])
    .map(toPosixPath)
    .filter(
      (path) =>
        path.startsWith(prefix) && !path.slice(prefix.length).includes("/") && occupied.has(path),
    );
  const files = folderDocs.filter((doc) => {
    const rel = toPosixPath(doc.relPath);
    return rel.startsWith(prefix) && !rel.slice(prefix.length).includes("/");
  });
  const moveDirectory = (path: string) => {
    directoryFocusPending.current = true;
    setDirectory(path);
  };
  const chooseFolder = async () => {
    const opener = document.activeElement;
    const selected = await props.onChooseWorkspaceRoot();
    const tab = foldersTabRef.current;
    // Add Folder and the keyed options trigger can disappear on success.
    // The selected tab survives; cancellation keeps focus on the opener.
    if (selected && tab?.isConnected && tab.getAttribute("aria-selected") === "true"
      && (document.activeElement === opener || document.activeElement === document.body)) {
      tab.focus();
    }
  };
  return (
    <aside
      className="document-sidebar print-hide"
      data-reader-panel="sidebar"
      aria-label="Sidebar"
      style={{ width: READER_PANEL_WIDTHS.sidebar }}
    >
      <div className="navigation-layout">
        <div className="navigation-header">
          <div
            role="tablist"
            aria-label="Document locations"
            className="navigation-tabs"
          >
            {views.map((name, index) => (
              <button
                key={name}
                ref={name === "Folders" ? foldersTabRef : undefined}
                id={`navigation-tab-${name}`}
                role="tab"
                aria-selected={view === name}
                aria-controls="navigation-view"
                tabIndex={view === name ? 0 : -1}
                onClick={() => setView(name)}
                onKeyDown={(event) => {
                  // Modified keys belong to app shortcuts such as Alt+Home and Alt+←.
                  if (event.altKey || event.ctrlKey || event.metaKey) return;
                  const target =
                    event.key === "ArrowRight"
                      ? (index + 1) % 3
                      : event.key === "ArrowLeft"
                        ? (index + 2) % 3
                        : event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? 2
                            : -1;
                  if (target < 0) return;
                  event.preventDefault();
                  setView(views[target]);
                  document
                    .getElementById(`navigation-tab-${views[target]}`)
                    ?.focus();
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <button
            className="navigation-search"
            onClick={props.onOpenCommandPalette}
          >
            <SearchIcon />
            Search documents…
          </button>
          {view === "Folders" && root && (
            <FolderContext key={root} root={root} directory={directory}
              onNavigate={moveDirectory} onChoose={chooseFolder}
              onRemove={() => {
                // The options and their trigger disappear; the selected tab survives.
                foldersTabRef.current?.focus();
                setRemoved(root);
                props.onClearWorkspaceRoot();
              }} />
          )}
          {view === "Recent" && (
            <RecentRemovalNotice recovery={props.recentRemoval} announce={props.announceRecentRemoval}
              onLeave={() => panelRef.current?.focus({ preventScroll: true })} />
          )}
        </div>
        <div className="navigation-scroll">
          <div
            id="navigation-view"
            ref={panelRef}
            tabIndex={0}
            role="tabpanel"
            aria-labelledby={`navigation-tab-${view}`}
            aria-describedby={view === "Folders" && root
              ? directory ? "navigation-folder-breadcrumbs" : "navigation-folder-name"
              : undefined}
          >
            {view === "Recent" && (
              <>
                <RecentFiles
                  files={props.recentFiles}
                  details={props.recentDetails}
                  unavailable={props.recentHistoryUnavailable}
                  currentFilePath={props.currentFilePath}
                  openingPath={props.openingPath}
                  onOpen={props.onOpenRecent}
                  onRemove={props.onRemoveRecent}
                  recovery={props.recovery}
                  onRetry={props.onRetry}
                />
                {docs
                  .filter(
                    (doc) =>
                      doc.sources?.includes("recent") && doc.coverage === "missing",
                  )
                  .map((doc) => (
                    <div className="navigation-help" key={doc.path}>
                      <p>Can't find {doc.name}. It may have been moved or deleted.</p>
                      <button onClick={() => props.onFindNotes?.(doc.path)}>
                        Reconnect notes…
                      </button>
                    </div>
                  ))}
              </>
            )}
            {view === "Drafts" && (
              <>
                <p className="navigation-help">
                  New documents are saved here until you save them somewhere else.
                </p>
                {draftsLocation && <div className="navigation-help">
                  <PathDetails path={draftsLocation} label="Bindars Drafts location" />
                </div>}
                {state.draftsError && (
                  <p role="status" className="navigation-help">
                    {state.draftsError}{" "}
                    {isMac &&
                      "If your Mac blocked access, allow it in System Settings › Privacy & Security › Files & Folders. "}
                    <button onClick={props.onReindexWorkspace}>Retry</button>
                  </p>
                )}
                {state.draftsLimitHit && (
                  <p role="status" className="navigation-help">
                    Only some drafts are listed. Use Open to open one that isn't shown.
                  </p>
                )}
                {!drafts.length && !state.draftsError && state.draftsSkipped && (
                  <div className="navigation-help">
                    <button onClick={props.onShowDrafts}>Show earlier drafts</button>
                    {isMac && <p>Your Mac may ask to let Bindars open Documents.</p>}
                  </div>
                )}
                {!drafts.length && !state.draftsError && !state.draftsSkipped && (
                  <p className="navigation-help">
                    {firstListing
                      ? "Looking for drafts…"
                      : "No drafts yet."}
                  </p>
                )}
                <DocumentList
                  docs={drafts}
                  drafts
                  currentPath={props.currentFilePath}
                  onOpen={onOpen}
                  onRetry={props.onReindexWorkspace}
                  onFindNotes={props.onFindNotes}
                />
              </>
            )}
            {view === "Folders" && (
              <>
                {!root && (
                  <p className="navigation-help">
                    Choose a folder to see its documents here. Your files stay where they are.
                  </p>
                )}
                {!root && <button
                  className="navigation-action"
                  onClick={chooseFolder}
                >
                  Add Folder…
                </button>}
                {removed && (
                  <RemovalNotice message={`Removed ‘${fileName(removed)}’ from the sidebar. Nothing was deleted.`}
                    title={removed} undoLabel={`Undo: add ‘${fileName(removed)}’ back to the sidebar`}
                    onLeave={() => foldersTabRef.current?.focus()}
                    onUndo={() => { props.onRestoreFolder?.(removed); setRemoved(null); }}
                    onDismiss={() => setRemoved(null)} />
                )}
                {root && (
                  <>
                    {state.error && (
                      <p role="status" className="navigation-help">
                        {state.error}{" "}
                        <button onClick={props.onReindexWorkspace}>Retry</button>
                      </p>
                    )}
                    <ul className="document-list">
                      {subfolders.slice(0, folderLimit).map((path) => (
                        <li key={path}>
                          <button
                            className="document-open document-row folder-row"
                            aria-label={`${fileName(path)}, folder`}
                            onClick={() => moveDirectory(path)}
                          >
                            <FolderIcon />
                            {fileName(path)}
                            <ChevronRightIcon />
                          </button>
                        </li>
                      ))}
                    </ul>
                    {subfolders.length > folderLimit && (
                      <button
                        className="navigation-action"
                        onClick={() => setFolderLimit((n) => n + 100)}
                      >
                        Show more folders
                      </button>
                    )}
                    <DocumentList
                      key={directory}
                      docs={files}
                      currentPath={props.currentFilePath}
                      onOpen={onOpen}
                      onRetry={props.onReindexWorkspace}
                      onFindNotes={props.onFindNotes}
                    />
                    {!files.length && !subfolders.length && !state.error && (
                      <p className="navigation-help">
                        {firstListing
                          ? "Looking for documents…"
                          : state.limitHit || state.issues?.length
                            ? "No documents could be listed here."
                            : "No Markdown or Fountain documents in this folder."}
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </div>
          {view === "Folders" && root && !directory && state.limitHit && (
            <p role="status" className="navigation-help">
              Only part of this folder is listed. Use Folder options to choose a folder inside it.
            </p>
          )}
          {view === "Folders" && root && !directory && !!state.issues?.length && (
            <details className="navigation-help">
              <summary>Some places in this folder couldn't be opened</summary>
              {state.issues.map((issue) => (
                <p key={issue}>{issue}</p>
              ))}
            </details>
          )}
          {/* Only the first listing shows progress. Rechecks stay quiet. */}
          <p className="navigation-help">
            {firstListing ? "Checking documents…" : ""}
          </p>
        </div>
      </div>
    </aside>
  );
}
export const Sidebar = memo(SidebarComponent);
