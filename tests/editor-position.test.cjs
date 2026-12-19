const test = require("node:test");
const assert = require("node:assert/strict");
const { installDom } = require("./_helpers/dom.cjs");

const {
  captureReaderAnchor,
  editorEntryOffset,
  findFragmentElement,
  findHeadingElement,
  findSourceElement,
  restoreReaderAnchor,
} = require("../.tmp/workspace-tests/src/lib/editor-position.js");
const {
  countLogicalLines,
  offsetAtSourcePoint,
  sourcePointAtOffset,
} = require("../.tmp/workspace-tests/src/lib/source-lines.js");

function setRect(element, top, bottom, width = 100) {
  element.getBoundingClientRect = () => ({
    x: 0, y: top, top, bottom, left: 0, right: width,
    width, height: bottom - top, toJSON() {},
  });
}

test("fragment lookup is root-scoped, generic, and safe for selector punctuation", async () => {
  await installDom();
  const outside = document.createElement("div");
  outside.id = "user-content-fn:1";
  const root = document.createElement("article");
  root.innerHTML = [
    '<h2 id="café">Café</h2>',
    '<li id="user-content-fn:1">Footnote</li>',
    '<p id="duplicate">First duplicate</p>',
    '<h2 id="duplicate">Second duplicate</h2>',
  ].join("");
  document.body.append(outside, root);

  assert.equal(findFragmentElement(root, "café")?.textContent, "Café");
  assert.equal(findFragmentElement(root, "user-content-fn:1")?.textContent, "Footnote");
  assert.ok(!findHeadingElement(root, "user-content-fn:1"));
  assert.ok(findFragmentElement(root, outside.id) === root.querySelector("li"));
  assert.equal(findFragmentElement(root, "duplicate")?.textContent, "First duplicate");
  assert.ok(!findFragmentElement(root, ""));
});

test("fragment lookup prefers literal IDs before decoding a heading link once", async () => {
  await installDom();
  const root = document.createElement("article");
  root.innerHTML = '<p id="user-content-fn-%61">Percent</p><p id="user-content-fn-a">A</p>'
    + '<p id="user-content-fn-caf%C3%A9">Note</p><h2 id="café">Heading</h2>'
    + '<p id="bad%ZZ">Malformed</p>';
  for (const [fragment, text] of [
    ["user-content-fn-%61", "Percent"], ["user-content-fn-a", "A"],
    ["user-content-fn-caf%C3%A9", "Note"], ["user-content-fn-caf%c3%a9", "Note"],
    ["user-content-fn-café", "Note"], ["caf%C3%A9", "Heading"],
    ["café", "Heading"], ["bad%ZZ", "Malformed"],
  ]) assert.equal(findFragmentElement(root, fragment)?.textContent, text);
  assert.equal(findFragmentElement(root, "caf%25C3%25A9"), null, "do not decode twice");
});

test("logical source points share LF, CRLF, CR, and mixed-ending semantics", () => {
  for (const content of [
    "one\ntwo\nthree",
    "one\r\ntwo\r\nthree",
    "one\rtwo\rthree",
    "one\r\ntwo\rthree\nfour",
  ]) {
    const targetOffset = content.indexOf("two") + 2;
    const point = sourcePointAtOffset(content, targetOffset);
    assert.deepEqual(point, { line: 2, column: 3 });
    assert.equal(offsetAtSourcePoint(content, point), targetOffset);
    assert.equal(countLogicalLines(content), content.split(/\r\n|\r|\n/).length);
  }
});

/** A Markdown root of source blocks under a 400-px main at screen top 50, scrolled to 500. */
async function markdownAnchorFixture(blocks) {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.innerHTML = blocks.map(([tag, id, line, column]) => (
    `<${tag} id="${id}" data-bindars-source-line="${line}" data-bindars-source-column="${column}">${id}</${tag}>`
  )).join("");
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  Object.defineProperties(scrollRoot, {
    scrollTop: { value: 500, writable: true },
    clientHeight: { value: 400 },
    scrollHeight: { value: 2000 },
  });
  setRect(scrollRoot, 50, 450);
  for (const [, id, , , top, bottom] of blocks) setRect(root.querySelector(`#${id}`), 50 + top, 50 + bottom);
  return { root, scrollRoot };
}

test("Markdown reader anchors take the first block clear of the bar, not the section heading", async () => {
  // The heading's section continues on screen, but the heading itself is off screen or would sit
  // under Edit's bar. The old heading-first rule chose it, and Edit lost the paragraph being read.
  for (const headingTop of [-450, 30]) {
    const { root, scrollRoot } = await markdownAnchorFixture([
      ["h2", "section", 2, 4, headingTop, headingTop + 30],
      ["p", "reading", 6, 1, 150, 220],
    ]);
    assert.deepEqual(captureReaderAnchor(root, scrollRoot, "section", "ignored"), {
      source: { line: 6, column: 1 },
      viewportOffsetPx: 150,
    });
  }
});

test("Markdown reader anchors keep a heading that Contents scrolled to the top", async () => {
  const { root, scrollRoot } = await markdownAnchorFixture([
    ["p", "before", 2, 1, -80, 40],
    ["h2", "section", 6, 4, 71.6, 101.6],
    ["p", "after", 8, 1, 120, 200],
  ]);
  assert.deepEqual(captureReaderAnchor(root, scrollRoot, "section", "ignored"), {
    source: { line: 6, column: 4 },
    viewportOffsetPx: 71.6,
  });
});

test("a quote and its first paragraph share a stamp, and an untouched trip returns exactly", async () => {
  // The quote starts inside the bar's band and its padded paragraph just below it. The restore
  // finds the quote, so the anchor must carry the quote's height, not the paragraph's.
  const { root, scrollRoot } = await markdownAnchorFixture([
    ["blockquote", "quote", 4, 3, 62, 300],
    ["p", "quoted", 4, 3, 72, 290],
  ]);
  const anchor = captureReaderAnchor(root, scrollRoot, null, "ignored");
  assert.deepEqual(anchor, { source: { line: 4, column: 3 }, viewportOffsetPx: 62 });
  assert.equal(restoreReaderAnchor(root, scrollRoot, anchor.source, anchor.viewportOffsetPx), true);
  assert.equal(scrollRoot.scrollTop, 500);
});

test("Markdown reader anchors hold a block taller than the screen", async () => {
  const { root, scrollRoot } = await markdownAnchorFixture([
    ["p", "tall", 2, 1, -300, 900],
    ["p", "below", 9, 1, 900, 950],
  ]);
  assert.deepEqual(captureReaderAnchor(root, scrollRoot, null, "ignored"), {
    source: { line: 2, column: 1 },
    viewportOffsetPx: -300,
  });
});

test("Edit places the reader's anchor at its screen height, below the stuck bar", () => {
  assert.equal(editorEntryOffset(250, 54, 58), 196);
  // The hint strip above Read's main is gone in Edit: the same screen height is 63 further down main.
  assert.equal(editorEntryOffset(250, 54 - 63, 58), 259);
  assert.equal(editorEntryOffset(114, 54, 114), 114, "Focus mode: a block under the bar is lowered to it");
  assert.equal(editorEntryOffset(80, 54, 94), 94, "a wrapped bar is the floor");
  assert.equal(editorEntryOffset(-246, 54, 58), -300, "a block that began above the screen is not lifted");
});

test("Markdown reader anchors use the first block starting inside the bar's band when none starts below it", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.innerHTML = [
    '<h2 id="first" data-bindars-source-line="2" data-bindars-source-column="4">First</h2>',
    '<p data-bindars-source-line="4" data-bindars-source-column="1">Words</p>',
    '<h2 id="second" data-bindars-source-line="20" data-bindars-source-column="4">Second</h2>',
  ].join("");
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  Object.defineProperties(scrollRoot, {
    scrollTop: { value: 500, writable: true },
    clientHeight: { value: 400 },
    scrollHeight: { value: 1200 },
  });
  setRect(scrollRoot, 50, 450);
  setRect(root.querySelector("#first"), -450, -420);
  setRect(root.querySelector("p"), -350, -300);
  setRect(root.querySelector("#second"), 80, 110);

  assert.deepEqual(captureReaderAnchor(root, scrollRoot, "first", "ignored"), {
    source: { line: 20, column: 4 },
    viewportOffsetPx: 30,
  });
});

test("reader anchor uses a deterministic visible-text fallback when metadata is absent", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.innerHTML = "<p>Repeated words</p>";
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  setRect(scrollRoot, 0, 500);
  setRect(root.querySelector("p"), 120, 150);

  assert.deepEqual(
    captureReaderAnchor(root, scrollRoot, null, "Before\r\nRepeated words\rAgain Repeated words"),
    { source: { line: 2, column: 1 }, viewportOffsetPx: 120 },
  );
});

test("visible-text fallback resolves the visible repeated occurrence", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.innerHTML = "<p>Repeated words</p><p>Repeated words</p>";
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  setRect(scrollRoot, 0, 500);
  setRect(root.querySelectorAll("p")[0], -100, -70);
  setRect(root.querySelectorAll("p")[1], 120, 150);

  assert.deepEqual(
    captureReaderAnchor(root, scrollRoot, null, "Repeated words\r\n\r\nRepeated words"),
    { source: { line: 3, column: 1 }, viewportOffsetPx: 120 },
  );
});

test("visible-text occurrence matching is bounded by neighboring source markers", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.className = "fountain-body";
  root.innerHTML = [
    "<p>Repeated words</p>",
    '<h3 data-bindars-source-line="3" data-bindars-source-column="1">INT. ROOM - DAY</h3>',
    "<p>Repeated words</p>",
  ].join("");
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  setRect(scrollRoot, 0, 500);
  setRect(root.querySelectorAll("p")[0], -100, -70);
  setRect(root.querySelector("h3"), -50, -20);
  setRect(root.querySelectorAll("p")[1], 120, 150);

  assert.deepEqual(
    captureReaderAnchor(
      root,
      scrollRoot,
      null,
      "Repeated words\n\nINT. ROOM - DAY\n\nRepeated words",
    ),
    { source: { line: 5, column: 1 }, viewportOffsetPx: 120 },
  );
});

test("visible-text fallback rejects text fragments embedded in larger source words", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.className = "fountain-body";
  root.innerHTML = "<p>He</p>";
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  setRect(scrollRoot, 0, 500);
  setRect(root.querySelector("p"), 120, 150);

  assert.equal(captureReaderAnchor(root, scrollRoot, null, "Hello there"), null);
});

test("visible-text fallback matches a whole formatted block or fails safely", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.className = "fountain-body";
  root.innerHTML = "<p><span>He </span><em>waits</em></p>";
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  setRect(scrollRoot, 0, 500);
  setRect(root.querySelector("p"), 120, 150);

  assert.equal(
    captureReaderAnchor(root, scrollRoot, null, "Hello before\n\nHe *waits*"),
    null,
  );
});

test("Fountain pre-scene text wins when the first scene is below the active threshold", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.className = "fountain-body";
  root.innerHTML = [
    "<p>Opening action</p>",
    '<h3 id="int-office" data-bindars-source-line="3" data-bindars-source-column="1">INT. OFFICE - DAY</h3>',
  ].join("");
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  Object.defineProperties(scrollRoot, {
    scrollTop: { value: 0, writable: true },
    clientHeight: { value: 400 },
    scrollHeight: { value: 900 },
  });
  setRect(scrollRoot, 0, 400);
  setRect(root.querySelector("p"), 20, 50);
  setRect(root.querySelector("h3"), 200, 230);

  assert.deepEqual(
    captureReaderAnchor(root, scrollRoot, "int-office", "Opening action\n\nINT. OFFICE - DAY"),
    { source: { line: 1, column: 1 }, viewportOffsetPx: 20 },
  );
});

test("reader restoration chooses the nearest preceding source block and restores its viewport offset directly", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.innerHTML = [
    '<p id="one" data-bindars-source-line="3" data-bindars-source-column="1">One</p>',
    '<p id="two" data-bindars-source-line="8" data-bindars-source-column="1">Two</p>',
  ].join("");
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  Object.defineProperties(scrollRoot, {
    scrollTop: { value: 300, writable: true },
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
  });
  setRect(scrollRoot, 50, 250);
  setRect(root.querySelector("#two"), 200, 230);

  assert.equal(findSourceElement(root, { line: 9, column: 5 }).id, "two");
  assert.equal(restoreReaderAnchor(root, scrollRoot, { line: 9, column: 5 }, 40), true);
  assert.equal(scrollRoot.scrollTop, 410);
  assert.match(root.querySelector("#two").outerHTML, /data-bindars-source-line="8"/);
});

test("reader restoration uses the editor's height only for a block starting on the target line", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.innerHTML = [
    '<p id="one" data-bindars-source-line="3" data-bindars-source-column="1">One</p>',
    '<pre id="code" data-bindars-source-line="8" data-bindars-source-column="1">Code</pre>',
  ].join("");
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  Object.defineProperties(scrollRoot, {
    scrollTop: { value: 300, writable: true },
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
  });
  setRect(scrollRoot, 50, 250);
  setRect(root.querySelector("#code"), 200, 400);

  // The code block starts on line 8: its top goes to the editor's height.
  assert.equal(restoreReaderAnchor(root, scrollRoot, { line: 8, column: 1 }, 0, 120), true);
  assert.equal(scrollRoot.scrollTop, 450 - 120);
  // Line 10 is inside it: the block keeps today's top-edge placement.
  scrollRoot.scrollTop = 300;
  assert.equal(restoreReaderAnchor(root, scrollRoot, { line: 10, column: 1 }, 0, 120), true);
  assert.equal(scrollRoot.scrollTop, 450);
});

test("reader restoration keeps a line-start editor target on that line's rendered block", async () => {
  await installDom();
  const root = document.createElement("article");
  root.innerHTML = [
    '<p id="previous" data-bindars-source-line="3" data-bindars-source-column="1">Previous</p>',
    '<h2 id="heading" data-bindars-source-line="5" data-bindars-source-column="4">Heading</h2>',
  ].join("");

  assert.equal(findSourceElement(root, { line: 5, column: 1 }).id, "heading");
});

test("reader restoration prefers a same-line preceding node over a following node", async () => {
  await installDom();
  const root = document.createElement("article");
  root.innerHTML = [
    '<span id="before" data-bindars-source-line="5" data-bindars-source-column="2">Before</span>',
    '<span id="after" data-bindars-source-line="5" data-bindars-source-column="10">After</span>',
  ].join("");

  assert.equal(findSourceElement(root, { line: 5, column: 6 }).id, "before");
});

test("Fountain reader anchors preserve repeated lines in a long scene and return accurately", async () => {
  await installDom();
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { parseFountain } = require("../.tmp/workspace-tests/src/lib/fountain.js");
  const { FountainRenderer } = require("../.tmp/workspace-tests/src/components/FountainRenderer.js");

  const lines = [
    "Author: Jane Doe",
    "Title: Long Scene",
    "",
    "INT. CORRIDOR - NIGHT",
    "",
  ];
  for (let i = 0; i < 30; i += 1) {
    lines.push("ALICE", "(quietly)", "Wait.", "");
  }
  const source = lines.join("\n");
  const html = renderToStaticMarkup(React.createElement(FountainRenderer, {
    parsed: parseFountain(source),
    settings: { fontSize: 18, contentWidth: 72, lineHeight: 1.6, fontFamily: "newsreader", paragraphSpacing: "comfortable" },
    contentRef: React.createRef(),
  }));

  const scrollRoot = document.createElement("main");
  scrollRoot.innerHTML = html;
  const root = scrollRoot.querySelector("article.fountain-body");
  document.body.appendChild(scrollRoot);
  Object.defineProperties(scrollRoot, {
    scrollTop: { value: 2400, writable: true },
    clientHeight: { value: 400 },
    scrollHeight: { value: 5000 },
  });
  setRect(scrollRoot, 50, 450);

  // Lay out every rendered block vertically so the scene heading is far above the viewport
  // and the 20th repeated "Wait." dialogue line sits at viewport offset 32 px.
  const blocks = Array.from(root.querySelectorAll("h1, h3, p, hr"));
  const dialogues = Array.from(root.querySelectorAll("p.fountain-dialogue"));
  assert.equal(dialogues.length, 30);
  const targetDialogue = dialogues[19];
  const targetIndex = blocks.indexOf(targetDialogue);
  blocks.forEach((block, index) => {
    const top = 50 + 32 + (index - targetIndex) * 40;
    setRect(block, top, top + 30);
  });

  const expectedLine = Number(targetDialogue.dataset.bindarsSourceLine);
  assert.ok(expectedLine > 50, `expected deep line in long scene, got ${expectedLine}`);

  const anchor = captureReaderAnchor(root, scrollRoot, "int-corridor-night", source);
  assert.deepEqual(anchor, {
    source: { line: expectedLine, column: 1 },
    viewportOffsetPx: 32,
  });

  // Untouched return lands on the exact same repeated dialogue block and scrollTop.
  assert.equal(restoreReaderAnchor(root, scrollRoot, anchor.source, anchor.viewportOffsetPx), true);
  assert.equal(scrollRoot.scrollTop, 2400);

  // Moved return on a block's starting line restores its screen height.
  assert.equal(restoreReaderAnchor(root, scrollRoot, { line: expectedLine, column: 1 }, 0, 120), true);
  assert.equal(scrollRoot.scrollTop, 2400 + 32 - 120);

  // Title page entries keep their original source lines even when reordered in Read.
  const titleEl = root.querySelector("h1.fountain-title");
  const authorEl = root.querySelector("p.fountain-author");
  assert.equal(titleEl.dataset.bindarsSourceLine, "2");
  assert.equal(authorEl.dataset.bindarsSourceLine, "1");
  assert.equal(findSourceElement(root, { line: 1, column: 1 }), authorEl);
  assert.equal(findSourceElement(root, { line: 2, column: 1 }), titleEl);

  blocks.forEach((block, index) => {
    const top = 50 + 18 + index * 40;
    setRect(block, top, top + 30);
  });
  scrollRoot.scrollTop = 0;
  assert.deepEqual(captureReaderAnchor(root, scrollRoot, null, source), {
    source: { line: 2, column: 1 },
    viewportOffsetPx: 18,
  });
});

test("Fountain reader anchor falls back to current scene heading when visible blocks are unstamped and unmatchable", async () => {
  await installDom();
  const scrollRoot = document.createElement("main");
  const root = document.createElement("article");
  root.className = "fountain-body";
  root.innerHTML = [
    '<h3 id="int-room" data-bindars-source-line="1" data-bindars-source-column="1">INT. ROOM - DAY</h3>',
    "<p><span>He </span><em>waits</em></p>",
  ].join("");
  scrollRoot.appendChild(root);
  document.body.appendChild(scrollRoot);
  Object.defineProperties(scrollRoot, {
    scrollTop: { value: 600, writable: true },
    clientHeight: { value: 400 },
    scrollHeight: { value: 1200 },
  });
  setRect(scrollRoot, 50, 450);
  setRect(root.querySelector("h3"), -500, -470);
  setRect(root.querySelector("p"), 120, 150);

  assert.deepEqual(
    captureReaderAnchor(root, scrollRoot, "int-room", "INT. ROOM - DAY\n\nHe *waits*"),
    { source: { line: 1, column: 1 }, viewportOffsetPx: -550 },
  );
});
