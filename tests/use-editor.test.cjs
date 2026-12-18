const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { act } = React;
const { flushSync } = require("./_helpers/react.cjs");
const { createRoot } = require("react-dom/client");
const { clearMocks, mockIPC } = require("@tauri-apps/api/mocks");
const { installDom } = require("./_helpers/dom.cjs");

const {
  useEditor,
} = require("../.tmp/workspace-tests/src/hooks/useEditor.js");

const originalRevision = { mtimeMs: 1, size: 5, contentHash: "before" };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function renderUseEditor(flushPendingBuffer) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const apiRef = { current: null };

  function Probe() {
    apiRef.current = useEditor(flushPendingBuffer);
    return null;
  }

  flushSync(() => {
    root.render(React.createElement(Probe));
  });

  return {
    api() {
      assert.ok(apiRef.current, "expected useEditor to render");
      return apiRef.current;
    },
    cleanup() {
      flushSync(() => root.unmount());
      host.remove();
      clearMocks();
    },
  };
}

function renderUseEditorWithSurface(initialContent) {
  let rendered;
  let liveContent = initialContent;
  let pending = false;
  let flushCount = 0;
  rendered = renderUseEditor(() => {
    flushCount += 1;
    if (!pending) return null;
    pending = false;
    return rendered.api().updateBuffer(liveContent);
  });

  return {
    ...rendered,
    setLiveContent(content) {
      liveContent = content;
      pending = true;
    },
    flushCount() {
      return flushCount;
    },
  };
}

function enterEditMode(rendered, content, revision = originalRevision) {
  flushSync(() => {
    rendered.api().enterEditMode(content, revision);
  });
}

function updateBuffer(rendered, content) {
  flushSync(() => {
    rendered.api().updateBuffer(content);
  });
}

function startSave(rendered, path = "/tmp/draft.md", options) {
  let savePromise;
  flushSync(() => {
    savePromise = rendered.api().save(path, options);
  });
  return savePromise;
}

function startSaveAs(rendered, defaultPath = "Untitled.md", currentPath = null) {
  let savePromise;
  flushSync(() => {
    savePromise = rendered.api().saveAs(defaultPath, currentPath);
  });
  return savePromise;
}

function startCreateDraft(rendered) {
  let savePromise;
  flushSync(() => {
    savePromise = rendered.api().createDraft();
  });
  return savePromise;
}

async function settleSave(write, savePromise, result) {
  let saveResult;
  await act(async () => {
    write.resolve(result);
    saveResult = await savePromise;
  });
  return saveResult;
}

async function rejectSave(write, savePromise, error) {
  let saveResult;
  await act(async () => {
    write.reject(error);
    saveResult = await savePromise;
  });
  return saveResult;
}

function mockPendingWrites({ allowDrafts = false } = {}) {
  const writes = [];
  mockIPC((cmd, args) => {
    if (cmd !== "write_markdown_file_if_unmodified"
      && !(allowDrafts && cmd === "create_draft_document")) {
      throw new Error(`Unexpected IPC command: ${cmd}`);
    }
    const write = deferred();
    writes.push({ cmd, args, ...write });
    return write.promise;
  });
  return writes;
}

function mockPendingSaveAsTransactions() {
  const dialogs = [];
  const writes = [];
  mockIPC((cmd, args) => {
    if (cmd === "check_copy_destination") return args.path;
    const operation = deferred();
    if (cmd === "plugin:dialog|save") {
      dialogs.push({ cmd, args, ...operation });
      return operation.promise;
    }
    if (cmd === "write_markdown_file_if_unmodified") {
      writes.push({ cmd, args, ...operation });
      return operation.promise;
    }
    throw new Error(`Unexpected IPC command: ${cmd}`);
  });
  return { dialogs, writes };
}

function successfulWrite(revision, path = "/tmp/Untitled.md") {
  const separatorIndex = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return {
    conflict: false,
    currentRevision: revision,
    canonicalPath: path,
    name: path.slice(separatorIndex + 1),
  };
}

function conflictingWrite(revision, path = "/tmp/draft.md") {
  return { ...successfulWrite(revision, path), conflict: true };
}

test("flushAndReadBuffer publishes and returns the exact pending editor buffer", async () => {
  await installDom();
  const rendered = renderUseEditorWithSurface("Draft");

  try {
    enterEditMode(rendered, "Draft");
    rendered.setLiveContent("Draft with unpublished words");

    let captured;
    flushSync(() => {
      captured = rendered.api().flushAndReadBuffer();
    });

    assert.equal(captured, "Draft with unpublished words");
    assert.equal(rendered.api().buffer, "Draft with unpublished words");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.flushCount(), 1);
    assert.deepEqual(rendered.api().captureSnapshotBuffer(), {
      content: "Draft with unpublished words",
      dirty: true,
    });
    assert.equal(rendered.flushCount(), 2);
  } finally {
    rendered.cleanup();
  }
});

async function resolveDialog(dialog, selectedPath) {
  await act(async () => {
    dialog.resolve(selectedPath);
    await Promise.resolve();
  });
}

test("useEditor preserves in-flight typing and saves it with the returned revision next", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    const firstSavedRevision = { mtimeMs: 2, size: 17, contentHash: "first-save" };
    const secondSavedRevision = { mtimeMs: 3, size: 27, contentHash: "second-save" };

    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Draft before save");
    const firstSave = startSave(rendered);

    assert.equal(rendered.api().saving, true);
    assert.deepEqual(await rendered.api().save("/tmp/draft.md"), { status: "noop" });
    assert.equal(writes.length, 1);

    updateBuffer(rendered, "Draft before save\nNew words");
    assert.equal(writes[0].cmd, "write_markdown_file_if_unmodified");
    assert.equal(writes[0].args.content, "Draft before save");
    assert.deepEqual(writes[0].args.expectedRevision, originalRevision);

    const firstResult = await settleSave(
      writes[0],
      firstSave,
      successfulWrite(firstSavedRevision, "/tmp/draft.md"),
    );
    assert.deepEqual(firstResult, {
      status: "saved-with-newer-edits",
      file: {
        canonicalPath: "/tmp/draft.md",
        name: "draft.md",
        content: "Draft before save",
        revision: firstSavedRevision,
      },
    });
    assert.equal(rendered.api().saving, false);
    assert.equal(rendered.api().buffer, "Draft before save\nNew words");
    assert.equal(rendered.api().dirty, true);

    const secondSave = startSave(rendered);
    assert.equal(writes.length, 2);
    assert.equal(writes[1].args.content, "Draft before save\nNew words");
    assert.deepEqual(writes[1].args.expectedRevision, firstSavedRevision);
    const secondResult = await settleSave(
      writes[1],
      secondSave,
      successfulWrite(secondSavedRevision, "/tmp/draft.md"),
    );
    assert.equal(secondResult.status, "saved");
    assert.equal(secondResult.file.content, "Draft before save\nNew words");
    assert.deepEqual(secondResult.file.revision, secondSavedRevision);
    assert.equal(rendered.api().dirty, false);
  } finally {
    rendered.cleanup();
  }
});

test("useEditor reports the in-flight save for the current session until its lock is released", async () => {
  await installDom();
  const { dialogs, writes } = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    assert.equal(rendered.api().saveInFlight(), false);

    updateBuffer(rendered, "Snapshot");
    const savePromise = startSave(rendered);
    assert.equal(rendered.api().saveInFlight(), true);
    updateBuffer(rendered, "Draft");
    assert.equal(rendered.api().dirty, false, "the buffer looks clean against the pre-save baseline");
    await settleSave(writes[0], savePromise, successfulWrite({ mtimeMs: 2, size: 8, contentHash: "snapshot" }, "/tmp/draft.md"));
    assert.equal(rendered.api().saveInFlight(), false);
    assert.equal(rendered.api().dirty, true, "the landed write rebases the comparison");

    const failing = startSave(rendered);
    assert.equal(rendered.api().saveInFlight(), true);
    await rejectSave(writes[1], failing, new Error("disk unavailable"));
    assert.equal(rendered.api().saveInFlight(), false, "a failed write also releases the lock");

    const saveAs = startSaveAs(rendered);
    assert.equal(rendered.api().saveInFlight(), true, "the Save As dialog holds the lock");
    assert.equal(rendered.api().choosingSaveLocation, true, "an open dialog is not a running write");
    await act(async () => { dialogs[0].resolve(null); await saveAs; });
    assert.equal(rendered.api().saveInFlight(), false, "a cancelled dialog releases it too");
    assert.equal(rendered.api().choosingSaveLocation, false);

    const abandoned = startSave(rendered);
    flushSync(() => { rendered.api().exitEditMode(); });
    assert.equal(rendered.api().saveInFlight(), false, "a write from an ended session is not this session's");
    await settleSave(writes[2], abandoned, successfulWrite({ mtimeMs: 3, size: 5, contentHash: "late" }, "/tmp/draft.md"));
  } finally {
    rendered.cleanup();
  }
});

test("useEditor is clean when in-flight edits return to the saved snapshot", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Snapshot");
    const savePromise = startSave(rendered);
    updateBuffer(rendered, "Temporary words");
    updateBuffer(rendered, "Snapshot");

    assert.equal(
      (await settleSave(
        writes[0],
        savePromise,
        successfulWrite(
          { mtimeMs: 2, size: 8, contentHash: "snapshot" },
          "/tmp/draft.md",
        ),
      )).status,
      "saved",
    );
    assert.equal(rendered.api().buffer, "Snapshot");
    assert.equal(rendered.api().dirty, false);
  } finally {
    rendered.cleanup();
  }
});

test("useEditor preserves newer typing when a save conflicts", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Snapshot");
    const savePromise = startSave(rendered);
    updateBuffer(rendered, "Snapshot with newer words");

    assert.equal(
      (await settleSave(
        writes[0],
        savePromise,
        conflictingWrite(
          { mtimeMs: 2, size: 10, contentHash: "external" },
          "/tmp/draft.md",
        ),
      )).status,
      "conflict",
    );
    assert.equal(rendered.api().saving, false);
    assert.equal(rendered.api().buffer, "Snapshot with newer words");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().saveError, "This file changed outside Bindars. Save to choose which version to keep.");
  } finally {
    rendered.cleanup();
  }
});

test("quiet autosave conflict returns status without publishing the manual-save banner", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Autosave words");
    const savePromise = startSave(rendered, "/tmp/draft.md", { quiet: true });

    const result = await settleSave(
      writes[0],
      savePromise,
      conflictingWrite(
        { mtimeMs: 2, size: 8, contentHash: "external" },
        "/tmp/draft.md",
      ),
    );

    assert.equal(result.status, "conflict");
    assert.equal(rendered.api().saveError, null);
    assert.equal(rendered.api().dirty, true);
  } finally {
    rendered.cleanup();
  }
});

test("useEditor preserves newer typing when a save fails", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Snapshot");
    const savePromise = startSave(rendered);
    updateBuffer(rendered, "Snapshot with newer words");

    assert.equal((await rejectSave(writes[0], savePromise, new Error("Disk full"))).status, "error");
    assert.equal(rendered.api().saving, false);
    assert.equal(rendered.api().buffer, "Snapshot with newer words");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().saveError, "Disk full");
  } finally {
    rendered.cleanup();
  }
});

test("equal-byte reconciliation refreshes the conditional-save revision", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    const touchedRevision = { mtimeMs: 2, size: 5, contentHash: "before" };
    enterEditMode(rendered, "Draft");
    const captured = rendered.api().getReconciliationState();
    let refreshed;
    flushSync(() => {
      refreshed = rendered.api().refreshCleanExpectedRevision(
        captured.sessionId,
        captured.content,
        captured.expectedRevision,
        touchedRevision,
      );
    });
    assert.equal(refreshed, true);

    updateBuffer(rendered, "Draft with local words");
    const savePromise = startSave(rendered);
    assert.deepEqual(writes[0].args.expectedRevision, touchedRevision);
    await settleSave(
      writes[0],
      savePromise,
      successfulWrite({ mtimeMs: 3, size: 22, contentHash: "saved" }, "/tmp/draft.md"),
    );
  } finally {
    rendered.cleanup();
  }
});

test("dirty equal-byte reconciliation refreshes only the expected revision", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    const touchedRevision = { mtimeMs: 2, size: 5, contentHash: "before" };
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Draft with local words");
    const captured = rendered.api().getReconciliationState();
    updateBuffer(rendered, "Draft with still newer local words");

    let refreshed;
    flushSync(() => {
      refreshed = rendered.api().refreshDirtyExpectedRevision(
        captured.sessionId,
        captured.expectedRevision,
        touchedRevision,
      );
    });
    assert.equal(refreshed, true);
    assert.equal(rendered.api().buffer, "Draft with still newer local words");
    assert.equal(rendered.api().dirty, true);

    const savePromise = startSave(rendered);
    assert.deepEqual(writes[0].args.expectedRevision, touchedRevision);
    await settleSave(
      writes[0],
      savePromise,
      successfulWrite({ mtimeMs: 3, size: 34, contentHash: "saved" }, "/tmp/draft.md"),
    );
  } finally {
    rendered.cleanup();
  }
});

test("clean-editor reconciliation refreshes baseline, buffer, and expected revision atomically", async () => {
  await installDom();
  const rendered = renderUseEditor();

  try {
    const externalRevision = { mtimeMs: 2, size: 14, contentHash: "external" };
    enterEditMode(rendered, "Draft");
    const captured = rendered.api().getReconciliationState();
    const adoptions = [];
    let refreshed;
    flushSync(() => {
      refreshed = rendered.api().refreshCleanBuffer(
        captured.sessionId,
        captured.content,
        captured.expectedRevision,
        "External words",
        externalRevision,
        (capturedDocument, externalDocument) => {
          adoptions.push({ capturedDocument, externalDocument });
          return true;
        },
      );
    });

    assert.equal(refreshed, true);
    assert.equal(rendered.api().buffer, "External words");
    assert.equal(rendered.api().dirty, false);
    assert.deepEqual(adoptions, [{
      capturedDocument: "Draft",
      externalDocument: "External words",
    }]);
    assert.deepEqual(rendered.api().getReconciliationState(), {
      sessionId: captured.sessionId,
      saveInFlight: false,
      content: "External words",
      dirty: false,
      expectedRevision: externalRevision,
    });
  } finally {
    rendered.cleanup();
  }
});

test("clean-editor reconciliation refuses a changed session or buffer", async () => {
  await installDom();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    const captured = rendered.api().getReconciliationState();
    updateBuffer(rendered, "Local words");
    assert.equal(rendered.api().refreshCleanBuffer(
      captured.sessionId,
      captured.content,
      captured.expectedRevision,
      "External words",
      { mtimeMs: 2, size: 14, contentHash: "external" },
      () => {
        throw new Error("stale clean state must not reach the surface");
      },
    ), false);
    assert.equal(rendered.api().buffer, "Local words");
    assert.equal(rendered.api().dirty, true);

    enterEditMode(rendered, "New session");
    assert.equal(rendered.api().refreshCleanExpectedRevision(
      captured.sessionId,
      captured.content,
      captured.expectedRevision,
      { mtimeMs: 3, size: 11, contentHash: "new" },
    ), false);
    assert.equal(rendered.api().buffer, "New session");
  } finally {
    rendered.cleanup();
  }
});

test("clean-editor reconciliation retains newer surface typing when atomic adoption fails", async () => {
  await installDom();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    const captured = rendered.api().getReconciliationState();
    let refreshed;
    flushSync(() => {
      refreshed = rendered.api().refreshCleanBuffer(
        captured.sessionId,
        captured.content,
        captured.expectedRevision,
        "External words",
        { mtimeMs: 2, size: 14, contentHash: "external" },
        () => {
          rendered.api().updateBuffer("Newer surface typing");
          return false;
        },
      );
    });

    assert.equal(refreshed, false);
    assert.equal(rendered.api().buffer, "Newer surface typing");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().externalChange, "changed");
    assert.equal(rendered.api().saveError, "Autosave is paused. The file changed outside Bindars. Your edits are still open.");
    assert.deepEqual(rendered.api().getReconciliationState().expectedRevision, originalRevision);
  } finally {
    rendered.cleanup();
  }
});

test("dirty external-change protection retains exact words and an existing save problem", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Exact local words");
    const failedSave = startSave(rendered);
    await rejectSave(writes[0], failedSave, new Error("Disk full"));
    const captured = rendered.api().getReconciliationState();

    flushSync(() => {
      rendered.api().protectFromExternalChange(captured.sessionId, "changed");
    });
    assert.equal(rendered.api().buffer, "Exact local words");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().externalChange, "changed");
    assert.equal(rendered.api().saveError, "Disk full");

    updateBuffer(rendered, "Exact local words plus more");
    assert.equal(rendered.api().buffer, "Exact local words plus more");
    assert.equal(rendered.api().externalChange, "changed");
    assert.equal(rendered.api().saveError, "Disk full");
  } finally {
    rendered.cleanup();
  }
});

test("an unresolved external change stays recovery-required after undoing to the old baseline", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Local words");
    const captured = rendered.api().getReconciliationState();
    flushSync(() => {
      rendered.api().protectFromExternalChange(captured.sessionId, "changed");
      rendered.api().updateBuffer("Draft");
    });

    assert.equal(rendered.api().buffer, "Draft");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().externalChange, "changed");
    assert.deepEqual(rendered.api().captureSnapshotBuffer(), {
      content: "Draft",
      dirty: true,
    });

    const conflictedSave = startSave(rendered);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].args.content, "Draft");
    assert.deepEqual(writes[0].args.expectedRevision, originalRevision);
    assert.equal((await settleSave(
      writes[0],
      conflictedSave,
      conflictingWrite({ mtimeMs: 2, size: 14, contentHash: "external" }),
    )).status, "conflict");
    assert.equal(rendered.api().dirty, true);

    const overwrite = startSave(rendered, "/tmp/draft.md", { force: true });
    assert.equal((await settleSave(
      writes[1],
      overwrite,
      successfulWrite({ mtimeMs: 3, size: 5, contentHash: "saved" }, "/tmp/draft.md"),
    )).status, "saved");
    assert.equal(rendered.api().dirty, false);
    assert.equal(rendered.api().externalChange, null);
  } finally {
    rendered.cleanup();
  }
});

test("conditional save retries one equal-content metadata conflict", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    const touchedRevision = { mtimeMs: 2, size: 5, contentHash: "before" };
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Local words");
    const savePromise = startSave(rendered);

    await act(async () => {
      writes[0].resolve(conflictingWrite(touchedRevision));
      await Promise.resolve();
    });
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1].args.expectedRevision, touchedRevision);

    const result = await settleSave(
      writes[1],
      savePromise,
      successfulWrite({ mtimeMs: 3, size: 11, contentHash: "saved" }, "/tmp/draft.md"),
    );
    assert.equal(result.status, "saved");
    assert.equal(rendered.api().saveError, null);
  } finally {
    rendered.cleanup();
  }
});

test("conditional save never retries an equal-content conflict from a different folder", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    const openedRevision = { mtimeMs: 1, size: 5, contentHash: "before", folderId: "1:100" };
    const substitutedRevision = { mtimeMs: 2, size: 5, contentHash: "before", folderId: "1:200" };
    enterEditMode(rendered, "Draft", openedRevision);
    updateBuffer(rendered, "Local words");
    const savePromise = startSave(rendered);

    const result = await settleSave(writes[0], savePromise, conflictingWrite(substitutedRevision));

    assert.equal(writes.length, 1, "no second write may carry the substituted folder's revision");
    assert.equal(result.status, "conflict");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().buffer, "Local words");
  } finally {
    rendered.cleanup();
  }
});

test("read-only save failure exposes a working Save As recovery", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Original");
    updateBuffer(rendered, "Edited words");
    const failedSave = startSave(rendered, "/tmp/Original.fountain");
    const failure = await rejectSave(operations.writes[0], failedSave, {
      category: "readOnly",
      operation: "saveDocument",
      message: "This file is read-only and was not changed.",
      detail: "/tmp/Original.fountain has mode 0444",
    });

    assert.deepEqual(failure, { status: "error" });
    assert.equal(rendered.api().saveError, "This file is read-only and was not changed.");
    assert.equal(rendered.api().saveErrorRecovery, "save-as");
    assert.equal(rendered.api().dirty, true);

    const cancelledRecovery = startSaveAs(rendered, "Original.fountain");
    assert.deepEqual(operations.dialogs[0].args.options.filters, [{
      name: "Bindars document",
      extensions: ["md", "markdown", "fountain"],
    }]);
    await resolveDialog(operations.dialogs[0], null);
    assert.deepEqual(await cancelledRecovery, { status: "cancelled" });
    assert.equal(rendered.api().saveError, "This file is read-only and was not changed.");
    assert.equal(rendered.api().saveErrorRecovery, "save-as");

    const recovery = startSaveAs(rendered, "Original.fountain");
    await resolveDialog(operations.dialogs[1], "/tmp/Writable Copy.fountain");
    const result = await settleSave(
      operations.writes[1],
      recovery,
      successfulWrite(
        { mtimeMs: 2, size: 12, contentHash: "copy" },
        "/tmp/Writable Copy.fountain",
      ),
    );

    assert.equal(result.status, "saved");
    assert.equal(result.file.canonicalPath, "/tmp/Writable Copy.fountain");
    assert.equal(rendered.api().saveError, null);
    assert.equal(rendered.api().saveErrorRecovery, null);
    assert.equal(rendered.api().dirty, false);
  } finally {
    rendered.cleanup();
  }
});

test("quiet autosave failure returns status without publishing the manual-save banner", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Autosave words");
    const savePromise = startSave(rendered, "/tmp/draft.md", { quiet: true });

    const result = await rejectSave(writes[0], savePromise, new Error("disk full"));

    assert.equal(result.status, "error");
    assert.equal(rendered.api().saveError, null);
    assert.equal(rendered.api().dirty, true);
  } finally {
    rendered.cleanup();
  }
});

test("createDraft saves without a dialog and uses its revision for later conditional saves", async () => {
  await installDom();
  const writes = mockPendingWrites({ allowDrafts: true });
  const rendered = renderUseEditor();

  try {
    const draftPath = "/tmp/Bindars Drafts/Untitled.md";
    const draftRevision = { mtimeMs: 2, size: 11, contentHash: "draft" };
    assert.deepEqual(await rendered.api().createDraft(), { status: "noop" });
    enterEditMode(rendered, "", null);
    updateBuffer(rendered, "Draft words");
    const draftSave = startCreateDraft(rendered);

    assert.equal(rendered.api().saving, true);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].cmd, "create_draft_document");
    assert.deepEqual(writes[0].args, { content: "Draft words" });
    assert.deepEqual(await rendered.api().createDraft(), { status: "noop" });
    assert.deepEqual(await rendered.api().saveAs("Duplicate.md"), { status: "noop" });
    assert.deepEqual(await rendered.api().save(draftPath), { status: "noop" });

    const result = await settleSave(writes[0], draftSave, successfulWrite(draftRevision, draftPath));
    assert.equal(result.status, "saved");
    assert.equal(result.file.canonicalPath, draftPath);
    assert.equal(result.file.content, "Draft words");
    assert.equal(rendered.api().dirty, false);
    assert.equal(rendered.api().saving, false);

    updateBuffer(rendered, "Draft words again");
    const nextSave = startSave(rendered, draftPath);
    assert.equal(writes[1].cmd, "write_markdown_file_if_unmodified");
    assert.deepEqual(writes[1].args.expectedRevision, draftRevision);
    assert.equal(writes[1].args.force, false);
    assert.equal((await settleSave(
      writes[1],
      nextSave,
      successfulWrite({ mtimeMs: 3, size: 17, contentHash: "updated" }, draftPath),
    )).status, "saved");
  } finally {
    rendered.cleanup();
  }
});

test("createDraft captures pending surface text and preserves typing during the write", async () => {
  await installDom();
  const writes = mockPendingWrites({ allowDrafts: true });
  const rendered = renderUseEditorWithSurface("");

  try {
    enterEditMode(rendered, "", null);
    rendered.setLiveContent("Pending before draft");
    const draftSave = startCreateDraft(rendered);
    assert.equal(rendered.flushCount(), 1);
    assert.equal(writes[0].args.content, "Pending before draft");
    assert.deepEqual(await rendered.api().createDraft(), { status: "noop" });
    assert.equal(rendered.flushCount(), 1, "a duplicate draft save must not flush the surface");

    rendered.setLiveContent("Pending while draft writes");
    const result = await settleSave(
      writes[0],
      draftSave,
      successfulWrite({ mtimeMs: 2, size: 20, contentHash: "draft" }),
    );
    assert.equal(result.status, "saved-with-newer-edits");
    assert.equal(result.file.content, "Pending before draft");
    assert.equal(rendered.flushCount(), 2);
    assert.equal(rendered.api().buffer, "Pending while draft writes");
    assert.equal(rendered.api().dirty, true);
  } finally {
    rendered.cleanup();
  }
});

test("createDraft failure stays quiet, preserves newer text, and releases the save guard", async () => {
  await installDom();
  const writes = mockPendingWrites({ allowDrafts: true });
  const rendered = renderUseEditorWithSurface("");

  try {
    enterEditMode(rendered, "", null);
    updateBuffer(rendered, "Draft words");
    const draftSave = startCreateDraft(rendered);
    rendered.setLiveContent("Newer words after draft starts");

    const result = await rejectSave(writes[0], draftSave, new Error("Documents access denied"));
    assert.deepEqual(result, { status: "error" });
    assert.equal(rendered.api().saveError, null);
    assert.equal(rendered.api().saveErrorRecovery, null);
    assert.equal(rendered.api().buffer, "Newer words after draft starts");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().saving, false);

    const retry = startCreateDraft(rendered);
    assert.equal(writes.length, 2);
    assert.equal(writes[1].args.content, "Newer words after draft starts");
    assert.equal((await settleSave(
      writes[1],
      retry,
      successfulWrite({ mtimeMs: 2, size: 29, contentHash: "retry" }),
    )).status, "saved");
  } finally {
    rendered.cleanup();
  }
});

for (const completion of ["success", "failure"]) {
  test(`a stale createDraft ${completion} cannot change or release a newer session save`, async () => {
    await installDom();
    const writes = mockPendingWrites({ allowDrafts: true });
    const rendered = renderUseEditorWithSurface("First");

    try {
      enterEditMode(rendered, "First", null);
      const oldSave = startCreateDraft(rendered);
      enterEditMode(rendered, "Second", null);
      const newSave = startCreateDraft(rendered);
      assert.equal(writes.length, 2, "the new session can save while the old write finishes");
      rendered.setLiveContent("Second unpublished words");
      const oldResult = completion === "success"
        ? await settleSave(writes[0], oldSave, successfulWrite({ mtimeMs: 2, size: 5, contentHash: "old" }))
        : await rejectSave(writes[0], oldSave, new Error("Old draft failed"));

      assert.deepEqual(oldResult, { status: "stale" });
      assert.equal(rendered.flushCount(), 2, "the old completion must not flush the new session");
      assert.equal(rendered.api().buffer, "Second");
      assert.equal(rendered.api().saving, true);
      assert.equal(rendered.api().saveError, null);
      assert.deepEqual(await rendered.api().createDraft(), { status: "noop" });
      assert.equal(writes.length, 2, "the new session still owns its duplicate-save guard");

      const result = await settleSave(
        writes[1],
        newSave,
        successfulWrite({ mtimeMs: 3, size: 6, contentHash: "new" }, "/tmp/Untitled 2.md"),
      );
      assert.equal(result.status, "saved-with-newer-edits");
      assert.equal(rendered.api().buffer, "Second unpublished words");
      assert.equal(rendered.api().saving, false);
    } finally {
      rendered.cleanup();
    }
  });
}

test("useEditor ignores an old save completion after a new edit session starts", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();

  try {
    const secondRevision = { mtimeMs: 20, size: 8, contentHash: "second" };
    const secondSavedRevision = { mtimeMs: 21, size: 8, contentHash: "second-saved" };

    enterEditMode(rendered, "First file");
    updateBuffer(rendered, "First file changed");
    const oldSave = startSave(rendered, "/tmp/first.md");

    flushSync(() => rendered.api().exitEditMode());
    enterEditMode(rendered, "Second file", secondRevision);
    const secondSave = startSave(rendered, "/tmp/second.md");
    assert.equal(writes.length, 2, "the new session should not be blocked by the old save");

    assert.equal(
      (await settleSave(
        writes[0],
        oldSave,
        successfulWrite(
          { mtimeMs: 2, size: 18, contentHash: "first-saved" },
          "/tmp/first.md",
        ),
      )).status,
      "stale",
    );
    assert.equal(rendered.api().buffer, "Second file");
    assert.equal(rendered.api().dirty, false);
    assert.equal(rendered.api().saving, true);

    assert.equal(
      (await settleSave(
        writes[1],
        secondSave,
        successfulWrite(secondSavedRevision, "/tmp/second.md"),
      )).status,
      "saved",
    );

    updateBuffer(rendered, "Second file changed");
    const followUpSave = startSave(rendered, "/tmp/second.md");
    assert.deepEqual(writes[2].args.expectedRevision, secondSavedRevision);
    await settleSave(
      writes[2],
      followUpSave,
      successfulWrite(
        { mtimeMs: 22, size: 19, contentHash: "second-follow-up" },
        "/tmp/second.md",
      ),
    );
  } finally {
    rendered.cleanup();
  }
});

test("useEditor acquires the duplicate guard before opening save-as", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft", null);
    const firstSaveAs = startSaveAs(rendered);

    assert.equal(rendered.api().saving, true);
    assert.equal(operations.dialogs.length, 1);
    assert.deepEqual(await rendered.api().save("/tmp/duplicate.md", { force: true }), { status: "noop" });
    assert.deepEqual(await rendered.api().saveAs("Duplicate.md"), { status: "noop" });
    assert.equal(operations.dialogs.length, 1);
    assert.equal(operations.writes.length, 0);

    let result;
    await act(async () => {
      operations.dialogs[0].resolve(null);
      result = await firstSaveAs;
    });
    assert.deepEqual(result, { status: "cancelled" });
  } finally {
    rendered.cleanup();
  }
});

test("useEditor captures the save-as snapshot after the dialog and preserves later typing", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    const savedRevision = { mtimeMs: 2, size: 25, contentHash: "saved-snapshot" };
    enterEditMode(rendered, "Draft", null);
    const savePromise = startSaveAs(rendered);
    updateBuffer(rendered, "Typing while dialog waits");

    await resolveDialog(operations.dialogs[0], "/tmp/New draft.md");
    assert.equal(operations.writes.length, 1);
    assert.equal(operations.writes[0].args.content, "Typing while dialog waits");
    assert.equal(operations.writes[0].args.expectedRevision, null);
    assert.equal(operations.writes[0].args.force, true);

    updateBuffer(rendered, "Typing while write waits");
    const result = await settleSave(
      operations.writes[0],
      savePromise,
      successfulWrite(savedRevision, "/tmp/New draft.md"),
    );

    assert.equal(result.status, "saved-with-newer-edits");
    assert.equal(result.file.content, "Typing while dialog waits");
    assert.equal(rendered.api().buffer, "Typing while write waits");
    assert.equal(rendered.api().dirty, true);
  } finally {
    rendered.cleanup();
  }
});

test("useEditor save-as cancellation preserves a dirty buffer without an error", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft", null);
    updateBuffer(rendered, "Unsaved words");
    const savePromise = startSaveAs(rendered);

    let result;
    await act(async () => {
      operations.dialogs[0].resolve(null);
      result = await savePromise;
    });

    assert.deepEqual(result, { status: "cancelled" });
    assert.equal(rendered.api().saving, false);
    assert.equal(rendered.api().buffer, "Unsaved words");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().saveError, null);
  } finally {
    rendered.cleanup();
  }
});

test("useEditor exposes save dialog failures without losing text", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft", null);
    updateBuffer(rendered, "Unsaved words");
    const savePromise = startSaveAs(rendered);
    const result = await rejectSave(
      operations.dialogs[0],
      savePromise,
      new Error("Dialog unavailable"),
    );

    assert.deepEqual(result, { status: "error" });
    assert.equal(rendered.api().saving, false);
    assert.equal(rendered.api().buffer, "Unsaved words");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().saveError, "Dialog unavailable");
  } finally {
    rendered.cleanup();
  }
});

test("useEditor exposes save-as write failures without losing newer text", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft", null);
    updateBuffer(rendered, "Snapshot");
    const savePromise = startSaveAs(rendered);
    await resolveDialog(operations.dialogs[0], "/tmp/Draft.md");
    updateBuffer(rendered, "Newer words");

    const result = await rejectSave(
      operations.writes[0],
      savePromise,
      new Error("Disk full"),
    );

    assert.deepEqual(result, { status: "error" });
    assert.equal(rendered.api().buffer, "Newer words");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().saveError, "Disk full");
  } finally {
    rendered.cleanup();
  }
});

test("useEditor uses the save-as revision for the next regular save", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    const saveAsRevision = { mtimeMs: 2, size: 5, contentHash: "save-as" };
    const regularRevision = { mtimeMs: 3, size: 12, contentHash: "regular" };
    enterEditMode(rendered, "", null);
    updateBuffer(rendered, "Draft");
    const saveAsPromise = startSaveAs(rendered);
    await resolveDialog(operations.dialogs[0], "/tmp/Draft.md");
    assert.equal(
      (await settleSave(
        operations.writes[0],
        saveAsPromise,
        successfulWrite(saveAsRevision, "/tmp/Draft.md"),
      )).status,
      "saved",
    );

    updateBuffer(rendered, "Draft again");
    const regularSave = startSave(rendered, "/tmp/Draft.md");
    assert.deepEqual(operations.writes[1].args.expectedRevision, saveAsRevision);
    assert.equal(
      (await settleSave(
        operations.writes[1],
        regularSave,
        successfulWrite(regularRevision, "/tmp/Draft.md"),
      )).status,
      "saved",
    );
  } finally {
    rendered.cleanup();
  }
});

test("useEditor rejects unsupported save-as extensions before writing", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft", null);
    const savePromise = startSaveAs(rendered);

    let result;
    await act(async () => {
      operations.dialogs[0].resolve("/tmp/Draft.txt");
      result = await savePromise;
    });

    assert.deepEqual(result, { status: "error" });
    assert.equal(operations.writes.length, 0);
    assert.match(rendered.api().saveError, /\.md, \.markdown, or \.fountain/);
    assert.equal(rendered.api().saveErrorRecovery, "save-as");
  } finally {
    rendered.cleanup();
  }
});

test("useEditor can save an empty virtual document", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    const revision = { mtimeMs: 2, size: 0, contentHash: "empty" };
    enterEditMode(rendered, "", null);
    const savePromise = startSaveAs(rendered);
    await resolveDialog(operations.dialogs[0], "/tmp/Empty.md");

    assert.equal(operations.writes[0].args.content, "");
    const result = await settleSave(
      operations.writes[0],
      savePromise,
      successfulWrite(revision, "/tmp/Empty.md"),
    );
    assert.equal(result.status, "saved");
    assert.equal(rendered.api().dirty, false);
  } finally {
    rendered.cleanup();
  }
});

test("useEditor supersedes save-as while the dialog is pending", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "First", null);
    const oldSave = startSaveAs(rendered, "First.md");
    enterEditMode(rendered, "Second", null);

    let result;
    await act(async () => {
      operations.dialogs[0].resolve("/tmp/First.md");
      result = await oldSave;
    });

    assert.deepEqual(result, { status: "stale" });
    assert.equal(operations.writes.length, 0);
    assert.equal(rendered.api().buffer, "Second");
    assert.equal(rendered.api().saving, false);
  } finally {
    rendered.cleanup();
  }
});

test("a stale save-as write cannot clear a newer session save", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "First", null);
    const oldSave = startSaveAs(rendered, "First.md");
    await resolveDialog(operations.dialogs[0], "/tmp/First.md");

    enterEditMode(rendered, "Second", null);
    const newSave = startSaveAs(rendered, "Second.md");
    assert.equal(operations.dialogs.length, 2);

    const oldResult = await settleSave(
      operations.writes[0],
      oldSave,
      successfulWrite({ mtimeMs: 2, size: 5, contentHash: "first" }, "/tmp/First.md"),
    );
    assert.deepEqual(oldResult, { status: "stale" });
    assert.equal(rendered.api().buffer, "Second");
    assert.equal(rendered.api().saving, true);

    let newResult;
    await act(async () => {
      operations.dialogs[1].resolve(null);
      newResult = await newSave;
    });
    assert.deepEqual(newResult, { status: "cancelled" });
  } finally {
    rendered.cleanup();
  }
});

test("updateBuffer returns its synchronous dirty result, including a return to the snapshot", async () => {
  await installDom();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Draft");
    let dirty;
    flushSync(() => {
      dirty = rendered.api().updateBuffer("Changed");
    });
    assert.equal(dirty, true);

    flushSync(() => {
      dirty = rendered.api().updateBuffer("Draft");
    });
    assert.equal(dirty, false);
    assert.equal(rendered.api().dirty, false);
  } finally {
    rendered.cleanup();
  }
});

test("regular save flushes before its snapshot and again before classifying completion", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditorWithSurface("Draft");

  try {
    enterEditMode(rendered, "Draft");
    rendered.setLiveContent("Newest before save");
    const savePromise = startSave(rendered);

    assert.equal(rendered.flushCount(), 1);
    assert.equal(writes[0].args.content, "Newest before save");
    assert.deepEqual(await rendered.api().save("/tmp/duplicate.md"), { status: "noop" });
    assert.equal(rendered.flushCount(), 1, "a duplicate save must not touch the surface");

    rendered.setLiveContent("Newest during write");
    const result = await settleSave(
      writes[0],
      savePromise,
      successfulWrite({ mtimeMs: 2, size: 18, contentHash: "saved" }, "/tmp/draft.md"),
    );
    assert.equal(result.status, "saved-with-newer-edits");
    assert.equal(result.file.content, "Newest before save");
    assert.equal(rendered.flushCount(), 2);
    assert.equal(rendered.api().buffer, "Newest during write");
    assert.equal(rendered.api().dirty, true);
  } finally {
    rendered.cleanup();
  }
});

test("save-as flushes after the dialog and preserves pending write-time content", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditorWithSurface("Draft");

  try {
    enterEditMode(rendered, "Draft", null);
    const savePromise = startSaveAs(rendered);
    assert.equal(rendered.flushCount(), 0, "save-as must not snapshot before the dialog");

    rendered.setLiveContent("Typed while dialog waits");
    await resolveDialog(operations.dialogs[0], "/tmp/New.md");
    assert.equal(rendered.flushCount(), 1);
    assert.equal(operations.writes[0].args.content, "Typed while dialog waits");

    rendered.setLiveContent("Typed while write waits");
    const result = await settleSave(
      operations.writes[0],
      savePromise,
      successfulWrite(
        { mtimeMs: 2, size: 24, contentHash: "save-as" },
        "/tmp/New.md",
      ),
    );
    assert.equal(result.status, "saved-with-newer-edits");
    assert.equal(rendered.flushCount(), 2);
    assert.equal(rendered.api().buffer, "Typed while write waits");
  } finally {
    rendered.cleanup();
  }
});

test("save-as cancellation and dialog failure publish the latest surface content", async () => {
  await installDom();

  {
    const operations = mockPendingSaveAsTransactions();
    const rendered = renderUseEditorWithSurface("Draft");
    try {
      enterEditMode(rendered, "Draft", null);
      const savePromise = startSaveAs(rendered);
      rendered.setLiveContent("Latest before cancel");

      let result;
      await act(async () => {
        operations.dialogs[0].resolve(null);
        result = await savePromise;
      });
      assert.deepEqual(result, { status: "cancelled" });
      assert.equal(rendered.api().buffer, "Latest before cancel");
      assert.equal(rendered.api().dirty, true);
    } finally {
      rendered.cleanup();
    }
  }

  {
    const operations = mockPendingSaveAsTransactions();
    const rendered = renderUseEditorWithSurface("Draft");
    try {
      enterEditMode(rendered, "Draft", null);
      const savePromise = startSaveAs(rendered);
      rendered.setLiveContent("Latest before dialog error");
      const result = await rejectSave(
        operations.dialogs[0],
        savePromise,
        new Error("Dialog unavailable"),
      );
      assert.deepEqual(result, { status: "error" });
      assert.equal(rendered.api().buffer, "Latest before dialog error");
      assert.equal(rendered.api().dirty, true);
    } finally {
      rendered.cleanup();
    }
  }
});

test("conflict and failure completions publish pending surface content before returning", async () => {
  await installDom();

  {
    const writes = mockPendingWrites();
    const rendered = renderUseEditorWithSurface("Draft");
    try {
      enterEditMode(rendered, "Draft");
      updateBuffer(rendered, "Snapshot");
      const savePromise = startSave(rendered);
      rendered.setLiveContent("Latest before conflict");
      const result = await settleSave(
        writes[0],
        savePromise,
        conflictingWrite({ mtimeMs: 2, size: 8, contentHash: "external" }),
      );
      assert.equal(result.status, "conflict");
      assert.equal(rendered.api().buffer, "Latest before conflict");
    } finally {
      rendered.cleanup();
    }
  }

  {
    const writes = mockPendingWrites();
    const rendered = renderUseEditorWithSurface("Draft");
    try {
      enterEditMode(rendered, "Draft");
      updateBuffer(rendered, "Snapshot");
      const savePromise = startSave(rendered);
      rendered.setLiveContent("Latest before failure");
      assert.equal((await rejectSave(writes[0], savePromise, new Error("Disk full"))).status, "error");
      assert.equal(rendered.api().buffer, "Latest before failure");
    } finally {
      rendered.cleanup();
    }
  }
});

test("a stale completion never flushes the surface belonging to a newer session", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditorWithSurface("First");

  try {
    enterEditMode(rendered, "First");
    updateBuffer(rendered, "First changed");
    const oldSave = startSave(rendered, "/tmp/first.md");
    assert.equal(rendered.flushCount(), 1);

    enterEditMode(rendered, "Second", { mtimeMs: 10, size: 6, contentHash: "second" });
    rendered.setLiveContent("Second pending");
    const result = await settleSave(
      writes[0],
      oldSave,
      successfulWrite({ mtimeMs: 2, size: 13, contentHash: "first" }, "/tmp/first.md"),
    );
    assert.equal(result.status, "stale");
    assert.equal(rendered.flushCount(), 1);
    assert.equal(rendered.api().buffer, "Second");
  } finally {
    rendered.cleanup();
  }
});

test("a retained competing version stays visible through newer typing and pauses even quiet saves", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();
  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Local words");
    const save = startSave(rendered, "/tmp/draft.md", { quiet: true });
    assert.equal(rendered.api().getReconciliationState().saveInFlight, true);
    updateBuffer(rendered, "Even newer local words");
    const writtenRevision = { mtimeMs: 2, size: 11, contentHash: "local" };
    const recoveryPath = "/tmp/Bindars recovered race.md";
    const result = await settleSave(writes[0], save, {
      ...successfulWrite(writtenRevision, "/tmp/draft.md"),
      recoveryPath,
    });
    assert.equal(result.status, "saved-with-recovery");
    assert.equal(result.recoveryPath, recoveryPath);
    assert.equal(result.file.canonicalPath, "/tmp/draft.md");
    assert.deepEqual(result.file.revision, writtenRevision);
    assert.equal(result.file.content, "Local words");
    assert.equal(rendered.api().getReconciliationState().saveInFlight, false);
    assert.deepEqual(rendered.api().getReconciliationState().expectedRevision, writtenRevision);
    assert.equal(rendered.api().buffer, "Even newer local words");
    assert.equal(rendered.api().dirty, true);
    assert.equal(rendered.api().recoveryPath, recoveryPath);
    flushSync(() => rendered.api().dismissSaveError());
    updateBuffer(rendered, "Still newer local words");
    assert.equal(rendered.api().recoveryPath, recoveryPath);

    const nextSave = startSave(rendered, "/tmp/draft.md");
    assert.equal(writes[1].args.content, "Still newer local words");
    assert.deepEqual(writes[1].args.expectedRevision, writtenRevision);
    assert.equal(writes[1].args.path, "/tmp/draft.md");
    const saved = await settleSave(
      writes[1],
      nextSave,
      successfulWrite({ mtimeMs: 3, size: 24, contentHash: "newer" }, "/tmp/draft.md"),
    );
    assert.equal(saved.status, "saved");
    assert.equal(rendered.api().recoveryPath, null);
    assert.deepEqual(
      rendered.api().getReconciliationState().expectedRevision,
      { mtimeMs: 3, size: 24, contentHash: "newer" },
    );
  } finally { rendered.cleanup(); }
});

for (const quiet of [false, true]) {
  test(`unsafe replacement preserves edits, blocks retries, and recovers through Save As (quiet=${quiet})`, async () => {
    await installDom();
    const { dialogs, writes } = mockPendingSaveAsTransactions();
    const rendered = renderUseEditor();
    try {
      enterEditMode(rendered, "Draft");
      updateBuffer(rendered, "Local words");
      const save = startSave(rendered, "/tmp/draft.md", { quiet });
      await rejectSave(writes[0], save, {
        category: "invalidInput", operation: "inspectWriteTarget",
        message: "The existing file was not changed. Use Save As with a new name.",
        detail: "unsafe-replacement",
      });
      assert.equal(rendered.api().buffer, "Local words");
      assert.equal(rendered.api().dirty, true);
      assert.equal(rendered.api().savePathBlocked, true);
      assert.equal(rendered.api().saveErrorRecovery, "save-as");
      assert.match(rendered.api().saveError, /Save As/);
      updateBuffer(rendered, "Local words plus more");
      flushSync(() => rendered.api().dismissSaveError());
      const retry = startSave(rendered, "/tmp/draft.md", { force: true });
      assert.equal((await retry).status, "error");
      assert.equal(writes.length, 1, "forced retries must not reach the native writer");
      assert.equal(rendered.api().dirty, true);
      const saveAs = startSaveAs(rendered);
      await resolveDialog(dialogs[0], "/tmp/new-copy.md");
      assert.equal(writes[1].args.content, "Local words plus more");
      const result = await settleSave(writes[1], saveAs, successfulWrite(
        { mtimeMs: 3, size: 21, contentHash: "new-copy" }, "/tmp/new-copy.md",
      ));
      assert.equal(result.status, "saved");
      assert.equal(result.file.canonicalPath, "/tmp/new-copy.md");
      assert.equal(rendered.api().savePathBlocked, false);
      assert.equal(rendered.api().dirty, false);
    } finally { rendered.cleanup(); }
  });
}

test("a moved folder cannot be saved again at the same pathname", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();
  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Local words");
    const save = startSave(rendered, "/tmp/draft.md", { quiet: true });
    const moved = {
      category: "invalidInput",
      operation: "inspectWriteTarget",
      message: "The folder moved during saving. The exchanged text went into /tmp/original-folder.",
      detail: "destination-changed",
    };
    assert.equal((await rejectSave(writes[0], save, moved)).status, "error");
    assert.equal(rendered.api().savePathBlocked, true);
    assert.match(rendered.api().saveError, /original-folder/);
    updateBuffer(rendered, "Local words plus more");
    flushSync(() => rendered.api().dismissSaveError());
    assert.match(rendered.api().saveError, /original-folder/);
    assert.equal(rendered.api().dirty, true);
    const refused = startSave(rendered, "/tmp/draft.md");
    assert.equal(writes.length, 1);
    assert.equal((await refused).status, "error");
    assert.match(rendered.api().saveError, /original-folder/);
  } finally { rendered.cleanup(); }
});

for (const selectedPath of ["/tmp/draft.md", "/tmp/another.md"]) {
  test(`Save As with recovery clears a moved-folder block when adopting ${selectedPath}`, async () => {
    await installDom();
    const { dialogs, writes } = mockPendingSaveAsTransactions();
    const rendered = renderUseEditor();
    try {
      enterEditMode(rendered, "Draft");
      updateBuffer(rendered, "Local words");
      const firstSave = startSave(rendered);
      await rejectSave(writes[0], firstSave, {
        category: "invalidInput", operation: "inspectWriteTarget",
        message: "The folder moved during saving.", detail: "destination-changed",
      });
      const refused = startSave(rendered, "/tmp/draft.md", { force: true });
      assert.equal((await refused).status, "error");
      assert.equal(writes.length, 1);

      const saveAs = startSaveAs(rendered);
      await resolveDialog(dialogs[0], selectedPath);
      const revision = { mtimeMs: 42, size: 11, contentHash: "local" };
      const recoveryPath = "/tmp/Bindars recovered other.md";
      const result = await settleSave(writes[1], saveAs, {
        ...successfulWrite(revision, selectedPath), recoveryPath,
      });
      assert.equal(result.status, "saved-with-recovery");
      assert.equal(result.file.canonicalPath, selectedPath);
      assert.equal(rendered.api().savePathBlocked, false);
      assert.equal(rendered.api().recoveryPath, recoveryPath);
      assert.equal(rendered.api().dirty, true);

      updateBuffer(rendered, "Local words plus newer typing");
      const nextSave = startSave(rendered, selectedPath);
      assert.equal(writes.length, 3);
      assert.deepEqual(writes[2].args.expectedRevision, revision);
      assert.equal(writes[2].args.path, selectedPath);
      assert.equal(writes[2].args.content, "Local words plus newer typing");
      await settleSave(writes[2], nextSave, successfulWrite(
        { mtimeMs: 43, size: 28, contentHash: "newer" }, selectedPath,
      ));
      assert.equal(rendered.api().recoveryPath, null);
    } finally { rendered.cleanup(); }
  });
}

test("metadata retry never adopts a different document path", async () => {
  await installDom();
  const writes = mockPendingWrites();
  const rendered = renderUseEditor();
  try {
    enterEditMode(rendered, "Draft");
    updateBuffer(rendered, "Local words");
    const save = startSave(rendered);
    const result = await settleSave(writes[0], save,
      conflictingWrite({ ...originalRevision, mtimeMs: 2 }, "/tmp/another.md"));
    assert.equal(result.status, "conflict");
    assert.equal(writes.length, 1);
    assert.equal(rendered.api().buffer, "Local words");
  } finally { rendered.cleanup(); }
});

for (const operation of ["resolveDocument", "resolveWriteParent"]) {
  test(`missing path at ${operation} offers Save As even for autosave`, async () => {
    await installDom();
    const writes = mockPendingWrites();
    const rendered = renderUseEditor();
    try {
      enterEditMode(rendered, "Draft");
      updateBuffer(rendered, "Local words");
      const save = startSave(rendered, "/tmp/draft.md", { quiet: true });
      assert.deepEqual(await rejectSave(writes[0], save, {
        category: "notFound", operation, message: "Missing path", detail: "ENOENT",
      }), { status: "error" });
      assert.equal(rendered.api().saveErrorRecovery, "save-as");
      assert.match(rendered.api().saveError, /no longer available/);
      assert.doesNotMatch(rendered.api().saveError, /deleted|[Oo]verwrite/);
      assert.equal(rendered.api().buffer, "Local words");
      assert.equal(rendered.api().dirty, true);
    } finally { rendered.cleanup(); }
  });
}

for (const scenario of ['created', 'notes-exist', 'cancelled']) {
  test(`Copy reuses Save As with create-only writes and preserves Fountain names: ${scenario}`, async () => {
    await installDom(); const writes = [], checks = [];
    mockIPC((command, args) => {
      if (command === 'plugin:dialog|save') return scenario === 'cancelled' ? null : '/tmp/Scene copy';
      if (command === 'check_copy_destination') {
        checks.push(args.path);
        if (scenario === 'notes-exist') throw 'This name already has saved notes. Choose another name.';
        return args.path;
      }
      if (command === 'write_markdown_file_if_unmodified') {
        writes.push(args);
        return { conflict: false, canonicalPath: args.path, name: 'Scene copy.fountain', currentRevision: originalRevision };
      }
      throw Error(command);
    });
    const rendered = renderUseEditor();
    try {
      enterEditMode(rendered, 'INT. ROOM - DAY'); let result;
      await act(async () => { result = await rendered.api().saveAs('Scene copy.fountain', '/tmp/Scene.fountain', { copy: true, extension: 'fountain' }); });
      assert.equal(result.status, scenario === 'created' ? 'saved' : scenario === 'cancelled' ? 'cancelled' : 'error');
      assert.equal(writes.length, scenario === 'created' ? 1 : 0);
      if (writes.length) {
        assert.equal(writes[0].createNew, true); assert.equal(writes[0].force, false);
        assert.equal(writes[0].path, '/tmp/Scene copy.fountain');
      }
      if (scenario === 'notes-exist') assert.match(result.message, /saved notes/);
      assert.equal(rendered.api().saving, false);
    } finally { rendered.cleanup(); }
  });
}

test("outside-change warning leads with the autosave pause and preserves local text", async () => {
  await installDom();
  const rendered = renderUseEditor();
  try {
    enterEditMode(rendered, "original");
    updateBuffer(rendered, "local words");
    const { sessionId } = rendered.api().getReconciliationState();
    flushSync(() => rendered.api().protectFromExternalChange(sessionId, "changed"));
    assert.match(rendered.api().saveError, /^Autosave is paused/);
    assert.equal(rendered.api().buffer, "local words");
  } finally { rendered.cleanup(); }
});

test("Save As still writes when the destination check itself fails", async () => {
  await installDom();
  const writes = [];
  mockIPC((command, args) => {
    if (command === "plugin:dialog|save") return "/tmp/elsewhere.md";
    if (command === "check_copy_destination") {
      throw { category: "unknown", operation: "accessAnnotations",
        message: "Couldn't open your saved highlights and notes.", detail: "damaged storage" };
    }
    if (command === "write_markdown_file_if_unmodified") {
      writes.push(args);
      return successfulWrite({ mtimeMs: 2, size: 11, contentHash: "saved" }, "/tmp/elsewhere.md");
    }
    throw new Error(`Unexpected IPC command: ${command}`);
  });
  const rendered = renderUseEditor();
  try {
    enterEditMode(rendered, "");
    updateBuffer(rendered, "local words");
    let result;
    await act(async () => { result = await rendered.api().saveAs("Untitled.md", null); });
    assert.equal(result.status, "saved");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].path, "/tmp/elsewhere.md");
    assert.equal(writes[0].content, "local words");
  } finally { rendered.cleanup(); }
});

for (const selectedPath of ["/tmp/annotated.md", "/tmp/current.md", "/tmp/current-alias.md"]) {
  test(`Save As protects stored annotations while allowing the current file (${selectedPath})`, async () => {
    await installDom();
    const checks = [];
    const writes = [];
    mockIPC((command, args) => {
      if (command === "plugin:dialog|save") return selectedPath;
      if (command === "check_copy_destination") {
        checks.push(args);
        if (args.path === "/tmp/annotated.md") throw { category: "invalidInput", operation: "inspectWriteTarget",
          message: "This name already has saved highlights, notes, or bookmarks. Choose a different name.", detail: "saved annotations" };
        assert.equal(args.currentPath, "/tmp/current.md");
        return "/tmp/current.md";
      }
      if (command === "write_markdown_file_if_unmodified") {
        writes.push(args);
        return successfulWrite(originalRevision, "/tmp/current.md");
      }
      throw new Error(`Unexpected IPC command: ${command}`);
    });
    const rendered = renderUseEditor();
    try {
      enterEditMode(rendered, "original");
      updateBuffer(rendered, "local words");
      let result;
      await act(async () => { result = await rendered.api().saveAs("Current.md", "/tmp/current.md"); });
      if (selectedPath === "/tmp/annotated.md") {
        assert.equal(result.status, "error");
        assert.equal(writes.length, 0);
        assert.equal(rendered.api().buffer, "local words");
        assert.equal(rendered.api().dirty, true);
        assert.equal(rendered.api().saveErrorRecovery, "save-as");
        assert.deepEqual(rendered.api().getReconciliationState().expectedRevision, originalRevision);
      } else {
        assert.equal(result.status, "saved");
        assert.equal(writes[0].path, "/tmp/current.md");
      }
      assert.equal(checks.length, selectedPath === "/tmp/current.md" ? 0 : 1);
    } finally { rendered.cleanup(); }
  });
}

test("typing preserves an active Save As error and getSaveErrorRecovery reflects recovery state", async () => {
  await installDom();
  const operations = mockPendingSaveAsTransactions();
  const rendered = renderUseEditor();

  try {
    enterEditMode(rendered, "Original");
    updateBuffer(rendered, "Edited words");
    const failedSave = startSave(rendered, "/tmp/read-only.md");
    await rejectSave(operations.writes[0], failedSave, {
      category: "readOnly",
      operation: "saveDocument",
      message: "This file is read-only and was not changed.",
      detail: "EACCES",
    });

    assert.equal(rendered.api().saveErrorRecovery, "save-as");
    assert.equal(rendered.api().getSaveErrorRecovery(), "save-as");

    updateBuffer(rendered, "Edited words plus more typing");
    assert.equal(rendered.api().saveError, "This file is read-only and was not changed.");
    assert.equal(rendered.api().saveErrorRecovery, "save-as");
    assert.equal(rendered.api().getSaveErrorRecovery(), "save-as");

    flushSync(() => rendered.api().dismissSaveError());
    assert.equal(rendered.api().saveError, null);
    assert.equal(rendered.api().saveErrorRecovery, null);
    assert.equal(rendered.api().getSaveErrorRecovery(), null);
  } finally {
    rendered.cleanup();
  }
});
