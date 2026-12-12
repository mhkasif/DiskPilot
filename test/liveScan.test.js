'use strict';
// Live scan, renderer side: the pure gate rules, the live state, the live layout and tiles,
// the snapshot intake and the handover to the full result.
const test   = require('node:test');
const assert = require('node:assert/strict');
const path   = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT  = path.join(__dirname, '..');
const JS    = pathToFileURL(path.join(ROOT, 'src/renderer/js') + '/').href;
const STUBS = pathToFileURL(path.join(__dirname, 'stubs') + '/').href;

require('./registerEsmHooks.js');

// ── fake DOM ──────────────────────────────────────────────────────────────────
class FakeEl {
  constructor(tag) {
    this.tag = tag; this.children = []; this.listeners = {}; this.style = {}; this.attrs = {};
    this.classes = new Set(); this._text = ''; this.dataset = {}; this.disabled = false; this.parent = null;
    const self = this;
    this.classList = {
      add: (...c) => c.forEach(x => self.classes.add(x)),
      remove: (...c) => c.forEach(x => self.classes.delete(x)),
      toggle: (c, on) => { if (on === undefined ? !self.classes.has(c) : on) self.classes.add(c); else self.classes.delete(c); },
      contains: c => self.classes.has(c),
    };
  }
  get className() { return [...this.classes].join(' '); }
  set className(v) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get innerHTML() { return ''; }
  set innerHTML(v) { this.children = []; this._text = ''; }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter(x => x !== c); c.parent = null; return c; }
  remove() { if (this.parent) this.parent.removeChild(this); }
  setAttribute(k, v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, fn) { (this.listeners[t] ??= []).push(fn); }
  querySelector() { return null; }
  getBoundingClientRect() { return { width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600 }; }
  fire(type, over = {}) {
    const e = { type, defaultPrevented: false, stopped: false, button: 0, clientX: 10, clientY: 20,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, target: this, ...over };
    for (const fn of this.listeners[type] || []) fn(e);
    return e;
  }
}
const tracked = [];
globalThis.document = {
  createElement: t => new FakeEl(t), createElementNS: (ns, t) => new FakeEl(t), getElementById: () => null, addEventListener() {},
};
globalThis.window = { innerWidth: 1000, innerHeight: 800, dt: { trackEvent(n, p) { tracked.push([n, p]); } } };
globalThis.sessionStorage = { setItem() {}, getItem() {} };

const walk = (n, pred, out = []) => { if (pred(n)) out.push(n); n.children.forEach(c => walk(c, pred, out)); return out; };
const hasCls = c => n => n.classes.has(c);

const observers = [];
globalThis.ResizeObserver = class { constructor(cb) { observers.push(cb); } observe() {} };

const codec = require(path.join(ROOT, 'src/main/treeTransfer.js'));

let liveView, scan, S, el, tm, bar, pie, statusLog;
test.before(async () => {
  S = (await import(STUBS + 'state.js')).S;
  statusLog = (await import(STUBS + 'statusBar.js')).statusLog;
  el = (await import(STUBS + 'elements.js')).el;
  scan = await import(JS + 'scan.js');
  liveView = await import(JS + 'liveView.js');
  tm = await import(JS + 'treemap.js');
  bar = await import(JS + 'barchart.js');
  pie = await import(JS + 'piechart.js');
});

const VIEW_BTNS = ['btnViewTree', 'btnViewTreemap', 'btnViewBarchart', 'btnViewPiechart'];
const VIEW_TITLES = ['Table view', 'Treemap view', 'Bar chart view', 'Pie chart view'];
function freshEls() {
  for (const k of ['scanHeader', 'stateScanning', 'stateEmpty', 'stateOnboarding', 'treeWrap', 'chartWrap', 'gridHeader',
    ...VIEW_BTNS, 'btnScan', 'btnRefresh', 'btnStop', 'btnExpandAll', 'btnCollapseAll', 'btnDelete', 'btnShowFinder']) el[k] = new FakeEl('div');
  VIEW_BTNS.forEach((k, i) => { el[k].title = VIEW_TITLES[i]; });
}

// ── The pure gate ─────────────────────────────────────────────────────
test('shouldGoLive: switches at 300 ms and not before', () => {
  assert.equal(liveView.shouldGoLive({ elapsedMs: 299, children: [1], live: false }), false);
  assert.equal(liveView.shouldGoLive({ elapsedMs: 300, children: [1], live: false }), true);
  assert.equal(liveView.LIVE_MIN_DELAY_MS, 300);
});

test('shouldGoLive: an empty or missing children list never switches', () => {
  assert.equal(liveView.shouldGoLive({ elapsedMs: 300, children: [1], live: false }), true, 'control: a non-empty list switches');
  const go = (children) => {
    let r;
    assert.doesNotThrow(() => { r = liveView.shouldGoLive({ elapsedMs: 5000, children, live: false }); }, String(children));
    return r;
  };
  assert.equal(go([]), false);
  assert.equal(go(undefined), false);
  assert.equal(go(null), false);
  assert.equal(go('abc'), false);
  assert.equal(go({ length: 3 }), false);
});

test('shouldGoLive: already live does not switch again', () => {
  assert.equal(liveView.shouldGoLive({ elapsedMs: 5000, children: [1], live: false }), true, 'control: not yet live');
  assert.equal(liveView.shouldGoLive({ elapsedMs: 5000, children: [1], live: true }), false);
});

test('liveViewPath: snapshot live root wins, else the single-child rule on a finished tree, else null', () => {
  const f = (p) => ({ path: p, isDir: false, children: null });
  const d = (p, children) => ({ path: p, isDir: true, children });
  const one = d('/r', [d('/r/only', [f('/r/only/x')])]);
  const lvp = liveView.liveViewPath;
  assert.equal(lvp({ snapshotLiveRoot: '/r/only', tree: null, partial: false, rootPath: '/r' }), '/r/only');
  assert.equal(lvp({ snapshotLiveRoot: '/r', tree: one, partial: false, rootPath: '/r' }), null);
  assert.equal(lvp({ snapshotLiveRoot: undefined, tree: one, partial: false, rootPath: '/r' }), '/r/only');
  assert.equal(lvp({ snapshotLiveRoot: undefined, tree: d('/r', [d('/r/a', []), d('/r/b', [])]), partial: false, rootPath: '/r' }), null);
  assert.equal(lvp({ snapshotLiveRoot: undefined, tree: d('/r', [f('/r/only')]), partial: false, rootPath: '/r' }), null);
  assert.equal(lvp({ snapshotLiveRoot: undefined, tree: one, partial: true, rootPath: '/r' }), null);
  assert.equal(lvp({ snapshotLiveRoot: '', tree: one, partial: false, rootPath: '/r' }), '/r/only');
  assert.equal(lvp({ snapshotLiveRoot: '', tree: d('/r', [d('/r/a', []), d('/r/b', [])]), partial: false, rootPath: '/r' }), null);
  assert.equal(lvp({ snapshotLiveRoot: undefined, tree: null, partial: false, rootPath: '/r' }), null);
});

// ── Live state, scan header, disabled view buttons ────────────────────
const SOME_TREE = () => ({ name: 'r', path: '/r', isDir: true, size: 1, children: [] });

test("showState('live'): scan header and chart area visible, scanning panel and tree hidden, view buttons disabled, no view_change event", () => {
  freshEls();
  S.tree = null; S.currentView = 'barchart';
  tracked.length = 0;
  scan.showState('live');
  assert.equal(el.scanHeader.style.display, 'flex');
  assert.equal(el.stateScanning.style.display, 'none');
  assert.equal(el.chartWrap.style.display, 'flex');
  assert.equal(el.treeWrap.style.display, 'none');
  assert.equal(el.gridHeader.style.visibility, 'hidden');
  assert.equal(el.chartWrap.classes.has('is-live'), true);
  for (const k of VIEW_BTNS) assert.equal(el[k].disabled, true, k);
  assert.equal(S.currentView, 'barchart');
  assert.equal(tracked.filter(([n]) => n === 'view_change').length, 0);
  S.currentView = 'tree';
});

test('showState: scanning shows header and spinner panel but not the chart area', () => {
  freshEls();
  S.tree = null;
  scan.showState('live');
  assert.equal(el.chartWrap.classes.has('is-live'), true, 'control: live had the class');
  scan.showState('scanning');
  assert.equal(el.scanHeader.style.display, 'flex');
  assert.equal(el.stateScanning.style.display, 'flex');
  assert.equal(el.chartWrap.style.display, 'none');
  assert.equal(el.chartWrap.classes.has('is-live'), false);
});

test('showState: chart, tree and empty hide the scan header and drop the live class', () => {
  for (const s of ['chart', 'tree', 'empty']) {
    freshEls();
    S.tree = SOME_TREE();
    scan.showState('live');
    assert.equal(el.scanHeader.style.display, 'flex', 'control: live showed the header');
    assert.equal(el.chartWrap.classes.has('is-live'), true, 'control: live set the class');
    scan.showState(s);
    assert.equal(el.scanHeader.style.display, 'none', s);
    assert.equal(el.chartWrap.classes.has('is-live'), false, s);
    assert.equal(el.chartWrap.style.display, s === 'chart' ? 'flex' : 'none', s);
  }
  S.tree = null; S.currentView = 'tree';
});

test('setToolbarBusy: view buttons are disabled with the tooltip while busy and get their titles back', () => {
  freshEls();
  S.tree = SOME_TREE(); S.rootPath = '/r'; S.stopping = false;
  scan.setToolbarBusy(true);
  for (const k of VIEW_BTNS) { assert.equal(el[k].disabled, true, k); assert.equal(el[k].title, 'Available when the scan is done', k); }
  assert.equal(scan.VIEW_BUSY_TITLE, 'Available when the scan is done');
  scan.setToolbarBusy(true);
  S.stopping = true;
  scan.setToolbarBusy(true);
  VIEW_BTNS.forEach(k => assert.equal(el[k].title, 'Available when the scan is done', k));
  S.stopping = false;
  scan.setToolbarBusy(false);
  VIEW_BTNS.forEach((k, i) => { assert.equal(el[k].disabled, false, k); assert.equal(el[k].title, VIEW_TITLES[i], k); });
  // the restore leaves no entry behind: a title changed later survives the next busy round
  el.btnViewTree.title = 'Other title';
  scan.setToolbarBusy(true); scan.setToolbarBusy(true); scan.setToolbarBusy(false);
  assert.equal(el.btnViewTree.title, 'Other title');
  assert.equal(el.btnViewTreemap.title, 'Treemap view');
  S.tree = null;
});

// ── Live layout ───────────────────────────────────────────────────────
const kid = (name, state, bytes = 0) => ({ name, bytes, state });
const area = c => c.w * c.h;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const byKey = (cells, k) => cells.find(c => c.key === k);

test('liveLayout: pending tiles all have the same area and sized tiles share the rest in proportion', () => {
  const cells = tm.liveLayout([kid('a', 'done', 3000), kid('b', 'done', 1000), kid('p1', 'pending'), kid('p2', 'pending')], 800, 600);
  assert.equal(cells.length, 4);
  const min = tm.LIVE_MIN_W * tm.LIVE_MIN_H;
  near(area(byKey(cells, 'p1')), min, 1e-6);
  near(area(byKey(cells, 'p2')), min, 1e-6);
  near(area(byKey(cells, 'a')) / area(byKey(cells, 'b')), 3, 1e-6);
  near(cells.reduce((t, c) => t + area(c), 0), 480000, 1e-3);
});

test('liveLayout: the unsized share is capped at 25 percent and the tiles shrink together', () => {
  const kids = Array.from({ length: 2000 }, (_, i) => kid('p' + i, 'pending'));
  kids.push(kid('big', 'done', 1000));
  const cells = tm.liveLayout(kids, 800, 600);
  const pend = cells.filter(c => c.unsized);
  assert.equal(pend.length, 2000);
  near(pend.reduce((t, c) => t + area(c), 0), 120000, 1e-3);
  for (const c of pend) near(area(c), area(pend[0]), 1e-6);
  near(area(byKey(cells, 'big')), 360000, 1e-3);
});

test('liveLayout: nothing sized yet, the pending tiles fill the whole area equally', () => {
  const cells = tm.liveLayout(['a', 'b', 'c', 'd'].map(n => kid(n, 'pending')), 800, 600);
  assert.equal(cells.length, 4);
  for (const c of cells) near(area(c), 120000, 1e-3);
});

test('liveLayout: a scanning tile with 0 bytes is drawn like a pending one, a done tile with 0 bytes is dropped', () => {
  const cells = tm.liveLayout([kid('s', 'scanning', 0), kid('d', 'done', 0), kid('e', 'done', 10)], 800, 600);
  assert.deepEqual(cells.map(c => c.key).sort(), ['e', 's']);
  assert.equal(byKey(cells, 's').unsized, true);
  assert.equal(byKey(cells, 'e').unsized, false);
  // a scanning tile that already has bytes is a sized tile
  const withBytes = tm.liveLayout([kid('s', 'scanning', 5), kid('e', 'done', 10)], 800, 600);
  assert.equal(byKey(withBytes, 's').unsized, false);
  near(area(byKey(withBytes, 's')) / area(byKey(withBytes, 'e')), 0.5, 1e-6);
});

test('liveLayout: the biggest tile is laid out first, whatever the order of the children', () => {
  const cells = tm.liveLayout([kid('p', 'pending'), kid('small', 'done', 1), kid('big', 'done', 100)], 800, 600);
  const big = byKey(cells, 'big');
  assert.equal(big.x, 0);
  assert.equal(big.y, 0);
  assert.ok(area(big) > area(byKey(cells, 'small')) && area(byKey(cells, 'small')) > area(byKey(cells, 'p')), 'sizes ordered');
});

test('liveLayout: a pending entry with bytes set is still unsized', () => {
  const cells = tm.liveLayout([kid('p', 'pending', 999), kid('e', 'done', 10)], 800, 600);
  assert.equal(byKey(cells, 'p').unsized, true);
  near(area(byKey(cells, 'p')), tm.LIVE_MIN_W * tm.LIVE_MIN_H, 1e-3);
  assert.equal(tm.LIVE_MIN_W * tm.LIVE_MIN_H, 2304);
  // a byte value far above the nominal area must not change the tile either
  const huge = tm.liveLayout([kid('p', 'pending', 1000000), kid('e', 'done', 10)], 800, 600);
  assert.equal(byKey(huge, 'p').unsized, true);
  near(area(byKey(huge, 'p')), 2304, 1e-3);
});

test('liveLayout: the "more" entry is one sized tile, dropped when its bytes are 0', () => {
  const more = (bytes) => ({ name: '', state: 'more', bytes, count: 5 });
  const withBytes = tm.liveLayout([more(50), kid('e', 'done', 10)], 800, 600);
  assert.deepEqual(withBytes.map(c => c.key).sort(), ['\u0000more', 'e']);
  assert.equal(byKey(withBytes, '\u0000more').child.count, 5);
  assert.equal(byKey(withBytes, '\u0000more').unsized, false);
  const without = tm.liveLayout([more(0), kid('e', 'done', 10)], 800, 600);
  assert.deepEqual(without.map(c => c.key), ['e']);
});

// ── renderLive ───────────────────────────────────────────────────────
const file = (p, size) => ({ name: p.split('/').pop(), path: p, isDir: false, size, allocated: size, files: 1, folders: 0, mtime: 1, ext: '', error: false, children: null });
const dir = (p, children) => {
  const size = children.reduce((t, c) => t + c.size, 0);
  return { name: p.split('/').pop(), path: p, isDir: true, size, allocated: size, files: children.length, folders: 0, mtime: 1, ext: '', error: false, children };
};
const snap = (liveRoot, children) => ({ liveRoot, children });
const svg = () => el.treemapContainer.children.find(c => c.tag === 'svg');
const cell = key => walk(svg(), n => n.dataset && n.dataset.key === key)[0];
const texts = g => walk(g, n => n.tag === 'text').map(t => t.textContent);
const tiles = () => walk(svg(), hasCls('tm-cell'));
const MORE = '\u0000more';
// Identity checks with booleans: a failed assert.equal on two fake elements would carry circular objects.
const same = (a, b) => assert.ok(a === b, 'the same node is kept');
const differs = (a, b) => assert.ok(a !== b, 'a new node is built');

function liveSetup(reset = true) {
  freshEls();
  el.treemapContainer = new FakeEl('div');
  el.chartBreadcrumb = new FakeEl('div');
  S.tree = null; S.scanning = true; S.rootPath = '/r'; S.viewPath = null; S.liveTree = null; S.currentView = 'treemap';
  if (reset) tm.resetLive();
}

test('renderLive: one tile per child, sized tiles show their bytes, pending tiles show only their name', () => {
  liveSetup();
  // Measured with the real layout code at 800x600: a 660x600, b 139.7x567, pend and p2 69.9x33 each,
  // so the pending tiles show their name and never a size.
  tm.renderLive(snap('/r', [kid('a', 'done', 5000), kid('b', 'scanning', 1000), kid('pend', 'pending'), kid('p2', 'pending')]));
  assert.equal(tiles().length, 4);
  assert.deepEqual(texts(cell('a')), ['a', '5000']);
  assert.deepEqual(texts(cell('b')), ['b', '1000']);
  assert.deepEqual(texts(cell('pend')), ['pend']);
  for (const g of tiles()) {
    const ts = walk(g, n => n.tag === 'text');
    assert.equal(ts[0].classes.has('tm-name'), true);
    if (ts[1]) assert.equal(ts[1].classes.has('tm-size'), true);
    assert.equal(walk(g, n => n.tag === 'title').length, 0);
  }
});

test('renderLive: the size line goes through fmt', () => {
  liveSetup();
  globalThis.__fmt = (n) => `F(${n})`;
  try {
    tm.renderLive(snap('/r', [kid('a', 'done', 5000)]));
    const t = texts(cell('a'));
    assert.ok(t.includes('F(5000)'), t.join('|'));
    assert.ok(!t.includes('5000'));
  } finally { globalThis.__fmt = undefined; }
});

test('renderLive: finished tiles that fold between two ticks leave the DOM and a "more" tile with their count appears', () => {
  liveSetup();
  const smalls = Array.from({ length: 300 }, (_, i) => kid('s' + String(i).padStart(3, '0'), 'done', 1e6));
  // Tick 1: every tile has a share well above the minimum area, so each keeps its own group.
  tm.renderLive(snap('/r', [kid('a', 'done', 1e6), ...smalls]));
  assert.equal(tiles().length, 301);
  assert.ok(cell('s000') && cell('s299'), 'control: the small tiles are drawn on their own');
  assert.equal(cell(MORE), undefined, 'control: no more tile yet');
  const gA = cell('a');
  // Tick 2: the first entry grew, so each small share drops below the minimum area and they fold.
  tm.renderLive(snap('/r', [kid('a', 'done', 1.7e9), ...smalls]));
  assert.equal(tiles().length, 2);
  for (const k of ['s000', 's050', 's299']) assert.equal(cell(k), undefined, `${k} left the DOM`);
  same(cell('a'), gA);
  const m = cell(MORE);
  assert.ok(m, 'a more tile appeared');
  assert.ok(m.classes.has('tm-live-more'));
  assert.deepEqual(texts(m).filter(t => /more/.test(t)), ['300 more']);
  assert.equal(walk(svg(), n => n.dataset && n.dataset.key && n.dataset.key.startsWith('s')).length, 0, 'no group of a folded name is left');
  // Tick 3: the share grows back, the groups come back as new nodes and the more tile leaves.
  tm.renderLive(snap('/r', [kid('a', 'done', 1e6), ...smalls]));
  assert.equal(tiles().length, 301);
  assert.equal(cell(MORE), undefined);
  assert.ok(cell('s000'));
});

test('renderLive: a pending entry never shows a byte value even when the snapshot carries one', () => {
  liveSetup();
  // Alone it fills the whole 800x600 area, which is room enough for a size line: only its state keeps it away.
  tm.renderLive(snap('/r', [kid('pend', 'pending', 999)]));
  assert.deepEqual(texts(cell('pend')), ['pend']);
  assert.equal(walk(cell('pend'), n => n.tag === 'title').length, 0);
  assert.equal(Number(cell('pend').children[0].attrs.width) + 3, 800, 'control: the tile is large');
  tm.resetLive();
  el.treemapContainer = new FakeEl('div');
  tm.renderLive(snap('/r', [kid('pend', 'pending', 999), kid('e', 'done', 10)]));
  const g = cell('pend');
  assert.ok(g, 'control: the pending tile exists');
  for (const t of texts(g)) assert.ok(!t.includes('999'), t);
  assert.equal(walk(g, n => n.tag === 'title').length, 0);
});

test('renderLive: a tile moves pending to scanning to done on the same group', () => {
  liveSetup();
  const rectOf = g => g.children.find(c => c.tag === 'rect');
  tm.renderLive(snap('/r', [kid('p', 'pending')]));
  const g = cell('p');
  assert.equal(g.classes.has('tm-live-pending'), true);
  assert.equal(rectOf(g).attrs.fill, 'url(#tm-hatch)');
  assert.deepEqual(texts(g), ['p']);
  tm.renderLive(snap('/r', [kid('p', 'scanning', 0)]));
  same(cell('p'), g);
  assert.equal(g.classes.has('tm-live-scanning'), true);
  assert.equal(g.classes.has('tm-live-pending'), false);
  assert.equal('fill' in rectOf(g).attrs, false);
  assert.deepEqual(texts(g), ['p']);
  tm.renderLive(snap('/r', [kid('p', 'done', 500)]));
  same(cell('p'), g);
  assert.equal(g.classes.has('tm-live-done'), true);
  assert.equal(g.classes.has('tm-live-scanning'), false);
  assert.equal('fill' in rectOf(g).attrs, false);
  assert.deepEqual(texts(g), ['p', '500']);
  assert.equal(tiles().length, 1);
});

test('renderLive: labels follow the data on the same tile', () => {
  liveSetup();
  const centred = () => {
    for (const g of tiles()) {
      const r = g.children.find(c => c.tag === 'rect');
      const cx = Number(r.attrs.x) + Number(r.attrs.width) / 2;
      const cy = Number(r.attrs.y) + Number(r.attrs.height) / 2;
      const ts = walk(g, n => n.tag === 'text');
      for (const t of ts) near(Number(t.attrs.x), cx, 0.01, 'x of ' + t.textContent);
      // the name moves up when a size line sits under it
      const ys = ts.length === 2 ? [cy - 9, cy + 10] : [cy];
      ts.forEach((t, i) => near(Number(t.attrs.y), ys[i], 0.01, 'y of ' + t.textContent));
    }
  };
  // Tile sizes at 800x600 measured with the real layout code: tick 3 gives a 50x600 (room for the name only),
  // tick 4 gives an a of about 400 px2 that is less than 1 px wide (too small for any label, still above the
  // fold limit); with 9e9 bytes next to it a stays as its own tile, because a scanning folder is never folded.
  tm.renderLive(snap('/r', [kid('a', 'scanning', 5000), { name: '', state: 'more', bytes: 1000, count: 5 }]));
  const gA = cell('a'), gMore = cell(MORE);
  assert.ok(gA && gMore);
  assert.deepEqual(texts(gA), ['a', '5000']);
  assert.deepEqual(texts(gMore), ['5 more', '1000']);
  centred();
  tm.renderLive(snap('/r', [kid('a', 'scanning', 9000), { name: '', state: 'more', bytes: 3000, count: 7 }]));
  same(cell('a'), gA);
  same(cell(MORE), gMore);
  assert.deepEqual(texts(gA), ['a', '9000']);
  assert.deepEqual(texts(gMore), ['7 more', '3000']);
  centred();
  tm.renderLive(snap('/r', [kid('a', 'scanning', 9000), kid('big', 'done', 135000)]));
  same(cell('a'), gA);
  assert.deepEqual(texts(gA), ['a']);
  centred();
  tm.renderLive(snap('/r', [kid('a', 'scanning', 9000), kid('big', 'done', 10800000)]));
  same(cell('a'), gA);
  assert.deepEqual(texts(gA), []);
  centred();
  tm.renderLive(snap('/r', [kid('a', 'scanning', 9000), kid('big', 'done', 9000000000)]));
  same(cell('a'), gA);
  assert.deepEqual(texts(gA), [], 'a scanning tile is never folded, however small');
  assert.equal(cell(MORE), undefined, 'nothing was folded into a more tile');
  centred();
  tm.renderLive(snap('/r', [kid('a', 'scanning', 9500)]));
  assert.deepEqual(texts(cell('a')), ['a', '9500']);
  centred();
});

test('renderLive: the "more" entry is labelled from its count', () => {
  liveSetup();
  tm.renderLive(snap('/r', [{ name: '', state: 'more', bytes: 50, count: 5 }]));
  assert.ok(texts(cell(MORE)).includes('5 more'));
  assert.ok(!texts(cell(MORE)).includes(''), 'the empty name is never a label');
});

test('renderLive: neutral colour and state marks', () => {
  liveSetup();
  tm.renderLive(snap('/r', [kid('a', 'done', 100), kid('s', 'scanning', 50), kid('p', 'pending')]));
  for (const g of tiles()) for (const c of g.classes) assert.ok(!/^tm-t\d$/.test(c), c);
  for (const r of walk(svg(), n => n.tag === 'rect')) assert.ok(!String(r.attrs.fill || '').includes('tm-g'), String(r.attrs.fill));
  assert.equal(cell('s').classes.has('tm-live-scanning'), true);
  assert.equal(cell('a').classes.has('tm-live-done'), true);
  assert.equal(cell('p').children.find(c => c.tag === 'rect').attrs.fill, 'url(#tm-hatch)');
  assert.equal(walk(svg(), n => n.tag === 'pattern' && n.attrs.id === 'tm-hatch').length, 1);
  for (const g of tiles()) { assert.equal(g.classes.has('tm-cell'), true); assert.equal(g.classes.has('tm-live'), true); }
  tm.renderLive(snap('/r', [kid('a', 'done', 100), kid('s', 'scanning', 50), kid('p', 'pending')]));
  assert.equal(walk(svg(), n => n.tag === 'pattern').length, 1, 'the pattern is not added again');
});

test('renderLive: keyed update reuses the svg and each tile\'s group', () => {
  liveSetup();
  tm.renderLive(snap('/r', [kid('a', 'done', 100)]));
  const svg1 = svg(), gA = cell('a');
  const w1 = Number(gA.children[0].attrs.width);
  assert.ok(cell('b') === undefined, 'control: no b yet');
  tm.renderLive(snap('/r', [kid('a', 'done', 900), kid('b', 'done', 100)]));
  same(svg(), svg1);
  same(cell('a'), gA);
  assert.notEqual(Number(gA.children[0].attrs.width), w1);
  assert.ok(cell('b'), 'a new group exists for b');
  assert.equal(el.treemapContainer.children.filter(c => c.tag === 'svg').length, 1);
});

test('renderLive: a tile whose name is gone from the snapshot is removed', () => {
  liveSetup();
  tm.renderLive(snap('/r', [kid('a', 'done', 100), kid('b', 'done', 100)]));
  assert.ok(cell('b'));
  tm.renderLive(snap('/r', [kid('a', 'done', 100)]));
  assert.ok(cell('b') === undefined, 'b is gone');
  assert.equal(walk(svg(), hasCls('tm-cell')).length, 1);
  // the name comes back later: it gets a tile again
  tm.renderLive(snap('/r', [kid('a', 'done', 100), kid('b', 'done', 100)]));
  assert.ok(cell('b'));
  assert.equal(walk(svg(), hasCls('tm-cell')).length, 2);
});

test('renderLive: a container without room has no tiles, and they come back with the room', () => {
  for (const [w, h] of [[0, 0], [800, 3], [3, 600]]) {
    liveSetup();
    const two = snap('/r', [kid('a', 'done', 100), kid('b', 'done', 100)]);
    tm.renderLive(two);
    assert.equal(tiles().length, 2, 'control: two tiles with room');
    const first = svg();
    const c = el.treemapContainer, orig = c.getBoundingClientRect;
    c.getBoundingClientRect = () => ({ width: w, height: h, left: 0, top: 0, right: w, bottom: h });
    try {
      assert.doesNotThrow(() => tm.renderLive(two));
      assert.equal(tiles().length, 0, `${w}x${h}`);
      same(svg(), first);
    } finally { c.getBoundingClientRect = orig; }
    tm.renderLive(two);
    assert.equal(tiles().length, 2, `${w}x${h} back`);
    same(svg(), first);
  }
});

test('renderLive: after the first render the container is never cleared again', () => {
  liveSetup();
  tm.renderLive(snap('/r', [kid('a', 'done', 100)]));
  const first = svg();
  assert.ok(first);
  let sets = 0;
  Object.defineProperty(el.treemapContainer, 'innerHTML', { set() { sets++; }, get() { return ''; }, configurable: true });
  tm.renderLive(snap('/r', [kid('a', 'done', 200)]));
  assert.equal(sets, 0);
  same(svg(), first);
});

test('renderLive: live tiles take no clicks, no context menu, no double click', () => {
  liveSetup();
  tm.renderLive(snap('/r', [kid('a', 'done', 100), kid('b', 'scanning', 10), kid('p', 'pending')]));
  assert.equal(tiles().length, 3, 'control: tiles exist');
  for (const g of tiles()) {
    assert.equal(Object.keys(g.listeners).length, 0);
    for (const type of ['click', 'contextmenu', 'dblclick']) {
      const e = g.fire(type);
      assert.equal(e.defaultPrevented, false, type);
      assert.equal(S.viewPath, null, type);
    }
  }
});

test('renderLive: names are text and are truncated exactly', () => {
  liveSetup();
  const recorded = [];
  const orig = Object.getOwnPropertyDescriptor(FakeEl.prototype, 'innerHTML');
  Object.defineProperty(FakeEl.prototype, 'innerHTML', { get() { return ''; }, set(v) { if (v !== '') recorded.push(v); this.children = []; this._text = ''; }, configurable: true });
  try {
    const name = '<img src=x onerror=alert(1)>' + ' '.repeat(172);
    assert.equal(name.length, 200);
    tm.renderLive(snap('/r', [kid(name, 'done', 100)]));
    const g = cell(name);
    assert.ok(g);
    const rect = g.children.find(c => c.tag === 'rect');
    const tileWidth = Number(rect.attrs.width) + 3;
    const maxChars = Math.max(3, Math.floor((tileWidth - 16) / 7.5));
    assert.ok(maxChars < 200, 'control: the name is longer than the room');
    assert.equal(texts(g)[0], name.slice(0, maxChars - 1) + '…');
    tm.resetLive();
    el.treemapContainer = new FakeEl('div');
    tm.renderLive(snap('/r', [kid('0123456789', 'done', 100)]));
    assert.equal(texts(cell('0123456789'))[0], '0123456789');
    assert.deepEqual(recorded, []);
  } finally {
    Object.defineProperty(FakeEl.prototype, 'innerHTML', orig);
  }
});

test('renderLive: refuses to paint once the final tree is set', () => {
  liveSetup();
  tm.renderLive(snap('/r', [kid('a', 'done', 100)]));
  assert.ok(svg(), 'control: without a tree it paints');
  tm.resetLive();
  el.treemapContainer = new FakeEl('div');
  S.tree = dir('/r', [file('/r/a', 1)]);
  tm.renderLive(snap('/r', [kid('a', 'done', 100)]));
  assert.equal(el.treemapContainer.children.length, 0);
  S.tree = null;
  assert.doesNotThrow(() => tm.renderLive(null));
  assert.doesNotThrow(() => tm.renderLive(undefined));
  assert.equal(el.treemapContainer.children.length, 0);
});

test('renderLive: the breadcrumb shows the live root and its crumbs are inert', () => {
  liveSetup();
  const crumbs = () => el.chartBreadcrumb.children.filter(c => c.classes.has('crumb'));
  tm.renderLive(snap('/r/only', [kid('a', 'done', 100)]));
  assert.deepEqual(crumbs().map(c => c.textContent), ['r', 'only']);
  const e = crumbs()[0].fire('click');
  assert.equal(S.viewPath, null);
  assert.equal(e.defaultPrevented, false);
  tm.renderLive(snap('/r', [kid('a', 'done', 100)]));
  assert.deepEqual(crumbs().map(c => c.textContent), ['r']);
  // a backslash is an ordinary name character in a path that starts with a slash, a separator otherwise
  S.rootPath = '/r/a\\b';
  tm.renderLive(snap('/r/a\\b/c\\d', [kid('a', 'done', 100)]));
  assert.deepEqual(crumbs().map(c => c.textContent), ['a\\b', 'c\\d']);
  S.rootPath = 'C:\\Users';
  tm.renderLive(snap('C:\\Users\\x', [kid('a', 'done', 100)]));
  assert.deepEqual(crumbs().map(c => c.textContent), ['Users', 'x']);
  S.rootPath = null;
  assert.doesNotThrow(() => tm.renderLive(snap('', [kid('a', 'done', 100)])));
  S.rootPath = '/r';
});

test('renderLive: after a drawing error the next call rebuilds everything, whoever called it', () => {
  const three = snap('/r', [kid('a', 'done', 1), kid('b', 'done', 2), kid('c', 'done', 3)]);
  const rebuilt = (kept) => {
    assert.equal(el.treemapContainer.children.filter(c => c.tag === 'svg').length, 1);
    assert.equal(tiles().length, 3);
    assert.deepEqual(tiles().map(g => g.dataset.key).sort(), ['a', 'b', 'c']);
    if (kept) differs(svg(), kept);
  };
  // (a) the first call fails when the svg is appended
  {
    liveSetup();
    const c = el.treemapContainer, orig = c.appendChild;
    let thrown = 0;
    c.appendChild = function (n) { if (n.tag === 'svg' && !thrown) { thrown++; throw new Error('draw'); } return orig.call(this, n); };
    try { assert.throws(() => tm.renderLive(snap('/r', [kid('a', 'done', 1)])), /draw/); } finally { c.appendChild = orig; }
    assert.equal(thrown, 1);
    tm.renderLive(three);
    rebuilt(null);
  }
  // (b) a later call fails while it creates the second new group
  {
    liveSetup();
    tm.renderLive(snap('/r', [kid('a', 'done', 1)]));
    const kept = svg();
    assert.ok(kept);
    const origNS = document.createElementNS;
    let gs = 0, thrown = 0;
    document.createElementNS = (ns, t) => { if (t === 'g' && ++gs === 2) { thrown++; throw new Error('draw'); } return origNS(ns, t); };
    try { assert.throws(() => tm.renderLive(three), /draw/); } finally { document.createElementNS = origNS; }
    assert.equal(thrown, 1);
    tm.renderLive(three);
    rebuilt(kept);
  }
  // (c) the resize path fails while it measures the container
  {
    liveSetup();
    observers.length = 0;
    tm.setupTreemap();
    const cb = observers.at(-1);
    assert.equal(typeof cb, 'function');
    tm.renderLive(snap('/r', [kid('a', 'done', 1)]));
    const kept = svg();
    assert.ok(kept);
    S.liveTree = snap('/r', [kid('a', 'done', 1)]);
    el.chartWrap.style.display = 'flex';
    const c = el.treemapContainer, orig = c.getBoundingClientRect;
    let thrown = 0;
    c.getBoundingClientRect = () => { thrown++; throw new Error('draw'); };
    try { assert.throws(() => cb(), /draw/); } finally { c.getBoundingClientRect = orig; }
    assert.ok(thrown >= 1);
    tm.renderLive(three);
    rebuilt(kept);
  }
});

test('resize while live keeps the live tiles (treemap, bar chart and pie chart observers)', () => {
  liveSetup();
  observers.length = 0;
  tm.setupTreemap(); bar.setupBarchart(); pie.setupPiechart();
  assert.equal(observers.length, 3);
  const live = snap('/r', [kid('a', 'done', 100), kid('b', 'scanning', 10), kid('p', 'pending')]);
  tm.renderLive(live);
  S.liveTree = live;
  assert.equal(tiles().length, 3, 'control: the live tiles are drawn');
  el.chartWrap.style.display = 'flex';
  for (const view of ['barchart', 'piechart', 'treemap']) {
    S.currentView = view;
    for (const cb of observers) cb();
    assert.ok(svg(), 'the live svg is still there in ' + view);
    assert.equal(walk(svg(), hasCls('tm-cell')).length, 3, view);
  }
  S.currentView = 'treemap';
});

test('treemap full view: a full render drops the live svg, so a later live render starts anew', () => {
  liveSetup();
  tm.renderLive(snap('/r', [kid('a', 'done', 100), kid('b', 'done', 100)]));
  const kept = svg();
  assert.ok(kept);
  S.tree = dir('/r', [file('/r/a', 10)]);
  S.scanning = false;
  tm.renderTreemap();   // no initTreemap and no resetLive call: the full render has to do it itself
  assert.ok(!el.treemapContainer.children.includes(kept), 'the live svg is gone');
  S.tree = null;
  S.scanning = true;
  tm.renderLive(snap('/r', [kid('only', 'done', 100)]));
  assert.equal(el.treemapContainer.children.filter(c => c.tag === 'svg').length, 1);
  differs(svg(), kept);
  assert.equal(tiles().length, 1);
  assert.equal(walk(svg(), hasCls('tm-live')).length, 1);
});

test('resize after the scan ended does not draw live tiles', () => {
  liveSetup();
  observers.length = 0;
  tm.setupTreemap();
  const cb = observers.at(-1);
  S.tree = null; S.scanning = false;
  S.liveTree = snap('/r', [kid('a', 'done', 100)]);
  el.chartWrap.style.display = 'flex';
  S.currentView = 'treemap';
  cb();
  assert.equal(el.treemapContainer.children.length, 0);
  S.scanning = true;
  cb();
  assert.equal(tiles().length, 1, 'control: while scanning the same callback draws the tile');
  S.liveTree = null;
});

test('treemap full view: size-0 children are still dropped (the relaxed filter is live-only)', () => {
  liveSetup(false); // pins: the full render resets the live state itself
  S.tree = dir('/r', [file('/r/z', 0), file('/r/f', 10)]);
  S.scanning = false;
  tm.initTreemap();
  tm.renderTreemap();
  const cells = walk(el.treemapContainer, hasCls('tm-cell'));
  assert.equal(cells.length, 1);
  assert.ok(!texts(cells[0]).includes('z'));
  assert.ok(texts(cells[0]).includes('f'));
  S.tree = null;
});

test('treemap full view: the live guard does not hide a real render', () => {
  liveSetup(false); // pins: the full render resets the live state itself
  S.tree = dir('/r', [file('/r/a', 10), file('/r/b', 5)]);
  S.scanning = false;
  tm.initTreemap();
  tm.renderTreemap();
  const cells = walk(el.treemapContainer, hasCls('tm-cell'));
  assert.equal(cells.length, 2);
  assert.ok(cells.every(g => [...g.classes].some(c => /^tm-t\d$/.test(c))));
  assert.equal(walk(el.treemapContainer, hasCls('tm-live')).length, 0);
  S.tree = null;
});

// ── Snapshot intake ──────────────────────────────────────────────────
let _seq = 0;
const live = (children, over = {}) => ({ seq: ++_seq, items: 1, bytes: 1, currentPath: '/r/a', count: { state: 'running', items: 0 }, estimate: null, done: false, liveRoot: '/r', children, ...over });

function intakeEls() {
  freshEls();
  for (const k of ['scanProgressBar', 'scanCurrentSize', 'scanCurrentPath', 'scanNotice', 'scanHeadline', 'btnCancelScan', 'treemapContainer', 'chartBreadcrumb']) el[k] = new FakeEl('div');
}
function setDt(over = {}) {
  Object.assign(globalThis.window.dt, { scan: async () => ({ ok: false, cancelled: true }), scanSnapshot: async () => ({ seq: 1, stale: true }), releaseScan() {}, scanChunk: async () => ({ ok: false }), ...over });
}
// Starts a scan that ends at once (this clears the module state), then puts a running scan in place.
async function begin() {
  intakeEls();
  setDt();
  await scan.triggerScan('/r');
  intakeEls();
  scan.showState('scanning');
  S.scanning = true; S.stopping = false; S.scanId = 'scan-1'; S.scanStart = 1000; S.tree = null; S.rootPath = '/r';
  return scan.createPoll('scan-1');
}
const tileOf = (name) => walk(el.treemapContainer, n => n.dataset && n.dataset.key === name)[0];
const svgOf = () => el.treemapContainer.children.find(c => c.tag === 'svg');
const one = () => [kid('a', 'scanning', 100)];

test('live intake: before 300 ms the snapshot is kept but the view does not switch', async () => {
  const poll = await begin();
  const reply = live(one());
  assert.equal(scan.applySnapshot(poll, reply, 1299), true);
  assert.ok(S.liveTree === reply, 'the reply is kept');
  assert.equal(el.chartWrap.style.display, 'none');
});

test('live intake: the first non-empty snapshot at 300 ms switches to the live view and draws it', async () => {
  const poll = await begin();
  const reply = live(one());
  assert.equal(scan.applySnapshot(poll, reply, 1300), true);
  assert.equal(el.chartWrap.style.display, 'flex');
  assert.equal(el.scanHeader.style.display, 'flex');
  assert.ok(tileOf('a'), 'a tile for the child');
});

test('live intake: an empty children list never switches', async () => {
  const poll = await begin();
  assert.equal(scan.applySnapshot(poll, live([]), 6000), true, 'control: the reply was accepted');
  assert.equal(el.chartWrap.style.display, 'none');
  assert.equal(el.scanHeader.style.display, 'flex', 'control: the scanning header is up');
  assert.equal(svgOf(), undefined);
});

test('live intake: once live, later snapshots update in place', async () => {
  const poll = await begin();
  assert.equal(scan.applySnapshot(poll, live(one()), 1300), true);
  const svg1 = svgOf(), g1 = tileOf('a');
  assert.ok(svg1 && g1, 'control: live after the first');
  const second = live([kid('a', 'done', 500)]);
  assert.equal(scan.applySnapshot(poll, second, 1700), true);
  assert.ok(svgOf() === svg1, 'same svg');
  assert.ok(tileOf('a') === g1, 'same group');
  assert.ok(S.liveTree === second);
  assert.ok(g1.classes.has('tm-live-done'));
  // the view switches only once: later replies never call showState('live') again
  const cl = el.chartWrap.classList, origToggle = cl.toggle;
  let liveToggles = 0;
  cl.toggle = (c, on) => { if (c === 'is-live') liveToggles++; return origToggle(c, on); };
  try {
    assert.equal(scan.applySnapshot(poll, live([kid('a', 'done', 600)]), 2100), true);
    const third = live([kid('a', 'done', 700)]);
    assert.equal(scan.applySnapshot(poll, third, 2500), true);
    assert.equal(liveToggles, 0);
    assert.ok(S.liveTree === third);
    assert.deepEqual(texts(tileOf('a')), ['a', '700'], 'the tile is still updated');
    scan.showState('live');
    assert.equal(liveToggles, 1, 'control: the counter sees a switch');
  } finally { cl.toggle = origToggle; }
});

test('live intake: a rejected reply never reaches the live view', async () => {
  const cases = [
    ['another scan id', (p) => ({ poll: scan.createPoll('other'), reply: live(one()) })],
    ['not scanning', () => { S.scanning = false; return {}; }],
    ['stopping', () => { S.stopping = true; return {}; }],
    ['poll stopped', (p) => { p.stop(); return {}; }],
    ['done', () => ({ reply: live(one(), { done: true }) })],
    ['stale', () => ({ reply: live(one(), { stale: true }) })],
    ['older seq', (p) => { p.lastSeq = 100; return { reply: live(one(), { seq: 5 }) }; }],
  ];
  for (const [name, setup] of cases) {
    const p0 = await begin();
    const o = setup(p0);
    S.liveTree = null;
    const r = scan.applySnapshot(o.poll || p0, o.reply || live(one()), 6000);
    assert.equal(r, false, name);
    assert.ok(S.liveTree === null, name);
    assert.equal(el.chartWrap.style.display, 'none', name);
  }
  const p1 = await begin();
  assert.equal(scan.applySnapshot(p1, live(one()), 6000), true, 'control: the same reply on a good state is accepted');
  assert.equal(el.chartWrap.style.display, 'flex');
});

test('live intake: an accepted reply without a children list updates the bar only', async () => {
  for (const children of [undefined, null, 'abc', { length: 3 }]) {
    const poll = await begin();
    assert.equal(scan.applySnapshot(poll, live(children), 6000), true, String(children));
    assert.equal(el.scanCurrentPath.textContent, '/r/a');
    assert.ok(S.liveTree === null);
    assert.equal(el.chartWrap.style.display, 'none');
  }
});

test('live intake: a drawing error does not stop the progress', async () => {
  const poll = await begin();
  const errors = [];
  const origErr = console.error;
  console.error = (...a) => { errors.push(a); };
  const c = el.treemapContainer, orig = c.appendChild;
  let thrown = 0;
  const boom = new Error('draw');
  c.appendChild = function (n) { if (n.tag === 'svg' && !thrown) { thrown++; throw boom; } return orig.call(this, n); };
  try {
    const reply = live(one(), { currentPath: '/r/first' });
    let r;
    assert.doesNotThrow(() => { r = scan.applySnapshot(poll, reply, 1300); });
    assert.equal(thrown, 1);
    assert.equal(r, true);
    assert.equal(el.scanCurrentPath.textContent, '/r/first');
    assert.equal(errors.length, 1);
    assert.equal(errors[0][0], 'Live view update failed:');
    assert.ok(errors[0][1] === boom, 'the error is passed on to the log');
    const next = live([kid('a', 'done', 1), kid('b', 'done', 2), kid('c', 'done', 3)], { currentPath: '/r/second' });
    assert.equal(scan.applySnapshot(poll, next, 1700), true);
    assert.equal(el.scanCurrentPath.textContent, '/r/second');
    assert.equal(errors.length, 1, 'nothing more is logged');
    assert.equal(el.treemapContainer.children.filter(x => x.tag === 'svg').length, 1);
    assert.equal(walk(el.treemapContainer, hasCls('tm-live')).length, 3);
  } finally {
    c.appendChild = orig;
    console.error = origErr;
  }
});

test('triggerScan: a new scan clears the previous live tree and the live switch before it starts', async () => {
  const poll = await begin();
  assert.equal(scan.applySnapshot(poll, live(one()), 1300), true);
  assert.equal(el.chartWrap.style.display, 'flex', 'control: the first scan is live');
  assert.ok(S.liveTree !== null);
  let atCall;
  setDt({ scan: async () => { atCall = S.liveTree; return { ok: false, cancelled: true }; } });
  await scan.triggerScan('/r');
  assert.ok(atCall === null, 'cleared before the scan call');
  // a second scan, put in place by hand (begin() would clear the state again)
  intakeEls();
  scan.showState('scanning');
  S.scanning = true; S.stopping = false; S.scanId = 'scan-1'; S.scanStart = 1000; S.tree = null; S.rootPath = '/r';
  const poll2 = scan.createPoll('scan-1');
  assert.equal(scan.applySnapshot(poll2, live(one()), 1299), true);
  assert.equal(el.chartWrap.style.display, 'none');
  assert.equal(el.treemapContainer.children.length, 0);
  assert.equal(scan.applySnapshot(poll2, live(one()), 1300), true);
  assert.equal(el.chartWrap.style.display, 'flex');
  assert.ok(svgOf(), 'the new container has an svg');
  assert.ok(tileOf('a'), 'with a tile for the child');
});

// ── Handover and landing view ────────────────────────────────────────
const fed = [];
let lastId = null;
// A snapshot through the real acceptance checks; what the user could see afterwards is recorded.
function feed(id, ms, liveRoot = '/r') {
  const accepted = scan.applySnapshot(scan.createPoll(id), live([kid('a', 'scanning', 100)], { liveRoot }), S.scanStart + ms);
  fed.push({ accepted, shown: el.chartWrap.style.display, live: walk(el.treemapContainer, hasCls('tm-live')).length });
  return accepted;
}
async function start() {
  await begin();
  S.scanning = false; S.scanId = null; S.viewPath = null; S.rootPath = ''; S.currentView = 'tree';
  fed.length = 0; tracked.length = 0; statusLog.length = 0; lastId = null;
}
const FLAT = () => dir('/r', [file('/r/a', 5), file('/r/b', 7)]);
const SINGLE = () => dir('/r', [dir('/r/only', [file('/r/only/f', 5)])]);
// dt.scan feeds a snapshot (when snapshotMs is given) and answers with the chunked tree.
function chunkDt(tree, { snapshotMs, liveRoot, partial, before, after } = {}) {
  const flat = codec.flattenTree(tree);
  setDt({
    scan: async (p, id) => {
      lastId = id;
      if (before) before();
      if (snapshotMs !== undefined) feed(id, snapshotMs, liveRoot);
      if (after) after();
      return { ok: true, scanId: id, nodeCount: flat.nodes.length, chunkCount: codec.chunkCount(flat.nodes.length, 1), ...(partial ? { partial: true } : {}) };
    },
    scanChunk: async (id, i) => ({ ok: true, ...codec.sliceChunk(flat, i, 1) }),
  });
}
const tierCells = () => walk(el.treemapContainer, n => [...n.classes].some(c => /^tm-t\d$/.test(c)));
const crumbTexts = () => el.chartBreadcrumb.children.filter(c => c.classes.has('crumb')).map(c => c.textContent);
function assertListLanding(label) {
  assert.ok(S.tree, label + ': tree set');
  assert.equal(S.currentView, 'tree', label);
  assert.equal(el.treeWrap.style.display, 'flex', label);
  assert.equal(el.chartWrap.style.display, 'none', label);
  assert.equal(el.scanHeader.style.display, 'none', label);
  assert.ok(S.liveTree === null, label + ': liveTree cleared');
  assert.equal(walk(el.treemapContainer, hasCls('tm-live')).length, 0, label);
  assert.equal(S.scanning, false, label);
}
// What the toolbar's Treemap button does.
function openTreemap() {
  S.currentView = 'treemap';
  tm.initTreemap(); scan.showState('chart'); tm.renderTreemap();
}

test('handover: a finished scan after a live view lands in the list; the treemap then opens at the scan root, tier-coloured, not live', async () => {
  await start();
  chunkDt(FLAT(), { snapshotMs: 1000, liveRoot: '/r' });
  await scan.triggerScan('/r');
  assert.deepEqual(fed, [{ accepted: true, shown: 'flex', live: 1 }], 'the live view was up before the end');
  assertListLanding('finished');
  openTreemap();
  assert.ok(tierCells().length > 0, 'tier classes present');
  assert.equal(walk(el.treemapContainer, hasCls('tm-live')).length, 0);
  assert.equal(S.viewPath, null);
});

test('handover: result first, no snapshot at all, still lands in the list with the charts at the scan root', async () => {
  await start();
  chunkDt(FLAT());
  await scan.triggerScan('/r');
  assert.deepEqual(fed, []);
  assertListLanding('no snapshot');
  openTreemap();
  assert.ok(tierCells().length > 0);
  assert.equal(S.viewPath, null);
});

test('handover: result first on a single-child tree opens at the child (rule taken from the final tree)', async () => {
  await start();
  chunkDt(SINGLE());
  await scan.triggerScan('/r');
  assert.deepEqual(fed, []);
  assertListLanding('single child');
  assert.equal(S.viewPath, '/r/only');
});

test('handover: a snapshot that arrived before 300 ms but never switched still gives the single-child chart folder', async () => {
  await start();
  chunkDt(SINGLE(), { snapshotMs: 100, liveRoot: '/r/only' });
  await scan.triggerScan('/r');
  assert.deepEqual(fed, [{ accepted: true, shown: 'none', live: 0 }]);
  assertListLanding('early snapshot');
  assert.equal(S.viewPath, '/r/only');
});

test('handover: single-child live root sets the chart folder to the live root and the breadcrumb leads back', async () => {
  await start();
  chunkDt(SINGLE(), { snapshotMs: 1000, liveRoot: '/r/only' });
  await scan.triggerScan('/r');
  assert.deepEqual(fed, [{ accepted: true, shown: 'flex', live: 1 }]);
  assertListLanding('live root');
  assert.equal(S.viewPath, '/r/only');
  openTreemap();
  assert.deepEqual(crumbTexts(), ['r', 'only']);
});

test("handover: live root equal to the scan root leaves a rescan's chart folder alone", async () => {
  await start();
  S.rootPath = '/r'; S.viewPath = '/r/a';   // the same root: startScanView keeps the folder
  chunkDt(dir('/r', [dir('/r/a', [file('/r/a/x', 5)]), file('/r/b', 7)]), { snapshotMs: 1000, liveRoot: '/r' });
  await scan.triggerScan('/r');
  assert.deepEqual(fed, [{ accepted: true, shown: 'flex', live: 1 }]);
  assertListLanding('rescan');
  assert.equal(S.viewPath, '/r/a');
});

test('handover: a cancelled (partial) result lands in the list, and a partial tree with one visited child and no snapshot keeps the chart folder', async () => {
  await start();
  chunkDt(SINGLE(), { partial: true });
  await scan.triggerScan('/r');
  assert.deepEqual(fed, []);
  assert.equal(S.partial, true, 'control: the result is partial');
  assertListLanding('partial');
  assert.equal(S.viewPath, null);
});

test('handover: a scan that fails after the live view returns to the empty state with nothing left over', async () => {
  await start();
  setDt({ scan: async (p, id) => { lastId = id; feed(id, 1000); return { ok: false, error: 'boom' }; } });
  await scan.triggerScan('/r');
  assert.deepEqual(fed, [{ accepted: true, shown: 'flex', live: 1 }], 'the live view was up');
  assert.equal(el.stateEmpty.style.display, 'flex');
  assert.equal(el.chartWrap.style.display, 'none');
  assert.equal(el.scanHeader.style.display, 'none');
  assert.equal(statusLog.at(-1), 'Error: boom');
  assert.equal(feed(lastId, 1000), false, 'a late snapshot of the failed scan is refused');
  assert.equal(el.chartWrap.style.display, 'none');
});

test('handover: a late snapshot after the end is ignored', async () => {
  await start();
  chunkDt(FLAT(), { snapshotMs: 1000 });
  await scan.triggerScan('/r');
  assertListLanding('before the late snapshot');
  const before = el.treemapContainer.children.length;
  const kids = walk(el.treemapContainer, () => true).length;
  assert.equal(feed(lastId, 1000), false);
  assert.ok(S.liveTree === null);
  assert.equal(el.treemapContainer.children.length, before);
  assert.equal(walk(el.treemapContainer, () => true).length, kids);
  assert.equal(walk(el.treemapContainer, hasCls('tm-live')).length, 0);
});

test('handover: a cancelled single-child scan with a snapshot opens at the live root', async () => {
  await start();
  chunkDt(SINGLE(), { snapshotMs: 1000, liveRoot: '/r/only', partial: true });
  await scan.triggerScan('/r');
  assert.deepEqual(fed, [{ accepted: true, shown: 'flex', live: 1 }]);
  assert.equal(S.partial, true);
  assertListLanding('cancelled');
  assert.equal(S.viewPath, '/r/only');
});

test("handover: a superseded scan leaves the newer scan's live view alone", async () => {
  const held = () => { const h = {}; h.p = new Promise((res, rej) => { h.resolve = res; h.reject = rej; }); return h; };
  const one = file('/r', 5);
  const oneFlat = codec.flattenTree(one);
  for (const exit of ['scanReject', 'scanResult', 'chunkReply', 'chunkReject']) {
    await start();
    const realNow = Date.now;
    let now = 5000;
    Date.now = () => now;
    let oldRun, newRun;
    const oldScan = held(), newScan = held(), chunk = held();
    let scanCalls = 0, chunkCalls = 0;
    setDt({
      scan: () => (++scanCalls === 1 ? oldScan.p : newScan.p),
      scanChunk: () => { chunkCalls++; return chunk.p; },
    });
    try {
      oldRun = scan.triggerScan('/r');
      const oldId = S.scanId;
      if (exit === 'chunkReply' || exit === 'chunkReject') {
        oldScan.resolve({ ok: true, scanId: oldId, nodeCount: 1, chunkCount: 1 });
        for (let i = 0; i < 50 && chunkCalls === 0; i++) await new Promise((r) => setImmediate(r));
        assert.equal(chunkCalls, 1, exit + ': the old scan asked for its chunk');
      }
      now = 5100;
      newRun = scan.triggerScan('/r');
      const newId = S.scanId;
      assert.notEqual(oldId, newId, exit);
      assert.equal(feed(newId, 1000), true, exit);
      assert.deepEqual(fed.at(-1), { accepted: true, shown: 'flex', live: 1 }, exit);
      const lt = S.liveTree, sv = svgOf(), g = tileOf('a');
      assert.ok(lt && sv && g, exit + ': the newer view is up');
      // the old scan ends through the exit of this case
      if (exit === 'scanReject') oldScan.reject(new Error('old failed'));
      else if (exit === 'scanResult') oldScan.resolve({ ok: true, scanId: oldId, nodeCount: 1, chunkCount: 1 });
      else if (exit === 'chunkReply') chunk.resolve({ ok: true, ...codec.sliceChunk(oneFlat, 0, 1) });
      else chunk.reject(new Error('old chunk failed'));
      await oldRun;
      assert.ok(S.liveTree === lt, exit + ': liveTree kept');
      assert.equal(el.chartWrap.style.display, 'flex', exit);
      assert.ok(svgOf() === sv, exit + ': same svg');
      assert.ok(tileOf('a') === g, exit + ': same tile group');
      assert.equal(feed(newId, 1330), true, exit);
      assert.ok(svgOf() === sv, exit + ': updated in the same svg');
      assert.ok(tileOf('a') === g, exit + ': updated in the same group');
    } finally {
      try {
        oldScan.resolve({ ok: false });
        chunk.resolve({ ok: false });
        newScan.resolve({ ok: false, cancelled: true });
        await oldRun;
        await newRun;
      } finally { Date.now = realNow; }
    }
  }
});

test('handover: the final treemap starts without the zoom of the live view', async () => {
  await start();
  tm.setupTreemap();   // attaches the wheel listener to the current container
  let liveTransform = null;
  chunkDt(FLAT(), {
    snapshotMs: 1000,
    before: () => { el.treemapContainer.fire('wheel', { deltaY: -1, clientX: 100, clientY: 100 }); },
    after: () => { liveTransform = svgOf().style.transform; },
  });
  try {
    await scan.triggerScan('/r');
    assert.deepEqual(fed, [{ accepted: true, shown: 'flex', live: 1 }]);
    assert.ok(String(liveTransform).includes('scale(1.12)'), 'control: the live svg was zoomed: ' + liveTransform);
    assertListLanding('zoom');
    openTreemap();
    assert.equal(svgOf().style.transform, 'translate(0px, 0px) scale(1)');
  } finally { tm.initTreemap(); }
});

test('handover: the end of a scan draws no chart, so a broken chart cannot stop the finished status or the event', async () => {
  await start();
  const c = el.treemapContainer, orig = c.getBoundingClientRect;
  chunkDt(FLAT(), {
    snapshotMs: 1000,
    after: () => { c.getBoundingClientRect = () => { throw new Error('draw'); }; },
  });
  try {
    await scan.triggerScan('/r');
  } finally { c.getBoundingClientRect = orig; }
  assert.deepEqual(fed, [{ accepted: true, shown: 'flex', live: 1 }], 'the live view was up');
  assert.ok(S.tree, 'the tree is set');
  assert.equal(S.scanning, false);
  assert.equal(S.currentView, 'tree');
  assert.equal(statusLog.at(-1), 'Scan complete');
  assert.equal(tracked.filter(([n]) => n === 'scan_complete').length, 1);
});

// ── Pins for the live treemap view (details of the drawing code) ─────────────
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

// Runs fn with the container reporting the given size; the size is gone again afterwards.
function withRoom(c, w, h, fn) {
  const orig = c.getBoundingClientRect;
  c.getBoundingClientRect = () => ({ width: w, height: h, left: 0, top: 0, right: w, bottom: h });
  try { return fn(); } finally { c.getBoundingClientRect = orig; }
}

test('liveLayout: nothing to draw gives an empty list', () => {
  assert.deepEqual(tm.liveLayout([], 800, 600), []);
  assert.deepEqual(tm.liveLayout([kid('d', 'done', 0)], 800, 600), []);
  assert.equal(tm.liveLayout([kid('e', 'done', 10)], 800, 600).length, 1, 'control: a sized tile is drawn');
});

test('renderLive: every element is created in the SVG namespace with the expected tag', () => {
  liveSetup();
  const made = [];
  const origNS = document.createElementNS;
  document.createElementNS = (ns, t) => { made.push([ns, t]); return origNS(ns, t); };
  try {
    tm.renderLive(snap('/r', [kid('a', 'done', 100), kid('p', 'pending')]));
  } finally { document.createElementNS = origNS; }
  assert.ok(made.length >= 8, 'control: the svg, defs, pattern, rects, groups and labels were made');
  for (const [ns, t] of made) assert.equal(ns, SVG_NAMESPACE, t);
  assert.deepEqual([...new Set(made.map(([, t]) => t))].sort(), ['defs', 'g', 'pattern', 'rect', 'svg', 'text']);
});

test('renderLive: the zoom reset button sits in front of the svg, and the svg carries zoom and size', () => {
  liveSetup();
  tm.initTreemap();   // zoom 1x
  tm.renderLive(snap('/r', [kid('a', 'done', 100)]));
  assert.deepEqual(el.treemapContainer.children.map(c => c.tag), ['button', 'svg']);
  const btn = el.treemapContainer.children[0];
  assert.equal(btn.classes.has('tm-zoom-reset'), true);
  assert.equal(btn.title, 'Reset zoom  (or double-click map)');
  assert.equal(btn.style.display, 'none', 'not zoomed: the button is hidden');
  const s = svg();
  assert.equal(s.style.transform, 'translate(0px, 0px) scale(1)');
  assert.equal(s.style.transformOrigin, '0 0');
  assert.equal(s.attrs.width, 800);
  assert.equal(s.attrs.height, 600);
  withRoom(el.treemapContainer, 500, 300, () => tm.renderLive(snap('/r', [kid('a', 'done', 100)])));
  same(svg(), s);
  assert.equal(s.attrs.width, 500);
  assert.equal(s.attrs.height, 300);
});

test('renderLive: the hatch pattern for pending tiles has exactly its two bars', () => {
  liveSetup();
  tm.renderLive(snap('/r', [kid('p', 'pending')]));
  const defs = svg().children[0];
  assert.equal(defs.tag, 'defs');
  assert.equal(defs.children.length, 1);
  const pat = defs.children[0];
  assert.equal(pat.tag, 'pattern');
  assert.deepEqual(pat.attrs, { id: 'tm-hatch', width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
  assert.deepEqual(pat.children.map(r => [r.tag, r.attrs]), [
    ['rect', { width: 8, height: 8, fill: '#cbd5e1' }],
    ['rect', { width: 4, height: 8, fill: '#94a3b8' }],
  ]);
});

test('renderLive: a tile group is a cell and a live tile, in that order, with rounded corners', () => {
  liveSetup();
  tm.renderLive(snap('/r', [kid('a', 'done', 100)]));
  const g = cell('a');
  assert.equal(g.className, 'tm-cell tm-live tm-live-done');
  assert.equal(g.children[0].tag, 'rect');
  assert.equal(g.children[0].attrs.rx, 4);
});

test('renderLive: a container exactly 4 px wide or high still draws its tile', () => {
  for (const [w, h] of [[4, 600], [800, 4]]) {
    liveSetup();
    withRoom(el.treemapContainer, w, h, () => tm.renderLive(snap('/r', [kid('a', 'done', 100)])));
    assert.equal(tiles().length, 1, `${w}x${h}`);
  }
  liveSetup();
  withRoom(el.treemapContainer, 3.9, 600, () => tm.renderLive(snap('/r', [kid('a', 'done', 100)])));
  assert.equal(tiles().length, 0, 'control: below 4 px there is no tile');
});

test('renderLive: the name needs a tile wider than 40 and higher than 16, the size one wider than 60 and higher than 46', () => {
  const labels = (w, h) => {
    liveSetup();
    withRoom(el.treemapContainer, w, h, () => tm.renderLive(snap('/r', [kid('a', 'done', 100)])));
    return texts(cell('a'));
  };
  assert.deepEqual(labels(800, 600), ['a', '100'], 'control: a big tile has both labels');
  assert.deepEqual(labels(41, 100), ['a']);
  assert.deepEqual(labels(40, 100), []);
  assert.deepEqual(labels(30, 100), []);
  assert.deepEqual(labels(100, 17), ['a']);
  assert.deepEqual(labels(100, 16), []);
  assert.deepEqual(labels(100, 10), []);
  assert.deepEqual(labels(61, 100), ['a', '100']);
  assert.deepEqual(labels(60, 100), ['a']);
  assert.deepEqual(labels(200, 47), ['a', '100']);
  assert.deepEqual(labels(200, 46), ['a']);
  assert.deepEqual(labels(200, 30), ['a']);
});

test('renderLive: the breadcrumb takes names from paths with trailing separators, and shows nameless paths as they are', () => {
  liveSetup();
  const crumbs = () => el.chartBreadcrumb.children.filter(c => c.classes.has('crumb')).map(c => c.textContent);
  const at = (rootPath, liveRoot) => { S.rootPath = rootPath; tm.renderLive(snap(liveRoot, [kid('a', 'done', 100)])); return crumbs(); };
  try {
    assert.deepEqual(at('/r', '/r/only'), ['r', 'only'], 'control');
    assert.deepEqual(at('/r/', '/r/only/'), ['r', 'only']);
    assert.deepEqual(at('C:\\Users\\', 'C:\\Users\\x\\'), ['Users', 'x']);
    assert.deepEqual(at('/', '/'), ['/']);
    assert.deepEqual(at('/r', '/'), ['r', ''], 'a nameless crumb is empty text');
  } finally { S.rootPath = '/r'; }
});

test('renderLive: a live root that is not a non-empty string adds no crumb', () => {
  liveSetup();
  const crumbs = () => el.chartBreadcrumb.children.filter(c => c.classes.has('crumb')).map(c => c.textContent);
  tm.renderLive(snap('/r/only', [kid('a', 'done', 100)]));
  assert.deepEqual(crumbs(), ['r', 'only'], 'control: a string live root adds its crumb');
  for (const bad of [null, undefined, '', 5, {}]) {
    tm.renderLive(snap(bad, [kid('a', 'done', 100)]));
    assert.deepEqual(crumbs(), ['r'], String(bad));
  }
});

test('treemap full view: the container and the breadcrumb are cleared with an empty string', () => {
  liveSetup(false);
  const recorded = [];
  const orig = Object.getOwnPropertyDescriptor(FakeEl.prototype, 'innerHTML');
  Object.defineProperty(FakeEl.prototype, 'innerHTML', { get() { return ''; }, set(v) { recorded.push(v); this.children = []; this._text = ''; }, configurable: true });
  try {
    S.tree = dir('/r', [file('/r/a', 10)]);
    S.scanning = false;
    tm.initTreemap();
    tm.renderTreemap();
  } finally {
    Object.defineProperty(FakeEl.prototype, 'innerHTML', orig);
    S.tree = null;
  }
  assert.ok(recorded.length >= 2, 'control: both were cleared');
  assert.deepEqual(recorded.filter(v => v !== ''), []);
});

// ── bar chart and pie chart resize rule, final-tree path rule, busy toolbar, error log ─────────
test('resize: the bar chart and the pie chart redraw only when their chart is visible, current, and a tree exists', () => {
  liveSetup();
  observers.length = 0;
  tm.setupTreemap(); bar.setupBarchart(); pie.setupPiechart();
  const [, barCb, pieCb] = observers;
  const sentinel = new FakeEl('div');
  const redrew = (cb, { view, display, tree }) => {
    el.treemapContainer.children = [sentinel];
    el.chartWrap.style.display = display;
    S.currentView = view;
    S.tree = tree;
    cb();
    return !el.treemapContainer.children.includes(sentinel);
  };
  const T = dir('/r', [file('/r/a', 10), file('/r/b', 20)]);
  S.scanning = false;
  try {
    for (const [name, cb, own, other, cls] of [['bar chart', barCb, 'barchart', 'piechart', 'bc-wrap'], ['pie chart', pieCb, 'piechart', 'barchart', 'pc-wrap']]) {
      assert.equal(redrew(cb, { view: own, display: 'flex', tree: T }), true, name + ': control, everything true redraws');
      assert.equal(walk(el.treemapContainer, hasCls(cls)).length, 1, name + ': the chart is drawn');
      assert.equal(redrew(cb, { view: own, display: 'none', tree: T }), false, name + ': hidden chart area');
      assert.equal(redrew(cb, { view: 'treemap', display: 'flex', tree: T }), false, name + ': another view');
      assert.equal(redrew(cb, { view: other, display: 'flex', tree: T }), false, name + ': the other chart view');
      assert.equal(redrew(cb, { view: other, display: 'none', tree: T }), false, name + ': neither');
      assert.equal(redrew(cb, { view: own, display: 'flex', tree: null }), false, name + ': no tree');
    }
  } finally {
    S.tree = null; S.currentView = 'treemap'; S.scanning = true;
  }
});

test('liveViewPath: a finished tree whose root has no children list gives null and does not throw', () => {
  for (const children of [null, undefined]) {
    let r;
    assert.doesNotThrow(() => {
      r = liveView.liveViewPath({ snapshotLiveRoot: undefined, tree: { path: '/r', isDir: false, children }, partial: false, rootPath: '/r' });
    });
    assert.equal(r, null);
  }
});

test('setToolbarBusy: switching busy off for buttons that never were busy leaves their titles alone', () => {
  freshEls();
  S.tree = SOME_TREE(); S.rootPath = '/r'; S.stopping = false;
  try {
    scan.setToolbarBusy(false);
    VIEW_BTNS.forEach((k, i) => assert.equal(el[k].title, VIEW_TITLES[i], k));
  } finally {
    S.tree = null;
  }
});
