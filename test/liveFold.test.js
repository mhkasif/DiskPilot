'use strict';
// Live treemap: tiles too small to draw are folded into the "more" tile; the drawn rectangle keeps 1 px;
// the scan header's Cancel button is not stretched.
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

let tm, el, S;
test.before(async () => {
  S = (await import(STUBS + 'state.js')).S;
  el = (await import(STUBS + 'elements.js')).el;
  tm = await import(JS + 'treemap.js');
});

const kid = (name, state, bytes = 0) => ({ name, bytes, state });
const more = (bytes, count) => ({ name: '', state: 'more', bytes, count });
const area = c => c.w * c.h;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);
const MORE = '\u0000more';
const byKey = (cells, k) => cells.find(c => c.key === k);
const sum = cells => cells.reduce((t, c) => t + area(c), 0);

function scenario() {
  const kids = Array.from({ length: 2000 }, (_, i) => kid('f' + String(i).padStart(6, '0'), 'done', 4096));
  kids.push(kid('zz-pad', 'scanning', 26 * 1024 * 1024));
  return kids;
}

test('LIVE_MIN_AREA is 256 (16 x 16 px)', () => {
  assert.equal(tm.LIVE_MIN_AREA, 256);
});

test('liveLayout: 2000 small files next to one big folder fold into one "more" tile, every other tile stays drawable', () => {
  const kids = [...scenario(), more(9000, 7)];
  const cells = tm.liveLayout(kids, 1320, 536);
  const folded = 2000;
  // control: the old layout would have kept every entry
  assert.ok(cells.length < 10, `cells ${cells.length}`);
  const m = byKey(cells, MORE);
  assert.ok(m, 'a more tile exists');
  assert.equal(m.child.bytes, 9000 + folded * 4096);
  assert.equal(m.child.count, 7 + folded);
  assert.equal(m.child.state, 'more');
  for (const c of cells) {
    const box = tm.liveInset(c.x, c.y, c.w, c.h);
    assert.ok(box.w >= 1 && box.h >= 1, `${c.key} ${box.w} x ${box.h}`);
    if (c.key !== MORE) assert.ok(area(c) >= tm.LIVE_MIN_AREA, `${c.key} area ${area(c)}`);
  }
  assert.ok(Math.abs(sum(cells) - 1320 * 536) / (1320 * 536) < 1e-6, 'no area lost');
});

test('liveLayout: after folding every kept tile is at least 1 px wide and high even before the inset rule', () => {
  const cells = tm.liveLayout(scenario(), 1320, 536);
  const min = Math.min(...cells.map(c => Math.min(c.w, c.h)));
  assert.ok(min >= 4, `smallest side ${min}`);
});

test('liveLayout: the boundary, an entry exactly at LIVE_MIN_AREA stays, one just below folds', () => {
  // container 1000 x 1000, bytes chosen so that the share is exactly / just below 256 px2
  const total = 1000 * 1000;
  const A = tm.LIVE_MIN_AREA;
  const mk = (smallBytes) => {
    const big = Math.round(total) - smallBytes;   // sizedShare === total (no unsized), sizedBytes === total
    return [kid('big', 'done', big), kid('small', 'done', smallBytes)];
  };
  const at = tm.liveLayout(mk(A), 1000, 1000);
  assert.ok(byKey(at, 'small'), 'exactly at the minimum stays');
  assert.equal(byKey(at, MORE), undefined);
  const below = tm.liveLayout(mk(A - 1), 1000, 1000);
  assert.equal(byKey(below, 'small'), undefined, 'just below folds');
  assert.equal(byKey(below, MORE).child.bytes, A - 1);
  assert.equal(byKey(below, MORE).child.count, 1);
});

test('liveLayout: unsized entries are never folded', () => {
  const kids = [kid('big', 'done', 1e9)];
  for (let i = 0; i < 5000; i++) kids.push(kid('p' + i, 'pending'));
  kids.push(kid('s', 'scanning', 0));
  const cells = tm.liveLayout(kids, 800, 600);
  assert.equal(cells.filter(c => c.unsized).length, 5001);
  assert.equal(byKey(cells, MORE), undefined, 'nothing sized to fold');
  // pending tiles that are far below LIVE_MIN_AREA stay as they are
  const p = cells.find(c => c.key === 'p0');
  assert.ok(area(p) < tm.LIVE_MIN_AREA);
  // control: a tiny sized entry beside them does fold
  const withTiny = tm.liveLayout([...kids, kid('tiny', 'done', 1)], 800, 600);
  assert.equal(byKey(withTiny, 'tiny'), undefined);
  assert.equal(withTiny.filter(c => c.unsized).length, 5001);
});

test('liveLayout: without a "more" entry in the snapshot exactly one is made', () => {
  const cells = tm.liveLayout(scenario(), 1320, 536);
  const ms = cells.filter(c => c.child.state === 'more');
  assert.equal(ms.length, 1);
  assert.equal(ms[0].key, MORE);
  assert.equal(ms[0].child.bytes, 2000 * 4096);
  assert.equal(ms[0].child.count, 2000);
  assert.equal(ms[0].unsized, false);
});

test('liveLayout: a "more" entry with 0 bytes in the snapshot is replaced by the made one, keeping its count', () => {
  const cells = tm.liveLayout([...scenario(), more(0, 4)], 1320, 536);
  const ms = cells.filter(c => c.child.state === 'more');
  assert.equal(ms.length, 1);
  assert.equal(ms[0].child.count, 2004);
  assert.equal(ms[0].child.bytes, 2000 * 4096);
});

test('liveLayout: a "more" entry without a count counts from the folded tiles only', () => {
  const noCount = { name: '', state: 'more', bytes: 500 };
  const cells = tm.liveLayout([...scenario(), noCount], 1320, 536);
  assert.equal(byKey(cells, MORE).child.count, 2000);
  assert.equal(byKey(cells, MORE).child.bytes, 500 + 2000 * 4096);
  const noCount0 = { name: '', state: 'more', bytes: 0 };
  assert.equal(byKey(tm.liveLayout([...scenario(), noCount0], 1320, 536), MORE).child.count, 2000);
});

test('liveLayout: a "more" entry itself is never folded, however small', () => {
  const cells = tm.liveLayout([kid('big', 'done', 1e9), more(1, 3)], 800, 600);
  assert.ok(byKey(cells, MORE));
  assert.equal(byKey(cells, MORE).child.count, 3);
  assert.equal(byKey(cells, MORE).child.bytes, 1);
  assert.ok(area(byKey(cells, MORE)) < tm.LIVE_MIN_AREA);
});

test('liveLayout: a scanning folder is never folded, however small its share', () => {
  const kids = [kid('big', 'done', 1e9), kid('reading', 'scanning', 5)];
  const cells = tm.liveLayout(kids, 800, 600);
  const r = byKey(cells, 'reading');
  assert.ok(r, 'the folder being read keeps its own tile');
  assert.equal(r.child.state, 'scanning');
  near(area(r), tm.LIVE_MIN_W * tm.LIVE_MIN_H, 1e-6, 'drawn with the nominal area of a waiting folder');
  assert.equal(byKey(cells, MORE), undefined, 'nothing was folded');
});

test('liveLayout: a finished entry of the same size does fold (control for the scanning rule)', () => {
  const kids = [kid('big', 'done', 1e9), kid('quiet', 'done', 5)];
  const cells = tm.liveLayout(kids, 800, 600);
  assert.equal(byKey(cells, 'quiet'), undefined);
  assert.equal(byKey(cells, MORE).child.bytes, 5);
  assert.equal(byKey(cells, MORE).child.count, 1);
});

test('liveLayout: a small scanning tile beside folded finished ones keeps its state while they fold', () => {
  const kids = [kid('big', 'done', 1e9), kid('reading', 'scanning', 5), kid('a', 'done', 5), kid('b', 'done', 7)];
  const cells = tm.liveLayout(kids, 800, 600);
  assert.equal(byKey(cells, 'reading').child.state, 'scanning');
  assert.equal(byKey(cells, 'a'), undefined);
  assert.equal(byKey(cells, 'b'), undefined);
  assert.equal(byKey(cells, MORE).child.count, 2);
  assert.equal(byKey(cells, MORE).child.bytes, 12);
});

// ── the folder being read is drawn at least like a waiting folder ─────────────
const NOMINAL = 64 * 36;
const SIZES = [[1320, 536], [800, 600]];
const minSide = c => Math.min(c.w, c.h);

for (const [W, H] of SIZES) {
  for (const bytes of [5, 1e6]) {
    test(`liveLayout ${W}x${H}: a scanning folder of ${bytes} B beside a 9.8e9 B finished one is drawn with the nominal area`, () => {
      const kids = [kid('big', 'done', 9.8e9), kid('reading', 'scanning', bytes)];
      const cells = tm.liveLayout(kids, W, H);
      const r = byKey(cells, 'reading');
      assert.equal(r.child.state, 'scanning');
      assert.equal(r.child.bytes, bytes, 'its bytes are kept for the label');
      assert.ok(minSide(r) >= 3.8, `smaller side ${minSide(r)}`);
      assert.ok(area(r) >= NOMINAL - 1e-6, `area ${area(r)}`);
      assert.ok(Math.abs(area(r) - NOMINAL) < 1e-6, `area ${area(r)} is the nominal area`);
      assert.equal(cells.length, 2);
      assert.ok(Math.abs(sum(cells) - W * H) / (W * H) < 1e-9, 'total area is the container area');
    });

    test(`liveLayout ${W}x${H}: the same with 2000 small finished entries: they fold, the scanning cell keeps the nominal area (${bytes} B)`, () => {
      const kids = [kid('big', 'done', 9.8e9), kid('reading', 'scanning', bytes), more(9000, 7)];
      for (let i = 0; i < 2000; i++) kids.push(kid('f' + String(i).padStart(5, '0'), 'done', 4096));
      const cells = tm.liveLayout(kids, W, H);
      const r = byKey(cells, 'reading');
      assert.ok(minSide(r) >= 3.8, `smaller side ${minSide(r)}`);
      assert.ok(area(r) >= NOMINAL - 1e-6, `area ${area(r)}`);
      const m = byKey(cells, MORE);
      assert.equal(m.child.count, 7 + 2000);
      assert.equal(m.child.bytes, 9000 + 2000 * 4096);
      assert.equal(cells.length, 3);
      assert.ok(Math.abs(sum(cells) - W * H) / (W * H) < 1e-9, 'total area is the container area');
      const bytesIn = kids.reduce((t, c) => t + c.bytes, 0);
      assert.equal(cells.reduce((t, c) => t + c.child.bytes, 0), bytesIn, 'bytes are conserved');
    });
  }

  test(`liveLayout ${W}x${H}: a scanning folder with a large share keeps its proportional area (control)`, () => {
    const kids = [kid('big', 'done', 5e9), kid('reading', 'scanning', 5e9)];
    const cells = tm.liveLayout(kids, W, H);
    near(area(byKey(cells, 'reading')), W * H / 2, 1e-6);
    near(area(byKey(cells, 'big')), W * H / 2, 1e-6);
  });
}

test('liveLayout: a finished entry of a size where a scanning one is raised is still folded, not raised', () => {
  const cells = tm.liveLayout([kid('big', 'done', 9.8e9), kid('quiet', 'done', 1e6)], 1320, 536);
  assert.equal(byKey(cells, 'quiet'), undefined);
  assert.equal(byKey(cells, MORE).child.count, 1);
});

test('liveLayout: the raised area is the nominal area capped like that of the waiting folders', () => {
  const kids = [kid('big', 'done', 1e9), kid('reading', 'scanning', 5)];
  for (let i = 0; i < 5000; i++) kids.push(kid('p' + i, 'pending'));
  const cells = tm.liveLayout(kids, 800, 600);
  const cap = 0.25 * 800 * 600 / 5000;
  near(area(byKey(cells, 'p0')), cap, 1e-9);
  assert.ok(byKey(cells, 'reading'), 'the folder being read is not folded although its area is below the minimum');
  assert.equal(byKey(cells, 'reading').child.state, 'scanning');
  near(area(byKey(cells, 'reading')), cap, 1e-9);
  assert.ok(cap < tm.LIVE_MIN_AREA, 'control: the capped area is below the fold minimum');
  assert.ok(Math.abs(sum(cells) - 800 * 600) / (800 * 600) < 1e-9);
});

test('liveLayout: a waiting folder and a raised scanning folder have the same area', () => {
  const cells = tm.liveLayout([kid('big', 'done', 9.8e9), kid('reading', 'scanning', 5), kid('wait', 'pending')], 1320, 536);
  near(area(byKey(cells, 'wait')), NOMINAL, 1e-6);
  near(area(byKey(cells, 'reading')), NOMINAL, 1e-6);
  assert.ok(Math.abs(sum(cells) - 1320 * 536) / (1320 * 536) < 1e-9);
});

test('liveLayout: only scanning entries that are too small are raised, the others share the rest in proportion', () => {
  // two scanning folders, one tiny and one with a share well above the nominal area, beside a finished one
  const cells = tm.liveLayout([kid('big', 'done', 6e9), kid('tiny', 'scanning', 5), kid('mid', 'scanning', 2e9)], 1000, 800);
  near(area(byKey(cells, 'tiny')), NOMINAL, 1e-6);
  const rest = 1000 * 800 - NOMINAL;
  near(area(byKey(cells, 'big')), rest * 6 / 8, 1e-3);
  near(area(byKey(cells, 'mid')), rest * 2 / 8, 1e-3);
});

// A scanning folder whose proportional share is `share` px2 beside one finished entry in a 1000 x 800 container.
const withShare = (share) => {
  const total = 1000 * 800, big = 1e9;
  return tm.liveLayout([kid('big', 'done', big), kid('reading', 'scanning', share * big / (total - share))], 1000, 800);
};

for (const [share, want] of [[2000, NOMINAL], [2303.5, NOMINAL], [2304.5, 2304.5], [2700, 2700]]) {
  test(`liveLayout: a scanning share of ${share} px2 is drawn with ${want} px2`, () => {
    const cells = withShare(share);
    near(area(byKey(cells, 'reading')), want, 1e-3);
    assert.ok(Math.abs(sum(cells) - 800000) / 800000 < 1e-9, 'total area is the container area');
  });
}

test('liveLayout: two small scanning folders are both raised and the rest shares what is left', () => {
  const cells = tm.liveLayout([kid('big', 'done', 1e9), kid('r1', 'scanning', 5), kid('r2', 'scanning', 9)], 1000, 800);
  near(area(byKey(cells, 'r1')), NOMINAL, 1e-6);
  near(area(byKey(cells, 'r2')), NOMINAL, 1e-6);
  near(area(byKey(cells, 'big')), 800000 - 2 * NOMINAL, 1e-6);
  assert.ok(Math.abs(sum(cells) - 800000) / 800000 < 1e-9);
});

test('liveLayout: when raising would take more than the container holds, nothing is raised', () => {
  // 40 x 40 = 1600 px2 is smaller than the nominal area: a lone small scanning folder fills it
  const alone = tm.liveLayout([kid('reading', 'scanning', 5)], 40, 40);
  assert.equal(alone.length, 1);
  near(area(alone[0]), 1600, 1e-6);
  // two small scanning folders only: each keeps its proportional half, finite
  const pair = tm.liveLayout([kid('r1', 'scanning', 5), kid('r2', 'scanning', 5)], 40, 40);
  assert.equal(pair.length, 2);
  for (const c of pair) near(area(c), 800, 1e-6);
  // with a finished neighbour the proportional shares stay, no negative area, the folder being read is not folded
  const two = tm.liveLayout([kid('big', 'done', 1e9), kid('reading', 'scanning', 1e6)], 40, 40);
  assert.ok(byKey(two, 'reading'), 'the folder being read keeps its tile');
  for (const c of two) assert.ok(c.w >= 0 && c.h >= 0, `${c.key} ${c.w} x ${c.h}`);
  near(sum(two), 1600, 1e-6);
  near(area(byKey(two, 'reading')) / area(byKey(two, 'big')), 1e-3, 1e-9);
  // exactly the container area is left to the raised folder: still nothing is raised
  const exact = tm.liveLayout([kid('big', 'done', 1e9), kid('reading', 'scanning', 5)], 48, 48);
  assert.ok(byKey(exact, 'big'), 'the big tile is kept');
  assert.ok(byKey(exact, 'reading'), 'the folder being read keeps its tile although its area is under 1 px2');
  assert.ok(area(byKey(exact, 'reading')) < 1);
  assert.ok(area(byKey(exact, 'big')) > 2300, `big area ${area(byKey(exact, 'big'))}`);
  near(sum(exact), 2304, 1e-6);
});

test('liveLayout: a scanning folder that is the only sized entry fills the container, nothing to share', () => {
  const cells = tm.liveLayout([kid('reading', 'scanning', 5)], 800, 600);
  assert.equal(cells.length, 1);
  near(area(cells[0]), 800 * 600, 1e-6);
});

// Output of the function before the fold was added (version 8eae6c7), same fixture.
const EXPECTED_OLD = [["a","a",3000,null,false,0,0,505.736,600],["b","b",1000,null,false,505.736,0,294.264,343.73],["c","c",500,null,false,505.736,343.73,197.345,256.27],["\u0000more","",200,4,false,703.081,343.73,96.919,208.725],["p1","p1",0,null,true,703.081,552.455,48.459,47.545],["p2","p2",0,null,true,751.541,552.455,48.459,47.545]];

test('liveLayout: nothing to fold gives the output of the old function', () => {
  const kids = [kid('a', 'done', 3000), kid('b', 'done', 1000), kid('c', 'scanning', 500), kid('p1', 'pending'), kid('p2', 'pending'), more(200, 4)];
  const cells = tm.liveLayout(kids, 800, 600);
  const rounded = cells.map(c => [c.key, c.child.name, c.child.bytes, c.child.count ?? null, c.unsized, +c.x.toFixed(3), +c.y.toFixed(3), +c.w.toFixed(3), +c.h.toFixed(3)]);
  assert.deepEqual(rounded, EXPECTED_OLD);
});

// ── the drawn rectangle of a live tile ────────────────────────────────────────
test('liveInset: a 10 px cell keeps the 1.5 px gap on each side', () => {
  const b = tm.liveInset(100, 200, 10, 10);
  assert.deepEqual(b, { x: 101.5, y: 201.5, w: 7, h: 7 });
});

test('liveInset: a 2 px cell is still drawn at least 1 px and stays inside its cell', () => {
  const b = tm.liveInset(10, 20, 2, 2);
  assert.ok(b.w >= 1 && b.h >= 1, `${b.w} x ${b.h}`);
  assert.ok(b.x >= 10 && b.x + b.w <= 12 && b.y >= 20 && b.y + b.h <= 22, JSON.stringify(b));
  assert.deepEqual(b, { x: 10.5, y: 20.5, w: 1, h: 1 });
});

test('liveInset: width and height are handled separately', () => {
  assert.deepEqual(tm.liveInset(0, 0, 300, 2), { x: 1.5, y: 0.5, w: 297, h: 1 });
  assert.deepEqual(tm.liveInset(0, 0, 2, 300), { x: 0.5, y: 1.5, w: 1, h: 297 });
});

test('liveInset: the gap is 1.5 px from a side of 4 px, and 3 px beyond', () => {
  assert.deepEqual(tm.liveInset(0, 0, 4, 4), { x: 1.5, y: 1.5, w: 1, h: 1 });
  assert.deepEqual(tm.liveInset(0, 0, 3, 3), { x: 1, y: 1, w: 1, h: 1 });
});

test('liveInset: a cell under 1 px is not hidden', () => {
  const b = tm.liveInset(5, 5, 0.4, 0.4);
  assert.ok(b.w > 0 && b.h > 0, JSON.stringify(b));
  assert.deepEqual(b, { x: 5, y: 5, w: 0.4, h: 0.4 });
});

test('renderLive draws each tile with liveInset', () => {
  el.treemapContainer = new FakeEl('div');
  el.chartBreadcrumb = new FakeEl('div');
  S.tree = null; S.scanning = true; S.rootPath = '/r'; S.viewPath = null; S.liveTree = null; S.currentView = 'treemap';
  tm.resetLive();
  tm.renderLive({ liveRoot: '/r', children: [kid('a', 'done', 100)] });
  const svg = el.treemapContainer.children.find(c => c.tag === 'svg');
  const rect = svg.children.find(c => c.dataset && c.dataset.key === 'a').children[0];
  assert.equal(rect.attrs.x, 1.5);
  assert.equal(rect.attrs.y, 1.5);
  assert.equal(rect.attrs.width, 797);
  assert.equal(rect.attrs.height, 597);
});

// ── the Cancel button of the scan header ──────────────────────────────────────
const fsx = require('node:fs');
const read = (f) => fsx.readFileSync(path.join(ROOT, f), 'utf8');

// The button keeps its id; the style sheet gives it its own size (not stretched across the header).
function cancelRule(css) {
  const m = /\.scan-header \.btn-outline\s*\{([^}]*)\}/.exec(css);
  return m ? m[1] : null;
}
function headerCancel(html) {
  const head = /<div class="scan-header" id="scan-header"[^>]*>([\s\S]*?)<div class="state-panel" id="state-scanning"/.exec(html);
  if (!head) return null;
  return /<button class="([^"]*)" id="btn-cancel-scan">([^<]*)<\/button>/.exec(head[1]);
}

test('scan header Cancel: same id, in the header, outline style, sized by its own rule', () => {
  const m = headerCancel(read('src/renderer/index.html'));
  assert.ok(m, 'button #btn-cancel-scan inside #scan-header');
  assert.deepEqual(m[1].split(/\s+/), ['btn-outline']);
  assert.equal(m[2], 'Cancel');
  const rule = cancelRule(read('src/renderer/css/states.css'));
  assert.ok(rule, 'rule exists');
  assert.match(rule, /align-self:\s*flex-start/);
  assert.doesNotMatch(rule, /width\s*:\s*100%/);
});

test('scan header Cancel: the checks fail on a header without the id, a button of another class, or a sheet without the rule', () => {
  const html = read('src/renderer/index.html');
  assert.equal(headerCancel(html.replace('id="btn-cancel-scan"', 'id="x"')), null);
  assert.notDeepEqual(headerCancel(html.replace('class="btn-outline" id="btn-cancel-scan"', 'class="btn-outline wide" id="btn-cancel-scan"'))[1].split(/\s+/), ['btn-outline']);
  const css = read('src/renderer/css/states.css');
  assert.equal(cancelRule(css.replace('.scan-header .btn-outline', '.scan-header .other')), null);
  assert.doesNotMatch(cancelRule(css.replace('align-self: flex-start', 'align-self: stretch')), /flex-start/);
});

test('toolbar stop button is unchanged by us: still upstream markup and same label as before', () => {
  assert.match(read('src/renderer/index.html'), /<button class="tb-btn danger" id="btn-stop" title="Cancel scan" style="display:none">/);
});
