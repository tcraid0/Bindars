const test = require('node:test');
const assert = require('node:assert/strict');
const { EditorSelection } = require('@codemirror/state');
const { undo, redo, undoDepth } = require('@codemirror/commands');
const { executeFormattingCommand } = require('../.tmp/workspace-tests/src/components/markdown-formatting-commands.js');
const { useSpec, withView } = require('./_helpers/markdown-command-view.cjs');
const { markdownArticle } = require('./_helpers/markdown-reader.cjs');
const complete = view => executeFormattingCommand(view, 'toggleTask');

for (const prefix of ['- ', '+ ', '* ', '12. ', '12) ', '- parent\n  - ']) {
  for (const marker of ['[ ]', '[x]', '[X]']) {
    test(`completion swaps only the middle character: ${JSON.stringify(prefix)}${marker}`, () => {
      const source = prefix + marker + '  original task\n    child continuation\n\n- [X] neighbour';
      const from = prefix.length + 1;
      withView(source, EditorSelection.cursor(from), {}, view => {
        const selection = view.state.selection;
        assert.equal(complete(view).applied, true);
        const expected = source.slice(0, from) + (marker === '[ ]' ? 'x' : ' ') + source.slice(from + 1);
        assert.equal(view.state.sliceDoc(), expected);
        assert.equal(view.state.selection.main.head, selection.main.head);
        assert.equal(undoDepth(view.state), 1);
        assert.equal(undo(view), true); assert.equal(view.state.sliceDoc(), source);
        assert.equal(redo(view), true); assert.equal(view.state.sliceDoc(), expected);
      });
    });
  }
}
for (const separator of ['\n', '\r\n', '\r']) {
  for (const prefix of ['', '\uFEFF\n\n', '\uFEFF---\ntitle: Test\n---\n\n']) {
    test(`completion preserves ${JSON.stringify(separator)} and ${JSON.stringify(prefix)}`, () => {
      const source = (prefix + '- [ ] target\n  - [X] child\n- [ ] neighbour\n').replaceAll('\n', separator);
      // Positions inside CodeMirror use LF, irrespective of saved line endings.
      const normalized = source.replaceAll(separator, '\n');
      const at = normalized.indexOf('target');
      withView(source, EditorSelection.single(at + 6, at), { lineSeparator: separator }, view => {
        assert.equal(complete(view).applied, true);
        assert.equal(view.state.sliceDoc(), source.replace('[ ]', '[x]'));
        assert.deepEqual([view.state.selection.main.anchor, view.state.selection.main.head], [at + 6, at]);
        const article = markdownArticle(view.state.sliceDoc());
        assert.equal(article.querySelector('input').checked, true);
      });
    });
  }
}

test('completion is isolated between typing, including Undo and Redo of each step', () => {
  useSpec('- [ ] ta|sk', {}, view => {
    view.dispatch({ changes: { from: 10, insert: 'A' }, userEvent: 'input.type' });
    const typed = view.state.sliceDoc();
    assert.equal(complete(view).applied, true);
    const ticked = view.state.sliceDoc();
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'B' }, userEvent: 'input.type' });
    const final = view.state.sliceDoc();
    assert.equal(undoDepth(view.state), 3);
    for (const expected of [ticked, typed, '- [ ] task']) { assert.equal(undo(view), true); assert.equal(view.state.sliceDoc(), expected); }
    for (const expected of [typed, ticked, final]) { assert.equal(redo(view), true); assert.equal(view.state.sliceDoc(), expected); }
  });
});

function refuses(view, reason) {
  const before = view.state;
  const result = complete(view);
  assert.equal(result.applied, false); assert.match(result.reason, reason);
  assert.ok(view.state === before); assert.equal(undoDepth(view.state), 0);
}
for (const [source, reason] of [
  ['ordinary |words', /first line of a task/],
  ['- [ ] first\n  continuation|', /first line of a task/],
  ['[[- [ ] first\n- [x] second]]', /Select just one task/],
  ['---\n- [ ] meta|data\n---\nbody', /document details/],
  ['$$\n- [ ] ma|th\n$$', /math/],
  ['- [ ] task $$ma|th$$', /math/],
  ['```\n- [ ] co|de\n```', /code/],
  ['    - [ ] co|de', /code/],
  ['- [ ] task `co|de`', /code/],
  ['<div>\n- [ ] ht|ml\n</div>', /HTML/],
  ['- [ ] task <b|>html</b>', /HTML/],
]) test(`completion refuses ${JSON.stringify(source)}`, () => useSpec(source, {}, view => refuses(view, reason)));

test('completion refuses a table and an unparsed BOM-leading marker safely', () => {
  const source = '| task | value |\n| --- | --- |\n| - [ ] task | yes |';
  withView(source, EditorSelection.cursor(source.indexOf('task | yes')), {}, view => refuses(view, /table/));
  useSpec('\uFEFF- [ ] ta|sk', {}, view => refuses(view, /first line of a task/));
});

test('completion refuses composition, multiple selections, read-only, missing syntax and excessive complexity', t => {
  useSpec('- [ ] ta|sk', {}, view => { view.inputState.composing = 1; refuses(view, /Finish typing first/); view.inputState.composing = -1; });
  withView('- [ ] task', EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(8)]), {}, view => refuses(view, /one cursor/));
  useSpec('- [ ] ta|sk', { readOnly: true }, view => refuses(view, /cannot be edited/));
  useSpec('- [ ] ta|sk', { markdown: false }, view => refuses(view, /Still reading the document/));
  useSpec('- [ ] ta|sk\n\n' + 'a'.repeat(1048576), { parse: false }, view => refuses(view, /too large or complex/));
});

test('completion maps a reversed selection across the marker and Checklist retains its remove meaning', () => {
  withView('- [ ] task', EditorSelection.single(10, 0), {}, view => {
    assert.equal(complete(view).applied, true);
    assert.deepEqual([view.state.selection.main.anchor, view.state.selection.main.head], [10, 0]);
    assert.equal(executeFormattingCommand(view, 'checklist').applied, true);
    assert.equal(view.state.sliceDoc(), 'task');
  });
});

test('Enter after completing a task starts an open task for bullet and ordered lists', () => {
  const { continueMarkdownList } = require('../.tmp/workspace-tests/src/components/markdown-decorations.js');
  for (const prefix of ['- ', '1. ', '1) ']) {
    useSpec(prefix + '[ ] task|', {}, view => {
      assert.equal(complete(view).applied, true);
      assert.equal(continueMarkdownList(view), true);
      assert.equal(view.state.sliceDoc(), prefix + '[x] task\n' + (prefix === '- ' ? '- ' : '2' + prefix.slice(1)) + '[ ] ');
    });
  }
});

test('completion at a clicked position ignores and keeps the selection', () => {
  const source = '# Heading\n\n- [ ] task';
  withView(source, EditorSelection.single(8, 2), {}, view => {
    const selection = view.state.selection;
    assert.equal(executeFormattingCommand(view, 'toggleTask', source.indexOf('[ ]')).applied, true);
    assert.equal(view.state.sliceDoc(), source.replace('[ ]','[x]'));
    assert.ok(view.state.selection.eq(selection));
    assert.equal(undoDepth(view.state), 1);
  });
});

test('a line without a task gives the task reason, even on a heading or quote', () => {
  for (const spec of ['# Ti|tle', '> quo|te']) useSpec(spec, {}, view => refuses(view, /^Put the cursor on the first line of a task\.$/));
  useSpec('> - [ ] quo|ted', {}, view => refuses(view, /ordinary lines and lists/));
});

test('Styled tasks only draw on completion, never on hydration, typing or history', () => {
  useSpec('- [X] old\n  continuation\n  - [ ] child\n- [ ] ne|w', {}, view => {
    const checks = () => [...view.contentDOM.querySelectorAll('.cm-md-check')];
    const draws = () => view.contentDOM.querySelectorAll('.cm-md-draw').length;
    const completed = () => [...view.contentDOM.querySelectorAll('.cm-md-completed')].map(el => el.textContent).join('');
    assert.deepEqual(checks().map(el => el.textContent), ['X']);
    assert.match(completed(), /old.*continuation/);
    assert.doesNotMatch(completed(), /child|new/);
    assert.equal(draws(), 0);
    assert.equal(complete(view).applied, true);
    assert.equal(draws(), 1);
    assert.equal(checks()[1].textContent, 'x');
    assert.match(completed(), /new/);
    undo(view);
    assert.equal(draws(), 0);
    redo(view);
    assert.equal(draws(), 0);
    view.dispatch({ changes: { from: view.state.doc.length, insert: '!' }, userEvent: 'input.type' });
    assert.equal(draws(), 0);
    assert.equal(complete(view).applied, true);
    assert.equal(draws(), 0);
    assert.doesNotMatch(completed(), /new/);
  });
});

test('finishing or cancelling a check removes its animation without adding history', () => {
  for (const kind of ['animationend', 'animationcancel']) {
    useSpec('- [ ] ta|sk', {}, view => {
      assert.equal(complete(view).applied, true);
      const event = new window.Event(kind, { bubbles: true });
      Object.defineProperty(event, 'animationName', { value: 'drawTaskCheck' });
      view.contentDOM.querySelector('.cm-md-draw').dispatchEvent(event);
      assert.ok(!view.contentDOM.querySelector('.cm-md-draw'));
      assert.equal(view.state.sliceDoc(), '- [x] task');
      assert.equal(undoDepth(view.state), 1);
      undo(view);
      assert.equal(view.state.sliceDoc(), '- [ ] task');
    });
  }
});

test('a reduced-motion toggle cannot draw later when motion is enabled', () => {
  useSpec('- [ ] ta|sk', {}, view => {
    view.dom.classList.add('reduced-motion');
    assert.equal(complete(view).applied, true);
    view.dom.classList.remove('reduced-motion');
    assert.ok(view.contentDOM.querySelector('.cm-md-check'));
    assert.ok(!view.contentDOM.querySelector('.cm-md-draw'));
  });
});
