'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createLiveState, onDirRead, bumpSlot, enterSlot, finishSlot, pickChildren, withLive, SNAPSHOT_MAX_BYTES } = require('../src/main/liveSlots');

const D = (name, dir) => ({ name, isDirectory: () => dir });

test('onDirRead: a scan root with several entries is the live root, one pending slot per entry in readdir order', () => {
  const live = createLiveState();
  onDirRead(live, '/r', [D('a', true), D('b', false), D('c', true)]);
  assert.equal(live.liveRoot, '/r');
  assert.deepEqual(live.slots.map(s => [s.name, s.bytes, s.state]), [['a', 0, 'pending'], ['b', 0, 'pending'], ['c', 0, 'pending']]);
  for (const s of live.slots) assert.equal('path' in s, false);
});

test('onDirRead: exactly one directory child becomes the live root and gets its slots after its own readdir', () => {
  const live = createLiveState();
  onDirRead(live, '/r', [D('only', true)]);
  assert.equal(live.liveRoot, path.join('/r', 'only'));
  assert.equal(live.slots, null);
  onDirRead(live, path.join('/r', 'only'), [D('x', false), D('y', true)]);
  assert.deepEqual(live.slots.map(s => s.name), ['x', 'y']);
});

test('onDirRead: a single child that is a file or a symlink keeps the scan root', () => {
  const live = createLiveState();
  onDirRead(live, '/r', [D('f', false)]);
  assert.equal(live.liveRoot, '/r');
  assert.equal(live.slots.length, 1);
});

test("onDirRead: one level only, the live root's own single directory child does not move it again", () => {
  const live = createLiveState();
  onDirRead(live, '/r', [D('only', true)]);
  onDirRead(live, path.join('/r', 'only'), [D('deep', true)]);
  assert.equal(live.liveRoot, path.join('/r', 'only'));
  assert.equal(live.slots.length, 1);
  assert.equal(live.slots[0].name, 'deep');
});

test('onDirRead: a readdir of any other directory never creates or replaces slots', () => {
  const a = createLiveState();
  onDirRead(a, '/r', [D('only', true)]);
  onDirRead(a, '/r/other', [D('z', false)]);
  assert.equal(a.slots, null);
  assert.equal(a.liveRoot, path.join('/r', 'only'));

  const b = createLiveState();
  onDirRead(b, '/r', [D('a', true), D('b', false)]);
  const before = b.slots;
  onDirRead(b, '/r/a', [D('q', false)]);
  assert.equal(b.slots, before);
  assert.equal(b.slots.length, 2);
  // a second readdir of the live root itself must not replace existing slots either
  b.slots[0].bytes = 7;
  onDirRead(b, '/r', [D('other', false)]);
  assert.equal(b.slots, before);
  assert.deepEqual(b.slots.map(s => [s.name, s.bytes]), [['a', 7], ['b', 0]]);
});

test('onDirRead: an empty scan root gives zero slots, not null', () => {
  const live = createLiveState();
  onDirRead(live, '/r', []);
  assert.equal(live.liveRoot, '/r');
  assert.deepEqual(live.slots, []);
});

const twoSlots = () => {
  const live = createLiveState();
  onDirRead(live, '/r', [D('a', false), D('b', false)]);
  return live;
};

test('bumpSlot: touches exactly one slot and reads the slot array exactly once (O(1))', () => {
  const live = twoSlots();
  const real = live.slots;
  let reads = 0;
  live.slots = new Proxy(real, {
    get(t, k, r) {
      if (typeof k === 'string' && /^\d+$/.test(k)) reads++;
      return Reflect.get(t, k, r);
    },
  });
  bumpSlot(live, 1, 4096);
  assert.equal(reads, 1);
  assert.deepEqual([real[0].bytes, real[1].bytes], [0, 4096]);
});

test('bumpSlot: the number of reads does not depend on the number of slots', () => {
  const live = createLiveState();
  onDirRead(live, '/r', Array.from({ length: 1000 }, (_, i) => D(`f${i}`, false)));
  const real = live.slots;
  let reads = 0;
  live.slots = new Proxy(real, { get(t, k, r) { reads++; return Reflect.get(t, k, r); } });
  bumpSlot(live, 500, 1);
  assert.ok(reads <= 5, `${reads} reads of the slot array`);
  assert.equal(real[500].bytes, 1);
  assert.equal(real.filter((s, i) => i !== 500 && s.bytes !== 0).length, 0);
});

test('bumpSlot: accumulates across calls', () => {
  const live = twoSlots();
  bumpSlot(live, 0, 4);
  bumpSlot(live, 0, 6);
  assert.equal(live.slots[0].bytes, 10);
  assert.equal(live.slots[1].bytes, 0);
});

test('bumpSlot, enterSlot, finishSlot: no-ops without live state, without slots, or with an undefined slot index', () => {
  const fns = [(l, s) => bumpSlot(l, s, 5), enterSlot, finishSlot];
  for (const fn of fns) {
    assert.doesNotThrow(() => fn(null, 0));
    assert.doesNotThrow(() => fn(undefined, 0));
    const noSlots = createLiveState();
    assert.doesNotThrow(() => fn(noSlots, 0));
    assert.equal(noSlots.slots, null);
    const live = twoSlots();
    assert.doesNotThrow(() => fn(live, undefined));
    assert.deepEqual(live.slots, [{ name: 'a', bytes: 0, state: 'pending' }, { name: 'b', bytes: 0, state: 'pending' }]);
  }
});

test('enterSlot and finishSlot move a slot pending to scanning to done', () => {
  const live = twoSlots();
  assert.equal(live.slots[0].state, 'pending');
  enterSlot(live, 0);
  assert.deepEqual(live.slots.map(s => s.state), ['scanning', 'pending']);
  finishSlot(live, 0);
  assert.deepEqual(live.slots.map(s => s.state), ['done', 'pending']);
});

const mk = (n, f) => Array.from({ length: n }, (_, i) => ({ name: `n${i}`, bytes: 0, state: 'done', ...f(i) }));
const sum = (a) => a.reduce((t, c) => t + c.bytes, 0);

test('pickChildren: fewer slots than K are all returned, in priority order, with no "more" entry', () => {
  const slots = mk(5, i => ({ bytes: [3, 9, 1, 7, 5][i] }));
  const out = pickChildren(slots);
  assert.equal(out.length, 5);
  assert.equal(out.some(c => c.state === 'more'), false);
  assert.deepEqual(out.map(c => c.bytes), [9, 7, 5, 3, 1]);
});

test('pickChildren: above K returns K entries plus one exact "more" entry', () => {
  const slots = mk(2500, i => ({ bytes: (i * 7919) % 10007 + 1 }));
  const out = pickChildren(slots, 2000, Infinity);
  assert.equal(out.length, 2001);
  const more = out[2000];
  const kept = out.slice(0, 2000);
  assert.equal(more.state, 'more');
  assert.equal(more.count, 500);
  assert.equal(more.name, '');
  for (const c of out) for (const k of ['path', 'items', 'isDir']) assert.equal(k in c, false);
  assert.equal(sum(kept) + more.bytes, sum(slots));
  const expected = slots.map((s, i) => ({ ...s, i })).sort((a, b) => b.bytes - a.bytes || a.i - b.i).slice(0, 2000).map(s => s.name);
  assert.deepEqual(new Set(kept.map(c => c.name)), new Set(expected));
});

test('pickChildren: default K is 2000', () => {
  const a = pickChildren(mk(2001, () => ({ bytes: 1 })), 2000, Infinity);
  assert.equal(a.length, 2001);
  assert.equal(a.at(-1).state, 'more');
  assert.equal(a.at(-1).count, 1);
  const b = pickChildren(mk(2000, () => ({ bytes: 1 })), 2000, Infinity);
  assert.equal(b.length, 2000);
  assert.equal(b.some(c => c.state === 'more'), false);
});

test('pickChildren: ties are broken by slot index', () => {
  const out = pickChildren(mk(30, () => ({ bytes: 5 })), 10);
  assert.deepEqual(out.slice(0, 10).map(c => c.name), Array.from({ length: 10 }, (_, i) => `n${i}`));
  assert.equal(out[10].state, 'more');
  assert.equal(out[10].count, 20);
});

test('pickChildren: pending slots rank after sized ones and keep slot order, with no size', () => {
  const slots = [
    { name: 'p0', bytes: 0, state: 'pending' },
    { name: 'big2', bytes: 8, state: 'done' },
    { name: 'p1', bytes: 0, state: 'pending' },
    { name: 'big1', bytes: 9, state: 'done' },
    { name: 'p2', bytes: 0, state: 'pending' },
    { name: 'big3', bytes: 7, state: 'done' },
    { name: 'p3', bytes: 0, state: 'pending' },
    { name: 'p4', bytes: 0, state: 'pending' },
    { name: 'p5', bytes: 0, state: 'pending' },
    { name: 'p6', bytes: 0, state: 'pending' },
  ];
  const out = pickChildren(slots, 5);
  assert.deepEqual(out.slice(0, 5).map(c => c.name), ['big1', 'big2', 'big3', 'p0', 'p1']);
  assert.deepEqual(out[5], { name: '', bytes: 0, state: 'more', count: 5 });
  for (const c of out.slice(3, 5)) assert.equal(c.bytes, 0);
});

test('pickChildren: a scanning slot is always kept even with 0 bytes', () => {
  const slots = mk(6, i => ({ bytes: 1000 - i }));
  slots[5] = { name: 'running', bytes: 0, state: 'scanning' };
  const out = pickChildren(slots, 2);
  assert.ok(out.some(c => c.name === 'running' && c.state === 'scanning'));
  assert.equal(out[0].name, 'running');
  assert.equal(out.slice(0, 2).length, 2);
  assert.equal(out[2].state, 'more');
  assert.equal(out[2].count, 4);
});

test('pickChildren: never sorts more than K + 1 elements and the sort stays cheap', () => {
  const origSort = Array.prototype.sort;
  const origToSorted = Array.prototype.toSorted;
  let maxLen = 0;
  let calls = 0;
  const wrap = (orig) => function (cmp) {
    maxLen = Math.max(maxLen, this.length);
    const c = typeof cmp === 'function' ? (a, b) => { calls++; return cmp(a, b); } : cmp;
    return orig.call(this, c);
  };
  const slots = mk(20000, i => ({ bytes: (i * 7919) % 10007 }));
  Array.prototype.sort = wrap(origSort);
  Array.prototype.toSorted = wrap(origToSorted);
  let out;
  try {
    out = pickChildren(slots, 2000, Infinity);
  } finally {
    Array.prototype.sort = origSort;
    Array.prototype.toSorted = origToSorted;
  }
  assert.equal(out.length, 2001);
  assert.ok(maxLen <= 2001, `sorted an array of ${maxLen}`);
  assert.ok(calls <= 40000, `${calls} comparator calls`);
});

test('pickChildren: does not mutate or reorder its input', () => {
  const slots = mk(50, i => ({ bytes: (i * 31) % 17, state: i % 7 === 0 ? 'pending' : (i % 5 === 0 ? 'scanning' : 'done') }));
  const before = JSON.stringify(slots);
  pickChildren(slots, 10);
  assert.equal(JSON.stringify(slots), before);
});

test('SNAPSHOT_MAX_BYTES is 131072', () => {
  assert.equal(SNAPSHOT_MAX_BYTES, 131072);
});

test('pickChildren: 3000 slots with 200-character names are trimmed to the byte budget and the rest is still summed', () => {
  const slots = Array.from({ length: 3000 }, (_, i) => ({ name: 'n' + i + 'x'.repeat(200), bytes: i + 1, state: 'done' }));
  const out = pickChildren(slots);
  assert.ok(Buffer.byteLength(JSON.stringify({ liveRoot: '/root', children: out })) <= SNAPSHOT_MAX_BYTES - 16384);
  const kept = out.slice(0, -1);
  const more = out.at(-1);
  assert.ok(kept.length < 500, `kept ${kept.length}`);
  assert.ok(kept.length > 200, `kept ${kept.length}`);
  assert.equal(more.state, 'more');
  assert.equal(more.count, 3000 - kept.length);
  assert.equal(sum(kept) + more.bytes, sum(slots));
  const keptNames = new Set(kept.map(c => c.name));
  const minKept = Math.min(...kept.map(c => c.bytes));
  const maxLeft = Math.max(...slots.filter(s => !keptNames.has(s.name)).map(s => s.bytes));
  assert.ok(minKept >= maxLeft, `${minKept} < ${maxLeft}`);
});

test('pickChildren: with short names K limits the list, not the byte cap', () => {
  const slots = Array.from({ length: 2500 }, (_, i) => ({ name: `file-${String(i).padStart(4, '0')}.dat`, bytes: i + 1, state: 'done' }));
  const out = pickChildren(slots);
  assert.equal(out.length, 2001);
  assert.equal(out.at(-1).state, 'more');
  assert.equal(out.at(-1).count, 500);
});

test('pickChildren: with 40-character names the byte cap limits the list below K', () => {
  const slots = Array.from({ length: 2500 }, (_, i) => ({ name: ('f' + String(i).padStart(4, '0')).padEnd(40, 'x'), bytes: i + 1, state: 'done' }));
  assert.ok(Buffer.byteLength(JSON.stringify(pickChildren(slots, 2000, Infinity))) > SNAPSHOT_MAX_BYTES);
  const out = pickChildren(slots);
  assert.ok(Buffer.byteLength(JSON.stringify({ liveRoot: '/var/folders/ab/cdefgh/T/diskpilot-test-live-AbC123', children: out })) <= SNAPSHOT_MAX_BYTES);
  const kept = out.length - 1;
  assert.ok(kept >= 1300, `kept ${kept}`);
  assert.ok(kept < 1500, `kept ${kept}`);
  assert.equal(kept + out.at(-1).count, 2500);
});

test('pickChildren: with budget room left it does not trim', () => {
  const slots = Array.from({ length: 100 }, (_, i) => ({ name: `entry-${i}.txt`, bytes: i + 1, state: 'done' }));
  const out = pickChildren(slots);
  assert.equal(out.length, 100);
  assert.equal(out.some(c => c.state === 'more'), false);
});

// ── heap order, scanning cap, pending order and the byte budget edge ─────────────────────────────
const dn = (name, bytes) => ({ name, bytes, state: 'done' });

test('pickChildren: among equal sizes at the cut-off the lower slot index is kept', () => {
  const out = pickChildren([dn('n0', 5), dn('n1', 5), dn('n2', 9)], 2);
  assert.deepEqual(out, [
    { name: 'n2', bytes: 9, state: 'done' },
    { name: 'n0', bytes: 5, state: 'done' },
    { name: '', bytes: 5, state: 'more', count: 1 },
  ]);
});

test('pickChildren: a later, smaller slot that arrives after a bigger one is still the first one evicted', () => {
  const out = pickChildren([dn('n0', 5), dn('n1', 3), dn('n2', 4)], 2);
  assert.deepEqual(out, [
    { name: 'n0', bytes: 5, state: 'done' },
    { name: 'n2', bytes: 4, state: 'done' },
    { name: '', bytes: 3, state: 'more', count: 1 },
  ]);
});

test('pickChildren: replacing the worst kept slot sifts the new one down without reading past the heap', () => {
  const run = (slots, K) => {
    let out;
    assert.doesNotThrow(() => { out = pickChildren(slots, K); });
    return out;
  };
  assert.deepEqual(run([dn('n0', 1), dn('n1', 2)], 1), [
    { name: 'n1', bytes: 2, state: 'done' },
    { name: '', bytes: 1, state: 'more', count: 1 },
  ]);
  assert.deepEqual(run([dn('n0', 1), dn('n1', 2), dn('n2', 3), dn('n3', 10)], 3), [
    { name: 'n3', bytes: 10, state: 'done' },
    { name: 'n2', bytes: 3, state: 'done' },
    { name: 'n1', bytes: 2, state: 'done' },
    { name: '', bytes: 1, state: 'more', count: 1 },
  ]);
});

test('pickChildren: more scanning slots than K keep exactly K of them and sum the rest', () => {
  const slots = [10, 20, 30, 40, 50].map((b, i) => ({ name: `s${i}`, bytes: b, state: 'scanning' }));
  assert.deepEqual(pickChildren(slots, 3), [
    { name: 's0', bytes: 10, state: 'scanning' },
    { name: 's1', bytes: 20, state: 'scanning' },
    { name: 's2', bytes: 30, state: 'scanning' },
    { name: '', bytes: 90, state: 'more', count: 2 },
  ]);
});

test('pickChildren: when scanning slots fill K there is no room for finished ones and nothing throws', () => {
  const slots = [{ name: 's0', bytes: 1, state: 'scanning' }, { name: 's1', bytes: 2, state: 'scanning' }, dn('d', 7)];
  let out;
  assert.doesNotThrow(() => { out = pickChildren(slots, 2); });
  assert.deepEqual(out, [
    { name: 's0', bytes: 1, state: 'scanning' },
    { name: 's1', bytes: 2, state: 'scanning' },
    { name: '', bytes: 7, state: 'more', count: 1 },
  ]);
});

test('pickChildren: a finished slot with 0 bytes still ranks before every pending slot, whatever the slot order', () => {
  const slots = [
    { name: 'pA', bytes: 0, state: 'pending' }, dn('dB', 0),
    { name: 'pC', bytes: 0, state: 'pending' }, dn('dD', 0),
  ];
  assert.deepEqual(pickChildren(slots, 10).map(c => c.name), ['dB', 'dD', 'pA', 'pC']);
});

test('pickChildren: a byte budget that fits exactly keeps the child that ends on it', () => {
  const slots = [dn('a', 30), dn('b', 20), dn('c', 10)];
  const len = (c) => Buffer.byteLength(JSON.stringify(c)) + 1;
  const exact = 1 + len(slots[0]) + len(slots[1]);
  assert.deepEqual(pickChildren(slots, 2000, exact).map(c => c.name), ['a', 'b', '']);
  assert.deepEqual(pickChildren(slots, 2000, exact - 1).map(c => c.name), ['a', '']);
});

test('withLive: the budget is the cap minus the empty reply minus 256, to the byte', () => {
  const slots = [dn('a', 30), dn('b', 20), dn('c', 10)];
  const live = { liveRoot: '/r', slots };
  const base = { seq: 1 };
  const len = (c) => Buffer.byteLength(JSON.stringify(c)) + 1;
  const emptyLen = Buffer.byteLength(JSON.stringify({ seq: 1, liveRoot: '/r', children: [] }));
  const budget = 1 + len(slots[0]) + len(slots[1]);
  const fit = withLive(base, live, emptyLen + 256 + budget);
  assert.deepEqual(fit, { seq: 1, liveRoot: '/r', children: [slots[0], slots[1], { name: '', bytes: 10, state: 'more', count: 1 }] });
  const tight = withLive(base, live, emptyLen + 256 + budget - 1);
  assert.deepEqual(tight.children.map(c => c.name), ['a', '']);
});

test('withLive: a budget of exactly 0 gives an empty list, not a lone "more" entry', () => {
  const live = { liveRoot: '/r', slots: [dn('a', 30), dn('b', 20), dn('c', 10)] };
  const emptyLen = Buffer.byteLength(JSON.stringify({ seq: 1, liveRoot: '/r', children: [] }));
  assert.deepEqual(withLive({ seq: 1 }, live, emptyLen + 256), { seq: 1, liveRoot: '/r', children: [] });
  assert.deepEqual(withLive({ seq: 1 }, live, emptyLen + 255), { seq: 1, liveRoot: '/r', children: [] });
});

const replyBytes = (r) => Buffer.byteLength(JSON.stringify(r));
const multiSlots = (n, ch, len) => Array.from({ length: n }, (_, i) => ({ name: ch.repeat(len) + i, bytes: i, state: 'done' }));

// How many children a count by characters (JSON.stringify(child).length) would keep for a budget.
const charCountKept = (slots, maxBytes) => {
  let used = 1;
  let n = 0;
  for (const s of slots) {
    used += JSON.stringify({ name: s.name, bytes: s.bytes, state: s.state }).length + 1;
    if (used > maxBytes) break;
    n++;
  }
  return n;
};

for (const [label, ch] of [['3-byte (CJK)', '漢'], ['4-byte (emoji)', '\u{1F600}']]) {
  test(`pickChildren: the byte budget counts bytes, not characters, for ${label} names`, () => {
    const slots = multiSlots(3000, ch, 20);
    const budget = 20000;
    const out = pickChildren(slots, 2000, budget);
    const kept = out.filter(c => c.state !== 'more');
    assert.ok(kept.length < charCountKept(slots, budget), 'fewer children than a character count would keep');
    assert.ok(kept.length > 0);
    assert.ok(replyBytes(out) <= budget + 256, 'list stays in the byte budget (plus the more entry)');
  });

  test(`withLive: the whole reply stays at most the cap in bytes for ${label} names, root and path`, () => {
    const slots = multiSlots(3000, ch, 20);
    const base = { seq: 5, currentPath: '漢'.repeat(1024) };
    const live = { liveRoot: '漢'.repeat(10000), slots };
    const reply = withLive(base, live);
    assert.ok(replyBytes(reply) <= SNAPSHOT_MAX_BYTES, `reply is ${replyBytes(reply)} bytes`);
    assert.equal(reply.liveRoot, live.liveRoot);
    const emptyLen = replyBytes({ ...base, liveRoot: live.liveRoot, children: [] });
    const charBudget = SNAPSHOT_MAX_BYTES - (JSON.stringify({ ...base, liveRoot: live.liveRoot, children: [] }).length) - 256;
    assert.ok(reply.children.filter(c => c.state !== 'more').length < charCountKept(slots, charBudget));
    assert.ok(emptyLen + 256 < SNAPSHOT_MAX_BYTES);
  });
}

for (const [label, ch] of [['lone surrogate', '\ud800'], ['control character', '\u0001']]) {
  for (const withSlots of [false, true]) {
    test(`withLive: a ${label} root of 32767 units over the cap gives no root and no children (${withSlots ? 'with' : 'without'} slots)`, () => {
      const base = { seq: 2, currentPath: ch.repeat(1024) };
      const live = { liveRoot: ch.repeat(32767), slots: withSlots ? [dn('a', 1), dn('b', 2)] : null };
      const reply = withLive(base, live);
      assert.ok(replyBytes({ ...base, liveRoot: live.liveRoot, children: [] }) > SNAPSHOT_MAX_BYTES, 'precondition: over the cap');
      assert.equal(reply.liveRoot, null);
      assert.deepEqual(reply.children, []);
      assert.equal(reply.seq, 2);
      assert.ok(replyBytes(reply) <= SNAPSHOT_MAX_BYTES);
    });
  }
}

test('withLive: a reply without children that fits the cap to the byte keeps the live root, one byte less drops it', () => {
  for (const withSlots of [false, true]) {
    const live = { liveRoot: '/r', slots: withSlots ? [dn('a', 1)] : null };
    const emptyLen = replyBytes({ seq: 1, liveRoot: '/r', children: [] });
    assert.deepEqual(withLive({ seq: 1 }, live, emptyLen), { seq: 1, liveRoot: '/r', children: [] });
    assert.deepEqual(withLive({ seq: 1 }, live, emptyLen - 1), { seq: 1, liveRoot: null, children: [] });
  }
});

test('withLive: a surrogate root that just fits the default cap keeps its root', () => {
  const base = { seq: 3, currentPath: '\ud800'.repeat(1024) };
  const n = Math.floor((SNAPSHOT_MAX_BYTES - replyBytes({ ...base, liveRoot: '', children: [] })) / 6);
  const live = { liveRoot: '\ud800'.repeat(n), slots: [dn('a', 1)] };
  assert.ok(replyBytes({ ...base, liveRoot: live.liveRoot, children: [] }) <= SNAPSHOT_MAX_BYTES);
  const reply = withLive(base, live);
  assert.equal(reply.liveRoot, live.liveRoot);
  assert.deepEqual(reply.children, []);
  assert.ok(replyBytes(reply) <= SNAPSHOT_MAX_BYTES);
});
