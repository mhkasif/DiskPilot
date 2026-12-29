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
globalThis.document = {
  createElement: t => new FakeEl(t), createElementNS: (ns, t) => new FakeEl(t), getElementById: () => null, addEventListener() {},
};
globalThis.window = { innerWidth: 1000, innerHeight: 800, dt: { trackEvent() {} } };
globalThis.sessionStorage = { setItem() {}, getItem() {} };
globalThis.ResizeObserver = class { constructor() {} observe() {} };

let tm;
test.before(async () => {
  tm = await import(JS + 'treemap.js');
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
  for (const [W, H] of [[56, 168], [168, 56]]) {
    const pages = tm.foldPages(equal, W, H);
    assert.ok(pages.length > 1, `${W}x${H} folds`);
    assertCoverage(equal, pages);
    assertAllOk(pages, W, H);
  }
});

test('row 8: seeded property over inputs and map sizes', () => {
  const inputs = {
    heavyTail: Array.from({ length: 3000 }, (_, i) => mk('h' + i, Math.floor(1e9 / Math.pow(i + 1, 1.5)) + 1)),
    row3: [mk('dom', 1e9), ...rep(5, 6e5, 'mid'), ...rep(200, 1e3, 'low')],
    equal2000: rep(2000, 1, 'e'),
    row1: [...rep(3, 20.3e6, 'big'), ...rep(5000, 40e3, 'tiny')],
  };
  for (const [name, nodes] of Object.entries(inputs)) {
    for (const [W, H] of [[1252, 595], [800, 600], [56, 168], [300, 60]]) {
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
