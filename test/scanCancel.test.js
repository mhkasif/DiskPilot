'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeHarness } = require('./mainHarness');

const h = makeHarness();
const { scanNode, cancelScanCtrl } = h.scanner;
const { createCtrl } = require('../src/main/scanCtrl');
const { call, existingState } = h;

const cutUser = (ctrl, n, reason = 'user') => h.cutAtVisit(ctrl, n, () => cancelScanCtrl(ctrl, reason));
const runRaw = (dir, ctrl) => scanNode(dir, h.makeSender(1), 's', ctrl, new Set());
// A scan that must return a node: a null result is an assertion failure, not a crash later on.
const run = async (dir, ctrl) => {
  const n = await runRaw(dir, ctrl);
  assert.notEqual(n, null, 'scanNode returned null');
  return n;
};

function put(file, n) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x'.repeat(n));
}

// root { p/{pf}, q/{qf} } with different file sizes
function twoDirs() {
  const dir = h.mkTmp('two');
  put(path.join(dir, 'p', 'pf'), 5000);
  put(path.join(dir, 'q', 'qf'), 9000);
  return dir;
}

// the 7-node fixture of ipcHandlers.test.js
function makeFixture() {
  const dir = h.mkTmp('fixture');
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'empty'));
  fs.writeFileSync(path.join(dir, 'f1.txt'), 'x'.repeat(5000));
  fs.writeFileSync(path.join(dir, 'a', 'f2.txt'), 'y'.repeat(9000));
  fs.writeFileSync(path.join(dir, 'a', 'b', 'f3.txt'), 'z');
  return dir;
}

function assertSums(node) {
  if (!node.isDir || !Array.isArray(node.children)) return;
  let size = 0, allocated = 0, files = 0, folders = 0;
  for (const c of node.children) {
    size += c.size; allocated += c.allocated;
    files += c.isDir ? c.files : 1;
    folders += c.isDir ? 1 + c.folders : 0;
  }
  assert.equal(node.size, size, `size of ${node.path}`);
  assert.equal(node.allocated, allocated, `allocated of ${node.path}`);
  assert.equal(node.files, files, `files of ${node.path}`);
  assert.equal(node.folders, folders, `folders of ${node.path}`);
  for (let i = 1; i < node.children.length; i++) {
    assert.ok(node.children[i - 1].size >= node.children[i].size, `sorted ${node.path}`);
  }
  node.children.forEach(assertSums);
}

function anyIncomplete(n) {
  return 'incomplete' in n || (Array.isArray(n.children) && n.children.some(anyIncomplete));
}

test('scanNode: a user cancel before the first child returns the root incomplete with no children', async () => {
  const dir = h.mkTmp('pre');
  put(path.join(dir, 'a'), 100);
  put(path.join(dir, 'b'), 100);
  const ctrl = createCtrl();
  cancelScanCtrl(ctrl, 'user');
  const node = await run(dir, ctrl);
  assert.equal(node.incomplete, true);
  assert.deepEqual(node.children, []);
  assert.equal(node.size, 0);
  assert.equal('partial' in node, false);
});

test('scanNode: a superseded or window cancel before the first child returns null', async () => {
  const dir = h.mkTmp('pre2');
  put(path.join(dir, 'a'), 100);
  for (const reason of ['superseded', 'window']) {
    const ctrl = createCtrl();
    cancelScanCtrl(ctrl, reason);
    assert.equal(await runRaw(dir, ctrl), null, reason);
  }
});

test('scanNode: a cut at the entry of the second directory attaches it empty and marks the root', async () => {
  const dir = twoDirs();
  const ctrl = createCtrl();
  cutUser(ctrl, 4);
  const root = await run(dir, ctrl);
  assert.equal(root.incomplete, true);
  assert.equal(root.children.length, 2);
  const cut = root.children.filter(c => c.incomplete === true);
  const done = root.children.filter(c => !('incomplete' in c));
  assert.equal(cut.length, 1);
  assert.equal(done.length, 1);
  assert.deepEqual(cut[0].children, []);
  assert.ok(done[0].size > 0);
  assert.equal(root.size, done[0].size);
  assertSums(root);
});

test('scanNode: a cut at the first directory leaves the unvisited sibling out', async () => {
  const dir = twoDirs();
  const ctrl = createCtrl();
  cutUser(ctrl, 2);
  const root = await run(dir, ctrl);
  assert.equal(root.incomplete, true);
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0].incomplete, true);
  assert.deepEqual(root.children[0].children, []);
  assertSums(root);
});

test('scanNode: a cut inside a directory marks the parent through the loop guard', async () => {
  const dir = twoDirs();
  const ctrl = createCtrl();
  cutUser(ctrl, 3);
  const root = await run(dir, ctrl);
  assert.equal(root.incomplete, true);
  assert.equal(root.children.length, 1);
  assert.equal('incomplete' in root.children[0], false);
  assertSums(root);
});

test('scanNode: an ancestor whose only entry was cut is incomplete too, and the sums stay right', async () => {
  const dir = h.mkTmp('anc');
  put(path.join(dir, 'd', 'e', 'ef'), 5000);
  put(path.join(dir, 'd', 'g', 'gf'), 9000);
  const ctrl = createCtrl();
  cutUser(ctrl, 5);
  const root = await run(dir, ctrl);
  const d = root.children[0];
  assert.equal(d.incomplete, true);
  assert.equal(root.incomplete, true);
  const cut = d.children.filter(c => c.incomplete === true);
  assert.equal(cut.length, 1);
  assert.deepEqual(cut[0].children, []);
  assertSums(root);
});

test('scanNode: a cancel after the last entry leaves the tree complete', async () => {
  const dir = h.mkTmp('chain');
  put(path.join(dir, 'a', 'b', 'file'), 100);
  const ctrl = createCtrl();
  cutUser(ctrl, 4);
  const root = await run(dir, ctrl);
  assert.equal(anyIncomplete(root), false);
  assert.equal(root.files, 1);
});

test('scanNode: reason matrix at the same cut', async () => {
  const expect = { user: 'node', superseded: 'null', window: 'null' };
  for (const reason of Object.keys(expect)) {
    const dir = twoDirs();
    const ctrl = createCtrl();
    cutUser(ctrl, 4, reason);
    const res = await runRaw(dir, ctrl);
    assert.equal(res === null ? 'null' : 'node', expect[reason], reason);
  }
});

test('scanNode: a superseded or window pre-cancel on a single-file root returns null', async () => {
  const dir = h.mkTmp('file');
  const f = path.join(dir, 'only');
  put(f, 100);
  for (const reason of ['superseded', 'window']) {
    const ctrl = createCtrl();
    cancelScanCtrl(ctrl, reason);
    assert.equal(await runRaw(f, ctrl), null, reason);
  }
  const ctrl = createCtrl();
  cancelScanCtrl(ctrl, 'user');
  const node = await run(f, ctrl);
  assert.equal(node.files, 1);
});

test('scanNode: a user cancel overridden by supersede mid-unwind returns null', async () => {
  const dir = twoDirs();
  const ctrl = createCtrl();
  h.cutAtVisit(ctrl, 4, () => { cancelScanCtrl(ctrl, 'user'); cancelScanCtrl(ctrl, 'superseded'); });
  assert.equal(await runRaw(dir, ctrl), null);
});

test('scanNode: an unreadable directory is an error node, never incomplete', async (t) => {
  if (process.platform === 'win32' || process.getuid() === 0) { t.skip('chmod 000 is not enforced here'); return; }
  const dir = h.mkTmp('locked');
  const locked = path.join(dir, 'locked');
  put(path.join(locked, 'x'), 10);
  fs.chmodSync(locked, 0o000);
  try {
    const ctrl = createCtrl();
    cancelScanCtrl(ctrl, 'user');
    const node = await run(locked, ctrl);
    assert.equal(node.error, true);
    assert.equal('incomplete' in node, false);
    assert.deepEqual(node.children, []);
    const control = await run(locked, createCtrl());
    assert.equal(control.error, true);
    assert.equal('incomplete' in control, false);
    assert.deepEqual(control.children, []);
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test('scanNode: yieldCounter lives in the ctrl and counts visits', async () => {
  const a = createCtrl();
  const b = createCtrl();
  const [ra, rb] = await Promise.all([run(makeFixture(), a), run(makeFixture(), b)]);
  assert.ok(ra && rb);
  assert.equal(a.yieldCounter, 7);
  assert.equal(b.yieldCounter, 7);
});

test('fs:scan: a second scan marks the first one superseded', async () => {
  const S = h.makeSender(11);
  const dir = makeFixture();
  const p1 = call('fs:scan', S, dir, 'one');
  const ctrl1 = existingState(S).scan.ctrl;
  const p2 = call('fs:scan', S, dir, 'two');
  assert.equal(ctrl1.reason, 'superseded');
  assert.equal(ctrl1.cancelled, true);
  await Promise.all([p1, p2]);
});

test('fs:cancelScan: marks the running scan with reason user', async () => {
  const S = h.makeSender(12);
  const p = call('fs:scan', S, makeFixture(), 'x');
  const ctrl = existingState(S).scan.ctrl;
  await call('fs:cancelScan', S, 'x');
  assert.equal(ctrl.cancelled, true);
  assert.equal(ctrl.reason, 'user');
  await p;
});

// ── Task 3: fs:scan keeps a user-cancelled result ───────────────────────────
const { rebuildTree } = require('../src/main/treeTransfer');
const { buildFixtureTree, cleanupFixtureTree } = require('./fixtures/buildTree');

async function pullAll(sender, res) {
  const chunks = [];
  for (let i = 0; i < res.chunkCount; i++) {
    const part = await call('fs:scanChunk', sender, res.scanId, i);
    assert.equal(part.ok, true);
    chunks.push(part);
  }
  return chunks;
}
function countNodes(n) {
  return 1 + (Array.isArray(n.children) ? n.children.reduce((s, c) => s + countNodes(c), 0) : 0);
}
function cutScan(S, id, n, action) {
  const ctrl = existingState(S).scan.ctrl;
  h.cutAtVisit(ctrl, n, action);
}

test('fs:scan: a user cancel mid-scan keeps the partial tree and replies partial:true', async () => {
  const S = h.makeSender(21);
  const p = call('fs:scan', S, twoDirs(), 'pa');
  cutScan(S, 'pa', 4, () => call('fs:cancelScan', S, 'pa'));
  const res = await p;
  assert.equal(res.ok, true);
  assert.equal(res.partial, true);
  const tree = rebuildTree(await pullAll(S, res));
  assert.equal(tree.partial, true);
  assert.equal(tree.incomplete, true);
  assert.equal(countNodes(tree), res.nodeCount);
  assert.equal(existingState(S).transfer.id, 'pa');
  assert.equal(existingState(S).scan, null);
  await call('fs:releaseScan', S, 'pa');
  assert.equal(existingState(S).transfer, null);
});

test('fs:scan: a finished scan replies partial:false and carries no marks', async () => {
  const S = h.makeSender(22);
  const res = await call('fs:scan', S, makeFixture(), 'pb');
  assert.equal(res.partial, false);
  for (const v of Object.values(res)) assert.ok(['string', 'number', 'boolean'].includes(typeof v));
  const tree = rebuildTree(await pullAll(S, res));
  assert.equal(anyIncomplete(tree), false);
  assert.equal('partial' in tree, false);
  await call('fs:releaseScan', S, 'pb');
});

test('fs:scan: a user cancel that arrives after the last entry is a complete result', async () => {
  const S = h.makeSender(23);
  const dir = h.mkTmp('chain2');
  put(path.join(dir, 'a', 'b', 'file'), 100);
  const p = call('fs:scan', S, dir, 'pc');
  cutScan(S, 'pc', 4, () => call('fs:cancelScan', S, 'pc'));
  const res = await p;
  assert.equal(res.ok, true);
  assert.equal(res.partial, false);
  const tree = rebuildTree(await pullAll(S, res));
  assert.equal(anyIncomplete(tree), false);
  assert.equal('partial' in tree, false);
  await call('fs:releaseScan', S, 'pc');
});

test('fs:scan: a new scan after a user cancel never shows the old result', async () => {
  const S = h.makeSender(24);
  const dir = twoDirs();
  let p2;
  const p1 = call('fs:scan', S, dir, 'one');
  cutScan(S, 'one', 4, () => {
    call('fs:cancelScan', S, 'one');
    p2 = call('fs:scan', S, dir, 'two');
  });
  assert.deepEqual(await p1, { ok: false, cancelled: true });
  assert.equal((await p2).ok, true);
  assert.equal((await call('fs:scanChunk', S, 'one', 0)).ok, false);
  assert.equal((await call('fs:scanChunk', S, 'two', 0)).ok, true);
  await call('fs:releaseScan', S, 'two');
});

test('fs:scan: a window that goes away after a user cancel discards the result', async () => {
  const S = h.makeSender(25);
  const p = call('fs:scan', S, twoDirs(), 'pe');
  cutScan(S, 'pe', 4, () => { call('fs:cancelScan', S, 'pe'); S.emit('destroyed'); });
  assert.deepEqual(await p, { ok: false, cancelled: true });
  assert.equal(existingState({ id: S.id }), undefined);
});

test('fs:cancelScan: a second cancel for the same scan changes nothing', async () => {
  const S = h.makeSender(26);
  const p = call('fs:scan', S, twoDirs(), 'pf');
  const ctrl = existingState(S).scan.ctrl;
  cutScan(S, 'pf', 4, () => { call('fs:cancelScan', S, 'pf'); call('fs:cancelScan', S, 'pf'); });
  const res = await p;
  assert.equal(ctrl.reason, 'user');
  assert.equal(res.ok, true);
  assert.equal(res.partial, true);
  await call('fs:releaseScan', S, 'pf');
});

test('fs:scan: the P0 fixture scans without marks', async () => {
  const S = h.makeSender(27);
  const root = h.mkTmp('fx');
  buildFixtureTree(root);
  try {
    const res = await call('fs:scan', S, root, 'pg');
    assert.equal(res.partial, false);
    const tree = rebuildTree(await pullAll(S, res));
    assert.equal(anyIncomplete(tree), false);
    assert.equal('partial' in tree, false);
    await call('fs:releaseScan', S, 'pg');
  } finally {
    cleanupFixtureTree(root);
  }
});

test('fs:cancelScan: a cancel for another scan id leaves the running scan complete', async () => {
  const S = h.makeSender(28);
  const p = call('fs:scan', S, twoDirs(), 'pw');
  const ctrl = existingState(S).scan.ctrl;
  await call('fs:cancelScan', S, 'not-pw');
  assert.equal(ctrl.cancelled, false);
  assert.equal(ctrl.reason, null);
  const res = await p;
  assert.equal(res.ok, true);
  assert.equal(res.partial, false);
  assert.equal(res.nodeCount, 5);
  await call('fs:releaseScan', S, 'pw');
});

test('fs:cancelScan: with no running scan it replies nothing and throws nothing', async () => {
  const S = h.makeSender(29);
  await call('fs:scan', S, makeFixture(), 'pdone');
  assert.doesNotThrow(() => call('fs:cancelScan', S, 'pdone'));
  assert.doesNotThrow(() => call('fs:cancelScan', S, 'other'));
  assert.equal(existingState(S).scan, null);
  await call('fs:releaseScan', S, 'pdone');
});

test('fs:scan: a superseded or window cancel after the last entry still discards the result', async () => {
  for (const reason of ['superseded', 'window']) {
    const S = h.makeSender(reason === 'superseded' ? 30 : 31);
    const dir = h.mkTmp('chain3');
    put(path.join(dir, 'a', 'b', 'file'), 100);
    const p = call('fs:scan', S, dir, `pd-${reason}`);
    cutScan(S, 'x', 4, () => cancelScanCtrl(existingState(S).scan.ctrl, reason));
    assert.deepEqual(await p, { ok: false, cancelled: true }, reason);
    assert.equal(existingState(S).transfer, null);
  }
});
