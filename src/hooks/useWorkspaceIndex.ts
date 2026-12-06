import {
  buildSearchCache,
  cachedDocuments,
  retainCachedDocuments,
} from "../lib/search-cache";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  RecentFile,
  WorkspaceDocIndex,
  WorkspaceFileMeta,
  WorkspaceState,
} from "../types";
import {
  discoveredDocument,
  failedCatalogDocument,
  isReusable,
  prepareCatalogDocument,
  sameFileVersion,
} from "../lib/document-catalog";
import { normalizeFileError } from "../lib/native-file-error";
import {
  fileName,
  isRelativeDocumentPath,
  parentPath,
  relativeDocumentPath,
  toPathIdentityKey,
} from "../lib/paths";
import { isStorageDeferred, StorageRequests } from "../lib/storage-requests";

const PUBLISH_INTERVAL_MS = 250;
const RESUME_DELAY_MS = 100;

/** Reads are grouped by where they live, so one unresponsive location cannot hold every slot. */
function readLocation(meta: WorkspaceFileMeta, folder: string): string {
  if (meta.sources?.includes("folder")) return folder;
  if (meta.sources?.includes("draft")) return "drafts";
  return "dir:" + toPathIdentityKey(parentPath(meta.path));
}
const EMPTY: WorkspaceState = {
  rootPath: null,
  status: "idle",
  indexedAt: null,
  error: null,
  limitHit: false,
};
interface Listing {
  canonicalRoot?: string | null;
  files: WorkspaceFileMeta[];
  directories?: string[];
  issues?: string[];
  limitHit: boolean;
  skipped?: boolean;
}
const EMPTY_LIST: Listing = { files: [], limitHit: false };

/** One catalog, three concrete sources. Discovery survives every text failure. */
export function useWorkspaceIndex(
  rootPath: string | null,
  recentFiles: RecentFile[] = [],
) {
  const [state, setState] = useState<WorkspaceState>(EMPTY);
  const [docs, setDocs] = useState<WorkspaceDocIndex[]>([]);
  const [refresh, setRefresh] = useState(0);
  const entries = useRef(new Map<string, WorkspaceDocIndex>());
  const runId = useRef(0);
  // A late native result resumes indexing once, from what is already known:
  // it neither relists nor retries a file that failed, so it cannot loop.
  const [resume, setResume] = useState(0);
  const resumeOnly = useRef(false);
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const onLate = useCallback(() => {
    if (!mounted.current || resumeTimer.current !== null) return;
    resumeTimer.current = setTimeout(() => {
      resumeTimer.current = null;
      if (!mounted.current) return;
      resumeOnly.current = true;
      setResume((n) => n + 1);
    }, RESUME_DELAY_MS);
  }, []);
  const storage = useRef<{ listings: StorageRequests; bodies: StorageRequests } | null>(null);
  storage.current ??= { listings: new StorageRequests(onLate), bodies: new StorageRequests(onLate) };
  const lastListings = useRef(new Map<string, PromiseSettledResult<unknown>>());
  const saveVersion = useRef(0);
  const savedVersions = useRef(new Map<string, number>());
  // Validated entries retained within the disk cache's bounds, oldest evicted
  // first, so Add Back and a folder path that arrives after startup reuse
  // parsed text. Discovery must still confirm a candidate before publication.
  const known = useRef(new Map<string, WorkspaceDocIndex>());
  const cacheLoad = useRef<Promise<void> | null>(null);
  const lastDraftsRoot = useRef<string | null>(null);
  const listingCache = useRef<{
    root: string | null;
    refresh: number;
    folder: Listing;
    drafts: Listing;
  } | null>(null);
  const rootRef = useRef(rootPath);
  const publishedRoot = useRef(rootPath);
  const folderIdentity = useRef<{
    configured: string;
    canonical: string;
  } | null>(null);
  rootRef.current = rootPath;
  const recentPaths = JSON.stringify(recentFiles.map((f) => f.path).sort());
  const reindex = useCallback(() => {
    resumeOnly.current = false;
    setRefresh((n) => n + 1);
  }, []);
  // On macOS a launch listing skips the Drafts folder until a draft exists;
  // this lists it anyway, which may raise the Documents access prompt. Once
  // asked, later runs keep listing so the focus recheck after the prompt
  // does not replace its result with the skipped state.
  const forceDrafts = useRef(false);
  const showDrafts = useCallback(() => {
    forceDrafts.current = true;
    reindex();
  }, [reindex]);
  const reconcileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconcile = useCallback(() => {
    if (reconcileTimer.current !== null) clearTimeout(reconcileTimer.current);
    reconcileTimer.current = setTimeout(() => {
      reconcileTimer.current = null;
      reindex();
    }, 100);
  }, [reindex]);
  useEffect(() => {
    // App's reconciliation lifecycle owns focus/resume signals.
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (reconcileTimer.current !== null) clearTimeout(reconcileTimer.current);
      if (resumeTimer.current !== null) clearTimeout(resumeTimer.current);
      resumeTimer.current = null;
    };
  }, []);

  const updateSaved = useCallback(
    (
      path: string,
      content: string,
      version: { size: number; mtimeMs: number },
      isDraft = false,
    ) => {
      saveVersion.current++;
      savedVersions.current.set(path, saveVersion.current);
      const previous = entries.current.get(path);
      const root = rootRef.current;
      const canonicalRoot =
        folderIdentity.current?.configured === root
          ? folderIdentity.current.canonical
          : root;
      const relativePath = canonicalRoot
        ? relativeDocumentPath(canonicalRoot, path)
        : null;
      // Discovery already proved membership. A save must not replace that valid
      // relative location just because the configured root uses an alias.
      const previousRelativePath =
        root &&
        publishedRoot.current === root &&
        previous?.sources?.includes("folder") &&
        isRelativeDocumentPath(previous.relPath)
          ? previous.relPath
          : null;
      const folderRelativePath = relativePath ?? previousRelativePath;
      const sources = new Set<NonNullable<WorkspaceFileMeta["sources"]>[number]>(
        previous?.sources?.filter((source) => source !== "folder"),
      );
      sources.add("recent");
      if (folderRelativePath !== null) sources.add("folder");
      if (isDraft) sources.add("draft");
      // Copy only the catalog's own fields: a FileRevision also carries a hash and folder id.
      const meta: WorkspaceFileMeta = {
        ...previous,
        path,
        name: fileName(path),
        size: version.size,
        mtimeMs: version.mtimeMs,
        relPath: folderRelativePath ?? previous?.relPath ?? fileName(path),
        sources: [...sources],
      };
      entries.current.set(path, prepareCatalogDocument(meta, content));
      const listing = listingCache.current;
      if (listing)
        for (const [source, list] of [
          ["folder", listing.folder],
          ["draft", listing.drafts],
        ] as const) {
          if (
            meta.sources?.includes(source) &&
            (source !== "folder" || listing.root === root)
          ) {
            list.files = list.files.some((file) => file.path === path)
              ? list.files.map((file) => file.path === path ? meta : file)
              : [...list.files, meta];
          }
        }
      setDocs([...entries.current.values()]);
    },
    [],
  );

  const removeDocument = useCallback((path: string) => {
    savedVersions.current.set(path, ++saveVersion.current);
    entries.current.delete(path);
    if (listingCache.current) {
      listingCache.current.folder.files =
        listingCache.current.folder.files.filter((file) => file.path !== path);
      listingCache.current.drafts.files =
        listingCache.current.drafts.files.filter((file) => file.path !== path);
    }
    setDocs([...entries.current.values()]);
  }, []);

  useEffect(() => {
    const id = ++runId.current;
    let cancelled = false;
    let publishTimer: ReturnType<typeof setTimeout> | undefined;
    const active = () => !cancelled && id === runId.current;
    const savedAtStart = saveVersion.current;
    const force = forceDrafts.current;
    const resuming = resumeOnly.current;
    resumeOnly.current = false;
    const { listings, bodies } = storage.current!;
    const folderLocation = "folder:" + (rootPath ? toPathIdentityKey(rootPath) : "");
    const usedListings = new Map<string, PromiseSettledResult<unknown>>();
    // A resumed run reuses each listing's last outcome unless the late result
    // is for that listing (or it is still outstanding).
    const listing = <T,>(key: string, start: () => Promise<T>): Promise<T> => {
      const last = lastListings.current.get(key);
      const result = resuming && last && !listings.holds(key) && !(last.status === "rejected" && isStorageDeferred(last.reason))
        ? (last.status === "fulfilled" ? Promise.resolve(last.value as T) : Promise.reject(last.reason))
        : listings.request(key, key, start);
      result.then(
        (value) => usedListings.set(key, { status: "fulfilled", value }),
        (reason) => usedListings.set(key, { status: "rejected", reason }),
      );
      return result;
    };
    const lastKnown = [...entries.current.values()];
    const candidates = new Map(entries.current);
    const paths = JSON.parse(recentPaths) as string[];
    // Retain the current folder during refresh, but immediately remove a
    // replaced folder's membership. Recent and Drafts have independent scope.
    const sameRoot = publishedRoot.current === rootPath;
    publishedRoot.current = rootPath;
    const keep = [...entries.current.values()]
      .filter(
        (doc) =>
          paths.includes(doc.path) ||
          doc.sources?.includes("draft") ||
          (sameRoot && doc.sources?.includes("folder")),
      )
      .map((doc) =>
        sameRoot
          ? doc
          : { ...doc, sources: doc.sources?.filter((s) => s !== "folder") },
      );
    entries.current = new Map(keep.map((doc) => [doc.path, doc]));
    setDocs(keep);
    // A recheck of the same folder keeps its subfolders and notices on screen
    // until the new listing replaces them.
    setState((prev) => ({
      ...(sameRoot ? prev : EMPTY),
      rootPath,
      status: "indexing",
      error: null,
      draftsError: null,
      draftsRootPath: lastDraftsRoot.current,
    }));
    const run = async () => {
      // The disposable cache is read once per session, as candidates only.
      cacheLoad.current ??= listings.request("cache", "cache", () => invoke<unknown>("load_search_cache"))
        .then((cache) => {
          retainCachedDocuments(
            known.current,
            cachedDocuments(cache).filter((doc) => !known.current.has(doc.path)),
          );
        })
        .catch(() => {});
      const priorListing =
        listingCache.current?.root === rootPath &&
        listingCache.current.refresh === refresh
          ? listingCache.current
          : null;
      const [folderResult, draftResult, recentResult] =
        await Promise.allSettled([
          priorListing
            ? Promise.resolve(priorListing.folder)
            : rootPath
              ? listing("folder:" + rootPath, () => invoke<Listing>("list_workspace_markdown_files", {
                  root: rootPath,
                  maxFiles: 5_000,
                }))
              : Promise.resolve(EMPTY_LIST),
          priorListing
            ? Promise.resolve(priorListing.drafts)
            : listing("drafts:" + force, () => invoke<Listing>("list_draft_documents", { force })),
          listing("recent:" + recentPaths, () => invoke<WorkspaceFileMeta[]>("inspect_document_files", { paths })),
          cacheLoad.current,
        ]);
      if (!active()) return;
      lastListings.current = usedListings;
      for (const [path, doc] of known.current)
        if (!candidates.has(path)) candidates.set(path, doc);
      if (
        rootPath &&
        folderResult.status === "fulfilled" &&
        folderResult.value?.canonicalRoot
      ) {
        folderIdentity.current = {
          configured: rootPath,
          canonical: folderResult.value.canonicalRoot,
        };
      }
      const folder =
        folderResult.status === "fulfilled" && folderResult.value
          ? folderResult.value
          : {
              ...EMPTY_LIST,
              files: sameRoot
                ? lastKnown.filter((doc) => doc.sources?.includes("folder"))
                : [],
              directories:
                listingCache.current?.root === rootPath
                  ? listingCache.current.folder.directories
                  : [],
            };
      const drafts =
        draftResult.status === "fulfilled" && draftResult.value
          ? draftResult.value
          : {
              ...EMPTY_LIST,
              files: lastKnown.filter((doc) => doc.sources?.includes("draft")),
            };
      // Drafts has independent scope; a failed listing cannot replace its known
      // root with the parent of an arbitrary cached (possibly nested) document.
      if (draftResult.status === "fulfilled" && draftResult.value) {
        lastDraftsRoot.current = drafts.canonicalRoot ?? null;
      }
      if (
        folderResult.status === "fulfilled" &&
        draftResult.status === "fulfilled"
      )
        listingCache.current = { root: rootPath, refresh, folder, drafts };
      const recent =
        recentResult.status === "fulfilled" && recentResult.value
          ? recentResult.value
          : [];
      const discovered = new Map<string, WorkspaceFileMeta>();
      const add = (
        files: WorkspaceFileMeta[],
        source: "folder" | "draft" | "recent",
      ) => {
        for (const meta of files) {
          const key = toPathIdentityKey(meta.path);
          const previous = discovered.get(key);
          discovered.set(key, {
            ...meta,
            relPath: previous?.relPath ?? meta.relPath,
            sources: [...new Set([...(previous?.sources ?? []), source])],
          });
        }
      };
      add(folder.files, "folder");
      add(drafts.files, "draft");
      add(recent, "recent");
      for (const path of paths)
        if (!discovered.has(toPathIdentityKey(path))) {
          add([{ path, name: fileName(path), relPath: path }], "recent");
        }
      for (const [path, doc] of entries.current)
        if ((savedVersions.current.get(path) ?? 0) > savedAtStart) {
          candidates.set(path, doc);
          for (const source of doc.sources ?? ["recent"]) add([doc], source);
        }
      const previous = candidates;
      const next = new Map<string, WorkspaceDocIndex>();
      const pending: WorkspaceFileMeta[] = [];
      for (const meta of discovered.values()) {
        if (
          (savedVersions.current.get(meta.path) ?? 0) > savedAtStart &&
          !entries.current.has(meta.path)
        )
          continue;
        const old = previous.get(meta.path);
        if (old && (savedVersions.current.get(meta.path) ?? 0) > savedAtStart)
          next.set(meta.path, {
            ...old,
            sources: meta.sources,
            relPath: meta.relPath,
          });
        else if (
          folderResult.status === "rejected" &&
          meta.sources?.includes("folder")
        )
          next.set(meta.path, failedCatalogDocument(meta, folderResult.reason));
        else if (
          draftResult.status === "rejected" &&
          meta.sources?.includes("draft")
        )
          next.set(meta.path, failedCatalogDocument(meta, draftResult.reason));
        else if (old && sameFileVersion(old, meta))
          // The same object when nothing changed, so the search's
          // per-document cache survives a window-focus recheck.
          next.set(
            meta.path,
            old.relPath === meta.relPath &&
              old.sources?.join() === meta.sources?.join()
              ? old
              : { ...old, ...meta },
          );
        else if (
          resuming && old && old.coverage !== "pending" && old.coverage !== "waiting" &&
          old.size === meta.size && old.mtimeMs === meta.mtimeMs
        )
          // Only an explicit recheck retries a settled failure.
          next.set(meta.path, { ...old, ...meta });
        else {
          next.set(meta.path, discoveredDocument(meta));
          pending.push(meta);
        }
      }
      // Recent documents and Drafts are read first: a slow shared folder
      // cannot hold back the documents in use.
      pending.sort((a, b) => Number(a.sources?.includes("folder") === true) - Number(b.sources?.includes("folder") === true));
      entries.current = next;
      const base: WorkspaceState = {
        ...EMPTY,
        rootPath,
        status: "indexing",
        directories: folder.directories ?? [],
        issues: folder.issues ?? [],
        limitHit: folder.limitHit,
        draftsLimitHit: drafts.limitHit,
        draftsSkipped: drafts.skipped ?? false,
        draftsRootPath: lastDraftsRoot.current,
        error:
          folderResult.status === "rejected"
            ? normalizeFileError(
                folderResult.reason,
                "Folder unavailable. Check its location and permissions, then retry.",
              ).message
            : null,
        draftsError:
          draftResult.status === "rejected"
            ? normalizeFileError(
                draftResult.reason,
                "Drafts unavailable. Retry after checking Documents access.",
              ).message
            : null,
      };
      setDocs([...next.values()]);
      setState(prev => ({ ...base, indexedAt: sameRoot ? prev.indexedAt : null }));
      // Two readers let one slow volume coexist with local documents. Yield
      // between parses and publish completed work even if the other read stalls.
      // A location that stops answering defers its remaining files as waiting.
      let cursor = 0;
      const readNext = async () => {
        while (active() && cursor < pending.length) {
          const meta = pending[cursor++];
          if (!next.has(meta.path)) continue;
          const saveBeforeRead = savedVersions.current.get(meta.path);
          let doc: WorkspaceDocIndex;
          try {
            const key = JSON.stringify([meta.path, meta.size, meta.mtimeMs]);
            const content = await bodies.request(key, readLocation(meta, folderLocation),
              () => invoke<string>("read_markdown_file", { path: meta.path }));
            if (!active()) return;
            doc = prepareCatalogDocument(meta, content);
          } catch (error) {
            doc = failedCatalogDocument(meta, error);
          }
          if (!active()) return;
          if (saveBeforeRead === savedVersions.current.get(meta.path)) next.set(meta.path, doc);
          publishTimer ??= setTimeout(() => {
            publishTimer = undefined;
            if (active()) setDocs([...next.values()]);
          }, PUBLISH_INTERVAL_MS);
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      };
      await Promise.all([readNext(), readNext()]);
      clearTimeout(publishTimer);
      if (!active()) return;
      const published = [...next.values()];
      retainCachedDocuments(known.current, published.filter(isReusable));
      setDocs(published);
      setState({
        ...base,
        status: base.error ? "error" : "ready",
        indexedAt: Date.now(),
      });
      // Bounded subset is fine: it is only a parse optimization, never the catalog.
      void invoke("save_search_cache", {
        cache: buildSearchCache(published),
      }).catch(() => {});
    };
    void run().catch((error) => {
      if (active())
        setState({ ...EMPTY, rootPath, status: "error", error: String(error) });
    });
    return () => {
      cancelled = true;
      clearTimeout(publishTimer);
    };
  }, [rootPath, recentPaths, refresh, resume, reindex]);
  return {
    state,
    docs,
    reindex,
    reconcile,
    showDrafts,
    updateSaved,
    removeDocument,
  };
}
