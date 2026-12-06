'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeHarness } = require('./mainHarness');
const { buildFixtureTree, cleanupFixtureTree } = require('./fixtures/buildTree');

const h = makeHarness();
const { scanNode, cancelScanCtrl } = h.scanner;
const { createCtrl } = require('../src/main/scanCtrl');
const { createLiveState, onDirRead, withLive, SNAPSHOT_MAX_BYTES } = require('../src/main/liveSlots');
const countPass = require('../src/main/countPass');
const { flattenTree } = require('../src/main/treeTransfer');

const sender = h.makeSender();
const scan = (dir, ctrl) => scanNode(dir, sender, 'id', ctrl, new Set());
const preorder = (n) => [[n.path, n.size, n.allocated, n.files, n.folders, !!n.isDuplicate], ...(n.children || []).flatMap(preorder)];
const anyIncomplete = (n) => !!n.incomplete || (Array.isArray(n.children) && n.children.some(anyIncomplete));

let fixture = null;
function mainFixture() {
  if (!fixture) {
    const dir = h.mkTmp('live');
    fixture = { dir, ...buildFixtureTree(dir) };
  }
  return fixture;
}
test.after(() => { if (fixture) cleanupFixtureTree(fixture.dir); });

test('createCtrl: carries a live state of its own per call', () => {
  const a = createCtrl();
  const b = createCtrl();
  assert.deepEqual(a.live, createLiveState());
  assert.notEqual(a.live, b.live);
});

test('slot index is handed down: every top-level slot ends with the bytes of its own subtree', async () => {
  const { dir, paths } = mainFixture();
  const ctrl = createCtrl();
  const tree = await scan(dir, ctrl);
  assert.ok(flattenTree(tree).nodes.some(n => n.isDuplicate), 'the hardlink pair produced a duplicate');
  assert.ok(paths.hardlinkA.startsWith(paths.alpha) && paths.hardlinkB.startsWith(paths.omega));
  const nonZero = ctrl.live.slots.map(s => s.bytes).filter(b => b > 0);
  assert.equal(new Set(nonZero).size, nonZero.length, `non-zero slot sizes are pairwise distinct: ${nonZero}`);
  assert.ok(nonZero.length >= 2);
  assert.equal(ctrl.live.slots.length, tree.children.length);
  let total = 0;
  for (const s of ctrl.live.slots) {
    const child = tree.children.find(c => c.name === s.name);
    assert.ok(child, `slot ${s.name} has an entry`);
    assert.equal(s.bytes, child.size, `bytes of slot ${s.name}`);
    total += s.bytes;
  }
  assert.equal(total, tree.size);
});

test('user cancel mid-scan: slots equal the partial tree', async () => {
  const { dir } = mainFixture();
  const ctrl = createCtrl();
  h.cutAtVisit(ctrl, 8, () => cancelScanCtrl(ctrl, 'user'));
  const tree = await scan(dir, ctrl);
  assert.ok(anyIncomplete(tree), 'the scan was cut');
  assert.ok(tree.children.some(c => c.incomplete), 'a top-level entry is incomplete');
  let total = 0;
  for (const s of ctrl.live.slots) {
    const child = tree.children.find(c => c.name === s.name);
    if (child) {
      assert.equal(s.bytes, child.size, `bytes of slot ${s.name}`);
      assert.equal(s.state, child.incomplete ? 'scanning' : 'done', `state of slot ${s.name}`);
    } else {
      assert.equal(s.bytes, 0, `bytes of absent slot ${s.name}`);
      assert.equal(s.state, 'pending', `state of absent slot ${s.name}`);
    }
    total += s.bytes;
  }
  assert.equal(total, tree.size);
  assert.ok(ctrl.live.slots.some(s => s.state === 'scanning'));
});

test('after the scan every slot is done', async () => {
  const { dir } = mainFixture();
  const ctrl = createCtrl();
  await scan(dir, ctrl);
  assert.ok(ctrl.live.slots.length > 0);
  assert.ok(ctrl.live.slots.every(s => s.state === 'done'));
});

test('slot states run pending, scanning, done in scan order', async () => {
  const dir = h.mkTmp('states');
  for (const d of ['a', 'big', 'z']) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, 'a', 'f'), 'x');
  fs.writeFileSync(path.join(dir, 'z', 'f'), 'x');
  for (let i = 0; i < 450; i++) fs.writeFileSync(path.join(dir, 'big', `f${i}`), 'x');
  const ctrl = createCtrl();
  let settled = false;
  const p = scan(dir, ctrl).finally(() => { settled = true; });
  const seen = [];
  const sample = () => { if (ctrl.live.slots) seen.push({ v: ctrl.live.slots.map(s => s.state[0]).join(''), names: ctrl.live.slots.map(s => s.name) }); };
  const deadline = Date.now() + 10000;
  while (!settled && Date.now() < deadline) {
    sample();
    await new Promise(r => setImmediate(r));
  }
  assert.ok(settled, 'scan ended within 10 s');
  await p;
  sample();
  const names = ctrl.live.slots.map(s => s.name);
  const bi = names.indexOf('big');
  assert.ok(seen.some(({ v }) => v[bi] === 's' && v.slice(0, bi) === 'd'.repeat(bi) && v.slice(bi + 1) === 'p'.repeat(v.length - bi - 1)),
    `no sampled vector fits: ${[...new Set(seen.map(s => s.v))].join(' ')}`);
  assert.equal(seen.at(-1).v, 'd'.repeat(names.length));
});

test('live bookkeeping does not change the scan result', async () => {
  const { dir } = mainFixture();
  const withLive = createCtrl();
  const without = createCtrl();
  delete without.live;
  assert.equal(without.live, undefined);
  const a = await scan(dir, withLive);
  const b = await scan(dir, without);
  assert.ok(withLive.live.slots.length > 0);
  assert.deepEqual(preorder(a), preorder(b));
});

test('single-child scan root: the live root is the child, slots are its entries', async () => {
  const outer = h.mkTmp('single');
  fs.mkdirSync(path.join(outer, 'inner', 'y'), { recursive: true });
  fs.writeFileSync(path.join(outer, 'inner', 'x'), 'x'.repeat(1000));
  fs.writeFileSync(path.join(outer, 'inner', 'y', 'z'), 'z'.repeat(500));
  const ctrl = createCtrl();
  const tree = await scan(outer, ctrl);
  assert.equal(ctrl.live.liveRoot, path.join(outer, 'inner'));
  assert.deepEqual(ctrl.live.slots.map(s => s.name).sort(), ['x', 'y']);
  const y = tree.children[0].children.find(c => c.name === 'y');
  const slotY = ctrl.live.slots.find(s => s.name === 'y');
  assert.ok(y.size > 0);
  assert.equal(slotY.bytes, y.size);
});

test("slots exist only for the live root's entries", async () => {
  const { dir } = mainFixture();
  const ctrl = createCtrl();
  const tree = await scan(dir, ctrl);
  const nodes = flattenTree(tree).nodes.length;
  assert.ok(nodes > tree.children.length);
  assert.equal(ctrl.live.slots.length, fs.readdirSync(dir).length);
});

test('scanNode without ctrl.live behaves as before', async () => {
  const { dir } = mainFixture();
  const ctrl = createCtrl();
  delete ctrl.live;
  await assert.doesNotReject(scan(dir, ctrl));
});

// ---- Task 6: snapshot payload ----
const D = (name, dir) => ({ name, isDirectory: () => dir });
const bytesOf = (v) => Buffer.byteLength(JSON.stringify(v));
const realStartCount = countPass.startCount;
test.afterEach(() => { countPass.startCount = realStartCount; });
const stubCount = () => { countPass.startCount = () => ({ stop() {} }); };

test('withLive: no state or no slots gives an empty list, a decided single-child root names its path', () => {
  assert.deepEqual(withLive({ seq: 1 }, undefined), { seq: 1, liveRoot: null, children: [] });
  const live = createLiveState();
  onDirRead(live, '/r', [D('only', true)]);
  assert.deepEqual(withLive({ seq: 1 }, live), { seq: 1, liveRoot: path.join('/r', 'only'), children: [] });
  assert.deepEqual(withLive({ seq: 1 }, createLiveState()), { seq: 1, liveRoot: null, children: [] });
  assert.deepEqual(withLive({ seq: 1 }, { slots: null }), { seq: 1, liveRoot: null, children: [] });
});

test('withLive: a long liveRoot and currentPath shrink the children so the whole reply stays under the cap', () => {
  const base = { seq: 1, items: 1, bytes: 1, currentPath: 'p'.repeat(1024), count: { state: 'running', items: 0 }, estimate: null, done: false };
  const slots = () => Array.from({ length: 3000 }, (_, i) => ({ name: 'n' + i + 'x'.repeat(200), bytes: i + 1, state: 'done' }));
  const big = { liveRoot: '/' + 'r'.repeat(32766), slots: slots(), decided: true };
  assert.equal(big.liveRoot.length, 32767);
  const rb = withLive(base, big);
  assert.ok(bytesOf(rb) <= SNAPSHOT_MAX_BYTES, `${bytesOf(rb)} bytes`);
  const keptBig = rb.children.length - 1;
  assert.equal(rb.children.at(-1).state, 'more');
  assert.ok(keptBig > 0);
  assert.equal(keptBig + rb.children.at(-1).count, 3000);
  const small = { liveRoot: '/r', slots: slots(), decided: true };
  const rs = withLive({ ...base, currentPath: '' }, small);
  assert.ok(bytesOf(rs) <= SNAPSHOT_MAX_BYTES);
  assert.ok(rs.children.length - 1 > keptBig, `${rs.children.length - 1} vs ${keptBig}`);
});

test('withLive: for every cap the whole reply stays under it', () => {
  const base = { seq: 1, items: 1, bytes: 1, currentPath: 'p'.repeat(1024), count: { state: 'running', items: 0 }, estimate: null, done: false };
  const live = { liveRoot: '/r', slots: Array.from({ length: 3000 }, (_, i) => ({ name: 'n' + i, bytes: i + 1, state: 'done' })), decided: true };
  let withMore = 0;
  for (let cap = 2000; cap <= 2300; cap++) {
    const r = withLive(base, live, cap);
    assert.ok(bytesOf(r) <= cap, `cap ${cap}: reply of ${bytesOf(r)} bytes`);
    if (r.children.some(c => c.state === 'more')) withMore++;
  }
  assert.ok(withMore > 0, 'control: at least one reply has a "more" entry');
});

test('withLive: when the computed child budget is 0 or less the children list is empty', () => {
  const base = { seq: 1, items: 1, bytes: 1, currentPath: 'p'.repeat(1024), count: { state: 'running', items: 0 }, estimate: null, done: false };
  const live = { liveRoot: '/r', slots: Array.from({ length: 3000 }, (_, i) => ({ name: 'n' + i, bytes: i + 1, state: 'done' })), decided: true };
  const full = withLive(base, live);
  assert.ok(full.children.length > 0, 'control: with the full cap there are children');
  const tight = Buffer.byteLength(JSON.stringify({ ...base, liveRoot: '/r', children: [] })) + 100;
  assert.deepEqual(withLive(base, live, tight).children, []);
  assert.deepEqual(withLive(base, live, tight), { ...base, liveRoot: '/r', children: [] });
  assert.deepEqual(withLive(base, live, 300), { ...base, liveRoot: null, children: [] });
});

test('withLive: with short names and room left K limits the list to 2000 plus one "more" entry', () => {
  const live = { liveRoot: '/r', slots: Array.from({ length: 2500 }, (_, i) => ({ name: 'n' + i, bytes: i + 1, state: 'done' })), decided: true };
  const out = withLive({ seq: 1 }, live);
  assert.equal(out.children.length, 2001);
  assert.equal(out.children.at(-1).state, 'more');
  assert.equal(out.children.at(-1).count, 500);
  assert.ok(bytesOf(out) <= SNAPSHOT_MAX_BYTES);
});

// Polls fs:scanSnapshot until a reply says done, the scan settled, or 10 s passed.
async function pollScan(S, id, p) {
  let settled = false;
  p.finally(() => { settled = true; }).catch(() => {});
  const replies = [];
  let sawDone = false;
  let seq = 0;
  const deadline = Date.now() + 10000;
  while (!settled && !sawDone && Date.now() < deadline) {
    const r = await h.call('fs:scanSnapshot', S, id, ++seq);
    replies.push(r);
    if (r.done === true) sawDone = true;
    await new Promise((res) => setImmediate(res));
  }
  assert.ok(settled || sawDone, 'the scan ended or a reply said done within 10 s');
  const result = await p;
  return { replies, result };
}

test('fs:scanSnapshot: while the scan runs the reply names the live root and carries children, every reply is under the cap, and a live root above K is trimmed with an exact "more" entry', async () => {
  stubCount();
  const dir = h.mkTmp('many');
  for (let i = 0; i < 2600; i++) fs.writeFileSync(path.join(dir, ('f' + String(i).padStart(4, '0')).padEnd(60, 'x')), 'x');
  fs.mkdirSync(path.join(dir, 'a-dir'));
  const S = h.makeSender(61);
  const { replies, result } = await pollScan(S, 'sc-live', h.call('fs:scan', S, dir, 'sc-live'));
  assert.equal(result.ok, true);
  for (const r of replies) assert.ok(bytesOf(r) <= SNAPSHOT_MAX_BYTES, `reply of ${bytesOf(r)} bytes`);
  const live = replies.filter(r => r.children && r.children.length > 0);
  assert.ok(live.length >= 3, `${live.length} replies with children`);
  assert.ok(live.some(r => r.liveRoot === dir));
  const withMore = live.filter(r => r.children.some(c => c.state === 'more'));
  assert.ok(withMore.length > 0, 'a reply with a "more" entry');
  assert.ok(withMore.some(r => r.children.length - 1 < 2000), 'the byte cap acted');
  for (const r of withMore) {
    const more = r.children.find(c => c.state === 'more');
    assert.equal(r.children.length - 1 + more.count, 2601);
  }
});

test('fs:scanSnapshot: done and stale replies carry no live fields', async () => {
  stubCount();
  const dir = h.mkTmp('few');
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(dir, `f${i}`), 'x');
  const S = h.makeSender(62);
  const p = h.call('fs:scan', S, dir, 'sc-done');
  const running = await h.call('fs:scanSnapshot', S, 'sc-done', 1);
  assert.equal(running.done, false);
  assert.ok('children' in running, 'control: a running reply has the live fields');
  await p;
  const done = await h.call('fs:scanSnapshot', S, 'sc-done', 2);
  assert.equal(done.done, true);
  assert.equal('children' in done, false);
  assert.equal('liveRoot' in done, false);
  const stale = await h.call('fs:scanSnapshot', S, 'unknown-id', 3);
  assert.equal(stale.stale, true);
  assert.equal('children' in stale, false);
  assert.equal('liveRoot' in stale, false);
});

test('fs:scanSnapshot: a single-child scan root names the child as live root', async () => {
  stubCount();
  const outer = h.mkTmp('outer');
  const inner = path.join(outer, 'inner');
  fs.mkdirSync(inner);
  for (let i = 0; i < 700; i++) fs.writeFileSync(path.join(inner, `f${i}`), 'x');
  const S = h.makeSender(63);
  const { replies, result } = await pollScan(S, 'sc-single', h.call('fs:scan', S, outer, 'sc-single'));
  assert.equal(result.ok, true);
  const running = replies.filter(r => r.done === false);
  assert.ok(running.length > 0, 'control: some reply came mid-scan');
  assert.ok(running.some(r => r.liveRoot === inner));
});
