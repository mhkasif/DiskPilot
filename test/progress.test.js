'use strict';
// progressView: the pure rules behind the scan bar and label.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

require('./registerEsmHooks.js');
const JS = pathToFileURL(path.join(__dirname, '..', 'src/renderer/js') + '/').href;

let progressView;
test.before(async () => { ({ progressView } = await import(JS + 'progress.js')); });

const C = { state: 'running', items: 0 };
const D = (n) => ({ state: 'done', items: n });
const L = { kind: 'last', items: 1000, bytes: 5e9, date: 1700000000000 };
const V = { kind: 'volume', bytes: 1000 };
// A throw inside progressView must fail by assertion, not by an uncaught TypeError.
const call = (o) => { let r; assert.doesNotThrow(() => { r = progressView(o); }); return r; };
const view = (o) => call({ elapsedMs: 9000, items: 0, bytes: 0, count: C, estimate: null, prev: null, ...o });

test('progressView: first 4999 ms with a running count is activity without %, even with an estimate', () => {
  assert.deepEqual(view({ elapsedMs: 4999, items: 1234, bytes: 1500, estimate: L }),
    { mode: 'activity', pct: null, label: '1500 found · 1,234 files' });
  assert.deepEqual(view({ elapsedMs: 0, items: 1234, bytes: 1500 }),
    { mode: 'activity', pct: null, label: '1500 found · 1,234 files' });
});

test('progressView: from 5000 ms a last-scan estimate gives ~ % with source label', () => {
  assert.deepEqual(view({ elapsedMs: 5000, items: 250, estimate: L }),
    { mode: 'estimate', pct: 25, label: '~ 25 % (based on last scan, 1700000000000)' });
});

test('progressView: a volume estimate uses bytes, not items', () => {
  assert.deepEqual(view({ bytes: 500, items: 999999, estimate: V }),
    { mode: 'estimate', pct: 50, label: '~ 50 % of used disk space' });
});

test('progressView: exceeding the estimate is about, no %', () => {
  const a = view({ items: 1001, bytes: 7, estimate: L });
  assert.equal(a.mode, 'about');
  assert.equal(a.pct, null);
  assert.equal(a.label, '7 found · 1,001 files · more than expected');
  const b = view({ items: 3, bytes: 1001, estimate: V });
  assert.equal(b.mode, 'about');
  assert.equal(b.pct, null);
  const c = view({ items: 1000, estimate: L });
  assert.equal(c.mode, 'estimate');
  assert.equal(c.pct, 99);
  assert.equal(view({ bytes: 1000, estimate: V }).pct, 99);
});

test('progressView: a running count is never used as the total', () => {
  const run = { state: 'running', items: 5000 };
  assert.deepEqual(view({ count: run, items: 100, estimate: null }).pct, null);
  assert.equal(view({ count: run, items: 100, estimate: null }).mode, 'activity');
  const e = view({ count: run, items: 100, estimate: L });
  assert.equal(e.mode, 'estimate');
  assert.equal(e.pct, 10);
  assert.equal(view({ count: run, items: 100, estimate: L, elapsedMs: 1000 }).mode, 'activity');
});

test('progressView: no estimate, or an estimate with a zero reference, is activity', () => {
  for (const estimate of [null, { kind: 'last', items: 0 }, { kind: 'volume', bytes: 0 }, NaN, undefined,
    { kind: 'volume', bytes: NaN }, { kind: 'last', items: NaN }, { kind: 'other', items: 5, bytes: 5 }]) {
    const r = view({ items: 5, bytes: 5, estimate });
    assert.equal(r.mode, 'activity', JSON.stringify(estimate));
    assert.equal(r.pct, null);
  }
});

test('progressView: a failed count behaves like a running count for the estimate rule', () => {
  const failed = { state: 'failed', items: 3 };
  assert.equal(view({ count: failed, items: 250, estimate: L }).pct, 25);
  assert.equal(view({ count: failed, items: 250, estimate: L, elapsedMs: 4999 }).mode, 'activity');
  assert.equal(view({ count: failed, items: 250, estimate: null }).mode, 'activity');
  for (const est of [null, L, V]) assert.notEqual(view({ count: failed, items: 5, estimate: est }).mode, 'exact');
});

test('progressView: count done is exact at any elapsed time', () => {
  assert.deepEqual(view({ elapsedMs: 100, items: 50, count: D(200) }),
    { mode: 'exact', pct: 25, label: '25 % · 50 of 200 items' });
  assert.equal(view({ elapsedMs: 100, items: 5000, count: D(20000) }).label, '25 % · 5,000 of 20,000 items');
});

test('progressView: exact is clamped to 99', () => {
  for (const items of [200, 199]) {
    const r = view({ items, count: D(200) });
    assert.equal(r.pct, 99);
    assert.ok(r.label.startsWith('99 %'));
  }
  assert.equal(view({ items: 198, count: D(200) }).pct, 99);
  assert.equal(view({ items: 197, count: D(200) }).pct, 98.5);
});

test('progressView: more items than counted is about', () => {
  const r = view({ items: 201, bytes: 9, count: D(200) });
  assert.deepEqual(r, { mode: 'about', pct: null, label: '9 found · 201 files · more than expected' });
});

test('progressView: count done with items 0 or missing is not exact', () => {
  for (const count of [D(0), { state: 'done' }, { state: 'done', items: NaN }, { state: 'done', items: -3 }]) {
    for (const estimate of [null, L]) {
      const r = view({ items: 5, count, estimate });
      assert.equal(r.mode, 'activity', JSON.stringify(count));
      assert.equal(r.pct, null);
    }
  }
});

test('progressView: pct never decreases within a mode', () => {
  assert.equal(view({ items: 110, count: D(200), prev: { mode: 'exact', pct: 60, label: 'x' } }).pct, 60);
  assert.equal(view({ items: 130, count: D(200), prev: { mode: 'exact', pct: 60, label: 'x' } }).pct, 65);
  assert.equal(view({ items: 350, estimate: L, prev: { mode: 'estimate', pct: 40, label: 'x' } }).pct, 40);
  assert.equal(view({ items: 450, estimate: L, prev: { mode: 'estimate', pct: 40, label: 'x' } }).pct, 45);
  assert.equal(view({ items: 350, estimate: V, bytes: 350, prev: { mode: 'estimate', pct: 40, label: 'x' } }).pct, 40);
  // a prev of the other mode is never used
  assert.equal(view({ items: 110, count: D(200), prev: { mode: 'estimate', pct: 90, label: 'x' } }).pct, 55);
  assert.equal(view({ items: 350, estimate: L, prev: { mode: 'exact', pct: 90, label: 'x' } }).pct, 35);
  // the label follows the held pct
  assert.ok(view({ items: 110, count: D(200), prev: { mode: 'exact', pct: 60, label: 'x' } }).label.startsWith('60 %'));
});

test('progressView: switching to exact may re-base once and the label changes', () => {
  const prev = { mode: 'estimate', pct: 60, label: '~ 60 % (based on last scan, 1)' };
  const a = view({ items: 110, count: D(200), prev });
  assert.equal(a.mode, 'exact');
  assert.equal(a.pct, 55);
  assert.notEqual(a.label, prev.label);
  const b = view({ items: 100, count: D(200), prev: a });
  assert.equal(b.pct, 55);
});

test('progressView: pct is never 100 and never above 99', () => {
  for (let items = 0; items <= 205; items++) {
    for (const r of [view({ items, count: D(200) }), view({ items, estimate: L }), view({ items, estimate: V, bytes: items * 6 })]) {
      if (typeof r.pct === 'number') assert.ok(r.pct <= 99, `${r.mode} ${items}`);
    }
  }
  assert.equal(view({ items: 1000, estimate: L }).pct, 99);
});

test('progressView: shape', () => {
  const cases = [
    view({}), view({ items: 5, count: D(10) }), view({ items: 50, count: D(10) }),
    view({ items: 5, estimate: L }), view({ items: 5000, estimate: L }), view({ bytes: 5, estimate: V }),
    view({ elapsedMs: 1 }),
  ];
  for (const r of cases) {
    assert.deepEqual(Object.keys(r).sort(), ['label', 'mode', 'pct']);
    assert.equal(typeof r.label, 'string');
    assert.ok(r.label.length > 0);
    assert.equal(r.pct === null, r.mode === 'activity' || r.mode === 'about');
    assert.ok(['activity', 'exact', 'estimate', 'about'].includes(r.mode));
  }
});

test('progressView: hostile input', () => {
  for (const items of [NaN, -5, 'x', undefined, null, Infinity]) {
    for (const bytes of [NaN, -1, 'y', undefined]) {
      const r = call({ elapsedMs: undefined, items, bytes, count: undefined, estimate: undefined, prev: {} });
      assert.equal(r.mode, 'activity');
      assert.equal(r.pct, null);
      assert.equal(r.label, '0 found · 0 files');
    }
  }
  assert.equal(call({}).mode, 'activity');
  assert.equal(call({ elapsedMs: -9, items: 1, count: D(10), estimate: null, prev: { mode: 'exact', pct: 'a' } }).pct, 10);
});

test('progressView: a numeric string or an infinite elapsed time is not an elapsed time', () => {
  for (const elapsedMs of ['9000', Infinity, NaN, -1]) {
    const r = call({ elapsedMs, items: 250, bytes: 1, count: C, estimate: L, prev: null });
    assert.equal(r.mode, 'activity', String(elapsedMs));
  }
});

// ---- fix round 1 pins ----

test('progressView: the labels show the floor of the percentage, never a rounded-up value', () => {
  for (const [pct, want] of [[98.9, 98], [12.5, 12], [12.6, 12]]) {
    const n = Math.round(pct * 10); // items out of 1000 -> pct
    const exact = view({ items: n, count: D(1000) });
    assert.equal(exact.pct, pct);
    assert.ok(exact.label.startsWith(`${want} % · `), exact.label);
    const last = view({ items: n, estimate: { ...L, items: 1000 } });
    assert.equal(last.pct, pct);
    assert.ok(last.label.startsWith(`~ ${want} % (based on last scan`), last.label);
    const vol = view({ items: 0, bytes: n, estimate: V });
    assert.equal(vol.pct, pct);
    assert.equal(vol.label, `~ ${want} % of used disk space`);
  }
});

test('progressView: a replay across the estimate -> exact switch shows the lower exact value, then holds it', () => {
  const est = { kind: 'last', items: 1500, bytes: 5e9, date: 1700000000000 };
  let prev = null;
  // count still running: 800 of the last scan's 1500 items is 53 %
  let r = view({ elapsedMs: 6000, items: 800, count: C, estimate: est, prev });
  assert.equal(r.mode, 'estimate');
  assert.equal(Math.floor(r.pct), 53);
  prev = r;
  // the count finishes at 5000 items: 800 / 5000 = 16 %, shown although lower than 53
  r = view({ elapsedMs: 6500, items: 800, count: D(5000), estimate: est, prev });
  assert.equal(r.mode, 'exact');
  assert.equal(r.pct, 16);
  assert.ok(r.label.startsWith('16 % · '), r.label);
  prev = r;
  // inside the exact mode the value is held against a dip and grows with progress
  r = view({ elapsedMs: 7000, items: 700, count: D(5000), estimate: est, prev });
  assert.equal(r.pct, 16);
  prev = r;
  r = view({ elapsedMs: 7500, items: 1000, count: D(5000), estimate: est, prev });
  assert.equal(r.pct, 20);
});

test('progressView: a missing or null count with an estimate is activity and does not throw', () => {
  for (const count of [undefined, null]) {
    const r = call({ elapsedMs: 9000, items: 10, bytes: 10, count, estimate: L, prev: null });
    assert.equal(r.mode, 'activity');
    assert.equal(r.pct, null);
  }
});

// ---- fix round 3 pins ----

test('progressView: a last-scan estimate of exactly one item is a usable reference', () => {
  const one = { kind: 'last', items: 1, bytes: 5, date: 1700000000000 };
  const a = view({ items: 1, estimate: one });
  assert.equal(a.mode, 'estimate');
  assert.equal(a.pct, 99);
  assert.equal(a.label, '~ 99 % (based on last scan, 1700000000000)');
  assert.equal(view({ items: 2, estimate: one }).mode, 'about');
  // control: zero items is still not a reference
  assert.equal(view({ items: 1, estimate: { ...one, items: 0 } }).mode, 'activity');
});

test('progressView: called with no argument it returns the activity view instead of throwing', () => {
  let r;
  assert.doesNotThrow(() => { r = progressView(); });
  assert.deepEqual(r, { mode: 'activity', pct: null, label: '0 found · 0 files' });
});

// ---- fix round 4 pins ----

test('progressView: a volume estimate of exactly one byte is a usable reference', () => {
  const one = { kind: 'volume', bytes: 1 };
  const a = view({ bytes: 1, estimate: one });
  assert.deepEqual(a, { mode: 'estimate', pct: 99, label: '~ 99 % of used disk space' });
  assert.equal(view({ bytes: 2, estimate: one }).mode, 'about');
  // control: zero bytes is still not a reference
  assert.equal(view({ bytes: 1, estimate: { kind: 'volume', bytes: 0 } }).mode, 'activity');
});

test('progressView: a done count of exactly one item gives the exact mode', () => {
  assert.deepEqual(view({ items: 1, count: D(1) }), { mode: 'exact', pct: 99, label: '99 % · 1 of 1 items' });
  assert.deepEqual(view({ items: 0, count: D(1) }), { mode: 'exact', pct: 0, label: '0 % · 0 of 1 items' });
  assert.equal(view({ items: 2, count: D(1) }).mode, 'about');
  // control: zero counted items is still not exact
  assert.equal(view({ items: 1, count: D(0) }).mode, 'activity');
});

test('progressView: the state, kind and mode strings are compared strictly (a one-element array is not the string)', () => {
  assert.equal(view({ items: 5, count: { state: ['done'], items: 10 } }).mode, 'activity');
  assert.equal(view({ items: 5, count: { state: ['running'], items: 0 }, estimate: L }).mode, 'activity');
  assert.equal(view({ items: 5, count: { state: ['failed'], items: 0 }, estimate: L }).mode, 'activity');
  assert.equal(view({ items: 5, estimate: { ...L, kind: ['last'] } }).mode, 'activity');
  assert.equal(view({ bytes: 5, estimate: { ...V, kind: ['volume'] } }).mode, 'activity');
  // control: the plain strings work
  assert.equal(view({ items: 5, count: D(10) }).mode, 'exact');
  assert.equal(view({ items: 5, count: { state: 'failed', items: 0 }, estimate: L }).mode, 'estimate');
  assert.equal(view({ items: 5, count: C, estimate: L }).mode, 'estimate');
  assert.equal(view({ bytes: 5, estimate: V }).mode, 'estimate');
});

test('progressView: a previous view of another mode is not held, the mode string is compared strictly', () => {
  assert.equal(view({ items: 110, count: D(200), prev: { mode: ['exact'], pct: 80, label: 'x' } }).pct, 55);
  // control: the same mode holds
  assert.equal(view({ items: 110, count: D(200), prev: { mode: 'exact', pct: 80, label: 'x' } }).pct, 80);
});

test('progressView: a fractional previous pct is held, a non-number previous pct is ignored', () => {
  assert.equal(view({ items: 110, count: D(200), prev: { mode: 'exact', pct: 80.5, label: 'x' } }).pct, 80.5);
  assert.equal(view({ items: 110, count: D(200), prev: { mode: 'exact', pct: '80', label: 'x' } }).pct, 55);
});

test('progressView: the bytes in the label go through fmt', () => {
  globalThis.__fmt = (n) => `F(${n})`;
  try {
    assert.equal(view({ elapsedMs: 0, items: 5, bytes: 1536000 }).label, 'F(1536000) found · 5 files');
  } finally {
    globalThis.__fmt = undefined;
  }
});

test('progressView: numbers in the label are formatted with the en-US locale, whatever the host locale is', () => {
  const orig = Number.prototype.toLocaleString;
  const seen = [];
  Number.prototype.toLocaleString = function (...args) { seen.push(args); return orig.apply(this, args); };
  let v;
  try { v = view({ elapsedMs: 0, items: 1234567, bytes: 0 }); } finally { Number.prototype.toLocaleString = orig; }
  assert.equal(v.label, '0 found · 1,234,567 files');
  assert.ok(seen.length >= 1);
  assert.deepEqual(seen, seen.map(() => ['en-US']));
});
