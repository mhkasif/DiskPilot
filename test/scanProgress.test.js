'use strict';
// P2: scan counters, count lifecycle, fs:scanSnapshot and the last-scan store (main side).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeHarness } = require('./mainHarness');

const h = makeHarness();
const { scanNode } = h.scanner;
const { createCtrl } = require('../src/main/scanCtrl');
const { SNAPSHOT_MAX_BYTES } = require('../src/main/liveSlots');
const { rebuildTree, countNodes: countFlat } = require('../src/main/treeTransfer');
const { buildFixtureTree, cleanupFixtureTree } = require('./fixtures/buildTree');
const { countItemsSync } = require('../src/main/countPass.js');
const A = h.makeSender(1);
const call = h.call;

const fixtureRoots = [];
test.after(() => { for (const r of fixtureRoots) cleanupFixtureTree(r); });
function fixture() {
  const root = h.mkTmp('fx');
  buildFixtureTree(root);
  fixtureRoots.push(root);
  return root;
}

function countNodes(n) {
  return 1 + (Array.isArray(n.children) ? n.children.reduce((s, c) => s + countNodes(c), 0) : 0);
}
function anyNode(n, pred) {
  return pred(n) || (Array.isArray(n.children) && n.children.some((c) => anyNode(c, pred)));
}
function allPaths(n, out = []) {
  out.push(n.path);
  if (Array.isArray(n.children)) n.children.forEach((c) => allPaths(c, out));
  return out;
}
async function pullAll(hh, sender, res) {
  const chunks = [];
  for (let i = 0; i < res.chunkCount; i++) {
    const part = await hh.call('fs:scanChunk', sender, res.scanId, i);
    assert.equal(part.ok, true);
    chunks.push(part);
  }
  return chunks;
}
const isRoot = process.getuid && process.getuid() === 0;

// ---- Task 5: counters ----

test('counters: items equals the node count and bytes equals the root size', async () => {
  const dir = fixture();
  const ctrl = createCtrl();
  const root = await scanNode(dir, h.makeSender(1), 'x', ctrl, new Set());
  assert.equal(ctrl.items, countNodes(root));
  assert.equal(ctrl.bytes, root.size);
  assert.ok(root.size > 0);
  assert.equal(ctrl.items, ctrl.yieldCounter);
  assert.ok(anyNode(root, (n) => n.isSymlink === true), 'fixture has a symlink');
  assert.ok(anyNode(root, (n) => n.isDuplicate === true), 'fixture has a hardlink duplicate');
  if (!isRoot) assert.ok(anyNode(root, (n) => n.error === true), 'fixture has an error entry');
});

test('counters: an error entry is one visit and adds no bytes', async () => {
  const dir = h.mkTmp('missing');
  const ctrl = createCtrl();
  const root = await scanNode(path.join(dir, 'missing'), h.makeSender(1), 'x', ctrl, new Set());
  assert.equal(ctrl.items, 1);
  assert.equal(ctrl.bytes, 0);
  assert.equal(root.error, true);
});

test('counters: currentPath is a visited path and changes during a run', async () => {
  const dir = fixture();
  const ctrl0 = createCtrl();
  const tree = await scanNode(dir, h.makeSender(1), 'x', ctrl0, new Set());
  assert.ok(ctrl0.currentPath.length > 0);
  assert.ok(allPaths(tree).includes(ctrl0.currentPath));
  const seen = [];
  for (const n of [3, 6, 9]) {
    const ctrl = createCtrl();
    h.cutAtVisit(ctrl, n, () => seen.push(ctrl.currentPath));
    await scanNode(dir, h.makeSender(1), 'x', ctrl, new Set());
  }
  assert.equal(seen.length, 3);
  for (const p of seen) assert.ok(p === dir || p.startsWith(dir + path.sep), p);
  assert.ok(new Set(seen).size >= 2);
});

test('counters: a user-cancelled partial tree still has items == node count and bytes == root size', async () => {
  const dir = fixture();
  const ctrl = createCtrl();
  const { cancelScanCtrl } = h.scanner;
  h.cutAtVisit(ctrl, 7, () => cancelScanCtrl(ctrl, 'user'));
  const root = await scanNode(dir, h.makeSender(1), 'x', ctrl, new Set());
  assert.equal(root.incomplete, true);
  assert.equal(ctrl.items, countNodes(root));
  assert.equal(ctrl.bytes, root.size);
  assert.equal(ctrl.items, ctrl.yieldCounter);
});

test('parity: countItemsSync equals the scan node count on the fixture and on cycle/symlink trees', async () => {
  const dir = fixture();
  const res = await call('fs:scan', A, dir, 'par-1');
  assert.equal(res.ok, true);
  assert.equal(countItemsSync(dir), res.nodeCount);
  assert.equal(res.nodeCount, countNodes(rebuildTree(await pullAll(h, A, res))));
  await call('fs:releaseScan', A, 'par-1');

  const r = h.mkTmp('cycle');
  fs.mkdirSync(path.join(r, 'a'));
  fs.writeFileSync(path.join(r, 'a', 'f'), 'x');
  fs.symlinkSync(r, path.join(r, 'a', 'loop'));
  fs.symlinkSync(path.join(r, 'a'), path.join(r, 'link'));
  const res2 = await call('fs:scan', A, r, 'par-2');
  assert.equal(res2.ok, true);
  assert.equal(countItemsSync(r), res2.nodeCount);
  assert.equal(res2.nodeCount, countFlat(rebuildTree(await pullAll(h, A, res2))));
  await call('fs:releaseScan', A, 'par-2');
});

// ---- Task 6: count lifecycle ----
const countPass = require('../src/main/countPass.js');
const realStartCount = countPass.startCount;
let starts = [];
let stops = 0;
function installCountSpy(onStart) {
  starts = [];
  stops = 0;
  countPass.startCount = (root, cb) => {
    starts.push({ root, cb });
    if (onStart) onStart(cb);
    return { stop() { stops++; } };
  };
}
test.afterEach(() => { countPass.startCount = realStartCount; });

function bigTree(name = 'big') {
  const dir = h.mkTmp(name);
  for (let d = 0; d < 9; d++) {
    fs.mkdirSync(path.join(dir, 'd' + d));
    for (let f = 0; f < 50; f++) fs.writeFileSync(path.join(dir, 'd' + d, 'f' + f), 'x');
  }
  return dir;
}
let nextId = 100;
const freshSender = () => h.makeSender(nextId++);
const tick = () => new Promise((r) => setImmediate(r));

test('count lifecycle: started for the scan root before the first await', async () => {
  installCountSpy();
  const dir = bigTree();
  const p = call('fs:scan', A, dir, 'cl-1');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].root, dir);
  await p;
  await call('fs:releaseScan', A, 'cl-1');
});

test('count lifecycle: stopped exactly once after a normal end', async () => {
  installCountSpy();
  const S = freshSender();
  const res = await call('fs:scan', S, bigTree(), 'cl-2');
  assert.equal(res.ok, true);
  assert.equal(starts.length, 1);
  assert.equal(stops, 1);
});

test('count lifecycle: stopped on user cancel, synchronously', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'cl-3');
  await call('fs:cancelScan', S, 'cl-3');
  assert.equal(starts.length, 1);
  assert.equal(stops, 1);
  const res = await p;
  assert.equal(res.partial, true);
  assert.equal(stops, 1);
});

test('count lifecycle: stopped when the scan is superseded', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = bigTree();
  const p1 = call('fs:scan', S, dir, 'cl-4a');
  const p2 = call('fs:scan', S, dir, 'cl-4b');
  assert.equal(starts.length, 2);
  assert.equal(stops, 1);
  await Promise.all([p1, p2]);
  assert.equal(stops, 2);
});

test('count lifecycle: stopped when the window is destroyed', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'cl-5');
  S.emit('destroyed');
  assert.equal(stops, 1);
  assert.deepEqual(await p, { ok: false, cancelled: true });
  assert.equal(stops, 1);
});

test('count lifecycle: stopped on render-process-gone', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'cl-6');
  S.emit('render-process-gone');
  assert.equal(stops, 1);
  assert.deepEqual(await p, { ok: false, cancelled: true });
  assert.equal(stops, 1);
});

test('count lifecycle: stopped when the scan throws', async () => {
  installCountSpy();
  const S = freshSender();
  S.isDestroyed = () => { throw new Error('boom'); };
  const res = await call('fs:scan', S, bigTree(), 'cl-7');
  assert.equal(res.ok, false);
  assert.equal(res.error, 'boom');
  assert.equal(stops, 1);
});

test('count lifecycle: a second window\'s scan does not stop the first window\'s count', async () => {
  installCountSpy();
  const S1 = freshSender();
  const S2 = freshSender();
  const dir = bigTree();
  const p1 = call('fs:scan', S1, dir, 'cl-8a');
  const p2 = call('fs:scan', S2, dir, 'cl-8b');
  assert.equal(starts.length, 2);
  assert.equal(stops, 0);
  await Promise.all([p1, p2]);
  assert.equal(stops, 2);
});

test('count lifecycle: the update callback is stored in scan.count', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'cl-9');
  const scan = () => h.existingState(S).scan;
  assert.deepEqual(scan().count, { state: 'running', items: 0 });
  starts[0].cb({ state: 'running', items: 42 });
  assert.deepEqual(scan().count, { state: 'running', items: 42 });
  starts[0].cb({ state: 'done', items: 99 });
  assert.deepEqual(scan().count, { state: 'done', items: 99 });
  starts[0].cb({ state: 'failed', items: 7 });
  assert.deepEqual(scan().count, { state: 'failed', items: 7 });
  await p;
});

test('count lifecycle: a synchronous failed update at start is kept', async () => {
  installCountSpy((cb) => cb({ state: 'failed', items: 0 }));
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'cl-10');
  assert.equal(h.existingState(S).scan.count.state, 'failed');
  await p;
});

test('count lifecycle: a worker crash mid-scan does not change the scan result', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = bigTree();
  const p = call('fs:scan', S, dir, 'cl-11');
  await tick();
  starts[0].cb({ state: 'failed', items: 3 });
  const res = await p;
  assert.equal(res.ok, true);
  assert.equal(res.nodeCount, countItemsSync(dir));
});

test('count lifecycle: real worker threads are gone after every exit path', async () => {
  const dir = bigTree();
  const settle = async () => {
    for (let i = 0; i < 80 && countPass.activeCount() !== 0; i++) await new Promise((r) => setTimeout(r, 25));
    return countPass.activeCount();
  };
  assert.equal(await settle(), 0);
  // normal end
  const S0 = freshSender();
  await call('fs:scan', S0, dir, 'rw-0');
  assert.equal(await settle(), 0);
  // user cancel (synchronous)
  const S1 = freshSender();
  const p1 = call('fs:scan', S1, dir, 'rw-1');
  assert.equal(countPass.activeCount(), 1);
  await call('fs:cancelScan', S1, 'rw-1');
  assert.equal(countPass.activeCount(), 0);
  await p1;
  // supersede: only the new scan's worker is live
  const S2 = freshSender();
  const p2a = call('fs:scan', S2, dir, 'rw-2a');
  const p2b = call('fs:scan', S2, dir, 'rw-2b');
  assert.equal(countPass.activeCount(), 1);
  await Promise.all([p2a, p2b]);
  assert.equal(await settle(), 0);
  // window destroyed
  const S3 = freshSender();
  const p3 = call('fs:scan', S3, dir, 'rw-3');
  assert.equal(countPass.activeCount(), 1);
  S3.emit('destroyed');
  assert.equal(countPass.activeCount(), 0);
  await p3;
});

test('count lifecycle: a count worker whose terminate never settles does not hold the scan reply (known residual)', async () => {
  const { EventEmitter } = require('node:events');
  const made = [];
  class HangFake extends EventEmitter {
    constructor() { super(); made.push(this); this.terminated = 0; }
    terminate() { this.terminated++; return new Promise(() => {}); }
  }
  countPass.startCount = (root, cb) => realStartCount(root, cb, { Worker: HangFake });
  const dir = bigTree();
  const S = freshSender();
  const res = await call('fs:scan', S, dir, 'hang-1');
  assert.equal(res.ok, true);
  assert.equal(res.nodeCount, countItemsSync(dir));
  assert.equal(made.length, 1);
  assert.equal(made[0].terminated, 1);
  assert.equal(countPass.activeCount(), 0);
});

// ---- Task 7: fs:scanSnapshot ----
// A throw inside the handler must fail by assertion, not by an uncaught TypeError.
const snapSync = (S, id, seq) => {
  const handler = h.handlers.get('fs:scanSnapshot');
  assert.equal(typeof handler, 'function', 'fs:scanSnapshot is registered');
  try { return handler({ sender: S }, id, seq); } catch (e) { return assert.fail('handler threw: ' + e.message); }
};
const snap = async (S, id, seq) => snapSync(S, id, seq);

test('scanner registration: the last-scan store lives under the userData path', () => {
  assert.ok(h.getPathNames.length >= 1);
  assert.deepEqual([...new Set(h.getPathNames)], ['userData']);
});

test('snapshot: an unknown scanId is stale and echoes seq', async () => {
  const S = freshSender();
  assert.deepEqual(await snap(S, 'nope', 5), { seq: 5, stale: true });
  assert.equal(h.existingState(S), undefined);
  installCountSpy();
  const p = call('fs:scan', S, bigTree(), 'ss-1');
  assert.deepEqual(await snap(S, 'other-id', 6), { seq: 6, stale: true });
  await p;
});

test('snapshot: a running scan returns exactly the counter fields', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'ss-2');
  const reply = await snap(S, 'ss-2', 1);
  assert.deepEqual(Object.keys(reply).sort(), ['bytes', 'children', 'count', 'currentPath', 'done', 'estimate', 'items', 'liveRoot', 'seq']);
  assert.equal(reply.done, false);
  assert.deepEqual(reply.count, { state: 'running', items: 0 });
  assert.equal(reply.estimate, null);
  assert.equal(reply.seq, 1);
  await p;
});

test('snapshot: counters grow during a scan and are monotone', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = bigTree();
  const p = call('fs:scan', S, dir, 'ss-3');
  let finished = false;
  p.then(() => { finished = true; });
  const replies = [];
  for (let i = 1; i < 100000 && !finished; i++) {
    replies.push(await snap(S, 'ss-3', i));
    await tick();
  }
  await p;
  replies.push(await snap(S, 'ss-3', 999999));
  const running = replies.filter((r) => r.done === false);
  assert.ok(running.some((r) => r.items >= 1 && r.bytes > 0 && r.currentPath.startsWith(dir)));
  for (let i = 1; i < running.length; i++) {
    assert.ok(running[i].items >= running[i - 1].items);
    assert.ok(running[i].bytes >= running[i - 1].bytes);
  }
  assert.deepEqual(replies[replies.length - 1], { seq: 999999, done: true });
});

test('snapshot: count updates are reflected', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'ss-4');
  starts[0].cb({ state: 'running', items: 42 });
  assert.deepEqual((await snap(S, 'ss-4', 1)).count, { state: 'running', items: 42 });
  starts[0].cb({ state: 'done', items: 99 });
  assert.deepEqual((await snap(S, 'ss-4', 2)).count, { state: 'done', items: 99 });
  starts[0].cb({ state: 'failed', items: 7 });
  assert.deepEqual((await snap(S, 'ss-4', 3)).count, { state: 'failed', items: 7 });
  await p;
});

test('snapshot: seq is echoed; a non-finite seq becomes 0; hostile scanIds are stale', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'ss-5');
  const seqs = [3, 0, '7', NaN, undefined, {}, null];
  const want = [3, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < seqs.length; i++) assert.equal((await snap(S, 'ss-5', seqs[i])).seq, want[i], String(seqs[i]));
  for (const bad of [undefined, null, 5, {}, ['ss-5']]) {
    assert.deepEqual(await snap(S, bad, 2), { seq: 2, stale: true });
  }
  await p;
});

test('snapshot: after the scan ended the id replies done; an older id replies stale', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = bigTree();
  await call('fs:scan', S, dir, 'ss-6a');
  assert.deepEqual(await snap(S, 'ss-6a', 1), { seq: 1, done: true });
  await call('fs:scan', S, dir, 'ss-6b');
  assert.deepEqual(await snap(S, 'ss-6a', 2), { seq: 2, stale: true });
  assert.deepEqual(await snap(S, 'ss-6b', 3), { seq: 3, done: true });
});

test('snapshot: a superseded scan\'s id replies done after it unwound, the new id is running', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = bigTree();
  const p1 = call('fs:scan', S, dir, 'ss-7a');
  const p2 = call('fs:scan', S, dir, 'ss-7b');
  await p1;
  assert.deepEqual(await snap(S, 'ss-7a', 1), { seq: 1, done: true });
  const b = await snap(S, 'ss-7b', 2);
  assert.equal(b.done, false);
  await p2;
});

test('snapshot: nothing for a destroyed window', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'ss-8');
  S.emit('destroyed');
  assert.deepEqual(await snap(S, 'ss-8', 1), { seq: 1, stale: true });
  await p;
});

test('snapshot: another window cannot read this scan', async () => {
  installCountSpy();
  const S = freshSender();
  const B = freshSender();
  const dir = bigTree();
  const p = call('fs:scan', S, dir, 'ss-9');
  assert.deepEqual(await snap(B, 'ss-9', 1), { seq: 1, stale: true });
  const pb = call('fs:scan', B, dir, 'ss-9b');
  assert.deepEqual(await snap(B, 'ss-9', 2), { seq: 2, stale: true });
  await Promise.all([p, pb]);
  assert.deepEqual(await snap(B, 'ss-9', 3), { seq: 3, stale: true });
});

test('snapshot: reply size does not grow with the tree', async () => {
  installCountSpy();
  const small = h.mkTmp('small');
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(small, 'f' + i), 'x');
  const large = h.mkTmp('large');
  for (let d = 0; d < 20; d++) {
    fs.mkdirSync(path.join(large, 'd' + d));
    for (let f = 0; f < 100; f++) fs.writeFileSync(path.join(large, 'd' + d, 'f' + f), 'x');
  }
  const midReply = async (dir, id) => {
    const S = freshSender();
    const p = call('fs:scan', S, dir, id);
    const ctrl = h.existingState(S).scan.ctrl;
    let reply = null;
    h.cutAtVisit(ctrl, 5, () => { reply = snapSync(S, id, 1); });
    await p;
    return reply;
  };
  const a = await midReply(small, 'ss-10a');
  const b = await midReply(large, 'ss-10b');
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort());
  assert.deepEqual(Object.keys(a).sort(), ['bytes', 'children', 'count', 'currentPath', 'done', 'estimate', 'items', 'liveRoot', 'seq']);
  const size = (r) => Buffer.byteLength(JSON.stringify({ ...r, liveRoot: null, children: [] }));
  const la = size(a);
  const lb = size(b);
  assert.ok(Math.abs(la - lb) <= Math.abs(a.currentPath.length - b.currentPath.length) + 16, `${la} vs ${lb}`);
  assert.ok(Buffer.byteLength(JSON.stringify(a)) <= SNAPSHOT_MAX_BYTES);
  assert.ok(Buffer.byteLength(JSON.stringify(b)) <= SNAPSHOT_MAX_BYTES);
});

test('snapshot: currentPath is cut to its last 1024 characters and the whole reply stays under 8 KiB', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'ss-11');
  const ctrl = h.existingState(S).scan.ctrl;
  let reply = null;
  h.cutAtVisit(ctrl, 5, () => {
    ctrl.currentPath = 'a'.repeat(3072) + 'b'.repeat(1024);
    reply = snapSync(S, 'ss-11', 1);
  });
  await p;
  assert.equal(reply.currentPath, 'b'.repeat(1024));
  const { liveRoot, children, ...counters } = reply;
  assert.ok(Buffer.byteLength(JSON.stringify(counters)) <= 8192);
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) <= SNAPSHOT_MAX_BYTES);
});

test('scan: the per-directory scan:progress message is gone', async () => {
  installCountSpy();
  const S = freshSender();
  await call('fs:scan', S, fixture(), 'ss-12');
  assert.equal(S.sent.filter((m) => m.channel === 'scan:progress').length, 0);
  assert.equal(S.sent.length, 0);
});

test('snapshot: a never-scanned folder has estimate null after resolution', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 'ss-13');
  await tick();
  await tick();
  assert.equal((await snap(S, 'ss-13', 1)).estimate, null);
  await p;
});

// ---- Task 8: last-scan store ----
const STORE = () => path.join(h.userData, 'lastScans.json');
function stored(dir) {
  let all = {};
  try { all = JSON.parse(fs.readFileSync(STORE(), 'utf8')); } catch (_) { all = {}; }
  return all[path.resolve(dir)];
}
function smallTree(name = 'st') {
  const dir = h.mkTmp(name);
  fs.mkdirSync(path.join(dir, 'a'));
  fs.writeFileSync(path.join(dir, 'a', 'f1'), 'x'.repeat(5000));
  fs.writeFileSync(path.join(dir, 'f2'), 'y'.repeat(9000));
  return dir;
}

test('store: a normal end writes size, node count and a date', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = smallTree();
  const res = await call('fs:scan', S, dir, 'st-1');
  const tree = rebuildTree(await pullAll(h, S, res));
  const e = stored(dir);
  assert.deepEqual(Object.keys(e).sort(), ['date', 'items', 'size']);
  assert.equal(e.size, tree.size);
  assert.ok(e.size > 0);
  assert.equal(e.items, res.nodeCount);
  assert.ok(Math.abs(e.date - Date.now()) < 5000);
  await call('fs:releaseScan', S, 'st-1');
});

test('store: a rescan replaces the entry', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = smallTree();
  const r1 = await call('fs:scan', S, dir, 'st-2a');
  const first = stored(dir);
  fs.writeFileSync(path.join(dir, 'new'), 'z');
  const r2 = await call('fs:scan', S, dir, 'st-2b');
  assert.equal(r2.nodeCount, r1.nodeCount + 1);
  assert.equal(stored(dir).items, first.items + 1);
});

test('store: a user cancel writes nothing', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = bigTree('st3');
  const p = call('fs:scan', S, dir, 'st-3');
  await call('fs:cancelScan', S, 'st-3');
  const res = await p;
  assert.equal(res.partial, true);
  assert.equal(stored(dir), undefined);
});

test('store: a user cancel at the very last visit of a complete tree writes nothing', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = h.mkTmp('st3b');
  fs.writeFileSync(path.join(dir, 'a'), 'x');
  fs.writeFileSync(path.join(dir, 'b'), 'x');
  const p = call('fs:scan', S, dir, 'st-3b');
  const ctrl = h.existingState(S).scan.ctrl;
  h.cutAtVisit(ctrl, 3, () => h.scanner.cancelScanCtrl(ctrl, 'user'));
  const res = await p;
  assert.equal(res.ok, true);
  assert.equal(res.partial, false);
  assert.equal(ctrl.cancelled, true);
  assert.equal(stored(dir), undefined);
});

test('store: a superseded scan writes nothing, the superseding one writes its own', async () => {
  installCountSpy();
  const S = freshSender();
  const dirA = bigTree('st4a');
  const dirB = smallTree('st4b');
  const p1 = call('fs:scan', S, dirA, 'st-4a');
  const p2 = call('fs:scan', S, dirB, 'st-4b');
  await Promise.all([p1, p2]);
  assert.equal(stored(dirA), undefined);
  assert.ok(stored(dirB));
});

test('store: a window destroyed mid-scan writes nothing', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = bigTree('st5');
  const p = call('fs:scan', S, dir, 'st-5');
  S.emit('destroyed');
  assert.deepEqual(await p, { ok: false, cancelled: true });
  assert.equal(stored(dir), undefined);
});

test('store: a sender that reports destroyed at the end writes nothing', async () => {
  installCountSpy();
  const S = freshSender();
  let calls = 0;
  S.isDestroyed = () => ++calls > 1; // alive for the keep check, gone for the store check
  const dir = smallTree('st6');
  const res = await call('fs:scan', S, dir, 'st-6');
  assert.equal(res.ok, true);
  assert.equal(stored(dir), undefined);
  let gone = false;
  S.isDestroyed = () => gone;
  const dir2 = smallTree('st6b');
  const p = call('fs:scan', S, dir2, 'st-6b');
  gone = true;
  assert.deepEqual(await p, { ok: false, cancelled: true });
  assert.equal(stored(dir2), undefined);
});

test('store: a plain-file root writes nothing', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = h.mkTmp('st7');
  const file = path.join(dir, 'file');
  fs.writeFileSync(file, 'x');
  const res = await call('fs:scan', S, file, 'st-7');
  assert.equal(res.ok, true);
  assert.equal(stored(file), undefined);
});

test('store: an unreadable or missing root writes nothing', async () => {
  installCountSpy();
  const S = freshSender();
  const missing = path.join(h.mkTmp('st8'), 'missing');
  const res = await call('fs:scan', S, missing, 'st-8');
  assert.equal(res.ok, true);
  assert.equal(res.nodeCount, 1);
  assert.equal(stored(missing), undefined);
  if (!isRoot) {
    const dir = h.mkTmp('st8b');
    const locked = path.join(dir, 'locked');
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o000);
    const res2 = await call('fs:scan', S, locked, 'st-8b');
    assert.equal(res2.ok, true);
    assert.equal(stored(locked), undefined);
  }
});

test('store: an exception in the scan writes nothing', async () => {
  installCountSpy();
  const S = freshSender();
  S.isDestroyed = () => { throw new Error('boom'); };
  const dir = smallTree('st9');
  const res = await call('fs:scan', S, dir, 'st-9');
  assert.equal(res.ok, false);
  assert.equal(stored(dir), undefined);
});

test('store: a corrupt lastScans.json before the scan is replaced by a valid file after a normal end', async () => {
  installCountSpy();
  // a fresh harness instance would re-read the file; here the file is corrupt before the first read of a new key
  fs.writeFileSync(STORE(), '{{{');
  const S = freshSender();
  const dir = smallTree('st10');
  const res = await call('fs:scan', S, dir, 'st-10');
  assert.equal(res.ok, true);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(STORE(), 'utf8')));
  assert.ok(stored(dir));
});

test('snapshot: a second scan of the same folder carries a last-scan estimate', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = smallTree('st11');
  const first = await call('fs:scan', S, dir, 'st-11a');
  const e = stored(dir);
  const p = call('fs:scan', S, dir, 'st-11b');
  await tick();
  await tick();
  const reply = await snap(S, 'st-11b', 1);
  assert.deepEqual(reply.estimate, { kind: 'last', items: first.nodeCount, bytes: e.size, date: e.date });
  await p;
});

// ---- fix round 3 pins ----

test('snapshot: a numeric scanId that equals the running scan\'s numeric id is stale, while the scan runs and after it ended', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree(), 4242);
  assert.equal(h.existingState(S).scan.id, 4242); // the scan really runs under the numeric id
  assert.deepEqual(await snap(S, 4242, 3), { seq: 3, stale: true });
  assert.equal(await snap(S, '4242', 4).then((r) => r.stale), true); // and the string form is not that id either
  await p;
  assert.deepEqual(await snap(S, 4242, 5), { seq: 5, stale: true });
});

// ---- fix round 4 pins ----

test('store: the stored size is the root size, not the allocated size, when the tree holds a symlink', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = h.mkTmp('q1');
  fs.writeFileSync(path.join(dir, 'f.txt'), 'abc');
  fs.symlinkSync('/nonexistent/target/of/some/length', path.join(dir, 'lnk'));
  const res = await call('fs:scan', S, dir, 'q1');
  assert.equal(res.ok, true);
  const tree = rebuildTree(await pullAll(h, S, res));
  assert.notEqual(tree.size, tree.allocated, 'control: a symlink makes size differ from allocated');
  assert.equal(stored(dir).size, tree.size);
  assert.notEqual(stored(dir).size, tree.allocated);
  await call('fs:releaseScan', S, 'q1');
});

test('scan: a scan superseded and then failing leaves the superseding scan snapshot-able and cancellable as partial', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = bigTree('q2');
  const pA = call('fs:scan', S, dir, 'q2-A');
  const ctrl = h.existingState(S).scan.ctrl;
  let pB = null;
  h.cutAtVisit(ctrl, 5, () => { pB = call('fs:scan', S, dir, 'q2-B'); throw new Error('boom in A'); });
  const rA = await pA;
  assert.deepEqual(rA, { ok: false, error: 'boom in A' });
  assert.ok(pB, 'B was started');
  const slot = h.existingState(S).scan;
  assert.ok(slot, "A's catch must not clear B's slot");
  assert.equal(slot.id, 'q2-B');
  const sn = await snap(S, 'q2-B', 1);
  assert.equal(sn.done, false);
  assert.equal(sn.stale, undefined);
  await call('fs:cancelScan', S, 'q2-B');
  const rB = await pB;
  assert.equal(rB.ok, true);
  assert.equal(rB.partial, true);
  await call('fs:releaseScan', S, 'q2-B');
});

test('snapshot: after a numeric-id scan ended, neither its numeric nor its string form replies done', async () => {
  installCountSpy();
  const S = freshSender();
  await call('fs:scan', S, smallTree('q5'), 4242);
  assert.equal(h.existingState(S).endedScanId, 4242, 'the ended id is the numeric one');
  assert.deepEqual(await snap(S, '4242', 6), { seq: 6, stale: true });
  assert.deepEqual(await snap(S, 4242, 7), { seq: 7, stale: true });
  // control: a string-id scan that ended does reply done
  await call('fs:scan', S, smallTree('q5b'), 'q5-str');
  assert.deepEqual(await snap(S, 'q5-str', 8), { seq: 8, done: true });
});

test('snapshot: items and bytes are the scan\'s own two counters, taken mid-scan when they differ', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = h.mkTmp('r4cnt');
  for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(dir, 'f' + i), 'x'.repeat(20000));
  const p = call('fs:scan', S, dir, 'r4-cnt');
  const ctrl = h.existingState(S).scan.ctrl;
  let reply = null;
  let seen = null;
  h.cutAtVisit(ctrl, 5, () => { reply = snapSync(S, 'r4-cnt', 1); seen = { items: ctrl.items, bytes: ctrl.bytes, yc: ctrl.yieldCounter }; });
  await p;
  assert.equal(seen.items, 5);
  assert.ok(seen.bytes > 100 && seen.bytes !== seen.items, 'control: the two counters differ');
  assert.equal(reply.items, seen.items);
  assert.equal(reply.bytes, seen.bytes);
});

test('cancel: a string form of a running numeric scan id does not cancel it, the numeric id does', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree('r4cx'), 4242);
  await call('fs:cancelScan', S, '4242');
  assert.equal(h.existingState(S).scan.ctrl.cancelled, false);
  await call('fs:cancelScan', S, 4242);
  assert.equal(h.existingState(S).scan.ctrl.cancelled, true);
  await p;
});

// ---- fix round 5 pins ----

test('chunk and release: a numeric transfer id is compared strictly (string form refused, numeric form served)', async () => {
  installCountSpy();
  const S = freshSender();
  const res = await call('fs:scan', S, smallTree('r5a4'), 4242);
  assert.equal(res.ok, true);
  assert.equal(res.scanId, 4242, 'the transfer runs under the numeric id');
  assert.equal((await call('fs:scanChunk', S, '4242', 0)).ok, false);
  await call('fs:releaseScan', S, '4242'); // the string form must not free it
  assert.equal((await call('fs:scanChunk', S, 4242, 0)).ok, true);
  await call('fs:releaseScan', S, 4242);
  assert.equal((await call('fs:scanChunk', S, 4242, 0)).ok, false);
});

test('scan: an empty or zero scan id is replaced by a generated non-empty string id', async () => {
  installCountSpy();
  const S = freshSender();
  const seen = [];
  for (const bad of ['', 0, null, undefined]) {
    const res = await call('fs:scan', S, smallTree('r5a9'), bad);
    assert.equal(res.ok, true, String(bad));
    assert.equal(typeof res.scanId, 'string', String(bad));
    assert.match(res.scanId, /^\d+$/, String(bad));
    assert.equal(h.existingState(S).endedScanId, res.scanId);
    assert.equal(h.existingState(S).transfer.id, res.scanId);
    seen.push(res.scanId);
    await call('fs:releaseScan', S, res.scanId);
  }
  assert.equal(seen.length, 4);
});

test('snapshot: the empty id is stale on a window state that has not ended a scan yet', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree('r5end'), 'r5-end');
  assert.equal(h.existingState(S).endedScanId, null, 'control: nothing ended yet');
  assert.deepEqual(await snap(S, '', 1), { seq: 1, stale: true });
  assert.deepEqual(await snap(S, 'r5-end', 2).then((r) => r.done), false);
  await p;
});

test('store: a complete scan of an empty folder stores size 0, one item and a date', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = h.mkTmp('r5empty');
  const res = await call('fs:scan', S, dir, 'r5-empty');
  assert.equal(res.ok, true);
  assert.equal(res.nodeCount, 1);
  const e = stored(dir);
  assert.ok(e, 'a record was stored');
  assert.deepEqual(Object.keys(e).sort(), ['date', 'items', 'size']);
  assert.equal(e.size, 0);
  assert.equal(e.items, 1);
  assert.ok(Math.abs(e.date - Date.now()) < 5000);
  await call('fs:releaseScan', S, 'r5-empty');
});

test('snapshot: while a newer scan runs, the id of the scan that ended before it replies done and an older id stale', async () => {
  installCountSpy();
  const S = freshSender();
  const dir = bigTree('r5two');
  await call('fs:scan', S, dir, 'r5-old');
  const p = call('fs:scan', S, dir, 'r5-new');
  assert.deepEqual(await snap(S, 'r5-old', 1), { seq: 1, done: true });
  assert.deepEqual(await snap(S, 'r5-never', 2), { seq: 2, stale: true });
  assert.equal((await snap(S, 'r5-new', 3)).done, false);
  await p;
});

test('snapshot: after a user cancel and before the scan unwinds the snapshot still shows the counters; once it ended it is done', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree('r5cancel'), 'r5-cancel');
  await call('fs:cancelScan', S, 'r5-cancel');
  assert.equal(h.existingState(S).scan.ctrl.cancelled, true, 'control: the cancel is in');
  const during = await snap(S, 'r5-cancel', 1);
  assert.deepEqual(Object.keys(during).sort(), ['bytes', 'children', 'count', 'currentPath', 'done', 'estimate', 'items', 'liveRoot', 'seq']);
  assert.equal(during.done, false);
  assert.equal(during.stale, undefined);
  const res = await p;
  assert.equal(res.ok, true);
  assert.deepEqual(await snap(S, 'r5-cancel', 2), { seq: 2, done: true });
  await call('fs:releaseScan', S, 'r5-cancel');
});

test('snapshot: a finite non-integer seq is echoed as it is, an infinite one becomes 0', async () => {
  installCountSpy();
  const S = freshSender();
  const p = call('fs:scan', S, bigTree('r5seq'), 'r5-seq');
  assert.equal((await snap(S, 'r5-seq', 1.5)).seq, 1.5);
  assert.equal((await snap(S, 'r5-seq', -2.25)).seq, -2.25);
  assert.equal((await snap(S, 'r5-seq', Infinity)).seq, 0);
  assert.equal((await snap(S, 'r5-seq', 7)).seq, 7);
  await p;
});
