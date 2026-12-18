const { createAppView, loadApp } = require("./_helpers/render-app.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const { withShortcutPlatform } = require("./_helpers/shortcut-platform.cjs");
const React = require("react");
const { act } = React;
const { undo } = require("@codemirror/commands");
const { clearMocks, mockIPC, mockWindows } = require("@tauri-apps/api/mocks");
const { emit, TauriEvent } = require("@tauri-apps/api/event");
const { installDom } = require("./_helpers/dom.cjs");
const { findEditorView, replaceEditorDocument } = require("./_helpers/codemirror.cjs");
const { createNativeOpenIpc } = require("./_helpers/native-open.cjs");
const { waitForReconciliationWindow } = require("./_helpers/reconciliation.cjs");
const { whitespaceSeparatedAscii } = require("./markdown-complexity-fixtures.cjs");
const {
  markdownFormattingEnabled,
} = require("../.tmp/workspace-tests/src/components/markdown-decorations.js");
const {
  FILE_WATCHER_UNAVAILABLE_EVENT,
} = require("../.tmp/workspace-tests/src/hooks/useFileWatcher.js");
const {
  APP_RESUMED_EVENT,
} = require("../.tmp/workspace-tests/src/hooks/useReconciliationLifecycle.js");

let flushSync;
let createRoot;
const realSetTimeout = setTimeout;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

const DRAFT_PATH = "/tmp/Documents/Bindars Drafts/Untitled 2.md";

function successfulDraftWrite(content) {
  return {
    conflict: false, canonicalPath: DRAFT_PATH, name: "Untitled 2.md",
    currentRevision: { mtimeMs: 2, size: content.length, contentHash: "created-draft" },
  };
}

// Retirement also carries the revisions it verifies; most tests care only about which files were involved.
function retirementPaths(deletes) {
  return deletes.map(({ path, savedPath }) => ({ path, savedPath }));
}

async function waitFor(assertion) {
  let lastError;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    // A synchronous event can enqueue async admission cleanup even when the
    // expected DOM is already visible. Settle it before accepting the result.
    await act(async () => {});
    try {
      return assertion();
    } catch (error) {
      lastError = error;
      await act(async () => {
        await new Promise((resolve) => realSetTimeout(resolve, 0));
      });
    }
  }
  throw lastError;
}

async function waitForEditorPublication() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 240));
  });
}

async function pauseDraftAutosave(rendered) {
  // These guard tests need a failed automatic save before exercising the
  // existing Save/Discard/Cancel boundary.
  rendered.failNextDraftCreate(new Error("Draft creation unavailable for this guard test"));
  dispatchShortcut("e");
  await waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
  dispatchWindowKey("Escape");
  await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
}

async function requestNativeOpenAfterFailedBoundarySave(rendered, targetPath, words) {
  return requestDepartureAfterFailedBoundarySave(rendered, words, async () => {
    rendered.setPendingNativeOpenPath(targetPath);
    await emit("bindars://native-open-available");
  });
}

// Edits the open document, then leaves it while the boundary autosave fails.
async function requestDepartureAfterFailedBoundarySave(rendered, words, depart) {
  dispatchShortcut("e");
  await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
  updateEditor(rendered.host, words);
  await waitForEditorPublication();

  const failedBoundarySave = deferred();
  rendered.deferNextWrite(failedBoundarySave);
  await act(depart);
  await waitFor(() => assert.ok(failedBoundarySave.args));
  await act(async () => {
    failedBoundarySave.reject(new Error("Boundary save failed"));
    await Promise.resolve();
  });

  return waitFor(() => {
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent, /Save changes to/);
    return dialog;
  });
}

async function requestNativeOpenAndDiscardIfPrompted(rendered, targetPath) {
  rendered.setPendingNativeOpenPath(targetPath);
  await act(async () => {
    await emit("bindars://native-open-available");
  });

  const dialog = await waitFor(() => {
    if (rendered.openedPaths().includes(targetPath)) return null;
    const candidate = document.querySelector('[role="dialog"]');
    assert.ok(candidate);
    return candidate;
  });
  if (dialog) clickButton(rendered.host, "Don't save", dialog);
  await waitFor(() => assert.ok(rendered.openedPaths().includes(targetPath)));
  const fileName = targetPath.split("/").at(-1);
  await waitFor(() => assert.ok(rendered.host.textContent.includes(fileName)));
}

function keyboardEvent(key, options = {}) {
  const { altGraph = false, ...eventOptions } = options;
  const event = new window.KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...eventOptions,
  });
  const nativeGetModifierState = event.getModifierState.bind(event);
  Object.defineProperty(event, "getModifierState", {
    value(modifier) {
      return modifier === "AltGraph" ? altGraph : nativeGetModifierState(modifier);
    },
  });
  return event;
}

function dispatchWindowKey(key, options = {}) {
  const event = keyboardEvent(key, options);
  flushSync(() => window.dispatchEvent(event));
  return event;
}

function dispatchShortcut(key, options = {}) {
  return dispatchWindowKey(key, { ctrlKey: true, ...options });
}

function dispatchEditorKey(host, key, options = {}) {
  return dispatchElementKey(findEditorView(host).contentDOM, key, options);
}

function dispatchElementKey(target, key, options = {}) {
  const event = keyboardEvent(key, options);
  flushSync(() => target.dispatchEvent(event));
  return event;
}

function clickButton(host, text, scope = document.querySelector('#dialog-root > :not([inert]) [role="dialog"]') ?? host) {
  const button = Array.from(scope.querySelectorAll("button"))
    .find((candidate) => candidate.textContent.trim() === text);
  assert.ok(button, `expected a ${text} button`);
  flushSync(() => {
    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}

function updateEditor(host, value) {
  const view = findEditorView(host);
  flushSync(() => {
    replaceEditorDocument(view, value);
  });
  return view;
}

async function renderEditorApp({
  onRender,
  markdownFormattingStored,
  markdownFormattingRead,
  markdownFormattingWriteError,
  markdownFormattingLocal,
  preserveMarkdownFormattingLocal = false,
  startNew = true,
  waitUntilReady = true,
  strictMode = false,
  withActivity = false,
  themeGet,
  themeLocal,
  themeLocalLegacy,
  createDraft = (args) => successfulDraftWrite(args.content),
  deleteDraft = (args) => (args.path !== args.savedPath ? "removed" : "nothing-to-remove"),
  loadAnnotations = () => null,
  saveDialogPath = "/tmp/recovered-r7.md",
  savedCanonicalPath = saveDialogPath,
  saveDialog = () => saveDialogPath,
} = {}) {
  await installDom();
  ({ flushSync } = require("./_helpers/react.cjs"));
  ({ createRoot } = require("react-dom/client"));

  const originalMatchMedia = window.matchMedia;
  window.matchMedia = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return false; },
  });
  document.documentElement.setAttribute("data-theme", "");
  if (typeof markdownFormattingLocal === "boolean") {
    window.localStorage.setItem("bindars-markdown-formatting-enabled", String(markdownFormattingLocal));
  } else if (!preserveMarkdownFormattingLocal) {
    window.localStorage.removeItem("bindars-markdown-formatting-enabled");
  }
  if (typeof themeLocal === "string") {
    window.localStorage.setItem("bindars-theme", themeLocal);
  } else {
    window.localStorage.removeItem("bindars-theme");
  }
  if (typeof themeLocalLegacy === "string") {
    window.localStorage.setItem("markdown-reader-theme", themeLocalLegacy);
  } else {
    window.localStorage.removeItem("markdown-reader-theme");
  }
  mockWindows("main");
  const storeWrites = [];
  const fileWrites = [];
  const draftCreates = [];
  const draftDeletes = [];
  const saveDialogs = [];
  const windowTitles = [];
  const operationLog = [];
  let fileWriteError = null;
  let windowCloseCount = 0;
  let guardedExitCount = 0;
  const nativeOpen = createNativeOpenIpc();
  const ipc = nativeOpen.wrap((cmd, args = {}) => {
    switch (cmd) {
      case "initialize_annotation_storage":
        return { settingsReady: true, settingsError: null };
      case "load_annotations":
        return loadAnnotations(args);
      case "save_annotations":
        return null;
      case "get_setting":
        if (args.key === "theme" && themeGet !== undefined) {
          return themeGet;
        }
        if (args.key === "recent-files") return { version: 1, files: [] };
        if (args.key === "markdown-formatting-enabled" && markdownFormattingRead) {
          return markdownFormattingRead;
        }
        if (args.key === "markdown-formatting-enabled" && typeof markdownFormattingStored === "boolean") {
          return markdownFormattingStored;
        }
        return null;
      case "set_setting":
        storeWrites.push(args);
        if (args.key === "markdown-formatting-enabled" && markdownFormattingWriteError) {
          throw markdownFormattingWriteError;
        }
        return null;
      case "plugin:window|set_title":
        windowTitles.push(args.value);
        return null;
      case "plugin:window|close":
        windowCloseCount += 1;
        return null;
      case "exit_after_guarded_quit":
        guardedExitCount += 1;
        return null;
      case "create_draft_document":
        draftCreates.push(args);
        return createDraft(args);
      case "is_draft_document":
        return args.path === DRAFT_PATH;
      case "delete_draft_document":
        draftDeletes.push(args);
        operationLog.push("delete");
        return deleteDraft(args);
      case "check_copy_destination":
        return args.path;
      case "plugin:dialog|save":
        saveDialogs.push(args);
        return saveDialog();
      case "write_markdown_file_if_unmodified": {
        fileWrites.push(args);
        operationLog.push("write");
        if (fileWriteError) {
          const error = fileWriteError;
          fileWriteError = null;
          throw error;
        }
        const path = args.force ? savedCanonicalPath : args.path;
        return { conflict: false, canonicalPath: path, name: path.split("/").at(-1),
          currentRevision: { mtimeMs: 3, size: args.content.length, contentHash: "saved-file" } };
      }
      case "authorize_document_images":
      case "watch_file":
      case "unwatch_file":
        return null;
      default:
        throw new Error(`Unexpected IPC command: ${cmd}`);
    }
  });

  const view = createAppView({ ipc, strictMode, wrap(app, activityMode = "visible") {
    const rendered = onRender ? React.createElement(React.Profiler, { id: "App", onRender }, app) : app;
    return withActivity ? React.createElement(React.Activity, { mode: activityMode }, rendered) : rendered;
  } });
  const { host, render } = view;
  render();
  if (waitUntilReady) await waitFor(() => assert.ok(host.querySelector(".empty-state-content")));
  if (startNew) {
    dispatchShortcut("n");
    await waitFor(() => assert.ok(host.querySelector(".cm-editor")));
    // The editor can mount before the admitted New action releases its guard.
    await waitFor(() => assert.equal(host.querySelector('[aria-label="Read mode"]')?.disabled, false));
  }

  return {
    host,
    storeWrites,
    fileWrites,
    draftCreates,
    draftDeletes,
    saveDialogs,
    windowTitles,
    operationLog,
    setActivityMode(mode) { flushSync(() => render(mode)); },
    failNextFileWrite(error) { fileWriteError = error; },
    windowCloseCount: () => windowCloseCount,
    guardedExitCount: () => guardedExitCount,
    async cleanup() {
      await view.cleanup();
      window.localStorage.removeItem("bindars-theme");
      window.localStorage.removeItem("markdown-reader-theme");
      window.matchMedia = originalMatchMedia;
      clearMocks();
    },
  };
}

test("new document autosave creates a draft, keeps typing intact, and uses its revision next", async (context) => {
  const creation = deferred();
  const rendered = await renderEditorApp({ createDraft: () => creation.promise });
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  try {
    const initial = "# New draft\n\nBefore autosave.";
    const view = updateEditor(rendered.host, initial);
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(2499));
    assert.deepEqual(rendered.draftCreates, []);
    await act(async () => context.mock.timers.tick(1));
    assert.deepEqual(rendered.draftCreates, [{ content: initial }]);
    assert.deepEqual(rendered.saveDialogs, []);

    const newer = `${initial}\nTyped while the draft write waits.`;
    updateEditor(rendered.host, newer);
    view.dispatch({ selection: { anchor: 4, head: 12 } });
    view.focus();
    await act(async () => creation.resolve(successfulDraftWrite(initial)));
    await waitFor(() => assert.match(rendered.windowTitles.at(-1), /Untitled 2\.md/));
    assert.ok(findEditorView(rendered.host) === view, "draft adoption keeps the editor mounted");
    assert.equal(view.state.sliceDoc(), newer);
    assert.equal(view.state.selection.main.anchor, 4);
    assert.equal(view.state.selection.main.head, 12);
    assert.ok(document.activeElement === view.contentDOM, "draft adoption keeps editor focus");
    assert.ok(rendered.storeWrites.some((write) => write.key === "recent-files"
      && write.value.files.some((file) => file.path === DRAFT_PATH)));

    await act(async () => context.mock.timers.tick(2500));
    assert.equal(rendered.fileWrites.length, 1);
    assert.equal(rendered.fileWrites[0].path, DRAFT_PATH);
    assert.equal(rendered.fileWrites[0].content, newer);
    assert.deepEqual(rendered.fileWrites[0].expectedRevision, successfulDraftWrite(initial).currentRevision);
    assert.equal(rendered.fileWrites[0].force, false);
    assert.equal(rendered.draftCreates.length, 1);
    assert.ok(!document.querySelector('[role="dialog"]'));
  } finally {
    creation.resolve(successfulDraftWrite(""));
    context.mock.timers.reset();
    await rendered.cleanup();
  }
});

test("new document emptied before autosave creates no draft file", async (context) => {
  const rendered = await renderEditorApp();
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  try {
    updateEditor(rendered.host, "Temporary words");
    await act(async () => context.mock.timers.tick(200));
    updateEditor(rendered.host, "");
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(2500));
    assert.deepEqual(rendered.draftCreates, []);
    assert.deepEqual(rendered.fileWrites, []);
    assert.ok(rendered.host.querySelector('[aria-label="Not saved yet"]'));
  } finally {
    context.mock.timers.reset();
    await rendered.cleanup();
  }
});

for (const boundary of ["close", "quit"]) {
  test(`new document ${boundary} creates its draft before the idle delay without a dialog`, async () => {
    const rendered = await renderEditorApp();
    try {
      const content = `Pending ${boundary} words not yet published`;
      updateEditor(rendered.host, content);
      await act(async () => emit(boundary === "close" ? "tauri://close-requested" : "bindars://quit-requested"));
      await waitFor(() => assert.equal(boundary === "close" ? rendered.windowCloseCount() : rendered.guardedExitCount(), 1));
      assert.deepEqual(rendered.draftCreates, [{ content }]);
      assert.deepEqual(rendered.saveDialogs, []);
      assert.ok(!document.querySelector('[role="dialog"]'));
    } finally { await rendered.cleanup(); }
  });
}

for (const [cause, error] of [
  ["draft folder unavailable", new Error("Draft folder unavailable")],
  ["annotation lookup failed", {
    category: "unknown",
    operation: "accessRecoveryData",
    message: "Couldn't open your saved highlights and notes. Your existing highlights, notes, and bookmarks were kept.",
    detail: "Couldn't read annotations.json: Permission denied",
  }],
]) {
  test(`failed draft autosave (${cause}) pauses once and manual Save still opens Save As`, async (context) => {
    const rendered = await renderEditorApp({ createDraft: () => { throw error; } });
    context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    try {
      const content = "Keep this draft after a failed autosave";
      updateEditor(rendered.host, content);
      await act(async () => context.mock.timers.tick(200));
      await act(async () => context.mock.timers.tick(2500));
      assert.equal(rendered.draftCreates.length, 1);
      assert.match(rendered.host.textContent, /Autosave is paused/);
      updateEditor(rendered.host, `${content}\nMore typing after failure`);
      await act(async () => context.mock.timers.tick(200));
      await act(async () => context.mock.timers.tick(300_000));
      assert.equal(rendered.draftCreates.length, 1);
      assert.deepEqual(rendered.saveDialogs, []);
      dispatchShortcut("s");
      await waitFor(() => assert.equal(rendered.fileWrites.length, 1));
      assert.equal(rendered.saveDialogs.length, 1);
      assert.equal(rendered.fileWrites[0].content, `${content}\nMore typing after failure`);
      assert.deepEqual(rendered.draftDeletes, []);
    } finally {
      context.mock.timers.reset();
      await rendered.cleanup();
    }
  });
}

test("manual Save waiting on the first draft autosave moves the adopted draft", async (context) => {
  const creation = deferred();
  const dialog = deferred();
  const loads = [];
  const rendered = await renderEditorApp({
    createDraft: () => creation.promise,
    saveDialog: () => dialog.promise,
    loadAnnotations: (args) => { loads.push(args.path); return null; },
  });
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  try {
    const content = "Save while the first draft is still being created";
    updateEditor(rendered.host, content);
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(2500));
    assert.equal(rendered.draftCreates.length, 1);
    dispatchShortcut("s");
    assert.deepEqual(rendered.saveDialogs, []);
    await act(async () => creation.resolve(successfulDraftWrite(content)));
    await waitFor(() => assert.equal(rendered.saveDialogs.length, 1));
    // A person choosing a location gives the new draft's empty record time to load.
    await waitFor(() => assert.deepEqual(loads, [DRAFT_PATH]));
    await act(async () => new Promise(setImmediate));
    await act(async () => dialog.resolve("/tmp/recovered-r7.md"));
    // Retirement carries the draft as its creation reported it and the
    // destination as the Save As write acknowledged it, so the native check
    // can refuse when either file no longer holds those bytes.
    await waitFor(() => assert.deepEqual(rendered.draftDeletes, [{
      path: DRAFT_PATH,
      savedPath: "/tmp/recovered-r7.md",
      draftRevision: { mtimeMs: 2, size: content.length, contentHash: "created-draft" },
      savedRevision: { mtimeMs: 3, size: content.length, contentHash: "saved-file" },
    }]));
    assert.equal(rendered.saveDialogs.length, 1);
    assert.equal(rendered.fileWrites.length, 1);
    assert.equal(rendered.fileWrites[0].content, content);
    assert.equal(rendered.fileWrites[0].path, "/tmp/recovered-r7.md");
    assert.deepEqual(rendered.operationLog, ["write", "delete"]);
  } finally {
    creation.resolve(successfulDraftWrite(""));
    dialog.resolve(null);
    context.mock.timers.reset();
    await rendered.cleanup();
  }
});

test("draft retirement keeps typing during Save As and immediate quit saves it to the destination", async () => {
  const rendered = await renderContinuityApp({ requestedPath: DRAFT_PATH });
  const write = deferred();
  const destination = "/tmp/retired-draft.md";
  const snapshot = "# Draft\n\nSaved snapshot.";
  const latest = `${snapshot}\n\nTyped during the write.`;
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    rendered.setSaveDialogPath(destination);
    rendered.deferNextWrite(write);
    updateEditor(rendered.host, snapshot);
    dispatchShortcut("s");
    await waitFor(() => assert.equal(write.args?.path, destination));
    assert.equal(write.args.content, snapshot);
    updateEditor(rendered.host, latest);
    rendered.setDiskContent(snapshot);
    await act(async () => write.resolve({
      conflict: false, canonicalPath: destination, name: "retired-draft.md",
      currentRevision: { mtimeMs: 2, size: snapshot.length, contentHash: "saved-draft" },
    }));
    await waitFor(() => assert.deepEqual(retirementPaths(rendered.draftDeletes()), [{ path: DRAFT_PATH, savedPath: destination }]));
    // The draft revision was captured before Save As moved the editor to the destination.
    assert.equal(rendered.draftDeletes()[0].draftRevision.contentHash, "r1");
    assert.deepEqual(rendered.draftDeletes()[0].savedRevision, { mtimeMs: 2, size: snapshot.length, contentHash: "saved-draft" });
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), latest);
    assert.ok(rendered.host.querySelector('[aria-label="Unsaved changes"]'));
    assert.equal(rendered.diskContent(), snapshot);

    await act(async () => emit("bindars://quit-requested"));
    await waitFor(() => assert.equal(rendered.guardedExitCount(), 1));
    assert.equal(rendered.diskContent(), latest);
    assert.equal(rendered.fileWrites().length, 2);
    assert.equal(rendered.fileWrites()[1].path, destination);
    assert.equal(rendered.fileWrites()[1].content, latest);
  } finally {
    write.resolve(null);
    await rendered.cleanup();
  }
});

test("manual Save waits for a reopened draft's pending classification", async () => {
  const classification = deferred();
  const rendered = await renderContinuityApp({
    requestedPath: DRAFT_PATH,
    checkDraft: () => classification.promise,
  });
  try {
    assert.deepEqual(rendered.draftChecks(), [DRAFT_PATH]);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    await waitFor(() => assert.ok(rendered.draftChecks().length > 0));
    const content = findEditorView(rendered.host).state.sliceDoc();
    dispatchShortcut("s");
    dispatchShortcut("s");
    await act(async () => Promise.resolve());
    assert.deepEqual(rendered.saveDialogs(), []);
    assert.deepEqual(rendered.fileWrites(), []);
    await act(async () => classification.resolve(true));
    await waitFor(() => assert.deepEqual(retirementPaths(rendered.draftDeletes()), [{ path: DRAFT_PATH, savedPath: "/tmp/virtual-continuity.md" }]));
    assert.equal(rendered.saveDialogs().length, 1);
    assert.deepEqual(rendered.draftChecks(), [DRAFT_PATH, "/tmp/virtual-continuity.md"], "Save reuses the existing draft classification");
    assert.equal(rendered.fileWrites()[0].content, content);
    assert.equal(rendered.fileWrites()[0].path, "/tmp/virtual-continuity.md");
  } finally {
    classification.resolve(true);
    await rendered.cleanup();
  }
});

for (const classificationFails of [false, true]) {
  test(`ordinary Save neither reclassifies nor deletes its file when draft lookup ${classificationFails ? "rejects" : "returns false"}`, async () => {
    const rendered = await renderContinuityApp({
      checkDraft: () => classificationFails ? Promise.reject(new Error("Draft lookup unavailable")) : false,
    });
    try {
      await waitFor(() => assert.deepEqual(rendered.draftChecks(), ["/tmp/continuity.md"]));
      dispatchShortcut("e");
      await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
      for (const content of ["First ordinary save", "Second ordinary save"]) {
        updateEditor(rendered.host, content);
        dispatchShortcut("s");
        await waitFor(() => assert.equal(rendered.diskContent(), content));
      }
      assert.deepEqual(rendered.draftChecks(), ["/tmp/continuity.md"]);
      assert.deepEqual(rendered.draftDeletes(), []);
      assert.deepEqual(rendered.saveDialogs(), []);
      assert.equal(rendered.fileWrites().length, 2);
      assert.ok(rendered.fileWrites().every((write) => write.path === "/tmp/continuity.md" && write.force === false));
      assert.equal(rendered.host.querySelectorAll('[role="status"] [role="alert"]').length, 0);
    } finally { await rendered.cleanup(); }
  });
}

test("a New request during a draft's Save As dialog waits for the dialog, then runs", async () => {
  const dialog = deferred();
  const rendered = await renderEditorApp({ saveDialog: () => dialog.promise });
  try {
    const draftWords = "Old draft retained while its Save As dialog is open";
    updateEditor(rendered.host, draftWords);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    dispatchShortcut("s");
    await waitFor(() => assert.equal(rendered.saveDialogs.length, 1));
    dispatchShortcut("n");
    // The pending Save As owns this session. New waits for it instead of
    // abandoning the session around the dialog and its write.
    await act(async () => new Promise((resolve) => realSetTimeout(resolve, 20)));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), draftWords);
    assert.deepEqual(rendered.fileWrites, []);
    assert.ok(!document.querySelector('[role="dialog"]'));

    await act(async () => dialog.resolve("/tmp/recovered-r7.md"));
    await waitFor(() => assert.equal(findEditorView(rendered.host).state.sliceDoc(), ""));
    assert.equal(rendered.fileWrites.length, 1);
    assert.equal(rendered.fileWrites[0].path, "/tmp/recovered-r7.md");
    assert.equal(rendered.fileWrites[0].content, draftWords);
    assert.deepEqual(retirementPaths(rendered.draftDeletes), [{ path: DRAFT_PATH, savedPath: "/tmp/recovered-r7.md" }]);
    // The destination is recorded by the save itself, so New replacing the
    // published path before the Recent effect runs cannot drop it.
    const recent = rendered.storeWrites.filter((write) => write.key === "recent-files").at(-1);
    assert.deepEqual(recent.value.files.map((file) => file.path), ["/tmp/recovered-r7.md"]);
    assert.match(rendered.windowTitles.at(-1), /Untitled\.md/);
    assert.ok(!document.querySelector('[role="dialog"]'));
    assert.equal(rendered.host.querySelectorAll('[role="status"] [role="alert"]').length, 0);
  } finally {
    dialog.resolve(null);
    await rendered.cleanup();
  }
});

for (const sameSession of [false, true]) {
  test(`a completed draft deletion cannot clear a ${sameSession ? "same" : "newer"} session's later autosave failure`, async (context) => {
    // Retirement is part of the manual save, so a newer session can only start
    // once the deletion has settled; its late completion then has nothing to
    // clear. The same-session case checks the deletion itself cannot clear a
    // later autosave failure.
    const deletion = deferred();
    let creationCount = 0;
    const rendered = await renderEditorApp({
      createDraft: (args) => {
        if (++creationCount === 1) return successfulDraftWrite(args.content);
        throw new Error("New session draft creation unavailable");
      },
      deleteDraft: () => deletion.promise,
    });
    context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    try {
      updateEditor(rendered.host, "First draft to move");
      dispatchShortcut("e");
      await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
      dispatchShortcut("e");
      await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
      dispatchShortcut("s");
      await waitFor(() => assert.deepEqual(retirementPaths(rendered.draftDeletes), [{ path: DRAFT_PATH, savedPath: "/tmp/recovered-r7.md" }]));

      if (sameSession) {
        rendered.failNextFileWrite(new Error("Later autosave unavailable"));
      } else {
        dispatchShortcut("n");
        await act(async () => {});
        assert.equal(findEditorView(rendered.host).state.sliceDoc(), "First draft to move", "New waits for the pending retirement");
        await act(async () => deletion.resolve("removed"));
        await waitFor(() => assert.equal(findEditorView(rendered.host).state.sliceDoc(), ""));
      }
      updateEditor(rendered.host, "Later text must stay protected by its warning");
      await act(async () => context.mock.timers.tick(200));
      await act(async () => context.mock.timers.tick(2500));
      assert.equal(sameSession ? rendered.fileWrites.length : rendered.draftCreates.length, 2);
      assert.match(rendered.host.textContent, /Autosave is paused/);
      await act(async () => deletion.resolve("removed"));
      assert.match(rendered.host.textContent, /Autosave is paused/);
      assert.equal(findEditorView(rendered.host).state.sliceDoc(), "Later text must stay protected by its warning");
      assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));
    } finally {
      deletion.resolve("removed");
      context.mock.timers.reset();
      await rendered.cleanup();
    }
  });
}

for (const result of ["move", "cancel", "same canonical path", "delete failure", "kept for changed bytes"]) {
  test(`manual Save on a clean draft handles ${result}`, async () => {
    const rendered = await renderEditorApp({
      saveDialogPath: result === "cancel" ? null : result === "same canonical path" ? "/tmp/draft-alias.md" : "/tmp/Chosen draft.md",
      savedCanonicalPath: result === "same canonical path" ? DRAFT_PATH : "/tmp/Chosen draft.md",
      deleteDraft: result === "delete failure"
        ? () => { throw new Error("Synthetic draft cleanup failure"); }
        : result === "kept for changed bytes" ? () => "kept" : undefined,
    });
    try {
      const content = "# Draft ready for a permanent home";
      updateEditor(rendered.host, content);
      // The mode boundary flushes the draft immediately; return to its now-clean editor.
      dispatchShortcut("e");
      await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
      assert.equal(rendered.draftCreates.length, 1);
      dispatchShortcut("e");
      await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
      const view = findEditorView(rendered.host);
      assert.ok(!rendered.host.querySelector('[aria-label="Unsaved changes"]'));
      await waitFor(() => {
        const saveButton = Array.from(rendered.host.querySelectorAll("button"))
          .find((button) => button.textContent.trim() === "Save");
        assert.ok(saveButton);
        assert.equal(saveButton.disabled, false, "a clean draft still needs its Save As action");
        assert.match(saveButton.title, /^Save to choose a filename and location/);
      });
      assert.ok(!rendered.host.querySelector('[aria-label="Not saved yet"]'));
      const recentBeforeSave = rendered.storeWrites.filter((write) => write.key === "recent-files").at(-1).value;
      clickButton(rendered.host, "Save");
      await waitFor(() => assert.equal(rendered.saveDialogs.length, 1));
      if (result === "cancel") {
        assert.deepEqual(rendered.fileWrites, []);
        assert.deepEqual(rendered.draftDeletes, []);
        assert.deepEqual(rendered.operationLog, []);
        assert.deepEqual(rendered.storeWrites.filter((write) => write.key === "recent-files").at(-1).value, recentBeforeSave);
        assert.match(rendered.windowTitles.at(-1), /Untitled 2\.md/);
      } else {
        await waitFor(() => assert.equal(rendered.fileWrites.length, 1));
        assert.equal(rendered.fileWrites[0].content, content);
        assert.equal(rendered.fileWrites[0].force, true);
        const savedPath = result === "same canonical path" ? DRAFT_PATH : "/tmp/Chosen draft.md";
        await waitFor(() => assert.deepEqual(retirementPaths(rendered.draftDeletes), [{ path: DRAFT_PATH, savedPath }]));
        assert.deepEqual(rendered.operationLog, ["write", "delete"]);
        if (result === "same canonical path") {
          assert.deepEqual(rendered.storeWrites.filter((write) => write.key === "recent-files").at(-1).value.files.map((file) => file.path), [DRAFT_PATH]);
        } else {
          await waitFor(() => {
            const recent = rendered.storeWrites.filter((write) => write.key === "recent-files").at(-1);
            const draftStays = result === "delete failure" || result === "kept for changed bytes";
            const expected = draftStays ? ["/tmp/Chosen draft.md", DRAFT_PATH] : ["/tmp/Chosen draft.md"];
            assert.deepEqual(recent.value.files.map((file) => file.path), expected);
          });
          assert.match(rendered.windowTitles.at(-1), /Chosen draft\.md/);
        }
        if (result === "kept for changed bytes") {
          // The person needs to know a second copy with other text still exists.
          await waitFor(() => assert.match(rendered.host.textContent, /kept the draft Untitled 2\.md because it or the new file changed outside Bindars/));
        } else {
          assert.doesNotMatch(rendered.host.textContent, /kept the draft/);
        }
        assert.equal(rendered.host.querySelectorAll('[role="status"] [role="alert"]').length, 0, "draft cleanup must not show an error toast");
      }
      assert.ok(findEditorView(rendered.host) === view, "saving a draft keeps the editor mounted");
      assert.equal(view.state.sliceDoc(), content);
    } finally { await rendered.cleanup(); }
  });
}

const DRAFT_NOTES = {
  highlights: [{ id: "h", prefix: "", exact: "Draft passage", suffix: "", color: "yellow", note: "Keep with the draft", createdAt: 1, nearestHeadingId: null }],
  bookmarks: [],
};

for (const load of ["annotated", "pending", "failed"]) {
  test(`Save elsewhere keeps a draft whose annotations are ${load}`, async () => {
    const pending = deferred();
    const loads = [];
    const rendered = await renderEditorApp({
      saveDialogPath: "/tmp/Chosen draft.md",
      loadAnnotations: (args) => {
        loads.push(args.path);
        if (load === "annotated") return structuredClone(DRAFT_NOTES);
        if (load === "pending") return pending.promise;
        throw new Error("Synthetic annotation load failure");
      },
    });
    try {
      updateEditor(rendered.host, "# Draft passage\n\nDraft passage");
      dispatchShortcut("e");
      await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
      await waitFor(() => assert.deepEqual(loads, [DRAFT_PATH]));
      await act(async () => new Promise(setImmediate));
      dispatchShortcut("e");
      await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
      clickButton(rendered.host, "Save");
      await waitFor(() => assert.equal(rendered.fileWrites.length, 1));
      const message = load === "annotated"
        ? /Your highlights, notes, and bookmarks remain in the kept draft Untitled 2\.md\./
        : /Bindars kept the draft Untitled 2\.md because it couldn't confirm whether it has highlights, notes, or bookmarks\./;
      await waitFor(() => assert.match(rendered.host.textContent, message));
      if (load === "pending") await act(async () => pending.resolve(null));
      await act(async () => new Promise(setImmediate));
      assert.deepEqual(rendered.draftDeletes, []);
      await waitFor(() => {
        const recent = rendered.storeWrites.filter((write) => write.key === "recent-files").at(-1);
        assert.deepEqual(recent.value.files.map((file) => file.path), ["/tmp/Chosen draft.md", DRAFT_PATH]);
      });
      assert.match(rendered.windowTitles.at(-1), /Chosen draft\.md/);
    } finally {
      pending.resolve(null);
      await rendered.cleanup();
    }
  });
}

async function waitUntilDraftSaveChoosesLocation(host) {
  await waitFor(() => {
    const saveButton = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent.trim() === "Save");
    assert.ok(saveButton);
    assert.match(saveButton.title, /^Save to choose a filename and location/);
  });
}

test("cancelling Save on a draft rearms autosave without another keystroke", async (context) => {
  const rendered = await renderEditorApp({ saveDialog: () => null });
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  try {
    updateEditor(rendered.host, "Draft text");
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(2500));
    await waitFor(() => assert.equal(rendered.draftCreates.length, 1));
    await waitUntilDraftSaveChoosesLocation(rendered.host);

    updateEditor(rendered.host, "Draft text plus");
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(1000));
    assert.equal(rendered.fileWrites.length, 0);

    dispatchShortcut("s");
    await waitFor(() => assert.equal(rendered.saveDialogs.length, 1));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => context.mock.timers.tick(5 * 60 * 1000));
    await waitFor(() => assert.equal(rendered.fileWrites.length, 1));
    assert.equal(rendered.fileWrites[0].content, "Draft text plus");
    assert.equal(rendered.draftDeletes.length, 0);
    assert.doesNotMatch(rendered.host.textContent, /Autosave is paused/);
  } finally {
    context.mock.timers.reset();
    await rendered.cleanup();
  }
});

test("a rejected draft name keeps autosave running", async (context) => {
  const rendered = await renderEditorApp({ saveDialog: () => "/tmp/Chapter.txt" });
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  try {
    updateEditor(rendered.host, "Draft text");
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(2500));
    await waitFor(() => assert.equal(rendered.draftCreates.length, 1));
    await waitUntilDraftSaveChoosesLocation(rendered.host);

    updateEditor(rendered.host, "Draft text plus");
    await act(async () => context.mock.timers.tick(200));
    dispatchShortcut("s");
    await waitFor(() => assert.match(rendered.host.textContent, /must end in/));
    assert.equal(rendered.fileWrites.length, 0);
    assert.doesNotMatch(rendered.host.textContent, /Autosave is paused/);

    await act(async () => context.mock.timers.tick(5 * 60 * 1000));
    await waitFor(() => assert.equal(rendered.fileWrites.length, 1));
    assert.equal(rendered.fileWrites[0].path, DRAFT_PATH);
    assert.equal(rendered.fileWrites[0].content, "Draft text plus");
    assert.equal(rendered.draftDeletes.length, 0);
    assert.doesNotMatch(rendered.host.textContent, /Autosave is paused/);
  } finally {
    context.mock.timers.reset();
    await rendered.cleanup();
  }
});

test("Save As on a draft error removes the draft after the new file is written", async () => {
  let dialogs = 0;
  const rendered = await renderEditorApp({
    savedCanonicalPath: "/tmp/Chosen draft.md",
    saveDialog: () => {
      dialogs += 1;
      return dialogs === 1 ? "/tmp/Chapter.txt" : "/tmp/Chosen draft.md";
    },
  });
  try {
    updateEditor(rendered.host, "Draft text");
    dispatchShortcut("e");
    await waitFor(() => assert.equal(rendered.draftCreates.length, 1));
    dispatchShortcut("e");
    await waitUntilDraftSaveChoosesLocation(rendered.host);
    updateEditor(rendered.host, "Draft text plus");
    await waitForEditorPublication();
    dispatchShortcut("s");
    await waitFor(() => assert.match(rendered.host.textContent, /must end in/));
    clickButton(rendered.host, "Save As…");
    await waitFor(() => assert.deepEqual(retirementPaths(rendered.draftDeletes), [{
      path: DRAFT_PATH,
      savedPath: "/tmp/Chosen draft.md",
    }]));
    const chosenWrite = rendered.fileWrites.find((write) => write.path === "/tmp/Chosen draft.md");
    assert.ok(chosenWrite);
    assert.equal(chosenWrite.force, true);
    assert.equal(chosenWrite.content, "Draft text plus");
  } finally {
    await rendered.cleanup();
  }
});

test("a bare Save As name is created as markdown and does not overwrite that file", async () => {
  const rendered = await renderEditorApp({
    saveDialog: () => "/tmp/Chapter",
  });
  try {
    updateEditor(rendered.host, "Draft text");
    dispatchShortcut("e");
    await waitFor(() => assert.equal(rendered.draftCreates.length, 1));
    dispatchShortcut("e");
    await waitUntilDraftSaveChoosesLocation(rendered.host);
    dispatchShortcut("s");
    await waitFor(() => assert.equal(rendered.fileWrites.length, 1));
    assert.equal(rendered.fileWrites[0].path, "/tmp/Chapter.md");
    assert.equal(rendered.fileWrites[0].createNew, true);
    assert.equal(rendered.fileWrites[0].force, false);
  } finally {
    await rendered.cleanup();
  }
});

test("App cycles every theme from focused CodeMirror without disturbing editor state", async () => {
  const rendered = await renderEditorApp();

  try {
    const documentText = "# Theme draft\n\nUnicode: café — 你好 👋\n";
    const view = updateEditor(rendered.host, documentText);
    await waitForEditorPublication();
    view.dispatch({ selection: { anchor: 2, head: 24 } });
    view.focus();

    assert.equal(document.documentElement.getAttribute("data-theme"), "");
    assert.ok(rendered.host.querySelector('[aria-label="Not saved yet"]'));
    const cycles = [
      { attribute: "sepia", options: { ctrlKey: true } },
      { attribute: "dark", options: { metaKey: true } },
      { attribute: "deep-dark", options: { ctrlKey: true } },
      { attribute: "", options: { metaKey: true } },
    ];

    for (const { attribute, options } of cycles) {
      const event = withShortcutPlatform(options.metaKey ? "MacIntel" : "Linux x86_64", () =>
        dispatchEditorKey(rendered.host, "t", { ...options, shiftKey: true }));

      assert.equal(event.defaultPrevented, true);
      assert.equal(document.documentElement.getAttribute("data-theme"), attribute);
      assert.ok(findEditorView(rendered.host) === view);
      assert.equal(view.state.sliceDoc(), documentText);
      assert.equal(view.state.selection.main.anchor, 2);
      assert.equal(view.state.selection.main.head, 24);
      assert.ok(document.activeElement === view.contentDOM);
    }

    assert.ok(rendered.host.querySelector('[aria-label="Not saved yet"]'));
    assert.equal(undo(view), true);
    assert.equal(view.state.sliceDoc(), "");
  } finally {
    await rendered.cleanup();
  }
});

test("theme switching preserves pending edits and ignores composing shortcuts", async () => {
  const rendered = await renderEditorApp();

  try {
    const view = findEditorView(rendered.host);
    assert.ok(rendered.host.querySelector('[aria-label="Not saved yet"]'));

    const cleanThemeChange = dispatchEditorKey(rendered.host, "t", {
      ctrlKey: true,
      shiftKey: true,
    });
    assert.equal(cleanThemeChange.defaultPrevented, true);
    assert.equal(document.documentElement.getAttribute("data-theme"), "sepia");
    await waitForEditorPublication();
    assert.ok(rendered.host.querySelector('[aria-label="Not saved yet"]'));

    for (const options of [
      { ctrlKey: true, shiftKey: true, isComposing: true },
      { metaKey: true, shiftKey: true, keyCode: 229 },
    ]) {
      const event = dispatchEditorKey(rendered.host, "t", options);
      assert.equal(event.defaultPrevented, false);
      assert.equal(document.documentElement.getAttribute("data-theme"), "sepia");
    }

    const pendingDocument = "Pending — 你好 👋\nsecond line";
    updateEditor(rendered.host, pendingDocument);
    view.dispatch({ selection: { anchor: 8, head: 18 } });
    const pendingThemeChange = dispatchEditorKey(rendered.host, "t", {
      ctrlKey: true,
      shiftKey: true,
    });

    assert.equal(pendingThemeChange.defaultPrevented, true);
    assert.equal(document.documentElement.getAttribute("data-theme"), "dark");
    assert.ok(findEditorView(rendered.host) === view);
    assert.equal(view.state.sliceDoc(), pendingDocument);
    assert.equal(view.state.selection.main.anchor, 8);
    assert.equal(view.state.selection.main.head, 18);
    assert.ok(document.activeElement === view.contentDOM);
    assert.ok(rendered.host.querySelector('[aria-label="Not saved yet"]'));

    await waitForEditorPublication();
    assert.equal(
      rendered.host.querySelectorAll('[aria-label="Not saved yet"]').length,
      1,
    );
    assert.ok(findEditorView(rendered.host) === view);
    assert.equal(view.state.sliceDoc(), pendingDocument);
    assert.ok(document.activeElement === view.contentDOM);
  } finally {
    await rendered.cleanup();
  }
});

// Every user-facing theme-change route funnels through useTheme's
// setTheme/cycleTheme callbacks: the Header "Switch theme" button, the global
// Ctrl/Cmd+Shift+T shortcut, and the ReaderControls theme swatches (click and
// arrow-key navigation). These tests change the theme through each entry point
// while the stored theme load is still pending and prove the late stored value
// cannot overwrite the newer user choice.

function themeWritesOf(rendered) {
  return rendered.storeWrites
    .filter((write) => write.key === "theme")
    .map((write) => write.value);
}

async function resolveStoredTheme(storedTheme, value) {
  await act(async () => {
    storedTheme.resolve(value);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitForThemeWrites(rendered, values) {
  await waitFor(() => assert.deepEqual(themeWritesOf(rendered), values));
}

// The compiled app reads the bare `localStorage` global, which Node does not
// define; bind it to the test window so theme seeding and assertions are live.
function bindAppLocalStorage() {
  const original = globalThis.localStorage;
  globalThis.localStorage = window.localStorage;
  return function restoreAppLocalStorage() {
    globalThis.localStorage = original;
  };
}

test("a stored theme applies over a seeded localStorage theme when no user action occurs", async () => {
  const restoreLocalStorage = bindAppLocalStorage();
  const storedTheme = deferred();
  const rendered = await renderEditorApp({
    themeGet: storedTheme.promise,
    themeLocal: "dark",
  });

  try {
    assert.equal(document.documentElement.getAttribute("data-theme"), "dark");
    assert.deepEqual(themeWritesOf(rendered), []);

    await resolveStoredTheme(storedTheme, "sepia");
    assert.equal(document.documentElement.getAttribute("data-theme"), "sepia");
    assert.equal(window.localStorage.getItem("bindars-theme"), "sepia");
    await waitForThemeWrites(rendered, ["sepia"]);
  } finally {
    await rendered.cleanup();
    restoreLocalStorage();
  }
});

test("a stored theme arriving after the Ctrl+Shift+T cycle keeps the user's theme", async () => {
  const restoreLocalStorage = bindAppLocalStorage();
  const storedTheme = deferred();
  const rendered = await renderEditorApp({ themeGet: storedTheme.promise });

  try {
    assert.equal(document.documentElement.getAttribute("data-theme"), "");
    // Startup must not persist the temporary default before hydration settles.
    assert.deepEqual(themeWritesOf(rendered), []);

    const cycle = dispatchEditorKey(rendered.host, "t", {
      ctrlKey: true,
      shiftKey: true,
    });
    assert.equal(cycle.defaultPrevented, true);
    assert.equal(document.documentElement.getAttribute("data-theme"), "sepia");
    await waitForThemeWrites(rendered, ["sepia"]);

    await resolveStoredTheme(storedTheme, "deep-dark");
    assert.equal(document.documentElement.getAttribute("data-theme"), "sepia");
    assert.equal(window.localStorage.getItem("bindars-theme"), "sepia");
    assert.deepEqual(themeWritesOf(rendered), ["sepia"]);
  } finally {
    await rendered.cleanup();
    restoreLocalStorage();
  }
});

test("a stored theme arriving after the toolbar theme button keeps the user's theme", async () => {
  const restoreLocalStorage = bindAppLocalStorage();
  const storedTheme = deferred();
  const rendered = await renderEditorApp({ themeGet: storedTheme.promise });

  try {
    const button = rendered.host.querySelector('button[aria-label^="Switch theme (current:"]');
    assert.ok(button, "expected the Header theme button");
    flushSync(() => {
      button.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(document.documentElement.getAttribute("data-theme"), "sepia");
    await waitForThemeWrites(rendered, ["sepia"]);

    await resolveStoredTheme(storedTheme, "dark");
    assert.equal(document.documentElement.getAttribute("data-theme"), "sepia");
    assert.deepEqual(themeWritesOf(rendered), ["sepia"]);
  } finally {
    await rendered.cleanup();
    restoreLocalStorage();
  }
});

test("a stored theme arriving after a settings swatch selection keeps the user's theme", async () => {
  const restoreLocalStorage = bindAppLocalStorage();
  const storedTheme = deferred();
  const rendered = await renderEditorApp({ themeGet: storedTheme.promise });

  try {
    const toggle = rendered.host.querySelector('button[aria-label="Reader settings"]');
    assert.ok(toggle, "expected the reader settings toggle");
    flushSync(() => {
      toggle.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const swatch = rendered.host.querySelector('button[aria-label="Dark theme"]');
    assert.ok(swatch, "expected the Dark theme swatch");
    flushSync(() => {
      swatch.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(document.documentElement.getAttribute("data-theme"), "dark");
    await waitForThemeWrites(rendered, ["dark"]);

    await resolveStoredTheme(storedTheme, "sepia");
    assert.equal(document.documentElement.getAttribute("data-theme"), "dark");
    assert.deepEqual(themeWritesOf(rendered), ["dark"]);
  } finally {
    await rendered.cleanup();
    restoreLocalStorage();
  }
});

test("a stored theme arriving after settings swatch arrow navigation keeps the user's theme", async () => {
  const restoreLocalStorage = bindAppLocalStorage();
  const storedTheme = deferred();
  const rendered = await renderEditorApp({ themeGet: storedTheme.promise });

  try {
    const toggle = rendered.host.querySelector('button[aria-label="Reader settings"]');
    assert.ok(toggle, "expected the reader settings toggle");
    flushSync(() => {
      toggle.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const lightSwatch = rendered.host.querySelector('button[aria-label="Light theme"]');
    assert.ok(lightSwatch, "expected the selected Light theme swatch");
    const arrow = new window.KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    });
    flushSync(() => {
      lightSwatch.focus();
      lightSwatch.dispatchEvent(arrow);
    });
    assert.equal(arrow.defaultPrevented, true);
    assert.equal(document.documentElement.getAttribute("data-theme"), "sepia");
    const sepiaSwatch = rendered.host.querySelector('button[aria-label="Sepia theme"]');
    assert.ok(document.activeElement === sepiaSwatch);
    await waitForThemeWrites(rendered, ["sepia"]);

    await resolveStoredTheme(storedTheme, "dark");
    assert.equal(document.documentElement.getAttribute("data-theme"), "sepia");
    assert.deepEqual(themeWritesOf(rendered), ["sepia"]);
  } finally {
    await rendered.cleanup();
    restoreLocalStorage();
  }
});

test("an editor transaction burst causes no React commits until one debounced publication", async () => {
  let commitCount = 0;
  const rendered = await renderEditorApp({
    onRender() { commitCount += 1; },
  });

  try {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const view = findEditorView(rendered.host);
    const baseline = commitCount;

    for (const character of "burst") {
      view.dispatch({
        changes: { from: view.state.doc.length, insert: character },
      });
    }

    assert.equal(view.state.sliceDoc(), "burst");
    assert.equal(
      commitCount,
      baseline,
      "CodeMirror transactions must not commit the React tree per keystroke",
    );

    await waitForEditorPublication();
    assert.equal(commitCount, baseline + 1);
    assert.equal(
      rendered.host.querySelectorAll('[aria-label="Not saved yet"]').length,
      1,
    );
  } finally {
    await rendered.cleanup();
  }
});

test("search-panel Escape closes only the panel before closed-panel Escape guards exit", async () => {
  const rendered = await renderEditorApp({ createDraft: () => { throw new Error("Draft creation unavailable for this guard test"); } });

  try {
    const view = updateEditor(rendered.host, "Dirty search words");
    assert.equal(dispatchEditorKey(rendered.host, "f", { ctrlKey: true }).defaultPrevented, true);
    const searchField = rendered.host.querySelector('input[name="search"]');
    assert.ok(searchField);
    searchField.focus();

    const panelEscape = dispatchElementKey(searchField, "Escape");
    assert.equal(panelEscape.defaultPrevented, true);
    assert.ok(!rendered.host.querySelector(".cm-panel"));
    assert.ok(findEditorView(rendered.host) === view);
    assert.ok(!document.querySelector('[role="dialog"]'));

    const exitEscape = dispatchEditorKey(rendered.host, "Escape");
    assert.equal(exitEscape.defaultPrevented, true);
    await waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
    assert.ok(findEditorView(rendered.host) === view);
  } finally {
    await rendered.cleanup();
  }
});

test("non-save App shortcuts are suppressed while the CodeMirror search panel owns focus", async () => {
  const rendered = await renderEditorApp();

  try {
    const view = findEditorView(rendered.host);
    const initialTheme = document.documentElement.getAttribute("data-theme");
    dispatchEditorKey(rendered.host, "f", { ctrlKey: true });
    const searchField = rendered.host.querySelector('input[name="search"]');
    assert.ok(searchField);
    searchField.focus();

    for (const [key, options] of [
      ["k", { ctrlKey: true }],
      ["n", { ctrlKey: true }],
      ["o", { ctrlKey: true }],
      ["e", { ctrlKey: true }],
      ["m", { ctrlKey: true, altKey: true }],
      ["t", { ctrlKey: true, shiftKey: true }],
      ["Home", { altKey: true }],
    ]) {
      const event = dispatchElementKey(searchField, key, options);
      assert.equal(event.defaultPrevented, true, `${key} should not reach App or the WebView`);
      assert.ok(findEditorView(rendered.host) === view);
      assert.ok(rendered.host.querySelector(".cm-panel"));
      assert.ok(!document.querySelector('[role="dialog"]'));
      assert.ok(!rendered.host.querySelector('[role="combobox"]'));
      assert.equal(document.documentElement.getAttribute("data-theme"), initialTheme);
    }
  } finally {
    await rendered.cleanup();
  }
});

test("Markdown formatting shortcut toggles only in the editor and respects panels and IME", async () => {
  const rendered = await renderEditorApp();

  try {
    const view = findEditorView(rendered.host);
    assert.equal(view.state.field(markdownFormattingEnabled), true);

    const toggleOff = dispatchEditorKey(rendered.host, "m", { ctrlKey: true, altKey: true });
    assert.equal(toggleOff.defaultPrevented, true);
    assert.equal(view.state.field(markdownFormattingEnabled), false);
    await waitFor(() => {
      const formattingWrite = rendered.storeWrites
        .findLast((write) => write.key === "markdown-formatting-enabled");
      assert.deepEqual(formattingWrite?.value, false);
    });

    const formattingButton = rendered.host.querySelector('button[aria-label="Toggle markup formatting"]');
    assert.ok(formattingButton);
    assert.equal(formattingButton.getAttribute("aria-pressed"), "false");
    assert.equal(formattingButton.textContent.trim(), "Plain");
    flushSync(() => formattingButton.click());
    assert.equal(view.state.field(markdownFormattingEnabled), true);
    assert.equal(formattingButton.getAttribute("aria-pressed"), "true");

    const metaToggle = withShortcutPlatform("MacIntel", () =>
      dispatchEditorKey(rendered.host, "m", { metaKey: true, altKey: true }));
    assert.equal(metaToggle.defaultPrevented, true);
    assert.equal(view.state.field(markdownFormattingEnabled), false);

    const optionProducedKey = withShortcutPlatform("MacIntel", () =>
      dispatchEditorKey(rendered.host, "µ", { code: "KeyM", metaKey: true, altKey: true }));
    assert.equal(optionProducedKey.defaultPrevented, true);
    assert.equal(view.state.field(markdownFormattingEnabled), true);
    withShortcutPlatform("MacIntel", () =>
      dispatchEditorKey(rendered.host, "µ", { code: "KeyM", metaKey: true, altKey: true }));
    assert.equal(view.state.field(markdownFormattingEnabled), false);

    const altGraphToggle = dispatchEditorKey(rendered.host, "m", {
      ctrlKey: true,
      altKey: true,
      altGraph: true,
    });
    assert.equal(altGraphToggle.defaultPrevented, false);
    assert.equal(view.state.field(markdownFormattingEnabled), false);

    dispatchEditorKey(rendered.host, "f", { ctrlKey: true });
    const searchField = rendered.host.querySelector('input[name="search"]');
    assert.ok(searchField);
    searchField.focus();
    const panelToggle = dispatchElementKey(searchField, "m", { ctrlKey: true, altKey: true });
    assert.equal(panelToggle.defaultPrevented, true);
    assert.equal(view.state.field(markdownFormattingEnabled), false);
    dispatchElementKey(searchField, "Escape");

    for (const options of [
      { ctrlKey: true, altKey: true, isComposing: true },
      { metaKey: true, altKey: true, keyCode: 229 },
    ]) {
      const imeToggle = dispatchEditorKey(rendered.host, "m", options);
      assert.equal(imeToggle.defaultPrevented, false);
      assert.equal(view.state.field(markdownFormattingEnabled), false);
    }

    const exit = dispatchEditorKey(rendered.host, "e", { ctrlKey: true });
    assert.equal(exit.defaultPrevented, true);
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    const readerToggle = dispatchWindowKey("m", { ctrlKey: true, altKey: true });
    assert.equal(readerToggle.defaultPrevented, false);

    const focus = dispatchWindowKey("f", { ctrlKey: true, shiftKey: true });
    assert.equal(focus.defaultPrevented, true);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const focusView = findEditorView(rendered.host);
    assert.equal(focusView.state.field(markdownFormattingEnabled), false);
    assert.ok(!rendered.host.querySelector("header"));
    const focusFormattingButton = rendered.host.querySelector('button[aria-label="Toggle markup formatting"]');
    assert.ok(focusFormattingButton);
    flushSync(() => focusFormattingButton.click());
    assert.equal(focusView.state.field(markdownFormattingEnabled), true);
  } finally {
    await rendered.cleanup();
  }
});

test("a fresh edit session honors the persisted Markdown formatting preference", async () => {
  const rendered = await renderEditorApp({ markdownFormattingStored: false });

  try {
    await waitFor(() => {
      assert.equal(findEditorView(rendered.host).state.field(markdownFormattingEnabled), false);
    });
  } finally {
    await rendered.cleanup();
  }
});

test("a delayed stored-off preference never paints an enabled editor state", async () => {
  const preferenceRead = deferred();
  const rendered = await renderEditorApp({ markdownFormattingRead: preferenceRead.promise });

  try {
    const view = findEditorView(rendered.host);
    assert.equal(view.state.field(markdownFormattingEnabled), false);
    const formattingButton = rendered.host.querySelector('button[aria-label="Toggle markup formatting"]');
    assert.ok(formattingButton);
    assert.equal(formattingButton.getAttribute("aria-pressed"), "false");

    preferenceRead.resolve(false);
    await waitFor(() => {
      assert.equal(view.state.field(markdownFormattingEnabled), false);
      assert.equal(window.localStorage.getItem("bindars-markdown-formatting-enabled"), "false");
    });
  } finally {
    await rendered.cleanup();
  }
});

test("a valid local preference stays authoritative over a stale Tauri value", async () => {
  const rendered = await renderEditorApp({
    markdownFormattingLocal: false,
    markdownFormattingStored: true,
  });

  try {
    const view = findEditorView(rendered.host);
    assert.equal(view.state.field(markdownFormattingEnabled), false);
    await waitFor(() => {
      const formattingWrites = rendered.storeWrites
        .filter((write) => write.key === "markdown-formatting-enabled");
      assert.deepEqual(formattingWrites.map((write) => write.value), [false]);
    });
  } finally {
    await rendered.cleanup();
  }
});

test("a resolved default is seeded locally for the next synchronous mount", async () => {
  const first = await renderEditorApp();
  try {
    await waitFor(() => {
      assert.equal(window.localStorage.getItem("bindars-markdown-formatting-enabled"), "true");
    });
  } finally {
    await first.cleanup();
  }

  const delayedRead = deferred();
  const second = await renderEditorApp({
    markdownFormattingRead: delayedRead.promise,
    preserveMarkdownFormattingLocal: true,
  });
  try {
    assert.equal(findEditorView(second.host).state.field(markdownFormattingEnabled), true);
    delayedRead.resolve(false);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(findEditorView(second.host).state.field(markdownFormattingEnabled), true);
  } finally {
    await second.cleanup();
  }
});

test("a user toggle wins over a stale delayed formatting preference", async () => {
  const preferenceRead = deferred();
  const rendered = await renderEditorApp({ markdownFormattingRead: preferenceRead.promise });

  try {
    const view = findEditorView(rendered.host);
    const toggle = dispatchEditorKey(rendered.host, "m", { ctrlKey: true, altKey: true });
    assert.equal(toggle.defaultPrevented, true);
    assert.equal(view.state.field(markdownFormattingEnabled), false);

    preferenceRead.resolve(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(view.state.field(markdownFormattingEnabled), false);
    assert.equal(window.localStorage.getItem("bindars-markdown-formatting-enabled"), "false");
  } finally {
    await rendered.cleanup();
  }
});

test("rapid formatting toggles persist in order with the last value winning", async () => {
  const rendered = await renderEditorApp();

  try {
    const view = findEditorView(rendered.host);
    for (let index = 0; index < 5; index += 1) {
      dispatchEditorKey(rendered.host, "m", { ctrlKey: true, altKey: true });
    }
    assert.equal(view.state.field(markdownFormattingEnabled), false);

    await waitFor(() => {
      const values = rendered.storeWrites
        .filter((write) => write.key === "markdown-formatting-enabled")
        .map((write) => write.value);
      assert.deepEqual(values, [true, false, true, false, true, false]);
    });
  } finally {
    await rendered.cleanup();
  }
});

test("formatting preference read and write failures keep a usable session fallback", async () => {
  const originalWarn = console.warn;
  const warnings = [];
  let rendered = null;

  try {
    console.warn = (...args) => { warnings.push(args); };
    rendered = await renderEditorApp({
      markdownFormattingRead: Promise.reject(new Error("read failed")),
      markdownFormattingWriteError: new Error("write failed"),
    });
    const view = findEditorView(rendered.host);
    await waitFor(() => assert.equal(view.state.field(markdownFormattingEnabled), true));
    assert.equal(window.localStorage.getItem("bindars-markdown-formatting-enabled"), null);
    assert.deepEqual(rendered.storeWrites.filter(write => write.key === "markdown-formatting-enabled"), []);

    dispatchEditorKey(rendered.host, "m", { ctrlKey: true, altKey: true });
    assert.equal(view.state.field(markdownFormattingEnabled), false);
    assert.equal(window.localStorage.getItem("bindars-markdown-formatting-enabled"), "false");
    await waitFor(() => assert.ok(warnings.some(args => String(args[0]).includes('Failed to set "markdown-formatting-enabled"'))));
    assert.deepEqual(rendered.storeWrites.filter(write => write.key === "markdown-formatting-enabled").map(write => write.value), [false]);
  } finally {
    console.warn = originalWarn;
    if (rendered) await rendered.cleanup();
  }

  const restarted = await renderEditorApp({
    markdownFormattingStored: true,
    preserveMarkdownFormattingLocal: true,
  });
  try {
    assert.equal(findEditorView(restarted.host).state.field(markdownFormattingEnabled), false);
  } finally {
    await restarted.cleanup();
  }
});

test("App routes Ctrl+N through guarded New behavior without welcome publication", async () => {
  await installDom();
  ({ flushSync } = require("./_helpers/react.cjs"));
  ({ createRoot } = require("react-dom/client"));
  mockWindows("main");
  const welcomeReads = [];
  const writes = [];
  const nativeOpen = createNativeOpenIpc();
  mockIPC(nativeOpen.wrap((cmd, args = {}) => {
    switch (cmd) {
      case "initialize_annotation_storage":
        return { settingsReady: true, settingsError: null };
      case "load_annotations":
        return null;
      case "save_annotations":
        return null;
      case "get_setting":
        if (args.key === "recent-files") return { version: 1, files: [] };
        if (args.key === "hasSeenWelcome") { welcomeReads.push(args.key); return false; }
        return null;
      case "set_setting":
        return null;
      case "plugin:window|set_title":
        return null;
      case "create_draft_document":
        throw new Error("Draft creation unavailable for this manual guard test");
      case "check_copy_destination":
        return args.path;
      case "plugin:dialog|save":
        return "/tmp/Saved before New.md";
      case "write_markdown_file_if_unmodified": {
        writes.push(args);
        return {
          conflict: false,
          currentRevision: { mtimeMs: 2, size: args.content.length, contentHash: "saved" },
          canonicalPath: "/tmp/Saved before New.md",
          name: "Saved before New.md",
        };
      }
      case "is_draft_document":
        return false;
      case "delete_draft_document":
        throw new Error("Unexpected draft cleanup in an ordinary Save fixture");
      case "authorize_document_images":
        return null;
      default:
        throw new Error(`Unexpected IPC command: ${cmd}`);
    }
  }), { shouldMockEvents: true });

  const App = loadApp();
  const { ToastProvider } = require("../.tmp/workspace-tests/src/components/ToastProvider.js");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);

  try {
    flushSync(() => {
      root.render(React.createElement(ToastProvider, null, React.createElement(App)));
    });
    await waitFor(() => assert.ok(host.querySelector(".empty-state-content")));

    assert.equal(dispatchShortcut("n").defaultPrevented, true);
    await waitFor(() => assert.ok(host.querySelector(".cm-editor")));
    await waitFor(() => assert.equal(host.querySelector('[aria-label="Read mode"]')?.disabled, false));
    assert.deepEqual(welcomeReads, []);

    let view = findEditorView(host);
    assert.equal(view.state.sliceDoc(), "");
    assert.ok(document.activeElement === view.contentDOM);
    assert.match(host.textContent, /Untitled\.md/);
    assert.doesNotMatch(host.textContent, /Welcome fixture/);

    assert.equal(dispatchShortcut("e").defaultPrevented, true);
    await waitFor(() => assert.ok(!host.querySelector(".cm-editor")));
    withShortcutPlatform("MacIntel", () => dispatchShortcut("n", { metaKey: true, ctrlKey: false }));
    await waitFor(() => assert.ok(host.querySelector(".cm-editor")));
    await waitFor(() => assert.equal(host.querySelector('[aria-label="Read mode"]')?.disabled, false));

    view = updateEditor(host, "Direct save words");
    clickButton(host, "Save");
    await waitFor(() => assert.equal(writes.length, 1));
    assert.equal(findEditorView(host).state.sliceDoc(), "Direct save words");
    assert.ok(findEditorView(host) === view, "direct save should keep the edit session mounted");

    const cleanEditor = findEditorView(host);
    dispatchShortcut("n");
    await waitFor(() => assert.ok(findEditorView(host) !== cleanEditor));

    view = findEditorView(host);
    assert.ok(document.activeElement === view.contentDOM);
    updateEditor(host, "Keep these words");
    await waitForEditorPublication();
    assert.ok(host.querySelector('[aria-label="Not saved yet"]'));
    dispatchShortcut("n");
    const cancelDialog = await waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      assert.ok(dialog);
      return dialog;
    });
    assert.match(cancelDialog.textContent, /Save changes to/);

    dispatchWindowKey("Escape");
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.equal(findEditorView(host).state.sliceDoc(), "Keep these words");
    assert.ok(document.activeElement === findEditorView(host).contentDOM);

    dispatchShortcut("n");
    const discardDialog = await waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      assert.ok(dialog);
      return dialog;
    });
    clickButton(host, "Don't save", discardDialog);
    await waitFor(() => assert.equal(findEditorView(host).state.sliceDoc(), ""));
    assert.ok(document.activeElement === findEditorView(host).contentDOM);

    updateEditor(host, "Save these words");
    dispatchShortcut("n");
    const saveDialog = await waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      assert.ok(dialog);
      return dialog;
    });
    clickButton(host, "Save", saveDialog);
    await waitFor(() => assert.equal(findEditorView(host).state.sliceDoc(), ""));

    assert.equal(writes.length, 2);
    assert.equal(writes[0].content, "Direct save words");
    assert.equal(writes[1].content, "Save these words");
    assert.equal(writes[1].expectedRevision, null);
    assert.equal(writes[1].force, true);
    assert.ok(document.activeElement === findEditorView(host).contentDOM);
  } finally {
    await act(async () => {
      root.unmount();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    host.remove();
    clearMocks();
  }
});

test("App flushes pending CodeMirror content for exit, open, unload, and close guards", async () => {
  await installDom();
  ({ flushSync } = require("./_helpers/react.cjs"));
  ({ createRoot } = require("react-dom/client"));
  mockWindows("main");
  let saveDialogCount = 0;
  const nativeOpen = createNativeOpenIpc();
  mockIPC(nativeOpen.wrap((cmd, args = {}) => {
    switch (cmd) {
      case "initialize_annotation_storage":
        return { settingsReady: true, settingsError: null };
      case "load_annotations":
        return null;
      case "save_annotations":
        return null;
      case "get_setting":
        if (args.key === "recent-files") return { version: 1, files: [] };
        return null;
      case "set_setting":
      case "plugin:window|set_title":
        return null;
      case "create_draft_document":
        throw new Error("Draft creation unavailable for this manual guard test");
      case "plugin:dialog|save":
        saveDialogCount += 1;
        return null;
      case "is_draft_document":
        return false;
      case "delete_draft_document":
        throw new Error("Unexpected draft cleanup in an ordinary Save fixture");
      case "authorize_document_images":
        return null;
      default:
        throw new Error(`Unexpected IPC command: ${cmd}`);
    }
  }), { shouldMockEvents: true });

  const App = loadApp();
  const { ToastProvider } = require("../.tmp/workspace-tests/src/components/ToastProvider.js");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);

  try {
    flushSync(() => {
      root.render(React.createElement(ToastProvider, null, React.createElement(App)));
    });
    await waitFor(() => assert.ok(host.querySelector(".empty-state-content")));
    dispatchShortcut("n");
    await waitFor(() => assert.ok(host.querySelector(".cm-editor")));

    await waitFor(() => assert.equal(host.querySelector('[aria-label="Read mode"]')?.disabled, false));
    updateEditor(host, "Pending exit words");
    const beforeUnload = new window.Event("beforeunload", {
      bubbles: false,
      cancelable: true,
    });
    flushSync(() => window.dispatchEvent(beforeUnload));
    assert.equal(beforeUnload.defaultPrevented, true);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
    dispatchWindowKey("Escape");
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.equal(findEditorView(host).state.sliceDoc(), "Pending exit words");
    assert.ok(document.activeElement === findEditorView(host).contentDOM);

    const selectionView = findEditorView(host);
    selectionView.dispatch({ selection: { anchor: 0, head: 7 } });
    assert.equal(dispatchEditorKey(host, "Escape").defaultPrevented, true);
    await waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
    dispatchWindowKey("Escape");
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.ok(findEditorView(host) === selectionView);
    assert.equal(selectionView.state.selection.main.anchor, 0);
    assert.equal(selectionView.state.selection.main.head, 7);
    assert.ok(document.activeElement === selectionView.contentDOM);

    dispatchEditorKey(host, "o", { ctrlKey: true });
    await waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
    assert.equal(saveDialogCount, 0, "Open must not bypass the dirty guard");
    flushSync(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }));
    });
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));

    for (const [key, options] of [
      ["n", { ctrlKey: true, isComposing: true }],
      ["s", { ctrlKey: true, isComposing: true }],
      ["e", { ctrlKey: true, isComposing: true }],
      ["o", { ctrlKey: true, isComposing: true }],
      ["Escape", { isComposing: true }],
    ]) {
      const event = dispatchEditorKey(host, key, options);
      assert.equal(event.defaultPrevented, false);
    }
    assert.ok(!document.querySelector('[role="dialog"]'));
    assert.equal(saveDialogCount, 0);
    assert.equal(findEditorView(host).state.sliceDoc(), "Pending exit words");

    await act(async () => {
      await emit("tauri://close-requested");
    });
    await waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
    assert.equal(findEditorView(host).state.sliceDoc(), "Pending exit words");
  } finally {
    await act(async () => {
      root.unmount();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    host.remove();
    clearMocks();
  }
});

test("App save-as preserves typing and adopts the canonical path before the next save", async () => {
  await installDom();
  ({ flushSync } = require("./_helpers/react.cjs"));
  ({ createRoot } = require("react-dom/client"));
  mockWindows("main");
  const dialogs = [];
  const writes = [];
  const nativeOpen = createNativeOpenIpc();
  mockIPC(nativeOpen.wrap((cmd, args = {}) => {
    switch (cmd) {
      case "initialize_annotation_storage":
        return { settingsReady: true, settingsError: null };
      case "load_annotations":
        return null;
      case "save_annotations":
        return null;
      case "get_setting":
        if (args.key === "recent-files") return { version: 1, files: [] };
        return null;
      case "set_setting":
      case "plugin:window|set_title":
        return null;
      case "check_copy_destination":
        return args.path;
      case "plugin:dialog|save": {
        const operation = deferred();
        dialogs.push(operation);
        return operation.promise;
      }
      case "write_markdown_file_if_unmodified": {
        const operation = deferred();
        writes.push({ args, ...operation });
        return operation.promise;
      }
      case "create_draft_document":
        return successfulDraftWrite(args.content);
      case "is_draft_document":
        return false;
      case "delete_draft_document":
        throw new Error("Unexpected draft cleanup in an ordinary Save fixture");
      case "authorize_document_images":
        return null;
      default:
        throw new Error(`Unexpected IPC command: ${cmd}`);
    }
  }), { shouldMockEvents: true });

  const App = loadApp();
  const { ToastProvider } = require("../.tmp/workspace-tests/src/components/ToastProvider.js");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);

  try {
    flushSync(() => {
      root.render(React.createElement(ToastProvider, null, React.createElement(App)));
    });
    await waitFor(() => assert.ok(host.querySelector(".empty-state-content")));
    dispatchShortcut("n");
    await waitFor(() => assert.ok(host.querySelector(".cm-editor")));
    const view = findEditorView(host);

    updateEditor(host, "Before dialog");
    await waitForEditorPublication();
    dispatchShortcut("s");
    await waitFor(() => assert.equal(dialogs.length, 1));
    dispatchShortcut("s");
    assert.equal(dialogs.length, 1, "duplicate save must not open a second dialog");

    updateEditor(host, "While dialog waits");
    await act(async () => {
      dialogs[0].resolve("/tmp/Canonical draft.md");
      await Promise.resolve();
    });
    await waitFor(() => assert.equal(writes.length, 1));
    assert.equal(writes[0].args.content, "While dialog waits");

    updateEditor(host, "While write waits");
    await act(async () => {
      writes[0].resolve({
        conflict: false,
        currentRevision: { mtimeMs: 2, size: 18, contentHash: "saved" },
        canonicalPath: "/tmp/Canonical draft.md",
        name: "Canonical draft.md",
      });
      await Promise.resolve();
    });

    await waitFor(() => assert.match(host.textContent, /Canonical draft\.md/));
    assert.ok(findEditorView(host) === view);
    assert.equal(view.state.sliceDoc(), "While write waits");
    assert.ok(document.activeElement === view.contentDOM);

    updateEditor(host, "After canonical path adoption");
    dispatchShortcut("s");
    await waitFor(() => assert.equal(writes.length, 2));
    assert.equal(writes[1].args.path, "/tmp/Canonical draft.md");
    await act(async () => {
      writes[1].resolve({
        conflict: false,
        currentRevision: { mtimeMs: 3, size: writes[1].args.content.length, contentHash: "saved-again" },
        canonicalPath: "/tmp/Canonical draft.md",
        name: "Canonical draft.md",
      });
      await writes[1].promise;
    });
    assert.ok(findEditorView(host) === view);
  } finally {
    await act(async () => {
      root.unmount();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    host.remove();
    clearMocks();
  }
});

async function renderContinuityApp({
  requestedPath = "/tmp/continuity.md",
  canonicalPath = requestedPath,
  initialNativePath,
  initialContent = null,
  readySelector = "#second",
  restoreHeadingId,
  storedHighlights = [],
  annotationWrite = null,
  initialOpenOperation = null,
  initialSessionOperation = null,
  readingHintRead = null,
  bootstrapRead = null,
  sidebarRead = null,
  freshStorage = false,
  workspaceFiles = [],
  workspaceContent = null,
  storedReaderSettings = null,
  themeRead = null,
  settingsRead = null,
  recentStorage = null,
  sampleFlow = null,
  copyDestinationCheck = path => path,
  checkDraft = (args) => args.path === DRAFT_PATH,
} = {}) {
  await installDom();
  ({ flushSync } = require("./_helpers/react.cjs"));
  ({ createRoot } = require("react-dom/client"));
  window.localStorage.clear();

  mockWindows("main");
  let diskContent = initialContent ?? [
    "# First",
    "",
    "Opening words.",
    "",
    "## Second",
    "",
    "Closing words.",
  ].join("\n");
  let conflictNextWrite = false;
  let deferredOpen = initialOpenOperation;
  let deferredAnnotationLoad = null;
  let deferredOpenDialog = null;
  let deferredWrite = null;
  let deferredWatch = null;
  let deferredUnwatch = null;
  let watchError = null;
  let fileWriteError = null;
  let draftCreateError = null;
  let openDialogPath = null;
  let saveDialogPath = "/tmp/virtual-continuity.md";
  const annotationWrites = [];
  const operationLog = [];
  const openedPaths = [];
  const fileWrites = [];
  const draftCreates = [];
  const draftChecks = [];
  const draftDeletes = [];
  const saveDialogs = [];
  let windowCloseCount = 0;
  let windowDestroyCount = 0;
  let guardedExitCount = 0;
  let revisionNumber = 1;
  const nativeOpen = createNativeOpenIpc(initialNativePath === undefined
    ? (restoreHeadingId === undefined ? requestedPath : null)
    : initialNativePath);
  const ipc = nativeOpen.wrap((cmd, args = {}) => {
    switch (cmd) {
      case "initialize_annotation_storage":
        return bootstrapRead ?? { settingsReady: true, settingsError: null };
      case "load_annotations":
        if (deferredAnnotationLoad) {
          const operation = deferredAnnotationLoad;
          deferredAnnotationLoad = null;
          operation.args = args;
          return operation.promise;
        }
        return annotationWrites.findLast(write => write.path === args.path)?.annotations
          ?? (args.path === canonicalPath ? { highlights: storedHighlights, bookmarks: [], version: 2 } : null);
      case "save_annotations":
        annotationWrites.push(structuredClone(args));
        return annotationWrite ? annotationWrite(args) : null;
      case "get_setting":
        if (args.key === "reading-hint-dismissed" && readingHintRead) return readingHintRead;
        if (args.key === "sidebar-visible" && sidebarRead) return sidebarRead;
        if (sampleFlow) sampleFlow.reads.push(args.key);
        if (sampleFlow && args.key === "hasSeenWelcome") return sampleFlow.seen;
        if (recentStorage && args.key === "config-version") return recentStorage.version ?? 3;
        if (args.key === "recent-files") {
          if (!recentStorage) return { version: 1, files: [] };
          recentStorage.reads = (recentStorage.reads ?? 0) + 1;
          return recentStorage.read ? recentStorage.read() : structuredClone(recentStorage.value);
        }
        if (args.key === "theme" && themeRead) return themeRead;
        if (args.key === "reader-settings" && settingsRead) return settingsRead;
        if (args.key === "reader-settings" && storedReaderSettings) return storedReaderSettings;
        if (args.key === "workspace:root" && workspaceFiles.length) return "/tmp";
        if (args.key === `annotations:${canonicalPath}`) {
          return { highlights: storedHighlights, bookmarks: [], version: 2 };
        }
        if (args.key === "session" && initialSessionOperation) {
          initialSessionOperation.args = args;
          return initialSessionOperation.promise;
        }
        if (args.key === "session" && restoreHeadingId !== undefined) {
          return { filePath: requestedPath, headingId: restoreHeadingId };
        }
        return null;
      case "list_workspace_markdown_files":
        return { files: workspaceFiles, skippedCount: 0, limitHit: false };
      case "read_markdown_file":
        return workspaceContent ?? `# ${workspaceFiles.find((file) => file.path === args.path).name}`;
      case "set_setting":
        if (recentStorage) {
          recentStorage.writes.push(structuredClone(args));
          if (args.key === "recent-files") {
            if (recentStorage.writeError) throw recentStorage.writeError;
            recentStorage.value = structuredClone(args.value);
            recentStorage.durable = structuredClone(recentStorage.value);
          }
        }
        return null;
      case "plugin:window|set_title":
        return null;
      case "plugin:window|close":
        windowCloseCount += 1;
        return null;
      case "plugin:window|destroy":
        // The Tauri API destroys the window when a close request goes
        // unprevented; count it so tests can catch a close-guard escape.
        windowDestroyCount += 1;
        return null;
      case "exit_after_guarded_quit":
        guardedExitCount += 1;
        return null;
      case "plugin:dialog|open":
        if (deferredOpenDialog) {
          const operation = deferredOpenDialog;
          deferredOpenDialog = null;
          operation.args = args;
          return operation.promise;
        }
        return openDialogPath;
      case "unwatch_file":
        if (deferredUnwatch) {
          const operation = deferredUnwatch;
          deferredUnwatch = null;
          operationLog.push("unwatch");
          return operation.promise;
        }
        return null;
      case "watch_file":
        operationLog.push("watch");
        if (watchError) {
          const error = watchError;
          watchError = null;
          throw error;
        }
        if (deferredWatch) {
          const operation = deferredWatch;
          deferredWatch = null;
          return operation.promise;
        }
        return null;
      case "open_markdown_file":
        operationLog.push("open");
        openedPaths.push(args.path);
        if (deferredOpen) {
          const operation = deferredOpen;
          deferredOpen = null;
          operation.args = args;
          return operation.promise;
        }
        return {
          canonicalPath: args.path === requestedPath ? canonicalPath : args.path,
          name: (args.path === requestedPath ? canonicalPath : args.path).split("/").at(-1),
          content: diskContent,
          revision: { mtimeMs: revisionNumber, size: diskContent.length, contentHash: `r${revisionNumber}` },
        };
      case "create_draft_document":
        draftCreates.push(args);
        if (draftCreateError) {
          const error = draftCreateError;
          draftCreateError = null;
          throw error;
        }
        return successfulDraftWrite(args.content);
      case "is_draft_document":
        draftChecks.push(args.path);
        return checkDraft(args);
      case "delete_draft_document":
        draftDeletes.push(args);
        assert.equal(args.path, DRAFT_PATH, "only Drafts-folder files can be deleted");
        return args.path !== args.savedPath ? "removed" : "nothing-to-remove";
      case "write_markdown_file_if_unmodified":
        fileWrites.push(args);
        if (fileWriteError) {
          const error = fileWriteError;
          fileWriteError = null;
          throw error;
        }
        if (deferredWrite) {
          const operation = deferredWrite;
          deferredWrite = null;
          operation.args = args;
          return operation.promise;
        }
        if (conflictNextWrite) {
          conflictNextWrite = false;
          return {
            conflict: true,
            canonicalPath: args.path,
            name: args.path.split("/").at(-1),
            currentRevision: { mtimeMs: ++revisionNumber, size: diskContent.length, contentHash: `r${revisionNumber}` },
          };
        }
        diskContent = args.content;
        return {
          conflict: false,
          canonicalPath: args.path,
          name: args.path.split("/").at(-1),
          currentRevision: { mtimeMs: ++revisionNumber, size: diskContent.length, contentHash: `r${revisionNumber}` },
        };
      case "plugin:path|resolve_directory":
        if (sampleFlow) {
          sampleFlow.directories.push(args.directory);
          if (sampleFlow.directory) return sampleFlow.directory(args.directory);
        }
        return args.directory === 6 ? '/tmp/Documents' : '/tmp/Home';
      case "check_copy_destination":
        return copyDestinationCheck(args.path);
      case "plugin:dialog|save":
        saveDialogs.push(args);
        if (sampleFlow) {
          sampleFlow.dialogs.push(args);
          return sampleFlow.dialog ? sampleFlow.dialog(args) : saveDialogPath;
        }
        return saveDialogPath;
      case "export_markdown_file":
        if (!sampleFlow) throw new Error('Unexpected sample export');
        sampleFlow.exports.push(args);
        if (sampleFlow.write) return sampleFlow.write(args);
        diskContent = args.content;
        return null;
      case "authorize_document_images":
        return null;
      default:
        throw new Error(`Unexpected IPC command: ${cmd}`);
    }
  });

  if (freshStorage) {
    for (const key of Object.keys(require.cache)) {
      if (key.includes("/.tmp/workspace-tests/src/")) delete require.cache[key];
    }
  }
  if (recentStorage) {
    for (const name of ['App', 'hooks/useRecentFiles', 'lib/recent-files']) {
      delete require.cache[require.resolve(`../.tmp/workspace-tests/src/${name}.js`)];
    }
  }
  const view = createAppView({ ipc });
  const { host } = view;
  const scrolledIds = [];
  let firstEditorLineVisible = false;
  const originalScrollIntoView = window.HTMLElement.prototype.scrollIntoView;
  const originalGetBoundingClientRect = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {
    if (this.id) scrolledIds.push(this.id);
  };
  window.HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (
      firstEditorLineVisible
      && (this.classList?.contains("cm-editor")
        || this.classList?.contains("cm-scroller")
        || this.classList?.contains("cm-content"))
    ) {
      return {
        x: 0, y: 50, top: 50, bottom: 450, left: 0, right: 800,
        width: 800, height: 400, toJSON() {},
      };
    }
    if (firstEditorLineVisible && this.classList?.contains("cm-line")) {
      const top = 100;
      return {
        x: 0, y: top, top, bottom: top + 20, left: 0, right: 300,
        width: 300, height: 20, toJSON() {},
      };
    }
    const sourceLine = Number.parseInt(this.dataset?.bindarsSourceLine ?? "", 10);
    const main = host.querySelector("main");
    if (Number.isInteger(sourceLine) && main) {
      const top = 50 + sourceLine * 100 - main.scrollTop;
      return {
        x: 0, y: top, top, bottom: top + 30, left: 0, right: 300,
        width: 300, height: 30, toJSON() {},
      };
    }
    return originalGetBoundingClientRect.call(this);
  };

  function positionReaderAtFirst() {
    const main = host.querySelector("main");
    Object.defineProperties(main, {
      scrollTop: { value: 0, writable: true, configurable: true },
      clientHeight: { value: 400, configurable: true },
      scrollHeight: { value: 2000, configurable: true },
    });
    main.getBoundingClientRect = () => ({ top: 50, bottom: 450, height: 400, left: 0, right: 800, width: 800, x: 0, y: 50, toJSON() {} });
  }

  view.render();
  if (readySelector) {
    await waitFor(() => assert.ok(host.querySelector(readySelector)));
    positionReaderAtFirst();
  }

  return {
    host,
    annotationWrites,
    scrolledIds,
    positionReaderAtFirst,
    showFirstEditorLine() { firstEditorLineVisible = true; },
    readerScrollTop: () => host.querySelector("main").scrollTop,
    diskContent: () => diskContent,
    conflictNextWrite() { conflictNextWrite = true; },
    deferNextOpen(operation) { deferredOpen = operation; },
    deferNextAnnotationLoad(operation) { deferredAnnotationLoad = operation; },
    deferNextOpenDialog(operation) { deferredOpenDialog = operation; },
    deferNextWrite(operation) { deferredWrite = operation; },
    deferNextWatch(operation) { deferredWatch = operation; },
    deferNextUnwatch(operation) { deferredUnwatch = operation; },
    failNextWatch(error) { watchError = error; },
    setOpenDialogPath(path) { openDialogPath = path; },
    setSaveDialogPath(path) { saveDialogPath = path; },
    failNextFileWrite(error) { fileWriteError = error; },
    failNextDraftCreate(error) { draftCreateError = error; },
    setPendingNativeOpenPath(path) { nativeOpen.setPendingPath(path); },
    clearOperationLog() { operationLog.length = 0; },
    operationLog: () => [...operationLog],
    openedPaths: () => [...openedPaths],
    clearOpenedPaths() { openedPaths.length = 0; },
    fileWrites: () => [...fileWrites],
    draftCreates: () => [...draftCreates],
    draftChecks: () => [...draftChecks],
    draftDeletes: () => [...draftDeletes],
    saveDialogs: () => [...saveDialogs],
    windowCloseCount: () => windowCloseCount,
    windowDestroyCount: () => windowDestroyCount,
    guardedExitCount: () => guardedExitCount,
    setDiskContent(content) { diskContent = content; },
    openResult(content = diskContent, revision = revisionNumber) {
      return {
        canonicalPath,
        name: canonicalPath.split("/").at(-1),
        content,
        revision: {
          mtimeMs: revision,
          size: content.length,
          contentHash: `r${revision}`,
        },
      };
    },
    revision: () => revisionNumber,
    async cleanup() {
      window.HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
      window.HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
      await view.cleanup();
      clearMocks();
    },
  };
}

test("read-only Fountain document offers Save As and preserves its file type", async () => {
  const rendered = await renderContinuityApp({
    requestedPath: "/tmp/continuity.fountain",
    initialContent: "INT. ORIGINAL ROOM - DAY\n\nALICE\nOriginal words.",
    readySelector: ".fountain-scene-heading",
  });

  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const editedContent = "INT. WRITABLE ROOM - DAY\n\nALICE\nEdited read-only words.";
    updateEditor(rendered.host, editedContent);
    await waitForEditorPublication();
    const originalDiskContent = rendered.diskContent();

    rendered.failNextFileWrite({
      category: "readOnly",
      operation: "saveDocument",
      message: "This file is read-only and was not changed.",
      detail: "/tmp/continuity.fountain has mode 0444",
    });
    clickButton(rendered.host, "Save");

    await waitFor(() => {
      assert.match(rendered.host.textContent, /read-only and was not changed/);
      assert.equal(rendered.fileWrites().length, 1);
    });
    assert.equal(rendered.diskContent(), originalDiskContent);

    rendered.setSaveDialogPath("/tmp/Writable Copy.fountain");
    clickButton(rendered.host, "Save As…");

    await waitFor(() => {
      assert.equal(rendered.fileWrites().length, 2);
      assert.match(rendered.host.textContent, /Writable Copy\.fountain/);
    });
    assert.equal(rendered.fileWrites()[0].path, "/tmp/continuity.fountain");
    assert.equal(rendered.fileWrites()[1].path, "/tmp/Writable Copy.fountain");
    assert.equal(rendered.fileWrites()[1].force, true);
    assert.equal(rendered.fileWrites()[1].expectedRevision, null);
    assert.equal(rendered.diskContent(), editedContent);
    assert.doesNotMatch(rendered.host.textContent, /bindars-error|mode 0444/);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".fountain-scene-heading")));
  } finally {
    await rendered.cleanup();
  }
});

test("Read mode retains the save guard after reader settings close", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const words = "These current unsaved edits must survive.";
    updateEditor(rendered.host, words);
    const trigger = rendered.host.querySelector('[aria-label="Reader settings"]');
    flushSync(() => trigger.click());
    flushSync(() => rendered.host.querySelector('[aria-label="Close reader settings"]').click());
    rendered.failNextFileWrite(new Error("Synthetic save failure"));
    clickButton(rendered.host, "Read");
    await waitFor(() => assert.match(document.querySelector('[aria-modal="true"]').textContent, /Save changes to/));
    dispatchWindowKey("Escape");
    await waitFor(() => assert.ok(!document.querySelector('[aria-modal="true"]')));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), words);
    assert.notEqual(rendered.diskContent(), words);
    assert.equal(rendered.fileWrites().length, 1, "only the failed guarded save was attempted");
  } finally { await rendered.cleanup(); }
});

test("read-only Markdown document offers Save As and adopts the writable copy", async () => {
  const rendered = await renderContinuityApp();

  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, "Edited read-only words");
    await waitForEditorPublication();
    const originalDiskContent = rendered.diskContent();

    rendered.failNextFileWrite({
      category: "readOnly",
      operation: "saveDocument",
      message: "This file is read-only and was not changed.",
      detail: "/tmp/continuity.md has mode 0444",
    });
    clickButton(rendered.host, "Save");

    await waitFor(() => {
      assert.match(rendered.host.textContent, /read-only and was not changed/);
      assert.equal(rendered.fileWrites().length, 1);
    });
    assert.equal(rendered.diskContent(), originalDiskContent);

    rendered.setSaveDialogPath("/tmp/Writable Copy.md");
    clickButton(rendered.host, "Save As…");

    await waitFor(() => {
      assert.equal(rendered.fileWrites().length, 2);
      assert.match(rendered.host.textContent, /Writable Copy\.md/);
    });
    assert.equal(rendered.fileWrites()[0].path, "/tmp/continuity.md");
    assert.equal(rendered.fileWrites()[1].path, "/tmp/Writable Copy.md");
    assert.equal(rendered.fileWrites()[1].force, true);
    assert.equal(rendered.fileWrites()[1].expectedRevision, null);
    assert.equal(rendered.diskContent(), "Edited read-only words");
    assert.doesNotMatch(rendered.host.textContent, /bindars-error|mode 0444/);
  } finally {
    await rendered.cleanup();
  }
});

// All documents, IPC, and print invocations in these regressions are in memory.
async function renderPrintApp(t, options) {
  const preparation = require("../.tmp/workspace-tests/src/lib/print-export.js");
  const pending = [];
  t.mock.method(preparation, "preparePrintDocument", ({ root }) => {
    const operation = deferred();
    pending.push({ ...operation, root });
    return operation.promise;
  });
  const rendered = await renderContinuityApp(options);
  const originalPrint = window.print;
  const print = t.mock.fn(() => {});
  window.print = print;
  t.after(async () => {
    if (rendered.host.isConnected) await rendered.cleanup();
    window.print = originalPrint;
  });
  return { ...rendered, pending, print };
}

test("print admits one preparation and restores the reader after the dialog", async (t) => {
  const view = await renderPrintApp(t);
  view.print.mock.mockImplementation(() => window.dispatchEvent(new window.Event("beforeprint")));
  await act(async () => {
    dispatchShortcut("p");
    dispatchShortcut("p");
  });
  assert.equal(view.pending.length, 1);
  assert.match(view.host.querySelector(".print-status").textContent, /Preparing print/);
  assert.ok(view.host.querySelector(".markdown-body"));
  assert.equal(view.print.mock.callCount(), 0);

  await act(async () => view.pending[0].resolve());
  assert.equal(view.print.mock.callCount(), 1);
  assert.match(view.host.querySelector(".print-status").textContent, /Print dialog requested/);
  await act(async () => {
    dispatchShortcut("p");
    window.dispatchEvent(new window.Event("afterprint"));
  });
  assert.equal(view.pending.length, 1);
  assert.equal(document.body.hasAttribute("data-printing"), false);
  assert.ok(view.host.querySelector(".print-status") === null);
  assert.ok(view.host.querySelector('[aria-label="Export options"]'));
  assert.equal(view.diskContent(), "# First\n\nOpening words.\n\n## Second\n\nClosing words.");
});

test("a browser-initiated print supersedes pending preparation without a second invocation", async (t) => {
  const view = await renderPrintApp(t);
  await act(async () => dispatchShortcut("p"));
  await act(async () => window.dispatchEvent(new window.Event("beforeprint")));
  await act(async () => view.pending[0].resolve());
  assert.equal(view.print.mock.callCount(), 0);
  await act(async () => window.dispatchEvent(new window.Event("afterprint")));
  assert.equal(document.body.hasAttribute("data-printing"), false);
});

for (const change of ["document", "content", "editor", "unmount"]) {
  test(`pending print cannot continue after a ${change} change`, async (t) => {
    const view = await renderPrintApp(t);
    await act(async () => dispatchShortcut("p"));
    if (change === "document" || change === "content") {
      view.setDiskContent("# Replacement document");
      view.setPendingNativeOpenPath(change === "document" ? "/tmp/replacement.md" : "/tmp/continuity.md");
      await act(async () => emit("bindars://native-open-available"));
      await waitFor(() => assert.ok(view.host.querySelector("#replacement-document")));
    } else if (change === "editor") {
      await act(async () => dispatchShortcut("e"));
      await waitFor(() => assert.ok(view.host.querySelector(".cm-editor")));
    } else {
      await view.cleanup();
    }
    await act(async () => view.pending[0].resolve());
    assert.equal(view.print.mock.callCount(), 0);
    assert.equal(document.body.hasAttribute("data-printing"), false);
  });
}

for (const completion of ["resolve", "reject"]) {
  test(`canceled print's late ${completion} cannot invoke print or clear a newer session`, async (t) => {
    const view = await renderPrintApp(t);
    await act(async () => dispatchShortcut("p"));
    await act(async () => clickButton(view.host, "Cancel", view.host.querySelector(".print-status")));
    assert.ok(document.activeElement === view.host.querySelector("main"));
    assert.equal(document.body.hasAttribute("data-printing"), false);
    await act(async () => dispatchShortcut("p"));
    assert.equal(view.pending.length, 2);
    await act(async () => view.pending[0][completion](new Error("Old preparation failed")));
    assert.equal(view.print.mock.callCount(), 0);
    assert.equal(document.body.hasAttribute("data-printing"), true);
    assert.doesNotMatch(view.host.textContent, /Couldn't print document/);
    await act(async () => view.pending[1].resolve());
    assert.equal(view.print.mock.callCount(), 1);
  });
}

for (const failure of ["preparation", "native invocation"]) {
  test(`print ${failure} failure is announced, restores the reader, and permits retry`, async (t) => {
    const view = await renderPrintApp(t);
    if (failure === "native invocation") {
      // Matches macOS Tauri's promise-returning window.print bridge.
      view.print.mock.mockImplementation(() => {
        window.dispatchEvent(new window.Event("beforeprint"));
        return Promise.reject(new Error("Print IPC rejected"));
      });
    }
    await act(async () => dispatchShortcut("p"));
    await act(async () => {
      if (failure === "preparation") view.pending[0].reject(new Error("Preparation failed"));
      else view.pending[0].resolve();
    });
    assert.equal(document.body.hasAttribute("data-printing"), false);
    assert.ok(view.host.querySelector('[aria-label="Export options"]'));
    assert.match(view.host.textContent, /Couldn't print document/);
    view.print.mock.mockImplementation(() => {});
    await act(async () => dispatchShortcut("p"));
    await act(async () => view.pending[1].resolve());
    assert.equal(view.print.mock.callCount(), failure === "preparation" ? 1 : 2);
  });
}

test("print fallback invalidates preparation so a late completion cannot print", async (t) => {
  const preparation = require("../.tmp/workspace-tests/src/lib/print-export.js");
  let timeoutCleanup;
  t.mock.method(preparation, "createPrintCleanupController", (cleanup) => {
    timeoutCleanup = cleanup;
    return { arm() {}, disarm() {} };
  });
  const view = await renderPrintApp(t);
  await act(async () => dispatchShortcut("p"));
  await act(async () => timeoutCleanup());
  await act(async () => view.pending[0].resolve());
  assert.equal(view.print.mock.callCount(), 0);
  assert.equal(document.body.hasAttribute("data-printing"), false);
});

test("obsolete print settings do not affect Markdown or Fountain printing", async (t) => {
  const view = await renderPrintApp(t, {
    storedReaderSettings: { printWithTheme: true, printLayout: "book" },
  });
  for (const path of ["/tmp/continuity.md", "/tmp/screenplay.fountain"]) {
    if (path.endsWith(".fountain")) {
      view.setDiskContent("Title: Script\n\nINT. ROOM - DAY\n\nA quiet room.");
      view.setPendingNativeOpenPath(path);
      await act(async () => emit("bindars://native-open-available"));
      await waitFor(() => assert.ok(view.host.querySelector(".fountain-body")));
    }
    await act(async () => dispatchShortcut("p"));
    assert.equal(document.body.getAttribute("data-printing"), "true");
    assert.equal(document.body.hasAttribute("data-print-themed"), false);
    assert.equal(document.body.hasAttribute("data-print-layout"), false);
    await act(async () => view.pending.at(-1).resolve());
    await act(async () => window.dispatchEvent(new window.Event("afterprint")));
  }
  assert.equal(view.print.mock.callCount(), 2);
});

test("oversized Markdown keeps exact editing and print available without entering presentation", async () => {
  await installDom();
  const { DOCUMENT_COMPLEXITY_MESSAGE, DOCUMENT_COMPLEXITY_POLICY } = require(
    "../.tmp/workspace-tests/src/lib/document-complexity.js"
  );
  const slideParser = require("../.tmp/workspace-tests/src/lib/slide-parser.js");
  const originalParseSlides = slideParser.parseSlides;
  const originalPrint = window.print;
  let slideParseCount = 0;
  let printCount = 0;
  slideParser.parseSlides = (...args) => {
    slideParseCount += 1;
    return originalParseSlides(...args);
  };
  window.print = () => {
    printCount += 1;
  };

  const sourceLimit = DOCUMENT_COMPLEXITY_POLICY.markdown.maxSourceCodeUnits;
  const initialContent = whitespaceSeparatedAscii(sourceLimit + 1);
  assert.equal(initialContent.length, 1_048_577, "fixture must pin the production boundary independently");
  const rendered = await renderContinuityApp({
    initialContent,
    readySelector: '[role="alert"]',
  });

  try {
    const notice = rendered.host.querySelector('main [role="alert"]');
    assert.ok(notice);
    assert.match(notice.textContent, /Document too large or complex/);
    assert.ok(notice.textContent.includes(DOCUMENT_COMPLEXITY_MESSAGE));
    assert.doesNotMatch(rendered.host.textContent, /Opening file/);

    dispatchWindowKey("F5");
    assert.equal(slideParseCount, 0);
    assert.ok(!rendered.host.querySelector(".presentation-overlay"));

    dispatchShortcut("p");
    await waitFor(() => assert.equal(printCount, 1));
    assert.ok(rendered.host.querySelector('main [role="alert"]'));
    flushSync(() => window.dispatchEvent(new window.Event("afterprint")));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), initialContent);
  } finally {
    slideParser.parseSlides = originalParseSlides;
    window.print = originalPrint;
    await rendered.cleanup();
  }
});

test("deeply nested Markdown containers are rejected before the renderer grows them", async () => {
  await installDom();
  const {
    DOCUMENT_COMPLEXITY_MESSAGE,
    DOCUMENT_COMPLEXITY_POLICY,
    MARKDOWN_MAX_CONTAINER_DEPTH,
  } = require("../.tmp/workspace-tests/src/lib/document-complexity.js");
  const slideParser = require("../.tmp/workspace-tests/src/lib/slide-parser.js");
  const originalParseSlides = slideParser.parseSlides;
  const originalPrint = window.print;
  let slideParseCount = 0;
  let printCount = 0;
  slideParser.parseSlides = (...args) => {
    slideParseCount += 1;
    return originalParseSlides(...args);
  };
  window.print = () => {
    printCount += 1;
  };

  // About 130 structural units: far below the unit ceiling, so only the new
  // container-depth limit rejects this document before ReactMarkdown can
  // recurse into it.
  const initialContent = `${"> ".repeat(MARKDOWN_MAX_CONTAINER_DEPTH + 1)}deep`;
  assert.ok(
    MARKDOWN_MAX_CONTAINER_DEPTH * 2 + 4 < DOCUMENT_COMPLEXITY_POLICY.markdown.maxUnits,
    "fixture must stay far below the structural-unit ceiling",
  );
  const rendered = await renderContinuityApp({
    initialContent,
    readySelector: '[role="alert"]',
  });

  try {
    const notice = rendered.host.querySelector('main [role="alert"]');
    assert.ok(notice);
    assert.match(notice.textContent, /Document too large or complex/);
    assert.ok(notice.textContent.includes(DOCUMENT_COMPLEXITY_MESSAGE));
    assert.doesNotMatch(rendered.host.textContent, /Opening file/);
    assert.ok(!rendered.host.querySelector("blockquote"), "no nested structure was rendered");

    dispatchWindowKey("F5");
    assert.equal(slideParseCount, 0);
    assert.ok(!rendered.host.querySelector(".presentation-overlay"));

    dispatchShortcut("p");
    await waitFor(() => assert.equal(printCount, 1));
    assert.ok(rendered.host.querySelector('main [role="alert"]'));
    flushSync(() => window.dispatchEvent(new window.Event("afterprint")));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), initialContent);
  } finally {
    slideParser.parseSlides = originalParseSlides;
    window.print = originalPrint;
    await rendered.cleanup();
  }
});

test("deeply nested inline Markdown is rejected before recursive rendering", async () => {
  await installDom();
  const {
    DOCUMENT_COMPLEXITY_MESSAGE,
    DOCUMENT_COMPLEXITY_POLICY,
    MARKDOWN_MAX_INLINE_NESTING,
  } = require("../.tmp/workspace-tests/src/lib/document-complexity.js");
  const slideParser = require("../.tmp/workspace-tests/src/lib/slide-parser.js");
  const originalParseSlides = slideParser.parseSlides;
  let slideParseCount = 0;
  slideParser.parseSlides = (...args) => {
    slideParseCount += 1;
    return originalParseSlides(...args);
  };

  let initialContent = "x";
  for (let index = 0; index <= MARKDOWN_MAX_INLINE_NESTING; index += 1) {
    initialContent = `*a ${initialContent} b*`;
  }
  assert.ok(
    MARKDOWN_MAX_INLINE_NESTING * 2 + 4 < DOCUMENT_COMPLEXITY_POLICY.markdown.maxUnits,
    "fixture must stay far below the structural-unit ceiling",
  );
  const rendered = await renderContinuityApp({
    initialContent,
    readySelector: '[role="alert"]',
  });

  try {
    const notice = rendered.host.querySelector('main [role="alert"]');
    assert.ok(notice);
    assert.ok(notice.textContent.includes(DOCUMENT_COMPLEXITY_MESSAGE));
    assert.doesNotMatch(rendered.host.textContent, /Opening file/);
    assert.ok(!rendered.host.querySelector("em"), "no nested inline structure was rendered");

    dispatchWindowKey("F5");
    assert.equal(slideParseCount, 0);
    assert.ok(!rendered.host.querySelector(".presentation-overlay"));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), initialContent);
  } finally {
    slideParser.parseSlides = originalParseSlides;
    await rendered.cleanup();
  }
});

test("mixed-delimiter inline nesting is rejected before the renderer grows a recursive tree", async () => {
  await installDom();
  const {
    DOCUMENT_COMPLEXITY_MESSAGE,
    DOCUMENT_COMPLEXITY_POLICY,
    MARKDOWN_MAX_INLINE_NESTING,
  } = require("../.tmp/workspace-tests/src/lib/document-complexity.js");
  const slideParser = require("../.tmp/workspace-tests/src/lib/slide-parser.js");
  const originalParseSlides = slideParser.parseSlides;
  const originalPrint = window.print;
  let slideParseCount = 0;
  let printCount = 0;
  slideParser.parseSlides = (...args) => {
    slideParseCount += 1;
    return originalParseSlides(...args);
  };
  window.print = () => {
    printCount += 1;
  };

  // `*`, `_`, and `~` share one ceiling, and an inert `~` run between the
  // openers must not release any of them: this is the shape that reached
  // `RangeError: Maximum call stack size exceeded` before the fix.
  const markers = ["*", "_", "~"];
  let initialContent = "x~ ";
  for (let index = 0; index <= MARKDOWN_MAX_INLINE_NESTING; index += 1) {
    initialContent = `${markers[index % markers.length]}a ${initialContent} b${markers[index % markers.length]}`;
  }
  assert.ok(
    initialContent.length < DOCUMENT_COMPLEXITY_POLICY.markdown.maxUnits,
    "fixture must stay far below the structural-unit ceiling",
  );
  const rendered = await renderContinuityApp({
    initialContent,
    readySelector: '[role="alert"]',
  });

  try {
    const notice = rendered.host.querySelector('main [role="alert"]');
    assert.ok(notice);
    assert.match(notice.textContent, /Document too large or complex/);
    assert.ok(notice.textContent.includes(DOCUMENT_COMPLEXITY_MESSAGE));
    assert.doesNotMatch(rendered.host.textContent, /Opening file/);
    assert.ok(!rendered.host.querySelector("em"), "no nested emphasis was rendered");
    assert.ok(!rendered.host.querySelector("del"), "no nested strikethrough was rendered");

    dispatchWindowKey("F5");
    assert.equal(slideParseCount, 0);
    assert.ok(!rendered.host.querySelector(".presentation-overlay"));

    dispatchShortcut("p");
    await waitFor(() => assert.equal(printCount, 1));
    assert.ok(rendered.host.querySelector('main [role="alert"]'));
    flushSync(() => window.dispatchEvent(new window.Event("afterprint")));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), initialContent);
  } finally {
    slideParser.parseSlides = originalParseSlides;
    window.print = originalPrint;
    await rendered.cleanup();
  }
});

test("overly complex Fountain documents get the same rejection notice while editing stays available", async () => {
  await installDom();
  const { DOCUMENT_COMPLEXITY_MESSAGE, DOCUMENT_COMPLEXITY_POLICY } = require(
    "../.tmp/workspace-tests/src/lib/document-complexity.js"
  );

  const initialContent = `a${"*".repeat(DOCUMENT_COMPLEXITY_POLICY.fountain.maxUnits)}`;
  const rendered = await renderContinuityApp({
    requestedPath: "/tmp/continuity.fountain",
    initialContent,
    readySelector: '[role="alert"]',
  });

  try {
    const notice = rendered.host.querySelector('main [role="alert"]');
    assert.ok(notice);
    assert.match(notice.textContent, /Document too large or complex/);
    assert.ok(notice.textContent.includes(DOCUMENT_COMPLEXITY_MESSAGE));
    assert.doesNotMatch(rendered.host.textContent, /Opening file/);
    assert.ok(!rendered.host.querySelector(".fountain-scene-heading"));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), initialContent);
  } finally {
    await rendered.cleanup();
  }
});

test("Fountain parser exceptions show a notice while editing stays available", async () => {
  await installDom();
  const fountain = require("../.tmp/workspace-tests/src/lib/fountain.js");
  const { FOUNTAIN_PARSE_FAILED_MESSAGE } = require(
    "../.tmp/workspace-tests/src/lib/document-processing.js"
  );

  const initialContent = "INT. ROOM - DAY\n\nBOB\nHi.";
  const originalParse = fountain.parseFountain;
  fountain.parseFountain = (text, ...rest) => {
    if (text === initialContent) throw new TypeError("synthetic parser failure");
    return originalParse(text, ...rest);
  };

  let rendered = null;
  try {
    rendered = await renderContinuityApp({
      requestedPath: "/tmp/continuity.fountain",
      initialContent,
      readySelector: '[role="alert"]',
    });
    const notice = rendered.host.querySelector('main [role="alert"]');
    assert.ok(notice);
    assert.match(notice.textContent, /Screenplay could not be displayed/);
    assert.ok(notice.textContent.includes(`${FOUNTAIN_PARSE_FAILED_MESSAGE} (synthetic parser failure)`));
    assert.ok(!rendered.host.querySelector(".fountain-scene-heading"));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), initialContent);
  } finally {
    fountain.parseFountain = originalParse;
    if (rendered) await rendered.cleanup();
  }
});

test("Ctrl+S remains global while the CodeMirror search panel owns focus", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const savedWords = `${rendered.diskContent()}\n\nSaved from search.`;
    updateEditor(rendered.host, savedWords);
    dispatchEditorKey(rendered.host, "f", { ctrlKey: true });
    const searchField = rendered.host.querySelector('input[name="search"]');
    assert.ok(searchField);
    searchField.focus();

    const saveEvent = dispatchElementKey(searchField, "s", { ctrlKey: true });

    assert.equal(saveEvent.defaultPrevented, true);
    await waitFor(() => assert.equal(rendered.diskContent(), savedWords));
    assert.ok(rendered.host.querySelector(".cm-panel"));
    assert.ok(rendered.host.querySelector(".cm-editor"));
  } finally {
    await rendered.cleanup();
  }
});

test("an idle autosave conflict warns quietly and waits for manual save to open one dialog", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    rendered.conflictNextWrite();
    updateEditor(rendered.host, `${rendered.diskContent()}\n\nConflicting local words.`);
    await waitForEditorPublication();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_700));
    });

    const warning = await waitFor(() => {
      const candidate = rendered.host.querySelector('[aria-label^="Save warning:"]');
      assert.ok(candidate);
      return candidate;
    });
    assert.match(warning.getAttribute("aria-label"), /file changed outside Bindars/i);
    assert.equal(rendered.fileWrites().length, 1);
    assert.ok(!document.querySelector('[role="dialog"]'));

    dispatchShortcut("s");
    const dialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      assert.match(candidate.textContent, /changed outside Bindars/);
      return candidate;
    });
    assert.ok(dialog);
    assert.equal(rendered.fileWrites().length, 1);
  } finally {
    await rendered.cleanup();
  }
});

test("an unresolved conflict stays dirty after Undo and cannot report a false save", async () => {
  const rendered = await renderContinuityApp();
  try {
    const baseline = rendered.diskContent();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const view = updateEditor(rendered.host, `${baseline}\n\nLocal conflicting words.`);
    await waitForEditorPublication();

    rendered.conflictNextWrite();
    dispatchShortcut("s");
    const firstDialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      assert.match(candidate.textContent, /changed outside Bindars/);
      return candidate;
    });
    clickButton(rendered.host, "Cancel", firstDialog);
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));

    flushSync(() => assert.equal(undo(view), true));
    await waitForEditorPublication();
    assert.equal(view.state.sliceDoc(), baseline);
    const saveButton = Array.from(rendered.host.querySelectorAll("button"))
      .find((candidate) => candidate.textContent.trim() === "Save");
    assert.ok(saveButton);
    assert.equal(saveButton.disabled, false);
    assert.ok(rendered.host.querySelector('[aria-label^="Save warning:"]'));

    const writeCount = rendered.fileWrites().length;
    dispatchShortcut("s");
    const secondDialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      assert.match(candidate.textContent, /changed outside Bindars/);
      return candidate;
    });
    assert.equal(rendered.fileWrites().length, writeCount);
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));

    clickButton(rendered.host, "Cancel", secondDialog);
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    dispatchShortcut("e");
    await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      assert.match(candidate.textContent, /changed outside Bindars/);
      assert.ok(rendered.host.querySelector(".cm-editor"));
    });
  } finally {
    await rendered.cleanup();
  }
});

test("file switching flushes the pending autosave before opening the next file", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const switchedWords = `${rendered.diskContent()}\n\nSaved before switch.`;
    updateEditor(rendered.host, switchedWords);
    rendered.setOpenDialogPath("/tmp/switched.md");

    dispatchShortcut("o");

    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    await waitFor(() => assert.match(rendered.host.textContent, /switched\.md/));
    assert.equal(rendered.fileWrites()[0].content, switchedWords);
    assert.equal(rendered.diskContent(), switchedWords);
    assert.ok(!document.querySelector('[role="dialog"]'));
  } finally {
    await rendered.cleanup();
  }
});

test("a native open during a pending autosave write waits for it, and the Save that waited on that autosave writes nothing stale", async () => {
  // Undo to clean while an autosave write and a manual Save are both waiting,
  // then open another file from Finder. The open must wait for the write, and
  // the old session's Save must never write the new document's text.
  const rendered = await renderContinuityApp();
  const oldWrite = deferred();
  try {
    const initial = rendered.diskContent();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, `${initial}\nOld session autosave contents`);
    rendered.deferNextWrite(oldWrite);
    await waitForEditorPublication();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2650)));
    await waitFor(() => assert.ok(oldWrite.args));

    dispatchShortcut("s");
    updateEditor(rendered.host, initial);
    rendered.setPendingNativeOpenPath("/tmp/second-copy.md");
    await act(async () => emit("bindars://native-open-available"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    assert.ok(!rendered.openedPaths().includes("/tmp/second-copy.md"), "the open must wait for the pending write");
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), initial);
    assert.ok(!document.querySelector('[role="dialog"]'));

    await act(async () => oldWrite.reject(new Error("Temporary old-file save error")));
    await waitFor(() => assert.match(rendered.host.textContent, /second-copy\.md/));
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const newWords = "New document words which must never reach continuity.md";
    updateEditor(rendered.host, newWords);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    assert.equal(rendered.fileWrites().length, 1);
    assert.equal(rendered.fileWrites()[0].path, "/tmp/continuity.md");
    assert.equal(rendered.diskContent(), initial);
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), newWords);
    assert.match(rendered.host.textContent, /second-copy\.md/);
    assert.ok(!document.querySelector('[role="dialog"]'));
  } finally {
    oldWrite.resolve({ conflict: false, canonicalPath: "/tmp/continuity.md", name: "continuity.md", currentRevision: { mtimeMs: 2, size: 0, contentHash: "r2" } });
    await rendered.cleanup();
  }
});

test("leaving Edit while an autosave write and a waiting Save are pending waits for both before re-entry starts a fresh session", async (context) => {
  const rendered = await renderContinuityApp();
  const oldWrite = deferred();
  try {
    const initial = rendered.diskContent();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const oldEditor = updateEditor(rendered.host, `${initial}\nOld session autosave contents`);
    rendered.deferNextWrite(oldWrite);
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(2500));
    assert.ok(oldWrite.args);
    context.mock.timers.reset();

    dispatchShortcut("s");
    // Return to clean while Save still awaits the old autosave. Leaving Edit
    // must wait for both rather than abandon the session around them.
    updateEditor(rendered.host, initial);
    dispatchShortcut("e");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    assert.ok(rendered.host.querySelector(".cm-editor"), "leaving must wait for the pending write");
    assert.ok(!document.querySelector('[role="dialog"]'));

    await act(async () => oldWrite.reject(new Error("Temporary old-session save error")));
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    assert.ok(findEditorView(rendered.host) !== oldEditor);
    const newWords = `${initial}\nNew session words which Save must leave unsaved`;
    updateEditor(rendered.host, newWords);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    assert.equal(rendered.fileWrites().length, 1, "the earlier Save must not write the new session");
    assert.equal(rendered.fileWrites()[0].path, "/tmp/continuity.md");
    assert.equal(rendered.diskContent(), initial);
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), newWords);
    assert.match(rendered.host.textContent, /continuity\.md/);
    assert.ok(!document.querySelector('[role="dialog"]'));
  } finally {
    oldWrite.resolve({ conflict: false, canonicalPath: "/tmp/continuity.md", name: "continuity.md", currentRevision: { mtimeMs: 2, size: 0, contentHash: "r2" } });
    context.mock.timers.reset();
    await rendered.cleanup();
  }
});

// A write that started before a clean-looking departure must land before the
// buffer can be judged: its completion rebases the dirty comparison. Until
// then the restored text would read as clean while the write replaces it.
const RESTORED_TEXT = "# First\n\nThe only copy of this paragraph.\n\n## Second\n";
const PENDING_DELETION = "# First\n\nParagraph deleted.\n\n## Second\n";
const SWITCH_TARGET = "/tmp/switched-while-saving.md";

async function startPendingWriteOf(rendered, trigger, write) {
  dispatchShortcut("e");
  await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
  rendered.deferNextWrite(write);
  updateEditor(rendered.host, PENDING_DELETION);
  if (trigger === "manual") {
    dispatchShortcut("s");
  } else {
    await waitForEditorPublication();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2650)));
  }
  await waitFor(() => assert.ok(write.args));
  assert.equal(write.args.content, PENDING_DELETION);
}

async function requestDeparture(rendered, boundary) {
  if (boundary === "new") dispatchShortcut("n");
  else if (boundary === "exit") dispatchShortcut("e");
  else if (boundary === "open") {
    rendered.setPendingNativeOpenPath(SWITCH_TARGET);
    await act(async () => emit("bindars://native-open-available"));
  } else await act(async () => emit("bindars://quit-requested"));
}

function departureCompleted(rendered, boundary) {
  if (boundary === "new") return findEditorView(rendered.host).state.sliceDoc() === "";
  if (boundary === "quit") return rendered.guardedExitCount() === 1;
  if (boundary === "open") return rendered.openedPaths().includes(SWITCH_TARGET);
  return !rendered.host.querySelector(".cm-editor");
}

function landPendingWrite(rendered, write, extra = {}) {
  rendered.setDiskContent(write.args.content);
  return act(async () => write.resolve({
    conflict: false, canonicalPath: write.args.path, name: write.args.path.split("/").at(-1),
    currentRevision: { mtimeMs: 2, size: write.args.content.length, contentHash: "landed" },
    ...extra,
  }));
}

// After the old write lands, the restored text is dirty again. The departure
// either autosaves it silently or asks through the ordinary Save/Discard
// decision; both must end with the restored text on disk.
async function finishDepartureWithRestoredText(rendered, expectedDisk) {
  let route = "silent";
  await waitFor(() => {
    const dialog = document.querySelector('[role="dialog"]');
    if (dialog) {
      route = "dialog";
      return;
    }
    assert.equal(rendered.diskContent(), expectedDisk);
  });
  if (route === "dialog") {
    const dialog = document.querySelector('[role="dialog"]');
    assert.match(dialog.textContent, /Save changes to/);
    clickButton(rendered.host, "Save", dialog);
  }
  await waitFor(() => assert.equal(rendered.diskContent(), expectedDisk));
  await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
}

for (const trigger of ["manual", "autosave"]) {
  for (const boundary of ["new", "quit", "exit", "open"]) {
    test(`${trigger} save, restore to baseline, then ${boundary}: departure waits for the write and keeps the restored text`, async (context) => {
      const rendered = await renderContinuityApp({ initialContent: RESTORED_TEXT });
      const write = deferred();
      try {
        await startPendingWriteOf(rendered, trigger, write);
        updateEditor(rendered.host, RESTORED_TEXT);
        await requestDeparture(rendered, boundary);
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
        assert.ok(rendered.host.querySelector(".cm-editor"), "the editor was abandoned around its write");
        assert.ok(!departureCompleted(rendered, boundary), `${boundary} proceeded before the write landed`);
        assert.equal(findEditorView(rendered.host).state.sliceDoc(), RESTORED_TEXT);
        assert.ok(!document.querySelector('[role="dialog"]'), "no decision can be asked before the write lands");
        assert.equal(rendered.fileWrites().length, 1);

        await landPendingWrite(rendered, write);
        await finishDepartureWithRestoredText(rendered, RESTORED_TEXT);
        await waitFor(() => assert.ok(departureCompleted(rendered, boundary), `${boundary} did not complete after the write landed`));
        assert.equal(rendered.fileWrites().length, 2, "exactly one follow-up write");
        assert.equal(rendered.fileWrites()[1].content, RESTORED_TEXT);
        assert.equal(rendered.diskContent(), RESTORED_TEXT);
      } finally {
        write.resolve(null);
        context.mock.timers.reset();
        await rendered.cleanup();
      }
    });
  }
}

// A second Save while the first is still writing finishes first: the buffer is
// clean, or the write lock refuses it. That must not release the departure's
// wait for the first write.
for (const secondSave of ["before the departure", "while the departure waits"]) {
  for (const boundary of ["new", "exit", "quit"]) {
    test(`a repeated Save ${secondSave} does not let ${boundary} leave before the first write lands`, async () => {
      const rendered = await renderContinuityApp({ initialContent: RESTORED_TEXT });
      const write = deferred();
      try {
        await startPendingWriteOf(rendered, "manual", write);
        updateEditor(rendered.host, RESTORED_TEXT);
        if (secondSave === "before the departure") dispatchShortcut("s");
        await requestDeparture(rendered, boundary);
        if (secondSave === "while the departure waits") {
          await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
          dispatchShortcut("s");
        }
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
        assert.ok(rendered.host.querySelector(".cm-editor"), "the editor was abandoned around its first write");
        assert.ok(!departureCompleted(rendered, boundary), `${boundary} proceeded before the first write landed`);
        assert.equal(findEditorView(rendered.host).state.sliceDoc(), RESTORED_TEXT);
        assert.ok(!document.querySelector('[role="dialog"]'));
        assert.equal(rendered.fileWrites().length, 1, "the second Save has nothing to write yet");

        await landPendingWrite(rendered, write);
        await finishDepartureWithRestoredText(rendered, RESTORED_TEXT);
        await waitFor(() => assert.ok(departureCompleted(rendered, boundary), `${boundary} did not complete after the write landed`));
        assert.equal(rendered.fileWrites().length, 2, "exactly one follow-up write");
        assert.equal(rendered.fileWrites()[1].content, RESTORED_TEXT);
        assert.equal(rendered.diskContent(), RESTORED_TEXT);
      } finally {
        write.resolve(null);
        await rendered.cleanup();
      }
    });
  }
}

test("a repeated Save on a dirty buffer is refused by the write lock and the departure still waits for the first write", async () => {
  const rendered = await renderContinuityApp({ initialContent: RESTORED_TEXT });
  const write = deferred();
  try {
    await startPendingWriteOf(rendered, "manual", write);
    const typedMore = `${PENDING_DELETION}\nTyped while the first save is writing.\n`;
    updateEditor(rendered.host, typedMore);
    dispatchShortcut("s");
    await requestDeparture(rendered, "exit");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.ok(!document.querySelector('[role="dialog"]'), "no decision can be asked before the first write lands");
    assert.equal(rendered.fileWrites().length, 1);

    await landPendingWrite(rendered, write);
    await finishDepartureWithRestoredText(rendered, typedMore);
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    assert.equal(rendered.fileWrites().length, 2);
    assert.equal(rendered.diskContent(), typedMore);
  } finally {
    write.resolve(null);
    await rendered.cleanup();
  }
});

test("text typed while a departure waits for a pending save is saved before leaving", async () => {
  const rendered = await renderContinuityApp({ initialContent: RESTORED_TEXT });
  const write = deferred();
  try {
    await startPendingWriteOf(rendered, "manual", write);
    updateEditor(rendered.host, RESTORED_TEXT);
    await requestDeparture(rendered, "exit");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    const typedWhileWaiting = `${RESTORED_TEXT}\nTyped while the departure waited.\n`;
    updateEditor(rendered.host, typedWhileWaiting);

    await landPendingWrite(rendered, write);
    await finishDepartureWithRestoredText(rendered, typedWhileWaiting);
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    assert.equal(rendered.fileWrites().length, 2);
  } finally {
    write.resolve(null);
    await rendered.cleanup();
  }
});

test("a pending save that fails without touching disk lets a genuinely clean buffer leave", async () => {
  const rendered = await renderContinuityApp({ initialContent: RESTORED_TEXT });
  const write = deferred();
  try {
    await startPendingWriteOf(rendered, "manual", write);
    updateEditor(rendered.host, RESTORED_TEXT);
    await requestDeparture(rendered, "exit");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    assert.ok(rendered.host.querySelector(".cm-editor"));

    await act(async () => write.reject(new Error("Temporary write failure")));
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    assert.ok(!document.querySelector('[role="dialog"]'));
    assert.equal(rendered.fileWrites().length, 1, "nothing was unsaved, so nothing is rewritten");
    assert.equal(rendered.diskContent(), RESTORED_TEXT);
  } finally {
    write.resolve(null);
    await rendered.cleanup();
  }
});

// Leaving Edit while the boundary autosave fails asks Save/Discard/Cancel. The
// dialog's Save starts `write`, which the test lands or fails later.
async function saveFromUnsavedChangesDialog(rendered, write) {
  const words = `${rendered.diskContent()}\nFirst words`;
  dispatchShortcut("e");
  await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
  updateEditor(rendered.host, words);
  await waitForEditorPublication();
  rendered.failNextFileWrite(new Error("Boundary autosave failed"));
  dispatchShortcut("e");
  const dialog = await waitFor(() => {
    const candidate = document.querySelector('[role="dialog"]');
    assert.ok(candidate);
    assert.match(candidate.textContent, /Save changes to/);
    return candidate;
  });
  rendered.deferNextWrite(write);
  clickButton(rendered.host, "Save", dialog);
  await waitFor(() => assert.ok(write.args));
  return words;
}

// A dialog's Save that lands while newer text is pending asks again. The
// departure that waited on it must not leave a dead dialog behind.
for (const second of ["new", "quit"]) {
  test(`a dialog Save that lands with newer edits pending asks again before ${second}`, async () => {
    const rendered = await renderContinuityApp();
    const write = deferred();
    try {
      const saved = await saveFromUnsavedChangesDialog(rendered, write);
      const newer = `${saved}\nTyped during the dialog Save`;
      updateEditor(rendered.host, newer);
      await requestDeparture(rendered, second);
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
      assert.ok(rendered.host.querySelector(".cm-editor"), "the departure waits for the dialog Save");

      await landPendingWrite(rendered, write);
      const dialog = await waitFor(() => {
        const candidate = document.querySelector('[role="dialog"]');
        assert.ok(candidate);
        return candidate;
      });
      assert.match(dialog.textContent, /Save changes to/);
      assert.match(dialog.textContent, /continuity\.md/);
      assert.equal(findEditorView(rendered.host).state.sliceDoc(), newer);
      const writesBefore = rendered.fileWrites().length;
      clickButton(rendered.host, "Save", dialog);
      await waitFor(() => assert.equal(rendered.fileWrites().length, writesBefore + 1));
      assert.equal(rendered.fileWrites().at(-1).content, newer);
      await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
      await waitFor(() => assert.ok(departureCompleted(rendered, second), `${second} did not complete after the second Save`));
      assert.equal(rendered.guardedExitCount(), second === "quit" ? 1 : 0);
    } finally {
      write.resolve(null);
      await rendered.cleanup();
    }
  });
}

test("a dialog Save that fails while New waits keeps the editor and asks nothing more", async () => {
  const rendered = await renderContinuityApp();
  const write = deferred();
  try {
    const saved = await saveFromUnsavedChangesDialog(rendered, write);
    const typed = `${saved}\nTyped during the dialog Save`;
    updateEditor(rendered.host, typed);
    await requestDeparture(rendered, "new");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    const disk = rendered.diskContent();

    await act(async () => {
      write.reject(new Error("Dialog save failed"));
      await Promise.resolve();
    });
    await waitFor(() => assert.match(rendered.host.textContent, /Autosave is paused/));
    assert.ok(!document.querySelector('[role="dialog"]'));
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), typed);
    assert.ok(!departureCompleted(rendered, "new"), "New ran over the failed Save");
    assert.match(rendered.host.textContent, /continuity\.md/);
    assert.equal(rendered.diskContent(), disk);
  } finally {
    write.resolve(null);
    await rendered.cleanup();
  }
});

test("a pending save that lands as a conflict stops the departure at the conflict decision", async () => {
  const rendered = await renderContinuityApp({ initialContent: RESTORED_TEXT });
  const write = deferred();
  try {
    await startPendingWriteOf(rendered, "manual", write);
    updateEditor(rendered.host, RESTORED_TEXT);
    await requestDeparture(rendered, "new");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

    await act(async () => write.resolve({
      conflict: true, canonicalPath: write.args.path, name: "continuity.md",
      currentRevision: { mtimeMs: 9, size: 5, contentHash: "outside" },
    }));
    const dialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      return candidate;
    });
    assert.match(dialog.textContent, /changed outside Bindars/);
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), RESTORED_TEXT);
    assert.equal(rendered.fileWrites().length, 1, "a conflict is not retried behind the person's back");
    dispatchWindowKey("Escape");
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), RESTORED_TEXT);
    assert.notEqual(findEditorView(rendered.host).state.sliceDoc(), "");
  } finally {
    write.resolve(null);
    await rendered.cleanup();
  }
});

test("a pending save that retained a competing version stops the departure at the Save decision with the notice visible", async () => {
  const rendered = await renderContinuityApp({ initialContent: RESTORED_TEXT });
  const write = deferred();
  try {
    await startPendingWriteOf(rendered, "manual", write);
    updateEditor(rendered.host, RESTORED_TEXT);
    await requestDeparture(rendered, "quit");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    assert.equal(rendered.guardedExitCount(), 0);

    await landPendingWrite(rendered, write, { recoveryPath: "/tmp/Bindars recovered competing.md" });
    const dialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      return candidate;
    });
    assert.match(dialog.textContent, /Save changes to/);
    assert.equal(rendered.guardedExitCount(), 0, "quit must not proceed over a recovery-required outcome");
    assert.equal(rendered.fileWrites().length, 1, "autosave stays paused after a retained version");
    dispatchWindowKey("Escape");
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.match(rendered.host.textContent, /kept another version at \/tmp\/Bindars recovered competing\.md/);
    assert.equal(rendered.guardedExitCount(), 0);
  } finally {
    write.resolve(null);
    await rendered.cleanup();
  }
});

test("cancelling the decision that follows a settled autosave keeps the editor, and autosave then restores the text", async () => {
  const rendered = await renderContinuityApp({ initialContent: RESTORED_TEXT });
  const write = deferred();
  try {
    await startPendingWriteOf(rendered, "autosave", write);
    updateEditor(rendered.host, RESTORED_TEXT);
    await requestDeparture(rendered, "new");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    assert.ok(!departureCompleted(rendered, "new"));

    await landPendingWrite(rendered, write);
    // Joining the autosave reports newer edits, so the ordinary decision opens.
    const dialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate, "the restored text must be put to the person, not dropped");
      return candidate;
    });
    assert.match(dialog.textContent, /Save changes to/);
    assert.equal(rendered.diskContent(), PENDING_DELETION);
    dispatchWindowKey("Escape");
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.ok(rendered.host.querySelector(".cm-editor"), "Cancel keeps the editor");
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), RESTORED_TEXT);
    assert.ok(!departureCompleted(rendered, "new"), "Cancel cancels New");
    assert.ok(rendered.host.querySelector('[aria-label="Unsaved changes"]'));

    await act(async () => new Promise((resolve) => setTimeout(resolve, 2700)));
    await waitFor(() => assert.equal(rendered.diskContent(), RESTORED_TEXT));
    assert.equal(rendered.fileWrites().length, 2);
  } finally {
    write.resolve(null);
    await rendered.cleanup();
  }
});

test("a manual Save still completes after waiting on an autosave in the same session", async () => {
  const rendered = await renderContinuityApp();
  const autosaveWrite = deferred();
  try {
    const initial = rendered.diskContent();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, `${initial}\nAutosaved words`);
    rendered.deferNextWrite(autosaveWrite);
    await waitForEditorPublication();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2650)));
    await waitFor(() => assert.ok(autosaveWrite.args));

    const newerWords = `${initial}\nAutosaved words\nTyped while saving`;
    updateEditor(rendered.host, newerWords);
    dispatchShortcut("s");
    await act(async () => autosaveWrite.reject(new Error("Temporary save error")));
    await waitFor(() => assert.equal(rendered.fileWrites().length, 2));
    assert.equal(rendered.fileWrites()[1].path, "/tmp/continuity.md");
    assert.equal(rendered.fileWrites()[1].content, newerWords);
    await waitFor(() => assert.equal(rendered.diskContent(), newerWords));
  } finally {
    autosaveWrite.resolve({ conflict: false, canonicalPath: "/tmp/continuity.md", name: "continuity.md", currentRevision: { mtimeMs: 2, size: 0, contentHash: "r2" } });
    await rendered.cleanup();
  }
});

test("the initial native open wins over stored session restore", async () => {
  const rendered = await renderContinuityApp({
    requestedPath: "/tmp/stored-session.md",
    canonicalPath: "/tmp/stored-session.md",
    restoreHeadingId: "stored-heading",
    initialNativePath: "/tmp/finder-launch.md",
    readySelector: "article",
  });
  try {
    await waitFor(() => assert.match(rendered.host.textContent, /finder-launch\.md/));
    assert.deepEqual(rendered.openedPaths(), ["/tmp/finder-launch.md"]);
  } finally {
    await rendered.cleanup();
  }
});

test("a newer Finder request wins over delayed startup settings", async (context) => {
  for (const readState of ["pending", "completed", "failed"]) {
    await context.test(readState, async () => {
      const settings = deferred();
      const finderRead = deferred();
      const finderPath = "/tmp/newer-finder.md";
      const rendered = await renderContinuityApp({
        requestedPath: finderPath,
        initialNativePath: null,
        initialSessionOperation: settings,
        initialOpenOperation: finderRead,
        readySelector: null,
      });
      try {
        await waitFor(() => assert.ok(settings.args));
        assert.ok(!rendered.host.querySelector("header, .cm-editor"));
        rendered.setPendingNativeOpenPath(finderPath);
        await act(async () => {
          await emit("bindars://native-open-available");
        });
        await waitFor(() => assert.equal(finderRead.args?.path, finderPath));
        if (readState !== "pending") {
          await act(async () => {
            if (readState === "failed") finderRead.reject(new Error("File read failed"));
            else finderRead.resolve(rendered.openResult());
            try { await finderRead.promise; } catch { /* expected read failure */ }
          });
        }

        await act(async () => {
          settings.resolve({ filePath: "/tmp/older-session.md", headingId: "old-heading" });
          await settings.promise;
        });
        await waitFor(() => assert.ok(rendered.host.querySelector("main")));
        assert.deepEqual(rendered.openedPaths(), [finderPath], "newer intent must prevent the older restoration read from starting");
        if (readState === "pending") {
          await act(async () => {
            finderRead.resolve(rendered.openResult());
            await finderRead.promise;
          });
        }
        if (readState !== "failed") {
          await waitFor(() => assert.match(rendered.host.textContent, /newer-finder\.md/));
        }
        assert.doesNotMatch(rendered.host.textContent, /older-session\.md/);
      } finally {
        settings.resolve(null);
        finderRead.resolve(rendered.openResult());
        await rendered.cleanup();
      }
    });
  }
});

test("cancelling a newer file-open dialog does not revive delayed startup restoration", async () => {
  const settings = deferred();
  const openDialog = deferred();
  const rendered = await renderContinuityApp({
    initialNativePath: null,
    initialSessionOperation: settings,
    readySelector: null,
  });
  try {
    await waitFor(() => assert.ok(settings.args));
    rendered.deferNextOpenDialog(openDialog);
    dispatchShortcut("o");
    await waitFor(() => assert.ok(openDialog.args));
    await act(async () => {
      openDialog.resolve(null);
      await openDialog.promise;
    });
    await act(async () => {
      settings.resolve({ filePath: "/tmp/older-session.md", headingId: null });
      await settings.promise;
    });
    await waitFor(() => assert.ok(rendered.host.querySelector("main")));
    assert.deepEqual(rendered.openedPaths(), []);
  } finally {
    openDialog.resolve(null);
    settings.resolve(null);
    await rendered.cleanup();
  }
});

test("a same-path native request takes over a live session restore without a second read", async () => {
  const restoreOpen = deferred();
  const requestedPath = "/tmp/stored-session.md";
  const rendered = await renderContinuityApp({
    requestedPath,
    restoreHeadingId: "stored-heading",
    initialOpenOperation: restoreOpen,
    readySelector: "main",
  });

  try {
    await waitFor(() => assert.equal(restoreOpen.args?.path, requestedPath));
    assert.deepEqual(rendered.openedPaths(), [requestedPath]);

    rendered.setPendingNativeOpenPath(requestedPath);
    await act(async () => {
      await emit("bindars://native-open-available");
      await Promise.resolve();
    });
    assert.deepEqual(
      rendered.openedPaths(),
      [requestedPath],
      "the user action must take over the session read instead of starting another one",
    );
    assert.ok(!rendered.host.querySelector('[role="alert"]'));

    await act(async () => {
      restoreOpen.resolve(rendered.openResult());
      await restoreOpen.promise;
    });
    await waitFor(() => assert.match(rendered.host.textContent, /stored-session\.md/));
    assert.deepEqual(rendered.openedPaths(), [requestedPath]);
    assert.ok(!rendered.host.querySelector('[role="alert"]'));
  } finally {
    restoreOpen.resolve(rendered.openResult());
    await rendered.cleanup();
  }
});

const UNSAVED_CHOICES = [
  { choice: "Save", label: "Save" },
  { choice: "Discard", label: "Don't save" },
  { choice: "Cancel", label: null },
];

test("native file switching honors Save, Discard, and Cancel for dirty documents", async (context) => {
  for (const { choice, label } of UNSAVED_CHOICES) {
    await context.test(choice, async () => {
      const rendered = await renderContinuityApp();
      const targetPath = `/tmp/native-${choice.toLowerCase()}.md`;
      const localWords = `${rendered.diskContent()}\n\nKeep ${choice} words.`;
      try {
        const dialog = await requestNativeOpenAfterFailedBoundarySave(
          rendered,
          targetPath,
          localWords,
        );

        if (choice === "Cancel") {
          dispatchWindowKey("Escape");
          await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
          assert.equal(findEditorView(rendered.host).state.sliceDoc(), localWords);
          assert.match(rendered.host.textContent, /continuity\.md/);
          assert.doesNotMatch(rendered.host.textContent, /native-cancel\.md/);
        } else {
          clickButton(rendered.host, label, dialog);
          await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
          await waitFor(() => assert.match(rendered.host.textContent, new RegExp(`native-${choice.toLowerCase()}\\.md`)));
          if (choice === "Save") {
            assert.equal(rendered.diskContent(), localWords);
          }
        }

        const retryPath = `/tmp/native-after-${choice.toLowerCase()}.md`;
        await requestNativeOpenAndDiscardIfPrompted(rendered, retryPath);
      } finally {
        await rendered.cleanup();
      }
    });
  }
});

test("Home from the editor honors Save, Discard, and Cancel for dirty documents", async (context) => {
  for (const { choice, label } of UNSAVED_CHOICES) {
    await context.test(choice, async () => {
      const restoreLocalStorage = bindAppLocalStorage();
      const storage = { value: { version: 1, files: [] }, writes: [] };
      const rendered = await renderContinuityApp({ recentStorage: storage });
      const words = `${rendered.diskContent()}\n\nKeep ${choice} words.`;
      const home = () => rendered.host.querySelector("header button[title^='Home']");
      try {
        window.dispatchEvent(new Event("beforeunload"));
        const savedPlace = JSON.parse(localStorage.getItem("bindars-session"));
        const history = () => ["Go back", "Go forward"].map(label =>
          rendered.host.querySelector(`header [aria-label="${label}"]`).disabled);
        const beforeHistory = history();
        const beforeWrites = storage.writes.length;
        // The shortcut arrives from CodeMirror's own content element.
        const dialog = await requestDepartureAfterFailedBoundarySave(rendered, words,
          async () => { dispatchEditorKey(rendered.host, "Home", { altKey: true }); });
        if (choice === "Cancel") {
          dispatchWindowKey("Escape");
          await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
          assert.equal(findEditorView(rendered.host).state.sliceDoc(), words);
          assert.ok(!rendered.host.querySelector(".empty-state"));
          assert.equal(home().getAttribute("aria-current"), null);
          assert.deepEqual(history(), beforeHistory, "Cancel changes neither Back nor Forward");
          const afterPlace = JSON.parse(localStorage.getItem("bindars-session"));
          assert.equal(afterPlace.filePath, savedPlace.filePath, "Cancel keeps the saved document");
          assert.equal(afterPlace.headingId, savedPlace.headingId, "Cancel keeps its saved section");
          for (const write of storage.writes.slice(beforeWrites).filter(write => write.key === "session")) {
            assert.equal(write.value.filePath, savedPlace.filePath, "Cancel never saves Home natively");
          }
        } else {
          clickButton(rendered.host, label, dialog);
          await waitFor(() => assert.ok(rendered.host.querySelector(".empty-state")));
          assert.ok(!rendered.host.querySelector(".cm-editor"));
          assert.equal(home().getAttribute("aria-current"), "page");
          assert.equal(rendered.diskContent() === words, choice === "Save");
        }
      } finally {
        await rendered.cleanup();
        restoreLocalStorage();
      }
    });
  }
});

test("a failed open after Discard keeps disk content without restoring discarded edits", async () => {
  const rendered = await renderContinuityApp();
  const discardedWords = `${rendered.diskContent()}\n\nThese words must stay discarded.`;
  const failedOpen = deferred();

  try {
    const dialog = await requestNativeOpenAfterFailedBoundarySave(
      rendered,
      "/tmp/unavailable-after-discard.md",
      discardedWords,
    );
    rendered.deferNextOpen(failedOpen);
    clickButton(rendered.host, "Don't save", dialog);
    await waitFor(() => assert.equal(
      failedOpen.args?.path,
      "/tmp/unavailable-after-discard.md",
    ));

    await act(async () => {
      failedOpen.reject({
        category: "resourceUnavailable",
        operation: "readDocument",
        message: "The replacement file is unavailable.",
        detail: "provider offline",
      });
      try { await failedOpen.promise; } catch { /* expected */ }
    });

    await waitFor(() => assert.match(rendered.host.textContent, /replacement file is unavailable/i));
    assert.ok(!rendered.host.querySelector(".cm-editor"));
    assert.match(rendered.host.querySelector("article").textContent, /Opening words/);
    assert.doesNotMatch(rendered.host.textContent, /These words must stay discarded/);
    assert.match(rendered.host.textContent, /continuity\.md/);
    assert.doesNotMatch(rendered.host.textContent, /unavailable-after-discard\.md/);
  } finally {
    failedOpen.reject(new Error("test cleanup"));
    await rendered.cleanup();
  }
});

test("a failed Save during native file switching preserves the current document", async () => {
  const rendered = await renderContinuityApp();
  const localWords = `${rendered.diskContent()}\n\nUnsaved after a failed retry.`;
  try {
    const dialog = await requestNativeOpenAfterFailedBoundarySave(
      rendered,
      "/tmp/native-failed-save.md",
      localWords,
    );
    const failedRetry = deferred();
    rendered.deferNextWrite(failedRetry);
    clickButton(rendered.host, "Save", dialog);
    await waitFor(() => assert.ok(failedRetry.args));
    await act(async () => {
      failedRetry.reject(new Error("Retry failed"));
      await Promise.resolve();
    });

    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), localWords);
    assert.match(rendered.host.textContent, /continuity\.md/);
    assert.doesNotMatch(rendered.host.textContent, /native-failed-save\.md/);

    await requestNativeOpenAndDiscardIfPrompted(rendered, "/tmp/native-after-failed-save.md");
  } finally {
    await rendered.cleanup();
  }
});

test("Edit stays disabled and Ctrl+E cannot mount an editor while an admitted open is pending", async () => {
  const rendered = await renderContinuityApp();
  const pendingOpen = deferred();
  const content = "# Opened after waiting\n";
  const openedFile = {
    canonicalPath: "/tmp/pending-edit.md",
    name: "pending-edit.md",
    content,
    revision: { mtimeMs: 2, size: content.length, contentHash: "pending-edit" },
  };
  try {
    rendered.deferNextOpen(pendingOpen);
    rendered.setPendingNativeOpenPath(openedFile.canonicalPath);
    await act(async () => emit("bindars://native-open-available"));
    await waitFor(() => assert.equal(pendingOpen.args?.path, openedFile.canonicalPath));

    const editButton = rendered.host.querySelector('button[aria-label="Edit mode"]');
    assert.ok(editButton);
    assert.equal(editButton.disabled, true);
    dispatchShortcut("e");
    await act(async () => Promise.resolve());
    assert.ok(!rendered.host.querySelector(".cm-editor"));

    await act(async () => {
      pendingOpen.resolve(openedFile);
      await pendingOpen.promise;
    });
    await waitFor(() => assert.match(rendered.host.textContent, /pending-edit\.md/));
    await waitFor(() => assert.equal(
      rendered.host.querySelector('button[aria-label="Edit mode"]')?.disabled,
      false,
    ));
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), content);
  } finally {
    pendingOpen.resolve(openedFile);
    await rendered.cleanup();
  }
});

test("a later native open is consumed as busy while an admitted open is still running", async () => {
  const rendered = await renderContinuityApp();
  try {
    const firstOpen = deferred();
    rendered.clearOpenedPaths();
    rendered.deferNextOpen(firstOpen);
    rendered.setPendingNativeOpenPath("/tmp/first-native.md");
    await act(async () => {
      await emit("bindars://native-open-available");
    });
    await waitFor(() => assert.equal(firstOpen.args?.path, "/tmp/first-native.md"));

    rendered.setPendingNativeOpenPath("/tmp/second-native.md");
    await act(async () => {
      await emit("bindars://native-open-available");
    });
    await waitFor(() => assert.match(
      rendered.host.textContent,
      /finishing another file action/i,
    ));
    assert.deepEqual(rendered.openedPaths(), ["/tmp/first-native.md"]);

    const content = "# First native\n";
    await act(async () => {
      firstOpen.resolve({
        canonicalPath: "/tmp/first-native.md",
        name: "first-native.md",
        content,
        revision: { mtimeMs: 2, size: content.length, contentHash: "first-native" },
      });
      await firstOpen.promise;
    });
    await waitFor(() => assert.match(rendered.host.textContent, /first-native\.md/));
    assert.deepEqual(rendered.openedPaths(), ["/tmp/first-native.md"]);

    await requestNativeOpenAndDiscardIfPrompted(rendered, "/tmp/after-admitted-open.md");
  } finally {
    await rendered.cleanup();
  }
});

for (const [welcome, destination] of [[false, "toolbar"], [true, "toolbar"], [true, "welcome"]]) {
  for (const activation of ["programmatic", "pointer"]) {
    test(`Cancel preserves a surviving focus choice (${welcome ? "welcome" : "reader"}, ${destination}, ${activation})`, async () => {
      const rendered = await renderContinuityApp(welcome
        ? { initialNativePath: null, readySelector: ".empty-state" } : {});
      const pending = deferred();
      try {
        rendered.deferNextOpen(pending);
        rendered.setPendingNativeOpenPath("/tmp/cancelled-focus.md");
        await act(async () => { await emit("bindars://native-open-available"); });
        await waitFor(() => assert.equal(pending.args?.path, "/tmp/cancelled-focus.md"));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_050)); });
        const cancel = [...rendered.host.querySelectorAll("button")]
          .find(button => button.textContent.trim() === "Cancel");
        assert.ok(cancel);
        const chosen = destination === "toolbar"
          ? rendered.host.querySelector('button[aria-label="Sidebar"]')
          : [...rendered.host.querySelectorAll(".empty-state button")]
            .find(button => button.textContent.trim() === "Open File…");
        chosen.focus();
        assert.ok(document.activeElement === chosen);
        flushSync(() => {
          if (activation === "pointer") {
            const down = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
            cancel.dispatchEvent(down);
            // happy-dom omits WebKit's default mousedown blur on a non-mouse-focusable button.
            if (!down.defaultPrevented) chosen.blur();
            cancel.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true, button: 0 }));
          }
          cancel.click();
        });
        await waitFor(() => assert.doesNotMatch(rendered.host.textContent, /Still opening/));
        assert.ok(document.activeElement === chosen, "Cancel preserves focus on a surviving control");
        await act(async () => pending.resolve({ ...rendered.openResult("# Abandoned read"),
          canonicalPath: "/tmp/cancelled-focus.md", name: "cancelled-focus.md" }));
        assert.ok(document.activeElement === chosen, "the abandoned native completion cannot steal focus");
        assert.doesNotMatch(rendered.host.textContent, /Abandoned read/);
      } finally { pending.resolve(null); await rendered.cleanup(); }
    });
  }
}

test("Cancel releases a slow admitted open while its native read remains abandoned", async () => {
  const rendered = await renderContinuityApp();
  const stalledOpen = deferred();
  try {
    rendered.clearOpenedPaths();
    rendered.deferNextOpen(stalledOpen);
    rendered.setPendingNativeOpenPath("/tmp/continuity.md");
    await act(async () => {
      await emit("bindars://native-open-available");
    });
    await waitFor(() => assert.equal(
      stalledOpen.args?.path,
      "/tmp/continuity.md",
    ));

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_050));
    });
    const status = rendered.host.querySelector('[role="status"]');
    assert.ok(status);
    assert.match(status.textContent, /Still opening/);
    assert.ok(status.querySelector("button") === null);
    const cancelButton = Array.from(rendered.host.querySelectorAll("button"))
      .find((button) => button.textContent.trim() === "Cancel");
    assert.ok(cancelButton);
    cancelButton.focus();
    assert.ok(document.activeElement === cancelButton);
    flushSync(() => cancelButton.click());

    await waitFor(() => assert.doesNotMatch(rendered.host.textContent, /Still opening/));
    const readingSurface = rendered.host.querySelector("main");
    assert.ok(document.activeElement === readingSurface);
    assert.equal(readingSurface.getAttribute("tabindex"), "-1");
    await waitFor(() => assert.ok(
      Array.from(rendered.host.querySelectorAll('[role="status"]'))
        .some((candidate) => /Opening canceled/.test(candidate.textContent)),
    ));
    assert.match(rendered.host.querySelector("article").textContent, /Opening words/);
    await waitFor(() => assert.equal(
      rendered.host.querySelector('button[aria-label="Edit mode"]')?.disabled,
      false,
    ));

    await act(async () => {
      await emit("file-changed", { path: "/tmp/continuity.md" });
      await Promise.resolve();
    });
    const reconciliationError = await waitFor(() => {
      const candidate = rendered.host.querySelector('[role="alert"]');
      assert.ok(candidate);
      assert.match(candidate.textContent, /still waiting on an earlier request/i);
      return candidate;
    });
    assert.match(reconciliationError.textContent, /quit and reopen Bindars/i);
    assert.doesNotMatch(reconciliationError.textContent, /Retry/i);
    assert.deepEqual(rendered.openedPaths(), ["/tmp/continuity.md"]);

    const healthyOpen = deferred();
    rendered.deferNextOpen(healthyOpen);
    rendered.setPendingNativeOpenPath("/tmp/Healthy-after-cancel.md");
    await act(async () => {
      await emit("bindars://native-open-available");
    });
    await waitFor(() => assert.equal(
      healthyOpen.args?.path,
      "/tmp/Healthy-after-cancel.md",
    ));
    const healthyContent = "# Healthy after cancel\n";
    await act(async () => {
      healthyOpen.resolve({
        canonicalPath: "/tmp/Healthy-after-cancel.md",
        name: "Healthy-after-cancel.md",
        content: healthyContent,
        revision: {
          mtimeMs: 2,
          size: healthyContent.length,
          contentHash: "healthy-after-cancel",
        },
      });
      await healthyOpen.promise;
    });
    await waitFor(() => assert.match(rendered.host.textContent, /Healthy-after-cancel\.md/));

    await act(async () => {
      stalledOpen.resolve(rendered.openResult("# Late stale file\n", 3));
      await stalledOpen.promise;
      await Promise.resolve();
    });
    assert.match(rendered.host.querySelector("article").textContent, /Healthy after cancel/);
    assert.doesNotMatch(rendered.host.textContent, /Late stale file/);
  } finally {
    stalledOpen.resolve(rendered.openResult());
    await rendered.cleanup();
  }
});

test("native close flushes the pending autosave before closing the window", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const closingWords = `${rendered.diskContent()}\n\nSaved before close.`;
    updateEditor(rendered.host, closingWords);

    await act(async () => {
      await emit("tauri://close-requested");
    });

    await waitFor(() => assert.equal(rendered.windowCloseCount(), 1));
    assert.equal(rendered.fileWrites()[0].content, closingWords);
    assert.equal(rendered.diskContent(), closingWords);
    assert.ok(!document.querySelector('[role="dialog"]'));
  } finally {
    await rendered.cleanup();
  }
});

test("clean exit restores cursor movement and scroll-only movement", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    let view = findEditorView(rendered.host);
    view.dispatch({ selection: { anchor: view.state.doc.line(5).from + 3 } });
    dispatchShortcut("e");
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 500));

    rendered.positionReaderAtFirst();
    rendered.showFirstEditorLine();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    view = findEditorView(rendered.host);
    const main = rendered.host.querySelector("main");
    Object.defineProperty(view, "posAtCoords", {
      configurable: true,
      value: () => view.state.doc.line(5).from,
    });
    const visibleLine = view.contentDOM.querySelector(".cm-line");
    assert.ok(visibleLine);
    assert.ok(visibleLine.getBoundingClientRect().bottom > main.getBoundingClientRect().top);
    view.dispatch({ selection: { anchor: view.state.doc.line(1).from } });
    main.scrollTop = 500;
    main.dispatchEvent(new window.Event("scroll"));
    const unchangedSelection = view.state.selection.main.head;
    dispatchShortcut("e");
    assert.equal(unchangedSelection, view.state.doc.line(1).from);
    // Edit drew line 5 at 100 on screen, 50 below main's top; Read puts its heading there too.
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 500 - 50));
  } finally {
    await rendered.cleanup();
  }
});

test("save-and-exit restores the surviving edited position", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const view = updateEditor(rendered.host, `${rendered.diskContent()}\n\n## Third\nSaved words.`);
    view.dispatch({ selection: { anchor: view.state.doc.line(9).from + 3 } });
    const reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("#third")));
    assert.ok(!document.querySelector('[role="dialog"]'));
    assert.match(rendered.host.querySelector("article").textContent, /Saved words/);
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 900));
    await act(async () => {
      reconciliation.resolve(rendered.openResult(rendered.diskContent(), rendered.revision()));
      await reconciliation.promise;
    });
  } finally {
    await rendered.cleanup();
  }
});

test("save with newer edits stays dirty until the exit boundary flushes the newer buffer", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const savedSnapshot = "# First\n\nSaved snapshot.";
    const newerBuffer = `${savedSnapshot}\n\nNewer unsaved words.`;
    updateEditor(rendered.host, savedSnapshot);
    await waitForEditorPublication();

    const write = deferred();
    rendered.deferNextWrite(write);
    dispatchShortcut("s");
    await waitFor(() => assert.equal(write.args?.content, savedSnapshot));
    updateEditor(rendered.host, newerBuffer);
    rendered.setDiskContent(savedSnapshot);
    await act(async () => {
      write.resolve({
        conflict: false,
        canonicalPath: "/tmp/continuity.md",
        name: "continuity.md",
        currentRevision: { mtimeMs: 2, size: savedSnapshot.length, contentHash: "saved" },
      });
      await write.promise;
    });
    await waitFor(() => assert.ok(rendered.host.querySelector('[aria-label="Unsaved changes"]')));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), newerBuffer);

    const reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.match(rendered.host.querySelector("article").textContent, /Saved snapshot/);
    assert.match(rendered.host.querySelector("article").textContent, /Newer unsaved words/);
    assert.equal(rendered.diskContent(), newerBuffer);
    reconciliation.resolve(rendered.openResult(newerBuffer, rendered.revision()));
  } finally {
    await rendered.cleanup();
  }
});

test("clean exit restores immediately and equal reconciliation does not restore twice", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const view = findEditorView(rendered.host);
    view.dispatch({ selection: { anchor: view.state.doc.line(5).from + 3 } });
    const reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 500));
    assert.doesNotMatch(rendered.host.textContent, /Opening file/);

    rendered.host.querySelector("main").scrollTop = 123;
    await act(async () => {
      reconciliation.resolve(rendered.openResult(rendered.diskContent(), rendered.revision() + 1));
      await reconciliation.promise;
    });
    assert.equal(rendered.readerScrollTop(), 123);
  } finally {
    await rendered.cleanup();
  }
});

test("exit waits for watcher activation before reconciliation", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.clearOperationLog();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const watcher = deferred();
    const reconciliation = deferred();
    rendered.deferNextWatch(watcher);
    rendered.deferNextOpen(reconciliation);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["watch"]));

    await act(async () => {
      watcher.resolve(null);
      await watcher.promise;
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["watch", "open"]));
    reconciliation.resolve(rendered.openResult());
  } finally {
    await rendered.cleanup();
  }
});

test("watcher setup failure after editor exit queues only the editor-exit reconciliation", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    rendered.failNextWatch(new Error("watch setup unavailable"));
    rendered.clearOperationLog();

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["watch", "open"]));
    await act(async () => {
      await waitForReconciliationWindow();
    });

    assert.deepEqual(rendered.operationLog(), ["watch", "open"]);
  } finally {
    await rendered.cleanup();
  }
});

test("watcher drop after a deferred stale editor-exit still reconciles", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));

    const watcher = deferred();
    rendered.deferNextWatch(watcher);
    rendered.clearOperationLog();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["watch"]));

    const openDialog = deferred();
    rendered.deferNextOpenDialog(openDialog);
    dispatchShortcut("o");
    await act(async () => Promise.resolve());

    await act(async () => {
      watcher.resolve(null);
      await watcher.promise;
    });
    assert.deepEqual(rendered.operationLog(), ["watch"]);

    const editorExitProbe = deferred();
    rendered.deferNextOpen(editorExitProbe);
    await act(async () => {
      openDialog.resolve(null);
      await openDialog.promise;
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["watch", "open"]));

    const sameFileOpen = deferred();
    rendered.setOpenDialogPath("/tmp/continuity.md");
    rendered.deferNextOpen(sameFileOpen);
    dispatchShortcut("o");
    await waitFor(() => assert.match(
      rendered.host.textContent,
      /still waiting on an earlier request/i,
    ));
    assert.deepEqual(rendered.operationLog(), ["watch", "open"]);
    let retryButton = Array.from(rendered.host.querySelectorAll("button"))
      .find((candidate) => candidate.textContent.trim() === "Retry");
    assert.ok(retryButton);
    assert.equal(retryButton.disabled, true);

    await act(async () => {
      editorExitProbe.resolve(rendered.openResult());
      await editorExitProbe.promise;
      await Promise.resolve();
    });
    retryButton = await waitFor(() => {
      const candidate = Array.from(rendered.host.querySelectorAll("button"))
        .find((button) => button.textContent.trim() === "Retry");
      assert.ok(candidate);
      assert.equal(candidate.disabled, false);
      assert.match(rendered.host.querySelector('[role="alert"]').textContent, /Retry is now available/);
      return candidate;
    });
    flushSync(() => retryButton.click());
    await waitFor(() => assert.deepEqual(
      rendered.operationLog(),
      ["watch", "open", "open"],
    ));

    await act(async () => {
      sameFileOpen.resolve(rendered.openResult());
      await sameFileOpen.promise;
    });

    const dropProbe = deferred();
    rendered.deferNextOpen(dropProbe);
    await act(async () => {
      await emit(FILE_WATCHER_UNAVAILABLE_EVENT, { path: "/tmp/continuity.md" });
      await waitForReconciliationWindow();
    });
    await waitFor(() => assert.deepEqual(
      rendered.operationLog(),
      ["watch", "open", "open", "open"],
    ));

    await act(async () => {
      dropProbe.resolve(rendered.openResult());
      await dropProbe.promise;
    });
  } finally {
    await rendered.cleanup();
  }
});

test("an active watcher reload cannot steal a queued editor-exit source anchor", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const view = findEditorView(rendered.host);
    view.dispatch({ selection: { anchor: view.state.doc.line(5).from + 3 } });

    const watcherSetup = deferred();
    const watcherProbe = deferred();
    const exitProbe = deferred();
    rendered.clearOperationLog();
    rendered.deferNextWatch(watcherSetup);
    rendered.deferNextOpen(watcherProbe);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 500));
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["watch"]));

    await act(async () => {
      await emit("file-changed", { path: "/tmp/continuity.md" });
      await Promise.resolve();
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["watch", "open"]));

    rendered.deferNextOpen(exitProbe);
    await act(async () => {
      watcherSetup.resolve(null);
      await watcherSetup.promise;
    });
    rendered.host.querySelector("main").scrollTop = 123;

    const external = `${rendered.diskContent()}\n\nExternal watcher words.`;
    await act(async () => {
      watcherProbe.resolve(rendered.openResult(external, rendered.revision() + 1));
      await watcherProbe.promise;
    });
    await waitFor(() => assert.match(
      rendered.host.querySelector("article").textContent,
      /External watcher words/,
    ));
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 500));
    await waitFor(() => assert.deepEqual(
      rendered.operationLog(),
      ["watch", "open", "open"],
    ));

    await act(async () => {
      exitProbe.resolve(rendered.openResult(external, rendered.revision() + 1));
      await exitProbe.promise;
    });
    assert.equal(rendered.readerScrollTop(), 500);
  } finally {
    await rendered.cleanup();
  }
});

test("replacement watch waits for the same-path unwatch to complete", async () => {
  const rendered = await renderContinuityApp();
  try {
    const unwatch = deferred();
    const reconciliation = deferred();
    rendered.clearOperationLog();
    rendered.deferNextUnwatch(unwatch);
    rendered.deferNextOpen(reconciliation);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["unwatch"]));
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.deepEqual(rendered.operationLog(), ["unwatch"]);

    await act(async () => {
      unwatch.resolve(null);
      await unwatch.promise;
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["unwatch", "watch", "open"]));
    reconciliation.resolve(rendered.openResult());
  } finally {
    await rendered.cleanup();
  }
});

test("re-entry cancels reconciliation while watcher activation is pending", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const watcher = deferred();
    rendered.clearOperationLog();
    rendered.deferNextWatch(watcher);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["watch"]));
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));

    await act(async () => {
      watcher.resolve(null);
      await watcher.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.deepEqual(rendered.operationLog(), ["watch"]);
  } finally {
    await rendered.cleanup();
  }
});

test("navigation invalidates reconciliation while watcher activation is pending", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const watcher = deferred();
    rendered.clearOperationLog();
    rendered.deferNextWatch(watcher);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["watch"]));

    rendered.setOpenDialogPath("/tmp/other.md");
    dispatchShortcut("o");
    await waitFor(() => assert.match(rendered.host.textContent, /other\.md/));
    assert.equal(rendered.operationLog().filter((operation) => operation === "open").length, 1);

    await act(async () => {
      watcher.resolve(null);
      await watcher.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(rendered.operationLog().filter((operation) => operation === "open").length, 1);

    rendered.setOpenDialogPath("/tmp/continuity.md");
    dispatchShortcut("o");
    await waitFor(() => assert.match(rendered.host.textContent, /continuity\.md/));
    assert.equal(rendered.operationLog().filter((operation) => operation === "open").length, 2);
  } finally {
    await rendered.cleanup();
  }
});

test("an equal-byte watcher reload updates metadata without restoring a heading", async () => {
  const rendered = await renderContinuityApp();
  try {
    const main = rendered.host.querySelector("main");
    main.scrollTop = 123;
    rendered.clearOperationLog();
    await act(async () => {
      await emit("file-changed", { path: "/tmp/continuity.md" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["open"]));
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 123));
  } finally {
    await rendered.cleanup();
  }
});

test("positive focus and native resume coalesce into one reader reconciliation", async () => {
  const rendered = await renderContinuityApp();
  try {
    const reconciliation = deferred();
    const externalWords = `${rendered.diskContent()}\n\nLifecycle reader words.`;
    rendered.deferNextOpen(reconciliation);
    rendered.clearOperationLog();

    await act(async () => {
      await emit("tauri://blur");
      await emit("tauri://focus");
      await emit(APP_RESUMED_EVENT);
      await waitForReconciliationWindow();
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["open"]));

    await act(async () => {
      reconciliation.resolve(rendered.openResult(
        externalWords,
        rendered.revision() + 1,
      ));
      await reconciliation.promise;
    });
    await waitFor(() => assert.match(
      rendered.host.querySelector("article").textContent,
      /Lifecycle reader words/,
    ));
    assert.equal(
      rendered.operationLog().filter((operation) => operation === "open").length,
      1,
    );
  } finally {
    await rendered.cleanup();
  }
});

test("native resume protects an exact dirty editor buffer from external bytes", async () => {
  const rendered = await renderContinuityApp();
  try {
    const localWords = `${rendered.diskContent()}\n\nExact local lifecycle words.`;
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, localWords);
    await waitForEditorPublication();

    const reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);
    rendered.clearOperationLog();
    await act(async () => {
      await emit(APP_RESUMED_EVENT);
      await waitForReconciliationWindow();
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["open"]));

    await act(async () => {
      reconciliation.resolve(rendered.openResult(
        "# External\n\nDifferent lifecycle bytes.",
        rendered.revision() + 1,
      ));
      await reconciliation.promise;
    });
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), localWords);
    await waitFor(() => assert.match(
      rendered.host.querySelector('[aria-label^="Save warning:"]').getAttribute("aria-label"),
      /file changed outside Bindars/i,
    ));
  } finally {
    await rendered.cleanup();
  }
});

test("positive focus refreshes a clean editor through the mounted surface", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const view = findEditorView(rendered.host);
    const reconciliation = deferred();
    const externalWords = "# External\n\nClean lifecycle refresh.";
    rendered.deferNextOpen(reconciliation);
    rendered.clearOperationLog();

    await act(async () => {
      await emit("tauri://focus");
      await waitForReconciliationWindow();
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["open"]));

    await act(async () => {
      reconciliation.resolve(rendered.openResult(
        externalWords,
        rendered.revision() + 1,
      ));
      await reconciliation.promise;
    });
    assert.ok(findEditorView(rendered.host) === view);
    assert.equal(view.state.sliceDoc(), externalWords);
    assert.ok(!rendered.host.querySelector('[aria-label="Unsaved changes"]'));
    assert.ok(!rendered.host.querySelector('[aria-label^="Save warning:"]'));
  } finally {
    await rendered.cleanup();
  }
});

test("native watcher health loss uses the same reader reconciliation authority", async () => {
  const rendered = await renderContinuityApp();
  try {
    const reconciliation = deferred();
    const externalWords = `${rendered.diskContent()}\n\nWatcher fallback words.`;
    rendered.deferNextOpen(reconciliation);
    rendered.clearOperationLog();

    await act(async () => {
      await emit(FILE_WATCHER_UNAVAILABLE_EVENT, { path: "/tmp/continuity.md" });
      await waitForReconciliationWindow();
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["open"]));

    await act(async () => {
      reconciliation.resolve(rendered.openResult(
        externalWords,
        rendered.revision() + 1,
      ));
      await reconciliation.promise;
    });
    await waitFor(() => assert.match(
      rendered.host.querySelector("article").textContent,
      /Watcher fallback words/,
    ));
  } finally {
    await rendered.cleanup();
  }
});

test("watcher setup failure probes the newly opened reader through reconciliation", async () => {
  const rendered = await renderContinuityApp();
  try {
    const nextPath = "/tmp/watcher-fallback.md";
    rendered.setOpenDialogPath(nextPath);
    rendered.failNextWatch(new Error("watch setup unavailable"));
    rendered.clearOperationLog();

    dispatchShortcut("o");
    await waitFor(() => assert.match(rendered.host.textContent, /watcher-fallback\.md/));
    await waitFor(() => assert.equal(
      rendered.operationLog().filter((operation) => operation === "open").length,
      2,
    ));
    assert.deepEqual(rendered.openedPaths().slice(-2), [nextPath, nextPath]);
    assert.match(rendered.host.textContent, /Automatic file watching is unavailable/);
    rendered.clearOperationLog();
    await act(async () => { await emit(TauriEvent.WINDOW_FOCUS, true); await waitForReconciliationWindow(); });
    await waitFor(() => assert.ok(rendered.operationLog().includes("watch")));
    await waitFor(() => assert.doesNotMatch(rendered.host.textContent, /Automatic file watching is unavailable/));

  } finally {
    await rendered.cleanup();
  }
});

test("a watcher signal deferred by a canceled Open dialog reconciles the original document", async () => {
  const rendered = await renderContinuityApp();
  try {
    const openDialog = deferred();
    const reconciliation = deferred();
    const external = `${rendered.diskContent()}\n\nChanged while Open was pending.`;
    rendered.deferNextOpenDialog(openDialog);
    rendered.deferNextOpen(reconciliation);
    rendered.clearOperationLog();

    dispatchShortcut("o");
    await act(async () => Promise.resolve());
    await act(async () => {
      await emit("file-changed", { path: "/tmp/continuity.md" });
      await Promise.resolve();
    });
    assert.deepEqual(rendered.operationLog(), []);

    await act(async () => {
      openDialog.resolve(null);
      await openDialog.promise;
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["open"]));
    await act(async () => {
      reconciliation.resolve(rendered.openResult(external, rendered.revision() + 1));
      await reconciliation.promise;
    });
    await waitFor(() => assert.match(
      rendered.host.querySelector("article").textContent,
      /Changed while Open was pending/,
    ));
  } finally {
    await rendered.cleanup();
  }
});

test("a watcher signal deferred by a failed Open reconciles the retained document", async () => {
  const rendered = await renderContinuityApp();
  try {
    const failedOpen = deferred();
    const reconciliation = deferred();
    const external = `${rendered.diskContent()}\n\nChanged while Open failed.`;
    rendered.setOpenDialogPath("/tmp/other.md");
    rendered.deferNextOpen(failedOpen);
    rendered.clearOperationLog();

    dispatchShortcut("o");
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["open"]));
    await act(async () => {
      await emit("file-changed", { path: "/tmp/continuity.md" });
      await Promise.resolve();
    });
    assert.deepEqual(rendered.operationLog(), ["open"]);
    rendered.deferNextOpen(reconciliation);

    await act(async () => {
      failedOpen.reject(new Error("Open failed"));
      try { await failedOpen.promise; } catch { /* expected */ }
    });
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["open", "open"]));
    assert.equal(rendered.openedPaths().at(-1), "/tmp/continuity.md");
    await act(async () => {
      reconciliation.resolve(rendered.openResult(external, rendered.revision() + 1));
      await reconciliation.promise;
    });
    await waitFor(() => assert.match(
      rendered.host.querySelector("article").textContent,
      /Changed while Open failed/,
    ));
  } finally {
    await rendered.cleanup();
  }
});

test("presentation defers watcher reconciliation until the reader returns", async () => {
  const originalMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return false; },
  });
  const rendered = await renderContinuityApp();
  try {
    const reconciliation = deferred();
    const externalWords = `${rendered.diskContent()}\n\nExternal presentation words.`;
    rendered.deferNextOpen(reconciliation);
    rendered.clearOperationLog();

    const exportButton = rendered.host.querySelector('[aria-label="Export options"]');
    assert.ok(exportButton);
    flushSync(() => exportButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
    const presentButton = Array.from(rendered.host.querySelectorAll('[role="group"][aria-label="Export options"] button'))
      .find((button) => button.textContent.includes("Present as Slides"));
    assert.ok(presentButton);
    assert.equal(presentButton.disabled, false);
    flushSync(() => presentButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
    await waitFor(() => assert.ok(rendered.host.querySelector(".presentation-overlay")));
    await act(async () => {
      await emit("file-changed", { path: "/tmp/continuity.md" });
      await Promise.resolve();
    });
    assert.deepEqual(rendered.operationLog(), []);

    dispatchWindowKey("Escape");
    await waitFor(() => assert.deepEqual(rendered.operationLog(), ["open"]));
    await act(async () => {
      reconciliation.resolve(rendered.openResult(externalWords, rendered.revision() + 1));
      await reconciliation.promise;
    });
    await waitFor(() => assert.match(
      rendered.host.querySelector("article").textContent,
      /External presentation words/,
    ));
  } finally {
    await rendered.cleanup();
    globalThis.matchMedia = originalMatchMedia;
  }
});

test("reader progress is repopulated when its unchanged-content span remounts", async () => {
  const rendered = await renderContinuityApp();
  try {
    const main = rendered.host.querySelector("main");
    main.scrollTop = 500;
    main.dispatchEvent(new window.Event("scroll"));
    await waitFor(() => assert.match(rendered.host.querySelector("header").textContent, /31%/));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    assert.doesNotMatch(rendered.host.querySelector("header").textContent, /31%/);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    await waitFor(() => assert.match(rendered.host.querySelector("header").textContent, /31%/));
  } finally {
    await rendered.cleanup();
  }
});

test("focus mode progress is populated without the standard progress bar", async () => {
  const rendered = await renderContinuityApp();
  try {
    const main = rendered.host.querySelector("main");
    main.scrollTop = 500;
    main.dispatchEvent(new window.Event("scroll"));
    await waitFor(() => assert.match(rendered.host.querySelector("header").textContent, /31%/));

    const focusEvent = dispatchWindowKey("f", { ctrlKey: true, shiftKey: true });
    assert.equal(focusEvent.defaultPrevented, true);
    await waitFor(() => assert.ok(!rendered.host.querySelector("header")));
    assert.match(rendered.host.textContent, /31%/);
  } finally {
    await rendered.cleanup();
  }
});

test("changed reconciliation updates reader content and performs one corrective restoration", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const view = findEditorView(rendered.host);
    view.dispatch({ selection: { anchor: view.state.doc.line(5).from + 3 } });
    const reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);
    dispatchShortcut("e");
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 500));

    rendered.host.querySelector("main").scrollTop = 123;
    const externallyChanged = `${rendered.diskContent()}\n\nExternal words.`;
    await act(async () => {
      reconciliation.resolve(rendered.openResult(externallyChanged, rendered.revision() + 1));
      await reconciliation.promise;
    });
    await waitFor(() => assert.match(rendered.host.querySelector("article").textContent, /External words/));
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 500));
  } finally {
    await rendered.cleanup();
  }
});

test("annotation highlights are reapplied after an unchanged reader remount", async () => {
  await installDom();
  const { markdownArticle } = require('./_helpers/markdown-reader.cjs');
  const { collectText, rangeForOffsets } = require('../.tmp/workspace-tests/src/lib/dom-text.js');
  const { createPositionedAnchor } = require('../.tmp/workspace-tests/src/lib/text-anchoring.js');
  const source = '# First\n\nOpening words.\n\n## Second\n\nClosing words.';
  const article = markdownArticle(source); const index = collectText(article);
  const start = index.text.indexOf('Opening words');
  const anchor = await createPositionedAnchor(rangeForOffsets(index.spans, start, start + 'Opening words'.length), article, source);
  const rendered = await renderContinuityApp({
    storedHighlights: [{
      ...anchor,
      id: "opening-highlight",
      color: "yellow",
      createdAt: 1,
      nearestHeadingId: "first",
    }],
  });
  try {
    await waitFor(() => assert.equal(
      rendered.host.querySelectorAll('mark[data-highlight-id="opening-highlight"]').length,
      1,
    ));
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);
    dispatchShortcut("e");
    await waitFor(() => assert.equal(
      rendered.host.querySelectorAll('mark[data-highlight-id="opening-highlight"]').length,
      1,
    ));
    reconciliation.resolve(rendered.openResult());
  } finally {
    await rendered.cleanup();
  }
});

test("rapid re-entry supersedes stale reconciliation content and target publication", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const staleReconciliation = deferred();
    rendered.deferNextOpen(staleReconciliation);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const activeView = findEditorView(rendered.host);
    const activeText = activeView.state.sliceDoc();
    const scrollCount = rendered.scrolledIds.length;
    await act(async () => {
      staleReconciliation.resolve(rendered.openResult("# Stale external\n\nWrong reader content.", rendered.revision() + 1));
      await staleReconciliation.promise;
    });
    assert.equal(activeView.state.sliceDoc(), activeText);
    assert.equal(rendered.scrolledIds.length, scrollCount);

    const currentReconciliation = deferred();
    rendered.deferNextOpen(currentReconciliation);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.doesNotMatch(rendered.host.querySelector("article").textContent, /Wrong reader content/);
    currentReconciliation.resolve(rendered.openResult());
  } finally {
    await rendered.cleanup();
  }
});

test("ambiguous missing and unavailable reconciliation keep the reader document recoverable", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    let reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);
    dispatchShortcut("e");
    await act(async () => {
      reconciliation.reject(new Error("Permission denied"));
      try { await reconciliation.promise; } catch { /* expected */ }
    });
    await waitFor(() => assert.match(rendered.host.textContent, /Permission denied/));
    assert.ok(rendered.host.querySelector("article"));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);
    dispatchShortcut("e");
    await act(async () => {
      reconciliation.reject({
        category: "notFound",
        operation: "resolveDocument",
        message: "This file is no longer available.",
        detail: "/tmp/continuity.md: No such file or directory",
      });
      try { await reconciliation.promise; } catch { /* expected */ }
    });
    await waitFor(() => assert.match(rendered.host.textContent, /no longer available/));
    assert.doesNotMatch(rendered.host.textContent, /deleted outside Bindars/);
    assert.ok(rendered.host.querySelector("article"));
    assert.match(rendered.host.querySelector("article").textContent, /Opening words/);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);
    dispatchShortcut("e");
    await act(async () => {
      reconciliation.reject({
        category: "resourceUnavailable",
        operation: "readDocument",
        message: "The resource is temporarily unavailable, so Bindars could not read the document.",
        detail: "/tmp/continuity.md: operation timed out",
      });
      try { await reconciliation.promise; } catch { /* expected */ }
    });
    await waitFor(() => assert.match(rendered.host.textContent, /temporarily unavailable/));
    assert.doesNotMatch(rendered.host.textContent, /deleted outside Bindars/);
    assert.ok(rendered.host.querySelector("article"));
  } finally {
    await rendered.cleanup();
  }
});

test("discard and conflict reload restore the original reader anchor", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    let view = updateEditor(rendered.host, `${rendered.diskContent()}\n\n## Discarded\nWords`);
    view.dispatch({ selection: { anchor: view.state.doc.line(9).from + 3 } });
    const failedBoundarySave = deferred();
    rendered.deferNextWrite(failedBoundarySave);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(failedBoundarySave.args));
    await act(async () => {
      failedBoundarySave.reject(new Error("disk full"));
      try { await failedBoundarySave.promise; } catch { /* expected */ }
    });
    const discardDialog = await waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      assert.ok(dialog);
      return dialog;
    });
    clickButton(rendered.host, "Don't save", discardDialog);
    await waitFor(() => assert.ok(rendered.host.querySelector("#first")));
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 0));
    assert.ok(!rendered.host.querySelector("#discarded"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, `${rendered.diskContent()}\n\n## Conflicting\nUnsaved words.`);
    await waitForEditorPublication();
    rendered.conflictNextWrite();
    dispatchShortcut("s");
    const conflictDialog = await waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      assert.match(dialog.textContent, /changed outside Bindars/);
      return dialog;
    });
    clickButton(rendered.host, "Use other version", conflictDialog);
    await waitFor(() => assert.ok(rendered.host.querySelector("#first")));
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 0));
    assert.ok(!rendered.host.querySelector("#conflicting"));
  } finally {
    await rendered.cleanup();
  }
});

test("manual conflict overwrite reconfirms newer typing without exiting edit mode", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, "# Manual overwrite\n\nFirst local snapshot.");
    await waitForEditorPublication();

    rendered.conflictNextWrite();
    dispatchShortcut("s");
    const conflictDialog = await waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      assert.match(dialog.textContent, /changed outside Bindars/);
      return dialog;
    });

    const overwrite = deferred();
    rendered.deferNextWrite(overwrite);
    clickButton(rendered.host, "Keep my changes", conflictDialog);
    await waitFor(() => assert.equal(overwrite.args?.force, true));
    updateEditor(rendered.host, "# Manual overwrite\n\nNewer words typed during overwrite.");

    await act(async () => {
      overwrite.resolve({
        conflict: false,
        canonicalPath: "/tmp/continuity.md",
        name: "continuity.md",
        currentRevision: { mtimeMs: 3, size: overwrite.args.content.length, contentHash: "overwrite" },
      });
      await overwrite.promise;
    });

    const reconfirmDialog = await waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      assert.match(dialog.textContent, /Save changes to/);
      return dialog;
    });
    clickButton(rendered.host, "Save", reconfirmDialog);

    await waitFor(() => assert.match(rendered.diskContent(), /Newer words typed during overwrite/));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.ok(!document.querySelector('[role="dialog"]'));
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.equal(
      findEditorView(rendered.host).state.sliceDoc(),
      "# Manual overwrite\n\nNewer words typed during overwrite.",
    );
  } finally {
    await rendered.cleanup();
  }
});

test("exit conflict overwrite reconfirms newer typing before completing the exit", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, "# Exit overwrite\n\nFirst local snapshot.");
    await waitForEditorPublication();

    rendered.conflictNextWrite();
    dispatchShortcut("e");
    const conflictDialog = await waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      assert.match(dialog.textContent, /changed outside Bindars/);
      return dialog;
    });
    const overwrite = deferred();
    rendered.deferNextWrite(overwrite);
    clickButton(rendered.host, "Keep my changes", conflictDialog);
    await waitFor(() => assert.equal(overwrite.args?.force, true));
    updateEditor(rendered.host, "# Exit overwrite\n\nNewer words typed during overwrite.");

    await act(async () => {
      overwrite.resolve({
        conflict: false,
        canonicalPath: "/tmp/continuity.md",
        name: "continuity.md",
        currentRevision: { mtimeMs: 3, size: overwrite.args.content.length, contentHash: "overwrite" },
      });
      await overwrite.promise;
    });

    const reconfirmDialog = await waitFor(() => {
      const dialog = document.querySelector('[role="dialog"]');
      assert.match(dialog.textContent, /Save changes to/);
      return dialog;
    });
    clickButton(rendered.host, "Save", reconfirmDialog);

    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    assert.match(rendered.host.querySelector("article").textContent, /Newer words typed during overwrite/);
  } finally {
    await rendered.cleanup();
  }
});

test("a stale exit reload cannot restore into a newer virtual session", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const staleReload = deferred();
    rendered.deferNextOpen(staleReload);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    const scrollCount = rendered.scrolledIds.length;
    dispatchShortcut("n");
    await waitFor(() => assert.equal(findEditorView(rendered.host).state.sliceDoc(), ""));
    await act(async () => {
      staleReload.resolve({
        canonicalPath: "/tmp/continuity.md",
        name: "continuity.md",
        content: rendered.diskContent(),
        revision: {
          mtimeMs: rendered.revision(),
          size: rendered.diskContent().length,
          contentHash: `r${rendered.revision()}`,
        },
      });
      await Promise.resolve();
    });
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), "");
    assert.equal(rendered.scrolledIds.length, scrollCount);
  } finally {
    await rendered.cleanup();
  }
});

test("virtual save-as scopes restoration to the adopted document", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("n");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    await waitFor(() => assert.equal(rendered.host.querySelector('[aria-label="Read mode"]')?.disabled, false));
    const view = updateEditor(rendered.host, "# Virtual\n\n## Kept\nSaved after adoption.");
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from + 3 } });
    rendered.failNextDraftCreate(new Error("Draft creation unavailable for this Save As test"));
    dispatchShortcut("e");
    const dialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      return candidate;
    });
    clickButton(rendered.host, "Save", dialog);
    await waitFor(() => assert.ok(rendered.host.querySelector("#kept")));
    await waitFor(() => assert.equal(rendered.readerScrollTop(), 300));
  } finally {
    await rendered.cleanup();
  }
});

test("a link to a footnote in another file scrolls to that footnote after opening", async () => {
  // Cross-file anchors used to go through the heading lookup only, so a
  // footnote or any other non-heading fragment reported "not found".
  const rendered = await renderContinuityApp({
    initialContent: [
      "# First",
      "",
      "[Note](other.md#user-content-fn-1)",
      "",
      "## Second",
      "",
      "Text[^1]",
      "",
      "[^1]: The note",
    ].join("\n"),
  });
  try {
    const link = rendered.host.querySelector('a[href="other.md#user-content-fn-1"]');
    assert.ok(link);
    flushSync(() => {
      link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await waitFor(() => assert.match(rendered.host.textContent, /other\.md/));
    await waitFor(() => assert.equal(rendered.scrolledIds.at(-1), "user-content-fn-1"));
    assert.doesNotMatch(rendered.host.textContent, /was not found|not found/);
  } finally {
    await rendered.cleanup();
  }
});

test("cross-file and restored fragments preserve Unicode and percent-labelled footnotes", async () => {
  for (const fragment of ["user-content-fn-caf%C3%A9", "user-content-fn-%61", "user-content-fn-a", "caf%C3%A9"]) {
    const expectedId = fragment === "caf%C3%A9" ? "café" : fragment;
    const rendered = await renderContinuityApp({
      initialContent: `# Café\n\n[Next](other.md#${fragment})\n\nText[^café] [^%61] [^a]\n\n[^café]: Unicode\n\n[^%61]: Percent\n\n[^a]: Plain`,
      readySelector: "#café",
      restoreHeadingId: fragment,
    });
    try {
      await waitFor(() => assert.equal(rendered.scrolledIds.at(-1), expectedId));
      const link = rendered.host.querySelector('a[href^="other.md#"]');
      assert.ok(link);
      const count = rendered.scrolledIds.length;
      flushSync(() => link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })));
      await waitFor(() => assert.match(rendered.host.textContent, /other\.md/));
      await waitFor(() => assert.ok(rendered.scrolledIds.length > count));
      assert.equal(rendered.scrolledIds.at(-1), expectedId);
      assert.doesNotMatch(rendered.host.textContent, /was not found|not found/);
    } finally {
      await rendered.cleanup();
    }
  }
});

test("heading restoration uses the canonical path returned by open", async () => {
  const rendered = await renderContinuityApp({
    requestedPath: "/tmp/link-to-continuity.md",
    canonicalPath: "/canonical/continuity.md",
    restoreHeadingId: "second",
  });
  try {
    await waitFor(() => assert.equal(rendered.scrolledIds.at(-1), "second"));
    assert.match(rendered.host.textContent, /continuity\.md/);
  } finally {
    await rendered.cleanup();
  }
});

test("a repeated native close during autosave cannot destroy the window", async () => {
  const rendered = await renderContinuityApp();
  const write = deferred();
  const newestWords = `${rendered.diskContent()}\n\nThe words at risk during close.`;
  const saved = {
    conflict: false,
    canonicalPath: "/tmp/continuity.md",
    name: "continuity.md",
    currentRevision: { mtimeMs: 2, size: newestWords.length, contentHash: "r2" },
  };
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    rendered.deferNextWrite(write);
    updateEditor(rendered.host, newestWords);

    await act(async () => {
      await emit("tauri://close-requested");
    });
    await waitFor(() => assert.ok(write.args));
    assert.equal(write.args.path, "/tmp/continuity.md");
    assert.equal(write.args.content, newestWords);
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.ok(!document.querySelector('[role="dialog"]'));

    // The admitted close still owns the pending autosave. A repeated native
    // request must remain prevented while those words are being written.
    await act(async () => {
      await emit("tauri://close-requested");
    });
    assert.equal(rendered.windowDestroyCount(), 0);
    assert.equal(rendered.windowCloseCount(), 0);

    await act(async () => {
      rendered.setDiskContent(newestWords);
      write.resolve(saved);
      await write.promise;
    });

    await waitFor(() => assert.equal(rendered.windowCloseCount(), 1));
    assert.equal(rendered.windowDestroyCount(), 0);
    assert.equal(rendered.fileWrites().length, 1);
    assert.ok(!rendered.host.querySelector(".cm-editor"));
  } finally {
    write.resolve(saved);
    await rendered.cleanup();
  }
});

test("a dirty session begun while annotations save aborts the scheduled close", async () => {
  const annotationSave = deferred();
  const rendered = await renderContinuityApp({ annotationWrite: () => annotationSave.promise });
  try {
    await selectReaderParagraph(rendered);
    flushSync(() => rendered.host.querySelector('[aria-label="Highlight Green"]').click());
    await waitFor(() => assert.equal(rendered.annotationWrites.length, 1));

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const closingWords = `${rendered.diskContent()}\n\nWords saved before the close.`;
    updateEditor(rendered.host, closingWords);
    await act(async () => {
      await emit("tauri://close-requested");
    });
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    assert.equal(rendered.fileWrites()[0].content, closingWords);
    assert.equal(rendered.windowCloseCount(), 0);
    assert.equal(rendered.windowDestroyCount(), 0);

    // A pending autosave keeps the original editor active. Hold annotations
    // instead so a new session can begin after that editor exits, before close.
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const secondThoughts = "Second thoughts typed while annotations save";
    updateEditor(rendered.host, secondThoughts);
    await waitForEditorPublication();

    await act(async () => {
      annotationSave.resolve(null);
      await annotationSave.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    assert.equal(rendered.windowCloseCount(), 0);
    assert.equal(rendered.windowDestroyCount(), 0);
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), secondThoughts);
  } finally {
    annotationSave.resolve(null);
    window.getSelection().removeAllRanges();
    await rendered.cleanup();
  }
});

test("a session begun during the programmatic-close handoff prevents destruction", async () => {
  const rendered = await renderContinuityApp();
  const write = deferred();
  const closingWords = `${rendered.diskContent()}\n\nWords saved before the close handoff.`;
  const saved = {
    conflict: false,
    canonicalPath: "/tmp/continuity.md",
    name: "continuity.md",
    currentRevision: { mtimeMs: 2, size: closingWords.length, contentHash: "r2" },
  };
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    rendered.deferNextWrite(write);
    updateEditor(rendered.host, closingWords);
    await act(async () => {
      await emit("tauri://close-requested");
    });
    await waitFor(() => assert.ok(write.args));
    assert.equal(write.args.path, "/tmp/continuity.md");
    assert.equal(write.args.content, closingWords);
    assert.equal(rendered.windowCloseCount(), 0);

    await act(async () => {
      rendered.setDiskContent(closingWords);
      write.resolve(saved);
      await write.promise;
    });
    await waitFor(() => assert.equal(rendered.windowCloseCount(), 1));

    // Tauri has accepted appWindow.close(), but its resulting close-requested
    // callback has not reached the WebView yet. A new session in this handoff
    // window must still cancel destruction.
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const handoffWords = "Words typed after close IPC but before its callback";
    updateEditor(rendered.host, handoffWords);

    await act(async () => {
      await emit("tauri://close-requested");
    });

    assert.equal(rendered.windowDestroyCount(), 0);
    assert.equal(rendered.windowCloseCount(), 1);
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), handoffWords);
  } finally {
    write.resolve(saved);
    await rendered.cleanup();
  }
});

const paletteWorkspaceFiles = ["Alpha.md", "Beta.md"].map((name) => ({
  path: `/tmp/${name}`, relPath: name, name, mtimeMs: 1, size: 10,
}));

test("palette pointer result opens the chosen file while the combobox owns keyboard selection", async () => {
  const rendered = await renderContinuityApp({ workspaceFiles: paletteWorkspaceFiles });
  try {
    dispatchShortcut("k");
    await waitFor(() => assert.ok([...document.querySelectorAll('.command-palette-shell [role="option"]')].some(row => row.textContent.includes('Beta.md'))));
    const second = [...document.querySelectorAll('.command-palette-shell [role="option"]')].find(row => row.textContent.includes('Beta.md'));
    assert.equal(document.querySelector('.command-palette-shell input').getAttribute('role'),'combobox');
    flushSync(() => second.click());
    await waitFor(() => assert.equal(rendered.openedPaths().at(-1), "/tmp/Beta.md"));
  } finally { await rendered.cleanup(); }
});

test("palette input retains arrow selection and Enter activation", async () => {
  const rendered = await renderContinuityApp({ workspaceFiles: paletteWorkspaceFiles });
  try {
    dispatchShortcut("k");
    await waitFor(() => assert.ok(document.querySelectorAll('.command-palette-shell [role="option"]').length >= 2));
    const input = document.querySelector('.command-palette-shell input');
    assert.equal(dispatchElementKey(input, "ArrowDown").defaultPrevented, true);
    assert.ok(document.activeElement === input);
    assert.equal(document.querySelectorAll('.command-palette-shell [role="option"]')[1].getAttribute("aria-selected"), "true");
    const selected = document.getElementById(input.getAttribute('aria-activedescendant'));
    const expectedName = selected.textContent.includes('Beta.md') ? 'Beta.md' : 'Alpha.md';
    assert.equal(dispatchElementKey(input, "Enter").defaultPrevented, true);
    await waitFor(() => assert.equal(rendered.openedPaths().at(-1), `/tmp/${expectedName}`));
  } finally { await rendered.cleanup(); }
});

test("App preserves shortcuts under Cmd+K and dismisses one dialog per Escape", async () => {
  const rendered = await renderEditorApp({ startNew: false });
  try {
    const opener = rendered.host.querySelector("button");
    opener.focus();
    dispatchShortcut("?");
    const close = document.querySelector('[role="dialog"] button');
    assert.ok(document.activeElement === close);
    dispatchShortcut("k");
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 2);
    dispatchElementKey(document.activeElement, "Escape");
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
    assert.ok(document.activeElement === close);
    dispatchElementKey(close, "Escape");
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 0);
    assert.ok(document.activeElement === opener);
  } finally { await rendered.cleanup(); }
});

async function renderNativePrintApp(t, options) {
  const invocation = require("../.tmp/workspace-tests/src/lib/print-invocation.js");
  const operation = deferred();
  t.mock.method(invocation, "hasNativePrintCompletion", () => true);
  const invoke = t.mock.method(invocation, "invokePrint", () => operation.promise);
  await installDom();
  const originalMatchMedia = window.matchMedia.bind(window);
  const media = new window.EventTarget();
  media.matches = false;
  t.mock.method(window, "matchMedia", (query) => query === "print" ? media : originalMatchMedia(query));
  const view = await renderPrintApp(t, options);
  t.after(async () => {
    media.matches = false;
    await act(async () => {
      operation.resolve();
      window.dispatchEvent(new window.Event("afterprint"));
    });
  });
  return { ...view, operation, invoke, media };
}

for (const ending of ["preparation cancellation", "native completion", "browser afterprint"]) {
  test(`print progress is repopulated after ${ending} without another scroll`, async (t) => {
    const view = ending === "native completion" ? await renderNativePrintApp(t) : await renderPrintApp(t);
    const main = view.host.querySelector("main");
    const progressText = () => view.host.querySelector(".document-header-detail .text-right")?.textContent;
    const progressBar = () => view.host.querySelector(".origin-left")?.style.transform;
    main.scrollTop = 500;
    main.dispatchEvent(new window.Event("scroll"));
    await waitFor(() => assert.equal(progressText(), "31%"));
    const beforeBar = progressBar();
    assert.equal(beforeBar, "scaleX(0.3125)");

    view.print.mock.mockImplementation(() => window.dispatchEvent(new window.Event("beforeprint")));
    await act(async () => dispatchShortcut("p"));
    assert.ok(view.host.querySelector("header") === null);
    if (ending === "preparation cancellation") {
      await act(async () => clickButton(view.host, "Cancel", view.host.querySelector(".print-status")));
    } else {
      await act(async () => view.pending[0].resolve());
      await act(async () => {
        if (ending === "native completion") view.operation.resolve();
        else window.dispatchEvent(new window.Event("afterprint"));
      });
    }

    await waitFor(() => assert.equal(progressText(), "31%"));
    assert.equal(progressBar(), beforeBar);
    assert.ok(view.host.querySelector("main") === main);
    assert.equal(main.scrollTop, 500);
  });
}

for (const browserEvents of [true, false]) {
  test(`native printing waits for both completion and media exit (browser events: ${browserEvents})`, async (t) => {
    const helpers = require("../.tmp/workspace-tests/src/lib/print-export.js");
    const factory = helpers.createPrintCleanupController;
    let checkpoint;
    t.mock.method(helpers, "createPrintCleanupController", (cleanup) => factory(cleanup, 30_000,
      (callback) => { checkpoint = callback; return 1; }, () => {}));
    const view = await renderNativePrintApp(t);
    await act(async () => dispatchShortcut("p"));
    await act(async () => view.pending[0].resolve());
    assert.equal(view.invoke.mock.callCount(), 1);
    await act(async () => checkpoint());
    assert.ok(view.host.querySelector("header") === null, "false media while IPC is pending is not completion");
    view.media.matches = true;
    if (browserEvents) await act(async () => window.dispatchEvent(new window.Event("beforeprint")));
    await act(async () => {
      checkpoint(); checkpoint();
      window.dispatchEvent(new window.Event("afterprint"));
      window.dispatchEvent(new window.Event("focus"));
      dispatchShortcut("p");
    });
    assert.ok(view.host.querySelector("header") === null);
    assert.equal(view.invoke.mock.callCount(), 1);
    await act(async () => view.operation.resolve());
    assert.ok(view.host.querySelector("header") === null, "native completion must not override active print media");
    view.media.matches = false;
    await act(async () => {
      if (browserEvents) view.media.dispatchEvent(new window.Event("change"));
      else checkpoint();
    });
    assert.ok(view.host.querySelector("header"));
    assert.equal(document.body.hasAttribute("data-printing"), false);
  });
}

test("native setup errors recover without browser events and allow retry", async (t) => {
  const view = await renderNativePrintApp(t);
  await act(async () => dispatchShortcut("p"));
  await act(async () => view.pending[0].resolve());
  await act(async () => view.operation.reject(new Error("No native window")));
  assert.ok(view.host.querySelector("header"));
  assert.match(view.host.textContent, /Couldn't print document/);
  view.invoke.mock.mockImplementation(() => Promise.resolve());
  await act(async () => dispatchShortcut("p"));
  await act(async () => view.pending[1].resolve());
  assert.equal(view.invoke.mock.callCount(), 2);
  assert.ok(view.host.querySelector("header"));
});

test("print protects the reader from shortcuts, native opens, close and watcher reloads", async (t) => {
  const view = await renderNativePrintApp(t);
  const original = view.host.querySelector("article").textContent;
  await act(async () => dispatchShortcut("p"));
  await act(async () => view.pending[0].resolve());
  await act(async () => {
    dispatchShortcut("e"); dispatchShortcut("n");
    dispatchShortcut("t", { shiftKey: true });
    dispatchWindowKey("F5");
    view.setPendingNativeOpenPath("/tmp/other.md");
    await emit("bindars://native-open-available");
    await emit(TauriEvent.WINDOW_CLOSE_REQUESTED);
    view.setDiskContent("# Changed during printing");
    await emit("file-changed", { path: "/tmp/continuity.md" });
    await waitForReconciliationWindow();
  });
  assert.ok(view.host.querySelector("header") === null);
  assert.ok(view.host.querySelector(".cm-editor") === null);
  assert.ok(view.host.querySelector(".presentation-overlay") === null);
  assert.equal(view.host.querySelector("article").textContent, original);
  assert.equal(view.windowCloseCount(), 0);
  assert.equal(view.windowDestroyCount(), 0);
  assert.match(view.host.textContent, /Close the print dialog/);
  await act(async () => view.operation.resolve());
  await waitFor(() => assert.ok(view.host.querySelector("#changed-during-printing")));
  assert.ok(view.host.querySelector("header"));
});

test("a native quit request still exits through the guard while a print is invoked", async (t) => {
  const view = await renderNativePrintApp(t);
  await act(async () => dispatchShortcut("p"));
  await act(async () => view.pending[0].resolve());
  assert.ok(view.host.querySelector("header") === null);
  await act(async () => emit("bindars://quit-requested"));
  await waitFor(() => assert.equal(view.guardedExitCount(), 1));
  assert.equal(view.windowDestroyCount(), 0);
  assert.doesNotMatch(view.host.textContent, /Try quitting again/);
  // The mocked exit does not terminate, so the print session itself is untouched.
  assert.ok(view.host.querySelector("header") === null);
  assert.equal(document.body.getAttribute("data-printing"), "true");
});

test("an already running watcher probe cannot replace the printed reader", async (t) => {
  const view = await renderNativePrintApp(t);
  const probe = deferred();
  view.deferNextOpen(probe);
  await act(async () => {
    await emit("file-changed", { path: "/tmp/continuity.md" });
    await waitForReconciliationWindow();
  });
  await act(async () => dispatchShortcut("p"));
  await act(async () => view.pending[0].resolve());
  view.setDiskContent("# Delayed reload");
  await act(async () => probe.resolve(view.openResult("# Delayed reload", 2)));
  assert.ok(view.host.querySelector("#first"));
  assert.ok(view.host.querySelector("header") === null);
  await act(async () => view.operation.resolve());
  await waitFor(() => assert.ok(view.host.querySelector("#delayed-reload")));
});

test("late theme and settings hydration wait until printing ends", async (t) => {
  const theme = deferred();
  const settings = deferred();
  const view = await renderNativePrintApp(t, { themeRead: theme.promise, settingsRead: settings.promise });
  const originalTheme = document.documentElement.getAttribute("data-theme");
  const originalStyle = view.host.querySelector("main").getAttribute("style");
  await act(async () => dispatchShortcut("p"));
  await act(async () => view.pending[0].resolve());
  await act(async () => {
    theme.resolve("dark");
    settings.resolve({ fontSize: 24 });
  });
  assert.equal(document.documentElement.getAttribute("data-theme"), originalTheme);
  assert.equal(view.host.querySelector("main").getAttribute("style"), originalStyle);
  assert.ok(view.host.querySelector("header") === null);
  await act(async () => view.operation.resolve());
  assert.equal(document.documentElement.getAttribute("data-theme"), "dark");
  assert.ok(view.host.querySelector("header"));
});

test("unmount does not release native ownership before operation and media end", async (t) => {
  const view = await renderNativePrintApp(t);
  await act(async () => dispatchShortcut("p"));
  await act(async () => view.pending[0].resolve());
  view.media.matches = true;
  await view.cleanup();
  assert.equal(document.body.getAttribute("data-printing"), "true");
  await act(async () => view.operation.resolve());
  assert.equal(document.body.getAttribute("data-printing"), "true");
  view.media.matches = false;
  await act(async () => view.media.dispatchEvent(new window.Event("change")));
  assert.equal(document.body.hasAttribute("data-printing"), false);
});

function setPaletteQuery(input, value) {
  const propsKey = Object.keys(input).find(key => key.startsWith('__reactProps$'));
  flushSync(() => input[propsKey].onChange({ target: { value } }));
}

async function waitForPaletteSearch() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
}

test('typing a new palette query and immediately pressing Enter never opens the previous result', async () => {
  const view = await renderContinuityApp({ workspaceFiles: paletteWorkspaceFiles });
  try {
    dispatchShortcut('k');
    await waitFor(() => assert.ok(document.querySelectorAll('.command-palette-shell [role="option"]').length >= 2));
    const input = document.querySelector('.command-palette-shell input');
    setPaletteQuery(input, 'Alpha');
    await waitForPaletteSearch();
    const before = view.openedPaths().length;
    setPaletteQuery(input, 'Beta');
    dispatchElementKey(input, 'Enter');
    assert.equal(view.openedPaths().length, before);
    assert.equal(document.querySelectorAll('.command-palette-shell [role="option"]').length, 0);
    await waitForPaletteSearch();
    dispatchElementKey(input, 'Enter');
    await waitFor(() => assert.equal(view.openedPaths().at(-1), '/tmp/Beta.md'));
  } finally { await view.cleanup(); }
});

for (const [indexedHeading, currentHeading, missing] of [
  ['Old', 'New', true], ['Current', 'Current', false],
]) {
  test(`same-file palette heading ${missing ? 'reports a missing target' : 'scrolls without reading again'}`, async () => {
    const view = await renderContinuityApp({
      requestedPath: '/tmp/Alpha.md', initialContent: `# ${currentHeading}`,
      readySelector: `#${currentHeading.toLowerCase()}`, workspaceFiles: [paletteWorkspaceFiles[0]],
      workspaceContent: `# ${indexedHeading}`,
    });
    try {
      dispatchShortcut('k');
      await waitFor(() => assert.ok(document.querySelectorAll('.command-palette-shell [role="option"]').length >= 1));
      setPaletteQuery(document.querySelector('.command-palette-shell input'), indexedHeading);
      await waitForPaletteSearch();
      const row = document.querySelector('[aria-label^="Passages in"] button');
      assert.ok(row);
      const before = view.openedPaths().length;
      view.scrolledIds.length = 0;
      flushSync(() => row.click());
      if (missing) await waitFor(() => assert.match(view.host.textContent, /passage has changed/));
      else await waitFor(() => assert.ok(view.host.querySelector("mark.search-highlight-active")));
      assert.equal(view.openedPaths().length, before);
      assert.ok(!document.querySelector('.command-palette-shell'));
    } finally { await view.cleanup(); }
  });
}

test('cross-file workspace heading opens the requested document and scrolls its rendered heading', async () => {
  const content = '# snake_case\n\n## Second heading\n\nBody text';
  const view = await renderContinuityApp({
    initialContent: content, readySelector: '#snake_case',
    workspaceFiles: [paletteWorkspaceFiles[0]], workspaceContent: content,
  });
  try {
    dispatchShortcut('k');
    await waitFor(() => assert.ok(document.querySelectorAll('.command-palette-shell [role="option"]').length >= 1));
    setPaletteQuery(document.querySelector('.command-palette-shell input'), 'Second heading');
    await waitForPaletteSearch();
    const alpha = Array.from(document.querySelectorAll('.command-palette-shell [role="option"]')).find(row => row.textContent.includes('Alpha.md'));
    assert.ok(alpha);
    const alphaIndex = Array.from(alpha.parentElement.children).indexOf(alpha);
    for (let index = 0; index < alphaIndex; index++) dispatchElementKey(document.querySelector('.command-palette-shell input'), 'ArrowDown');
    const row = document.querySelector('[aria-label="Passages in Alpha.md"] button');
    assert.ok(row);
    view.scrolledIds.length = 0;
    flushSync(() => row.click());
    await waitFor(() => assert.equal(view.openedPaths().at(-1), '/tmp/Alpha.md'));
    await waitFor(() => assert.match(view.host.querySelector('mark.search-highlight-active')?.textContent || '', /Second heading/));
    assert.equal(view.host.querySelector('input[aria-label="Search in document"]')?.value, 'second heading');
    assert.doesNotMatch(view.host.textContent, /not found/);
  } finally { await view.cleanup(); }
});

test('a deleted workspace result preserves the current document and reports the open failure', async () => {
  const view = await renderContinuityApp({ workspaceFiles: [paletteWorkspaceFiles[0]] });
  try {
    dispatchShortcut('k');
    await waitFor(() => assert.ok(document.querySelectorAll('.command-palette-shell [role="option"]').length >= 1));
    const pending = deferred();
    view.deferNextOpen(pending);
    flushSync(() => Array.from(document.querySelectorAll('.command-palette-shell [role="option"]')).find(row => row.textContent.includes('Alpha.md')).click());
    await waitFor(() => assert.ok(pending.args));
    await act(async () => pending.reject({
      category: 'notFound', operation: 'resolveDocument',
      message: 'The selected document no longer exists.', detail: 'deleted fixture',
    }));
    await waitFor(() => assert.match(view.host.textContent, /no longer exists/));
    assert.ok(view.host.querySelector('#second'));
  } finally { await view.cleanup(); }
});

test("save-and-exit with an unmoved caret preserves the original reader offset", async () => {
  const rendered = await renderContinuityApp();
  try {
    rendered.positionReaderAtFirst();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const view = findEditorView(rendered.host);
    assert.equal(view.state.selection.main.head, 2);
    flushSync(() => view.dispatch({ changes: { from: 2, to: 7, insert: "Intro" } }));
    assert.equal(view.state.selection.main.head, 2, "caret stays at the initial target");
    const reconciliation = deferred();
    rendered.deferNextOpen(reconciliation);
    dispatchEditorKey(rendered.host, "Escape");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.match(rendered.host.querySelector("h1").textContent, /Intro/);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(rendered.readerScrollTop(), 0);
    reconciliation.resolve(rendered.openResult(rendered.diskContent(), rendered.revision()));
  } finally {
    await rendered.cleanup();
  }
});

for (const format of ['legacy array', 'versioned']) {
for (const startup of ['native', 'session', 'A then B', 'legacy migration']) {
  if (format === 'versioned' && startup === 'legacy migration') continue;
  test(`recent startup preservation: ${startup} (${format}) waits for history and records the current document`, async () => {
    const held = deferred();
    const old = { path: '/tmp/old.md', name: 'old.md', openedAt: 1, lastHeadingId: startup === 'legacy migration' ? 'user-content-intro' : 'intro' };
    const stored = format === 'versioned' ? { version: 1, files: [old] } : [old];
    let released = false;
    const history = { version: startup === 'legacy migration' ? 2 : 3, value: stored, writes: [], read: () => released ? structuredClone(history.value) : held.promise };
    const rendered = await renderContinuityApp({
      requestedPath: '/tmp/new.md',
      ...(startup === 'session' ? { restoreHeadingId: 'second' } : {}),
      recentStorage: history, readySelector: null,
    });
    try {
      await waitFor(() => assert.ok(rendered.openedPaths().includes('/tmp/new.md')));
      // Let document publication finish while the history read remains held.
      await act(async () => { await new Promise(setImmediate); });
      if (startup === 'A then B') {
        rendered.setPendingNativeOpenPath('/tmp/newer.md');
        await act(async () => { await emit('bindars://native-open-available'); });
        await waitFor(() => assert.ok(rendered.openedPaths().includes('/tmp/newer.md')));
        await act(async () => { await new Promise(setImmediate); });
      }
      assert.deepEqual(history.writes.filter(w => w.key === 'recent-files'), []);
      assert.deepEqual(history.value, stored);
      released = true;
      await act(async () => { held.resolve(stored); });
      const current = startup === 'A then B' ? '/tmp/newer.md' : '/tmp/new.md';
      await waitFor(() => assert.deepEqual(history.durable.files.map(f => f.path), [current, '/tmp/old.md']));
      assert.equal(history.durable.files[1].lastHeadingId, 'intro');
      assert.ok(rendered.host.querySelector('article'));
      assert.ok(history.writes.filter(w => w.key === 'recent-files').every(w => !w.value.files.some(f => f.path === '/tmp/new.md') || startup !== 'A then B'));
    } finally { await rendered.cleanup(); }
  });
}
}
for (const failure of ['history read', 'conversion write', 'unknown format']) {
  test(`recent startup preservation: ${failure} leaves an available app without first-run inference`, async () => {
    const original = failure === 'unknown format' ? { future: [] } : [{ path: '/tmp/old.md', name: 'old.md', openedAt: 1, lastHeadingId: 'user-content-intro' }];
    const history = { version: failure === 'conversion write' ? 2 : 3, value: original, durable: structuredClone(original), writes: [],
      writeError: failure === 'conversion write' ? Error('conversion write rejected') : null, read: () => {
      if (failure === 'history read') throw Error('history unavailable');
      return original;
    } };
    const expectedWrites = failure === 'conversion write'
      ? [{ key: 'recent-files', value: { version: 1, files: [{ ...original[0], lastHeadingId: 'intro' }] } }]
      : [];
    const rendered = await renderContinuityApp({ initialNativePath: null, recentStorage: history, readySelector: null });
    try {
      await waitFor(() => assert.ok(rendered.host.querySelector('.empty-state-content')));
      assert.match(rendered.host.textContent, /Recent history is unavailable/);
      assert.doesNotMatch(rendered.host.textContent, /Welcome fixture|No recent files/);
      assert.deepEqual(history.writes.filter(w => ['recent-files', 'hasSeenWelcome'].includes(w.key)).map(({ key, value }) => ({ key, value })), expectedWrites);
      assert.deepEqual(history.durable, original);
      rendered.setPendingNativeOpenPath('/tmp/readable.md');
      await act(async () => { await emit('bindars://native-open-available'); });
      await waitFor(() => assert.ok(rendered.host.querySelector('article')));
      dispatchShortcut('b');
      await waitFor(() => assert.ok(rendered.host.querySelector('aside')));
      assert.match(rendered.host.querySelector('aside').textContent, /Recent history is unavailable/);
      assert.deepEqual(history.value, original);
      assert.deepEqual(history.writes.filter(w => ['recent-files', 'hasSeenWelcome'].includes(w.key)).map(({ key, value }) => ({ key, value })), expectedWrites);
      assert.deepEqual(history.durable, original);
    } finally { await rendered.cleanup(); }
  });
}

test('recent startup preservation: verified absent history stays on EmptyState without welcome writes', async () => {
  const history = { version: 3, value: null, writes: [] };
  const rendered = await renderContinuityApp({ initialNativePath: null, recentStorage: history, readySelector: null });
  try {
    await waitFor(() => assert.ok(rendered.host.querySelector('.empty-state-content')));
    assert.doesNotMatch(rendered.host.textContent, /Welcome fixture/);
    assert.ok(!history.writes.some(w => w.key === 'hasSeenWelcome'));
    assert.deepEqual(history.writes.filter(w => w.key === 'recent-files'), []);
  } finally { await rendered.cleanup(); }
});

const keyboardSlides = '# First\n\n[**Jump**](#first)\n\n```text\ncopy me\n```\n\n---\n\n# Second\n\nMore words.\n\n---\n\n# Third\n\nLast words.';

async function renderKeyboardPresentation(t) {
  const originalMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = window.matchMedia.bind(window);
  t.after(() => { globalThis.matchMedia = originalMatchMedia; });
  return renderContinuityApp({ initialContent: keyboardSlides, readySelector: '#first' });
}

for (const key of ['Enter', ' ']) {
  test(`presentation key ownership: Exit retains ${JSON.stringify(key)} activation, including nested targets`, async (t) => {
    const rendered = await renderKeyboardPresentation(t);
    try {
      dispatchWindowKey('F5');
      const overlay = await waitFor(() => rendered.host.querySelector('.presentation-overlay') || assert.fail('missing presentation'));
      const exit = rendered.host.querySelector('button[title^="Exit presentation"]');
      const child = document.createElement('span'); child.textContent = 'nested'; exit.append(child);
      exit.focus();
      for (const target of [exit, child]) {
        assert.equal(dispatchElementKey(target, key).defaultPrevented, false);
        assert.ok(overlay.querySelector('#first'));
      }
      // happy-dom does not synthesize key-to-click; verify the retained native
      // default separately from the real Exit callback. Native activation is R9.
      flushSync(() => exit.click());
      assert.ok(!rendered.host.querySelector('.presentation-overlay'));
    } finally { await rendered.cleanup(); }
  });
}

test('presentation key ownership: links and copy buttons retain activation without advancing slides', async (t) => {
  const rendered = await renderKeyboardPresentation(t);
  try {
    dispatchWindowKey('F5');
    const overlay = await waitFor(() => rendered.host.querySelector('.presentation-overlay') || assert.fail('missing presentation'));
    const link = overlay.querySelector('a[href="#first"]');
    link.focus();
    for (const target of [link, link.querySelector('strong')]) {
      assert.equal(dispatchElementKey(target, 'Enter').defaultPrevented, false);
      assert.ok(overlay.querySelector('#first'));
    }
    rendered.scrolledIds.length = 0;
    flushSync(() => link.click());
    assert.deepEqual(rendered.scrolledIds, ['first']);
    assert.ok(overlay.querySelector('#first'));
    const copy = overlay.querySelector('button');
    assert.ok(copy);
    for (const key of ['Enter', ' ']) {
      copy.focus();
      assert.equal(dispatchElementKey(copy, key).defaultPrevented, false);
      assert.ok(overlay.querySelector('#first'));
    }
  } finally { await rendered.cleanup(); }
});

test('presentation key ownership: editable controls retain navigation keys and Escape still exits', async (t) => {
  const rendered = await renderKeyboardPresentation(t);
  try {
    dispatchWindowKey('F5');
    const overlay = await waitFor(() => rendered.host.querySelector('.presentation-overlay') || assert.fail('missing presentation'));
    // Renderer policy does not normally emit editable slide controls. Exercise
    // the actual App event boundary with synthetic descendants for that contract.
    for (const tag of ['input', 'textarea', 'select', 'div']) {
      const control = document.createElement(tag);
      let target = control;
      if (tag === 'div') {
        control.contentEditable = 'true';
        target = document.createElement('span'); control.append(target);
      }
      overlay.append(control); control.focus();
      for (const key of ['Enter', ' ', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End', 'Backspace']) {
        assert.equal(dispatchElementKey(target, key).defaultPrevented, false, `${tag} owns ${key}`);
        assert.ok(overlay.querySelector('#first'));
      }
      control.remove();
    }
    assert.equal(dispatchElementKey(overlay, 'Escape').defaultPrevented, true);
    assert.ok(!rendered.host.querySelector('.presentation-overlay'));
  } finally { await rendered.cleanup(); }
});

test('presentation key ownership: background navigation, bounds and IME protection remain intact', async (t) => {
  const rendered = await renderKeyboardPresentation(t);
  try {
    dispatchWindowKey('F5');
    const overlay = await waitFor(() => rendered.host.querySelector('.presentation-overlay') || assert.fail('missing presentation'));
    for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ['Escape', 'Enter', ' ', 'ArrowRight', 'End']) {
        assert.equal(dispatchElementKey(overlay, key, composition).defaultPrevented, false);
        assert.ok(overlay.querySelector('#first'));
      }
    }
    // Code/pre are pointer-selection exemptions, not keyboard controls.
    const code = overlay.querySelector('code');
    assert.equal(dispatchElementKey(code, 'Enter').defaultPrevented, true);
    assert.ok(overlay.querySelector('#second'));
    for (const [key, heading] of [
      ['Home', 'first'], ['ArrowLeft', 'first'], ['Backspace', 'first'],
      ['ArrowDown', 'second'], ['ArrowRight', 'third'], ['Enter', 'third'],
      ['ArrowUp', 'second'], [' ', 'third'], ['Home', 'first'], ['End', 'third'],
    ]) {
      assert.equal(dispatchElementKey(overlay, key).defaultPrevented, true);
      assert.ok(overlay.querySelector(`#${heading}`), `${key} selects ${heading}`);
    }
    dispatchElementKey(overlay, 'Escape');
    assert.ok(!rendered.host.querySelector('.presentation-overlay'));
  } finally { await rendered.cleanup(); }
});

for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
  test(`App IME ownership: ${Object.keys(composition)[0]} preserves Quick switcher and document search`, async () => {
    const rendered = await renderContinuityApp();
    try {
      dispatchShortcut('k');
      const palette = await waitFor(() => document.querySelector('[role="dialog"] input') || assert.fail('missing switcher'));
      assert.equal(dispatchElementKey(palette, 'Escape', composition).defaultPrevented, false);
      assert.ok(palette.isConnected);
      dispatchElementKey(palette, 'Escape');
      assert.ok(!document.querySelector('[role="dialog"]'));
      dispatchShortcut('f');
      const search = await waitFor(() => rendered.host.querySelector('input[aria-label="Search in document"]') || assert.fail('missing search'));
      const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      flushSync(() => { setValue.call(search, 'words'); search.dispatchEvent(new Event('input', { bubbles: true })); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); });
      await waitFor(() => assert.match(rendered.host.querySelector('.search-bar').textContent, /1 of 2/));
      for (const [key, shiftKey] of [['Enter', false], ['Enter', true], ['Escape', false]]) {
        assert.equal(dispatchElementKey(search, key, { ...composition, shiftKey }).defaultPrevented, false);
        assert.ok(search.isConnected);
        assert.match(rendered.host.querySelector('.search-bar').textContent, /1 of 2/);
      }
      dispatchElementKey(search, 'Enter');
      assert.match(rendered.host.querySelector('.search-bar').textContent, /2 of 2/);
      dispatchElementKey(search, 'Enter', { shiftKey: true });
      assert.match(rendered.host.querySelector('.search-bar').textContent, /1 of 2/);
      dispatchElementKey(search, 'Escape');
      assert.ok(!rendered.host.querySelector('.search-bar'));
    } finally { await rendered.cleanup(); }
  });
}

function trackReaderReturn(rendered) {
  const main = rendered.host.querySelector('main');
  const focus = main.focus.bind(main);
  const calls = [];
  main.focus = (options) => { calls.push({ options, scrollTop: main.scrollTop }); focus(options); };
  return { main, calls };
}

for (const route of ['keyboard', 'toolbar', 'no-anchor', 'focus-mode']) {
  test(`reader focus return: clean ${route} exit restores focus without changing restored position`, async t => {
    if (route === 'no-anchor') {
      const positions = require('../.tmp/workspace-tests/src/lib/editor-position.js');
      t.mock.method(positions, 'captureReaderAnchor', () => null);
    }
    if (route === 'focus-mode') {
      const original = globalThis.matchMedia;
      globalThis.matchMedia = window.matchMedia.bind(window);
      t.after(() => { globalThis.matchMedia = original; });
    }
    const rendered = await renderContinuityApp();
    try {
      const { main, calls } = trackReaderReturn(rendered);
      if (route === 'focus-mode') {
        dispatchWindowKey('f', { ctrlKey: true, shiftKey: true });
        assert.ok(!rendered.host.querySelector('header'), 'focus mode must engage before testing its editor return');
      }
      main.scrollTop = route === 'no-anchor' ? 0 : 350;
      dispatchShortcut('e');
      await waitFor(() => assert.ok(rendered.host.querySelector('.cm-editor')));
      if (route === 'toolbar') {
        const toggle = rendered.host.querySelector('[aria-label="Read mode"]');
        toggle.focus(); flushSync(() => toggle.click());
      } else dispatchEditorKey(rendered.host, 'Escape');
      await waitFor(() => assert.ok(rendered.host.querySelector('article')));
      assert.ok(document.activeElement === main);
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].options, { preventScroll: true });
      assert.equal(main.scrollTop, calls[0].scrollTop);
    } finally { await rendered.cleanup(); }
  });
}

for (const route of ['saved', 'confirmed-save', 'discard', 'conflict-reload', 'conflict-overwrite', 'failed-exit', 'cancel']) {
  test(`reader focus return: toolbar ${route} honors dialog cleanup and editor ownership`, async () => {
    const rendered = await renderContinuityApp();
    try {
      const { main, calls } = trackReaderReturn(rendered);
      const original = rendered.diskContent();
      dispatchShortcut('e');
      await waitFor(() => assert.ok(rendered.host.querySelector('.cm-editor')));
      updateEditor(rendered.host, `${original}\n\nR4 edits.`);
      await waitForEditorPublication();
      if (route.startsWith('conflict-')) rendered.conflictNextWrite();
      else if (route !== 'saved') rendered.failNextFileWrite(new Error('R4 injected save failure'));
      const toggle = rendered.host.querySelector('[aria-label="Read mode"]');
      toggle.focus(); flushSync(() => toggle.click());
      if (route !== 'saved') {
        const dialog = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail('missing save decision'));
        assert.equal(calls.length, 0);
        if (route === 'cancel') dispatchElementKey(dialog, 'Escape');
        else {
          if (route === 'failed-exit') rendered.failNextFileWrite(new Error('R4 repeated failure'));
          const choice = { 'confirmed-save': 'Save', 'failed-exit': 'Save', 'conflict-reload': 'Use other version', 'conflict-overwrite': 'Keep my changes', discard: "Don't save" }[route];
          clickButton(rendered.host, choice, dialog);
        }
      }
      if (route === 'cancel' || route === 'failed-exit') {
        await act(async () => { await Promise.resolve(); });
        assert.ok(rendered.host.querySelector('.cm-editor'));
        assert.match(findEditorView(rendered.host).state.sliceDoc(), /R4 edits/);
        assert.equal(calls.length, 0);
        assert.equal(rendered.diskContent(), original);
      } else {
        await waitFor(() => assert.ok(rendered.host.querySelector('article')));
        assert.ok(document.activeElement === main, 'reader wins after the real DialogFrame opener cleanup');
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].options, { preventScroll: true });
        if (['saved', 'confirmed-save', 'conflict-overwrite'].includes(route)) assert.match(rendered.diskContent(), /R4 edits/);
        else assert.equal(rendered.diskContent(), original);
      }
    } finally { await rendered.cleanup(); }
  });
}

for (const route of ['Escape', 'button', 'editor']) {
  test(`reader focus return: search ${route} returns only to its intended surface`, async () => {
    const rendered = await renderContinuityApp();
    try {
      const { main, calls } = trackReaderReturn(rendered);
      main.scrollTop = 200;
      dispatchShortcut('f');
      const input = await waitFor(() => rendered.host.querySelector('input[aria-label="Search in document"]') || assert.fail('missing search'));
      if (route === 'editor') dispatchShortcut('e');
      else if (route === 'button') {
        const close = rendered.host.querySelector('[aria-label="Close search"]'); close.focus(); flushSync(() => close.click());
      } else dispatchElementKey(input, 'Escape');
      assert.ok(!rendered.host.querySelector('.search-bar'));
      if (route === 'editor') {
        await waitFor(() => assert.ok(rendered.host.querySelector('.cm-editor')));
        assert.ok(findEditorView(rendered.host).hasFocus);
        assert.equal(calls.length, 0);
      } else {
        assert.ok(document.activeElement === main);
        assert.deepEqual(calls, [{ options: { preventScroll: true }, scrollTop: 200 }]);
        assert.equal(main.scrollTop, 200);
      }
    } finally { await rendered.cleanup(); }
  });
}

for (const mode of ['Find', 'Edit']) {
  for (const visible of [false, true]) {
    test(`Recent hover leaves ${mode} Escape working on the first press (details visible=${visible})`, async () => {
      const rendered = await renderContinuityApp({ sidebarRead: Promise.resolve(true) });
      try {
        dispatchShortcut(mode === 'Find' ? 'f' : 'e');
        const surface = mode === 'Find' ? '.search-bar' : '.cm-editor';
        await waitFor(() => assert.ok(rendered.host.querySelector(surface)));
        const row = rendered.host.querySelector('.document-sidebar [data-path] > div > button');
        assert.ok(row);
        await act(async () => row.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
        if (visible) {
          await act(async () => new Promise(resolve => setTimeout(resolve, 480)));
          assert.ok(document.querySelector('[role="tooltip"]:not([hidden])'));
        }
        dispatchElementKey(document.activeElement, 'Escape');
        await waitFor(() => assert.ok(!rendered.host.querySelector(surface), `${mode} closes with one Escape while a Recent row is hovered`));
        assert.ok(!document.querySelector('[role="tooltip"]:not([hidden])'));
      } finally { await rendered.cleanup(); }
    });
  }
}

test('reader focus return: background reconciliation never requests focus', async () => {
  const rendered = await renderContinuityApp();
  try {
    const { calls } = trackReaderReturn(rendered);
    const button = rendered.host.querySelector('[aria-label="Edit mode"]'); button.focus();
    rendered.setDiskContent(`${rendered.diskContent()}\n\nR4 external refresh.`);
    await act(async () => {
      await emit('file-changed', { path: '/tmp/continuity.md' });
      await waitForReconciliationWindow();
    });
    await waitFor(() => assert.match(rendered.host.textContent, /R4 external refresh/));
    assert.equal(calls.length, 0);
    assert.ok(document.activeElement === button);
  } finally { await rendered.cleanup(); }
});

for (const newer of ['editor', 'new-document', 'dialog', 'presentation', 'pending-open']) {
  test(`reader focus return: ${newer} supersedes search dismissal without a delayed return`, async t => {
    const originalMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = window.matchMedia.bind(window);
    t.after(() => { globalThis.matchMedia = originalMatchMedia; });
    const rendered = await renderContinuityApp();
    try {
      const { calls } = trackReaderReturn(rendered);
      dispatchShortcut('f');
      const input = await waitFor(() => rendered.host.querySelector('input[aria-label="Search in document"]') || assert.fail('missing search'));
      const pendingOpen = deferred();
      if (newer === 'pending-open') {
        rendered.setOpenDialogPath('/tmp/r4-newer.md');
        rendered.deferNextOpen(pendingOpen);
      }
      // Both real event handlers run before React commits the return. A new
      // surface or admitted open must own the eventual focus, even if it waits.
      flushSync(() => {
        input.dispatchEvent(keyboardEvent('Escape'));
        const key = { editor: 'e', 'new-document': 'n', dialog: 'k', presentation: 'F5', 'pending-open': 'o' }[newer];
        window.dispatchEvent(keyboardEvent(key, { ctrlKey: key !== 'F5' }));
      });
      await act(async () => { await Promise.resolve(); });
      assert.equal(calls.length, 0);
      if (newer === 'editor' || newer === 'new-document') {
        await waitFor(() => assert.ok(rendered.host.querySelector('.cm-editor')));
        assert.ok(findEditorView(rendered.host).hasFocus);
      } else if (newer === 'dialog') {
        const dialog = document.querySelector('[role="dialog"]');
        assert.ok(dialog && dialog.contains(document.activeElement));
        dispatchElementKey(document.activeElement, 'Escape');
      } else if (newer === 'presentation') {
        assert.ok(rendered.host.querySelector('.presentation-overlay'));
        dispatchWindowKey('Escape');
        assert.equal(calls.length, 1, 'explicit presentation exit now requests its own return');
      } else {
        await act(async () => {
          pendingOpen.resolve({ ...rendered.openResult('# R4 newer document'), canonicalPath: '/tmp/r4-newer.md', name: 'r4-newer.md' });
          await pendingOpen.promise;
        });
        await waitFor(() => assert.match(rendered.host.querySelector('article').textContent, /R4 newer document/));
      }
      await act(async () => { await waitForReconciliationWindow(); });
      assert.equal(calls.length, newer === 'presentation' ? 1 : 0, 'dropped search request cannot revive on a later render');
    } finally { await rendered.cleanup(); }
  });
}

test('reader focus return: print supersedes search dismissal and cannot revive its request', async t => {
  const rendered = await renderNativePrintApp(t);
  const { calls } = trackReaderReturn(rendered);
  const original = rendered.diskContent();
  dispatchShortcut('f');
  const input = await waitFor(() => rendered.host.querySelector('input[aria-label="Search in document"]') || assert.fail('missing search'));
  flushSync(() => {
    input.dispatchEvent(keyboardEvent('Escape'));
    window.dispatchEvent(keyboardEvent('p', { ctrlKey: true }));
  });
  assert.equal(rendered.pending.length, 1);
  assert.match(rendered.host.querySelector('.print-status').textContent, /Preparing print/);
  assert.equal(calls.length, 0, 'print preparation owns input before native invocation');
  await act(async () => rendered.pending[0].resolve());
  assert.equal(rendered.invoke.mock.callCount(), 1);
  assert.equal(calls.length, 0);
  await act(async () => rendered.operation.resolve());
  assert.ok(rendered.host.querySelector('header'));
  assert.equal(calls.length, 0, 'finishing print cannot revive the old search return');
  assert.equal(rendered.diskContent(), original);
});

for (const route of ['clean', 'save-as', 'cancel-save-as']) {
  test(`reader focus return: virtual ${route} handles null identity and adoption`, async () => {
    const rendered = await renderContinuityApp();
    try {
      dispatchShortcut('n');
      await waitFor(() => assert.ok(rendered.host.querySelector('.cm-editor')));
      const { main, calls } = trackReaderReturn(rendered);
      if (route !== 'clean') {
        updateEditor(rendered.host, '# R4 virtual\n\nSaved words.');
        await waitForEditorPublication();
      }
      if (route === 'cancel-save-as') rendered.setSaveDialogPath(null);
      if (route !== 'clean') rendered.failNextDraftCreate(new Error('Draft creation unavailable for this Save As test'));
      dispatchEditorKey(rendered.host, 'Escape');
      if (route !== 'clean') {
        const dialog = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail('missing save choice'));
        clickButton(rendered.host, 'Save', dialog);
      }
      await act(async () => { await Promise.resolve(); });
      if (route === 'cancel-save-as') {
        assert.ok(rendered.host.querySelector('.cm-editor'));
        assert.match(findEditorView(rendered.host).state.sliceDoc(), /Saved words/);
        assert.equal(rendered.fileWrites().length, 0);
        assert.equal(calls.length, 0);
      } else {
        await waitFor(() => assert.ok(!rendered.host.querySelector('.cm-editor')));
        assert.ok(document.activeElement === main);
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].options, { preventScroll: true });
        if (route === 'save-as') assert.match(rendered.fileWrites()[0].content, /Saved words/);
      }
    } finally { await rendered.cleanup(); }
  });
}

for (const retainedSearch of [false, true]) {
  for (const exitBy of ['Escape', 'button']) {
    test(`mode ownership: presentation ${exitBy} returns with retained search ${retainedSearch}`, async t => {
      const rendered = await renderKeyboardPresentation(t);
      try {
        const { main, calls } = trackReaderReturn(rendered);
        const article = main.querySelector('article');
        let searchInput;
        if (retainedSearch) {
          dispatchShortcut('f');
          searchInput = await waitFor(() => rendered.host.querySelector('input[aria-label="Search in document"]') || assert.fail('missing search'));
          assert.ok(!main.contains(searchInput), 'search controls live outside the document scroller');
          const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          flushSync(() => { setValue.call(searchInput, 'words'); searchInput.dispatchEvent(new Event('input', { bubbles: true })); });
          await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); });
        }
        main.scrollTop = 240;
        dispatchWindowKey('F5');
        const overlay = await waitFor(() => rendered.host.querySelector('.presentation-overlay') || assert.fail('missing presentation'));
        const exit = rendered.host.querySelector('button[title^="Exit presentation"]');
        assert.ok(main.closest('[inert]'), 'covered reader must be excluded from interaction');
        if (retainedSearch) assert.ok(searchInput.closest('[inert]'), 'stationary search must also be excluded');
        assert.ok(!main.contains(overlay) && !main.contains(exit));
        assert.ok(!overlay.closest('[inert]') && !exit.closest('[inert]'));
        assert.ok(document.activeElement === overlay);
        assert.ok(main.querySelector('article') === article, 'reader stays mounted');
        if (retainedSearch) assert.ok(searchInput.isConnected && searchInput.value === 'words');
        assert.equal(main.scrollTop, 240);
        if (exitBy === 'button') { exit.focus(); flushSync(() => exit.click()); }
        else dispatchElementKey(overlay, 'Escape');
        assert.ok(!rendered.host.querySelector('.presentation-overlay'));
        assert.ok(!main.closest('[inert]'));
        if (retainedSearch) assert.ok(!searchInput.closest('[inert]'));
        assert.ok(document.activeElement === main);
        assert.equal(main.scrollTop, 240);
        assert.deepEqual(calls, [{ options: { preventScroll: true }, scrollTop: 240 }]);
        if (retainedSearch) assert.ok(searchInput.isConnected && searchInput.value === 'words');
      } finally { await rendered.cleanup(); }
    });
  }
}

test('mode ownership: changing slides preserves Exit focus and fragment links retain focus', async t => {
  const rendered = await renderKeyboardPresentation(t);
  try {
    dispatchWindowKey('F5');
    const overlay = await waitFor(() => rendered.host.querySelector('.presentation-overlay') || assert.fail('missing presentation'));
    const exit = rendered.host.querySelector('button[title^="Exit presentation"]');
    const link = overlay.querySelector('a'); link.focus();
    flushSync(() => link.click());
    assert.ok(document.activeElement === link);
    exit.focus();
    dispatchWindowKey('ArrowRight');
    assert.ok(overlay.querySelector('#second'));
    assert.ok(document.activeElement === exit, 'slide updates must not repeat entry focus');
    dispatchWindowKey('Home');
    assert.ok(overlay.querySelector('#first'));
    assert.ok(document.activeElement === exit);
  } finally { await rendered.cleanup(); }
});

for (const editing of [false, true]) {
  test(`mode ownership: focus-mode Exit returns to the surviving ${editing ? 'editor' : 'reader'}`, async t => {
    const rendered = await renderKeyboardPresentation(t);
    try {
      dispatchWindowKey('f', { ctrlKey: true, shiftKey: true });
      assert.ok(!rendered.host.querySelector('header'));
      if (editing) {
        dispatchShortcut('e');
        await waitFor(() => assert.ok(rendered.host.querySelector('.cm-editor')));
        updateEditor(rendered.host, `${keyboardSlides}\n\nR5 unsaved words.`);
      }
      const editor = editing ? findEditorView(rendered.host) : null;
      const { main, calls } = trackReaderReturn(rendered);
      main.scrollTop = 240;
      const exit = rendered.host.querySelector('button[title^="Exit focus mode"]');
      exit.focus(); flushSync(() => exit.click());
      assert.ok(rendered.host.querySelector('header'));
      assert.equal(main.scrollTop, 240);
      if (editing) {
        assert.ok(findEditorView(rendered.host) === editor && editor.hasFocus);
        assert.match(editor.state.sliceDoc(), /R5 unsaved words/);
        assert.equal(calls.length, 0);
        assert.equal(rendered.fileWrites().length, 0);
      } else {
        assert.ok(document.activeElement === main);
        assert.equal(calls.length, 1);
      }
    } finally { await rendered.cleanup(); }
  });
}

test('mode ownership: focus-mode Escape preserves an already focused surviving reader link', async t => {
  const rendered = await renderKeyboardPresentation(t);
  try {
    dispatchWindowKey('f', { ctrlKey: true, shiftKey: true });
    assert.ok(!rendered.host.querySelector('header'));
    const link = rendered.host.querySelector('article a'); link.focus();
    const { calls } = trackReaderReturn(rendered);
    dispatchElementKey(link, 'Escape');
    assert.ok(rendered.host.querySelector('header'));
    assert.ok(document.activeElement === link);
    assert.equal(calls.length, 0);
  } finally { await rendered.cleanup(); }
});

for (const outcome of ['success', 'failure']) {
  test(`mode ownership: cross-file presentation ${outcome} releases inertness without requesting old-reader focus`, async t => {
    const original = globalThis.matchMedia;
    globalThis.matchMedia = window.matchMedia.bind(window);
    t.after(() => { globalThis.matchMedia = original; });
    const rendered = await renderContinuityApp({ initialContent: '# First\n\n[Other](other.md)\n\n---\n\n# Second' });
    try {
      const { main, calls } = trackReaderReturn(rendered);
      dispatchWindowKey('F5');
      const overlay = await waitFor(() => rendered.host.querySelector('.presentation-overlay') || assert.fail('missing presentation'));
      const pending = deferred(); rendered.deferNextOpen(pending);
      const link = overlay.querySelector('a'); link.focus(); flushSync(() => link.click());
      await act(async () => {
        if (outcome === 'failure') pending.reject(new Error('R5 injected open failure'));
        else pending.resolve({ ...rendered.openResult('# Other\n\nNew file.'), canonicalPath: '/tmp/other.md', name: 'other.md' });
      });
      await waitFor(() => assert.ok(!rendered.host.querySelector('.presentation-overlay')));
      assert.ok(!main.closest('[inert]'));
      assert.equal(calls.length, 0);
      assert.match(main.querySelector('article').textContent, outcome === 'failure' ? /First/ : /New file/);
      if (outcome === 'failure') {
        const readerLink = main.querySelector('article a');
        flushSync(() => readerLink.click());
        await waitFor(() => assert.match(rendered.host.textContent, /other\.md/));
      }
    } finally { await rendered.cleanup(); }
  });
}

test('saving feedback follows an empty draft through Focus mode and saved-file adoption', async () => {
  const rendered = await renderEditorApp();
  try {
    assert.ok(rendered.host.querySelector('[aria-label="Not saved yet"]'));
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));
    dispatchShortcut('e');
    await waitFor(() => assert.ok(!rendered.host.querySelector('.cm-editor')));
    dispatchShortcut('f', { shiftKey: true });
    await waitFor(() => assert.ok(rendered.host.querySelector('.focus-bar')));
    dispatchShortcut('e');
    await waitFor(() => assert.ok(rendered.host.querySelector('.cm-editor')));
    assert.ok(rendered.host.querySelector('.focus-bar [aria-label="Not saved yet"]'));
    clickButton(rendered.host, 'Exit');
    await waitFor(() => assert.ok(rendered.host.querySelector('header')));
    dispatchShortcut('s');
    await waitFor(() => assert.equal(rendered.fileWrites.length, 1));
    await waitFor(() => assert.ok(!rendered.host.querySelector('[aria-label="Not saved yet"]')));
    assert.equal(rendered.fileWrites[0].content, '');
    assert.equal(rendered.fileWrites[0].path, '/tmp/recovered-r7.md');
    assert.ok(rendered.host.querySelector('[aria-label="Saved"]'));
  } finally { await rendered.cleanup(); }
});

function sampleFixture(overrides = {}) {
  return { reads: [], directories: [], dialogs: [], exports: [], ...overrides };
}

for (const seen of [undefined, false, true]) {
  test(`sample entrance ignores historical welcome preference ${seen}`, async () => {
    const flow = sampleFixture({ seen });
    const history = { version: 3, value: { version: 1, files: [] }, writes: [] };
    const rendered = await renderContinuityApp({ initialNativePath: null, readySelector: '.empty-state-content', sampleFlow: flow, recentStorage: history });
    try {
      assert.ok([...rendered.host.querySelectorAll('button')].some(b => b.textContent === 'Try an Example…'));
      assert.equal(flow.reads.includes('hasSeenWelcome'), false);
      assert.deepEqual(flow.dialogs, []);
      assert.deepEqual(flow.exports, []);
      assert.ok(!rendered.host.querySelector('article'));
      rendered.setSaveDialogPath(null);
      clickButton(rendered.host, 'Try an Example…');
      await waitFor(() => assert.equal(flow.dialogs.length, 1));
      await waitFor(() => assert.equal([...rendered.host.querySelectorAll('button')].find(b => b.textContent === 'Try an Example…').disabled, false));
      assert.equal(flow.dialogs[0].options.defaultPath, '/tmp/Documents/Welcome to Bindars.md');
      assert.deepEqual(flow.exports, []);
      assert.deepEqual(history.writes.filter(w => /sample|welcome/i.test(w.key)), []);
    } finally { await rendered.cleanup(); }
  });
}

for (const [name, directory, expected] of [
  ['documents failure', (n) => { if (n === 6) throw Error('unavailable'); return '/tmp/Home/'; }, '/tmp/Home/Welcome to Bindars.md'],
  ['empty documents', (n) => n === 6 ? '' : '/tmp/Home', '/tmp/Home/Welcome to Bindars.md'],
  ['unusable directories', () => 'relative', 'Welcome to Bindars.md'],
  ['all directories unavailable', () => { throw Error('unavailable'); }, 'Welcome to Bindars.md'],
]) {
  test(`sample Save destination fallback: ${name}`, async () => {
    const flow = sampleFixture({ directory, dialog: () => null });
    const rendered = await renderContinuityApp({ initialNativePath: null, readySelector: '.empty-state-content', sampleFlow: flow });
    try {
      clickButton(rendered.host, 'Try an Example…');
      await waitFor(() => assert.equal(flow.dialogs.length, 1));
      assert.equal(flow.dialogs[0].options.defaultPath, expected);
      assert.deepEqual(flow.directories, [6, 21]);
      assert.deepEqual(flow.exports, []);
    } finally { await rendered.cleanup(); }
  });
}

test('sample admission owns repeated activation and quit until cancel releases it', async () => {
  const held = deferred();
  const flow = sampleFixture({ dialog: () => held.promise });
  const rendered = await renderContinuityApp({ initialNativePath: null, readySelector: '.empty-state-content', sampleFlow: flow });
  try {
    const button = [...rendered.host.querySelectorAll('button')].find(b => b.textContent === 'Try an Example…');
    flushSync(() => { button.click(); button.click(); });
    await waitFor(() => assert.equal(flow.dialogs.length, 1));
    await act(async () => emit('bindars://quit-requested'));
    assert.equal(rendered.guardedExitCount(), 0);
    assert.deepEqual(flow.exports, []);
    await act(async () => held.resolve(null));
    await waitFor(() => assert.equal(button.disabled, false));
    assert.ok(rendered.host.querySelector('.empty-state-content'));
    assert.doesNotMatch(rendered.host.textContent, /Couldn't save the example|example was saved/);
    flow.dialog = () => '/tmp/sample.md';
    clickButton(rendered.host, 'Try an Example…');
    await waitFor(() => assert.ok(rendered.host.querySelector('article')));
    assert.equal(flow.dialogs.length, 2);
    assert.deepEqual(flow.exports, [{ path: '/tmp/sample.md', content: '# Welcome fixture\n\nSave with Ctrl+S.' }]);
    assert.deepEqual(rendered.openedPaths(), ['/tmp/sample.md']);
  } finally { await rendered.cleanup(); }
});

test('sample write failure preserves the entrance and supports a deliberate retry', async () => {
  const flow = sampleFixture({ write: () => { throw { category: 'permissionDenied', operation: 'exportDocument', message: 'Choose a writable folder.', detail: 'fixture' }; } });
  const rendered = await renderContinuityApp({ initialNativePath: null, readySelector: '.empty-state-content', sampleFlow: flow });
  try {
    clickButton(rendered.host, 'Try an Example…');
    await waitFor(() => assert.match(rendered.host.textContent, /Choose a writable folder/));
    assert.deepEqual(rendered.openedPaths(), []);
    assert.ok(rendered.host.querySelector('.empty-state-content'));
    flow.write = null;
    clickButton(rendered.host, 'Try an Example…');
    await waitFor(() => assert.ok(rendered.host.querySelector('article')));
    assert.equal(flow.exports.length, 2);
  } finally { await rendered.cleanup(); }
});

test('sample saved but open failed reports the destination and ordinary Open does not export again', async () => {
  const open = deferred();
  const flow = sampleFixture();
  const rendered = await renderContinuityApp({ initialNativePath: null, readySelector: '.empty-state-content', sampleFlow: flow });
  try {
    rendered.setSaveDialogPath('/tmp/saved-sample.md');
    rendered.deferNextOpen(open);
    clickButton(rendered.host, 'Try an Example…');
    await waitFor(() => assert.ok(open.args));
    await act(async () => open.reject(Error('Synthetic read failure')));
    await waitFor(() => assert.match(rendered.host.textContent, /example was saved to \/tmp\/saved-sample.md, but couldn't be opened/));
    assert.ok(rendered.host.querySelector('.empty-state-content'));
    assert.match(rendered.host.textContent, /Synthetic read failure/);
    rendered.setOpenDialogPath('/tmp/saved-sample.md');
    clickButton(rendered.host, 'Open File…');
    await waitFor(() => assert.ok(rendered.host.querySelector('article')));
    assert.equal(flow.exports.length, 1);
    assert.equal(rendered.diskContent(), flow.exports[0].content);
  } finally { await rendered.cleanup(); }
});

test('Home during the launch view supersedes the restore read, which then publishes nothing', async () => {
  const session = deferred();
  const flow = sampleFixture();
  const rendered = await renderContinuityApp({ initialNativePath: null, restoreHeadingId: 'second', initialOpenOperation: session, readySelector: 'main', sampleFlow: flow });
  try {
    await waitFor(() => assert.ok(session.args));
    assert.ok(!rendered.host.querySelector('.empty-state'), 'the restore reads behind the launch view, not the welcome screen');
    assert.match(rendered.host.querySelector('main').textContent, /Opening continuity\.md…/);
    flushSync(() => rendered.host.querySelector("header button[title^='Home']").click());
    await waitFor(() => assert.ok(rendered.host.querySelector('.empty-state-content')));
    await act(async () => session.resolve(rendered.openResult('# Late session')));
    await act(async () => new Promise(setImmediate));
    assert.deepEqual(rendered.openedPaths(), ['/tmp/continuity.md']);
    assert.ok(!rendered.host.querySelector('article'), 'the late read never replaces Home');
    assert.deepEqual(flow.exports, []);
  } finally { await rendered.cleanup(); }
});

// The welcome screen shows during a restore read only when the settings read
// outlasted the startup deadline, so the read starts after the screen appears.
test('sample supersedes a session open that started after startup stopped waiting, cancelled or completed', async () => {
  const sessionRead = deferred();
  const startup = deferred();
  const dialog = deferred();
  let dialogs = 0;
  const flow = sampleFixture({ dialog: () => (++dialogs === 1 ? null : dialog.promise) });
  const rendered = await renderContinuityApp({ initialNativePath: null, initialSessionOperation: sessionRead, initialOpenOperation: startup, readySelector: null, sampleFlow: flow });
  try {
    await act(async () => { await new Promise(resolve => realSetTimeout(resolve, 3_050)); });
    await waitFor(() => assert.ok(rendered.host.querySelector('.empty-state-content')));
    await act(async () => sessionRead.resolve({ filePath: '/tmp/continuity.md', headingId: 'second', savedAt: 1 }));
    await waitFor(() => assert.ok(startup.args));
    clickButton(rendered.host, 'Try an Example…');
    await waitFor(() => assert.equal(flow.dialogs.length, 1));
    await act(async () => startup.resolve(rendered.openResult('# Stale startup')));
    await act(async () => new Promise(setImmediate));
    assert.ok(!rendered.host.querySelector('article'), 'a cancelled example still superseded the restore');
    assert.deepEqual(flow.exports, []);
    clickButton(rendered.host, 'Try an Example…');
    await waitFor(() => assert.equal(flow.dialogs.length, 2));
    await act(async () => dialog.resolve('/tmp/sample.md'));
    await waitFor(() => assert.match(rendered.host.querySelector('article').textContent, /Welcome fixture/));
    assert.doesNotMatch(rendered.host.textContent, /Stale startup/);
  } finally { await rendered.cleanup(); }
});

test('sample completion after unmount does not open or publish stale feedback', async () => {
  const write = deferred();
  const flow = sampleFixture({ write: () => write.promise });
  const rendered = await renderContinuityApp({ initialNativePath: null, readySelector: '.empty-state-content', sampleFlow: flow });
  clickButton(rendered.host, 'Try an Example…');
  await waitFor(() => assert.equal(flow.exports.length, 1));
  await rendered.cleanup();
  await act(async () => write.resolve(null));
  assert.deepEqual(rendered.openedPaths(), []);
  assert.doesNotMatch(rendered.host.textContent, /example was saved|Couldn't save/);
});

test('sample keeps the existing native-open busy guard and accepts a later retry', async () => {
  const startup = deferred();
  const flow = sampleFixture();
  // A launch-time native open reads behind the launch view, so deliver it
  // while the welcome screen is showing.
  const rendered = await renderContinuityApp({ initialNativePath: null, readySelector: '.empty-state-content', sampleFlow: flow });
  try {
    rendered.deferNextOpen(startup);
    rendered.setPendingNativeOpenPath('/tmp/startup.md');
    await act(async () => emit('bindars://native-open-available'));
    await waitFor(() => assert.ok(startup.args));
    const sample = [...rendered.host.querySelectorAll('button')].find(b => b.textContent === 'Try an Example…');
    assert.equal(sample.disabled, true);
    flushSync(() => sample.click());
    assert.deepEqual(flow.dialogs, []);
    await act(async () => startup.reject(Error('Synthetic open failure')));
    await waitFor(() => assert.equal(sample.disabled, false));
    clickButton(rendered.host, 'Try an Example…');
    await waitFor(() => assert.ok(rendered.host.querySelector('article')));
    assert.equal(flow.exports.length, 1);
  } finally { await rendered.cleanup(); }
});

async function selectReaderParagraph(rendered, index = 0) {
  await waitFor(() => assert.ok(rendered.host.querySelectorAll('article p')[index]));
  const range = document.createRange();
  range.selectNodeContents(rendered.host.querySelectorAll('article p')[index]);
  await act(async () => {
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    document.dispatchEvent(new window.Event('selectionchange'));
  });
  await waitFor(() => assert.ok([...rendered.host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Note')));
}

async function typeHighlightNote(rendered, text) {
  await act(async () => {
    const input = rendered.host.querySelector('textarea[aria-label="Highlight note"]');
    assert.ok(input);
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

test('a new highlight sweeps once, without waiting for a save or replaying on repaint', async () => {
  const save = deferred();
  const rendered = await renderContinuityApp({ annotationWrite: () => save.promise });
  try {
    await selectReaderParagraph(rendered);
    flushSync(() => rendered.host.querySelector('[aria-label="Highlight Green"]').click());
    const mark = await waitFor(() => rendered.host.querySelector('mark.annotation-highlight-green.annotation-fresh') || assert.fail('missing sweep'));
    assert.equal(rendered.annotationWrites.length, 1);
    mark.dispatchEvent(new window.Event('bindars:diagram-rendered', { bubbles: true }));
    await waitFor(() => assert.ok(!mark.isConnected));
    assert.ok(rendered.host.querySelector('mark.annotation-highlight-green'));
    assert.ok(!rendered.host.querySelector('.annotation-fresh'));
  } finally {
    save.resolve();
    window.getSelection().removeAllRanges();
    await rendered.cleanup();
  }
});

for (const focus of [false, true]) {
  test(`App color highlight keeps panel/Focus state; Note opens and focuses exactly one note (Focus=${focus})`, async () => {
    const rendered = await renderContinuityApp();
    try {
      if (focus) dispatchShortcut('f', { shiftKey: true });
      await selectReaderParagraph(rendered);
      flushSync(() => rendered.host.querySelector('[aria-label="Highlight Green"]').click());
      await waitFor(() => assert.ok(rendered.annotationWrites.length));
      assert.equal(rendered.annotationWrites.at(-1).annotations.highlights.length, 1);
      assert.equal(rendered.annotationWrites.at(-1).annotations.highlights[0].color, 'green');
      assert.equal(Boolean(rendered.host.querySelector('.focus-bar')), focus);
      assert.ok(rendered.host.querySelector('textarea') === null);
      assert.ok(rendered.host.querySelector('[aria-label="Close highlights & notes"]') === null);
      await selectReaderParagraph(rendered, 1);
      clickButton(rendered.host, 'Note');
      const input = await waitFor(() => {
        const input = rendered.host.querySelector('textarea[aria-label="Highlight note"]');
        assert.ok(input); assert.ok(document.activeElement === input); return input;
      });
      assert.ok(rendered.host.querySelector('.focus-bar') === null);
      assert.ok(rendered.host.querySelector('[aria-label="Close highlights & notes"]'));
      await waitFor(() => assert.equal(rendered.annotationWrites.at(-1).annotations.highlights.length, 2));
      const noteHighlight = rendered.annotationWrites.at(-1).annotations.highlights[1];
      assert.equal(noteHighlight.color, 'yellow');
      assert.equal(noteHighlight.exact, 'Closing words.');
      await typeHighlightNote(rendered, 'Owned thought');
      dispatchElementKey(input, 'Enter');
      await waitFor(() => assert.equal(rendered.annotationWrites.at(-1).annotations.highlights[1].note, 'Owned thought'));
      assert.equal(rendered.annotationWrites.at(-1).path, '/tmp/continuity.md');
      assert.ok(rendered.host.querySelector('textarea') === null);
    } finally { window.getSelection().removeAllRanges(); await rendered.cleanup(); }
  });
}

for (const next of ['switch', 'quit']) {
  test(`App unfinished intentional Note commits to its original document before ${next}`, async () => {
    const rendered = await renderContinuityApp();
    try {
      await selectReaderParagraph(rendered);
      clickButton(rendered.host, 'Note');
      await waitFor(() => assert.ok(rendered.host.querySelector('textarea')));
      await typeHighlightNote(rendered, 'Unfinished original-document thought');
      if (next === 'switch') {
        rendered.setPendingNativeOpenPath('/tmp/other.md');
        await act(async () => emit('bindars://native-open-available'));
        await waitFor(() => assert.ok(rendered.openedPaths().includes('/tmp/other.md')));
      } else {
        await act(async () => emit('bindars://quit-requested'));
        await waitFor(() => assert.equal(rendered.guardedExitCount(), 1));
      }
      assert.ok(rendered.annotationWrites.some(write => write.path === '/tmp/continuity.md' && write.annotations.highlights[0].note === 'Unfinished original-document thought'));
      assert.equal(rendered.annotationWrites.some(write => write.path === '/tmp/other.md'), false);
    } finally { window.getSelection().removeAllRanges(); await rendered.cleanup(); }
  });
}

test('sample canonical opening supports notes and ordinary reopening preserves edited text and notes', async () => {
  const selectedPath = '/tmp/link-to-sample.md';
  const actualPath = '/tmp/canonical-sample.md';
  const flow = sampleFixture();
  const history = { version: 3, value: { version: 1, files: [] }, writes: [] };
  const rendered = await renderContinuityApp({ initialNativePath: null, requestedPath: selectedPath, canonicalPath: actualPath, readySelector: '.empty-state-content', sampleFlow: flow, recentStorage: history });
  try {
    rendered.setSaveDialogPath(selectedPath);
    clickButton(rendered.host, 'Try an Example…');
    await waitFor(() => assert.ok(rendered.host.querySelector('article')));
    await waitFor(() => assert.equal(history.value.files[0].path, actualPath));
    await selectReaderParagraph(rendered);
    clickButton(rendered.host, 'Note');
    await waitFor(() => assert.ok(rendered.host.querySelector('textarea')));
    await typeHighlightNote(rendered, 'Keep this sample note');
    dispatchElementKey(rendered.host.querySelector('textarea'), 'Enter');
    await waitFor(() => assert.equal(rendered.annotationWrites.at(-1).annotations.highlights[0].note, 'Keep this sample note'));
    assert.equal(rendered.annotationWrites.at(-1).path, actualPath);
    dispatchShortcut('e');
    await waitFor(() => assert.ok(rendered.host.querySelector('.cm-editor')));
    const edited = '# My saved sample\n\nSave with Ctrl+S.\n\nAdded by the reader.';
    updateEditor(rendered.host, edited);
    dispatchShortcut('s');
    await waitFor(() => assert.equal(rendered.diskContent(), edited));
    dispatchShortcut('n');
    await waitFor(() => assert.equal(findEditorView(rendered.host).state.sliceDoc(), ''));
    rendered.setOpenDialogPath(actualPath);
    dispatchShortcut('o');
    await waitFor(() => assert.match(rendered.host.querySelector('article').textContent, /Added by the reader/));
    assert.equal(flow.exports.length, 1);
    assert.equal(rendered.diskContent(), edited);
    assert.match(rendered.host.textContent, /Keep this sample note/);
    assert.deepEqual(history.writes.filter(w => /sample|welcome/i.test(w.key)), []);
  } finally { window.getSelection().removeAllRanges(); await rendered.cleanup(); }
});

for (const outside of [false, true]) {
  test(`intentional Note checks passage visibility after painting once, without taking note focus (outside=${outside})`, async () => {
    const rendered = await renderContinuityApp();
    const scrolledMarks = [];
    const originalBounds = window.HTMLElement.prototype.getBoundingClientRect;
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.matches('mark[data-highlight-id]')) return { top: outside ? 600 : 100, bottom: outside ? 620 : 120, left: 0, right: 200, width: 200, height: 20 };
      return originalBounds.call(this);
    };
    window.HTMLElement.prototype.scrollIntoView = function (options) {
      if (this.matches('mark[data-highlight-id]')) scrolledMarks.push({ id: this.dataset.highlightId, options });
    };
    try {
      dispatchShortcut('f', { shiftKey: true });
      await selectReaderParagraph(rendered);
      clickButton(rendered.host, 'Note');
      await waitFor(() => assert.ok(rendered.host.querySelector('textarea')));
      await waitFor(() => assert.ok(rendered.host.querySelector('mark[data-highlight-id]')));
      assert.equal(scrolledMarks.length, outside ? 1 : 0);
      assert.ok(document.activeElement === rendered.host.querySelector('textarea'));
      if (outside) assert.equal(scrolledMarks[0].id, rendered.annotationWrites.at(-1).annotations.highlights[0].id);
      rendered.host.querySelector('article').dispatchEvent(new window.Event('bindars:diagram-rendered'));
      await act(async () => new Promise(resolve => requestAnimationFrame(resolve)));
      await act(async () => new Promise(setImmediate));
      assert.equal(scrolledMarks.length, outside ? 1 : 0, 'later paints must not scroll again');
      assert.ok(document.activeElement === rendered.host.querySelector('textarea'));
    } finally { window.getSelection().removeAllRanges(); await rendered.cleanup(); }
  });
}

test("focus during autosave waits for acknowledgment and protects a later outside edit", async (context) => {
  const rendered = await renderContinuityApp();
  const save = deferred();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const savedWords = `${rendered.diskContent()}\nSaved by Bindars`;
    updateEditor(rendered.host, savedWords);
    rendered.deferNextWrite(save);
    await waitForEditorPublication();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2650)));
    assert.equal(save.args.content, savedWords);
    rendered.setDiskContent(savedWords);
    rendered.clearOperationLog();
    updateEditor(rendered.host, `${savedWords}\nNewer typing`);
    await act(async () => { await emit(TauriEvent.WINDOW_FOCUS, true); await emit(APP_RESUMED_EVENT); await waitForReconciliationWindow(); });
    assert.equal(rendered.operationLog().filter(x => x === "open").length, 0);
    assert.doesNotMatch(rendered.host.textContent, /changed outside Bindars/);
    await act(async () => save.resolve({
      conflict: false, canonicalPath: "/tmp/continuity.md", name: "continuity.md",
      currentRevision: rendered.openResult(savedWords).revision,
    }));
    await waitFor(() => assert.equal(rendered.operationLog().filter(x => x === "open").length, 1));
    assert.doesNotMatch(rendered.host.textContent, /changed outside Bindars/);
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), `${savedWords}\nNewer typing`);
    assert.equal(rendered.fileWrites().length, 1, "newer typing must remain unsaved for this outside-edit control");
    // An outside write after acknowledgment is still a real conflict.
    const outsideRead = deferred();
    rendered.deferNextOpen(outsideRead);
    await act(async () => { await emit(APP_RESUMED_EVENT); await waitForReconciliationWindow(); });
    await act(async () => outsideRead.resolve(rendered.openResult("Outside after save", rendered.revision() + 1)));
    await waitFor(() => assert.match(rendered.host.textContent, /changed outside Bindars/));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), `${savedWords}\nNewer typing`);
  } finally { context.mock.timers.reset(); await rendered.cleanup(); }
});

test("missing parent on save keeps edits and offers working Save As without a conflict dialog", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const words = `${rendered.diskContent()}\nKeep these edits`;
    updateEditor(rendered.host, words);
    rendered.failNextFileWrite({ category: "notFound", operation: "resolveWriteParent", message: "Missing folder", detail: "ENOENT" });
    dispatchShortcut("s");
    await waitFor(() => assert.match(rendered.host.textContent, /destination folder is no longer available/));
    assert.ok(!document.querySelector('[role="dialog"]'));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), words);
    rendered.setSaveDialogPath("/tmp/recovered.md");
    clickButton(rendered.host, "Save As…");
    await waitFor(() => assert.match(rendered.host.textContent, /recovered.md/));
    assert.equal(rendered.diskContent(), words);
    assert.doesNotMatch(rendered.host.textContent, /destination folder is no longer available/);
  } finally { await rendered.cleanup(); }
});

test("an incomplete Save As preserves the warning, current text and draft until recovery succeeds", async (context) => {
  const rendered = await renderContinuityApp({ requestedPath: DRAFT_PATH });
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    await waitUntilDraftSaveChoosesLocation(rendered.host);
    const words = "Current text must survive a partial destination write";
    updateEditor(rendered.host, words);
    rendered.setSaveDialogPath("/tmp/partial-copy.md");
    rendered.failNextFileWrite({
      category: "incompleteWrite", operation: "saveDocument",
      message: "The destination became read-only. A new file may be incomplete. Your current text is still in the editor. Check the destination and try again, or use Save As.",
      detail: "partial-copy.md: Read-only file system (synthetic post-claim EROFS)",
    });
    dispatchShortcut("s");
    await waitFor(() => assert.match(rendered.host.textContent, /A new file may be incomplete/));
    assert.doesNotMatch(rendered.host.textContent, /was not changed/);
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), words);
    assert.deepEqual(rendered.draftDeletes(), []);
    assert.ok(!rendered.draftChecks().includes("/tmp/partial-copy.md"));
    rendered.setSaveDialogPath("/tmp/complete-copy.md");
    clickButton(rendered.host, "Save As…");
    await waitFor(() => assert.deepEqual(retirementPaths(rendered.draftDeletes()), [{ path: DRAFT_PATH, savedPath: "/tmp/complete-copy.md" }]));
    assert.equal(rendered.fileWrites().at(-1).content, words);
    assert.doesNotMatch(rendered.host.textContent, /may be incomplete/);
  } finally { await rendered.cleanup(); }
});

test("a competing version retained by autosave stays visible and stops the next autosave", async (context) => {
  const rendered = await renderContinuityApp();
  const save = deferred();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const local = `${rendered.diskContent()}\nLocal words`;
    updateEditor(rendered.host, local);
    rendered.deferNextWrite(save);
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(2500));
    assert.ok(save.args);
    rendered.setDiskContent(local);
    await act(async () => save.resolve({ conflict: false, canonicalPath: "/tmp/continuity.md", name: "continuity.md",
      currentRevision: rendered.openResult(local).revision, recoveryPath: "/tmp/Bindars recovered outside.md" }));
    assert.match(rendered.host.textContent, /kept another version at \/tmp\/Bindars recovered outside\.md/);
    assert.match(rendered.host.textContent, /still in the editor/);
    assert.doesNotMatch(rendered.host.textContent, /Your edits were written/);
    updateEditor(rendered.host, `${local}\nNewer words`);
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(11000));
    assert.equal(rendered.fileWrites().length, 1);
    assert.match(rendered.host.textContent, /kept another version at \/tmp\/Bindars recovered outside\.md/);
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), `${local}\nNewer words`);
  } finally { context.mock.timers.reset(); await rendered.cleanup(); }
});

async function retainCompetingVersion(rendered) {
  dispatchShortcut("e");
  await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
  const local = `${rendered.diskContent()}\nLocal words`;
  updateEditor(rendered.host, local);
  const save = deferred();
  rendered.deferNextWrite(save);
  dispatchShortcut("s");
  await waitFor(() => assert.ok(save.args));
  const written = rendered.openResult(local).revision;
  rendered.setDiskContent(local);
  await act(async () => save.resolve({
    conflict: false,
    canonicalPath: "/tmp/continuity.md",
    name: "continuity.md",
    currentRevision: written,
    recoveryPath: "/tmp/Bindars recovered outside.md",
  }));
  await waitFor(() => assert.match(
    rendered.host.textContent,
    /kept another version at \/tmp\/Bindars recovered outside\.md/,
  ));
  return { local, written };
}

for (const route of ["manual Save", "Save As after error"]) {
  test(`${route} retires a written draft with recovery while keeping the pause and newer edits`, async (context) => {
    const rendered = await renderContinuityApp({ requestedPath: DRAFT_PATH });
    const write = deferred();
    try {
      dispatchShortcut("e");
      await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
      await waitUntilDraftSaveChoosesLocation(rendered.host);
      const local = "Draft text being saved";
      const newer = `${local}\nNewer typing during the save`;
      updateEditor(rendered.host, local);
      if (route === "Save As after error") {
        rendered.setSaveDialogPath("/tmp/rejected.txt");
        dispatchShortcut("s");
        await waitFor(() => assert.match(rendered.host.textContent, /must end in/));
        assert.deepEqual(rendered.draftDeletes(), []);
      }
      const selectedPath = "/tmp/draft-with-recovery.md";
      rendered.setSaveDialogPath(selectedPath);
      rendered.deferNextWrite(write);
      if (route === "manual Save") dispatchShortcut("s");
      else clickButton(rendered.host, "Save As…");
      await waitFor(() => assert.ok(write.args));
      assert.equal(write.args.path, selectedPath);
      assert.equal(write.args.content, local);
      assert.deepEqual(rendered.draftDeletes(), [], "retirement must wait for a written destination");
      updateEditor(rendered.host, newer);
      const written = rendered.openResult(local).revision;
      rendered.setDiskContent(local);
      await act(async () => write.resolve({
        conflict: false, canonicalPath: selectedPath, name: "draft-with-recovery.md",
        currentRevision: written, recoveryPath: "/tmp/Bindars recovered competing.md",
      }));
      await waitFor(() => assert.deepEqual(retirementPaths(rendered.draftDeletes()), [{ path: DRAFT_PATH, savedPath: selectedPath }]));
      // The acknowledged destination revision travels with retirement even when a competing version was retained.
      assert.deepEqual(rendered.draftDeletes()[0].savedRevision, written);
      assert.match(rendered.host.textContent, /kept another version at \/tmp\/Bindars recovered competing\.md/);
      assert.ok(rendered.host.querySelector('[aria-label^="Save warning: Autosave is paused"]'));
      assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));
      assert.equal(findEditorView(rendered.host).state.sliceDoc(), newer);

      context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
      const latest = `${newer}\nTyping after retirement`;
      updateEditor(rendered.host, latest);
      await act(async () => context.mock.timers.tick(200));
      await act(async () => context.mock.timers.tick(11000));
      assert.equal(rendered.fileWrites().length, 1, "retiring a draft must not resume autosave");
      assert.ok(rendered.host.querySelector('[aria-label^="Save warning: Autosave is paused"]'));
      assert.match(rendered.host.textContent, /kept another version/);
      dispatchShortcut("e");
      await waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
      assert.equal(findEditorView(rendered.host).state.sliceDoc(), latest);
      dispatchWindowKey("Escape");

      dispatchShortcut("s");
      await waitFor(() => assert.equal(rendered.fileWrites().length, 2));
      assert.equal(rendered.fileWrites()[1].path, selectedPath);
      assert.deepEqual(rendered.fileWrites()[1].expectedRevision, written);
      assert.equal(rendered.fileWrites()[1].content, latest);
      assert.equal(rendered.draftDeletes().length, 1);
      await waitFor(() => assert.doesNotMatch(rendered.host.textContent, /kept another version/));
    } finally {
      context.mock.timers.reset();
      await rendered.cleanup();
    }
  });
}

test("the next save after a retained version uses the written revision and destination", async () => {
  const rendered = await renderContinuityApp();
  try {
    const { local, written } = await retainCompetingVersion(rendered);
    updateEditor(rendered.host, `${local}\nNewer words`);
    dispatchShortcut("s");
    await waitFor(() => assert.equal(rendered.fileWrites().length, 2));
    assert.equal(rendered.fileWrites()[1].path, "/tmp/continuity.md");
    assert.equal(rendered.fileWrites()[1].content, `${local}\nNewer words`);
    assert.deepEqual(rendered.fileWrites()[1].expectedRevision, written);
    assert.equal(rendered.fileWrites()[1].force, false);
    assert.ok(!document.querySelector('[role="dialog"]'));
    await waitFor(() => assert.doesNotMatch(rendered.host.textContent, /kept another version/));
  } finally { await rendered.cleanup(); }
});

test("Save As after a retained version follows the chosen file", async () => {
  const rendered = await renderContinuityApp();
  try {
    const { local } = await retainCompetingVersion(rendered);
    rendered.setSaveDialogPath("/tmp/chosen-recovery.md");
    clickButton(rendered.host, "Save As…");
    await waitFor(() => assert.equal(rendered.fileWrites().length, 2));
    assert.equal(rendered.fileWrites()[1].path, "/tmp/chosen-recovery.md");
    assert.equal(rendered.fileWrites()[1].content, local);
    await waitFor(() => assert.match(rendered.host.textContent, /chosen-recovery\.md/));
    assert.doesNotMatch(rendered.host.textContent, /kept another version/);
  } finally { await rendered.cleanup(); }
});

test("cancelling recovery Save As keeps autosave paused until a successful manual save", async (context) => {
  const rendered = await renderContinuityApp();
  try {
    const { local, written } = await retainCompetingVersion(rendered);
    context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    rendered.setSaveDialogPath(null);
    clickButton(rendered.host, "Save As…");
    await act(async () => { await Promise.resolve(); });
    await act(async () => context.mock.timers.tick(2500));
    assert.equal(rendered.fileWrites().length, 1);
    assert.match(rendered.host.textContent, /kept another version/);

    const newer = `${local}\nNewer words after cancelling`;
    updateEditor(rendered.host, newer);
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(11000));
    assert.equal(rendered.fileWrites().length, 1);
    assert.match(rendered.host.textContent, /kept another version/);
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), newer);

    dispatchShortcut("s");
    await act(async () => { await Promise.resolve(); });
    assert.equal(rendered.fileWrites().length, 2);
    assert.equal(rendered.fileWrites()[1].path, "/tmp/continuity.md");
    assert.deepEqual(rendered.fileWrites()[1].expectedRevision, written);
    assert.equal(rendered.fileWrites()[1].content, newer);
    assert.doesNotMatch(rendered.host.textContent, /kept another version/);

    updateEditor(rendered.host, `${newer}\nAutosave can resume`);
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(2500));
    assert.equal(rendered.fileWrites().length, 3);
    assert.equal(rendered.fileWrites()[2].content, `${newer}\nAutosave can resume`);
  } finally { context.mock.timers.reset(); await rendered.cleanup(); }
});

test("a failed Save As keeps the original moved-folder pathname blocked", async () => {
  const rendered = await renderContinuityApp();
  const moved = (name) => ({
    category: "invalidInput", operation: "inspectWriteTarget",
    message: `Folder moved during ${name}`, detail: "destination-changed",
  });
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, "Local text to preserve");
    rendered.failNextFileWrite(moved("original save"));
    dispatchShortcut("s");
    await waitFor(() => assert.match(rendered.host.textContent, /Folder moved during original save/));
    rendered.setSaveDialogPath("/tmp/second-destination.md");
    rendered.failNextFileWrite(moved("second save"));
    clickButton(rendered.host, "Save As…");
    await waitFor(() => assert.match(rendered.host.textContent, /Folder moved during second save/));
    assert.equal(rendered.fileWrites().length, 2);

    updateEditor(rendered.host, "Local text to preserve plus newer typing");
    dispatchShortcut("s");
    await act(async () => { await Promise.resolve(); });
    assert.deepEqual(rendered.fileWrites().map((write) => write.path),
      ["/tmp/continuity.md", "/tmp/second-destination.md"]);
    assert.match(rendered.host.textContent, /Folder moved during original save/);
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), "Local text to preserve plus newer typing");

    rendered.setSaveDialogPath("/tmp/third-destination.md");
    clickButton(rendered.host, "Save As…");
    await waitFor(() => assert.equal(rendered.fileWrites().length, 3));
    await waitFor(() => assert.doesNotMatch(rendered.host.textContent, /Folder moved/));
    updateEditor(rendered.host, "More words at the adopted destination");
    dispatchShortcut("s");
    await waitFor(() => assert.equal(rendered.fileWrites().length, 4));
    assert.equal(rendered.fileWrites()[3].path, "/tmp/third-destination.md");
    assert.equal(rendered.fileWrites()[3].content, "More words at the adopted destination");
  } finally { await rendered.cleanup(); }
});

test("Save As blocks the current pathname even after another destination failed first", async () => {
  const rendered = await renderContinuityApp();
  const moved = (name) => ({
    category: "invalidInput", operation: "inspectWriteTarget",
    message: `Folder moved during ${name}`, detail: "destination-changed",
  });
  try {
    await retainCompetingVersion(rendered);
    rendered.setSaveDialogPath("/tmp/second-destination.md");
    rendered.failNextFileWrite(moved("second destination"));
    clickButton(rendered.host, "Save As…");
    await waitFor(() => assert.match(rendered.host.textContent, /Folder moved during second destination/));
    rendered.setSaveDialogPath("/tmp/continuity.md");
    rendered.failNextFileWrite(moved("current destination"));
    clickButton(rendered.host, "Save As…");
    await waitFor(() => assert.match(rendered.host.textContent, /Folder moved during current destination/));
    assert.equal(rendered.fileWrites().length, 3);
    dispatchShortcut("s");
    await act(async () => { await Promise.resolve(); });
    assert.equal(rendered.fileWrites().length, 3);
    assert.match(rendered.host.textContent, /Folder moved during current destination/);
  } finally { await rendered.cleanup(); }
});

test("discard after a retained version leaves the written text and drops newer typing", async () => {
  const rendered = await renderContinuityApp();
  try {
    const { local } = await retainCompetingVersion(rendered);
    updateEditor(rendered.host, `${local}\nNewer words`);
    dispatchShortcut("e");
    const dialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      return candidate;
    });
    clickButton(rendered.host, "Don't save", dialog);
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    await waitFor(() => assert.match(rendered.host.textContent, /Local words/));
    assert.doesNotMatch(rendered.host.textContent, /Newer words/);
  } finally { await rendered.cleanup(); }
});

test("a retained version does not offer Reload until a later conflict, and Reload then uses disk", async () => {
  const rendered = await renderContinuityApp();
  try {
    await retainCompetingVersion(rendered);
    assert.ok(!Array.from(rendered.host.querySelectorAll("button")).some((button) => button.textContent.trim() === "Use other version"));
    rendered.setDiskContent("Outside reload words");
    rendered.conflictNextWrite();
    dispatchShortcut("s");
    const dialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      return candidate;
    });
    clickButton(rendered.host, "Use other version", dialog);
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    await waitFor(() => assert.match(rendered.host.textContent, /Outside reload words/));
    assert.doesNotMatch(rendered.host.textContent, /Local words/);
  } finally { await rendered.cleanup(); }
});

test("Command-S does not write a pathname after its folder moved", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const words = `${rendered.diskContent()}\nKeep these edits`;
    updateEditor(rendered.host, words);
    rendered.failNextFileWrite({
      category: "invalidInput",
      operation: "inspectWriteTarget",
      message: "The folder moved during saving. The exchanged text went into /tmp/original-folder.",
      detail: "destination-changed",
    });
    dispatchShortcut("s");
    await waitFor(() => assert.match(rendered.host.textContent, /original-folder/));
    assert.equal(rendered.fileWrites().length, 1);
    updateEditor(rendered.host, `${words}\nAnd more`);
    assert.match(rendered.host.textContent, /original-folder/);
    dispatchShortcut("s");
    await act(async () => { await Promise.resolve(); });
    assert.equal(rendered.fileWrites().length, 1);
    assert.ok(!document.querySelector('[role="dialog"]'));
    rendered.setSaveDialogPath("/tmp/after-move.md");
    clickButton(rendered.host, "Save As…");
    await waitFor(() => assert.equal(rendered.fileWrites().length, 2));
    assert.equal(rendered.fileWrites()[1].path, "/tmp/after-move.md");
    assert.equal(rendered.fileWrites()[1].content, `${words}\nAnd more`);
    await waitFor(() => assert.match(rendered.host.textContent, /after-move\.md/));
    assert.doesNotMatch(rendered.host.textContent, /original-folder/);
  } finally { await rendered.cleanup(); }
});

for (const heldStage of ["history", "session", "bootstrap", "native drain"]) {
  test(`startup deadline exposes working controls with pending ${heldStage}`, async (context) => {
    const restoreLocalStorage = bindAppLocalStorage();
    const held = deferred();
    const oldHistory = { version: 1, files: [{ path: "/tmp/kept.md", name: "kept.md", openedAt: 1, lastHeadingId: "kept-position" }] };
    const history = { value: structuredClone(oldHistory), writes: [],
      read: heldStage === "history" ? () => held.promise : undefined };
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const rendered = await renderContinuityApp({
      initialNativePath: heldStage === "native drain" ? held.promise : null,
      initialSessionOperation: heldStage === "session" ? held : null,
      bootstrapRead: heldStage === "bootstrap" ? held.promise : null,
      recentStorage: history, readySelector: null, freshStorage: true,
    });
    try {
      await act(async () => Promise.resolve());
      assert.ok(!rendered.host.querySelector("header"));
      await act(async () => context.mock.timers.tick(3000));
      await waitFor(() => assert.ok(rendered.host.querySelector("header")));
      if (["history", "bootstrap"].includes(heldStage)) {
        assert.match(rendered.host.textContent, /history.*unavailable/i);
        assert.equal(history.writes.filter(write => write.key === "recent-files").length, 0);
      }
      // Visible controls must work while the operation remains unresolved.
      rendered.setOpenDialogPath("/tmp/user-selected.md");
      clickButton(rendered.host, "Open");
      await waitFor(() => assert.match(rendered.host.textContent, /user-selected\.md/));
      if (["history", "bootstrap"].includes(heldStage)) {
        assert.equal(history.writes.filter(write => write.key === "recent-files").length, 0);
        assert.deepEqual(history.value, oldHistory);
      }
      await act(async () => {
        held.resolve(heldStage === "bootstrap" ? { settingsReady: true, settingsError: null }
          : heldStage === "native drain" ? null
          : heldStage === "history" ? oldHistory
          : { filePath: "/tmp/stale-session.md", headingId: null });
      });
      await waitFor(() => assert.ok(history.value.files.some(file => file.path === "/tmp/user-selected.md")));
      assert.equal(history.value.files.find(file => file.path === "/tmp/kept.md").lastHeadingId, "kept-position");
      assert.deepEqual(rendered.openedPaths(), ["/tmp/user-selected.md"]);
      clickButton(rendered.host, "New");
      await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    } finally {
      context.mock.timers.reset();
      held.resolve(null);
      await rendered.cleanup();
      restoreLocalStorage();
    }
  });
}

for (const stored of [false, "true", { unexpected: true }]) {
  test(`sidebar hydration respects user intent and boolean values: ${JSON.stringify(stored)}`, async () => {
    const restoreLocalStorage = bindAppLocalStorage();
    const held = deferred();
    const storage = { value: { version: 1, files: [] }, writes: [] };
    const rendered = await renderContinuityApp({ sidebarRead: held.promise, recentStorage: storage, freshStorage: true });
    try {
      const toggle = rendered.host.querySelector('button[aria-label="Sidebar"]');
      assert.ok(!rendered.host.querySelector("aside"));
      if (stored === false) flushSync(() => toggle.click());
      await act(async () => held.resolve(stored));
      assert.equal(Boolean(rendered.host.querySelector("aside")), stored === false);
      if (stored === false) {
        assert.equal(window.localStorage.getItem("bindars-sidebar-visible"), "true");
        assert.equal(storage.writes.findLast(write => write.key === "sidebar-visible").value, true);
      }
    } finally {
      held.resolve(null);
      await rendered.cleanup();
      restoreLocalStorage();
    }
  });
}

test("a malformed saved heading still opens a usable document", async () => {
  const restoreLocalStorage = bindAppLocalStorage();
  const session = deferred();
  session.resolve({ filePath: "/tmp/continuity.md", headingId: { toString: null } });
  const rendered = await renderContinuityApp({ initialNativePath: null, initialSessionOperation: session, freshStorage: true });
  try {
    assert.ok(rendered.host.querySelector("#second"));
    clickButton(rendered.host, "New");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
  } finally {
    await rendered.cleanup();
    restoreLocalStorage();
  }
});

for (const outcome of ['created', 'cancelled', 'notes-exist', 'missing-folder', 'storage-failed', 'write-failed']) {
  test(`Make a copy keeps the source in reading mode until adoption: ${outcome}`, async () => {
    const picker = deferred();
    const view = await renderContinuityApp({
      sampleFlow: { dialogs: [], dialog: () => picker.promise },
      copyDestinationCheck: path => {
        if (outcome === 'notes-exist') throw 'This name already has saved notes. Choose another name.';
        if (outcome === 'missing-folder') throw {
          category: 'notFound', operation: 'resolveWriteParent',
          message: 'Bindars could not locate the destination folder.', detail: 'synthetic missing parent',
        };
        if (outcome === 'storage-failed') throw {
          category: 'unknown', operation: 'accessRecoveryData',
          message: "Couldn't open your saved highlights and notes. Your existing highlights, notes, and bookmarks were kept.", detail: 'synthetic storage failure',
        };
        return path;
      },
    });
    try {
      const source = view.diskContent();
      if (outcome === 'write-failed') view.failNextFileWrite(new Error('Copy destination is full'));
      flushSync(() => view.host.querySelector('button[aria-label="Export options"]').click());
      clickButton(view.host, 'Make a copy…');
      await waitFor(() => assert.equal(view.saveDialogs().length, 1));
      assert.ok(view.host.querySelector('.cm-editor') === null);
      assert.equal(view.fileWrites().length, 0);
      assert.equal(view.host.querySelector('[aria-label="Edit mode"]').disabled, true);
      await act(async () => picker.resolve(outcome === 'cancelled' ? null : '/tmp/continuity copy.md'));
      await waitFor(() => assert.equal(view.host.querySelector('[aria-label="Edit mode"]').disabled, false));
      if (outcome === 'created') {
        await waitFor(() => assert.ok(view.host.querySelector('.cm-editor')));
        assert.equal(view.fileWrites().length, 1);
        assert.equal(view.fileWrites()[0].path, '/tmp/continuity copy.md');
        assert.equal(view.fileWrites()[0].createNew, true);
        assert.equal(view.fileWrites()[0].force, false);
        assert.equal(findEditorView(view.host).state.sliceDoc(), source);
      } else {
        assert.ok(view.host.querySelector('.cm-editor') === null);
        assert.equal(view.diskContent(), source);
        assert.equal(view.fileWrites().length, outcome === 'write-failed' ? 1 : 0);
        if (outcome === 'notes-exist') assert.match(document.body.textContent, /saved notes/);
        if (outcome === 'missing-folder') {
          assert.match(document.body.textContent, /destination folder is no longer available/);
          assert.doesNotMatch(document.body.textContent, /Couldn't open your saved highlights and notes/);
        }
        if (outcome === 'storage-failed') assert.match(document.body.textContent, /Couldn't open your saved highlights and notes/);
        assert.doesNotMatch(document.body.textContent, /synthetic missing parent|synthetic storage failure/);
      }
      assert.ok(view.fileWrites().every(write => write.path !== '/tmp/continuity.md'));
    } finally { picker.resolve(null); await view.cleanup(); }
  });
}

test('Make a Copy while an edit is still unsaved writes the edited text', async () => {
  const view = await renderContinuityApp();
  const departingSave = deferred();
  const savedRevision = {
    conflict: false,
    canonicalPath: '/tmp/continuity.md',
    name: 'continuity.md',
    currentRevision: { mtimeMs: 2, size: 1, contentHash: 'r2' },
  };
  try {
    dispatchShortcut('e');
    await waitFor(() => assert.ok(view.host.querySelector('.cm-editor')));
    const edited = `${view.diskContent()}\n\nJust typed words.`;
    updateEditor(view.host, edited);
    view.setSaveDialogPath('/tmp/continuity copy.md');
    view.deferNextWrite(departingSave);
    await act(async () => emit('bindars://menu-action', { action: 'copy-document' }));
    await waitFor(() => assert.ok(departingSave.args));
    assert.equal(departingSave.args.path, '/tmp/continuity.md');
    assert.equal(departingSave.args.content, edited);
    // The departing save publishes the edited text, then Make a Copy runs
    // before React renders that publication.
    savedRevision.currentRevision.size = edited.length;
    const originalError = console.error;
    console.error = (...args) => {
      if (args.some(arg => typeof arg === 'string' && arg.includes('not wrapped in act'))) return;
      originalError(...args);
    };
    departingSave.resolve(savedRevision);
    try {
      for (let step = 0; step < 200; step += 1) await Promise.resolve();
    } finally {
      console.error = originalError;
    }
    const copy = view.fileWrites().find(write => write.path === '/tmp/continuity copy.md');
    assert.ok(copy, 'the copy is written before the next render');
    assert.equal(copy.content, edited);
    await act(async () => {});
  } finally {
    departingSave.resolve(savedRevision);
    await view.cleanup();
  }
});

for (const format of ["markdown", "fountain"]) {
  for (const readyBy of ["history", "deadline"]) {
    test(`reader headings survive late startup mount: ${format}, ${readyBy}`, async (context) => {
      const held = deferred();
      const history = { value: { version: 1, files: [] }, writes: [], read: () => held.promise };
      context.mock.timers.enable({ apis: ["setTimeout"] });
      const isFountain = format === "fountain";
      const heading = isFountain ? "INT. ROOM - DAY" : "Second";
      const rendered = await renderContinuityApp({
        requestedPath: `/tmp/late.${isFountain ? "fountain" : "md"}`,
        initialContent: isFountain ? "INT. ROOM - DAY\n\nA reader waits.\n\nNORA\nReady.\n" : undefined,
        recentStorage: history, readySelector: null,
      });
      try {
        await waitFor(() => assert.equal(rendered.openedPaths().length, 1));
        await act(async () => new Promise(setImmediate));
        assert.ok(!rendered.host.querySelector("article"), "startup still hides the prepared document");
        await act(async () => {
          if (readyBy === "history") held.resolve(history.value);
          else context.mock.timers.tick(3000);
        });
        await waitFor(() => assert.ok(rendered.host.querySelector("article h1[id], article h2[id], article h3[id]")));
        await waitFor(() => assert.ok(Array.from(rendered.host.querySelectorAll('nav[aria-label="Contents"] button'))
          .some(button => button.textContent.trim() === heading), "Contents must include the rendered heading"));
        assert.doesNotMatch(rendered.host.textContent, /No headings/);
      } finally {
        context.mock.timers.reset();
        held.resolve(history.value);
        await rendered.cleanup();
      }
    });
  }
}

test("Recent saves a section selected before history finished loading", async (context) => {
  const held = deferred();
  const path = "/tmp/late-history.md";
  const history = { value: { version: 1, files: [
    { path, name: "late-history.md", openedAt: 1, lastHeadingId: "first" },
  ] }, writes: [], read: () => held.promise };
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const rendered = await renderContinuityApp({ requestedPath: path, recentStorage: history, readySelector: null });
  try {
    await waitFor(() => assert.equal(rendered.openedPaths().length, 1));
    await act(async () => context.mock.timers.tick(3000));
    const second = await waitFor(() => {
      const button = [...rendered.host.querySelectorAll('[aria-label="Contents"] button')]
        .find(button => button.textContent.trim() === "Second");
      assert.ok(button); return button;
    });
    await act(async () => second.click());
    await act(async () => context.mock.timers.tick(1000));
    assert.equal(history.writes.filter(write => write.key === "recent-files").length, 0);
    await act(async () => held.resolve(history.value));
    await waitFor(() => assert.ok(history.writes.some(write => write.key === "recent-files")));
    await act(async () => context.mock.timers.tick(1500));
    assert.equal(history.value.files.find(file => file.path === path).lastHeadingId, "second");
  } finally {
    context.mock.timers.reset();
    held.resolve(history.value);
    await rendered.cleanup();
  }
});

test("saved heading restores when the reader mounts after the session document loads", async () => {
  const held = deferred();
  const history = { value: { version: 1, files: [] }, writes: [], read: () => held.promise };
  const rendered = await renderContinuityApp({ restoreHeadingId: "second", recentStorage: history, readySelector: null });
  try {
    await waitFor(() => assert.equal(rendered.openedPaths().length, 1));
    await act(async () => new Promise(setImmediate));
    assert.ok(!rendered.host.querySelector("article"));
    await act(async () => held.resolve(history.value));
    await waitFor(() => assert.ok(rendered.host.querySelector("#second")));
    await waitFor(() => assert.ok(rendered.scrolledIds.includes("second"), "restore waits for the startup-hidden reader to mount"));
  } finally {
    held.resolve(history.value);
    await rendered.cleanup();
  }
});

test("startup restoration persists the same heading across two launches", async () => {
  const restoreLocalStorage = bindAppLocalStorage();
  let savedHeading = "second";
  try {
    for (let launch = 0; launch < 2; launch += 1) {
      const held = deferred();
      const history = { value: { version: 1, files: [] }, writes: [], read: () => held.promise };
      const rendered = await renderContinuityApp({ restoreHeadingId: savedHeading, recentStorage: history, readySelector: null });
      try {
        await waitFor(() => assert.equal(rendered.openedPaths().length, 1));
        await act(async () => new Promise(setImmediate));
        assert.ok(!rendered.host.querySelector("article"), "document is prepared before the reader mounts");
        // Happy DOM has no layout: give the real App a scrollable reader and
        // source-line positions, including scrollIntoView's CSS scroll margin.
        const originalBounds = window.HTMLElement.prototype.getBoundingClientRect;
        window.HTMLElement.prototype.getBoundingClientRect = function () {
          if (this.tagName === "MAIN") {
            Object.defineProperties(this, {
              clientHeight: { value: 400, configurable: true },
              scrollHeight: { value: 2000, configurable: true },
            });
            return { x: 0, y: 50, top: 50, bottom: 450, left: 0, right: 800, width: 800, height: 400, toJSON() {} };
          }
          return originalBounds.call(this);
        };
        const { HEADING_SCROLL_MARGIN_PX } = require("../.tmp/workspace-tests/src/lib/scroll-constants.js");
        window.HTMLElement.prototype.scrollIntoView = function () {
          const main = rendered.host.querySelector("main");
          if (main && this.id) {
            main.scrollTop += this.getBoundingClientRect().top - main.getBoundingClientRect().top - HEADING_SCROLL_MARGIN_PX;
          }
        };
        await act(async () => held.resolve(history.value));
        await waitFor(() => assert.ok(rendered.host.querySelector("#second")));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 2300)); });
        const saved = history.writes.findLast(write => write.key === "session")?.value;
        assert.ok(saved, "the session must actually be persisted");
        assert.equal(saved.headingId, "second", `launch ${launch + 1} must not move the saved heading backward`);
        assert.equal(history.value.files.find(file => file.path === "/tmp/continuity.md")?.lastHeadingId, "second");
        savedHeading = saved.headingId;
      } finally {
        held.resolve(history.value);
        await rendered.cleanup();
      }
    }
  } finally {
    restoreLocalStorage();
  }
});

test("Focus mode retains a focused selection-toolbar action that remains visible", async () => {
  const rendered = await renderContinuityApp();
  try {
    await selectReaderParagraph(rendered);
    const button = await waitFor(() => rendered.host.querySelector('[aria-label="Highlight Yellow"]') || assert.fail('selection action missing'));
    button.focus();
    flushSync(() => button.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })));
    assert.ok(!rendered.host.querySelector('header'));
    assert.ok(button.isConnected);
    assert.ok(document.activeElement === button, 'a surviving selection action must retain focus');
  } finally {
    window.getSelection().removeAllRanges();
    await rendered.cleanup();
  }
});

test("welcome keeps reader controls dormant until a document opens and offers accessible help", async () => {
  const rendered = await renderContinuityApp({ initialNativePath: null, readySelector: ".empty-state", sampleFlow: sampleFixture() });
  try {
    assert.ok(!rendered.host.querySelector('[data-reader-panel="toc"]'));
    assert.ok(!rendered.host.querySelector('[data-reader-panel="notes"]'));
    assert.ok(!rendered.host.querySelector('button[aria-label="Contents"]'));
    assert.ok(!rendered.host.querySelector('button[aria-label="Highlights & notes"]'));
    assert.equal(dispatchWindowKey("?").defaultPrevented, false);
    assert.ok(!document.querySelector('[role="dialog"]'));
    dispatchShortcut("j");
    dispatchShortcut("m", { shiftKey: true });
    dispatchShortcut("f", { shiftKey: true });
    assert.ok(rendered.host.querySelector("header"), "Focus mode must not hide the welcome controls");
    assert.ok(!rendered.host.querySelector('[data-reader-panel="toc"]'));
    const shortcutButton = [...rendered.host.querySelectorAll(".empty-state button")]
      .find(button => button.textContent === "Keyboard Shortcuts");
    shortcutButton.focus();
    flushSync(() => shortcutButton.click());
    assert.match(document.querySelector('[role="dialog"]').textContent, /Keyboard Shortcuts/);
    dispatchElementKey(document.activeElement, "Escape");
    assert.ok(document.activeElement === shortcutButton);
    dispatchShortcut("?");
    assert.ok(document.querySelector('[role="dialog"]'));
    dispatchShortcut("?");
    assert.ok(!document.querySelector('[role="dialog"]'));
    rendered.setOpenDialogPath("/tmp/ready.md");
    clickButton(rendered.host, "Open File…");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.ok(rendered.host.querySelector('nav[aria-label="Contents"]'),
      "hidden panel shortcuts must not change the preference");
    assert.ok(!rendered.host.querySelector('[aria-label="Close highlights & notes"]'));
  } finally { await rendered.cleanup(); }
});

for (const category of ["notFound", "permissionDenied", "resourceUnavailable"]) {
  test("startup recovery preserves recent files and reports " + category, async () => {
    const failed = deferred();
    const path = "/tmp/continuity.md";
    const history = { value: { version: 1, files: [
      { path, name: "continuity.md", openedAt: 100, lastHeadingId: "second" },
    ] }, writes: [] };
    const rendered = await renderContinuityApp({
      restoreHeadingId: "second", initialOpenOperation: failed, readySelector: "main", recentStorage: history,
    });
    try {
      await waitFor(() => assert.ok(failed.args));
      assert.ok(!rendered.host.querySelector(".empty-state"), "the restore reads behind the launch view, not the welcome screen");
      await act(async () => failed.reject({
        category, operation: "readDocument", message: "The storage request is unavailable.", detail: "fixture",
      }));
      await waitFor(() => assert.ok(rendered.host.querySelector(".empty-state-recovery")));
      assert.match(rendered.host.textContent, category === "notFound" ? /Couldn’t find continuity.md/ :
        category === "permissionDenied" ? /Couldn’t access continuity.md/ : /The storage request is unavailable/);
      assert.doesNotMatch(rendered.host.textContent, /Resume:/);
      assert.equal(history.value.files.length, 1);
      const blocked = history.writes.find(write => write.key === "session" && write.value.restoreDisabled);
      assert.equal(Boolean(blocked), category === "notFound", "only a confirmed missing file stops automatic reopen");
      assert.equal(rendered.annotationWrites.length, 0);
      const retry = rendered.host.querySelector('[aria-label="Retry opening continuity.md"]');
      assert.ok(retry && !retry.disabled);
      flushSync(() => retry.click());
      await waitFor(() => assert.ok(rendered.host.querySelector("article")));
      assert.ok(rendered.scrolledIds.includes("second"), "Retry retains the saved reading position");
      assert.ok(!rendered.host.querySelector(".empty-state-recovery"));
    } finally { await rendered.cleanup(); }
  });
}

// Below one document, Home's Open is the "Open a file…" row.
for (const action of ["Open a file…", "Try an Example…"]) {
  test("persisted missing-file recovery survives a cancelled " + action, async () => {
    const path = "/tmp/missing.md";
    const dialog = deferred();
    const flow = sampleFixture({ dialog: () => dialog.promise });
    // Try an Example… is on the first-run screen, so that case has no history.
    const history = { version: 3, value: { version: 1, files: action === "Try an Example…" ? [] : [
      { path, name: "missing.md", openedAt: 1, lastHeadingId: "second" },
    ] }, writes: [] };
    const retry = () => rendered.host.querySelector('[aria-label="Retry opening missing.md"]')
      ?? [...rendered.host.querySelectorAll(".empty-state-recovery-message button")].find(button => button.textContent === "Retry");
    const rendered = await renderContinuityApp({
      initialNativePath: null,
      initialSessionOperation: { promise: Promise.resolve({ filePath: path, headingId: "second", savedAt: 1, restoreDisabled: true }) },
      readySelector: ".empty-state-recovery", recentStorage: history, sampleFlow: flow,
    });
    try {
      if (action === "Open a file…") rendered.deferNextOpenDialog(dialog);
      // Home's row also shows its description and key hint after the title.
      flushSync(() => [...rendered.host.querySelectorAll(".empty-state button")]
        .find(button => button.textContent.startsWith(action)).click());
      await waitFor(() => assert.ok(action === "Open a file…" ? dialog.args : flow.dialogs.length));
      assert.ok(rendered.host.querySelector(".empty-state-recovery"));
      assert.equal(retry().disabled, true);
      await act(async () => dialog.resolve(null));
      await waitFor(() => assert.equal(retry().disabled, false));
      assert.ok(!rendered.host.querySelector("article"));
      assert.deepEqual(rendered.openedPaths(), []);
      assert.match(rendered.host.textContent, /Couldn’t find missing.md/);
      flushSync(() => retry().click());
      await waitFor(() => assert.ok(rendered.host.querySelector("article")));
      assert.deepEqual(rendered.openedPaths(), [path]);
      assert.ok(rendered.scrolledIds.includes("second"));
      assert.ok(!rendered.host.querySelector(".empty-state-recovery"));
    } finally { await rendered.cleanup(); }
  });
}

test("a newer open error takes precedence over persisted missing-file recovery", async () => {
  const rendered = await renderContinuityApp({
    initialNativePath: null,
    initialSessionOperation: { promise: Promise.resolve({ filePath: "/tmp/old-missing.md", headingId: null, savedAt: 1, restoreDisabled: true }) },
    readySelector: ".empty-state-recovery",
  });
  try {
    const failed = deferred();
    rendered.deferNextOpen(failed);
    rendered.setOpenDialogPath("/tmp/new-missing.md");
    clickButton(rendered.host, "Open File…");
    await waitFor(() => assert.ok(failed.args));
    await act(async () => failed.reject({ category: "notFound", operation: "readDocument", message: "File missing", detail: "fixture" }));
    await waitFor(() => assert.match(rendered.host.textContent, /Couldn’t find new-missing.md/));
    assert.doesNotMatch(rendered.host.querySelector(".empty-state-recovery").textContent, /old-missing.md/);

    // Retrying that newer file, and cancelling its slow read, keep naming it.
    const recovery = () => rendered.host.querySelector(".empty-state-recovery-message");
    const retry = () => [...recovery().querySelectorAll("button")].find(button => button.textContent === "Retry");
    const stalled = deferred();
    rendered.deferNextOpen(stalled);
    flushSync(() => retry().click());
    await waitFor(() => assert.equal(stalled.args?.path, "/tmp/new-missing.md"));
    assert.match(recovery().textContent, /Couldn’t find new-missing.md/);
    assert.doesNotMatch(rendered.host.textContent, /old-missing.md/);
    assert.equal(retry().disabled, true);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_050)); });
    const cancel = [...rendered.host.querySelectorAll("button")].find(button => button.textContent.trim() === "Cancel");
    flushSync(() => cancel.click());
    await waitFor(() => assert.equal(retry().disabled, false));
    assert.match(recovery().textContent, /Couldn’t find new-missing.md/);
    assert.doesNotMatch(rendered.host.textContent, /old-missing.md/);
    assert.ok(!rendered.host.querySelector("article"));
  } finally { await rendered.cleanup(); }
});

function missingRecentFixture(path = "/tmp/missing.md") {
  return {
    initialNativePath: null,
    initialSessionOperation: { promise: Promise.resolve({ filePath: path, headingId: "second", savedAt: 1, restoreDisabled: true }) },
    readySelector: ".empty-state-recovery",
    recentStorage: { version: 3, value: { version: 1, files: [
      { path, name: "missing.md", openedAt: 1, lastHeadingId: "second" },
    ] }, writes: [] },
  };
}

test("retrying the missing file itself keeps its recovery while the read is pending", async () => {
  const fixture = missingRecentFixture();
  const rendered = await renderContinuityApp(fixture);
  try {
    const pending = deferred();
    rendered.deferNextOpen(pending);
    flushSync(() => rendered.host.querySelector('[aria-label="Retry opening missing.md"]').click());
    await waitFor(() => assert.equal(pending.args?.path, "/tmp/missing.md"));
    assert.match(rendered.host.querySelector(".empty-state-recovery").textContent, /Couldn’t find missing.md/);
    assert.match(rendered.host.textContent, /Opening…/);
    assert.equal(rendered.host.querySelector('[aria-label="Retry opening missing.md"]').disabled, true);
    await act(async () => pending.resolve({
      canonicalPath: "/tmp/missing.md", name: "missing.md", content: rendered.diskContent(),
      revision: { mtimeMs: 1, size: 1, contentHash: "r1" },
    }));
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.ok(!rendered.host.querySelector(".empty-state-recovery"));
    assert.ok(rendered.scrolledIds.includes("second"));
    assert.ok(!fixture.recentStorage.writes.some(write => write.key === "session" && write.value === null),
      "a successful retry re-enables restore through the ordinary session write, not by forgetting");
  } finally { await rendered.cleanup(); }
});

for (const control of ["Dismiss", "Remove"]) {
  test(`${control} clears persisted missing-file recovery and stops it returning at launch`, async () => {
    const fixture = missingRecentFixture();
    const rendered = await renderContinuityApp(fixture);
    try {
      const button = control === "Remove"
        ? rendered.host.querySelector('[aria-label="Remove missing.md from Recent"]')
        : [...rendered.host.querySelector(".empty-state-recovery-message").querySelectorAll("button")]
          .find(candidate => candidate.textContent === "Dismiss");
      button.focus();
      flushSync(() => button.click());
      assert.ok(!rendered.host.querySelector(".empty-state-recovery"));
      assert.equal(rendered.host.querySelector(".empty-state h1").textContent, "Home");
      const entry = rendered.host.querySelector('[aria-label="Open missing.md, tmp"]');
      if (control === "Remove") {
        assert.equal(entry, null);
        await waitFor(() => assert.deepEqual(fixture.recentStorage.value.files, []));
      } else {
        assert.equal(entry.disabled, false, "Dismiss keeps the entry in recent files");
        assert.equal(fixture.recentStorage.value.files.length, 1);
        // Home's Open below one document is the "Open a file…" row.
        assert.ok(document.activeElement === [...rendered.host.querySelectorAll("button")]
          .find(candidate => candidate.textContent.startsWith("Open a file…")));
      }
      await waitFor(() => assert.ok(fixture.recentStorage.writes.some(write => write.key === "session" && write.value?.kind === "home"),
        "dismissing saves Home in place of the stored unavailable session"));
      assert.deepEqual(rendered.openedPaths(), []);
    } finally { await rendered.cleanup(); }
  });
}

test("reader selection boundary contains the document but excludes panels, hints, Find, toasts and dialogs", async () => {
  const rendered = await renderContinuityApp({
    initialContent: "# First\n\n[Missing section](#missing-section)\n\n## Second\n\nClosing words.",
    sidebarRead: Promise.resolve(true),
  });
  const originalWidth = window.innerWidth;
  rendered.host.id = "root";
  try {
    window.innerWidth = 1600;
    flushSync(() => window.dispatchEvent(new Event("resize")));
    const main = rendered.host.querySelector("main.reading-surface");
    assert.ok(main);
    assert.equal(main.tabIndex, -1);
    assert.ok(main.contains(rendered.host.querySelector("article.markdown-body")));
    assert.ok(main.contains(rendered.host.querySelector("#second")));

    dispatchShortcut("m", { shiftKey: true });
    dispatchShortcut("f");
    for (const selector of [
      '[data-reader-panel="sidebar"]', '[data-reader-panel="toc"]',
      '[data-reader-panel="notes"]', '.hint-bar', '.search-bar',
    ]) {
      const element = await waitFor(() => rendered.host.querySelector(selector) || assert.fail(`missing ${selector}`));
      assert.ok(element.closest("#root") === rendered.host, selector);
      assert.equal(main.contains(element), false, selector);
    }

    // Use a real app notification; ToastProvider renders it beside App.
    flushSync(() => main.querySelector('a[href="#missing-section"]').click());
    const notification = await waitFor(() => rendered.host.querySelector('[role="alert"]') || assert.fail("missing toast"));
    assert.match(notification.textContent, /Link target.*not found/);
    assert.ok(notification.closest("#root") === rendered.host);
    assert.equal(main.contains(notification), false);
    assert.equal(rendered.host.querySelector(".app-shell").contains(notification), false);

    dispatchShortcut("k");
    const dialog = await waitFor(() => document.querySelector('#dialog-root [role="dialog"]') || assert.fail("missing dialog"));
    assert.equal(rendered.host.contains(dialog), false);
    assert.ok(dialog.closest("#dialog-root").parentElement === document.body);
  } finally {
    window.innerWidth = originalWidth;
    await rendered.cleanup();
  }
});

test("a late reading hint stays outside the restored document's scroller", async () => {
  const hint = deferred();
  const rendered = await renderContinuityApp({ restoreHeadingId: "second", readingHintRead: hint.promise });
  try {
    assert.ok(rendered.scrolledIds.includes("second"));
    assert.ok(!rendered.host.querySelector(".hint-bar"));
    await act(async () => hint.resolve(null));
    await waitFor(() => assert.ok(rendered.host.querySelector(".hint-bar")));
    const main = rendered.host.querySelector("main");
    assert.equal(main.contains(rendered.host.querySelector(".hint-bar")), false);
    const dismiss = rendered.host.querySelector('[aria-label="Dismiss reading hint"]');
    dismiss.focus();
    flushSync(() => dismiss.click());
    assert.ok(document.activeElement === main);
    assert.ok(!rendered.host.querySelector(".hint-bar"));
    assert.ok(main.querySelector("#second"));
  } finally { await rendered.cleanup(); }
});

test("welcome hint dismisses once without reopening when another document is read", async () => {
  const history = { value: { version: 1, files: [] }, writes: [] };
  const rendered = await renderContinuityApp({ recentStorage: history });
  try {
    const dismiss = await waitFor(() => rendered.host.querySelector('[aria-label="Dismiss reading hint"]') || assert.fail("missing hint"));
    const main = rendered.host.querySelector("main");
    dismiss.focus();
    flushSync(() => dismiss.click());
    assert.ok(!rendered.host.querySelector('[aria-label="Dismiss reading hint"]'));
    assert.ok(document.activeElement === main);
    await waitFor(() => assert.ok(history.writes.some(write => write.key === "reading-hint-dismissed" && write.value === true)));
    rendered.setOpenDialogPath("/tmp/another.md");
    clickButton(rendered.host, "Open");
    await waitFor(() => assert.equal(rendered.openedPaths().at(-1), "/tmp/another.md"));
    assert.ok(!rendered.host.querySelector('[aria-label="Dismiss reading hint"]'));
  } finally { await rendered.cleanup(); }
});

test("the first accepted highlight retires the reading hint", async () => {
  const history = { value: { version: 1, files: [] }, writes: [] };
  const rendered = await renderContinuityApp({ recentStorage: history });
  try {
    await waitFor(() => assert.ok(rendered.host.querySelector(".hint-bar")));
    await selectReaderParagraph(rendered);
    flushSync(() => rendered.host.querySelector('[aria-label="Highlight Yellow"]').click());
    await waitFor(() => assert.ok(rendered.annotationWrites.length));
    assert.ok(!rendered.host.querySelector(".hint-bar"));
    await waitFor(() => assert.ok(history.writes.some(write => write.key === "reading-hint-dismissed" && write.value)));
  } finally { window.getSelection().removeAllRanges(); await rendered.cleanup(); }
});

test("the reading hint holds its place while the next document's highlights load", async () => {
  const rendered = await renderContinuityApp();
  const readingHint = () => rendered.host.querySelector('[aria-label="Dismiss reading hint"]');
  const openWithHeldHighlights = async path => {
    const load = deferred();
    rendered.deferNextAnnotationLoad(load);
    rendered.setOpenDialogPath(path);
    clickButton(rendered.host, "Open");
    await waitFor(() => assert.equal(load.args?.path, path));
    return load;
  };
  try {
    await waitFor(() => assert.ok(readingHint()));
    const plain = await openWithHeldHighlights("/tmp/plain.md");
    assert.match(rendered.host.querySelector(".document-header-filename").textContent, /plain\.md/);
    assert.ok(readingHint(), "the strip stays while this document's highlights load");
    await act(async () => plain.resolve(null));
    assert.ok(readingHint());

    const marked = await openWithHeldHighlights("/tmp/marked.md");
    assert.ok(readingHint());
    await act(async () => marked.resolve({ version: 3, bookmarks: [],
      highlights: [{ id: "kept", exact: "Closing words", prefix: "", suffix: "", color: "yellow" }] }));
    await waitFor(() => assert.ok(!readingHint(), "it goes once the document turns out to have highlights"));

    const broken = await openWithHeldHighlights("/tmp/broken.md");
    await act(async () => broken.reject(new Error("Synthetic annotation read failure")));
    await waitFor(() => assert.ok(!readingHint(), "a failed load keeps it hidden"));
  } finally { await rendered.cleanup(); }
});

for (const shown of [true, false]) {
  test(`opening ${shown ? "over a shown document keeps its status off the page until it is slow" : "from Home shows its status at once"}`, async () => {
    const rendered = await renderContinuityApp(shown ? {} : { initialNativePath: null, readySelector: ".empty-state" });
    const pending = deferred();
    try {
      rendered.deferNextOpen(pending);
      rendered.setPendingNativeOpenPath("/tmp/next.md");
      await act(async () => { await emit("bindars://native-open-available"); });
      await waitFor(() => assert.equal(pending.args?.path, "/tmp/next.md"));
      const status = [...rendered.host.querySelectorAll('main [role="status"]')]
        .find(node => /Opening file/.test(node.textContent));
      assert.ok(status, "assistive technology still hears the open");
      assert.equal(Boolean(status.closest(".sr-only")), shown);
      if (shown) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_050)); });
        assert.match(status.textContent, /Still opening/);
        assert.equal(status.closest(".sr-only"), null, "a slow open shows on the page with Cancel");
        assert.ok([...status.parentElement.querySelectorAll("button")].some(button => button.textContent.trim() === "Cancel"));
      }
      await act(async () => pending.resolve({ ...rendered.openResult("# Next"), canonicalPath: "/tmp/next.md", name: "next.md" }));
      await waitFor(() => assert.match(rendered.host.querySelector("article")?.textContent ?? "", /Next/));
    } finally { pending.resolve(null); await rendered.cleanup(); }
  });
}

test('Dismiss on a words-only passage notice also clears its highlights', async () => {
  const content = '# Alpha\n\nRefund policy applies here.';
  const view = await renderContinuityApp({
    requestedPath: '/tmp/Alpha.md', initialContent: content, readySelector: '#alpha',
    workspaceFiles: [paletteWorkspaceFiles[0]], workspaceContent: content,
  });
  try {
    dispatchShortcut('k');
    await waitFor(() => assert.ok(document.querySelectorAll('.command-palette-shell [role="option"]').length >= 1));
    setPaletteQuery(document.querySelector('.command-palette-shell input'), 'policy refund');
    await waitForPaletteSearch();
    const row = document.querySelector('[aria-label^="Passages in"] button');
    assert.ok(row);
    flushSync(() => row.click());
    await waitFor(() => assert.ok(view.host.querySelector('mark.search-highlight-active')));
    const notice = [...view.host.querySelectorAll('[role="status"]')].find(node => /Found words in this passage/.test(node.textContent));
    assert.ok(notice, 'a nearby-terms passage explains itself instead of opening Find');
    assert.ok(!view.host.querySelector('[aria-label="Search in document"]'), 'Find stays hidden for a words-only passage');
    flushSync(() => [...notice.querySelectorAll('button')].find(b => b.textContent === 'Dismiss').click());
    await waitFor(() => assert.equal(view.host.querySelectorAll('mark').length, 0));
    assert.doesNotMatch(view.host.textContent, /Found words in this passage/);
  } finally { await view.cleanup(); }
});

test('an unchanged source with an unresolved rendered passage does not claim the document changed', async () => {
  const content = '# Alpha\n\nRefund policy applies here.';
  const view = await renderContinuityApp({
    requestedPath: '/tmp/Alpha.md', initialContent: content, readySelector: '#alpha',
    workspaceFiles: [paletteWorkspaceFiles[0]], workspaceContent: content,
  });
  try {
    dispatchShortcut('k');
    await waitFor(() => assert.ok(document.querySelectorAll('.command-palette-shell [role="option"]').length));
    setPaletteQuery(document.querySelector('.command-palette-shell input'), 'refund policy');
    await waitForPaletteSearch();
    const row = document.querySelector('[aria-label^="Passages in"] button');
    assert.ok(row);
    // Simulate unexpected rendered output while keeping the confirmed source
    // and its index fingerprint unchanged. This exercises App's failure branch.
    view.host.querySelector('article p').textContent = 'Different displayed text.';
    flushSync(() => row.click());
    await waitFor(() => assert.match(view.host.textContent, /couldn't locate this passage in the displayed document/));
    assert.doesNotMatch(view.host.textContent, /passage has changed|entry is being refreshed/);
    assert.equal(view.host.querySelectorAll('mark.search-highlight-active').length, 0);
  } finally { await view.cleanup(); }
});

const menuActions = ["new", "open", "search-documents", "save", "copy-document", "print", "find", "find-next", "find-previous", "show-shortcuts"];
const menuAction = action => act(async () => emit("bindars://menu-action", { action }));

test("menu New, Open, Save and Make a Copy use the existing document operations", async () => {
  const view = await renderContinuityApp({ sampleFlow: sampleFixture() });
  try {
    view.setOpenDialogPath("/tmp/menu.md"); await menuAction("open");
    await waitFor(() => assert.equal(view.openedPaths().at(-1), "/tmp/menu.md"));
    await waitFor(() => assert.equal(view.host.querySelector('[aria-label="Edit mode"]').disabled, false));
    dispatchShortcut("e"); await waitFor(() => assert.ok(view.host.querySelector(".cm-editor")));
    updateEditor(view.host, "# Saved from the menu"); await menuAction("save");
    await waitFor(() => assert.equal(view.fileWrites().at(-1)?.content, "# Saved from the menu"));
    dispatchShortcut("e"); await waitFor(() => assert.ok(!view.host.querySelector(".cm-editor")));
    view.setSaveDialogPath("/tmp/menu-copy.md"); await menuAction("copy-document");
    await waitFor(() => assert.ok(view.host.querySelector(".cm-editor")));
    assert.match(view.host.textContent, /menu-copy.md/);
    await waitFor(() => assert.equal(view.host.querySelector('[aria-label="Read mode"]').disabled, false));
    await menuAction("new");
    await waitFor(() => assert.equal(findEditorView(view.host).state.doc.toString(), ""));
    assert.equal(view.draftCreates().length, 0);
  } finally { await view.cleanup(); }
});

test("saving a new document in Edit keeps the editor where it is", async () => {
  const rendered = await renderContinuityApp();
  try {
    await menuAction("new");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, "# Kept in place");
    await waitForEditorPublication();
    const main = rendered.host.querySelector("main");
    main.scrollTop = 300;
    rendered.setSaveDialogPath("/tmp/kept.md");
    await menuAction("save");
    await waitFor(() => assert.match(rendered.host.querySelector(".document-header-filename").textContent, /kept\.md/));
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.equal(main.scrollTop, 300, "the adopted path is the same document");
  } finally { await rendered.cleanup(); }
});

test("reloading the same file after an outside change keeps the reader where it is", async () => {
  const rendered = await renderContinuityApp({ initialContent: "Plain words without a heading.", readySelector: "article" });
  try {
    await waitFor(() => assert.ok(rendered.operationLog().includes("watch")));
    const main = rendered.host.querySelector("main");
    main.scrollTop = 400;
    rendered.setDiskContent("Plain words without a heading, changed outside.");
    await act(async () => { await emit("file-changed", { path: "/tmp/continuity.md" }); });
    await waitFor(() => assert.match(rendered.host.querySelector("article").textContent, /changed outside/));
    assert.equal(main.scrollTop, 400);
  } finally { await rendered.cleanup(); }
});

for (const boundary of ["dialog", "transition", "print"]) {
  test(`menu document actions are blocked during a held ${boundary}`, async t => {
    const view = boundary === "print" ? await renderNativePrintApp(t) : await renderContinuityApp();
    try {
      const held = deferred();
      if (boundary === "dialog") await menuAction("show-shortcuts");
      if (boundary === "transition") {
        view.setOpenDialogPath("/tmp/held.md"); view.deferNextOpen(held); await menuAction("open");
        await waitFor(() => assert.ok(held.args));
      }
      if (boundary === "print") await menuAction("print");
      const opened = view.openedPaths(); const writes = view.fileWrites(); const dialogs = view.saveDialogs();
      const dialog = document.querySelector('[role="dialog"]');
      for (let pass = 0; pass < 2; pass++) {
        for (const action of menuActions) await menuAction(action);
        assert.deepEqual(view.openedPaths(), opened); assert.deepEqual(view.fileWrites(), writes);
        assert.deepEqual(view.saveDialogs(), dialogs);
        assert.ok(document.querySelector('[role="dialog"]') === dialog);
        assert.ok(!view.host.querySelector('.cm-editor, .search-bar'));
        if (boundary === "print" && pass === 0) await act(async () => view.pending[0].resolve());
      }
      if (boundary === "transition") {
        await act(async () => held.resolve({ ...view.openResult(), canonicalPath: "/tmp/held.md", name: "held.md" }));
        await waitFor(() => assert.equal(view.host.querySelector('[aria-label="Edit mode"]').disabled, false));
        await menuAction("find"); assert.ok(view.host.querySelector(".search-bar"));
      }
      if (boundary === "print") assert.equal(view.pending.length, 1);
    } finally { if (boundary !== "print") await view.cleanup(); }
  });
}

test("menu Open waits for a held save and preserves a failed save when cancelled", async () => {
  const view = await renderContinuityApp();
  try {
    dispatchShortcut("e"); await waitFor(() => assert.ok(view.host.querySelector(".cm-editor")));
    updateEditor(view.host, "# Menu unsaved");
    const held = deferred(); view.deferNextWrite(held);
    view.setOpenDialogPath("/tmp/next-menu.md"); await menuAction("open");
    await waitFor(() => assert.ok(held.args));
    const before = view.openedPaths();
    for (const action of menuActions) await menuAction(action);
    assert.deepEqual(view.openedPaths(), before);
    await act(async () => held.reject(new Error("Save refused")));
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail("missing save decision"));
    for (const action of menuActions) await menuAction(action);
    assert.ok(document.querySelector('[role="dialog"]') === dialog);
    dispatchWindowKey("Escape");
    assert.equal(findEditorView(view.host).state.doc.toString(), "# Menu unsaved");
    assert.deepEqual(view.openedPaths(), before);
  } finally { await view.cleanup(); }
});

test("sidebar keeps display order through opens and fitting while welcome and storage stay newest-first", async () => {
  const files = ["A", "B", "C", "D", "E", "F"].map((name, i) => ({
    path: `/tmp/${name}.md`, name: `${name}.md`, openedAt: 10 - i, lastHeadingId: null,
  }));
  const history = { version: 3, value: { version: 1, files }, writes: [] };
  const rendered = await renderContinuityApp({ initialNativePath: null, recentStorage: history, readySelector: ".empty-state" });
  const names = scope => [...scope.querySelectorAll('button[aria-label^="Open "]')]
    .map(button => button.getAttribute("aria-label").slice(5).split(",")[0]);
  const sidebar = () => rendered.host.querySelector('aside[aria-label="Sidebar"]');
  const oldWidth = window.innerWidth;
  try {
    assert.deepEqual(names(rendered.host.querySelector(".empty-state-recents")), ["A.md", "B.md", "C.md", "D.md", "E.md"]);
    dispatchShortcut("b");
    assert.deepEqual(names(sidebar()), files.map(file => file.name));
    flushSync(() => sidebar().querySelector('[aria-label^="Open C.md"]').click());
    await waitFor(() => assert.equal(history.value.files[0].name, "C.md"));
    assert.deepEqual(names(sidebar()), files.map(file => file.name));
    assert.equal(sidebar().querySelector('[aria-current="page"]').getAttribute("aria-label").startsWith("Open C.md"), true);
    // Prefer Notes, then let the fit hide/re-show the sidebar without changing intent.
    dispatchShortcut("m", { shiftKey: true });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 600 });
    flushSync(() => window.dispatchEvent(new Event("resize")));
    assert.equal(sidebar(), null);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1400 });
    flushSync(() => window.dispatchEvent(new Event("resize")));
    assert.deepEqual(names(sidebar()), files.map(file => file.name));
    dispatchShortcut("b");
    flushSync(() => rendered.host.querySelector('button[aria-label="Sidebar"]').click());
    assert.deepEqual(names(sidebar()), ["C.md", "A.md", "B.md", "D.md", "E.md", "F.md"]);
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: oldWidth });
    await rendered.cleanup();
  }
});

for (const [route, moveFocus] of [
  ...["row", "welcome", "toolbar"].map(move => ["Recent", move]),
  ...["Open File", "palette", "example", "session Retry"].flatMap(route =>
    ["unchanged", "toolbar"].map(move => [route, move])),
]) {
  test(`welcome ${route} hands focus to the reader unless focus moved outside welcome (${moveFocus})`, async () => {
    const history = { version: 3, value: { version: 1, files: [{
      path: "/tmp/welcome.md", name: "welcome.md", openedAt: 1, lastHeadingId: null,
    }] }, writes: [] };
    // The example and a recovery without a recent row are first-run screens.
    if (route === "session Retry" || route === "example") history.value.files = [];
    const rendered = await renderContinuityApp({
      initialNativePath: null, recentStorage: history,
      readySelector: route === "session Retry" ? ".empty-state-recovery" : ".empty-state",
      initialSessionOperation: route === "session Retry" ? { promise: Promise.resolve({
        filePath: "/tmp/welcome.md", headingId: null, savedAt: 1, restoreDisabled: true,
      }) } : null,
      sampleFlow: sampleFixture(), workspaceContent: "# Welcome\n",
    });
    const pending = deferred();
    const content = "# Opened from welcome\n";
    const opened = { canonicalPath: "/tmp/welcome.md", name: "welcome.md", content,
      revision: { mtimeMs: 2, size: content.length, contentHash: "welcome" } };
    try {
      rendered.deferNextOpen(pending);
      // The page's Open: the welcome's Open File…, or Home's "Open a file…" row below one document.
      const primary = [...rendered.host.querySelectorAll(".empty-state button")]
        .find(button => /^Open (File…|a file…)/.test(button.textContent.trim()));
      primary.focus();
      // By path, not name: the row's name changes when the index publishes the title.
      const row = rendered.host.querySelector('.empty-state [data-path="/tmp/welcome.md"] button');
      if (route === "Recent") {
        await act(async () => { row.focus(); row.click(); });
      } else if (route === "palette") {
        dispatchShortcut("k");
        await waitFor(() => assert.ok(document.querySelector('[role="option"]')));
        dispatchElementKey(document.activeElement, "Enter");
      } else if (route === "Open File") {
        rendered.setOpenDialogPath(opened.canonicalPath);
        await act(async () => primary.click());
      } else {
        rendered.setSaveDialogPath(opened.canonicalPath);
        const trigger = [...rendered.host.querySelectorAll(".empty-state button")]
          .find(button => button.textContent.trim() === (route === "example" ? "Try an Example…" : "Retry"));
        await act(async () => { trigger.focus(); trigger.click(); });
      }
      await waitFor(() => assert.equal(pending.args?.path, opened.canonicalPath));
      if (route === "Recent") assert.ok(document.activeElement === row, "the opening row retains focus while reading");
      // Another Home control than the row: the last way to start.
      const other = moveFocus === "welcome"
        ? [...rendered.host.querySelectorAll(".empty-state-content button")].at(-1)
        : rendered.host.querySelector('button[aria-label="Sidebar"]');
      if (moveFocus === "welcome" || moveFocus === "toolbar") {
        other.focus();
        assert.ok(document.activeElement === other);
      }
      await act(async () => { pending.resolve(opened); await pending.promise; });
      await waitFor(() => assert.ok(!rendered.host.querySelector(".empty-state")));
      await waitFor(() => assert.ok(document.activeElement === (moveFocus === "toolbar" ? other : rendered.host.querySelector('main[aria-label="Document"]'))));
    } finally {
      pending.resolve(opened);
      await rendered.cleanup();
    }
  });
}

for (const outcome of ["cancel", "failure"]) {
  test(`welcome Open File ${outcome} keeps the surviving focus choice`, async () => {
    const rendered = await renderContinuityApp({ initialNativePath: null, readySelector: ".empty-state" });
    const pending = deferred();
    try {
      const toolbar = rendered.host.querySelector('button[aria-label="Sidebar"]');
      if (outcome === "cancel") rendered.deferNextOpenDialog(pending);
      else {
        rendered.setOpenDialogPath("/tmp/failed-welcome.md");
        rendered.deferNextOpen(pending);
      }
      clickButton(rendered.host, "Open File…");
      await waitFor(() => assert.ok(pending.args));
      toolbar.focus();
      assert.ok(document.activeElement === toolbar);
      await act(async () => {
        if (outcome === "cancel") pending.resolve(null);
        else pending.reject({ category: "notFound", message: "Missing file" });
      });
      await waitFor(() => assert.equal([...rendered.host.querySelectorAll("button")]
        .find(button => button.textContent.trim() === "Try an Example…").disabled, false));
      assert.ok(rendered.host.querySelector(".empty-state"));
      assert.ok(document.activeElement === toolbar);
      assert.ok(!rendered.host.querySelector("article"));
    } finally { pending.resolve(null); await rendered.cleanup(); }
  });
}

test("Recent records Back at the prior heading, clears Forward, and ignores same-file and failed opens", async () => {
  const history = { version: 3, value: { version: 1, files: ["A", "B", "C"].map(name => ({
    path: `/tmp/${name}.md`, name: `${name}.md`, openedAt: 1, lastHeadingId: "second",
  })) }, writes: [] };
  const rendered = await renderContinuityApp({ requestedPath: "/tmp/A.md", restoreHeadingId: "second", recentStorage: history, sidebarRead: Promise.resolve(true) });
  const back = () => rendered.host.querySelector('[aria-label="Go back"]');
  const forward = () => rendered.host.querySelector('[aria-label="Go forward"]');
  const open = name => act(async () => rendered.host.querySelector(`[aria-label^="Open ${name}.md"]`).click());
  const current = name => assert.ok(rendered.host.querySelector(`[aria-label^="Open ${name}.md"][aria-current="page"]`));
  try {
    await waitFor(() => assert.ok(rendered.scrolledIds.includes("second")));
    await open("A");
    assert.equal(back().disabled, true, "same-file scrolling is not a new history entry");
    const failed = deferred();
    rendered.deferNextOpen(failed);
    const row = rendered.host.querySelector('[aria-label^="Open B.md"]');
    await act(async () => row.focus());
    await open("B");
    await waitFor(() => assert.equal(failed.args?.path, "/tmp/B.md"));
    await act(async () => failed.reject({ category: "notFound", message: "Missing file" }));
    current("A");
    assert.equal(row.disabled, false);
    assert.ok(document.activeElement === row, "a failed open retains row focus");
    assert.equal(back().disabled, true, "failed reads do not create history entries");
    const retryRead = deferred();
    rendered.deferNextOpen(retryRead);
    const retry = rendered.host.querySelector('[aria-label="Retry opening B.md"]');
    await act(async () => { retry.focus(); retry.click(); });
    await waitFor(() => assert.equal(retryRead.args?.path, "/tmp/B.md"));
    assert.ok(document.activeElement === row, "Retry hands focus back before its held read");
    await act(async () => row.click());
    assert.equal(rendered.openedPaths().filter(path => path === "/tmp/B.md").length, 2);
    await act(async () => retryRead.resolve({ ...rendered.openResult(), canonicalPath: "/tmp/B.md", name: "B.md" }));
    await waitFor(() => { current("B"); assert.equal(back().disabled, false); });
    assert.ok(document.activeElement === row, "removing Retry on success retains row focus");
    rendered.scrolledIds.length = 0;
    flushSync(() => back().click());
    await waitFor(() => { current("A"); assert.ok(rendered.scrolledIds.includes("second")); });
    assert.equal(forward().disabled, false);
    await open("C");
    await waitFor(() => current("C"));
    assert.equal(forward().disabled, true, "a new Recent navigation clears Forward");
    flushSync(() => back().click());
    await waitFor(() => current("A"));
    assert.equal(back().disabled, true, "only successful document changes were recorded");
  } finally { await rendered.cleanup(); }
});

test('App Choose passage cancels back to its row and confirms the second duplicate through the existing save/close guards', async () => {
  let failWrite = true;
  const paragraph = 'A'.repeat(40) + 'quote' + 'B'.repeat(40);
  const old = { id: 'recover-me', exact: 'old excerpt', prefix: '', suffix: '', note: 'keep my note', color: 'pink', createdAt: 1, nearestHeadingId: null, future: 42 };
  const rendered = await renderContinuityApp({ initialContent: `# First\n\n${paragraph}\n\n${paragraph}`,
    readySelector: '#first', storedHighlights: [old], annotationWrite: () => { if (failWrite) throw Error('synthetic disk failure'); } });
  try {
    dispatchShortcut('m', { shiftKey: true });
    const trigger = await waitFor(() => rendered.host.querySelector('[data-passage-action="recover-me"]') || assert.fail('Choose passage missing'));
    trigger.focus(); flushSync(() => trigger.click());
    assert.match(rendered.host.textContent, /Select a passage in Read/);
    assert.ok(document.activeElement === rendered.host.querySelector('main'));
    dispatchElementKey(document.activeElement, 'Escape');
    await waitFor(() => assert.ok(document.activeElement === trigger));
    assert.equal(rendered.annotationWrites.length, 0);
    flushSync(() => trigger.click());
    const p = rendered.host.querySelectorAll('article p')[1];
    const range = document.createRange(); range.setStart(p.firstChild, 40); range.setEnd(p.firstChild, 45);
    await act(async () => {
      window.getSelection().removeAllRanges(); window.getSelection().addRange(range);
      document.dispatchEvent(new window.Event('selectionchange'));
    });
    const confirm = [...rendered.host.querySelectorAll('button')].find(b => b.textContent === 'Use this passage');
    assert.ok(confirm && !confirm.disabled); flushSync(() => confirm.click());
    await waitFor(() => assert.match(rendered.host.textContent, /Couldn't save highlights and notes/));
    const changed = rendered.annotationWrites.at(-1).annotations.highlights[0];
    assert.equal(changed.id, old.id); assert.equal(changed.note, old.note); assert.equal(changed.color, old.color);
    assert.equal(changed.createdAt, old.createdAt); assert.equal(changed.future, 42);
    assert.equal(changed.originalExcerpt, old.exact); assert.equal(changed.exact, 'quote');
    assert.match(rendered.host.textContent, /Original excerpt: old excerpt/);
    await waitFor(() => assert.ok(rendered.host.querySelectorAll('article p')[1].querySelector('mark[data-highlight-id="recover-me"]')));
    assert.ok(rendered.host.querySelectorAll('article p')[0].querySelector('mark') === null);
    await act(async () => emit('tauri://close-requested'));
    await waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
    assert.equal(rendered.windowDestroyCount(), 0);
    const keep = [...document.querySelectorAll('[role="dialog"] button')].find(b => /Keep open/i.test(b.textContent));
    assert.ok(keep); flushSync(() => keep.click());
    failWrite = false;
    const retry = [...rendered.host.querySelectorAll('[data-reader-panel="notes"] button')].find(b => b.textContent.trim() === 'Retry');
    assert.ok(retry); flushSync(() => retry.click());
    await waitFor(() => assert.doesNotMatch(rendered.host.querySelector('[data-reader-panel="notes"]').textContent, /Couldn't save highlights and notes/));
    rendered.setOpenDialogPath('/tmp/other.md'); dispatchShortcut('o');
    await waitFor(() => assert.ok(rendered.openedPaths().includes('/tmp/other.md')));
    rendered.setOpenDialogPath('/tmp/continuity.md'); dispatchShortcut('o');
    await waitFor(() => assert.ok(rendered.host.querySelector('mark[data-highlight-id="recover-me"]')));
    assert.ok(rendered.host.querySelectorAll('article p')[1].querySelector('mark[data-highlight-id="recover-me"]'));
  } finally { window.getSelection().removeAllRanges(); await rendered.cleanup(); }
});

async function r01App(options = {}) {
  const { BASE } = require('./_fixtures/highlight-continuity.cjs');
  const source = options.initialContent ?? BASE;
  const { markdownArticle } = require('./_helpers/markdown-reader.cjs');
  const { collectText, rangeForOffsets } = require('../.tmp/workspace-tests/src/lib/dom-text.js');
  const { createPositionedAnchor } = require('../.tmp/workspace-tests/src/lib/text-anchoring.js');
  const reader = markdownArticle(source), index = collectText(reader), start = index.text.lastIndexOf('amber');
  const anchor = await createPositionedAnchor(rangeForOffsets(index.spans, start, start + 5), reader, source);
  const highlight = { ...anchor, id: 'r01-second', color: 'blue', note: 'SECOND original amber', createdAt: 17,
    nearestHeadingId: null, originalExcerpt: 'old amber', future: { keep: true } };
  const rendered = await renderContinuityApp({ initialContent: source, readySelector: '#notes', storedHighlights: [highlight], ...options });
  await waitFor(() => assert.ok(rendered.host.querySelector('mark[data-highlight-id="r01-second"]')));
  return { rendered, highlight, source };
}

async function r01Enter(rendered) {
  dispatchShortcut('e');
  await waitFor(() => assert.ok(rendered.host.querySelector('.cm-editor')));
  return findEditorView(rendered.host);
}

function r01Format(rendered, view, key) {
  const at = view.state.doc.toString().lastIndexOf('amber');
  flushSync(() => view.dispatch({ selection: { anchor: at + 2 } }));
  dispatchEditorKey(rendered.host, key, { ctrlKey: true });
}

async function r01Read(rendered) {
  flushSync(() => rendered.host.querySelector('[aria-label="Read mode"]').click());
  await waitFor(() => assert.ok(rendered.host.querySelector('article')));
}

async function r01AssertSecond(rendered) {
  await waitFor(() => assert.ok(rendered.host.querySelector('mark[data-highlight-id="r01-second"]')));
  const paragraphs = [...rendered.host.querySelectorAll('article p')].filter(p => /observatory/.test(p.textContent));
  assert.equal(paragraphs.length, 2);
  assert.ok(paragraphs[0].querySelector('mark') === null);
  assert.equal(paragraphs[1].querySelector('mark').textContent, 'amber');
}

test('R01 unannotated readers skip evidence work and empty continuity capture', async t => {
  const anchoring = require('../.tmp/workspace-tests/src/lib/text-anchoring.js');
  const continuity = require('../.tmp/workspace-tests/src/lib/highlight-continuity.js');
  const prepare = t.mock.method(anchoring, 'prepareAnnotationDocument');
  const capture = t.mock.method(continuity, 'captureHighlightBlocks');
  const rendered = await renderContinuityApp();
  try {
    await act(async () => {
      rendered.host.querySelector('article').dispatchEvent(new window.Event('bindars:diagram-rendered'));
      await new Promise(resolve => requestAnimationFrame(resolve));
      await new Promise(resolve => requestAnimationFrame(resolve));
    });
    assert.equal(prepare.mock.callCount(), 0, 'no annotation evidence needed');
    await r01Enter(rendered);
    assert.equal(capture.mock.callCount(), 0, 'no highlights to track');
  } finally { await rendered.cleanup(); }
});

test('R01 refresh waits for every Mermaid diagram to settle before saving reader evidence', async t => {
  const Module = require('node:module');
  const { BASE } = require('./_fixtures/highlight-continuity.cjs');
  const dom = require('../.tmp/workspace-tests/src/lib/dom-text.js');
  const anchoring = require('../.tmp/workspace-tests/src/lib/text-anchoring.js');
  const source = BASE + '\n```mermaid\ngraph TD; A-->B;\n```\n\n```mermaid\ngraph TD; C-->D;\n```\n';
  const svg = '<svg><g><foreignObject><div>Start</div></foreignObject><text>End</text></g></svg>';
  let holds = null;
  const fake = { __esModule: true, default: { initialize() {}, async render(_id, chart) {
    if (globalThis.r01ControlledHolds) await globalThis.r01ControlledHolds[chart.includes('A-->B') ? 0 : 1].promise;
    return { svg };
  } } };
  const originalLoad = Module._load;
  t.mock.method(Module, '_load', function(request, ...rest) {
    return request === 'mermaid' ? fake : originalLoad.call(this, request, ...rest);
  });
  const hadComputedStyle = 'getComputedStyle' in globalThis;
  if (!hadComputedStyle) globalThis.getComputedStyle = (...args) => window.getComputedStyle(...args);
  const prepared = [], originalPrepare = anchoring.prepareAnnotationDocument;
  const prepare = t.mock.method(anchoring, 'prepareAnnotationDocument', (...args) => {
    const promise = originalPrepare(...args); prepared.push(promise); return promise;
  });
  const settled = host => waitFor(() => assert.equal(host.querySelectorAll('.mermaid-diagram:not(.mermaid-loading) svg').length, 2));
  let rendered;
  try {
    rendered = await renderContinuityApp({ initialContent: source, readySelector: '#notes' });
    await settled(rendered.host);
    const article = rendered.host.querySelector('article'), index = dom.collectText(article), start = index.text.lastIndexOf('amber');
    const anchor = await anchoring.createPositionedAnchor(dom.rangeForOffsets(index.spans, start, start + 5), article, source);
    await rendered.cleanup(); rendered = null;
    const highlight = { ...anchor, id: 'r01-second', color: 'blue', note: 'SECOND original amber', createdAt: 17, nearestHeadingId: null };
    rendered = await renderContinuityApp({ initialContent: source, readySelector: '#notes', storedHighlights: [highlight] });
    await settled(rendered.host); await r01AssertSecond(rendered);
    const view = await r01Enter(rendered); r01Format(rendered, view, 'i');
    holds = globalThis.r01ControlledHolds = [deferred(), deferred()];
    const before = prepare.mock.callCount();
    await r01Read(rendered);
    await waitFor(() => assert.ok(prepare.mock.callCount() > before));
    await act(async () => Promise.all(prepared));
    assert.equal(rendered.host.querySelectorAll('.mermaid-loading').length, 2);
    assert.equal(rendered.annotationWrites.length, 0, 'placeholder text must not become saved evidence');
    const firstPaint = prepare.mock.callCount();
    await act(async () => holds[0].resolve());
    await waitFor(() => assert.equal(rendered.host.querySelectorAll('.mermaid-loading').length, 1));
    await waitFor(() => assert.ok(prepare.mock.callCount() > firstPaint));
    await act(async () => Promise.all(prepared));
    assert.equal(rendered.annotationWrites.length, 0, 'one remaining diagram still prevents refresh');
    await act(async () => holds[1].resolve());
    await settled(rendered.host); await r01AssertSecond(rendered);
    await waitFor(() => assert.equal(rendered.annotationWrites.length, 1));
    const saved = rendered.annotationWrites[0].annotations.highlights[0];
    const finalEvidence = await originalPrepare(rendered.host.querySelector('article'), rendered.diskContent());
    assert.equal(saved.position.textHash, finalEvidence.textHash);
    assert.equal(saved.position.sourceHash, finalEvidence.sourceHash);
    assert.equal(saved.note, highlight.note);
    const finalSource = rendered.diskContent();
    await rendered.cleanup(); rendered = null;
    holds = globalThis.r01ControlledHolds = null;
    rendered = await renderContinuityApp({ initialContent: finalSource, readySelector: '#notes', storedHighlights: [saved] });
    await settled(rendered.host); await r01AssertSecond(rendered);
    assert.equal(rendered.annotationWrites.length, 0, 'reopen uses the saved exact evidence');
  } finally {
    globalThis.r01ControlledHolds = null;
    holds?.forEach(hold => hold.resolve());
    if (rendered) await rendered.cleanup();
    if (!hadComputedStyle) delete globalThis.getComputedStyle;
  }
});

test('R01 App mixed commands → clean/saved Read → second edit → reopen refreshes the original duplicate with exact CRLF', async () => {
  const { BASE } = require('./_fixtures/highlight-continuity.cjs');
  const { rendered, highlight } = await r01App({ initialContent: BASE.replaceAll('\n', '\r\n') });
  try {
    const view = await r01Enter(rendered);
    r01Format(rendered, view, 'i');
    assert.match(view.state.sliceDoc(), /the \*amber\* signal/);
    const italic = view.state.sliceDoc();
    flushSync(() => view.dispatch({ changes: { from: view.state.doc.length, insert: 'Elsewhere.\r\n' }, userEvent: 'input.type' }));
    const typed = view.state.sliceDoc();
    const at = view.state.doc.toString().lastIndexOf('amber');
    flushSync(() => view.dispatch({ selection: { anchor: at + 2 } }));
    flushSync(() => rendered.host.querySelector('[aria-label="Bold"]').click());
    const final = view.state.sliceDoc(); assert.match(final, /the \*\*\*amber\*\*\* signal/);
    flushSync(() => assert.equal(undo(view), true)); assert.equal(view.state.sliceDoc(), typed, 'Bold is one action');
    const { redo } = require('@codemirror/commands');
    flushSync(() => assert.equal(redo(view), true)); assert.equal(view.state.sliceDoc(), final);
    assert.notEqual(italic, typed);
    await r01Read(rendered); await r01AssertSecond(rendered);
    assert.equal(rendered.diskContent(), final); assert.equal(final.replaceAll('\r\n', '').includes('\n'), false);
    const saved = rendered.annotationWrites.at(-1).annotations.highlights[0];
    assert.notEqual(saved.position.sourceHash, highlight.position.sourceHash);
    assert.deepEqual({ ...saved, prefix: highlight.prefix, suffix: highlight.suffix, position: highlight.position }, highlight);
    const second = await r01Enter(rendered);
    flushSync(() => second.dispatch({ changes: { from: 0, insert: 'New paragraph.\r\n\r\n' }, userEvent: 'input.type' }));
    await r01Read(rendered); await r01AssertSecond(rendered);
    rendered.setOpenDialogPath('/tmp/other.md'); dispatchShortcut('o');
    await waitFor(() => assert.ok(rendered.openedPaths().includes('/tmp/other.md')));
    await waitFor(() => assert.match(rendered.host.querySelector('header').textContent, /other\.md/));
    rendered.clearOpenedPaths();
    rendered.setOpenDialogPath('/tmp/continuity.md'); dispatchShortcut('o');
    await waitFor(() => assert.ok(rendered.openedPaths().includes('/tmp/continuity.md')));
    await r01AssertSecond(rendered);
  } finally { await rendered.cleanup(); }
});

test('R01 App refresh failure protects close and Retry saves the refreshed original occurrence', async () => {
  let fail = true;
  const { rendered } = await r01App({ annotationWrite: () => { if (fail) throw Error('synthetic annotation failure'); } });
  try {
    const view = await r01Enter(rendered); r01Format(rendered, view, 'i');
    await r01Read(rendered); await r01AssertSecond(rendered);
    await waitFor(() => assert.match(rendered.host.textContent, /Couldn't save highlights and notes/));
    await act(async () => emit('tauri://close-requested'));
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail('close must protect refresh'));
    assert.equal(rendered.windowDestroyCount(), 0);
    clickButton(rendered.host, 'Keep open', dialog);
    fail = false;
    dispatchShortcut('m', { shiftKey: true });
    const retry = await waitFor(() => [...rendered.host.querySelectorAll('[data-reader-panel="notes"] button')].find(b => b.textContent.trim() === 'Retry') || assert.fail('retry missing'));
    flushSync(() => retry.click());
    await waitFor(() => assert.doesNotMatch(rendered.host.querySelector('[data-reader-panel="notes"]').textContent, /Couldn't save highlights and notes/));
    await r01AssertSecond(rendered);
  } finally { await rendered.cleanup(); }
});

test('R01 App words changed inside the highlighted paragraph keep the second duplicate and its refreshed location', async () => {
  const { rendered, highlight } = await r01App();
  const type = (view, at, insert) => flushSync(() => view.dispatch({ changes: { from: at, insert }, userEvent: 'input.type' }));
  try {
    const view = await r01Enter(rendered);
    type(view, view.state.doc.toString().lastIndexOf('records the amber'), 'now ');
    type(view, view.state.doc.toString().lastIndexOf('amber') + 5, 's');   // against the passage's edge: "ambers"
    await r01Read(rendered); await r01AssertSecond(rendered);
    assert.match(rendered.diskContent(), /team now records the ambers signal/);
    await waitFor(() => assert.equal(rendered.annotationWrites.length, 1));
    const saved = rendered.annotationWrites[0].annotations.highlights[0];
    assert.equal(saved.continuity, undefined);
    assert.notEqual(saved.position.sourceHash, highlight.position.sourceHash);
    assert.deepEqual({ ...saved, prefix: highlight.prefix, suffix: highlight.suffix, position: highlight.position }, highlight);
    // The refreshed location keeps the highlight followed through a second in-block edit.
    const second = await r01Enter(rendered);
    type(second, second.state.doc.toString().lastIndexOf('recovery check.') + 15, ' One more sentence.');
    await r01Read(rendered); await r01AssertSecond(rendered);
    await waitFor(() => assert.equal(rendered.annotationWrites.length, 2));
    assert.notEqual(rendered.annotationWrites[1].annotations.highlights[0].position.sourceHash, saved.position.sourceHash);
  } finally { await rendered.cleanup(); }
});

for (const route of ['rapid edit', 'file switch']) {
  test(`R01 App stale reader completion cannot overwrite ${route}; rapid edit chains only observed documents`, async t => {
    const { rendered } = await r01App();
    const anchoring = require('../.tmp/workspace-tests/src/lib/text-anchoring.js');
    const prepare = anchoring.prepareAnnotationDocument, held = deferred(); let waiting = false, once = true;
    t.mock.method(anchoring, 'prepareAnnotationDocument', async (...args) => {
      const evidence = await prepare(...args);
      if (once && args[1].includes('*amber*')) { once = false; waiting = true; await held.promise; }
      return evidence;
    });
    try {
      const view = await r01Enter(rendered); r01Format(rendered, view, 'i');
      await r01Read(rendered); await waitFor(() => assert.equal(waiting, true));
      assert.equal(rendered.annotationWrites.length, 0, 'reader evidence still pending');
      if (route === 'rapid edit') {
        const next = await r01Enter(rendered);
        flushSync(() => next.dispatch({ changes: { from: next.state.doc.length, insert: 'Second session.\n' }, userEvent: 'input.type' }));
        await r01Read(rendered); await r01AssertSecond(rendered);
        assert.equal(rendered.annotationWrites.length, 1);
      } else {
        rendered.setOpenDialogPath('/tmp/other.md'); dispatchShortcut('o');
        await waitFor(() => assert.ok(rendered.openedPaths().includes('/tmp/other.md')));
      }
      const writes = rendered.annotationWrites.length;
      await act(async () => held.resolve());
      assert.equal(rendered.annotationWrites.length, writes, 'retired async reader has no mutation authority');
      if (route === 'rapid edit') await r01AssertSecond(rendered);
      else assert.ok(rendered.host.querySelector('mark[data-highlight-id="r01-second"]') === null);
    } finally { held.resolve(); await rendered.cleanup(); }
  });
}

test('R01 App discard never refreshes the rejected editor document', async () => {
  const { rendered, source } = await r01App();
  try {
    const view = await r01Enter(rendered); r01Format(rendered, view, 'i');
    rendered.failNextFileWrite(Error('synthetic source save failure'));
    flushSync(() => rendered.host.querySelector('[aria-label="Read mode"]').click());
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail('save choice missing'));
    clickButton(rendered.host, "Don't save", dialog);
    await r01AssertSecond(rendered);
    assert.equal(rendered.diskContent(), source); assert.equal(rendered.annotationWrites.length, 0);
  } finally { await rendered.cleanup(); }
});

test('R01 App external adoption ends the observed chain without promoting contextual evidence', async () => {
  const { rendered } = await r01App();
  try {
    const view = await r01Enter(rendered); r01Format(rendered, view, 'i');
    dispatchShortcut('s');
    await waitFor(() => assert.equal(rendered.diskContent(), view.state.sliceDoc()));
    rendered.setDiskContent(rendered.diskContent() + '\nExternal revision.\n');
    await act(async () => { await emit('tauri://blur'); await emit('tauri://focus'); await waitForReconciliationWindow(); });
    await waitFor(() => assert.match(view.state.sliceDoc(), /External revision/));
    flushSync(() => view.dispatch({ changes: { from: view.state.doc.length, insert: 'More typing.\n' }, userEvent: 'input.type' }));
    await r01Read(rendered);
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); await new Promise(setImmediate); });
    assert.equal(rendered.annotationWrites.length, 0);
    assert.ok(rendered.host.querySelector('mark[data-highlight-id="r01-second"]') === null);
    dispatchShortcut('m', { shiftKey: true });
    await waitFor(() => assert.match(rendered.host.querySelector('[data-reader-panel="notes"]').textContent, /Location uncertain/));
  } finally { await rendered.cleanup(); }
});

for (const [route, clean, inBlock] of [["quit", false], ["quit", true], ["close", false], ["recent", false], ["quit", false, true]]) {
  test(`R01 departure claim precedes ${route} from ${clean ? 'clean' : 'dirty'} Edit${inBlock ? ' after an in-block edit' : ''} and restores second occurrence`, async () => {
    let held = null;
    const history = { version: 3, value: { version: 1, files: ['continuity', 'other'].map(name => ({ path: `/tmp/${name}.md`, name: `${name}.md`, openedAt: 1 })) }, writes: [] };
    const { rendered, highlight } = await r01App({ recentStorage: history, sidebarRead: Promise.resolve(true), annotationWrite: async () => { if (held) await held.promise; } });
    let saved, finalSource;
    try {
      const view = await r01Enter(rendered);
      if (inBlock) {
        // The highlighted paragraph's first word is replaced: only the passage's own characters identify it now.
        const at = view.state.doc.toString().lastIndexOf('The observatory');
        flushSync(() => view.dispatch({ changes: { from: at, to: at + 3, insert: 'An' }, userEvent: 'input.type' }));
      } else {
        r01Format(rendered, view, 'i');
        flushSync(() => view.dispatch({ changes: { from: 0, insert: 'Elsewhere.\n\n' }, userEvent: 'input.type' }));
      }
      if (clean) { dispatchShortcut('s'); await waitFor(() => assert.equal(rendered.diskContent(), view.state.sliceDoc())); }
      held = deferred();
      await act(async () => {
        if (route === 'recent') rendered.host.querySelector('[aria-label^="Open other.md"]').click();
        else await emit(route === 'quit' ? 'bindars://quit-requested' : 'tauri://close-requested');
      });
      await waitFor(() => assert.ok(rendered.annotationWrites.at(-1)?.annotations.highlights[0].continuity));
      assert.equal(rendered.guardedExitCount(), 0);
      assert.equal(rendered.windowDestroyCount(), 0, 'requestExit waits for claim persistence');
      saved = structuredClone(rendered.annotationWrites.at(-1).annotations.highlights[0]);
      assert.deepEqual(Object.keys(saved.continuity).filter(key => key === 'block' || key === 'run'), inBlock ? ['run'] : ['block', 'run']);
      finalSource = rendered.diskContent();
      await act(async () => held.resolve());
      if (route === 'quit') await waitFor(() => assert.equal(rendered.guardedExitCount(), 1));
      if (route === 'close') await waitFor(() => assert.equal(rendered.windowCloseCount(), 1));
      if (route === 'recent') {
        await waitFor(() => assert.ok(rendered.openedPaths().includes('/tmp/other.md')));
        await act(async () => rendered.host.querySelector('[aria-label="Go back"]').click());
        await r01AssertSecond(rendered);
      }
    } finally { held?.resolve(); await rendered.cleanup(); }
    if (route === 'quit' && !clean) {
      const external = await renderContinuityApp({ initialContent: 'External paragraph.\n\n' + finalSource, readySelector: '#notes', storedHighlights: [saved] });
      try {
        await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); await new Promise(resolve => requestAnimationFrame(resolve)); });
        assert.equal(external.host.querySelectorAll('mark[data-highlight-id="r01-second"]').length, 0);
        assert.equal(external.annotationWrites.length, 0, 'different source leaves claim inert without writes');
      } finally { await external.cleanup(); }
    }
    const reopened = await renderContinuityApp({ initialContent: finalSource, readySelector: '#notes', storedHighlights: [saved] });
    try {
      await r01AssertSecond(reopened);
      await waitFor(() => assert.ok(reopened.annotationWrites.length));
      const refreshed = reopened.annotationWrites.at(-1).annotations.highlights[0];
      assert.equal(refreshed.continuity, undefined);
      assert.notEqual(refreshed.position.sourceHash, highlight.position.sourceHash);
      assert.deepEqual({ ...refreshed, prefix: highlight.prefix, suffix: highlight.suffix, position: highlight.position }, highlight);
    } finally { await reopened.cleanup(); }
  });
}

test('R01 departure during pending Mermaid Read persists claim through storage reload', async t => {
  const Module = require('node:module');
  const { BASE } = require('./_fixtures/highlight-continuity.cjs');
  const dom = require('../.tmp/workspace-tests/src/lib/dom-text.js');
  const anchoring = require('../.tmp/workspace-tests/src/lib/text-anchoring.js');
  const source = BASE + '\n```mermaid\ngraph TD; A-->B;\n```\n\n```mermaid\ngraph TD; C-->D;\n```\n';
  const svg = '<svg><g><foreignObject><div>Start</div></foreignObject><text>End</text></g></svg>';
  let holds = null;
  const fake = { __esModule: true, default: { initialize() {}, async render(_id, chart) {
    if (globalThis.r01ControlledHolds) await globalThis.r01ControlledHolds[chart.includes('A-->B') ? 0 : 1].promise;
    return { svg };
  } } };
  const originalLoad = Module._load;
  t.mock.method(Module, '_load', function(request, ...rest) {
    return request === 'mermaid' ? fake : originalLoad.call(this, request, ...rest);
  });
  const hadComputedStyle = 'getComputedStyle' in globalThis;
  if (!hadComputedStyle) globalThis.getComputedStyle = (...args) => window.getComputedStyle(...args);
  const prepared = [], originalPrepare = anchoring.prepareAnnotationDocument;
  const prepare = t.mock.method(anchoring, 'prepareAnnotationDocument', (...args) => {
    const promise = originalPrepare(...args); prepared.push(promise); return promise;
  });
  const settled = host => waitFor(() => assert.equal(host.querySelectorAll('.mermaid-diagram:not(.mermaid-loading) svg').length, 2));
  let rendered;
  try {
    rendered = await renderContinuityApp({ initialContent: source, readySelector: '#notes' });
    await settled(rendered.host);
    const article = rendered.host.querySelector('article'), index = dom.collectText(article), start = index.text.lastIndexOf('amber');
    const anchor = await anchoring.createPositionedAnchor(dom.rangeForOffsets(index.spans, start, start + 5), article, source);
    await rendered.cleanup(); rendered = null;
    const highlight = { ...anchor, id: 'r01-second', color: 'blue', note: 'SECOND original amber', createdAt: 17, nearestHeadingId: null };
    rendered = await renderContinuityApp({ initialContent: source, readySelector: '#notes', storedHighlights: [highlight] });
    await settled(rendered.host); await r01AssertSecond(rendered);
    const view = await r01Enter(rendered); r01Format(rendered, view, 'i');
    holds = globalThis.r01ControlledHolds = [deferred(), deferred()];
    const before = prepare.mock.callCount();
    await r01Read(rendered);
    await waitFor(() => assert.ok(prepare.mock.callCount() > before));
    await act(async () => Promise.all(prepared));
    assert.equal(rendered.host.querySelectorAll('.mermaid-loading').length, 2);
    assert.equal(rendered.annotationWrites.length, 0, 'placeholder text must not become saved evidence');
    await act(async () => emit('bindars://quit-requested'));
    await waitFor(() => assert.equal(rendered.guardedExitCount(), 1));
    assert.ok(rendered.annotationWrites[0].annotations.highlights[0].continuity);
    const claimed = structuredClone(rendered.annotationWrites[0].annotations.highlights[0]);
    const output = rendered.diskContent();
    holds.forEach(hold => hold.resolve());
    await rendered.cleanup(); rendered = null;
    holds = globalThis.r01ControlledHolds = null;
    rendered = await renderContinuityApp({ initialContent: output, readySelector: '#notes', storedHighlights: [claimed] });
    await settled(rendered.host); await r01AssertSecond(rendered);
    await waitFor(() => assert.equal(rendered.annotationWrites.length, 1));
    const saved = rendered.annotationWrites[0].annotations.highlights[0];
    const finalEvidence = await originalPrepare(rendered.host.querySelector('article'), rendered.diskContent());
    assert.equal(saved.position.textHash, finalEvidence.textHash);
    assert.equal(saved.position.sourceHash, finalEvidence.sourceHash);
    assert.equal(saved.note, highlight.note);
    assert.equal(saved.continuity, undefined);
    const finalSource = rendered.diskContent();
    await rendered.cleanup(); rendered = null;
    holds = globalThis.r01ControlledHolds = null;
    rendered = await renderContinuityApp({ initialContent: finalSource, readySelector: '#notes', storedHighlights: [saved] });
    await settled(rendered.host); await r01AssertSecond(rendered);
    assert.equal(rendered.annotationWrites.length, 0, 'reopen uses the saved exact evidence');
  } finally {
    globalThis.r01ControlledHolds = null;
    holds?.forEach(hold => hold.resolve());
    if (rendered) await rendered.cleanup();
    if (!hadComputedStyle) delete globalThis.getComputedStyle;
  }
});

for (const failure of ['digest', 'write', 'unannotated']) {
  test(`R01 departure ${failure} preserves existing exit protection`, async t => {
    const anchoring = require('../.tmp/workspace-tests/src/lib/text-anchoring.js');
    let failWrite = failure === 'write';
    const rendered = failure === 'unannotated' ? await renderContinuityApp() : (await r01App({ annotationWrite: () => { if (failWrite) throw Error('claim write failure'); } })).rendered;
    try {
      const view = await r01Enter(rendered);
      flushSync(() => view.dispatch({ changes: { from: 0, insert: 'Elsewhere.\n\n' }, userEvent: 'input.type' }));
      const digest = t.mock.method(anchoring, 'digest', () => { throw Error('digest unavailable'); });
      if (failure === 'write') digest.mock.restore();
      await act(async () => emit('bindars://quit-requested'));
      if (failure === 'write') {
        await waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
        assert.equal(rendered.guardedExitCount(), 0);
        failWrite = false;
        clickButton(rendered.host, 'Retry saving', document.querySelector('[role="dialog"]'));
      }
      await waitFor(() => assert.equal(rendered.guardedExitCount(), 1));
      if (failure === 'unannotated') assert.equal(digest.mock.callCount(), 0);
    } finally { await rendered.cleanup(); }
  });
}

for (const route of ['saved Read', 'quit']) {
  test(`task completion through More retains the highlighted original task after ${route} and reopening`, async () => {
    const { P: phrase } = require('./_fixtures/highlight-continuity.cjs');
    const source = '# Notes\n\n' + phrase + '\n\n- [ ] ' + phrase + '\n';
    let held = null;
    const { rendered, highlight } = await r01App({ initialContent: source, annotationWrite: async () => { if (held) await held.promise; } });
    assert.equal(highlight.position.contextUnique, false, 'repeated context requires observed Edit evidence');
    let finalSource, saved;
    const assertTaskOccurrence = async surface => {
      await waitFor(() => assert.ok(surface.host.querySelector('mark[data-highlight-id="r01-second"]')));
      const mark = surface.host.querySelector('mark[data-highlight-id="r01-second"]');
      assert.ok(mark.closest('li'), 'the mark must stay inside the original task');
      assert.equal(mark.textContent, 'amber');
      assert.ok(surface.host.querySelector('article p mark') === null, 'the other occurrence must stay unmarked');
      assert.equal(surface.host.querySelector('article input').checked, true);
    };
    try {
      await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); await new Promise(resolve => requestAnimationFrame(resolve)); });
      const view = await r01Enter(rendered);
      flushSync(() => view.dispatch({ selection: { anchor: view.state.doc.toString().lastIndexOf('amber') } }));
      const more = [...rendered.host.querySelectorAll('[role="toolbar"] button')].find(b => b.textContent.startsWith('More'));
      flushSync(() => more.click());
      const complete = [...rendered.host.querySelectorAll('[role="menu"] button')].find(b => b.textContent.startsWith('Mark done'));
      assert.ok(complete); flushSync(() => complete.click());
      finalSource = source.replace('[ ]', '[x]'); assert.equal(view.state.sliceDoc(), finalSource);
      if (route === 'saved Read') {
        dispatchShortcut('s'); await waitFor(() => assert.equal(rendered.diskContent(), finalSource));
        await r01Read(rendered); await assertTaskOccurrence(rendered);
      } else {
        held = deferred();
        await act(async () => emit('bindars://quit-requested'));
        await waitFor(() => assert.ok(rendered.annotationWrites.at(-1)?.annotations.highlights[0].continuity));
        saved = structuredClone(rendered.annotationWrites.at(-1).annotations.highlights[0]);
        assert.equal(rendered.guardedExitCount(), 0, 'quit waits for the claim to be saved');
        await act(async () => held.resolve());
        await waitFor(() => assert.equal(rendered.guardedExitCount(), 1));
        assert.equal(rendered.diskContent(), finalSource);
      }
      await waitFor(() => assert.ok(rendered.annotationWrites.length));
      saved ??= structuredClone(rendered.annotationWrites.at(-1).annotations.highlights[0]);
      assert.equal(saved.note, highlight.note); assert.equal(saved.color, highlight.color);
      if (route === 'quit') assert.ok(saved.continuity, 'quit must persist the observed Edit evidence');
    } finally { held?.resolve(); await rendered.cleanup(); }
    const reopened = await renderContinuityApp({ initialContent: finalSource, readySelector: '#notes', storedHighlights: [saved] });
    try {
      await assertTaskOccurrence(reopened);
      if (route === 'quit') await waitFor(() => assert.ok(reopened.annotationWrites.length));
      const current = reopened.annotationWrites.at(-1)?.annotations.highlights[0] ?? saved;
      assert.equal(current.note, highlight.note); assert.equal(current.color, highlight.color);
      assert.equal(current.continuity, undefined);
    } finally { await reopened.cleanup(); }
  });
}


test("Contents omits link sections with no matching documents", async () => {
  const rendered = await renderContinuityApp();
  try {
    const contents = rendered.host.querySelector('[data-reader-panel="toc"]');
    assert.ok(contents);
    assert.doesNotMatch(contents.textContent, /Linked from|Unlinked mentions|No incoming links/);
    assert.ok(!contents.querySelector(".navigation-help"), "no empty block is left behind");
  } finally { await rendered.cleanup(); }
});


for (const [content, shown, hidden] of [
  ["# First\n\n[Read this](continuity.md)", "Linked from (1)", "Unlinked mentions"],
  ["# First\n\nAn unlinked mention of First.", "Unlinked mentions (1)", "Linked from"],
]) {
  test(`Contents keeps ${shown} when there is a matching document`, async () => {
    const rendered = await renderContinuityApp({ workspaceFiles: [
      { path: "/tmp/continuity.md", name: "continuity.md", relPath: "continuity.md", size: content.length, mtimeMs: 1 },
      { path: "/tmp/other.md", name: "other.md", relPath: "other.md", size: content.length, mtimeMs: 1 },
    ], workspaceContent: content });
    try {
      await waitFor(() => assert.ok(rendered.host.querySelector('[data-reader-panel="toc"]').textContent.includes(shown)));
      assert.ok(!rendered.host.querySelector('[data-reader-panel="toc"]').textContent.includes(hidden));
    } finally { await rendered.cleanup(); }
  });
}

for (const event of ["tauri://blur", "bindars://app-sleeping"]) {
  test(`${event} flushes dirty text once and leaves a clean draft alone`, async () => {
    const rendered = await renderEditorApp();
    try {
      updateEditor(rendered.host, "Words before switching away");
      await act(async () => emit(event));
      await waitFor(() => assert.equal(rendered.draftCreates.length, 1));
      assert.equal(rendered.draftCreates[0].content, "Words before switching away");
      await act(async () => emit(event));
      assert.equal(rendered.draftCreates.length, 1);
      assert.equal(rendered.fileWrites.length, 0);
      assert.equal(rendered.saveDialogs.length, 0);
    } finally { await rendered.cleanup(); }
  });
}

test("blur during the native Save dialog cannot create a competing draft", async () => {
  const dialog = deferred();
  const rendered = await renderEditorApp({ saveDialog: () => dialog.promise });
  try {
    updateEditor(rendered.host, "Words for the chosen location");
    dispatchShortcut("s");
    await waitFor(() => assert.equal(rendered.saveDialogs.length, 1));
    await act(async () => emit("tauri://blur"));
    assert.equal(rendered.draftCreates.length, 0);
    assert.equal(rendered.fileWrites.length, 0);
    await act(async () => dialog.resolve("/tmp/chosen.md"));
    await waitFor(() => assert.equal(rendered.fileWrites.length, 1));
    assert.equal(rendered.fileWrites[0].content, "Words for the chosen location");
    assert.equal(rendered.draftCreates.length, 0);
  } finally { dialog.resolve(null); await rendered.cleanup(); }
});

test("blur flushes an ordinary dirty document and skips it after saving", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, "Ordinary document before switching away");
    await act(async () => emit("tauri://blur"));
    await waitFor(() => assert.equal(rendered.fileWrites().length, 1));
    assert.equal(rendered.fileWrites()[0].content, "Ordinary document before switching away");
    await act(async () => emit("tauri://blur"));
    assert.equal(rendered.fileWrites().length, 1);
  } finally { await rendered.cleanup(); }
});

test("Quit during a New action's pending save retains the other-action message", async () => {
  const rendered = await renderContinuityApp();
  const write = deferred();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, "Text saved before New");
    rendered.deferNextWrite(write);
    dispatchShortcut("n");
    await waitFor(() => assert.ok(write.args));
    await act(async () => emit("bindars://quit-requested"));
    assert.match(rendered.host.textContent, /Bindars is finishing another file action\. Try quitting again in a moment\./);
    await act(async () => write.resolve({ conflict: false, canonicalPath: "/tmp/continuity.md", name: "continuity.md",
      currentRevision: { mtimeMs: 2, size: write.args.content.length, contentHash: "saved" } }));
    await waitFor(() => assert.equal(findEditorView(rendered.host).state.sliceDoc(), ""));
    assert.equal(rendered.guardedExitCount(), 0);
  } finally { write.resolve({ conflict: true }); await rendered.cleanup(); }
});

for (const event of ["bindars://quit-requested", "tauri://close-requested"]) {
  test(`repeated ${event} explains that a pending save owns departure`, async () => {
    const rendered = await renderContinuityApp();
    const write = deferred();
    try {
      dispatchShortcut("e");
      await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
      updateEditor(rendered.host, "Text held while leaving");
      rendered.deferNextWrite(write);
      await act(async () => emit(event));
      await waitFor(() => assert.ok(write.args));
      await act(async () => emit(event));
      assert.match(rendered.host.textContent, /Bindars is waiting for this document to finish saving\./);
      assert.equal(rendered.fileWrites().length, 1);
      await act(async () => write.resolve({ conflict: false, canonicalPath: "/tmp/continuity.md", name: "continuity.md",
        currentRevision: { mtimeMs: 2, size: write.args.content.length, contentHash: "saved" } }));
      await waitFor(() => assert.equal(event === "bindars://quit-requested" ? rendered.guardedExitCount() : rendered.windowCloseCount(), 1));
    } finally { write.resolve({ conflict: true }); await rendered.cleanup(); }
  });
}

test("autosave in the draft adoption gap uses the published draft path", async (context) => {
  const creation = deferred();
  const rendered = await renderEditorApp({ createDraft: () => creation.promise });
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  try {
    const initial = "# New draft\n\nFirst words.";
    updateEditor(rendered.host, initial);
    await act(async () => context.mock.timers.tick(200));
    await act(async () => context.mock.timers.tick(2500));
    assert.equal(rendered.draftCreates.length, 1);
    const newer = `${initial}\nTyped while the draft write waits.`;
    updateEditor(rendered.host, newer);
    await act(async () => context.mock.timers.tick(200));

    // Settle the write without a React render, then fire the existing timer.
    creation.resolve(successfulDraftWrite(initial));
    for (let index = 0; index < 200; index += 1) await Promise.resolve();
    context.mock.timers.tick(2500);
    for (let index = 0; index < 200; index += 1) await Promise.resolve();
    await act(async () => {});
    assert.equal(rendered.draftCreates.length, 1, "only one draft may be created");
    assert.equal(rendered.fileWrites.length, 1);
    assert.equal(rendered.fileWrites[0].path, DRAFT_PATH);
    assert.equal(rendered.fileWrites[0].content, newer);
    assert.deepEqual(rendered.fileWrites[0].expectedRevision, successfulDraftWrite(initial).currentRevision);
  } finally {
    creation.resolve(successfulDraftWrite(""));
    context.mock.timers.reset();
    await rendered.cleanup();
  }
});

test("read-only save failure updates header warning, keeps sticky recovery, and offers Save As / Keep editing / Don't save on exit", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const words = `${rendered.diskContent()}\nRead-only edits to recover`;
    updateEditor(rendered.host, words);
    await waitForEditorPublication();

    rendered.failNextFileWrite({
      category: "readOnly",
      operation: "saveDocument",
      message: "This file is read-only and was not changed.",
      detail: "/tmp/continuity.md has mode 0444",
    });
    dispatchShortcut("s");

    await waitFor(() => {
      const notices = rendered.host.querySelector(".editor-save-notices");
      assert.ok(notices);
      assert.match(notices.textContent, /This file is read-only and was not changed/);
    });
    const warning = rendered.host.querySelector('[aria-label^="Save warning:"]');
    assert.ok(warning);
    assert.match(warning.textContent, /Autosave is paused\. Use Save As… to save\./);
    assert.doesNotMatch(warning.textContent, /Save manually to continue/);

    // Typing more preserves the Save As error banner and recovery.
    const moreWords = `${words}\nStill typing`;
    updateEditor(rendered.host, moreWords);
    await waitForEditorPublication();
    assert.match(rendered.host.querySelector(".editor-save-notices").textContent, /read-only and was not changed/);

    // Leaving Edit offers Save As… at the far right, Keep editing beside it,
    // and Don't save set apart at the far left, in that tab order.
    dispatchShortcut("e");
    const dialog = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      return candidate;
    });
    assert.match(dialog.textContent, /This file is read-only and was not changed\./);
    assert.equal(document.activeElement?.textContent?.trim(), "Save As…");
    const dialogButtons = Array.from(dialog.querySelectorAll("button"));
    assert.deepEqual(dialogButtons.map((b) => b.textContent.trim()), ["Don't save", "Keep editing", "Save As…"]);
    assert.ok(dialogButtons.every((b) => b.parentElement === dialogButtons[0].parentElement), "one button row");
    const [discardBtn, keepBtn, saveAsBtn] = dialogButtons;
    assert.equal(discardBtn.classList.contains("text-danger"), true);
    assert.equal(discardBtn.classList.contains("mr-auto"), true, "Don't save is pushed away from Save As…");
    assert.equal(saveAsBtn.classList.contains("text-danger"), false);
    assert.equal(keepBtn.classList.contains("text-danger"), false);
    // Tab from the primary wraps to Don't save; Shift+Tab returns to it.
    assert.equal(dispatchWindowKey("Tab").defaultPrevented, true);
    assert.ok(document.activeElement === discardBtn);
    assert.equal(dispatchWindowKey("Tab", { shiftKey: true }).defaultPrevented, true);
    assert.ok(document.activeElement === saveAsBtn);

    // Escape keeps editing.
    dispatchWindowKey("Escape");
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), moreWords);
    assert.equal(rendered.diskContent().includes("Still typing"), false);

    // Keep editing stays in Edit and preserves text and paused warning.
    dispatchShortcut("e");
    const keepDialog = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail("expected dialog"));
    clickButton(rendered.host, "Keep editing", keepDialog);
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), moreWords);
    assert.match(rendered.host.querySelector('[aria-label^="Save warning:"]').textContent, /Use Save As…/);

    // Choosing Save As… and cancelling the native picker keeps edits and paused warning.
    dispatchShortcut("e");
    const dialog2 = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      return candidate;
    });
    rendered.setSaveDialogPath(null);
    clickButton(rendered.host, "Save As…", dialog2);
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.ok(rendered.host.querySelector(".cm-editor"));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), moreWords);
    assert.match(rendered.host.querySelector('[aria-label^="Save warning:"]').textContent, /Use Save As…/);
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));

    // Choosing Save As… with a writable destination saves, exits Edit, and briefly shows Saved in Read.
    dispatchShortcut("e");
    const dialog3 = await waitFor(() => {
      const candidate = document.querySelector('[role="dialog"]');
      assert.ok(candidate);
      return candidate;
    });
    rendered.setSaveDialogPath("/tmp/writable-copy.md");
    clickButton(rendered.host, "Save As…", dialog3);
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    assert.equal(rendered.fileWrites().at(-1).path, "/tmp/writable-copy.md");
    assert.equal(rendered.diskContent(), moreWords);
    assert.ok(rendered.host.querySelector('[aria-label="Saved"]'));
    assert.ok(!rendered.host.querySelector('[aria-label^="Save warning:"]'));
  } finally {
    await rendered.cleanup();
  }
});

// Edits the open document and fails Save with an error only Save As… can recover.
async function failSaveNeedingSaveAs(rendered, words) {
  dispatchShortcut("e");
  await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
  updateEditor(rendered.host, words);
  await waitForEditorPublication();

  rendered.failNextFileWrite({
    category: "permissionDenied",
    operation: "saveDocument",
    message: "Access denied",
    detail: "EACCES",
  });
  dispatchShortcut("s");
  await waitFor(() => assert.match(rendered.host.textContent, /access was denied/));
}

test("pending navigation after a Save As error honors Keep editing, cancelled Save As, and successful Save As", async () => {
  const rendered = await renderContinuityApp();
  try {
    const words = `${rendered.diskContent()}\nPending nav edits`;
    await failSaveNeedingSaveAs(rendered, words);

    // Request New -> Keep editing cancels New and preserves text.
    dispatchShortcut("n");
    const dialog1 = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail("expected dialog"));
    assert.equal(document.activeElement?.textContent?.trim(), "Save As…");
    clickButton(rendered.host, "Keep editing", dialog1);
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), words);

    // Request New -> Save As… cancelled cancels New and preserves text.
    dispatchShortcut("n");
    const dialog2 = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail("expected dialog"));
    rendered.setSaveDialogPath(null);
    clickButton(rendered.host, "Save As…", dialog2);
    await waitFor(() => assert.ok(!document.querySelector('[role="dialog"]')));
    assert.equal(findEditorView(rendered.host).state.sliceDoc(), words);

    // Request New -> Save As… succeeded writes the copy and completes New without flashing Saved.
    dispatchShortcut("n");
    const dialog3 = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail("expected dialog"));
    rendered.setSaveDialogPath("/tmp/saved-before-new.md");
    clickButton(rendered.host, "Save As…", dialog3);
    await waitFor(() => assert.equal(findEditorView(rendered.host).state.sliceDoc(), ""));
    assert.equal(rendered.fileWrites().at(-1).path, "/tmp/saved-before-new.md");
    assert.equal(rendered.fileWrites().at(-1).content, words);
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));
  } finally {
    await rendered.cleanup();
  }
});

test("pending New after a Save As error completes on Don't save without writing the discarded text", async () => {
  const rendered = await renderContinuityApp();
  try {
    const original = rendered.diskContent();
    const words = `${original}\nWords to throw away`;
    await failSaveNeedingSaveAs(rendered, words);
    const writesBefore = rendered.fileWrites().length;
    const dialogsBefore = rendered.saveDialogs().length;

    dispatchShortcut("n");
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail("expected dialog"));
    assert.deepEqual(
      Array.from(dialog.querySelectorAll("button")).map((b) => b.textContent.trim()),
      ["Don't save", "Keep editing", "Save As…"],
    );
    clickButton(rendered.host, "Don't save", dialog);

    await waitFor(() => assert.equal(findEditorView(rendered.host).state.sliceDoc(), ""));
    assert.ok(!document.querySelector('[role="dialog"]'));
    assert.equal(rendered.saveDialogs().length, dialogsBefore, "Don't save never asks where to save");
    assert.ok(
      rendered.fileWrites().slice(writesBefore).every((write) => !write.content.includes("Words to throw away")),
      "the discarded text is never written",
    );
    assert.equal(rendered.diskContent(), original);
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));
  } finally {
    await rendered.cleanup();
  }
});

test("manual non-Save-As save failure updates header warning without claiming manual save will continue", async () => {
  const rendered = await renderContinuityApp();
  try {
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    updateEditor(rendered.host, `${rendered.diskContent()}\nTransient failure`);
    await waitForEditorPublication();

    rendered.failNextFileWrite({
      category: "resourceUnavailable",
      operation: "saveDocument",
      message: "Temporarily unavailable",
      detail: "EAGAIN",
    });
    dispatchShortcut("s");

    await waitFor(() => assert.match(rendered.host.textContent, /temporarily unavailable/));
    const warning = rendered.host.querySelector('[aria-label^="Save warning:"]');
    assert.ok(warning);
    assert.equal(warning.textContent, "Autosave is paused. Couldn't save.");
    assert.doesNotMatch(warning.textContent, /Save manually to continue/);

    // Leaving Edit still offers Don't save, Keep editing, Save, with Save focused at the far right.
    dispatchShortcut("e");
    const dialog = await waitFor(() => document.querySelector('[role="dialog"]') || assert.fail("expected dialog"));
    assert.deepEqual(
      Array.from(dialog.querySelectorAll("button")).map((b) => b.textContent.trim()),
      ["Don't save", "Keep editing", "Save"],
    );
    assert.equal(document.activeElement?.textContent?.trim(), "Save");
    clickButton(rendered.host, "Don't save", dialog);
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));
    assert.ok(!rendered.host.querySelector('[aria-label^="Save warning:"]'), "discard ends the paused edit session");
  } finally {
    await rendered.cleanup();
  }
});

test("leaving Edit flashes Saved in Read only when saving pending edits to the same document", async (context) => {
  const rendered = await renderContinuityApp();
  try {
    // Clean exit does not flash Saved.
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));

    // Dirty exit saves pending edits and briefly flashes Saved in Read, then clears after 1500ms.
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const updated = `${rendered.diskContent()}\nSaved on exit to Read`;
    updateEditor(rendered.host, updated);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.equal(rendered.diskContent(), updated);
    assert.ok(rendered.host.querySelector('[aria-label="Saved"]'));
    await act(async () => context.mock.timers.tick(1500));
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));

    // Unrelated navigation (Home) clears Saved immediately before the 1.5s timer expires.
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const updatedAgain = `${updated}\nSecond exit save`;
    updateEditor(rendered.host, updatedAgain);
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.ok(rendered.host.querySelector('[aria-label="Saved"]'));
    clickButton(rendered.host, "Home");
    await waitFor(() => assert.ok(rendered.host.querySelector(".empty-state")));
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'));
  } finally {
    context.mock.timers.reset();
    await rendered.cleanup();
  }
});

test("leaving Edit while an autosave fails after Undo back to clean shows no Saved or stale warning in Read", async () => {
  // Only the autosave is pending: no manual Save waits beside it to record an
  // outcome. Leaving must report what that write did, and it wrote nothing.
  const rendered = await renderContinuityApp();
  const autosaveWrite = deferred();
  try {
    const initial = rendered.diskContent();
    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    rendered.deferNextWrite(autosaveWrite);
    updateEditor(rendered.host, `${initial}\nWords the autosave tries to write`);
    await waitForEditorPublication();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2650)));
    await waitFor(() => assert.ok(autosaveWrite.args));

    const view = findEditorView(rendered.host);
    flushSync(() => assert.equal(undo(view), true));
    assert.equal(view.state.sliceDoc(), initial);
    dispatchShortcut("e");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    assert.ok(rendered.host.querySelector(".cm-editor"), "leaving waits for the autosave write");

    await act(async () => autosaveWrite.reject(new Error("Autosave unavailable while leaving")));
    await waitFor(() => assert.ok(!rendered.host.querySelector(".cm-editor")));
    await waitFor(() => assert.ok(rendered.host.querySelector("article")));
    assert.ok(!document.querySelector('[role="dialog"]'), "the clean buffer needs no question");
    assert.equal(rendered.fileWrites().length, 1);
    assert.equal(rendered.diskContent(), initial);
    assert.ok(!rendered.host.querySelector('[aria-label="Saved"]'), "a failed write must not flash Saved");
    assert.ok(!rendered.host.querySelector('[aria-label^="Save warning:"]'), "there is nothing left to save in Read");
  } finally {
    autosaveWrite.resolve({ conflict: false, canonicalPath: "/tmp/continuity.md", name: "continuity.md", currentRevision: { mtimeMs: 2, size: 0, contentHash: "r2" } });
    await rendered.cleanup();
  }
});

test("Fountain long scene opens Edit on the visible repeated dialogue line and returns it to the same screen height", async () => {
  const lines = [
    "Title: Long Script",
    "",
    "INT. STAGE - NIGHT",
    "",
  ];
  for (let i = 0; i < 20; i += 1) {
    lines.push("ALICE", "Wait.", "");
  }
  const source = lines.join("\n");
  const rendered = await renderContinuityApp({
    requestedPath: "/tmp/long-scene.fountain",
    initialContent: source,
    readySelector: ".fountain-scene-heading",
  });

  // Lay out every reader block, including the article Read remounts after Edit:
  // each block sits at a fixed place in the document, so its screen top follows
  // the shared scroll root. The first block starts 120 px into the document.
  const BLOCK_SELECTOR = "h1, h3, p, hr";
  const MAIN_TOP = 50;
  const DOCUMENT_TOP = 120;
  const BLOCK_PITCH = 40;
  const READ_OFFSET = 18;
  const main = rendered.host.querySelector("main");
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const rect = (top, height, width) => ({
    x: 0, y: top, top, bottom: top + height, left: 0, right: width, width, height, toJSON() {},
  });
  const readerBlocks = () => Array.from(rendered.host.querySelectorAll(`article.fountain-body :is(${BLOCK_SELECTOR})`));
  const documentTop = (block) => {
    const index = readerBlocks().indexOf(block);
    return index < 0 ? null : DOCUMENT_TOP + index * BLOCK_PITCH;
  };
  HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (this === main) return rect(MAIN_TOP, 400, 800);
    const top = documentTop(this);
    if (top === null) return originalRect.call(this);
    return rect(MAIN_TOP + top - main.scrollTop, 30, 600);
  };

  try {
    const dialogues = Array.from(rendered.host.querySelectorAll("article.fountain-body p.fountain-dialogue"));
    assert.equal(dialogues.length, 20);
    const targetDialogue = dialogues[14];
    const targetDocumentTop = documentTop(targetDialogue);
    // Read sits with the 15th "Wait." 18 px below the top of the reader.
    const readScrollTop = targetDocumentTop - READ_OFFSET;
    Object.defineProperties(main, {
      scrollTop: { value: readScrollTop, writable: true, configurable: true },
      clientHeight: { value: 400, configurable: true },
      scrollHeight: { value: 3000, configurable: true },
    });
    assert.equal(targetDialogue.getBoundingClientRect().top - MAIN_TOP, READ_OFFSET);

    const expectedLine = Number(targetDialogue.dataset.bindarsSourceLine);
    assert.ok(expectedLine > 40, `expected line deep in scene, got ${expectedLine}`);

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector(".cm-editor")));
    const view = findEditorView(rendered.host);
    const cursorLine = view.state.doc.lineAt(view.state.selection.main.head).number;
    assert.equal(cursorLine, expectedLine, "Edit must open on the visible repeated dialogue line, not the scene heading");

    // Edit lays out differently from Read and leaves the shared root elsewhere.
    // No scroll event fires, so this is not the writer moving the viewport.
    main.scrollTop = 37;

    dispatchShortcut("e");
    await waitFor(() => assert.ok(rendered.host.querySelector("article.fountain-body")));
    const restoredDialogue = rendered.host.querySelectorAll("article.fountain-body p.fountain-dialogue")[14];
    assert.notEqual(restoredDialogue, targetDialogue, "Read remounts its article after Edit");
    assert.equal(Number(restoredDialogue.dataset.bindarsSourceLine), expectedLine);
    await waitFor(() => assert.equal(main.scrollTop, readScrollTop));
    assert.equal(
      restoredDialogue.getBoundingClientRect().top - MAIN_TOP,
      READ_OFFSET,
      "the same repeated dialogue block returns to its height on screen in Read",
    );
  } finally {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    delete main.scrollTop;
    delete main.clientHeight;
    delete main.scrollHeight;
    await rendered.cleanup();
  }
});
