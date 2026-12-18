const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { flushSync } = require("./_helpers/react.cjs");
const { createRoot } = require("react-dom/client");
const { undo } = require("@codemirror/commands");
const { installDom } = require("./_helpers/dom.cjs");
const { findEditorView, replaceEditorDocument } = require("./_helpers/codemirror.cjs");

const baseSettings = {
  contentWidth: 65,
  fontSize: 18,
  lineHeight: 1.6,
  fontFamily: "newsreader",
};

const changedSettings = {
  ...baseSettings,
  contentWidth: 80,
  fontSize: 24,
  lineHeight: 2,
  fontFamily: "opendyslexic",
};

test("MarkdownEditor applies reader typography without replacing its live editing session", async () => {
  await installDom();
  const { MarkdownEditor } = require(
    "../.tmp/workspace-tests/src/components/MarkdownEditor.js"
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let dismissCount = 0;
  let saveAsCount = 0;
  const editorRef = React.createRef();
  const publications = [];

  function render(saveError, settings = baseSettings, canSaveAsAfterError = false) {
    flushSync(() => {
      root.render(React.createElement(MarkdownEditor, {
        buffer: "Draft",
        fileType: "markdown",
        markdownFormattingEnabled: true,
        settings,
        saveError,
        canSaveAsAfterError,
        ref: editorRef,
        onBufferChange(content) {
          publications.push(content);
          return true;
        },
        onSaveAsAfterError() { saveAsCount += 1; },
        onDismissSaveError() { dismissCount += 1; },
      }));
    });
  }

  try {
    render(null);
    const view = findEditorView(host);
    const shell = host.firstElementChild;

    assert.equal(shell.style.maxWidth, "calc(36.855em - 2 * var(--page-gap, 0px))");
    assert.equal(shell.style.fontSize, "18px");
    assert.equal(shell.style.lineHeight, "1.6");
    assert.equal(shell.style.fontFamily, "var(--font-reading-newsreader)");
    assert.equal(shell.style.margin, "0px auto");
    assert.equal(shell.style.paddingBlock, "48px 80px");
    assert.equal(shell.style.paddingInline, "calc(24px - var(--page-gap, 0px))");

    replaceEditorDocument(view, "Draft changed");
    view.dispatch({ selection: { anchor: 5 } });
    view.focus();

    render("Disk full", changedSettings);
    assert.ok(findEditorView(host) === view);
    assert.equal(view.state.doc.toString(), "Draft changed");
    assert.equal(view.state.selection.main.head, 5);
    assert.ok(document.activeElement === view.contentDOM);
    assert.equal(view.contentDOM.getAttribute("contenteditable"), "true");
    assert.match(host.textContent, /Disk full/);

    assert.equal(shell.style.maxWidth, "calc(45.36em - 2 * var(--page-gap, 0px))");
    assert.equal(shell.style.fontSize, "24px");
    assert.equal(shell.style.lineHeight, "2");
    assert.equal(shell.style.fontFamily, "var(--font-reading-opendyslexic)");
    assert.equal(publications.length, 0, "rerendering must not publish pending typing");
    assert.equal(editorRef.current.flushPendingChanges(), true);
    assert.deepEqual(publications, ["Draft changed"]);

    const alert = host.querySelector('[role="alert"]');
    assert.ok(alert.classList.contains("font-ui"));

    assert.equal(undo(view), true);
    assert.equal(view.state.doc.toString(), "Draft");

    const dismissButton = host.querySelector('button[aria-label="Dismiss error"]');
    flushSync(() => dismissButton.click());
    assert.equal(dismissCount, 1);

    render("This file is read-only.", changedSettings, true);
    const saveAsButton = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent.trim() === "Save As…");
    assert.ok(saveAsButton);
    flushSync(() => saveAsButton.click());
    assert.equal(saveAsCount, 1);

    render(null, changedSettings);
    assert.ok(findEditorView(host) === view);
    assert.ok(!host.querySelector('[role="alert"]'));
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});

test("MarkdownEditor keeps save errors and recovery notices inside a sticky region and syncs heights", async () => {
  await installDom();
  const fs = require("node:fs");
  const path = require("node:path");
  const css = fs.readFileSync(path.join(__dirname, "../src/app.css"), "utf8");
  assert.match(css, /\.editor-save-notices\s*\{[^}]*position:\s*sticky;/);
  assert.match(css, /\.markdown-formatting-bar\s*\{[^}]*var\(--editor-notices-height/);
  assert.match(css, /\.markdown-editor-surface \.cm-panels-top\s*\{[^}]*var\(--editor-notices-height/);

  const { MarkdownEditor } = require(
    "../.tmp/workspace-tests/src/components/MarkdownEditor.js",
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let saveAsClicks = 0;

  try {
    for (const fileType of ["markdown", "fountain"]) {
      flushSync(() => {
        root.render(React.createElement(MarkdownEditor, {
          key: fileType,
          buffer: "Long document",
          fileType,
          markdownFormattingEnabled: true,
          settings: baseSettings,
          saveError: "This file is read-only and was not changed.",
          canSaveAsAfterError: true,
          recoveryPath: "/tmp/Bindars recovered.md",
          onBufferChange() { return true; },
          onSaveAsAfterError() { saveAsClicks += 1; },
          onDismissSaveError() {},
        }));
      });

      const surface = host.firstElementChild;
      const notices = surface.querySelector(".editor-save-notices");
      assert.ok(notices, `${fileType}: notices wrapper exists`);
      assert.ok(notices.querySelector('[role="alert"]'), `${fileType}: alert is inside sticky notices`);
      assert.ok(notices.querySelector('[role="status"]'), `${fileType}: recovery status is inside sticky notices`);
      assert.equal(surface.style.getPropertyValue("--editor-notices-height"), `${notices.offsetHeight}px`);
      assert.equal(
        surface.style.getPropertyValue("--markdown-toolbar-height"),
        fileType === "markdown" ? `${surface.querySelector(".markdown-formatting-bar").offsetHeight}px` : "0px",
      );
      const saveAsButtons = Array.from(notices.querySelectorAll("button"))
        .filter((button) => button.textContent.trim() === "Save As…");
      assert.equal(saveAsButtons.length, 2, `${fileType}: both notices offer Save As…`);
      flushSync(() => saveAsButtons[1].click());
    }
    assert.equal(saveAsClicks, 2);
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});
