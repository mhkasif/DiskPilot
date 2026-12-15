'use strict';
// What a scan walks: a symlinked root is followed, other devices and directories reached twice are not.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadScanner } = require('./helpers/loadScanner');
const { rebuildTree } = require('../src/main/treeTransfer');
const { createCtrl } = require('../src/main/scanCtrl');

const dirs = [];
const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-root-')); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

async function scanTree(loader, root) {
  const sender = loader.makeSender(1);
  const res = await loader.call('fs:scan', sender, root, 'r1');
  assert.equal(res.ok, true);
  const chunks = [];
  for (let i = 0; i < res.chunkCount; i++) chunks.push(await loader.call('fs:scanChunk', sender, 'r1', i));
  return rebuildTree(chunks);
}

function treeWith() {
  const r = mk();
  fs.mkdirSync(path.join(r, 'real', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(r, 'real', 'a.bin'), Buffer.alloc(10000));
  fs.writeFileSync(path.join(r, 'real', 'sub', 'b.bin'), Buffer.alloc(10000));
  fs.symlinkSync(path.join(r, 'real'), path.join(r, 'link'));
  return r;
}

test('a symlinked root is scanned through (macOS lists the boot disk as /Volumes/Macintosh HD -> /)', async () => {
  const r = treeWith();
  const loader = loadScanner({});
  try {
    const tree = await scanTree(loader, path.join(r, 'link'));
    assert.equal(tree.isDir, true);
    assert.equal(tree.path, path.join(r, 'link'));
    assert.deepEqual(tree.children.map((c) => c.name).sort(), ['a.bin', 'sub']);
    assert.ok(tree.size >= 20000);
  } finally { loader.cleanup(); }
});

test('a symlink below the root is still recorded, not followed', async () => {
  const r = treeWith();
  const loader = loadScanner({});
  try {
    const tree = await scanTree(loader, r);
    const link = tree.children.find((c) => c.name === 'link');
    assert.equal(link.isSymlink, true);
    assert.equal(link.isDir, false);
  } finally { loader.cleanup(); }
});

test('scanRootInfo: Windows gets no device rules; macOS marks the Data-volume mirror', () => {
  loadScanner({}).cleanup(); // loads scanner.js with a stubbed electron into the require cache
  const { scanRootInfo } = require('../src/main/ipc/scanner.js');
  assert.equal(scanRootInfo('C:\\', 'win32').dev, null);
  const stats = { '/': { dev: 7, ino: 2 }, '/System/Volumes/Data': { dev: 7, ino: 99 } };
  const fake = (p) => ({ ...stats[p], isDirectory: () => true });
  const mac = scanRootInfo('/', 'darwin', fake);
  assert.equal(mac.dev, 7);
  assert.equal(mac.aliasDirs.has('7:99'), true);
  // Scanning the Data volume itself must not skip its own root.
  const data = scanRootInfo('/System/Volumes/Data', 'darwin', fake);
  assert.equal(data.aliasDirs.size, 0);
  assert.equal(scanRootInfo('/', 'linux', fake).aliasDirs.size, 0);
});

test('scanNode: a folder on another device is listed but not walked', { skip: process.platform === 'win32' }, async () => {
  const r = treeWith();
  const loader = loadScanner({});
  try {
    const { scanNode, scanRootInfo } = require('../src/main/ipc/scanner.js');
    const ctrl = createCtrl();
    ctrl.root = scanRootInfo(r);
    ctrl.root.dev += 1; // pretend every child lives on another disk
    const tree = await scanNode(r, null, 's', ctrl, new Set());
    const real = tree.children.find((c) => c.name === 'real');
    assert.equal(real.skipped, 'mount');
    assert.deepEqual(real.children, []);
    assert.equal(real.size, 0);
  } finally { loader.cleanup(); }
});

test('scanNode: a folder reached a second time is counted once', { skip: process.platform === 'win32' }, async () => {
  const r = treeWith();
  const loader = loadScanner({});
  try {
    const { scanNode, scanRootInfo } = require('../src/main/ipc/scanner.js');
    const ctrl = createCtrl();
    ctrl.root = scanRootInfo(r);
    const st = fs.statSync(path.join(r, 'real', 'sub'));
    ctrl.root.aliasDirs.add(`${st.dev}:${st.ino}`); // as if it were a firmlink mirror
    const tree = await scanNode(r, null, 's', ctrl, new Set());
    const real = tree.children.find((c) => c.name === 'real');
    const sub = real.children.find((c) => c.name === 'sub');
    assert.equal(sub.skipped, 'alias');
    assert.equal(sub.size, 0);
    assert.ok(real.size >= 10000 && real.size < 20000);
  } finally { loader.cleanup(); }
});
