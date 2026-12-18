const test = require("node:test");
const assert = require("node:assert/strict");
const { installDom } = require("./_helpers/dom.cjs");
const { renderComponent } = require("./_helpers/component-view.cjs");
const { CodeBlock } = require("../.tmp/workspace-tests/src/components/CodeBlock.js");

test("code controls are excluded from document text selection", async () => {
  await installDom();
  const view = renderComponent(CodeBlock, {
    language: "js", rawText: "const answer = 42;", children: "const answer = 42;",
  });
  try {
    const button = view.host.querySelector('[aria-label="Copy code to clipboard"]');
    assert.ok(button.classList.contains("select-none"));
    assert.ok(view.host.querySelector(".code-lang-chip").classList.contains("select-none"));
    assert.equal(view.host.querySelector("code").textContent, "const answer = 42;");
  } finally { view.cleanup(); }
});

test("the copy check only appears after a successful clipboard write", async t => {
  await installDom();
  const { act } = require("react");
  const clipboard = require("../.tmp/workspace-tests/src/lib/clipboard.js");
  const write = Promise.withResolvers();
  const copy = t.mock.method(clipboard, "copyText", () => write.promise);
  const errors = [];
  const view = renderComponent(CodeBlock, { rawText: "code", children: "code", onCopyError: error => errors.push(error) });
  try {
    const button = view.host.querySelector(".code-copy-button");
    button.click();
    assert.ok(!button.querySelector(".copy-check"));
    await act(async () => write.resolve());
    assert.ok(button.querySelector(".copy-check"));
    assert.equal(button.textContent, "Copied");
    copy.mock.mockImplementation(async () => { throw new Error("blocked"); });
    await act(async () => button.click());
    assert.ok(!button.querySelector(".copy-check"));
    assert.equal(button.textContent, "Copy");
    assert.deepEqual(errors, [clipboard.COPY_FAILED_MESSAGE]);
  } finally { view.cleanup(); }
});
