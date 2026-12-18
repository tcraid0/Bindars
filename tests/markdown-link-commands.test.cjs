const test = require('node:test');
const assert = require('node:assert/strict');
const { EditorSelection, StateEffect } = require('@codemirror/state');
const { undo, redo, undoDepth } = require('@codemirror/commands');
const { beginLinkCommand, applyLinkCommand, cancelLinkCommand, applyEmphasisCommand, pasteLinkCommand } = require('../.tmp/workspace-tests/src/components/markdown-formatting-commands.js');
const { useSpec, withView } = require('./_helpers/markdown-command-view.cjs');
const { markdownArticle } = require('./_helpers/markdown-reader.cjs');
const context = { filePath: '/workspace/note.md', session: 1 };
function submit(view, input, owner = context) {
  const { intent, reason } = beginLinkCommand(view, owner); assert.ok(intent, reason);
  return applyLinkCommand(view, intent, input, owner);
}

test('link submission wraps or inserts a literal escaped label and destination through one history action', () => {
  useSpec('before [[label]] after', {}, view => {
    const { intent } = beginLinkCommand(view, context); assert.equal(intent.label, 'label');
    assert.equal(applyLinkCommand(view, intent, { label: 'label', destination: 'https://example.com/a(b)' }, context).applied, true);
    assert.equal(view.state.sliceDoc(), 'before [label](<https://example.com/a(b)>) after');
    assert.equal(view.state.sliceDoc(view.state.selection.main.head), ' after');
    assert.equal(undoDepth(view.state), 1); undo(view); assert.equal(view.state.sliceDoc(), 'before label after');
    redo(view); assert.equal(markdownArticle(view.state.sliceDoc()).querySelector('a').textContent, 'label');
  });
  useSpec('|', {}, view => {
    const label = 'a[b] *literal* _word_ ~strike~ `code` \\ <tag> &copy;';
    const destination = 'https://example.com/a(b) x<y>?a=1&copy;=2';
    const result = submit(view, { label, destination }); assert.equal(result.applied, true, result.reason);
    const article = markdownArticle(view.state.sliceDoc()); const link = article.querySelector('a');
    assert.equal(link.textContent, label);
    assert.equal(link.getAttribute('href'), 'https://example.com/a(b)%20x%3Cy%3E?a=1&copy;=2');
    assert.equal(article.querySelectorAll('em,strong,del,code').length, 0);
  });
});

test('link validation reuses the reader destination policy including relative Fountain and Markdown files', () => {
  for (const destination of ['HTTP://example.com', 'https://example.com', 'mailto:person@example.com?subject=a&body=b', '#heading', '../other.md#part', 'folder/my note.markdown', 'scene.fountain']) {
    useSpec('[[label]]', {}, view => {
      const result = submit(view, { label: 'label', destination }); assert.equal(result.applied, true, `${destination}: ${result.reason}`);
      assert.ok(markdownArticle(view.state.sliceDoc()).querySelector('a').getAttribute('href'));
    });
  }
  for (const destination of ['', ' ', 'https:', 'https://', 'mailto:', '#', 'javascript:alert(1)', 'data:text/plain,x', 'file:///a.md', '/a.md', '//host/a.md', 'C:\\a.md', '\\\\host\\a.md', '%2Fa.md', 'notes.pdf', 'a.md\nnext', 'a.md%0a', 'https://exa\tmple.com']) {
    useSpec('[[label]]', {}, view => {
      const before = view.state; const result = submit(view, { label: 'label', destination });
      assert.equal(result.applied, false, destination); assert.ok(result.reason); assert.equal(view.state, before);
    });
  }
  for (const label of ['', ' ', 'line\nbreak', 'x\0y']) useSpec('|', {}, view => {
    const before = view.state; assert.equal(submit(view, { label, destination: 'https://example.com' }).applied, false);
    assert.equal(view.state, before);
  });
  useSpec('|', {}, view => assert.equal(submit(view, { label: 'label', destination: 'other.md' }, { filePath: null, session: 1 }).applied, false));
});

test('unsupported inline/link/code/container contexts and generated image boundaries refuse atomically', () => {
  for (const source of ['[la|bel](https://example.com)', '![la|bel](a.png)', 'https://exa|mple.com', '**bo|ld**', '[[one\ntwo]]', '`co|de`', '---\nkey: val|ue\n---\n\nbody', '$$ma|th$$', '<div>\na|\n</div>']) {
    useSpec(source, {}, view => { const before = view.state; assert.equal(beginLinkCommand(view, context).intent, null, source); assert.equal(view.state, before); });
  }
  useSpec('!|', {}, view => {
    const before = view.state; const result = submit(view, { label: 'label', destination: 'https://example.com' });
    assert.equal(result.applied, false); assert.equal(view.state, before);
  });
});

for (const stale of ['document', 'selection', 'selection away and back', 'file', 'session', 'cancel']) test(`link intent refuses ${stale} and does not publish`, () => {
  useSpec('[[label]] after', {}, view => {
    const selection = view.state.selection; const { intent } = beginLinkCommand(view, context); let owner = context;
    if (stale === 'document') view.dispatch({ changes: { from: view.state.doc.length, insert: 'x' } });
    if (stale.startsWith('selection')) { view.dispatch({ selection: EditorSelection.cursor(0) }); if (stale.includes('back')) view.dispatch({ selection }); }
    if (stale === 'file') owner = { ...context, filePath: '/other.md' };
    if (stale === 'session') owner = { ...context, session: 2 };
    if (stale === 'cancel') { const before = view.state; assert.equal(cancelLinkCommand(view, intent, context), true); assert.equal(view.state, before); }
    const before = view.state;
    const result = applyLinkCommand(view, intent, { label: 'label', destination: 'https://example.com' }, owner);
    assert.equal(result.applied, false); assert.match(result.reason, /changed/); assert.equal(view.state, before);
  });
});

test('link Apply rechecks IME/read-only and keeps uniform CRLF offsets', () => {
  useSpec('[[label]]', {}, view => {
    const { intent } = beginLinkCommand(view, context); Object.defineProperty(view, 'composing', { value: true });
    const before = view.state; const result = applyLinkCommand(view, intent, { label: 'label', destination: '#x' }, context);
    assert.equal(result.applied, false); assert.match(result.reason, /Finish typing first/); assert.equal(view.state, before);
  });
  useSpec('label|', { readOnly: true }, view => assert.equal(beginLinkCommand(view, context).intent, null));
  withView('one\r\n\r\nlabel', EditorSelection.single(5, 10), { lineSeparator: '\r\n' }, view => {
    const result = submit(view, { label: 'new label', destination: '#x' }); assert.equal(result.applied, true, result.reason);
    assert.equal(view.state.sliceDoc(), 'one\r\n\r\n[new label](<#x>)');
  });
});

test('reader-only strike, escaped source and GFM email contexts refuse literal-label replacement', () => {
  for (const source of ['~fo|o~', '[[~foo~]]', '[[a\\*b]]', 'foo@exam|ple.com', 'http://host?que|ry']) {
    useSpec(source, {}, view => {
      const before = view.state; assert.equal(beginLinkCommand(view, context).intent, null, source); assert.equal(view.state, before);
    });
  }
});

test('an empty non-Markdown editor cannot capture a link intent', () => {
  useSpec('|', { markdown: false }, view => {
    assert.equal(beginLinkCommand(view, context).intent, null);
    assert.equal(view.state.sliceDoc(), '');
  });
});


test('command intent survives display-only state changes and still validates live source on Apply', () => {
  const {setMarkdownFormatting}=require('../.tmp/workspace-tests/src/components/markdown-decorations.js');
  useSpec('[[label]] after',{},view=>{
    const {intent}=beginLinkCommand(view,context),doc=view.state.doc,selection=view.state.selection;
    view.dispatch({effects:setMarkdownFormatting.of(false)});view.dispatch({effects:StateEffect.define().of(null)});
    assert.ok(view.state.doc === doc);assert.ok(view.state.selection === selection);
    assert.equal(applyLinkCommand(view,intent,{label:'label',destination:'#target'},context).applied,true);
    assert.equal(view.state.sliceDoc(),'[label](<#target>) after');assert.equal(undoDepth(view.state),1);
  });
});

test('an intent rejected for a different file or session stays retired when its owner returns', () => {
  for(const owner of [{...context,filePath:'/other.md'},{...context,session:2}]) useSpec('[[label]]',{},view=>{
    const {intent}=beginLinkCommand(view,context),input={label:'label',destination:'#target'};
    assert.equal(applyLinkCommand(view,intent,input,owner).applied,false);
    assert.equal(applyLinkCommand(view,intent,input,context).applied,false);assert.equal(view.state.sliceDoc(),'label');
  });
});

test('formatting after an accepted Link reuses its validated document with each line separator', t => {
  const { unified } = require('unified');
  const parse = t.mock.method(Object.getPrototypeOf(unified()), 'parse');
  for (const lineSeparator of ['\n', '\r\n', '\r']) {
    const lines = ['label', '', 'word', '', '$$x^2$$.'];
    withView(lines.join(lineSeparator), EditorSelection.single(0, 5), { lineSeparator }, view => {
      parse.mock.resetCalls();
      const linked = submit(view, { label: 'label', destination: '#target' });
      assert.equal(linked.applied, true, linked.reason);
      assert.equal(parse.mock.callCount(), 2, 'Link validates the baseline and candidate');
      const linkedSource = ['[label](<#target>)', ...lines.slice(1)].join(lineSeparator);
      assert.equal(view.state.sliceDoc(), linkedSource);
      assert.equal(undoDepth(view.state), 1);
      const word = view.state.doc.toString().indexOf('word');
      view.dispatch({ selection: EditorSelection.cursor(word + 2) });
      assert.equal(applyEmphasisCommand(view, 'bold').applied, true);
      assert.equal(parse.mock.callCount(), 3, 'only the emphasis candidate needs a new reader parse');
      assert.equal(view.state.sliceDoc(), linkedSource.replace('word', '**word**'));
      assert.equal(undoDepth(view.state), 2);
      assert.equal(undo(view), true);
      assert.equal(view.state.sliceDoc(), linkedSource);
      assert.equal(undo(view), true);
      assert.equal(view.state.sliceDoc(), lines.join(lineSeparator));
      assert.equal(redo(view), true);
      assert.equal(view.state.sliceDoc(), linkedSource);
      assert.equal(redo(view), true);
      assert.equal(view.state.sliceDoc(), linkedSource.replace('word', '**word**'));
    });
  }
});

test('ordinary typing after Link requires fresh authoritative reader validation', t => {
  const { unified } = require('unified');
  const parse = t.mock.method(Object.getPrototypeOf(unified()), 'parse');
  useSpec('[[label]]\n\nword\n\n$$x^2$$.', {}, view => {
    assert.equal(submit(view, { label: 'label', destination: '#target' }).applied, true);
    const word = view.state.doc.toString().indexOf('word');
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\nUnrelated typing.' },
      selection: EditorSelection.cursor(word + 2) });
    parse.mock.resetCalls();
    const before = view.state.sliceDoc();
    assert.equal(applyEmphasisCommand(view, 'bold').applied, true);
    assert.equal(parse.mock.callCount(), 2, 'the edited baseline and candidate are both validated');
    assert.equal(view.state.sliceDoc(), before.replace('word', '**word**'));
    assert.equal(undo(view), true);
    assert.equal(view.state.sliceDoc(), before);
  });
});

test('Link explains invalid text and addresses in plain English without an edit', () => {
  for (const [input, reason] of [
    [{label:'two\nlines',destination:'https://example.com'}, 'Enter the link text on one line.'],
    [{label:'label',destination:'notes.pdf'}, 'Start a web address with https://, or use one of the kinds listed above.'],
  ]) useSpec('|', {}, view => {
    const before = view.state;
    const result = submit(view, input);
    assert.equal(result.applied, false); assert.equal(result.reason, reason);
    assert.ok(view.state === before); assert.equal(undoDepth(view.state), 0);
  });
});

test('a web address typed without https:// is accepted only in shapes a file name does not take', () => {
  const href = (destination, owner = context) => useSpec('[[label]]', {}, view => {
    const result = submit(view, { label: 'label', destination }, owner);
    return result.applied ? markdownArticle(view.state.sliceDoc()).querySelector('a').getAttribute('href') : null;
  });
  for (const [destination, expected] of [
    ['example.com', 'https://example.com'],
    ['example.com/page', 'https://example.com/page'],
    [' Example.COM/Page ', 'https://Example.COM/Page'],
    ['example.org?x=1#top', 'https://example.org?x=1#top'],
    ['www.example.de', 'https://www.example.de'],
    ['example.de/pfad', 'https://example.de/pfad'],
    ['en.wikipedia.org/wiki/Markdown', 'https://en.wikipedia.org/wiki/Markdown'],
    ['example.com/a b', 'https://example.com/a%20b'],
  ]) {
    assert.equal(href(destination), expected, destination);
    // A web address needs no saved file to be valid.
    assert.equal(href(destination, { filePath: null, session: 1 }), expected, destination);
  }
  // A name that could be a file, and hosts that need the explicit form, are still refused.
  for (const destination of ['www.pdf', 'www.txt', 'www.example', 'notes.pdf', 'main.rs', 'example.de', 'example', 'a.b', 'localhost/page', '192.168.0.1/admin',
    'example.com:8080/x', 'user@example.com', 'example..com', '-bad.com', '.com', 'example.com\\path', 'example.com/%0a']) {
    assert.equal(href(destination), null, destination);
  }
  // A document's name keeps meaning a document, with or without a file to resolve it against.
  for (const destination of ['notes.md', 'example.com/readme.md', 'www.example.com/scene.fountain']) {
    assert.equal(href(destination), destination, destination);
    assert.equal(href(destination, { filePath: null, session: 1 }), null, destination);
  }
});

test('a web address pasted over selected plain words links them as one history action', () => {
  useSpec('before [[a*b label]] after', {}, view => {
    const selection = view.state.selection;
    assert.equal(pasteLinkCommand(view, ' https://example.com/a(b)?x=1&y=2\n'), true);
    assert.equal(view.state.sliceDoc(), 'before [a\\*b label](<https://example.com/a(b)?x=1&amp;y=2>) after');
    assert.equal(view.state.sliceDoc(view.state.selection.main.head), ' after');
    const link = markdownArticle(view.state.sliceDoc()).querySelector('a');
    assert.equal(link.textContent, 'a*b label');
    assert.equal(link.getAttribute('href'), 'https://example.com/a(b)?x=1&y=2');
    assert.equal(undoDepth(view.state), 1);
    undo(view);
    assert.equal(view.state.sliceDoc(), 'before a*b label after');
    assert.ok(view.state.selection.eq(selection));
    redo(view);
    assert.equal(markdownArticle(view.state.sliceDoc()).querySelectorAll('a').length, 1);
  });
  for (const [pasted, expected] of [['HTTP://example.com', 'http://example.com'], ['www.example.com/docs', 'https://www.example.com/docs']]) {
    useSpec('[[label]]', {}, view => {
      assert.equal(pasteLinkCommand(view, pasted), true, pasted);
      assert.equal(markdownArticle(view.state.sliceDoc()).querySelector('a').getAttribute('href'), expected);
    });
  }
  withView('one\r\n\r\nlabel', EditorSelection.single(5, 10), { lineSeparator: '\r\n' }, view => {
    assert.equal(pasteLinkCommand(view, 'https://example.com'), true);
    assert.equal(view.state.sliceDoc(), 'one\r\n\r\n[label](<https://example.com>)');
  });
});

test('any other paste, and a selection Link would refuse, is left to the ordinary paste', () => {
  const untouched = (spec, pasted, options = {}, prepare) => useSpec(spec, options, view => {
    prepare?.(view);
    const before = view.state;
    assert.equal(pasteLinkCommand(view, pasted), false, `${spec} <- ${pasted}`);
    assert.equal(view.state, before);
    assert.equal(undoDepth(view.state), 0);
  });
  // Not one web address.
  for (const pasted of ['www.pdf', 'www.txt', 'plain words', 'example.com', 'see https://example.com', 'https://example.com and more', 'https://example.com\nhttps://example.org',
    'https://', 'https://exa\tmple.com', 'javascript:alert(1)', 'mailto:person@example.com', 'file:///a.md', 'notes.md', '#heading', '']) {
    untouched('[[label]]', pasted);
  }
  // Nothing selected, or words Link does not take.
  for (const spec of ['label|', '[[one\ntwo]]', '`[[code]]`', '[la[[bel]]](https://example.org)', '**bo[[ld]]**', '[[a\\*b]]', '[[https://example.org]]',
    '---\nkey: [[value]]\n---\n\nbody', '[[  ]]']) {
    untouched(spec, 'https://example.com');
  }
  untouched('[[label]]', 'https://example.com', { readOnly: true });
  untouched('[[label]]', 'https://example.com', {}, view => Object.defineProperty(view, 'composing', { value: true }));
  untouched('[[label]] more', 'https://example.com', {}, view => view.dispatch({
    selection: EditorSelection.create([EditorSelection.range(0, 5), EditorSelection.range(6, 10)]) }));
});

test('Link asks for plain words when the selection crosses source lines', () => {
  useSpec('[[one\ntwo]]', {}, view => {
    const result = beginLinkCommand(view, context);
    assert.equal(result.intent, null);
    assert.equal(result.reason, 'Select plain words in one paragraph, not bold, italic or linked ones.');
    assert.equal(undoDepth(view.state), 0);
  });
});
