const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const { mockIPC, clearMocks } = require('@tauri-apps/api/mocks');
const storage = require('../.tmp/workspace-tests/src/lib/annotation-storage.js');
const { useAnnotations } = require('../.tmp/workspace-tests/src/hooks/useAnnotations.js');

const copy = (v) => structuredClone(v);
const empty = () => ({ highlights: [], bookmarks: [] });
const record = (note = 'original') => ({ highlights: [{ id: 'h', prefix: '', exact: 'quote', suffix: '', color: 'yellow', note, createdAt: 1, nearestHeadingId: null }], bookmarks: [] });
function deferred() { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; }
async function settle() { await act(async () => { await new Promise(setImmediate); }); }
async function mount(t, path = '/a.md', strict = false) {
  let api, renders = 0;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  function Probe({ path }) { api = useAnnotations(path); renders++; return null; }
  async function render(path) { await act(async () => root.render(strict ? React.createElement(React.StrictMode, null, React.createElement(Probe, { path })) : React.createElement(Probe, { path }))); }
  await render(path);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  return { api: () => api, renders: () => renders, render, change: async (f) => { await act(async () => f(api)); } };
}
function backingStore(t, initial = new Map([['/a.md', record()]])) {
  const disk = initial; const writes = [];
  t.mock.method(storage, 'loadAnnotations', async (path) => copy(disk.get(path) ?? null));
  t.mock.method(storage, 'saveAnnotations', async (path, data) => { writes.push({ path, data: copy(data) }); disk.set(path, copy(data)); });
  return { disk, writes };
}

test('CRUD uses stable IDs and persists notes, bookmarks and removals across reopen', async (t) => {
  const { disk, writes } = backingStore(t, new Map());
  const view = await mount(t, '/a.md', true);
  await view.change((api) => api.addHighlight({ exact: 'quote', prefix: '', suffix: '' }, 'green', null));
  const id = view.api().highlights[0].id;
  assert.equal(writes.length, 1, 'StrictMode must not duplicate the action');
  assert.equal(disk.get('/a.md').highlights[0].id, id);
  await view.change((api) => api.updateHighlight(id, { note: 'new note' }));
  await view.change((api) => api.toggleBookmark('heading', 'Heading'));
  await view.render('/b.md'); await view.render('/a.md');
  assert.equal(view.api().highlights[0].note, 'new note');
  await view.change((api) => api.removeBookmark(api.bookmarks[0].id));
  await view.change((api) => api.removeHighlight(id));
  await view.render('/b.md'); await view.render('/a.md');
  assert.deepEqual(view.api().highlights, []); assert.deepEqual(view.api().bookmarks, []);
});

test('highlight creation returns the accepted record ID before persistence succeeds', async (t) => {
  const { disk } = backingStore(t, new Map());
  const gate = deferred();
  t.mock.method(storage, 'saveAnnotations', async () => gate.promise);
  const view = await mount(t, '/a.md', true);
  let id;
  await view.change(api => { id = api.addHighlight({ exact: 'new quote', prefix: '', suffix: '' }, 'yellow', 'intro'); });
  assert.equal(typeof id, 'string');
  assert.equal(view.api().highlights[0].id, id);
  assert.equal(view.api().highlights[0].nearestHeadingId, 'intro');
  assert.equal(view.api().getMutationVersion(), 1);
  assert.equal(disk.has('/a.md'), false);
  await act(async () => gate.reject(new Error('disk full')));
  assert.equal(view.api().pendingRecords()['/a.md'].highlights[0].id, id);
  assert.ok(view.api().saveError);
  t.mock.method(storage, 'saveAnnotations', async (path, data) => disk.set(path, copy(data)));
  await view.change(api => api.retrySave());
  assert.equal(disk.get('/a.md').highlights[0].id, id);
  assert.deepEqual(view.api().pendingRecords(), {});
});

test('refused highlight creation returns no ID for missing paths, loading, failed loads and quit locks', async (t) => {
  const { writes } = backingStore(t, new Map());
  const read = deferred();
  t.mock.method(storage, 'loadAnnotations', () => read.promise);
  const view = await mount(t, null);
  const attempt = async () => {
    let id = 'not called';
    await view.change(api => { id = api.addHighlight({ exact: 'quote', prefix: '', suffix: '' }, 'yellow', null); });
    assert.equal(id, undefined);
    assert.equal(view.api().getMutationVersion(), 0);
  };
  await attempt();
  await view.render('/a.md');
  await attempt();
  await act(async () => read.reject(new Error('unavailable')));
  await attempt();
  t.mock.method(storage, 'loadAnnotations', async () => null);
  await view.change(api => api.retryLoad());
  view.api().setLocked(true);
  await attempt();
  assert.deepEqual(view.api().highlights, []);
  assert.equal(writes.length, 0);
});

test('blank highlight creation returns no ID and creates no pending work', async (t) => {
  const { writes } = backingStore(t, new Map());
  const view = await mount(t);
  let id;
  await view.change(api => { id = api.addHighlight({ exact: ' \n ', prefix: '', suffix: '' }, 'yellow', null); });
  assert.equal(id, undefined);
  assert.equal(writes.length, 0);
  assert.equal(view.api().getMutationVersion(), 0);
  assert.deepEqual(view.api().pendingRecords(), {});
});

test('A→B→A ignores both results and failures from the first A request', async (t) => {
  for (const fail of [false, true]) {
    const reads = [];
    t.mock.method(storage, 'loadAnnotations', () => { const d=deferred(); reads.push(d); return d.promise; });
    const view = await mount(t);
    await view.render('/b.md'); await view.render('/a.md');
    await act(async () => { if (fail) reads[0].reject(new Error('old failure')); else reads[0].resolve(record('obsolete')); });
    assert.equal(view.api().status, 'loading');
    await act(async () => reads[2].resolve(record('current')));
    assert.equal(view.api().highlights[0].note, 'current');
    await act(async () => reads[1].resolve(null));
  }
});

test('reopening during a pending write keeps the new note; a bookmark cannot erase it', async (t) => {
  const { disk } = backingStore(t); const gate = deferred(); let first = true;
  t.mock.method(storage, 'saveAnnotations', async (path, value) => { if (first) { first=false; await gate.promise; } disk.set(path, copy(value)); });
  const view = await mount(t);
  await view.change((api) => api.updateHighlight('h', { note: 'new' }));
  await view.render('/b.md'); await view.render('/a.md');
  assert.equal(view.api().highlights[0].note, 'new');
  await view.change((api) => api.toggleBookmark('intro', 'Intro'));
  await act(async () => gate.resolve()); await settle();
  assert.equal(disk.get('/a.md').highlights[0].note, 'new'); assert.equal(disk.get('/a.md').bookmarks.length, 1);
});

test('retry cannot overwrite a newer edit or resurrect a removed highlight', async (t) => {
  for (const remove of [false, true]) {
    const { disk } = backingStore(t); const gate = deferred(); let writes = 0;
    t.mock.method(storage, 'saveAnnotations', async (path, value) => {
      writes++;
      if (writes === 1) throw new Error('disk full');
      if (writes === 2) await gate.promise;
      disk.set(path, copy(value));
    });
    const view = await mount(t);
    await view.change((api) => api.updateHighlight('h', { note: 'old failed' }));
    assert.ok(view.api().saveError);
    await view.change((api) => remove ? api.removeHighlight('h') : api.updateHighlight('h', { note: 'latest' }));
    await view.change((api) => { api.retrySave(); api.retrySave(); });
    await act(async () => gate.resolve()); await settle();
    assert.equal(writes, 2);
    assert.deepEqual(disk.get('/a.md').highlights.map((h) => h.note), remove ? [] : ['latest']);
    assert.equal(view.api().saveError, null);
  }
});

test('failed changes on two documents remain independently recoverable', async (t) => {
  const { disk } = backingStore(t, new Map([['/a.md', record()], ['/b.md', record()]]));
  t.mock.method(storage, 'saveAnnotations', async () => { throw new Error('disk full'); });
  const view = await mount(t);
  await view.change((api) => api.updateHighlight('h', { note: 'A new' }));
  await view.render('/b.md'); await view.change((api) => api.updateHighlight('h', { note: 'B new' }));
  assert.deepEqual(Object.keys(view.api().pendingRecords()).sort(), ['/a.md','/b.md']);
  t.mock.method(storage, 'saveAnnotations', async (path,value) => { if(path==='/a.md') throw new Error('still failing'); disk.set(path,copy(value)); });
  await view.change((api) => api.retrySave()); await settle();
  assert.deepEqual(Object.keys(view.api().pendingRecords()), ['/a.md']);
  await view.render('/a.md'); assert.equal(view.api().highlights[0].note, 'A new');
  t.mock.method(storage, 'saveAnnotations', async (path,value) => disk.set(path,copy(value)));
  await view.change((api) => api.retrySave()); await settle();
  assert.deepEqual(view.api().pendingRecords(), {});
  assert.equal(disk.get('/a.md').highlights[0].note, 'A new');
  assert.equal(disk.get('/b.md').highlights[0].note, 'B new');
});

test('loading and failed loads never save an empty collection; retry can recover', async (t) => {
  const { writes } = backingStore(t); const read = deferred();
  t.mock.method(storage,'loadAnnotations',()=>read.promise);
  const view=await mount(t);
  await view.change((api)=>api.toggleBookmark('x','X'));
  await act(async()=>read.reject(new Error('unavailable')));
  await view.change((api)=>api.toggleBookmark('x','X'));
  assert.equal(writes.length,0); assert.equal(view.api().status,'error');
  t.mock.method(storage,'loadAnnotations',async()=>record());
  await view.change((api)=>api.retryLoad());
  assert.equal(view.api().status,'ready'); assert.equal(view.api().highlights[0].note,'original');
});

test('unknown fields and unreadable entries survive editing a valid note', async (t) => {
  const data=record(); data.future={keep:true}; data.highlights[0].future=42; data.highlights.push({id:'damaged',note:'do not lose'});
  const {disk}=backingStore(t,new Map([['/a.md',data]])); const view=await mount(t);
  assert.ok(view.api().dataWarning);
  await view.change((api)=>api.updateHighlight('h',{note:'edited'}));
  assert.equal(disk.get('/a.md').future.keep,true); assert.equal(disk.get('/a.md').highlights[0].future,42);
  assert.deepEqual(disk.get('/a.md').highlights[1],{id:'damaged',note:'do not lose'});
});

test('a stale note callback retains its originating document and quit lock prevents later mutations', async (t) => {
  const {disk}=backingStore(t,new Map([['/a.md',record()],['/b.md',record()]])); const view=await mount(t);
  const updateA=view.api().updateHighlight;
  await view.render('/b.md'); await act(async()=>updateA('h',{note:'A draft'}));
  assert.equal(disk.get('/a.md').highlights[0].note,'A draft'); assert.equal(disk.get('/b.md').highlights[0].note,'original');
  view.api().setLocked(true); await view.change((api)=>api.updateHighlight('h',{note:'blocked'}));
  assert.equal(view.api().highlights[0].note,'original'); view.api().setLocked(false);
});

test('record preparation failure leaves work retryable and other documents can save', async (t) => {
  const { disk } = backingStore(t);
  const records = require('../.tmp/workspace-tests/src/lib/annotation-record.js');
  const prepare = records.storedAnnotationRecord;
  let fail = true;
  t.mock.method(records, 'storedAnnotationRecord', (entry) => {
    if (fail) { fail = false; throw new Error('unexpected preparation failure'); }
    return prepare(entry);
  });
  const view = await mount(t);
  await view.change(api => api.updateHighlight('h', { note: 'preserve me' }));
  assert.equal(view.api().saving, false);
  assert.equal(view.api().canRetrySave, true);
  assert.ok(view.api().saveError);
  assert.equal(view.api().pendingRecords()['/a.md'].highlights[0].note, 'preserve me');
  await view.render('/b.md');
  await view.change(api => api.toggleBookmark('b', 'B'));
  assert.equal(disk.get('/b.md').bookmarks.length, 1);
  await view.change(api => api.retrySave());
  await view.api().waitForSaves();
  assert.equal(disk.get('/a.md').highlights[0].note, 'preserve me');
  assert.deepEqual(view.api().pendingRecords(), {});
});

test('record state reports empty only for a loaded, saved record without items', async (t) => {
  const { disk } = backingStore(t, new Map([['/a.md', record()], ['/unreadable.md', { highlights: [42], bookmarks: [] }]]));
  const read = deferred();
  t.mock.method(storage, 'loadAnnotations', () => read.promise);
  const view = await mount(t, '/empty.md');
  assert.equal(view.api().recordState('/never-opened.md'), 'unknown');
  assert.equal(view.api().recordState('/empty.md'), 'unknown', 'still loading');
  await act(async () => read.reject(new Error('unavailable')));
  assert.equal(view.api().recordState('/empty.md'), 'unknown', 'failed load');
  t.mock.method(storage, 'loadAnnotations', async (path) => copy(disk.get(path) ?? null));
  await view.change(api => api.retryLoad());
  assert.equal(view.api().recordState('/empty.md'), 'empty');
  await view.render('/unreadable.md');
  assert.equal(view.api().recordState('/unreadable.md'), 'annotated', 'retained unreadable items count');
  await view.render('/a.md');
  assert.equal(view.api().recordState('/a.md'), 'annotated');
  t.mock.method(storage, 'saveAnnotations', async () => { throw new Error('disk full'); });
  await view.change(api => api.removeHighlight('h'));
  assert.equal(view.api().recordState('/a.md'), 'unknown', 'an unsaved removal leaves the old notes on disk');
  t.mock.method(storage, 'saveAnnotations', async (path, data) => { disk.set(path, copy(data)); });
  await view.change(api => api.retrySave());
  assert.equal(view.api().recordState('/a.md'), 'empty');
});

test('a rejected completion callback does not poison the next save', async (t) => {
  const { disk } = backingStore(t);
  const useState = React.useState;
  let failRefresh = false;
  t.mock.method(React, 'useState', (...args) => {
    const [value, setValue] = useState(...args);
    return [value, update => {
      if (failRefresh && typeof update === 'function') {
        failRefresh = false;
        throw new Error('completion notification failed');
      }
      setValue(update);
    }];
  });
  let first = true;
  t.mock.method(storage, 'saveAnnotations', async (path, value) => {
    disk.set(path, copy(value));
    if (first) { first = false; failRefresh = true; }
  });
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args));
  const view = await mount(t);
  await view.change(api => api.updateHighlight('h', { note: 'first' }));
  await view.api().waitForSaves();
  assert.ok(errors.some(args => String(args[0]).includes('Save queue callback failed')));
  await view.change(api => api.updateHighlight('h', { note: 'latest' }));
  assert.equal(disk.get('/a.md').highlights[0].note, 'latest');
  assert.equal(view.api().saving, false);
  assert.deepEqual(view.api().pendingRecords(), {});
});

for (const [label, updates] of [
  ['empty update', {}],
  ['same note', { note: 'original' }],
  ['same color with omitted note', { color: 'yellow' }],
  ['both fields unchanged', { note: 'original', color: 'yellow' }],
]) {
  test(`R8 ${label} preserves identity without writes or notifications`, async (t) => {
    const { disk, writes } = backingStore(t);
    const view = await mount(t, '/a.md', true);
    const highlights = view.api().highlights;
    const renders = view.renders();
    await view.change(api => api.updateHighlight('h', updates));
    assert.equal(view.api().highlights, highlights);
    assert.equal(view.renders(), renders);
    assert.equal(view.api().getMutationVersion(), 0);
    assert.equal(writes.length, 0);
    assert.deepEqual(disk.get('/a.md'), record());
    assert.deepEqual(view.api().pendingRecords(), {});
    assert.equal(view.api().saveError, null);
  });
}

test('R8 real color/note edits persist; omission preserves a note and explicit undefined removes it once', async (t) => {
  const { disk, writes } = backingStore(t);
  const view = await mount(t);
  await view.change(api => api.updateHighlight('h', { color: 'blue' }));
  assert.equal(disk.get('/a.md').highlights[0].note, 'original');
  assert.equal(disk.get('/a.md').highlights[0].color, 'blue');
  await view.change(api => api.updateHighlight('h', { note: 'edited', color: 'blue' }));
  assert.equal(disk.get('/a.md').highlights[0].note, 'edited');
  await view.change(api => api.updateHighlight('h', { note: undefined }));
  assert.equal(JSON.parse(JSON.stringify(disk.get('/a.md'))).highlights[0].note, undefined);
  assert.equal(writes.length, 3);
  assert.equal(view.api().getMutationVersion(), 3);
  const highlights = view.api().highlights;
  await view.change(api => api.updateHighlight('h', { note: undefined }));
  assert.equal(view.api().highlights, highlights);
  assert.equal(writes.length, 3);
  assert.equal(view.api().getMutationVersion(), 3);
});

test('R8 missing IDs, absent note removal and retained unreadable entries are no-ops', async (t) => {
  const data = record();
  delete data.highlights[0].note;
  data.highlights.push({ id: 'unreadable', note: 'retain me' });
  const { disk, writes } = backingStore(t, new Map([['/a.md', data]]));
  const view = await mount(t);
  const highlights = view.api().highlights;
  for (const id of ['h', 'missing', 'unreadable']) {
    await view.change(api => api.updateHighlight(id, { note: undefined }));
  }
  assert.equal(view.api().highlights, highlights);
  assert.equal(view.api().getMutationVersion(), 0);
  assert.equal(writes.length, 0);
  assert.deepEqual(disk.get('/a.md'), data);
});

test('R8 an unchanged update during a real write does not queue another revision', async (t) => {
  const { disk, writes } = backingStore(t);
  const gate = deferred();
  t.after(() => gate.resolve());
  t.mock.method(storage, 'saveAnnotations', async (path, data) => {
    writes.push({ path, data: copy(data) });
    await gate.promise;
    disk.set(path, copy(data));
  });
  const view = await mount(t);
  await view.change(api => api.updateHighlight('h', { note: 'pending' }));
  await view.change(api => api.updateHighlight('h', { note: 'pending' }));
  assert.equal(view.api().getMutationVersion(), 1);
  assert.equal(view.api().pendingRecords()['/a.md'].highlights[0].note, 'pending');
  assert.equal(disk.get('/a.md').highlights[0].note, 'original');
  await act(async () => gate.resolve());
  await settle();
  assert.equal(writes.length, 1, 'no extra per-document revision to persist');
  assert.equal(disk.get('/a.md').highlights[0].note, 'pending');
  assert.deepEqual(view.api().pendingRecords(), {});
});

test('R8 highlight updates cannot bypass loading, failed-load or quit locks', async (t) => {
  const { writes } = backingStore(t);
  const read = deferred();
  t.mock.method(storage, 'loadAnnotations', () => read.promise);
  const view = await mount(t);
  await view.change(api => api.updateHighlight('h', { note: 'while loading' }));
  await act(async () => read.reject(new Error('unavailable')));
  await view.change(api => api.updateHighlight('h', { note: 'after failed load' }));
  t.mock.method(storage, 'loadAnnotations', async () => record());
  await view.change(api => api.retryLoad());
  view.api().setLocked(true);
  await view.change(api => api.updateHighlight('h', { note: 'while locked' }));
  assert.equal(view.api().highlights[0].note, 'original');
  assert.equal(writes.length, 0);
  assert.equal(view.api().getMutationVersion(), 0);
});

async function mountNotePanel(t) {
  const { AnnotationsPanel } = require('../.tmp/workspace-tests/src/components/AnnotationsPanel.js');
  const { ToastProvider } = require('../.tmp/workspace-tests/src/components/ToastProvider.js');
  const previousMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = window.matchMedia.bind(window);
  t.after(() => {
    if (previousMatchMedia) globalThis.matchMedia = previousMatchMedia;
    else delete globalThis.matchMedia;
  });
  let api, setVisible;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  function Probe({ path }) {
    api = useAnnotations(path);
    const [visible, show] = React.useState(true); setVisible = show;
    return React.createElement(ToastProvider, null, React.createElement(AnnotationsPanel, {
      key: path, visible, filePath: path, fileName: path, annotationStatus: api.status,
      annotationsReady: api.ready, loadError: api.loadError, saveError: api.saveError,
      canRetrySave: api.canRetrySave, highlights: api.highlights, bookmarks: api.bookmarks,
      headings: [], onRetryLoad: api.retryLoad, onRetrySave: api.retrySave,
      onRemoveHighlight: api.removeHighlight, onUpdateHighlight: api.updateHighlight,
      onRestoreRecord: api.restoreRecord,
      onClickHighlight() {}, onClickBookmark() {}, onClose: () => show(false),
    }));
  }
  const render = async (path) => { await act(async () => root.render(React.createElement(Probe, { path }))); };
  let mounted = true;
  const unmount = async () => {
    if (mounted) { await act(async () => root.unmount()); host.remove(); mounted = false; }
  };
  await render('/a.md');
  t.after(unmount);
  // Recovery actions sit behind the panel's "Missing notes?" disclosure.
  const missing = () => [...host.querySelectorAll('button')].find(button => button.textContent.trim() === 'Missing notes?');
  const showRecovery = async () => {
    if (missing()?.getAttribute('aria-expanded') === 'false') await act(async () => missing().click());
  };
  await showRecovery();
  return {
    host, api: () => api, render: async (path) => { await render(path); await showRecovery(); }, unmount,
    async click(label) {
      const button = [...host.querySelectorAll('button')].find(button =>
        button.getAttribute('aria-label') === label || button.textContent.trim() === label);
      assert.ok(button, label);
      await act(async () => button.click());
    },
    async reopen() { await act(async () => setVisible(true)); },
  };
}

for (const unavailable of [false, true]) {
  test(`R8 unchanged note close creates no write or pending warning with storage ${unavailable ? 'unavailable' : 'healthy'}`, async (t) => {
    const data = { ...record(), version: 3 };
    const { disk, writes } = backingStore(t, new Map([['/a.md', data]]));
    if (unavailable) t.mock.method(storage, 'saveAnnotations', async () => {
      writes.push('unexpected attempt'); throw new Error('unavailable');
    });
    const view = await mountNotePanel(t);
    const highlights = view.api().highlights;
    await view.click('Edit note');
    await view.click('Close highlights & notes');
    assert.equal(writes.length, 0);
    assert.equal(view.api().highlights, highlights);
    assert.equal(view.api().getMutationVersion(), 0);
    assert.equal(view.api().saveErrorVersion, 0);
    assert.equal(view.api().saveError, null);
    assert.equal(view.api().canRetrySave, false);
    assert.deepEqual(view.api().pendingRecords(), {});
    assert.deepEqual(disk.get('/a.md'), data);
  });
}

test('R8 unchanged close retains a real failed edit until the explicit Retry button saves it', async (t) => {
  const { disk, writes } = backingStore(t);
  let unavailable = true;
  t.mock.method(storage, 'saveAnnotations', async (path, data) => {
    writes.push({ path, data: copy(data) });
    if (unavailable) throw new Error('unavailable');
    disk.set(path, copy(data));
  });
  const view = await mountNotePanel(t);
  await act(async () => view.api().updateHighlight('h', { note: 'real pending edit' }));
  const error = view.api().saveError;
  assert.ok(error);
  unavailable = false;
  await view.click('Edit note');
  await view.click('Close highlights & notes');
  assert.equal(writes.length, 1, 'unchanged close must not implicitly retry, even after storage recovers');
  assert.equal(view.api().getMutationVersion(), 1);
  assert.equal(view.api().saveError, error);
  assert.equal(view.api().canRetrySave, true);
  assert.equal(view.api().pendingRecords()['/a.md'].highlights[0].note, 'real pending edit');
  assert.equal(disk.get('/a.md').highlights[0].note, 'original');
  await view.reopen();
  await view.click('Retry');
  assert.equal(writes.length, 2);
  assert.equal(view.api().getMutationVersion(), 1);
  assert.equal(disk.get('/a.md').highlights[0].note, 'real pending edit');
  assert.deepEqual(view.api().pendingRecords(), {});
  assert.equal(view.api().saveError, null);
});

for (const cancel of [true, false]) {
  test(`R8 panel note edit ${cancel ? 'can be canceled without mutation' : 'persists with existing trimming'}`, async (t) => {
    const { disk, writes } = backingStore(t);
    const view = await mountNotePanel(t);
    await view.click('Edit note');
    await act(async () => {
      const textarea = view.host.querySelector('textarea');
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(textarea, '  edited note  ');
      textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    if (cancel) await act(async () => view.host.querySelector('textarea').dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await view.click('Close highlights & notes');
    assert.equal(writes.length, cancel ? 0 : 1);
    assert.equal(view.api().getMutationVersion(), cancel ? 0 : 1);
    assert.equal(view.api().highlights[0].note, cancel ? 'original' : 'edited note');
    assert.equal(disk.get('/a.md').highlights[0].note, cancel ? 'original' : 'edited note');
  });
}

function recoveryButton(view) {
  return [...view.host.querySelectorAll('button')].find(button => button.textContent === 'Restore recovery copy');
}
function recoveryDialog() { return document.querySelector('#dialog-root [role="dialog"]'); }
async function chooseRecoveryAction(label) {
  const button = [...recoveryDialog().querySelectorAll('button')].find(button => button.textContent === label);
  assert.ok(button, label);
  await act(async () => button.click());
}
function recoveryIPC(t, handler) { mockIPC(handler); t.after(clearMocks); }
const recoveryCopy = (data) => ({ kind: 'bindars-annotation-recovery', version: 1, documents: { '/a.md': data } });

test('recovery owns the picker, delayed read and confirmation until the chosen record is saved', async (t) => {
  const { disk, writes } = backingStore(t);
  const picker = deferred(), read = deferred();
  const source = { ...record('chosen recovery'), version: 3,
    bookmarks: [{ id: 'b', headingId: 'intro', headingText: 'Recovered bookmark', createdAt: 2 }] };
  const originalSource = copy(source);
  let pickers = 0, reads = 0;
  recoveryIPC(t, (command) => {
    if (command === 'plugin:dialog|open') { pickers++; return picker.promise; }
    if (command === 'read_annotation_recovery') { reads++; return read.promise; }
    throw Error(command);
  });
  const view = await mountNotePanel(t);
  const button = recoveryButton(view);
  // Both events occur before React can commit the disabled state.
  await act(async () => { button.click(); button.click(); });
  assert.equal(pickers, 1);
  assert.equal(button.disabled, true);
  await act(async () => picker.resolve('/tmp/chosen.json'));
  assert.equal(reads, 1);
  await view.click('Restore recovery copy');
  assert.equal(pickers, 1, 'no second choice is admitted while a read is pending');
  assert.equal(recoveryDialog(), null);
  assert.equal(writes.length, 0);
  await act(async () => read.resolve(recoveryCopy(source)));
  assert.match(recoveryDialog().textContent, /Replace this document/);
  assert.equal(button.disabled, true, 'ownership lasts through confirmation');
  await view.click('Restore recovery copy');
  assert.equal(pickers, 1);
  assert.equal(disk.get('/a.md').highlights[0].note, 'original');
  await chooseRecoveryAction('Restore highlights & notes');
  assert.equal(recoveryDialog(), null);
  assert.equal(button.disabled, false);
  assert.deepEqual(disk.get('/a.md'), source);
  assert.deepEqual(view.api().highlights, source.highlights);
  assert.deepEqual(view.api().bookmarks, source.bookmarks);
  assert.equal(writes.length, 1);
  assert.deepEqual(source, originalSource, 'the recovery source survives restoration');
  await view.render('/b.md'); await view.render('/a.md');
  assert.deepEqual(view.api().highlights, source.highlights);
  await view.click('Restore recovery copy');
  assert.equal(pickers, 2, 'success releases the next restore transaction');
  await chooseRecoveryAction('Cancel');
});

for (const outcome of ['picker cancellation', 'picker failure', 'read failure', 'missing document', 'invalid record']) {
  test(`recovery ${outcome} preserves current notes and allows a successful retry`, async (t) => {
    const { disk, writes } = backingStore(t);
    let retry = false, reads = 0;
    recoveryIPC(t, (command) => {
      if (command === 'plugin:dialog|open') {
        if (!retry && outcome === 'picker cancellation') return null;
        if (!retry && outcome === 'picker failure') throw Error('picker unavailable');
        return '/tmp/recovery.json';
      }
      if (command === 'read_annotation_recovery') {
        reads++;
        if (!retry && outcome === 'read failure') throw Error('damaged file');
        if (!retry && outcome === 'missing document') return { documents: {} };
        return recoveryCopy(!retry && outcome === 'invalid record' ? { highlights: 42 } : record('retried'));
      }
      throw Error(command);
    });
    const view = await mountNotePanel(t);
    await view.click('Restore recovery copy');
    assert.equal(recoveryDialog(), null);
    assert.equal(recoveryButton(view).disabled, false);
    assert.equal(writes.length, 0);
    assert.equal(disk.get('/a.md').highlights[0].note, 'original');
    if (outcome.startsWith('picker')) assert.equal(reads, 0);
    if (outcome === 'picker cancellation') assert.doesNotMatch(view.host.textContent, /Couldn't read/);
    else assert.match(view.host.textContent, /Couldn't read|no highlights or notes for this document/);
    retry = true;
    await view.click('Restore recovery copy');
    await chooseRecoveryAction('Restore highlights & notes');
    assert.equal(disk.get('/a.md').highlights[0].note, 'retried');
    assert.equal(writes.length, 1);
  });
}

for (const dismiss of ['Cancel', 'Escape']) {
  test(`recovery confirmation ${dismiss} changes nothing and permits another choice`, async (t) => {
    const { disk, writes } = backingStore(t);
    let choice = 0;
    recoveryIPC(t, (command) => {
      if (command === 'plugin:dialog|open') return `/tmp/copy-${++choice}.json`;
      if (command === 'read_annotation_recovery') return recoveryCopy(record(`choice ${choice}`));
      throw Error(command);
    });
    const view = await mountNotePanel(t);
    await view.click('Restore recovery copy');
    if (dismiss === 'Cancel') await chooseRecoveryAction('Cancel');
    else await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    assert.equal(recoveryDialog(), null, 'confirmation was actually dismissed');
    assert.equal(recoveryButton(view).disabled, false);
    assert.equal(writes.length, 0);
    assert.equal(disk.get('/a.md').highlights[0].note, 'original');
    await view.click('Restore recovery copy');
    await chooseRecoveryAction('Restore highlights & notes');
    assert.equal(disk.get('/a.md').highlights[0].note, 'choice 2');
    assert.equal(writes.length, 1);
  });
}

for (const stage of ['picker', 'read', 'confirmation']) {
  test(`document switch during recovery ${stage} cannot replace the next document's chosen record`, async (t) => {
    const { disk, writes } = backingStore(t, new Map([['/a.md', record()], ['/b.md', record('B original')]]));
    const old = deferred();
    let pickers = 0, reads = 0;
    recoveryIPC(t, (command) => {
      if (command === 'plugin:dialog|open') {
        pickers++;
        return pickers === 1 && stage === 'picker' ? old.promise : `/tmp/copy-${pickers}.json`;
      }
      if (command === 'read_annotation_recovery') {
        reads++;
        if (pickers === 1 && stage === 'read') return old.promise;
        return { documents: { '/a.md': record('obsolete'), '/b.md': record('B chosen') } };
      }
      throw Error(command);
    });
    const view = await mountNotePanel(t);
    await view.click('Restore recovery copy');
    await view.render('/b.md');
    assert.equal(recoveryDialog(), null);
    assert.equal(recoveryButton(view).disabled, false);
    await view.click('Restore recovery copy');
    assert.ok(recoveryDialog());
    if (stage !== 'confirmation') await act(async () => old.resolve(stage === 'picker' ? '/tmp/old.json' : recoveryCopy(record('obsolete'))));
    await chooseRecoveryAction('Restore highlights & notes');
    assert.equal(disk.get('/a.md').highlights[0].note, 'original');
    assert.equal(disk.get('/b.md').highlights[0].note, 'B chosen');
    assert.deepEqual(writes.map(write => write.path), ['/b.md']);
    assert.equal(reads, stage === 'picker' ? 1 : 2);
  });
}

for (const fail of [false, true]) {
  test(`unmount during recovery read ignores its late ${fail ? 'failure' : 'success'}`, async (t) => {
    const { disk, writes } = backingStore(t);
    const pending = deferred();
    recoveryIPC(t, (command) => {
      if (command === 'plugin:dialog|open') return '/tmp/old.json';
      if (command === 'read_annotation_recovery') return pending.promise;
      throw Error(command);
    });
    const view = await mountNotePanel(t);
    await view.click('Restore recovery copy');
    await view.unmount();
    await act(async () => {
      if (fail) pending.reject(Error('late failure'));
      else pending.resolve(recoveryCopy(record('obsolete')));
    });
    assert.equal(recoveryDialog(), null);
    assert.equal(writes.length, 0);
    assert.equal(disk.get('/a.md').highlights[0].note, 'original');
    assert.doesNotMatch(document.body.textContent, /Couldn't read the recovery copy/);
  });
}

test('unknown highlight colors survive unrelated saves, note edits, recovery and explicit changes', async t => {
  const unknown = { ...record().highlights[0], color: 'purple', futureField: { value: 1 } };
  const { disk, writes } = backingStore(t, new Map([['/a.md', { version: 3, highlights: [unknown], bookmarks: [] }]]));
  const view = await mount(t);
  await settle();
  assert.equal(writes.length, 0);
  assert.equal(view.api().dataWarning, null, 'a usable note must not be hidden as an unreadable record');
  await view.change(api => api.toggleBookmark('heading', 'Heading'));
  assert.equal(disk.get('/a.md').highlights[0].color, 'purple');
  await view.change(api => api.updateHighlight('h', { note: 'edited note' }));
  assert.deepEqual(disk.get('/a.md').highlights[0], { ...unknown, note: 'edited note' });
  await view.render('/b.md');
  await view.render('/a.md');
  assert.equal(view.api().highlights[0].color, 'purple');
  await view.change(api => api.restoreRecord({ version: 3, highlights: [unknown], bookmarks: [] }));
  assert.equal(disk.get('/a.md').highlights[0].color, 'purple', 'recovery restoration preserves the raw color');
  await view.change(api => api.updateHighlight('h', { color: 'green' }));
  assert.equal(disk.get('/a.md').highlights[0].color, 'green', 'an explicit color choice replaces the unknown value');
  await view.change(api => api.removeHighlight('h'));
  assert.deepEqual(disk.get('/a.md').highlights, [], 'unknown-color notes remain ordinary removable notes');
});

test('reconnection waits for queued writes, blocks mutations, and reloads both identities', async t => {
  const { disk }=backingStore(t); const gate=deferred();let invoked=false;
  t.mock.method(storage,'saveAnnotations',async(path,data)=>{await gate.promise;disk.set(path,copy(data));});
  mockIPC((command,args)=>{assert.equal(command,'reconnect_annotations');invoked=true;assert.equal(disk.get('/a.md').highlights[0].note,'pending');disk.set(args.destination,copy(disk.get(args.source)));disk.delete(args.source);});
  t.after(clearMocks);const view=await mount(t);
  await view.change(api=>api.updateHighlight('h',{note:'pending'}));
  let pending;await act(async()=>{pending=view.api().reconnect('/a.md','/b.md',record('pending'),{size:3,mtimeMs:1,contentHash:'x'});});
  assert.equal(invoked,false);await view.change(api=>api.updateHighlight('h',{note:'too late'}));assert.equal(view.api().highlights[0].note,'pending');
  await act(async()=>gate.resolve());await act(async()=>pending);assert.equal(invoked,true);assert.equal(disk.has('/a.md'),false);
  await view.render('/b.md');assert.equal(view.api().highlights[0].note,'pending');
});
test('reconnection refuses pending failed writes and preserves session records on native failure',async t=>{
 const {disk}=backingStore(t);let invoked=0;mockIPC(()=>{invoked++;throw Error('destination occupied');});t.after(clearMocks);
 const view=await mount(t);await assert.rejects(view.api().reconnect('/a.md','/b.md',record(),{size:3,mtimeMs:1,contentHash:'x'}));
 assert.equal(view.api().highlights[0].note,'original');assert.equal(disk.has('/b.md'),false);
 t.mock.method(storage,'saveAnnotations',async()=>{throw Error('disk full');});await view.change(api=>api.updateHighlight('h',{note:'unsaved'}));
 assert.equal(view.api().saving, false);
 assert.equal(view.api().canRetrySave, true);
 await assert.rejects(view.api().reconnect('/a.md','/b.md',record(),{size:3,mtimeMs:1,contentHash:'x'}), {
   message: "Some changes haven't been saved. Close this dialog and choose Retry in Highlights & notes, then preview again.",
 });
 assert.equal(invoked,1);assert.equal(view.api().pendingRecords()['/a.md'].highlights[0].note,'unsaved');
});

test('an unreadable bookmark is described accurately and retained during another edit', async t => {
  const retained = { future: true };
  const { disk } = backingStore(t, new Map([['/a.md', { highlights: [], bookmarks: [retained] }]]));
  const view = await mount(t);
  assert.equal(view.api().dataWarning, "Some highlights, notes, or bookmarks couldn't be shown. Their original data has been kept.");
  await view.change(api => api.toggleBookmark('intro', 'Intro'));
  assert.ok(disk.get('/a.md').bookmarks.some(bookmark => bookmark.future === true));
});

const replacementAnchor = (exact = 'new passage') => ({ exact, prefix: 'before ', suffix: ' after',
  position: { format: 1, start: 7, end: 7 + exact.length, sourceHash: 'source', textHash: 'text', contextUnique: true } });

test('passage recovery merges current note/color, retains identity/unknown fields and original excerpt across reload', async t => {
  const initial = record(); initial.highlights[0].future = { retained: true }; initial.future = 42;
  const { disk } = backingStore(t, new Map([['/a.md', initial]]));
  const view = await mount(t);
  const choice = view.api().beginPassageChoice('h');
  await view.change(api => api.updateHighlight('h', { note: 'latest note', color: 'pink' }));
  await view.change(() => assert.equal(choice.usePassage(replacementAnchor(), 'new-heading'), true));
  const saved = disk.get('/a.md').highlights[0];
  assert.deepEqual(saved, { ...initial.highlights[0], ...replacementAnchor(), note: 'latest note', color: 'pink', nearestHeadingId: 'new-heading', originalExcerpt: 'quote' });
  assert.equal(disk.get('/a.md').future, 42);
  assert.equal(choice.isCurrent(), false);
  await view.render('/b.md'); await view.render('/a.md');
  assert.deepEqual(view.api().highlights[0], saved);
  await view.change(api => api.beginPassageChoice('h').usePassage(replacementAnchor('third passage'), null));
  assert.equal(view.api().highlights[0].originalExcerpt, 'quote');
});

test('same-excerpt confirmation upgrades position without inventing an original excerpt', async t => {
  backingStore(t); const view = await mount(t);
  await view.change(api => assert.equal(api.beginPassageChoice('h').usePassage(replacementAnchor('quote'), null), true));
  assert.equal(Object.hasOwn(view.api().highlights[0], 'originalExcerpt'), false);
  assert.deepEqual(view.api().highlights[0].position, replacementAnchor('quote').position);
});

for (const stale of ['cancel', 'path-return', 'reload', 'deletion', 'other choice', 'reassigned', 'restore', 'lock']) {
  test(`passage recovery refuses ${stale} without resurrecting or overwriting an attachment`, async t => {
    const { writes } = backingStore(t); const view = await mount(t);
    const choice = view.api().beginPassageChoice('h');
    if (stale === 'cancel') choice.cancel();
    if (stale === 'path-return') { await view.render('/b.md'); await view.render('/a.md'); }
    if (stale === 'reload') await view.change(api => api.retryLoad());
    if (stale === 'deletion') await view.change(api => api.removeHighlight('h'));
    if (stale === 'other choice') view.api().beginPassageChoice('h');
    if (stale === 'reassigned') await view.change(api => api.beginPassageChoice('h').usePassage(replacementAnchor('other'), null));
    if (stale === 'restore') await view.change(api => api.restoreRecord(record()));
    if (stale === 'lock') view.api().setLocked(true);
    const before = copy(view.api().highlights), count = writes.length, version = view.api().getMutationVersion();
    await view.change(() => assert.equal(choice.usePassage(replacementAnchor(), null), false));
    assert.deepEqual(view.api().highlights, before); assert.equal(writes.length, count);
    assert.equal(view.api().getMutationVersion(), version);
  });
}

test('failed passage recovery remains pending for close protection and retries the newest note/color before reload', async t => {
  const { disk } = backingStore(t); const view = await mount(t);
  t.mock.method(storage, 'saveAnnotations', async () => { throw new Error('disk full'); });
  await view.change(api => api.beginPassageChoice('h').usePassage(replacementAnchor(), null));
  await view.change(api => api.updateHighlight('h', { note: 'while saving', color: 'blue' }));
  assert.ok(view.api().saveError); assert.equal(view.api().canRetrySave, true);
  assert.equal(disk.get('/a.md').highlights[0].exact, 'quote', 'failure is not persistence');
  assert.equal(view.api().pendingRecords()['/a.md'].highlights[0].exact, 'new passage');
  assert.equal(view.api().recordState('/a.md'), 'annotated');
  await view.render('/b.md'); await view.render('/a.md');
  assert.equal(view.api().highlights[0].exact, 'new passage', 'pending work survives a path revisit');
  t.mock.method(storage, 'saveAnnotations', async (path, data) => disk.set(path, copy(data)));
  await view.change(async api => { api.retrySave(); await api.waitForSaves(); });
  assert.deepEqual(view.api().pendingRecords(), {});
  await view.render('/b.md'); await view.render('/a.md');
  assert.equal(view.api().highlights[0].note, 'while saving');
  assert.equal(view.api().highlights[0].color, 'blue');
  assert.equal(view.api().highlights[0].originalExcerpt, 'quote');
});

test('recovery to the second duplicate locates that exact reader occurrence after stored-record reload', async t => {
  const { markdownArticle } = require('./_helpers/markdown-reader.cjs');
  const { collectText, rangeForOffsets } = require('../.tmp/workspace-tests/src/lib/dom-text.js');
  const { createPositionedAnchor, prepareAnnotationDocument, resolveAnchor } = require('../.tmp/workspace-tests/src/lib/text-anchoring.js');
  const paragraph = 'A'.repeat(40) + 'quote' + 'B'.repeat(40);
  const source = `${paragraph}\n\n${paragraph}`;
  const reader = markdownArticle(source); const index = collectText(reader);
  const start = index.text.lastIndexOf('quote');
  const anchor = await createPositionedAnchor(rangeForOffsets(index.spans, start, start + 5), reader, source);
  backingStore(t); const view = await mount(t);
  await view.change(api => assert.equal(api.beginPassageChoice('h').usePassage(anchor, null), true));
  await view.render('/b.md'); await view.render('/a.md');
  const reopened = markdownArticle(source);
  const result = resolveAnchor(view.api().highlights[0], reopened, await prepareAnnotationDocument(reopened, source));
  assert.equal(result.status, 'located');
  assert.ok(reopened.querySelectorAll('p')[1].contains(result.range.startContainer));
  assert.equal(result.range.startOffset, 40);
  const deleted = markdownArticle(paragraph);
  assert.equal(resolveAnchor(view.api().highlights[0], deleted, await prepareAnnotationDocument(deleted, paragraph)).status, 'uncertain');
});

test('R01 refresh batches attachments and retains concurrent note/color, original excerpt and future fields', async t => {
  const first = { ...record().highlights[0], ...replacementAnchor('quote'), originalExcerpt: 'earlier', future: { keep: true } };
  const second = { ...first, id: 'second' };
  const { disk, writes } = backingStore(t, new Map([['/a.md', { version: 3, highlights: [first, second], bookmarks: [], future: 42 }]]));
  const view = await mount(t);
  const bases = view.api().highlights;
  await view.change(api => api.updateHighlight('h', { note: 'new thought', color: 'pink' }));
  const beforeWrites = writes.length;
  const anchor = { ...replacementAnchor('quote'), prefix: 'refreshed', position: { ...replacementAnchor('quote').position, sourceHash: 'new source' } };
  await view.change(api => assert.equal(api.refreshPassages(bases.map(basis => ({ id: basis.id, basis, anchor }))).size, 2));
  assert.equal(writes.length, beforeWrites + 1, 'one ordinary mutation/save for the batch');
  const saved = disk.get('/a.md');
  assert.equal(saved.highlights[0].note, 'new thought'); assert.equal(saved.highlights[0].color, 'pink');
  assert.equal(saved.highlights[0].originalExcerpt, 'earlier'); assert.deepEqual(saved.highlights[0].future, { keep: true });
  assert.equal(saved.future, 42); assert.equal(saved.highlights[1].prefix, 'refreshed');
});

for (const changed of ['manual recovery', 'active recovery', 'excerpt', 'context', 'position', 'removed', 'restore', 'file session', 'lock']) {
  test(`R01 captured refresh loses to ${changed}`, async t => {
    const item = { ...record().highlights[0], ...replacementAnchor('quote') };
    const { writes } = backingStore(t, new Map([['/a.md', { highlights: [item], bookmarks: [] }]]));
    const view = await mount(t), basis = view.api().highlights[0], refresh = view.api().refreshPassages;
    if (changed === 'manual recovery') await view.change(api => api.beginPassageChoice('h').usePassage(replacementAnchor('quote'), null));
    if (changed === 'active recovery') await view.change(api => api.beginPassageChoice('h'));
    if (['excerpt','context','position','restore'].includes(changed)) await view.change(api => api.restoreRecord({ highlights: [{ ...item,
      ...(changed === 'excerpt' ? { exact: 'other' } : changed === 'context' ? { prefix: 'other' } : {}),
    }], bookmarks: [] }));
    if (changed === 'removed') await view.change(api => api.removeHighlight('h'));
    if (changed === 'file session') { await view.render('/b.md'); await view.render('/a.md'); }
    if (changed === 'lock') view.api().setLocked(true);
    const count = writes.length, before = view.api().highlights;
    await view.change(() => assert.equal(refresh([{ id: 'h', basis, anchor: replacementAnchor('quote') }]).size, 0));
    assert.equal(writes.length, count); assert.equal(view.api().highlights, before);
  });
}

test('R01 failed refresh remains pending and retries latest data through the existing queue', async t => {
  const item = { ...record().highlights[0], ...replacementAnchor('quote') };
  const { disk } = backingStore(t, new Map([['/a.md', { highlights: [item], bookmarks: [] }]]));
  const view = await mount(t), basis = view.api().highlights[0];
  t.mock.method(storage, 'saveAnnotations', async () => { throw Error('full'); });
  const anchor = { ...replacementAnchor('quote'), position: { ...item.position, sourceHash: 'refreshed' } };
  await view.change(api => api.refreshPassages([{ id: 'h', basis, anchor }]));
  await view.change(api => api.updateHighlight('h', { note: 'latest pending note', color: 'green' }));
  assert.ok(view.api().saveError); assert.equal(view.api().pendingRecords()['/a.md'].highlights[0].position.sourceHash, 'refreshed');
  assert.equal(disk.get('/a.md').highlights[0].position.sourceHash, 'source');
  t.mock.method(storage, 'saveAnnotations', async (path, data) => disk.set(path, copy(data)));
  await view.change(api => api.retrySave()); await view.api().waitForSaves();
  assert.deepEqual(view.api().pendingRecords(), {});
  await view.render('/b.md'); await view.render('/a.md');
  assert.equal(view.api().highlights[0].position.sourceHash, 'refreshed');
  assert.equal(view.api().highlights[0].note, 'latest pending note'); assert.equal(view.api().highlights[0].color, 'green');
});

test('R01 refresh joins an already writing record; completion cannot erase newer attachment/note/color', async t => {
  const item = { ...record().highlights[0], ...replacementAnchor('quote') };
  const { disk } = backingStore(t, new Map([['/a.md', { highlights: [item], bookmarks: [] }]]));
  const gate = deferred(); let calls = 0;
  t.mock.method(storage, 'saveAnnotations', async (path, data) => {
    if (++calls === 1) await gate.promise;
    disk.set(path, copy(data));
  });
  const view = await mount(t), basis = view.api().highlights[0];
  await view.change(api => api.updateHighlight('h', { note: 'pending first write' }));
  const anchor = { ...replacementAnchor('quote'), position: { ...item.position, sourceHash: 'latest attachment' } };
  await view.change(api => api.refreshPassages([{ id: 'h', basis, anchor }]));
  await view.change(api => api.updateHighlight('h', { note: 'latest note', color: 'pink' }));
  assert.equal(calls, 1);
  await act(async () => gate.resolve()); await view.api().waitForSaves();
  assert.equal(calls, 2);
  assert.equal(disk.get('/a.md').highlights[0].position.sourceHash, 'latest attachment');
  assert.equal(disk.get('/a.md').highlights[0].note, 'latest note');
  assert.equal(disk.get('/a.md').highlights[0].color, 'pink');
  assert.deepEqual(view.api().pendingRecords(), {});
});

test('departure claims retain note/color, reject stale basis and passage choices, and clear on replacement', async t => {
  const { disk } = backingStore(t);
  const view = await mount(t);
  const basis = view.api().highlights[0];
  const claim = { format: 1, sourceHash: 'a'.repeat(64), blockHash: 'b'.repeat(64), line: 1, column: 1, start: 0, end: 5,
    basis: { sourceHash: 'c'.repeat(64), textHash: 'd'.repeat(64), start: 0, end: 5 } };
  await view.change(api => api.recordDepartureClaims([{ id: 'h', basis, claim }]));
  await view.change(api => api.updateHighlight('h', { note: 'new', color: 'blue' }));
  assert.deepEqual(view.api().highlights[0].continuity, claim);
  const choice = view.api().beginPassageChoice('h');
  await view.change(api => api.recordDepartureClaims([{ id: 'h', basis, claim: { ...claim, line: 9 } }]));
  assert.equal(view.api().highlights[0].continuity.line, 1);
  await view.change(() => choice.usePassage({ exact: 'quote', prefix: '', suffix: '', position: { format: 1, start: 1, end: 6, sourceHash: 'e'.repeat(64), textHash: 'f'.repeat(64), contextUnique: true } }, null));
  assert.equal(view.api().highlights[0].continuity, undefined);
  await view.change(api => api.recordDepartureClaims([{ id: 'h', basis, claim }]));
  assert.equal(disk.get('/a.md').highlights[0].continuity, undefined);
  assert.equal(view.api().highlights[0].note, 'new');
});
