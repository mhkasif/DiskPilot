'use strict';
// Final treemap: entries too small to draw go into a "more" tile; the page split and the page layout.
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
const docListeners = {};
globalThis.document = {
  createElement: t => new FakeEl(t), createElementNS: (ns, t) => new FakeEl(t), getElementById: () => null,
  addEventListener(type, fn) { (docListeners[type] ??= []).push(fn); },
};
globalThis.window = { innerWidth: 1000, innerHeight: 800, dt: { trackEvent() {} } };
globalThis.sessionStorage = { setItem() {}, getItem() {} };
const observers = [];
globalThis.ResizeObserver = class { constructor(cb) { observers.push(cb); } observe() {} };

let tm, nav, el, S, fmt;
test.before(async () => {
  S = (await import(STUBS + 'state.js')).S;
  el = (await import(STUBS + 'elements.js')).el;
  fmt = (await import(STUBS + 'format.js')).fmt;
  tm = await import(JS + 'treemap.js');
  nav = await import(JS + 'chartNav.js');
  // The zoom and pan listeners attach to the container once, so every test reuses this one.
  el.treemapContainer = new FakeEl('div');
  el.treemapContainer.getBoundingClientRect = function () { return this.rect; };
  tm.setupTreemap();
});

// ── helpers ───────────────────────────────────────────────────────────────────
const W0 = 1252, H0 = 595;   // about the map in the owner's screenshot
const mk = (name, size, extra = {}) => ({ name, size, path: '/r/' + name, isDir: false, ...extra });
const rep = (n, size, tag) => Array.from({ length: n }, (_, i) => mk(`${tag}${String(i).padStart(6, '0')}`, size));
const sumSize = nodes => nodes.reduce((t, n) => t + n.size, 0);
const minSide = c => Math.min(c.w, c.h);
const isOk = c => minSide(c) >= tm.MORE_MIN_SIDE - 1e-9;
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;

// The oracle for today's layout: squarify of the size-descending items, areas proportional to the sizes.
function prop(nodes, W, H) {
  const sorted = [...nodes].sort((a, b) => b.size - a.size);
  const total = sumSize(sorted);
  const items = sorted.map(n => ({ node: n, area: (n.size / total) * W * H }));
  const out = [];
  tm.squarify(items, 0, 0, W, H, out);
  return out;
}

// Every page of a split must be covered exactly once: the shown nodes of all pages are the input, no repeats,
// and page i+1 holds exactly what page i left over.
function assertCoverage(nodes, pages) {
  const seen = new Set();
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    assert.ok(p.shown.length >= 1, `page ${i} shows nothing`);
    for (const n of p.shown) { assert.ok(!seen.has(n), `${n.name} shown twice`); seen.add(n); }
    const next = pages[i + 1];
    if (next) assert.deepEqual(next.shown.concat(next.rest), p.rest, `page ${i + 1} is not the rest of page ${i}`);
    else assert.equal(p.rest.length, 0, 'last page must have nothing left over');
  }
  assert.equal(seen.size, nodes.length, 'nodes lost or invented');
  for (const n of nodes) assert.ok(seen.has(n), `${n.name} is on no page`);
}

function assertAllOk(pages, W, H) {
  pages.forEach((p, i) => {
    for (const c of tm.pageCells(p, W, H)) assert.ok(isOk(c), `page ${i}: cell ${c.node ? c.node.name : 'more'} is ${c.w} x ${c.h}`);
  });
}

// ── Task 1: foldPages / pageCells ─────────────────────────────────────────────

test('row 1: three big entries and 5,000 tiny ones: page 0 shows the big ones and a more tile', () => {
  const nodes = [...rep(3, 20.3e6, 'big'), ...rep(5000, 40e3, 'tiny')];
  // Precondition: today's layout leaves cells too small to draw.
  const today = prop(nodes, W0, H0);
  assert.ok(today.filter(c => !isOk(c)).length > 4000, 'precondition: the old layout has thousands of cells below the minimum');

  const pages = tm.foldPages(nodes, W0, H0);
  assert.deepEqual(pages[0].shown.map(n => n.name).sort(), ['big000000', 'big000001', 'big000002']);
  const cells = tm.pageCells(pages[0], W0, H0);
  assert.ok(cells.every(isOk));
  const more = cells.filter(c => c.more);
  assert.equal(more.length, 1);
  assert.equal(more[0].more.count, pages[0].rest.length);
  assert.equal(more[0].more.bytes, sumSize(pages[0].rest));
  assert.equal(more[0].node, null);
  assertCoverage(nodes, pages);
});

test('row 2: 5,000 equal entries: every page shows something, all cells fit, few pages', () => {
  const nodes = rep(5000, 1, 'e');
  const pages = tm.foldPages(nodes, W0, H0);
  assertCoverage(nodes, pages);
  assertAllOk(pages, W0, H0);
  assert.ok(pages.length <= 3, `${pages.length} pages`);
});

test('row 3: a tile above 256 px2 but thinner than 16 px is folded, not drawn', () => {
  const nodes = [mk('dom', 1e9), ...rep(5, 6e5, 'mid'), ...rep(200, 1e3, 'low')];
  // Precondition on today's layout: the 6e5 cells are at least 256 px2 and thinner than 16 px.
  const mids = prop(nodes, W0, H0).filter(c => c.node.name.startsWith('mid'));
  assert.ok(mids.length === 5 && mids.every(c => c.w * c.h >= 256 && minSide(c) < 16),
    'precondition: ' + JSON.stringify(mids.map(c => [c.w * c.h, minSide(c)])));
  const pages = tm.foldPages(nodes, W0, H0);
  assertCoverage(nodes, pages);
  assertAllOk(pages, W0, H0);
});

test('row 4: a huge entry beside a thousand tiny ones: the more tile is at least the strip minimum thick', () => {
  const nodes = [mk('huge', 1e12), ...rep(1000, 1, 't')];
  const pages = tm.foldPages(nodes, W0, H0);
  const cells = tm.pageCells(pages[0], W0, H0);
  assert.equal(cells.length, 2);
  assert.ok(cells.every(isOk));
  const more = cells.find(c => c.more);
  assert.ok(minSide(more) >= tm.MORE_STRIP_MIN - 1e-9, `more tile ${more.w} x ${more.h}`);
  assert.equal(cells.find(c => !c.more).node.name, 'huge');
});

test('row 5: nothing to fold: one page, no more tile, today\'s layout', () => {
  const nodes = [...rep(20, 10e6, 'a'), ...rep(3, 20.3e6, 'b')];
  const pages = tm.foldPages(nodes, W0, H0);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].rest.length, 0);
  const cells = tm.pageCells(pages[0], W0, H0);
  const want = prop(nodes, W0, H0);
  assert.equal(cells.length, want.length);
  cells.forEach((c, i) => {
    assert.equal(c.more, null);
    assert.equal(c.node, want[i].node);
    for (const k of ['x', 'y', 'w', 'h']) assert.ok(near(c[k], want[i][k]), `${k} of cell ${i}`);
  });
});

test('row 6: a single entry fills the map', () => {
  const nodes = [mk('only', 123)];
  const pages = tm.foldPages(nodes, W0, H0);
  assert.equal(pages.length, 1);
  const cells = tm.pageCells(pages[0], W0, H0);
  assert.equal(cells.length, 1);
  assert.deepEqual([cells[0].x, cells[0].y, cells[0].w, cells[0].h], [0, 0, W0, H0]);
});

test('row 7: small maps keep today\'s layout; the boundary is 56 and 168 px', () => {
  const mixed = Array.from({ length: 50 }, (_, i) => mk('m' + i, 1 + (i * 7919) % 1000));
  for (const [W, H] of [[55, 600], [600, 55], [167, 100]]) {
    const pages = tm.foldPages(mixed, W, H);
    assert.equal(pages.length, 1, `${W}x${H}`);
    assert.equal(pages[0].shown.length, 50);
    const cells = tm.pageCells(pages[0], W, H);
    const want = prop(mixed, W, H);
    assert.equal(cells.length, want.length);
    cells.forEach((c, i) => {
      assert.equal(c.node, want[i].node);
      for (const k of ['x', 'y', 'w', 'h']) assert.ok(near(c[k], want[i][k]), `${W}x${H} ${k} of cell ${i}`);
    });
  }
  const equal = rep(50, 1, 'q');
  // 168 x 56 is just past the guard and folds. 56 x 168 is too: but a strip there is only 56 px wide, and the
  // label ("49 more") needs more, so that page is the plain layout with no more tile.
  const wide = tm.foldPages(equal, 168, 56);
  assert.ok(wide.length > 1, '168x56 folds');
  assertCoverage(equal, wide);
  assertAllOk(wide, 168, 56);
  const tall = tm.foldPages(equal, 56, 168);
  assert.equal(tall.length, 1, '56x168 shows everything on one page');
  assert.equal(tall[0].rest.length, 0);
  assertCoverage(equal, tall);
  // A tall map wide enough for the label folds.
  const wider = tm.foldPages(equal, 80, 240);
  assert.ok(wider.length > 1, '80x240 folds');
  assertCoverage(equal, wider);
  assertAllOk(wider, 80, 240);
});

test('row 8: seeded property over inputs and map sizes', () => {
  const inputs = {
    heavyTail: Array.from({ length: 3000 }, (_, i) => mk('h' + i, Math.floor(1e9 / Math.pow(i + 1, 1.5)) + 1)),
    row3: [mk('dom', 1e9), ...rep(5, 6e5, 'mid'), ...rep(200, 1e3, 'low')],
    equal2000: rep(2000, 1, 'e'),
    row1: [...rep(3, 20.3e6, 'big'), ...rep(5000, 40e3, 'tiny')],
  };
  for (const [name, nodes] of Object.entries(inputs)) {
    for (const [W, H] of [[1252, 595], [800, 600], [168, 56], [120, 360], [300, 60]]) {
      const pages = tm.foldPages(nodes, W, H);
      try {
        assertCoverage(nodes, pages);
        assertAllOk(pages, W, H);
      } catch (err) {
        err.message = `${name} @ ${W}x${H}: ${err.message}`;
        throw err;
      }
    }
  }
});

test('row 9: 100,000 equal entries: bounded work per layout call', () => {
  const nodes = rep(100000, 1, 'n');
  const sizes = [];
  const spy = (items, ...rest) => { sizes.push(items.length); return tm.squarify(items, ...rest); };
  const t0 = Date.now();
  const pages = tm.foldPages(nodes, W0, H0, spy);
  tm.pageCells(pages[0], W0, H0, spy);
  const ms = Date.now() - t0;
  const cap = Math.floor(W0 * H0 / (tm.MORE_MIN_SIDE * tm.MORE_MIN_SIDE));
  assert.equal(cap, 2909);
  assert.ok(sizes.length > 0 && Math.max(...sizes) <= cap, `largest call ${Math.max(...sizes)}`);
  assert.ok(ms < 2000, `${ms} ms`);
  assertCoverage(nodes, pages);
});

// ── Task 2: drawing the page, the more tile and the pseudo crumbs ─────────────
const walk = (n, pred, out = []) => { if (pred(n)) out.push(n); n.children.forEach(c => walk(c, pred, out)); return out; };
const cls = c => n => n.classes.has(c);
const group = (name, size, over = {}) => mk(name, size, { isDir: true, children: [mk(name + '-f', size)], ...over });
const fmtN = n => n.toLocaleString('en-US');

const SHOT_NODES = () => [group('big0', 20.3e6), group('big1', 20.3e6), group('big2', 20.3e6), ...rep(5000, 40e3, 'tiny')];
// SHOT plus 20,000 more entries: at most 2,909 entries are shown per page, so this needs many pages.
const DEEP_NODES = () => [...SHOT_NODES(), group('sub', 41e3), ...rep(20000, 1e3, 'low')];

function setup(nodes, w = W0, h = H0) {
  const root = { name: 'r', path: '/r', isDir: true, size: sumSize(nodes), children: nodes };
  S.tree = root; S.viewPath = null; S.tmMoreDepth = 0;
  el.treemapContainer.children = [];
  el.treemapContainer.rect = { width: w, height: h, left: 0, top: 0 };
  el.chartBreadcrumb = new FakeEl('div');
  el.tooltip = new FakeEl('div'); el.tooltip.style.display = 'none';
  el.ctxMenu = new FakeEl('div'); el.ctxMenu.style.display = 'none'; el.ctxMenu.querySelectorAll = () => [];
  el.chartWrap = new FakeEl('div');
  return root;
}
const cells = () => walk(el.treemapContainer, cls('tm-cell'));
const moreCell = () => cells().find(cls('tm-more'));
const textsOf = g => g.children.filter(c => c.tag === 'text').map(c => c.textContent);
const cellNamed = name => cells().find(g => textsOf(g)[0] === name);
// The crumbs that can be clicked (all but the current one), and the texts of all crumbs.
const crumbEls = () => el.chartBreadcrumb.children.filter(c => c.classes.has('crumb') && !c.classes.has('current'));
const crumbs = () => crumbEls().map(c => c.textContent);
const labels = () => el.chartBreadcrumb.children.filter(c => !c.classes.has('crumb-sep')).map(c => c.textContent);
const smaller = n => `${fmtN(n)} smaller items`;

test('t2 row 1: the more tile is drawn with its count and size, and no tile is 0 px', () => {
  const nodes = SHOT_NODES();
  setup(nodes);
  const P = tm.foldPages(nodes, W0, H0);
  tm.renderTreemap();
  for (const n of ['big0', 'big1', 'big2']) assert.ok(cellNamed(n), n);
  const more = cells().filter(cls('tm-more'));
  assert.equal(more.length, 1);
  assert.deepEqual(textsOf(more[0]), [`${fmtN(P[0].rest.length)} more`, fmt(sumSize(P[0].rest))]);
  for (const r of walk(el.treemapContainer, n => n.tag === 'rect')) {
    assert.ok(r.attrs.width > 0 && r.attrs.height > 0, JSON.stringify(r.attrs));
  }
});

test('t2 row 2: the more tile is dashed when any folded entry is incomplete', () => {
  const nodes = SHOT_NODES();
  setup(nodes);
  const P = tm.foldPages(nodes, W0, H0);
  const mid = P[0].rest[Math.floor(P[0].rest.length / 2)];
  mid.incomplete = true;
  try {
    tm.renderTreemap();
    assert.ok(moreCell().classes.has('is-incomplete'));
  } finally { delete mid.incomplete; }
  tm.renderTreemap();
  assert.ok(!moreCell().classes.has('is-incomplete'));
});

test('t2 row 3: clicking the more tile opens the next level, with a crumb per level', () => {
  const nodes = DEEP_NODES();
  setup(nodes);
  const P = tm.foldPages(nodes, W0, H0);
  assert.ok(P.length >= 3, 'precondition: at least three pages');
  tm.renderTreemap();
  assert.deepEqual(labels(), ['r']);   // only the folder, as the current crumb
  moreCell().fire('click');
  assert.equal(S.tmMoreDepth, 1);
  assert.deepEqual(crumbs(), ['r']);
  assert.deepEqual(labels(),
    ['r', smaller(P[0].rest.length)]);
  assert.ok(el.chartBreadcrumb.children.at(-1).classes.has('current'));
  moreCell().fire('click');
  assert.equal(S.tmMoreDepth, 2);
  assert.deepEqual(labels(),
    ['r', smaller(P[0].rest.length), smaller(P[1].rest.length)]);
  // Known-open: this guard is not reached in the real event order. In a browser mouseup clears the pan flag
  // before click fires (same as for folder tiles), so a click that ends a pan does act. This test fires click
  // while the flag is still set and so only pins the handler's own check.
  el.treemapContainer.fire('mousedown', { button: 0, clientX: 10, clientY: 10 });
  for (const fn of docListeners.mousemove) fn({ clientX: 100, clientY: 100, buttons: 1 });
  moreCell().fire('click');
  assert.equal(S.tmMoreDepth, 2);
  for (const fn of docListeners.mouseup) fn({});
});

test('t2 row 4: right-click on the more tile never opens the menu and closes an open one', () => {
  const nodes = SHOT_NODES();
  setup(nodes);
  tm.renderTreemap();
  const e1 = cellNamed('big0').fire('contextmenu');
  assert.equal(el.ctxMenu.style.display, 'block');   // null control: a folder tile shows the menu
  assert.ok(e1.defaultPrevented);
  const e2 = moreCell().fire('contextmenu');
  assert.equal(el.ctxMenu.style.display, 'none');
  assert.ok(e2.defaultPrevented);
});

test('t2 row 5: crumbs go back a level; a folder inside a level opens normally', () => {
  const nodes = DEEP_NODES();
  setup(nodes);
  const P = tm.foldPages(nodes, W0, H0);
  tm.renderTreemap();
  moreCell().fire('click'); moreCell().fire('click');
  assert.equal(S.tmMoreDepth, 2);
  crumbEls()[1].fire('click');   // the first pseudo crumb
  assert.equal(S.tmMoreDepth, 1);
  assert.deepEqual(labels(),
    ['r', smaller(P[0].rest.length)]);
  moreCell().fire('click');
  crumbEls()[0].fire('click');   // the folder crumb
  assert.equal(S.tmMoreDepth, 0);
  assert.deepEqual(crumbs(), []);
  assert.equal(labels().length, 1);
  // 'sub' is the first entry of level 1
  moreCell().fire('click');
  assert.equal(S.tmMoreDepth, 1);
  // 'sub' is the only folder on level 1 and its tile is too small for a label
  cells().find(g => !g.classes.has('tm-more') && g.listeners.click).fire('click');
  assert.equal(S.viewPath, '/r/sub');
  assert.equal(S.tmMoreDepth, 0);
});

test('t2 row 6: a depth past the last level is clamped and written back; entering the chart resets it', () => {
  const nodes = SHOT_NODES();
  setup(nodes);
  const P = tm.foldPages(nodes, W0, H0);
  assert.ok(P.length >= 2);
  S.tmMoreDepth = 9;
  tm.renderTreemap();
  assert.equal(S.tmMoreDepth, P.length - 1);
  assert.equal(crumbs().length, P.length - 1);   // all but the current crumb can be clicked
  assert.equal(labels().length, P.length);
  assert.equal(cells().some(g => textsOf(g)[0] === 'big0'), false);   // not level 0
  tm.initTreemap();
  assert.equal(S.tmMoreDepth, 0);
});

test('t2 row 7: resize keeps a level that still exists and drops to level 0 on a small map', () => {
  const nodes = DEEP_NODES();
  setup(nodes);
  S.currentView = 'treemap';   // a resize only redraws the treemap when it is the chart on show
  try {
    tm.renderTreemap();
    moreCell().fire('click');
    assert.equal(S.tmMoreDepth, 1);
    el.treemapContainer.rect = { width: 1000, height: 500, left: 0, top: 0 };
    observers[0]();
    assert.equal(S.tmMoreDepth, 1);
    assert.equal(labels().length, 2);
    el.treemapContainer.rect = { width: 50, height: 500, left: 0, top: 0 };
    observers[0]();
    assert.equal(S.tmMoreDepth, 0);
    assert.equal(labels().length, 1);
  } finally { S.currentView = 'tree'; }
});

test('t2 row 8: the colour tier follows the share of the whole folder', () => {
  const nodes = [...rep(20, 10e6, 'a'), ...rep(3, 20.3e6, 'b')];
  setup(nodes);
  tm.renderTreemap();
  const total = sumSize(nodes);
  const tierOf = n => { const p = n.size / total * 100; return p >= 50 ? 1 : p >= 20 ? 2 : p >= 5 ? 3 : 4; };
  const wantCount = [0, 0, 0, 0, 0];
  for (const n of nodes) wantCount[tierOf(n)]++;
  for (const t of [1, 2, 3, 4]) {
    assert.equal(cells().filter(cls(`tm-t${t}`)).length, wantCount[t], `tier ${t}`);
  }
  assert.ok(wantCount[3] === 3 && wantCount[4] === 20, 'precondition: the tiers differ by size');
  const shot = SHOT_NODES();
  setup(shot);
  tm.renderTreemap();
  const shotTotal = sumSize(shot);
  assert.ok(20.3e6 / shotTotal * 100 >= 5 && 20.3e6 / shotTotal * 100 < 20, 'share of a big node is in tier 3');
  for (const n of ['big0', 'big1', 'big2']) assert.ok(cellNamed(n).classes.has('tm-t3'), n);
  assert.ok([...moreCell().classes].every(c => !/^tm-t\d$/.test(c)), 'the more tile has no tier');
});

test('t2 row 9: buildBreadcrumb with three arguments is unchanged', () => {
  const box = new FakeEl('div');
  const picked = [];
  nav.buildBreadcrumb(box, [{ name: '', path: '/' }, { name: 'a', path: '/a' }, { name: 'b', path: '/a/b' }], n => picked.push(n.path));
  assert.deepEqual(box.children.map(c => [c.className, c.textContent]),
    [['crumb', '/'], ['crumb-sep', ' ›'], ['crumb', 'a'], ['crumb-sep', ' ›'], ['crumb current', 'b']]);
  box.children[2].fire('click');
  assert.deepEqual(picked, ['/a']);
  nav.buildBreadcrumb(box, [{ name: 'r', path: '/r' }], () => {}, []);
  assert.deepEqual(box.children.map(c => c.className), ['crumb current']);
});

test('t2 row 10: a name with markup is shown literally', () => {
  const nodes = [mk('<b>x</b>', 30e6), mk('plain', 20e6)];
  setup(nodes);
  tm.renderTreemap();
  const g = cells().find(c => textsOf(c)[0] === '<b>x</b>');
  assert.ok(g);
  assert.equal(walk(el.treemapContainer, n => n.tag === 'b').length, 0);
  g.fire('mouseenter');
  assert.equal(walk(el.tooltip, cls('tt-name'))[0].textContent, '<b>x</b>');
});

test('t2 row 11: a render that draws nothing leaves no pseudo crumbs and keeps the depth', () => {
  const nodes = DEEP_NODES();
  setup(nodes);
  tm.renderTreemap();
  moreCell().fire('click');
  assert.equal(S.tmMoreDepth, 1);
  el.treemapContainer.rect = { width: 3, height: 3, left: 0, top: 0 };
  tm.renderTreemap();
  assert.equal(S.tmMoreDepth, 1);
  assert.equal(labels().length, 1);
  el.treemapContainer.rect = { width: W0, height: H0, left: 0, top: 0 };
  tm.renderTreemap();
  assert.equal(S.tmMoreDepth, 1);
  assert.equal(labels().length, 2);
  S.tree.children = [mk('zero', 0)];
  tm.renderTreemap();
  assert.equal(walk(el.treemapContainer, cls('tm-empty'))[0].textContent, 'No items to display');
  assert.equal(S.tmMoreDepth, 1);
  assert.equal(labels().length, 1);
});

test('t2 row 12: hovering the more tile shows its count and size, without a path', () => {
  const nodes = SHOT_NODES();
  setup(nodes);
  const P = tm.foldPages(nodes, W0, H0);
  tm.renderTreemap();
  moreCell().fire('mouseenter');
  assert.equal(el.tooltip.style.display, 'block');
  assert.equal(walk(el.tooltip, cls('tt-name'))[0].textContent, `${fmtN(P[0].rest.length)} more`);
  assert.ok(walk(el.tooltip, cls('tt-meta'))[0].textContent.startsWith(fmt(sumSize(P[0].rest))));
  assert.equal(walk(el.tooltip, cls('tt-path')).length, 0);
  moreCell().fire('mouseleave');
  assert.equal(el.tooltip.style.display, 'none');
  cellNamed('big0').fire('mouseenter');   // null control: a folder tile shows its path
  assert.equal(walk(el.tooltip, cls('tt-path'))[0].textContent, '/r/big0');
});

test('t2 row 13: right-click on the more tile with no menu open leaves the menu closed', () => {
  setup(SHOT_NODES());
  tm.renderTreemap();
  assert.equal(el.ctxMenu.style.display, 'none');
  const e = moreCell().fire('contextmenu');
  assert.equal(el.ctxMenu.style.display, 'none');
  assert.ok(e.defaultPrevented);
});

// ── Part G fix round 1 ────────────────────────────────────────────────────────
// The more tile keeps its whole label: the count line and the size line, never shortened.
// _truncate keeps floor((w - 16) / 7.5) characters, so a label of n characters needs a tile of 16 + 7.5 n px.
const needPx = chars => 16 + 7.5 * chars;
const fitsTile = (text, g) => {
  const rect = g.children.find(c => c.tag === 'rect');
  const w = Number(rect.attrs.width) + 3;   // the drawn rect is the cell minus 1.5 px on each side
  return Math.max(3, Math.floor((w - 16) / (12.5 * 0.6))) >= text.length;
};
const labelOf = g => g.children.filter(c => c.tag === 'text');
const textOfClass = (g, c) => labelOf(g).find(t => t.classes.has(c));

function assertWholeLabel(nodes, W, H, what) {
  setup(nodes, W, H);
  const P = tm.foldPages(nodes, W, H);
  tm.renderTreemap();
  const more = moreCell();
  assert.ok(more, `${what}: no more tile on page 0`);
  const count = P[0].rest.length;
  const name = textOfClass(more, 'tm-name'), size = textOfClass(more, 'tm-size');
  assert.ok(name && size, `${what}: name and size are both drawn`);
  assert.equal(name.textContent, `${fmtN(count)} more`, what);
  assert.equal(size.textContent, fmt(sumSize(P[0].rest)), what);
  assert.ok(fitsTile(name.textContent, more), `${what}: the name would be cut`);
  assert.ok(fitsTile(size.textContent, more), `${what}: the size would be cut`);
  return P;
}

test('fix F1 (a): a thousand tiny entries beside a huge one: whole label on a wide and on a tall map', () => {
  const nodes = [mk('huge', 1e12), ...rep(1000, 1, 't')];
  assertWholeLabel(nodes, 1252, 595, 'wide');
  assertWholeLabel(nodes, 595, 1252, 'tall');
  // The text is the whole `1,000 more` (not `1,00…`).
  setup(nodes, 1252, 595); tm.renderTreemap();
  assert.equal(textOfClass(moreCell(), 'tm-name').textContent, '1,000 more');
  assert.equal(textOfClass(moreCell(), 'tm-size').textContent, fmt(1000));
});

test('fix F1 (b): four big entries and 2,345 mid ones: whole label', () => {
  const nodes = [...rep(4, 5e9, 'b'), ...rep(2345, 1e4, 'm')];
  assertWholeLabel(nodes, 1252, 595, 'wide');
  assertWholeLabel(nodes, 595, 1252, 'tall');
});

test('fix F1 (c): a six-digit count has its whole label', () => {
  const nodes = [mk('huge', 1e12), ...rep(123456, 1, 't')];
  const P = assertWholeLabel(nodes, 1252, 595, 'wide');
  assert.equal(P[0].rest.length, 123456);
  assertWholeLabel(nodes, 595, 1252, 'tall');
});

test('fix F1 (d): null control: SHOT keeps its proportional strip and its label', () => {
  const nodes = SHOT_NODES();
  const P = assertWholeLabel(nodes, W0, H0, 'shot');
  const more = tm.pageCells(P[0], W0, H0).find(c => c.more);
  const pageBytes = sumSize(P[0].shown) + sumSize(P[0].rest);
  assert.ok(near(more.w, sumSize(P[0].rest) / pageBytes * W0, 1e-6), `strip ${more.w}`);
  assert.ok(more.w > 500, 'precondition: far above the minimum, so the label rule does not change it');
});

// The size line can be longer than the count line: the strip is as wide as the longer of the two.
test('fix round 2: a long size text next to a short count sets the minimum strip width', () => {
  const nodes = [mk('huge', 1e12), ...rep(3, 1e8, 's')];
  const P = tm.foldPages(nodes, W0, H0);
  const restBytes = sumSize(P[0].rest);
  const countLine = `${fmtN(P[0].rest.length)} more`;
  assert.equal(P[0].rest.length, 3, 'precondition: three entries are folded');
  assert.ok(fmt(restBytes).length > countLine.length, `precondition: size text ${fmt(restBytes)} is longer than ${countLine}`);
  const need = Math.ceil(16 + fmt(restBytes).length * 12.5 * 0.6) + 1;   // the width formula, written out again
  assert.ok(need > 56 && need > Math.ceil(16 + countLine.length * 12.5 * 0.6) + 1, 'precondition: the size line decides the width');
  assert.ok(restBytes / sumSize(nodes) * W0 < need, 'precondition: the proportional strip is below the label width');
  const strip = tm.pageCells(P[0], W0, H0).find(c => c.more);
  assert.ok(strip.w >= need, `strip ${strip.w} is thinner than the ${need} px the size line needs`);
  assert.ok(near(strip.w, need, 1e-9), 'the strip is exactly at that minimum');
  setup(nodes, W0, H0); tm.renderTreemap();
  const size = textOfClass(moreCell(), 'tm-size');
  assert.equal(size.textContent, fmt(restBytes));
  assert.ok(fitsTile(size.textContent, moreCell()), 'the size text would be cut');
});

// The shown set of every page is covered, every cell with a more tile next to it is ok, and the label fits.
function assertPagesWhole(nodes, W, H) {
  const pages = tm.foldPages(nodes, W, H);
  assertCoverage(nodes, pages);
  for (const [i, p] of pages.entries()) {
    const cells = tm.pageCells(p, W, H);
    const more = cells.find(c => c.more);
    assert.equal(!!more, p.rest.length > 0, `page ${i}: more tile iff something is left`);
    if (!more) continue;
    for (const c of cells) assert.ok(isOk(c), `${W}x${H} page ${i}: ${c.w} x ${c.h} next to a strip`);
    const chars = Math.max(`${fmtN(more.more.count)} more`.length, fmt(more.more.bytes).length);
    // The label runs along the strip's width (its thickness on a wide map).
    assert.ok(more.w >= needPx(chars) && more.h >= MIN_H, `${W}x${H} page ${i}: strip ${more.w} x ${more.h} for ${chars} chars`);
  }
  return pages;
}
const MIN_H = 47;   // a tile this high and 61 wide draws both lines

test('fix F1 (e)/(f): maps just above the small-map guard with a long tail: a valid more page or the plain layout', () => {
  const tails = [
    [mk('huge', 1e12), ...rep(1000, 1, 't')],
    [...rep(3, 20.3e6, 'big'), ...rep(5000, 40e3, 'tiny')],
    rep(2000, 1, 'e'),
  ];
  const maps = [[56, 168], [57, 170], [70, 200], [100, 300], [168, 56], [170, 57], [200, 70], [300, 100], [300, 60]];
  for (const nodes of tails) {
    for (const [W, H] of maps) {
      const pages = tm.foldPages(nodes, W, H);
      assertCoverage(nodes, pages);
      try { assertPagesWhole(nodes, W, H); } catch (err) { err.message = `${W}x${H} ${nodes.length}: ${err.message}`; throw err; }
    }
  }
  // A tall map narrower than the label cannot hold a more tile at all: one plain page, no more tile.
  const narrow = tm.foldPages(rep(2000, 1, 'e'), 56, 168);
  assert.equal(narrow.length, 1);
  assert.equal(narrow[0].rest.length, 0);
  assert.equal(narrow[0].shown.length, 2000);
  // Null control: the same entries on a wide map of the same size do fold.
  assert.ok(tm.foldPages(rep(2000, 1, 'e'), 168, 56).length > 1);
});

test('fix F4: the strip sits at the end of the long side, spans the short side, and the cells tile the map', () => {
  const wideRow4 = [mk('huge', 1e12), ...rep(1000, 1, 't')];
  for (const [nodes, W, H, label] of [
    [SHOT_NODES(), W0, H0, 'shot wide'], [SHOT_NODES(), H0, W0, 'shot tall'],
    [wideRow4, W0, H0, 'row4 wide'], [wideRow4, H0, W0, 'row4 tall'],
  ]) {
    const P = tm.foldPages(nodes, W, H);
    const cells = tm.pageCells(P[0], W, H);
    const more = cells.find(c => c.more);
    const shownCells = cells.filter(c => !c.more);
    const long = Math.max(W, H);
    const restB = sumSize(P[0].rest), pageB = sumSize(P[0].shown) + restB;
    const chars = Math.max(`${fmtN(P[0].rest.length)} more`.length, fmt(restB).length);
    const wide = W >= H;
    const minThick = wide ? Math.max(tm.MORE_STRIP_MIN, needPx(chars)) : tm.MORE_STRIP_MIN;
    const thick = wide ? more.w : more.h;
    // position and span
    if (wide) { assert.ok(near(more.x, W - thick, 1e-9) && more.y === 0 && near(more.h, H, 1e-9), label); }
    else      { assert.ok(near(more.y, H - thick, 1e-9) && more.x === 0 && near(more.w, W, 1e-9), label); }
    // thickness: proportional, but at least the minimum (which holds the whole label)
    const prop = restB / pageB * long;
    assert.ok(near(thick, Math.max(prop, minThick), 3), `${label}: thick ${thick}, prop ${prop}, min ${minThick}`);
    assert.ok(thick >= minThick - 1e-9, label);
    // exact tiling inside the map
    const area = cells.reduce((s, c) => s + c.w * c.h, 0);
    assert.ok(near(area, W * H, 1e-6), `${label}: area ${area} vs ${W * H}`);
    for (const c of cells) {
      assert.ok(c.x >= -1e-9 && c.y >= -1e-9 && c.x + c.w <= W + 1e-9 && c.y + c.h <= H + 1e-9, `${label}: cell outside`);
    }
    for (const c of shownCells) assert.ok(wide ? c.x + c.w <= more.x + 1e-9 : c.y + c.h <= more.y + 1e-9, `${label}: overlaps the strip`);
  }
  // The thin cases pin which rule applies: row 4 wide is held up by the label, row 4 tall by the minimum.
  const wr = tm.pageCells(tm.foldPages(wideRow4, W0, H0)[0], W0, H0).find(c => c.more);
  assert.ok(wr.w > tm.MORE_STRIP_MIN + 20, `label-driven ${wr.w}`);
  const tr = tm.pageCells(tm.foldPages(wideRow4, H0, W0)[0], H0, W0).find(c => c.more);
  assert.ok(near(tr.h, tm.MORE_STRIP_MIN, 1e-9), `minimum ${tr.h}`);
});

test('fix F2: a resize while another chart is showing leaves it alone; the treemap view rebuilds', () => {
  const nodes = DEEP_NODES();
  try {
    for (const view of ['barchart', 'piechart']) {
      setup(nodes);
      S.currentView = 'treemap';
      tm.renderTreemap();
      moreCell().fire('click');
      assert.equal(S.tmMoreDepth, 1);
      // Another chart owns the container and the breadcrumb now.
      const container = el.treemapContainer, crumb = new FakeEl('div');
      container.children = []; el.chartBreadcrumb = crumb;
      S.currentView = view;
      container.rect = { width: 1000, height: 500, left: 0, top: 0 };
      observers[0]();
      assert.equal(container.children.length, 0, `${view}: no treemap svg`);
      assert.equal(crumb.children.length, 0, `${view}: no crumb`);
      assert.equal(S.tmMoreDepth, 1, `${view}: depth untouched`);
      // Null control: the same resize in the treemap view rebuilds both.
      S.currentView = 'treemap';
      observers[0]();
      assert.ok(container.children.some(c => c.tag === 'svg'), 'treemap view: svg drawn');
      assert.equal(crumb.children.filter(c => !c.classes.has('crumb-sep')).length, 2, 'treemap view: crumbs rebuilt');
    }
  } finally { S.currentView = 'tree'; }
});

test('fix F3: entries with a size that is not a finite number are not drawn', () => {
  const nodes = [mk('a', 100), mk('inf', Infinity), mk('nan', NaN), mk('b', 50), mk('ninf', -Infinity), mk('neg', -5), mk('zero', 0)];
  const root = setup([mk('a', 100), mk('b', 50)]);
  root.children = nodes;
  const t0 = Date.now();
  tm.renderTreemap();
  assert.ok(Date.now() - t0 < 2000);
  const names = cells().map(g => textsOf(g)[0]).sort();
  assert.deepEqual(names, ['a', 'b']);
  for (const n of walk(el.treemapContainer, () => true)) {
    for (const [k, v] of Object.entries(n.attrs)) assert.ok(!/NaN|Infinity/.test(String(v)), `${n.tag} ${k}=${v}`);
  }
  // Null control: the same two entries alone are drawn the same way.
  setup([mk('a', 100), mk('b', 50)]);
  tm.renderTreemap();
  assert.deepEqual(cells().map(g => textsOf(g)[0]).sort(), ['a', 'b']);
});

test('fix F5: a double-click on the more tile opens one level, not two', () => {
  const nodes = DEEP_NODES();
  setup(nodes);
  tm.renderTreemap();
  moreCell().fire('click', { detail: 1 });
  assert.equal(S.tmMoreDepth, 1);
  moreCell().fire('click', { detail: 2 });   // the second click of a double-click
  assert.equal(S.tmMoreDepth, 1);
  moreCell().fire('click', { detail: 1 });
  assert.equal(S.tmMoreDepth, 2);
});

// ── fix round 3 ───────────────────────────────────────────────────────────────
test('fix 3 F1: sizes too large to add up are not drawn, and the render stays fast', () => {
  const normal = () => [mk('a', 100), mk('b', 50), mk('c', 20)];
  const noBadAttrs = () => {
    for (const n of walk(el.treemapContainer, () => true)) {
      for (const [k, v] of Object.entries(n.attrs)) assert.ok(!/NaN|Infinity/.test(String(v)), `${n.tag} ${k}=${v}`);
    }
  };
  const huge = [...rep(20000, 1e308, 'huge'), ...normal()];
  const root = setup(normal());
  root.children = huge;
  const t0 = Date.now();
  tm.renderTreemap();
  const ms = Date.now() - t0;
  assert.ok(ms < 2000, `${ms} ms`);
  noBadAttrs();
  assert.deepEqual(cells().map(g => textsOf(g)[0]).sort(), ['a', 'b', 'c']);
  // Null control: the same count with normal sizes is drawn (folded) in the same time.
  const root2 = setup(normal());
  root2.children = [...rep(20000, 1e3, 'ok'), mk('a', 5e6), mk('b', 2e6), mk('c', 1e6)];
  const t1 = Date.now();
  tm.renderTreemap();
  const ms2 = Date.now() - t1;
  assert.ok(ms2 < 2000, `${ms2} ms`);
  noBadAttrs();
  assert.ok(moreCell(), 'control: the normal entries are folded into a more tile');
  assert.ok(cellNamed('a'), 'control: the biggest normal entry is drawn');
});

test('fix 3 F2: a resize during a live scan started from another chart re-lays the live tiles', () => {
  const live = { liveRoot: '/r', children: [{ name: 'a', bytes: 100, state: 'done' }, { name: 'b', bytes: 50, state: 'done' }] };
  const liveRect = () => walk(el.treemapContainer, cls('tm-live'))[0].children[0];
  try {
    // Live: no final tree, a scan running, the bar chart is the current view.
    setup([mk('a', 1)]);
    S.tree = null; S.scanning = true; S.rootPath = '/r'; S.liveTree = live; S.currentView = 'barchart';
    tm.resetLive();
    el.chartWrap.style.display = 'flex';
    tm.renderLive(live);
    const before = liveRect().attrs.width;
    el.treemapContainer.rect = { width: 400, height: 300, left: 0, top: 0 };
    observers[0]();
    assert.notEqual(liveRect().attrs.width, before, 'the live tile was laid out again');
    assert.equal(walk(el.treemapContainer, n => n.tag === 'svg')[0].attrs.width, 400);
    // Null control: with a final tree the same resize in the bar chart view does nothing.
    S.scanning = false; S.liveTree = null;
    setup([mk('a', 100), mk('b', 50)]);
    S.currentView = 'treemap';
    el.chartWrap.style.display = 'flex';
    tm.renderTreemap();
    const svg0 = walk(el.treemapContainer, n => n.tag === 'svg')[0];
    S.currentView = 'barchart';
    el.treemapContainer.rect = { width: 400, height: 300, left: 0, top: 0 };
    observers[0]();
    assert.equal(svg0.attrs.width, W0, 'the svg is untouched');
    assert.ok(walk(el.treemapContainer, n => n.tag === 'svg')[0] === svg0, 'and still the same svg');
  } finally { S.currentView = 'tree'; S.scanning = false; S.liveTree = null; tm.resetLive(); }
});

test('fix 3 G-top-minus-one: a page that shows every entry never carries a strip, and all cells fit', () => {
  // Found by fuzz: with the bound at left.length instead of left.length - 1, page 0 took all 44 entries with an
  // empty rest and a strip thickness, and was then drawn plain over the whole map with cells under the minimum.
  const sizes = [531, 497, 139, 941, 453, 322, 969, 594, 546, 712, 516, 302, 802, 673, 491, 307, 766, 690, 156, 242, 165, 178,
    648, 449, 310, 599, 502, 356, 676, 332, 381, 104, 293, 612, 291, 885, 844, 126, 781, 689, 605, 90, 910, 415];
  const nodes = sizes.map((s, i) => mk('n' + i, s));
  const pages = tm.foldPages(nodes, 249, 684);
  assertCoverage(nodes, pages);
  assertAllOk(pages, 249, 684);
  for (const p of pages) {
    if (p.rest.length === 0) continue;
    const more = tm.pageCells(p, 249, 684).find(c => c.more);
    assert.ok(more && more.more.count > 0, 'a page with a rest has a more tile of count > 0');
  }
  assert.ok(pages.every(p => p.rest.length > 0 || p.thick === undefined), 'a last page has no strip thickness');
  assert.ok(pages.length >= 2, 'precondition: the entries need more than one page');
});
