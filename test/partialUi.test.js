'use strict';
// Renderer pieces of the partial (user-cancelled) scan result: copy, banner, delete count.
const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT  = path.join(__dirname, '..');
const JS    = pathToFileURL(path.join(ROOT, 'src/renderer/js') + '/').href;
const STUBS = pathToFileURL(path.join(__dirname, 'stubs') + '/').href;

require('./registerEsmHooks.js');

let scan, partial, S, el, statusLog;
globalThis.window = { dt: { trackEvent() {} } };
globalThis.document = { getElementById: () => null };

test.before(async () => {
  scan = await import(JS + 'scan.js');
  partial = await import(JS + 'partial.js');
  S = (await import(STUBS + 'state.js')).S;
  el = (await import(STUBS + 'elements.js')).el;
  statusLog = (await import(STUBS + 'statusBar.js')).statusLog;
  el.partialBanner = { hidden: null, textContent: '', classList: { toggle(c, on) { if (c === 'hidden') el.partialBanner.hidden = on; } } };
});

test('partial.js: the copy constants are exactly the designed texts', () => {
  assert.equal(partial.PARTIAL_BANNER_TEXT, 'Partial result — scan was stopped. Sizes of marked folders are lower bounds.');
  assert.equal(partial.PARTIAL_STATUS_TEXT, 'Partial scan — sizes are lower bounds');
  assert.equal(partial.PARTIAL_DUP_TEXT, 'Partial scan — may miss duplicates');
  assert.equal(partial.INCOMPLETE_TITLE, 'Not fully scanned — size is a lower bound');
});

test('partial.js: isIncomplete is true only for incomplete === true', () => {
  assert.equal(partial.isIncomplete({ incomplete: true }), true);
  for (const n of [{}, { incomplete: false }, { incomplete: 'yes' }, null, undefined]) {
    assert.doesNotThrow(() => partial.isIncomplete(n));
    assert.equal(partial.isIncomplete(n), false);
  }
});

test('partial.js: markLabel appends " …" only for incomplete nodes', () => {
  assert.equal(partial.markLabel('a', { incomplete: true }), 'a …');
  assert.equal(partial.markLabel('a', {}), 'a');
  assert.equal(partial.markLabel('a', null), 'a');
});

test('partial.js: scanDoneStatus', () => {
  assert.equal(partial.scanDoneStatus(true), 'Partial scan — sizes are lower bounds');
  assert.equal(partial.scanDoneStatus(false), 'Scan complete');
});

test('partial.js: countIncomplete counts only found incomplete nodes', () => {
  const nodes = { '/a': { incomplete: true }, '/b': {}, '/c': { incomplete: false } };
  assert.equal(partial.countIncomplete(['/a', '/b', '/c', '/missing'], p => nodes[p] || null), 1);
  assert.equal(partial.countIncomplete(['/a', '/a'], p => nodes[p] || null), 2);
  assert.equal(partial.countIncomplete([], () => null), 0);
});

test('showState: the banner shows for a partial tree in tree, chart and panel views only', () => {
  const table = [
    [true, {}, 'tree', false], [true, {}, 'chart', false], [true, {}, 'panel', false],
    [true, {}, 'scanning', true], [true, {}, 'empty', true], [true, {}, 'onboarding', true],
    [false, {}, 'tree', true], [true, null, 'tree', true],
  ];
  for (const [p, tree, state, hidden] of table) {
    S.partial = p; S.tree = tree;
    el.partialBanner.hidden = null; el.partialBanner.textContent = '';
    scan.showState(state);
    assert.equal(el.partialBanner.hidden, hidden, `${p} ${!!tree} ${state}`);
    assert.equal(el.partialBanner.textContent, hidden ? '' : partial.PARTIAL_BANNER_TEXT);
  }
  S.partial = false; S.tree = null;
});

// ── delete from a partial tree ───────────────────────────────────────────────
const mkNode = (p, isDir, extra = {}) => ({ name: p.split('/').pop(), path: p, isDir, size: 10, allocated: 10, files: 1, folders: 0, children: isDir ? [] : null, ...extra });
function deleteTree() {
  return { ...mkNode('/r', true), children: [mkNode('/r/a', true, { incomplete: true }), mkNode('/r/c', true), mkNode('/r/f', false)], size: 30, allocated: 30, files: 3, folders: 2 };
}

test('delete: the selected incomplete folders are counted and passed', async () => {
  const fileops = await import(JS + 'fileops.js');
  const calls = [];
  globalThis.window = { dt: { deleteItems: async (paths, opts) => { calls.push([paths, opts]); return { cancelled: true, deletedPaths: [] }; } } };
  S.tree = deleteTree();
  S.partial = true; // the count is only taken for a partial tree
  const cases = [
    [['/r/a', '/r/c'], 1], [['/r/c', '/r/f'], 0], [['/r/a'], 1], [['/r/missing'], 0],
  ];
  for (const [sel, n] of cases) {
    calls.length = 0;
    S.selectedSet = new Set(sel);
    await fileops.deleteSelected();
    assert.deepEqual(calls, [[sel, { incompleteCount: n }]]);
  }
  S.tree = null; S.selectedSet = new Set(); S.partial = false;
});

test('delete: the status after a delete keeps the partial text', async () => {
  const fileops = await import(JS + 'fileops.js');
  globalThis.window = { dt: { deleteItems: async () => ({ cancelled: false, deletedPaths: ['/r/f'], errors: [] }) } };
  for (const [partialFlag, text] of [[true, 'Partial scan — sizes are lower bounds'], [false, 'Scan complete']]) {
    S.tree = deleteTree(); S.rootPath = '/r'; S.selectedSet = new Set(['/r/f']); S.partial = partialFlag;
    statusLog.length = 0;
    await fileops.deleteSelected();
    assert.equal(statusLog.at(-1), text);
  }
  S.tree = null; S.selectedSet = new Set(); S.partial = false;
});

// ── static wiring: real state.js, elements.js ids and index.html ─────────────
test('state.js: a fresh S starts neither partial nor stopping', async () => {
  const real = await import(JS + 'state.js');
  assert.equal(real.S.partial, false);
  assert.equal(real.S.stopping, false);
});

test('elements.js and index.html agree on the new element ids', async () => {
  const fs = require('node:fs');
  const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
  const realDocument = globalThis.document;
  globalThis.document = { getElementById: (id) => ({ requestedId: id }) };
  let real;
  try {
    real = await import(JS + 'elements.js');
  } finally {
    globalThis.document = realDocument;
  }
  assert.equal(real.el.scanNotice && real.el.scanNotice.requestedId, 'scan-notice');
  assert.equal(real.el.partialBanner && real.el.partialBanner.requestedId, 'partial-banner');
  assert.match(html, /id="scan-notice"/);
  assert.match(html, /id="partial-banner"/);
});

test('delete: with no tree the status line is not touched and nothing throws', async () => {
  const fileops = await import(JS + 'fileops.js');
  globalThis.window = { dt: { deleteItems: async () => ({ cancelled: false, deletedPaths: ['/x'], errors: [] }) } };
  S.tree = null; S.selectedSet = new Set(['/x']); S.partial = true;
  statusLog.length = 0;
  await assert.doesNotReject(fileops.deleteSelected());
  assert.equal(statusLog.includes('Partial scan — sizes are lower bounds'), false);
  assert.equal(statusLog.includes('Scan complete'), false);
  S.selectedSet = new Set(); S.partial = false;
});

test('delete: the incomplete count is only computed for a partial tree', async () => {
  const fileops = await import(JS + 'fileops.js');
  globalThis.window = { dt: { deleteItems: async (paths, opts) => { calls.push(opts); return { cancelled: true, deletedPaths: [] }; } } };
  const calls = [];
  let reads = 0;
  const watched = () => {
    const root = deleteTree();
    for (const c of root.children) {
      const p = c.path;
      Object.defineProperty(c, 'path', { get() { reads++; return p; }, enumerable: true });
    }
    return root;
  };
  S.tree = watched(); S.selectedSet = new Set(['/r/a']); S.partial = false;
  await fileops.deleteSelected();
  assert.equal(reads, 0);
  assert.deepEqual(calls, [{ incompleteCount: 0 }]);
  calls.length = 0;
  S.tree = watched(); S.selectedSet = new Set(['/r/a']); S.partial = true;
  await fileops.deleteSelected();
  assert.ok(reads > 0);
  assert.deepEqual(calls, [{ incompleteCount: 1 }]);
  S.tree = null; S.selectedSet = new Set(); S.partial = false;
});

// ---- fix round 5 pins: the scan view's ids and its indeterminate bar rule ----
const readSrc = (f) => require('node:fs').readFileSync(path.join(ROOT, f), 'utf8');

test('scan view: elements.js asks the document for the four scan ids and each one exists in index.html', async () => {
  const html = readSrc('src/renderer/index.html');
  // behavioural: load the REAL elements.js against a document that records the id each element was asked for
  const savedDoc = globalThis.document;
  globalThis.document = { getElementById: (id) => ({ askedFor: id }) };
  let real;
  try { real = (await import(JS + 'elements.js?real-ids')).el; } finally { globalThis.document = savedDoc; }
  const want = {
    scanHeadline: 'scan-headline', scanCurrentPath: 'scan-current-path',
    scanCurrentSize: 'scan-current-size', scanProgressBar: 'scan-progress-bar',
  };
  for (const [key, id] of Object.entries(want)) {
    assert.ok(real[key], `elements.js has ${key}`);
    assert.equal(real[key].askedFor, id, key);
    assert.equal(html.split(`id="${id}"`).length - 1, 1, `index.html has exactly one id="${id}"`);
  }
  // the bar element carries the class the stylesheet rule targets
  const bar = html.match(/<div\b[^>]*\bid="scan-progress-bar"[^>]*>/);
  assert.ok(bar);
  assert.match(bar[0], /\bclass="progress-bar"/);
});

test('scan view: elements.js asks the document for the scan header id and index.html has exactly one', async () => {
  const html = readSrc('src/renderer/index.html');
  const savedDoc = globalThis.document;
  globalThis.document = { getElementById: (id) => ({ askedFor: id }) };
  let real;
  try { real = (await import(JS + 'elements.js?real-header-id')).el; } finally { globalThis.document = savedDoc; }
  assert.ok(real.scanHeader, 'elements.js has scanHeader');
  assert.equal(real.scanHeader.askedFor, 'scan-header');
  assert.equal(html.split('id="scan-header"').length - 1, 1);
});

test('scan view: states.css has a .progress-bar.indeterminate rule with an !important width and an animation whose keyframes exist', () => {
  const css = readSrc('src/renderer/css/states.css');
  const rules = [...css.matchAll(/\.progress-bar\.indeterminate\s*\{([^}]*)\}/g)];
  assert.equal(rules.length, 1);
  const body = rules[0][1];
  assert.match(body, /(^|;|\s)width\s*:\s*30%\s*!important\s*(;|$)/);
  const anim = body.match(/(^|;|\s)animation\s*:\s*([^;]+)/);
  assert.ok(anim, 'the rule has an animation');
  const name = anim[2].trim().split(/\s+/)[0];
  assert.match(name, /^[A-Za-z_][\w-]*$/);
  const frames = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)].map((m) => m[1]);
  assert.ok(frames.includes(name), `@keyframes ${name} exists (have: ${frames.join(', ')})`);
  assert.match(anim[2], /\binfinite\b/);
});
