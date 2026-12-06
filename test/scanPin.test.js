'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { buildFixtureTree, cleanupFixtureTree } = require('./fixtures/buildTree');
const { loadScanner } = require('./helpers/loadScanner');
const { rebuildTree, flattenTree } = require('../src/main/treeTransfer');
const SKIP_REASON = process.platform === 'win32' ? 'win32: no chmod-000 / POSIX symlink semantics'
  : (typeof process.getuid === 'function' && process.getuid() === 0) ? 'root: chmod 000 does not block readdir' : false;
const roots = [];
const mkRoot = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-test-pin-')); roots.push(d); return d; };
const loaders = [];
test.after(() => { for (const d of roots) cleanupFixtureTree(d); for (const l of loaders) l.cleanup(); });

test('buildFixtureTree creates the notable entries', { skip: SKIP_REASON }, () => {
  const root = mkRoot();
  const { paths } = buildFixtureTree(root);
  assert.equal(fs.lstatSync(paths.symlink).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(paths.symlink), 'big.dat');
  const a = fs.lstatSync(paths.hardlinkA); const b = fs.lstatSync(paths.hardlinkB);
  assert.equal(a.nlink, 2);
  assert.equal(a.ino, b.ino);
  assert.equal(fs.lstatSync(paths.locked).mode & 0o777, 0);
  assert.throws(() => fs.readdirSync(paths.locked), { code: 'EACCES' });
  assert.deepEqual(fs.readdirSync(root).sort(), ['alpha', 'empty', 'omega', 'top.txt']);
  const sz = (p) => fs.statSync(p).size;
  assert.equal(sz(paths.topFile), 5000);
  assert.equal(sz(paths.bigFile), 16385);
  assert.equal(sz(paths.midFile), 4097);
  assert.equal(sz(paths.deepFile), 1);
  assert.equal(sz(paths.upperFile), 1);
  assert.equal(sz(paths.leafFile), 8193);
  assert.equal(sz(paths.hardlinkA), 8193);
  assert.equal(sz(paths.hardlinkB), 8193);
});

test('buildFixtureTree refuses a non-empty directory', { skip: SKIP_REASON }, () => {
  const root = mkRoot();
  fs.writeFileSync(path.join(root, 'f'), 'x');
  assert.throws(() => buildFixtureTree(root), /empty directory/);
});

test('cleanupFixtureTree removes a fixture containing an unreadable directory', { skip: SKIP_REASON }, () => {
  const root = mkRoot();
  buildFixtureTree(root);
  cleanupFixtureTree(root);
  assert.equal(fs.existsSync(root), false);
  const second = mkRoot();
  buildFixtureTree(second);
  assert.throws(() => fs.rmSync(second, { recursive: true }));
  cleanupFixtureTree(second);
  assert.equal(fs.existsSync(second), false);
});

// ---- characterization pin of the current (finished) scan result ----
async function runScan(root, scanId) {
  const loader = loadScanner({});
  loaders.push(loader);
  const sender = loader.makeSender(1);
  const res = await loader.call('fs:scan', sender, root, scanId);
  const chunks = [];
  for (let i = 0; i < res.chunkCount; i++) chunks.push(await loader.call('fs:scanChunk', sender, scanId, i));
  const tree = rebuildTree(chunks);
  return { res, tree, flat: flattenTree(tree) };
}

let cached = null;
function scanFixture() {
  if (!cached) {
    cached = (async () => {
      const root = mkRoot();
      const { paths } = buildFixtureTree(root);
      // distinct, old mtimes: ctime stays 'now', so mtime and ctime can be told apart
      fs.utimesSync(paths.topFile, 1_000_000_500, 1_000_000_000);
      fs.utimesSync(root, 1_000_000_001, 1_000_000_001);
      const scan = await runScan(root, 'pin-1');
      const rel = (n) => path.relative(root, n.path);
      const byRel = Object.fromEntries(scan.flat.nodes.map((n) => [rel(n) || '.', n]));
      // the scanner descends in readdir order and keeps the first-seen inode
      const winner = fs.readdirSync(root).find((n) => n === 'alpha' || n === 'omega');
      const winnerPath = winner === 'alpha' ? paths.hardlinkA : paths.hardlinkB;
      const loserPath = winner === 'alpha' ? paths.hardlinkB : paths.hardlinkA;
      return { root, paths, ...scan, byRel, rel, winner, winnerPath, loserPath };
    })();
  }
  return cached;
}
const alloc = (p) => fs.lstatSync(p).blocks * 512;
function groups(children) {
  const out = [];
  let last = null;
  for (const c of children) {
    if (last !== null && c.size === last) out[out.length - 1].push(c.name);
    else out.push([c.name]);
    last = c.size;
  }
  return out.map((g) => g.sort());
}

test('pin: fs:scan reply scalar fields', { skip: SKIP_REASON }, async () => {
  const { res } = await scanFixture();
  assert.equal(res.ok, true);
  assert.equal(res.scanId, 'pin-1');
  assert.equal(res.nodeCount, 16);
  assert.equal(res.chunkCount, 1);
});

test('pin: node count via flattenTree', { skip: SKIP_REASON }, async () => {
  const { flat, byRel } = await scanFixture();
  assert.equal(flat.nodes.length, 16);
  assert.deepEqual(Object.keys(byRel).sort(), ['.', 'alpha', 'alpha/X.TXT', 'alpha/big.dat', 'alpha/hl-a.dat', 'alpha/link-to-big',
    'alpha/mid.dat', 'alpha/nested', 'alpha/nested/deep.txt', 'alpha/nested/deeper', 'alpha/nested/deeper/leaf.txt',
    'empty', 'omega', 'omega/hl-b.dat', 'omega/locked', 'top.txt']);
});

test('pin: root totals', { skip: SKIP_REASON }, async () => {
  const { tree, paths, winnerPath } = await scanFixture();
  assert.equal(tree.size, alloc(paths.topFile) + alloc(paths.bigFile) + alloc(paths.midFile) + alloc(paths.deepFile)
    + alloc(paths.upperFile) + alloc(paths.leafFile) + fs.lstatSync(paths.symlink).size + alloc(winnerPath));
  assert.equal(tree.files, 9);
  assert.equal(tree.folders, 6);
  assert.equal(tree.isDir, true);
  assert.equal(tree.error, false);
});

test('pin: allocated totals', { skip: SKIP_REASON }, async () => {
  const { tree, flat, paths, byRel, winnerPath, loserPath } = await scanFixture();
  for (const n of flat.nodes) {
    if (n.isDir) assert.equal(n.allocated, n.children.reduce((a, c) => a + c.allocated, 0), n.path);
  }
  assert.equal(tree.allocated, alloc(paths.topFile) + alloc(paths.bigFile) + alloc(paths.midFile) + alloc(paths.deepFile)
    + alloc(paths.upperFile) + alloc(paths.leafFile) + 4096 + alloc(winnerPath));
  for (const f of [paths.topFile, paths.bigFile, paths.midFile, paths.deepFile, paths.upperFile, paths.leafFile, winnerPath]) {
    const node = flat.nodes.find((n) => n.path === f);
    assert.equal(node.allocated, alloc(f), f);
  }
  assert.equal(byRel['alpha/link-to-big'].allocated, 4096);
  assert.equal(flat.nodes.find((n) => n.path === loserPath).allocated, 0);
  assert.equal(byRel['omega/locked'].allocated, 0);
});

test('pin: per-directory files/folders', { skip: SKIP_REASON }, async () => {
  const { flat, byRel } = await scanFixture();
  const want = { alpha: [7, 2], 'alpha/nested': [2, 1], 'alpha/nested/deeper': [1, 0], empty: [0, 0], omega: [1, 1], 'omega/locked': [0, 0] };
  for (const [k, v] of Object.entries(want)) assert.deepEqual([byRel[k].files, byRel[k].folders], v, k);
  for (const n of flat.nodes) {
    if (n.isDir) assert.equal(n.size, n.children.reduce((a, c) => a + c.size, 0), n.path);
  }
});

test('pin: sort order of every directory', { skip: SKIP_REASON }, async () => {
  const { flat, byRel, winner } = await scanFixture();
  const common = {
    'alpha/nested': [['deeper'], ['deep.txt']],
    'alpha/nested/deeper': [['leaf.txt']],
    empty: [],
    'omega/locked': [],
  };
  const want = winner === 'alpha'
    ? { ...common, '.': [['alpha'], ['top.txt'], ['empty', 'omega']],
        alpha: [['big.dat'], ['nested'], ['hl-a.dat'], ['mid.dat'], ['X.TXT'], ['link-to-big']], omega: [['hl-b.dat', 'locked']] }
    : { ...common, '.': [['alpha'], ['omega'], ['top.txt'], ['empty']],
        alpha: [['big.dat'], ['nested'], ['mid.dat'], ['X.TXT'], ['link-to-big'], ['hl-a.dat']], omega: [['hl-b.dat'], ['locked']] };
  for (const [k, v] of Object.entries(want)) assert.deepEqual(groups(byRel[k].children), v, k);
  assert.equal(Object.keys(want).length, flat.nodes.filter((n) => n.isDir).length);
  for (const n of flat.nodes) {
    if (!n.isDir) continue;
    for (let i = 1; i < n.children.length; i++) assert.ok(n.children[i - 1].size >= n.children[i].size, n.path);
  }
});

test('pin: hardlink pair keeps the size on the first-visited path only', { skip: SKIP_REASON }, async () => {
  const { flat, winnerPath, loserPath } = await scanFixture();
  const w = flat.nodes.find((n) => n.path === winnerPath);
  const l = flat.nodes.find((n) => n.path === loserPath);
  assert.equal(w.size, alloc(winnerPath));
  assert.ok(w.size > 0);
  assert.equal(w.files, 1);
  assert.equal('isDuplicate' in w, false);
  assert.equal(l.size, 0);
  assert.equal(l.allocated, 0);
  assert.equal(l.files, 1);
  assert.equal(l.isDuplicate, true);
  assert.equal(l.ext, '');
});

test('pin: ext and mtime come from the file system', { skip: SKIP_REASON }, async () => {
  const { tree, byRel, paths, root } = await scanFixture();
  assert.equal(byRel['top.txt'].ext, 'txt');
  assert.equal(byRel['alpha/big.dat'].ext, 'dat');
  assert.equal(byRel['alpha/X.TXT'].ext, 'txt');
  assert.equal(byRel['top.txt'].mtime, fs.lstatSync(paths.topFile).mtimeMs);
  assert.equal(tree.mtime, fs.lstatSync(root).mtimeMs);
  assert.equal(byRel['top.txt'].mtime, 1_000_000_000_000);
  assert.equal(byRel['top.txt'].atime, fs.lstatSync(paths.topFile).atimeMs);
  assert.equal(byRel['top.txt'].atime, 1_000_000_500_000);
  assert.equal(byRel['top.txt'].birthtime, fs.lstatSync(paths.topFile).birthtimeMs);
  assert.equal(tree.mtime, 1_000_000_001_000);
});

test('pin: symlink is recorded, not followed', { skip: SKIP_REASON }, async () => {
  const { byRel, paths } = await scanFixture();
  const n = byRel['alpha/link-to-big'];
  assert.equal(n.isSymlink, true);
  assert.equal(n.size, fs.lstatSync(paths.symlink).size);
  assert.equal(n.size, 7);
  assert.equal(n.files, 1);
  assert.equal(n.isDir, false);
  assert.equal(n.children, null);
});

test('pin: unreadable directory is an error node', { skip: SKIP_REASON }, async () => {
  const { byRel } = await scanFixture();
  const n = byRel['omega/locked'];
  assert.equal(n.error, true);
  assert.equal(n.isDir, true);
  assert.deepEqual(n.children, []);
  assert.equal(n.size, 0);
});

test('pin: finished scan carries no partial/incomplete marks and the exact key set', { skip: SKIP_REASON }, async () => {
  const { tree, flat, byRel, winner, loserPath } = await scanFixture();
  for (const n of flat.nodes) assert.equal('incomplete' in n, false, n.path);
  assert.equal('partial' in tree, false);
  const base = ['allocated', 'atime', 'birthtime', 'children', 'error', 'ext', 'files', 'folders', 'isDir', 'mtime', 'name', 'path', 'size'];
  assert.deepEqual(Object.keys(byRel['top.txt']).sort(), base);
  assert.deepEqual(Object.keys(byRel.empty).sort(), base);
  assert.deepEqual(Object.keys(byRel['alpha/link-to-big']).sort(), [...base, 'isSymlink'].sort());
  const dup = flat.nodes.find((n) => n.path === loserPath);
  assert.ok(winner);
  assert.deepEqual(Object.keys(dup).sort(), [...base, 'isDuplicate'].sort());
});

test('pin control: removing the symlink changes the node count', { skip: SKIP_REASON }, async () => {
  const root = mkRoot();
  const { paths } = buildFixtureTree(root);
  fs.rmSync(paths.symlink);
  const { res } = await runScan(root, 'pin-2');
  assert.equal(res.nodeCount, 15);
});

// ---- behaviour of fs:scan around the scan itself (scanId, cancel, destroyed window, odd entries) ----
async function scanAll(loader, sender, root, id) {
  const res = await loader.call('fs:scan', sender, root, id);
  const chunks = [];
  for (let i = 0; i < (res.chunkCount || 0); i++) chunks.push(await loader.call('fs:scanChunk', sender, res.scanId, i));
  return { res, tree: res.ok ? rebuildTree(chunks) : null };
}
function newLoader() { const l = loadScanner({}); loaders.push(l); return l; }

test('pin: a missing scan root is an error node, not a failed scan', { skip: SKIP_REASON }, async () => {
  const root = mkRoot();
  const l = newLoader();
  const out = await scanAll(l, l.makeSender(1), path.join(root, 'nope'), 'm2');
  assert.equal(out.res.ok, true);
  assert.equal(out.res.nodeCount, 1);
  assert.equal(out.tree.error, true);
  assert.equal(out.tree.isDir, false);
  assert.equal(out.tree.size, 0);
  assert.equal(out.tree.children, null);
});

test('pin: two hardlink pairs are told apart by inode', { skip: SKIP_REASON }, async () => {
  const root = mkRoot();
  for (const n of ['a1', 'b1']) fs.writeFileSync(path.join(root, n), 'x'.repeat(5000));
  fs.linkSync(path.join(root, 'a1'), path.join(root, 'a2'));
  fs.linkSync(path.join(root, 'b1'), path.join(root, 'b2'));
  const l = newLoader();
  const { tree } = await scanAll(l, l.makeSender(1), root, 'h1');
  assert.equal(tree.children.filter((c) => c.isDuplicate === true).length, 2);
  assert.equal(tree.children.filter((c) => c.size > 0).length, 2);
  assert.equal(tree.size, alloc(path.join(root, 'a1')) + alloc(path.join(root, 'b1')));
});

test('pin: a FIFO is neither a file nor a directory', { skip: SKIP_REASON }, async (t) => {
  const root = mkRoot();
  try { require('node:child_process').execFileSync('mkfifo', [path.join(root, 'pipe')]); } catch (_) { return t.skip('mkfifo unavailable'); }
  const l = newLoader();
  const { tree } = await scanAll(l, l.makeSender(1), root, 'f1');
  const n = tree.children[0];
  assert.equal(n.name, 'pipe');
  assert.equal(n.isDir, false);
  assert.equal(n.error, false);
  assert.equal(n.children, null);
  assert.equal(n.size, 0);
  assert.equal(n.files, 0);
  assert.equal(tree.files, 1);
});

test('pin: more than 200 entries scan to completion (the periodic yield resumes)', { skip: SKIP_REASON }, async () => {
  const root = mkRoot();
  for (let i = 0; i < 450; i++) fs.writeFileSync(path.join(root, `f${i}`), 'x');
  const l = newLoader();
  const { res, tree } = await scanAll(l, l.makeSender(1), root, 'y1');
  assert.equal(res.nodeCount, 451);
  assert.equal(tree.files, 450);
});

test('pin: without a scanId the scan gets a numeric one', { skip: SKIP_REASON }, async () => {
  const root = mkRoot();
  fs.writeFileSync(path.join(root, 'a'), 'x');
  const l = newLoader();
  const { res, tree } = await scanAll(l, l.makeSender(1), root, undefined);
  assert.match(res.scanId, /^\d+$/);
  assert.equal(tree.files, 1);
});

test('pin: scanChunk error replies', { skip: SKIP_REASON }, async () => {
  const root = mkRoot();
  fs.writeFileSync(path.join(root, 'a'), 'x');
  const l = newLoader();
  const s = l.makeSender(1);
  assert.deepEqual(await l.call('fs:scanChunk', s, 'none', 0), { ok: false, error: 'Scan result is no longer available' });
  await l.call('fs:scan', s, root, 'c1');
  assert.deepEqual(await l.call('fs:scanChunk', s, 'c1', 99), { ok: false, error: 'Invalid chunk index' });
  assert.deepEqual(await l.call('fs:scanChunk', s, 'c1', -1), { ok: false, error: 'Invalid chunk index' });
  assert.equal((await l.call('fs:scanChunk', s, 'c1', 0)).ok, true);
});

test('pin: a newer scan cancels the older one; cancel is by id', { skip: SKIP_REASON }, async () => {
  const root = mkRoot();
  buildFixtureTree(root);
  const l = newLoader();
  const s = l.makeSender(1);
  const a = l.call('fs:scan', s, root, 'A');
  const b = l.call('fs:scan', s, root, 'B');
  assert.deepEqual(await a, { ok: false, cancelled: true });
  l.call('fs:cancelScan', s, 'B'); // A's end must not have cleared B as the current scan
  const rb = await b; // a user cancel keeps the partial result
  assert.equal(rb.ok, true);
  assert.equal(rb.partial, true);
  assert.ok(rb.nodeCount >= 1);
  assert.ok(rb.chunkCount >= 1);
  assert.equal((await l.call('fs:scanChunk', s, 'B', 0)).ok, true);
  const s2 = l.makeSender(2);
  const c = l.call('fs:scan', s2, root, 'C');
  l.call('fs:cancelScan', s2, 'not-C');
  assert.equal((await c).ok, true);
  const s3 = l.makeSender(3);
  const d = l.call('fs:scan', s3, root, 'D');
  l.call('fs:cancelScan', s3, 'D');
  const rd = await d; // a user cancel keeps the partial result
  assert.equal(rd.ok, true);
  assert.equal(rd.partial, true);
  assert.ok(rd.nodeCount >= 1);
  assert.ok(rd.chunkCount >= 1);
  assert.equal((await l.call('fs:scanChunk', s3, 'D', 0)).ok, true);
});

test('pin: a destroyed window drops the result; a throwing window gives an error reply', { skip: SKIP_REASON }, async () => {
  const root = mkRoot();
  fs.writeFileSync(path.join(root, 'a'), 'x');
  const l = newLoader();
  const gone = l.makeSender(1);
  gone.isDestroyed = () => true;
  assert.deepEqual(await l.call('fs:scan', gone, root, 'G'), { ok: false, cancelled: true });
  const bad = l.makeSender(2);
  bad.isDestroyed = () => { throw new Error('boom'); };
  assert.deepEqual(await l.call('fs:scan', bad, root, 'E'), { ok: false, error: 'boom' });
});

test('pin: the scan yields to the event loop every 200 nodes', { skip: SKIP_REASON }, async () => {
  const count = async (n) => {
    const root = mkRoot();
    for (let i = 0; i < n; i++) fs.writeFileSync(path.join(root, `f${i}`), 'x');
    const l = newLoader();
    const sender = l.makeSender(1);
    const orig = global.setImmediate;
    let calls = 0;
    global.setImmediate = (...a) => { calls++; return orig(...a); };
    try { await l.call('fs:scan', sender, root, `yield-${n}`); } finally { global.setImmediate = orig; }
    return calls;
  };
  assert.equal(await count(5), 0);
  assert.equal(await count(400), 2); // 401 nodes: yields at the 200th and the 400th
});

test('pin: a sparse file is sized by its allocated blocks, not its length', { skip: SKIP_REASON }, async (t) => {
  const root = mkRoot();
  const f = path.join(root, 'sparse.dat');
  fs.writeFileSync(f, '');
  fs.truncateSync(f, 1048576);
  const st = fs.lstatSync(f);
  if (st.blocks * 512 >= st.size) return t.skip('file system allocates a truncated file in full');
  const l = newLoader();
  const { tree } = await scanAll(l, l.makeSender(1), root, 'sp1');
  const n = tree.children[0];
  assert.equal(n.size, st.blocks * 512);
  assert.equal(n.allocated, st.blocks * 512);
  assert.ok(n.allocated < st.size);
});

async function yieldsOf(loader, n, id) {
  const root = mkRoot();
  for (let i = 0; i < n; i++) fs.writeFileSync(path.join(root, `f${i}`), 'x');
  const orig = global.setImmediate;
  let calls = 0;
  global.setImmediate = (...a) => { calls++; return orig(...a); };
  try { await loader.call('fs:scan', loader.makeSender(1), root, id); } finally { global.setImmediate = orig; }
  return calls;
}

test('pin: the yield boundary is the 200th node', { skip: SKIP_REASON }, async () => {
  const l = newLoader();
  assert.equal(await yieldsOf(l, 198, 'b1'), 0); // 199 nodes
  assert.equal(await yieldsOf(l, 199, 'b2'), 1); // 200 nodes
});

test('pin: the yield counter restarts with every scan', { skip: SKIP_REASON }, async () => {
  const l = newLoader();
  assert.equal(await yieldsOf(l, 100, 'r1'), 0); // 101 nodes
  assert.equal(await yieldsOf(l, 100, 'r2'), 0); // still 101 nodes, not 202 in total
});
