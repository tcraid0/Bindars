const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderComponent, pressKey } = require('./_helpers/component-view.cjs');
const { SearchBar } = require('../.tmp/workspace-tests/src/components/SearchBar.js');

for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
  test(`SearchBar IME ${Object.keys(composition)[0]} preserves visibility and the current match`, () => {
    let currentIndex = 1, closed = false;
    function Search() {
      const [index, setIndex] = React.useState(currentIndex);
      const [visible, setVisible] = React.useState(true);
      return React.createElement(SearchBar, {
        visible, query: 'word', matchCount: 3, currentIndex: index,
        onQueryChange() {},
        onNext() { currentIndex++; setIndex(currentIndex); },
        onPrevious() { currentIndex--; setIndex(currentIndex); },
        onClose() { closed = true; setVisible(false); },
      });
    }
    const view = renderComponent(Search);
    try {
      for (const [key, shiftKey] of [['Enter', false], ['Enter', true], ['Escape', false]]) {
        assert.equal(pressKey(key, { ...composition, shiftKey }).defaultPrevented, false);
        assert.equal(currentIndex, 1);
        assert.equal(closed, false);
        assert.match(view.host.textContent, /2 of 3/);
        assert.equal(view.host.querySelector('input').value, 'word');
      }
      assert.equal(pressKey('Enter').defaultPrevented, true);
      assert.match(view.host.textContent, /3 of 3/);
      assert.equal(pressKey('Enter', { shiftKey: true }).defaultPrevented, true);
      assert.match(view.host.textContent, /2 of 3/);
      assert.equal(pressKey('Escape').defaultPrevented, true);
      assert.equal(closed, true);
      assert.ok(!view.host.querySelector('input'));
    } finally { view.cleanup(); }
  });
}

test('Find keeps its opening animation on the same shell through typing and match updates', () => {
  const view = renderComponent(SearchBar, { visible: true, query: '', matchCount: 0, currentIndex: -1, onQueryChange() {} });
  try {
    const bar = view.host.querySelector('.search-bar');
    const input = bar.querySelector('input');
    assert.ok(!bar.style.animation, 'the shared CSS expansion is the only entrance');
    view.render({ query: 'word', matchCount: 3, currentIndex: 0 });
    assert.ok(view.host.querySelector('.search-bar') === bar);
    assert.ok(document.activeElement === input);
    view.render({ visible: false });
    assert.ok(!bar.isConnected);
    view.render({ visible: true });
    assert.ok(view.host.querySelector('.search-bar') !== bar);
  } finally { view.cleanup(); }
});
