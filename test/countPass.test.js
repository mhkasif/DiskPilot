'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PREFIX = 'diskpilot-test-';
const tmpDirs = [];
const mkTmp = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${PREFIX}${name}-`));
  tmpDirs.push(dir);
  return dir;
};
function chmodTree(dir) {
  try { fs.chmodSync(dir, 0o755); } catch (_) { return; }
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) if (e.isDirectory()) chmodTree(path.join(dir, e.name));
}
test.after(() => {
  for (const d of tmpDirs) {
    try { chmodTree(d); fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
  }
});

const { EventEmitter } = require('node:events');
const { Worker: RealWorker } = require('node:worker_threads');
const countPassMod = require('../src/main/countPass.js');
const { activeCount } = countPassMod;
const WORKER_FILE = path.join(path.dirname(require.resolve('../src/main/countPass.js')), 'countWorker.js');

// A throw inside the code under test must fail by assertion, not by an uncaught TypeError.
function ok(fn) {
  try { return fn(); } catch (e) { return assert.fail('threw: ' + (e && e.message)); }
}
const countItemsSync = (...a) => ok(() => countPassMod.countItemsSync(...a));
const countItems = (...a) => ok(() => countWorkerMod.countItems(...a));
const startCount = (...a) => ok(() => countPassMod.startCount(...a));
const countWorkerMod = require('../src/main/countWorker.js');

function basicTree() {
  const r = mkTmp('count');
  fs.writeFileSync(path.join(r, 'f1'), 'x');
  fs.mkdirSync(path.join(r, 'a', 'b'), { recursive: true });
  fs.writeFileSync(path.join(r, 'a', 'f2'), 'x');
  fs.writeFileSync(path.join(r, 'a', 'b', 'f3'), 'x');
  fs.mkdirSync(path.join(r, 'empty'));
  return r;
}

test('count: root counts 1, every dirent counts 1', () => {
  assert.equal(countItemsSync(basicTree()), 7);
});

test('count: a file as root is 1, a missing root is 1', () => {
  const t = mkTmp('count');
  const f = path.join(t, 'file');
  fs.writeFileSync(f, 'x');
  assert.equal(countItemsSync(f), 1);
  assert.equal(countItemsSync(path.join(t, 'nope')), 1);
});

test('count: a symlink to a directory is counted but not descended', () => {
  const r = mkTmp('count');
  fs.mkdirSync(path.join(r, 'real'));
  fs.writeFileSync(path.join(r, 'real', 'x'), '1');
  fs.writeFileSync(path.join(r, 'real', 'y'), '1');
  fs.symlinkSync(path.join(r, 'real'), path.join(r, 'link'));
  assert.equal(countItemsSync(r), 5);
});

test('count: a symlink as the root is followed (the macOS boot disk is /Volumes/Macintosh HD -> /)', () => {
  const r = mkTmp('count');
  fs.mkdirSync(path.join(r, 'real'));
  fs.writeFileSync(path.join(r, 'real', 'x'), '1');
  fs.symlinkSync(path.join(r, 'real'), path.join(r, 'link'));
  assert.equal(countItemsSync(path.join(r, 'link')), 2);
});

test('count: a symlink below the root is still not followed', () => {
  const r = mkTmp('count');
  fs.mkdirSync(path.join(r, 'real'));
  fs.writeFileSync(path.join(r, 'real', 'x'), '1');
  fs.symlinkSync(path.join(r, 'real'), path.join(r, 'link'));
  assert.equal(countItemsSync(r), 4); // root, real, real/x, link
});

test('count oneDevice: another device and a directory reached twice are counted but not walked', () => {
  const dirent = (name, dir = true) => ({
    name, isFile: () => !dir, isDirectory: () => dir, isSymbolicLink: () => false,
    isBlockDevice: () => false, isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false,
  });
  const stats = {
    '/r':       { dev: 1, ino: 1 },
    '/r/a':     { dev: 1, ino: 2 },
    '/r/mnt':   { dev: 2, ino: 1 },   // another disk
    '/r/alias': { dev: 1, ino: 2 },   // same folder as /r/a (bind mount / firmlink)
  };
  const fakeFs = {
    lstatSync: (p) => ({ ...stats[p], isDirectory: () => true, isSymbolicLink: () => false }),
    readdirSync(p) {
      if (p === '/r') return [dirent('a'), dirent('mnt'), dirent('alias')];
      if (p === '/r/a') return [dirent('f', false)];
      throw new Error('walked into ' + p);
    },
  };
  assert.equal(countItems('/r', { fs: fakeFs, oneDevice: true, platform: 'linux' }), 5);
});

test('count: a symlink cycle terminates', () => {
  const r = mkTmp('count');
  fs.mkdirSync(path.join(r, 'a'));
  fs.symlinkSync(r, path.join(r, 'a', 'loop'));
  assert.equal(countItemsSync(r), 3);
});

test('count: an unreadable directory counts 1 and is not descended', { skip: process.getuid && process.getuid() === 0 }, () => {
  const r = mkTmp('count');
  fs.mkdirSync(path.join(r, 'locked'));
  fs.writeFileSync(path.join(r, 'locked', 'x'), '1');
  fs.chmodSync(path.join(r, 'locked'), 0o000);
  assert.equal(countItemsSync(r), 2);
});

test('count: a dirent of unknown type gets one lstatSync and is descended if a directory', () => {
  const unknown = (name) => ({
    name, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => false,
    isBlockDevice: () => false, isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false,
  });
  const file = (name) => ({ ...unknown(name), isFile: () => true });
  const lstats = [];
  const fakeFs = {
    lstatSync(p) { lstats.push(p); return { isDirectory: () => p === '/r' || p === '/r/u' }; },
    readdirSync(p) {
      if (p === '/r') return [unknown('u'), file('f')];
      if (p === '/r/u') return [file('c1'), file('c2')];
      throw new Error('unexpected ' + p);
    },
  };
  assert.equal(countItems('/r', { fs: fakeFs }), 5);
  assert.deepEqual(lstats, ['/r', '/r/u']);
});

test('count: without onProgress the count is returned even when the interval has passed', () => {
  const file = (name) => ({
    name, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false,
    isBlockDevice: () => false, isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false,
  });
  const fakeFs = {
    lstatSync: (p) => ({ isDirectory: () => p === '/r' }),
    readdirSync: (p) => (p === '/r' ? [file('a'), file('b'), file('c')] : []),
  };
  let t = 0;
  assert.equal(countItems('/r', { fs: fakeFs, intervalMs: 10, now: () => (t += 1000) }), 4);
});

test('count: a dirent that says it is a directory is descended without an lstat', () => {
  const dirent = (name, isDir) => ({
    name, isFile: () => !isDir, isDirectory: () => isDir, isSymbolicLink: () => false,
    isBlockDevice: () => false, isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false,
  });
  const lstats = [];
  const fakeFs = {
    lstatSync(p) { lstats.push(p); return { isDirectory: () => true }; },
    readdirSync(p) {
      if (p === '/r') return [dirent('d', true)];
      if (p === '/r/d') return [dirent('f', false)];
      throw new Error('unexpected ' + p);
    },
  };
  assert.equal(countItems('/r', { fs: fakeFs }), 3);
  assert.deepEqual(lstats, ['/r']);
});

test('count: an unknown-type dirent whose lstat fails is counted and not descended', () => {
  const unknown = { name: 'u', isFile: () => false, isDirectory: () => false, isSymbolicLink: () => false,
    isBlockDevice: () => false, isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false };
  const fakeFs = {
    lstatSync(p) { if (p === '/r') return { isDirectory: () => true }; throw new Error('gone'); },
    readdirSync(p) { if (p === '/r') return [unknown]; throw new Error('must not descend into ' + p); },
  };
  assert.equal(countItems('/r', { fs: fakeFs }), 2);
});

test('count: the progress cadence is >= the interval, default 250 ms, and an interval of 0 fires per directory', () => {
  const r = basicTree();
  const run = (opts) => { let calls = 0; countItems(r, { ...opts, onProgress: () => { calls++; } }); return calls; };
  // clock: 0 for the start value, then a fixed reading
  const after = (reading) => { let n = 0; return () => (n++ === 0 ? 0 : reading); };
  assert.equal(run({ now: after(250) }), 1);                       // exactly the default interval counts (once, then the start value moves)
  assert.equal(run({ now: after(249) }), 0);                       // just under it does not
  assert.equal(run({ now: () => 1e6 }), 0);                        // constant time: no progress
  assert.equal(run({ now: () => 5, intervalMs: 0 }), 4);           // an explicit 0 is honoured, not replaced by the default
  assert.equal(run({ now: after(4999), intervalMs: 5000 }), 0);
  assert.equal(run({ now: after(5000), intervalMs: 5000 }), 1);
});

test('count: onProgress fires per directory when time passes, never when it does not', () => {
  const r = basicTree();
  let calls = 0;
  assert.equal(countItems(r, { now: () => 5, onProgress: () => { calls++; } }), 7);
  assert.equal(calls, 0);
  let t = 0;
  const seen = [];
  const total = countItems(r, { now: () => (t += 1000), onProgress: (n) => seen.push(n) });
  assert.equal(total, 7);
  assert.equal(seen.length, 4);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1]);
  assert.equal(seen[seen.length - 1], total);
});

test('count: importing the worker module on the main thread starts nothing', () => {
  const mod = require('../src/main/countWorker.js');
  assert.equal(typeof mod.countItems, 'function');
});

function runWorker(workerData) {
  return new Promise((resolve) => {
    const w = new RealWorker(WORKER_FILE, { workerData });
    const messages = [];
    w.on('message', (m) => messages.push(m));
    w.on('error', (e) => resolve({ messages, error: e }));
    w.on('exit', (code) => resolve({ messages, code }));
  });
}

test('count: the worker entry posts progress and a final done with the same total', async () => {
  const r = basicTree();
  const res = await runWorker({ countRoot: r, intervalMs: 0 });
  assert.equal(res.error, undefined);
  const last = res.messages[res.messages.length - 1];
  assert.deepEqual(last, { done: true, items: 7 });
  const progress = res.messages.slice(0, -1);
  assert.ok(progress.length >= 1);
  for (const m of progress) {
    assert.deepEqual(Object.keys(m), ['items']);
    assert.ok(Number.isInteger(m.items) && m.items >= 1 && m.items <= 7);
  }
});

test('count: the worker entry does nothing without a string countRoot', async () => {
  for (const data of [{}, { countRoot: 5 }, null, { countRoot: undefined }]) {
    const res = await runWorker(data);
    assert.deepEqual(res.messages, [], JSON.stringify(data));
    assert.equal(res.code, 0);
  }
});

// ---- startCount ----
function makeFake() {
  const made = [];
  class Fake extends EventEmitter {
    constructor(file, opts) {
      super();
      this.file = file; this.opts = opts; this.terminated = 0;
      made.push(this);
    }
    terminate() { this.terminated++; return Promise.resolve(0); }
  }
  return { Fake, made };
}
const collect = () => { const u = []; return { u, cb: (x) => u.push(x) }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('startCount: maps messages to updates', () => {
  const { Fake, made } = makeFake();
  const { u, cb } = collect();
  startCount('/x', cb, { Worker: Fake });
  assert.equal(made.length, 1);
  made[0].emit('message', { items: 10 });
  made[0].emit('message', { done: true, items: 20 });
  made[0].emit('exit', 0);
  assert.deepEqual(u, [{ state: 'running', items: 10 }, { state: 'done', items: 20 }]);
});

test('startCount: error, non-zero exit and {failed:true} each give exactly one failed update carrying the last items', () => {
  for (const trigger of [
    (w) => w.emit('error', new Error('x')),
    (w) => w.emit('exit', 1),
    (w) => w.emit('message', { failed: true }),
  ]) {
    const { Fake, made } = makeFake();
    const { u, cb } = collect();
    startCount('/x', cb, { Worker: Fake });
    assert.equal(made.length, 1);
    made[0].emit('message', { items: 7 });
    ok(() => trigger(made[0]));
    assert.deepEqual(u, [{ state: 'running', items: 7 }, { state: 'failed', items: 7 }]); // before any exit
    made[0].emit('exit', 1);
    made[0].emit('error', new Error('again'));
    assert.deepEqual(u, [{ state: 'running', items: 7 }, { state: 'failed', items: 7 }]);
  }
});

test('startCount: messages after done or failed, and null or malformed messages, change nothing', () => {
  for (const settle of [(w) => w.emit('message', { done: true, items: 3 }), (w) => w.emit('message', { failed: true })]) {
    const { Fake, made } = makeFake();
    const { u, cb } = collect();
    startCount('/x', cb, { Worker: Fake });
    assert.equal(made.length, 1);
    ok(() => made[0].emit('message', null));
    assert.deepEqual(u, []);
    settle(made[0]);
    const after = u.length;
    assert.equal(after, 1);
    ok(() => made[0].emit('message', { items: 99 }));
    ok(() => made[0].emit('message', { done: true, items: 100 }));
    ok(() => made[0].emit('message', { failed: true }));
    ok(() => made[0].emit('message', null));
    assert.equal(u.length, after);
  }
});

test('startCount: exit before done is failed; exit after done is not', () => {
  const a = makeFake();
  const ua = collect();
  startCount('/x', ua.cb, { Worker: a.Fake });
  assert.equal(a.made.length, 1);
  a.made[0].emit('exit', 0);
  assert.deepEqual(ua.u, [{ state: 'failed', items: 0 }]);
  const b = makeFake();
  const ub = collect();
  startCount('/x', ub.cb, { Worker: b.Fake });
  assert.equal(b.made.length, 1);
  b.made[0].emit('message', { done: true, items: 3 });
  b.made[0].emit('exit', 0);
  assert.deepEqual(ub.u, [{ state: 'done', items: 3 }]);
});

test('startCount: stop terminates once, is idempotent, and silences the callback', () => {
  const { Fake, made } = makeFake();
  const { u, cb } = collect();
  const before = activeCount();
  const h = startCount('/x', cb, { Worker: Fake });
  assert.equal(made.length, 1);
  assert.equal(activeCount(), before + 1);
  ok(() => { h.stop(); h.stop(); });
  assert.equal(made[0].terminated, 1);
  assert.equal(activeCount(), before);
  made[0].emit('message', { items: 5 });
  made[0].emit('message', { done: true, items: 5 });
  made[0].emit('error', new Error('x'));
  made[0].emit('exit', 1);
  assert.deepEqual(u, []);
});

test('startCount: stop tolerates a terminate that returns no promise or rejects', async () => {
  const { Fake, made } = makeFake();
  Fake.prototype.terminate = function () { this.terminated++; };
  ok(() => startCount('/x', () => {}, { Worker: Fake }).stop());
  const r = makeFake();
  r.Fake.prototype.terminate = function () { this.terminated++; return Promise.reject(new Error('no')); };
  const rejected = [];
  const onRej = (e) => rejected.push(e);
  process.on('unhandledRejection', onRej);
  ok(() => startCount('/x', () => {}, { Worker: r.Fake }).stop());
  const t = makeFake();
  t.Fake.prototype.terminate = function () { this.terminated++; throw new Error('sync'); };
  ok(() => startCount('/x', () => {}, { Worker: t.Fake }).stop());
  await sleep(20);
  process.off('unhandledRejection', onRej);
  assert.deepEqual(rejected, []);
  assert.equal(t.made[0].terminated, 1);
  assert.equal(made[0].terminated, 1);
  assert.equal(r.made[0].terminated, 1);
});

test('startCount: activeCount counts live workers and drops one on exit', () => {
  const { Fake, made } = makeFake();
  const base = activeCount();
  const h1 = startCount('/x', () => {}, { Worker: Fake });
  startCount('/x', () => {}, { Worker: Fake });
  assert.equal(made.length, 2);
  assert.equal(activeCount(), base + 2);
  h1.stop();
  assert.equal(activeCount(), base + 1);
  made[1].emit('message', { done: true, items: 1 });
  assert.equal(activeCount(), base + 1);
  made[1].emit('exit', 0);
  assert.equal(activeCount(), base);
});

test('startCount: a throwing Worker constructor yields failed and a safe stop', () => {
  const { u, cb } = collect();
  const base = activeCount();
  const h = startCount('/x', cb, { Worker: class { constructor() { throw new Error('x'); } } });
  assert.deepEqual(u, [{ state: 'failed', items: 0 }]);
  assert.doesNotThrow(() => h.stop());
  assert.equal(activeCount(), base);
});

test('startCount: passes the countWorker.js path next to countPass.js and workerData', () => {
  const { Fake, made } = makeFake();
  startCount('/some/root', () => {}, { Worker: Fake });
  assert.equal(made.length, 1);
  assert.equal(made[0].file, path.join(path.dirname(require.resolve('../src/main/countPass.js')), 'countWorker.js'));
  assert.deepEqual(made[0].opts.workerData, { countRoot: '/some/root' });
});

test('startCount: stop() ends a real worker thread that never finishes', async () => {
  const t = mkTmp('count');
  const spin = path.join(t, 'spin.js');
  fs.writeFileSync(spin, 'while (true) {}\n');
  let worker = null;
  let exited;
  const exitP = new Promise((r) => { exited = r; });
  class Spy extends RealWorker {
    constructor(...a) { super(...a); worker = this; this.on('exit', () => exited(true)); }
  }
  const h = startCount(t, () => {}, { workerFile: spin, Worker: Spy });
  try {
    h.stop();
    const ok = await Promise.race([exitP, sleep(5000).then(() => false)]);
    assert.equal(ok, true);
  } finally {
    if (worker) await worker.terminate();
  }
});

test('startCount: real worker counts a real tree and equals countItemsSync', async () => {
  const r = mkTmp('count');
  for (let i = 0; i < 5; i++) {
    fs.mkdirSync(path.join(r, 'd' + i));
    for (let j = 0; j < 9; j++) fs.writeFileSync(path.join(r, 'd' + i, 'f' + j), 'x');
  }
  const base = activeCount();
  const { u, cb } = collect();
  startCount(r, cb, {});
  for (let i = 0; i < 200 && !u.some((x) => x.state === 'done'); i++) await sleep(25);
  const done = u.find((x) => x.state === 'done');
  assert.ok(done, 'worker finished');
  assert.equal(done.items, countItemsSync(r));
  for (let i = 0; i < 80 && activeCount() !== base; i++) await sleep(25);
  assert.equal(activeCount(), base);
});

test('startCount: a worker file that does not exist yields failed (broken package)', async () => {
  const t = mkTmp('count');
  const { u, cb } = collect();
  startCount(t, cb, { workerFile: path.join(t, 'nope.js') });
  for (let i = 0; i < 200 && !u.length; i++) await sleep(25);
  assert.equal(u.length, 1);
  assert.equal(u[0].state, 'failed');
});

// ---- more cases ----
const KNOWN_TYPES = ['isDirectory', 'isFile', 'isSymbolicLink', 'isBlockDevice', 'isCharacterDevice', 'isFIFO', 'isSocket'];
function typedDirent(name, kind) {
  const d = { name };
  for (const k of KNOWN_TYPES) d[k] = () => k === kind;
  return d;
}

test('count: a dirent of each known type gets no lstat, an unknown-type dirent exactly one', () => {
  const run = (kind) => {
    const lstats = [];
    const fakeFs = {
      lstatSync(p) { lstats.push(p); return { isDirectory: () => true }; },
      readdirSync(p) { return p === '/r' ? [typedDirent('x', kind)] : []; },
    };
    countItems('/r', { fs: fakeFs });
    return lstats.filter((p) => p !== '/r').length; // the root lstat is not a dirent lstat
  };
  for (const kind of KNOWN_TYPES) assert.equal(run(kind), 0, kind);
  assert.equal(run(null), 1);
});

test('startCount: a terminate that never settles does not block stop(), the scan or activeCount', () => {
  const { Fake, made } = makeFake();
  Fake.prototype.terminate = function () { this.terminated++; return new Promise(() => {}); };
  const { u, cb } = collect();
  const before = activeCount();
  const h = startCount('/x', cb, { Worker: Fake });
  assert.equal(activeCount(), before + 1);
  ok(() => h.stop()); // returns synchronously
  assert.equal(made[0].terminated, 1);
  assert.equal(activeCount(), before);
  made[0].emit('message', { items: 3 });
  assert.deepEqual(u, []);
});

test('count: without a now option the real clock (Date.now) drives the progress cadence', () => {
  const r = basicTree();
  const realNow = Date.now;
  let t = 0;
  const seen = [];
  let total;
  Date.now = () => (t += 1000);
  try {
    total = countItems(r, { onProgress: (n) => seen.push(n) });
  } finally {
    Date.now = realNow;
  }
  assert.equal(total, 7);
  assert.equal(seen.length, 4);
  assert.equal(seen[seen.length - 1], total);
});

// ---- more cases ----

test('startCount: falsy Worker and workerFile options fall back to the real worker and the real worker file', async () => {
  const dir = mkTmp('r4cp');
  fs.mkdirSync(path.join(dir, 'a'));
  fs.writeFileSync(path.join(dir, 'a', 'f'), 'x');
  const final = await new Promise((resolve) => {
    const h = startCount(dir, (u) => { if (u.state !== 'running') { h.stop(); resolve(u); } }, { Worker: 0, workerFile: '' });
    assert.equal(typeof h.stop, 'function');
  });
  assert.deepEqual(final, { state: 'done', items: 3 });
});

test('countItems: a falsy fs or now option falls back to the real fs and the real clock', () => {
  const dir = mkTmp('r4cw');
  fs.mkdirSync(path.join(dir, 'a'));
  fs.writeFileSync(path.join(dir, 'a', 'f'), 'x');
  assert.equal(countItems(dir, { fs: 0 }), 3);
  assert.equal(countItems(dir, { now: 0 }), 3);
});

// ---- more cases ----

test('startCount: a falsy worker message of any kind (0, empty string, false, NaN) is ignored, a message object is not', () => {
  const { Fake, made } = makeFake();
  const { u, cb } = collect();
  startCount('/x', cb, { Worker: Fake });
  for (const bad of [0, '', false, NaN]) ok(() => made[0].emit('message', bad));
  assert.deepEqual(u, []);
  made[0].emit('message', { items: 1 });
  assert.deepEqual(u, [{ state: 'running', items: 1 }]);
});

test('startCount: a running update carries exactly state and items, whatever else the message holds', () => {
  const { Fake, made } = makeFake();
  const { u, cb } = collect();
  startCount('/x', cb, { Worker: Fake });
  made[0].emit('message', { items: 5, extra: 'x', state: 'bogus' });
  assert.deepEqual(u, [{ state: 'running', items: 5 }]);
  assert.deepEqual(Object.keys(u[0]).sort(), ['items', 'state']);
});
