'use strict';
// Treemap layout: each row of tiles runs along the short side of the free rectangle, so tiles are
// near-squares and small entries stay visible blocks (not 0 px strips).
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

const observers = [];
globalThis.ResizeObserver = class { constructor(cb) { observers.push(cb); } observe() {} };

let tm;
test.before(async () => {
  await import(STUBS + 'state.js');
  await import(STUBS + 'elements.js');
  tm = await import(JS + 'treemap.js');
});

// ── helpers ───────────────────────────────────────────────────────────────────
const items = (sizes, W, H) => {
  const total = sizes.reduce((t, s) => t + s, 0);
  return sizes.map((size, i) => ({ node: { i, size }, area: size / total * W * H }))
    .sort((a, b) => b.node.size - a.node.size);
};
const run = (sizes, W, H) => {
  const its = items(sizes, W, H);
  const cells = [];
  tm.squarify(its, 0, 0, W, H, cells);
  return { its, cells };
};
const minSide = c => Math.min(c.w, c.h);
const aspect = c => Math.max(c.w / c.h, c.h / c.w);
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const fill = (n, v) => Array.from({ length: n }, () => v);

const OWNER = [20.3e6, 20.3e6, 20.3e6, ...fill(5000, 40e3)];
const EQUAL39 = fill(39, 100);

// ── 1-3: the owner's cases ────────────────────────────────────────────────────
test('squarify 1: 39 equal items at 626 x 595 are blocks, median smallest side >= 80', () => {
  const { cells } = run(EQUAL39, 626, 595);
  assert.equal(cells.length, 39);
  const m = median(cells.map(minSide));
  assert.ok(m >= 80, `median smallest side ${m}`);
});

test('squarify 2: 3 big + 5000 small at 1252 x 595 leaves no 0 px strip, smallest side >= 8', () => {
  const { cells } = run(OWNER, 1252, 595);
  assert.equal(cells.length, 5003);
  const thin = cells.filter(c => c.w <= 3 || c.h <= 3);
  assert.equal(thin.length, 0, `${thin.length} cells with a side <= 3 px`);
  const m = Math.min(...cells.map(minSide));
  assert.ok(m >= 8, `smallest side ${m}`);
});

test('squarify 3: the three big tiles are near-squares (aspect <= 2)', () => {
  const { cells } = run(OWNER, 1252, 595);
  const big = cells.filter(c => c.node.size === 20.3e6);
  assert.equal(big.length, 3);
  for (const c of big) assert.ok(aspect(c) <= 2, `aspect ${aspect(c)} (${c.w} x ${c.h})`);
});

// ── 4: transpose symmetry ─────────────────────────────────────────────────────
test('squarify 4: a tall rectangle lays out as the transpose of the wide one', (t) => {
  let worst = 0;
  for (const sizes of [OWNER, EQUAL39]) {
    const wide = run(sizes, 1252, 595).cells;
    const tall = run(sizes, 595, 1252).cells;
    assert.equal(wide.length, tall.length);
    const byI = new Map(tall.map(c => [c.node.i, c]));
    for (const a of wide) {
      const b = byI.get(a.node.i);
      assert.ok(b, `item ${a.node.i} missing in the tall layout`);
      for (const d of [Math.abs(a.x - b.y), Math.abs(a.y - b.x), Math.abs(a.w - b.h), Math.abs(a.h - b.w)]) {
        worst = Math.max(worst, d);
        assert.ok(d <= 1e-6, `item ${a.node.i}: deviation ${d}`);
      }
    }
  }
  t.diagnostic(`largest transpose deviation ${worst}`);
});

// ── 5: invariants ─────────────────────────────────────────────────────────────
const INPUTS = {
  'owner': OWNER,
  '39 equal': EQUAL39,
  'huge ratio': [1e12, ...fill(1000, 1)],
  'heavy tail': Array.from({ length: 3000 }, (_, i) => Math.floor(1e9 / Math.pow(i + 1, 1.5))),
  '7 items': [5, 4, 3, 3, 2, 1, 1],
};
const RECTS = [[1252, 595], [595, 1252], [800, 600], [100, 100]];

for (const [name, sizes] of Object.entries(INPUTS)) {
  for (const [W, H] of RECTS) {
    test(`squarify 5: invariants hold for ${name} at ${W} x ${H}`, () => {
      const { its, cells } = run(sizes, W, H);
      assert.equal(cells.length, its.length);
      const areaOf = new Map(its.map(i => [i.node, i.area]));
      let total = 0;
      for (const c of cells) {
        const a = areaOf.get(c.node);
        assert.ok(a !== undefined, 'cell without item');
        assert.ok(Math.abs(c.w * c.h - a) <= 1e-3 * a + 1e-9 * W * H, `item ${c.node.i}: area ${c.w * c.h} vs ${a}`);
        assert.ok(c.x >= -1e-6 && c.y >= -1e-6 && c.x + c.w <= W + 1e-6 && c.y + c.h <= H + 1e-6, `item ${c.node.i} outside`);
        total += c.w * c.h;
      }
      assert.ok(Math.abs(total - W * H) <= 1e-6 * W * H, `sum of areas ${total} vs ${W * H}`);
      const sorted = [...cells].sort((p, q) => p.x - q.x);
      for (let i = 0; i < sorted.length; i++) {
        const p = sorted[i];
        for (let j = i + 1; j < sorted.length; j++) {
          const q = sorted[j];
          if (q.x >= p.x + p.w) break;
          const ox = Math.min(p.x + p.w, q.x + q.w) - q.x;
          const oy = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
          assert.ok(!(ox > 0 && oy > 0 && ox * oy > 1e-6), `items ${p.node.i} and ${q.node.i} overlap by ${ox * oy}`);
        }
      }
    });
  }
}

// ── 6: edges ──────────────────────────────────────────────────────────────────
test('squarify 6: zero items give no cells, one item fills the rectangle', () => {
  const none = [];
  tm.squarify([], 0, 0, 300, 200, none);
  assert.equal(none.length, 0);
  const { cells } = run([7], 300, 200);
  assert.equal(cells.length, 1);
  const c = cells[0];
  assert.deepEqual([c.x, c.y, c.w, c.h], [0, 0, 300, 200]);
});

// ── 7: final row, wide branch ─────────────────────────────────────────────────
test('squarify 7: a final row of 2 in a square rectangle is stacked along y, sharing x and w', () => {
  const { cells } = run([1, 1], 100, 100);
  assert.equal(cells.length, 2);
  const [a, b] = cells;
  assert.equal(a.x, b.x);
  assert.equal(a.w, b.w);
  assert.notEqual(a.y, b.y);
});

// ── 8: live view ──────────────────────────────────────────────────────────────
test('squarify 8: the live view draws no sliver for 2000 waiting folders beside one done entry', () => {
  const kids = Array.from({ length: 2000 }, (_, i) => ({ name: 'p' + i, bytes: 0, state: 'pending' }));
  kids.push({ name: 'done', bytes: 1000, state: 'done' });
  const cells = tm.liveLayout(kids, 800, 600);
  assert.ok(cells.length >= 2001, `cells ${cells.length}`);
  const thin = cells.filter(c => minSide(c) < 3);
  assert.equal(thin.length, 0, `${thin.length} cells with a side < 3 px`);
});

test('squarify 8: the live view lays 39 equal done entries out as blocks', () => {
  const kids = Array.from({ length: 39 }, (_, i) => ({ name: 'f' + String(i).padStart(2, '0'), bytes: 4096, state: 'done' }));
  const cells = tm.liveLayout(kids, 1320, 536);
  assert.equal(cells.length, 39);
  const m = Math.min(...cells.map(minSide));
  const a = Math.max(...cells.map(aspect));
  assert.ok(m >= 60, `smallest side ${m}`);
  assert.ok(a <= 4, `largest aspect ${a}`);
});
