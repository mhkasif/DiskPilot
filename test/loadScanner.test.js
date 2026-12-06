'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { loadScanner } = require('./helpers/loadScanner');

const dirs = [];
const mk = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `diskpilot-test-${p}-`)); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const MARKER = "module.exports = () => require('electron').ipcMain.handle('fs:marker', () => 'fake');";
// Like the real scanner.js, this one takes `ipcMain` at require time, so a stale cached module
// registers nothing into a later load's handler map.
const EAGER_MARKER = "const { ipcMain } = require('electron'); module.exports = () => ipcMain.handle('fs:marker', () => 'fake');";
function fakeRoot(source = MARKER) {
  const r = mk('fake');
  fs.mkdirSync(path.join(r, 'src', 'main', 'ipc'), { recursive: true });
  fs.writeFileSync(path.join(r, 'src', 'main', 'ipc', 'scanner.js'), source);
  return r;
}

test('loads twice in one process', async () => {
  const dir = mk('scan'); fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  const l1 = loadScanner({}); const l2 = loadScanner({});
  try {
    assert.equal(l1.handlers.has('fs:scan'), true);
    assert.equal(l2.handlers.has('fs:scan'), true);
    assert.notEqual(l1.handlers.get('fs:scan'), l2.handlers.get('fs:scan'));
    const r1 = await l1.call('fs:scan', l1.makeSender(1), dir, 's');
    const r2 = await l2.call('fs:scan', l2.makeSender(1), dir, 's');
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
  } finally { l1.cleanup(); l2.cleanup(); }
});

test('second load honours its own userDataDir', () => {
  const d = mk('ud');
  const l1 = loadScanner({}); const l2 = loadScanner({ userDataDir: d });
  try {
    assert.equal(l2.userData, d);
    assert.equal(l2.electron.app.getPath('userData'), d);
    assert.notEqual(l1.userData, l2.userData);
  } finally { l1.cleanup(); l2.cleanup(); }
});

test('scannerRoot selects which tree is loaded', () => {
  const r = fakeRoot();
  const l = loadScanner({ scannerRoot: r });
  try {
    assert.equal(l.handlers.has('fs:marker'), true);
    assert.equal(l.handlers.has('fs:scan'), false);
  } finally { l.cleanup(); }
  assert.throws(() => loadScanner({ scannerRoot: mk('empty') }), /scanner\.js not found/);
});

test('a symlinked scannerRoot is purged and loaded twice', () => {
  const r = fakeRoot(EAGER_MARKER);
  const link = path.join(mk('lnk'), 'link');
  fs.symlinkSync(r, link);
  const a = loadScanner({ scannerRoot: link });
  const b = loadScanner({ scannerRoot: link });
  try {
    assert.equal(a.handlers.has('fs:marker'), true);
    assert.equal(b.handlers.has('fs:marker'), true);
    assert.notEqual(a.handlers.get('fs:marker'), b.handlers.get('fs:marker'));
  } finally { a.cleanup(); b.cleanup(); }
});

test('cleanup removes only a loader-created userData dir', () => {
  const l = loadScanner({});
  assert.equal(fs.existsSync(l.userData), true);
  l.cleanup();
  assert.equal(fs.existsSync(l.userData), false);
  l.cleanup();
  const d = mk('keep');
  const l2 = loadScanner({ userDataDir: d });
  l2.cleanup();
  assert.equal(fs.existsSync(d), true);
});

test('each load gets fresh shared modules (senderState is not shared between loads)', () => {
  const stateFile = path.join(fs.realpathSync(path.join(__dirname, '..')), 'src', 'main', 'senderState.js');
  const l1 = loadScanner({});
  const s1 = require(stateFile);
  const l2 = loadScanner({});
  const s2 = require(stateFile);
  try { assert.notEqual(s1, s2); } finally { l1.cleanup(); l2.cleanup(); }
});

test('Module._load is restored after loadScanner returns', () => {
  const before = Module._load;
  const l = loadScanner({});
  try {
    assert.equal(Module._load, before);
    let got;
    try { got = require('electron'); } catch (_) { got = undefined; }
    assert.notEqual(got, l.electron);
  } finally { l.cleanup(); }
});

test('a userData dir created lazily through getPath is removed by cleanup', () => {
  const l = loadScanner({});
  const p = l.electron.app.getPath('userData');
  assert.equal(fs.existsSync(p), true);
  assert.equal(l.userData, p);
  l.cleanup();
  assert.equal(fs.existsSync(p), false);
});
