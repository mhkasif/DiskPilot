'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tmpDirs = [];
const mkTmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-test-ls-'));
  tmpDirs.push(dir);
  return dir;
};
test.after(() => {
  for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
});

const lastScansMod = require('../src/main/lastScans.js');

// A throw inside the code under test must fail by assertion, not by an uncaught TypeError.
function ok(fn) {
  try { return fn(); } catch (e) { return assert.fail('threw: ' + (e && e.message)); }
}
function createLastScans(f, o) {
  const s = ok(() => lastScansMod.createLastScans(f, o));
  return { get: (p) => ok(() => s.get(p)), put: (p, e) => ok(() => s.put(p, e)) };
}
const E = (n, date) => ({ size: n, items: n + 1, date: date === undefined ? 1000 + n : date });
const fileIn = (dir) => path.join(dir, 'lastScans.json');
const onDisk = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// Opening a FIFO for reading blocks the thread until a writer shows up, so a lost O_NONBLOCK can only be seen from
// outside: the read runs in a child process with a hard time limit (a hang fails here by assertion).
test('lastScans: a FIFO in place of the file is read as empty without blocking (child process, time limit)', { skip: process.platform === 'win32' }, () => {
  const { spawnSync } = require('node:child_process');
  const f = fileIn(mkTmp());
  execFileSync('mkfifo', [f]);
  const code = `const s = require(${JSON.stringify(require.resolve('../src/main/lastScans.js'))}).createLastScans(${JSON.stringify(f)}); process.stdout.write(JSON.stringify(s.get('/a')))`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 10000 });
  assert.equal(r.error, undefined, 'the child finished in time (the open did not block)');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'null');
});

test('lastScans: put then get returns the entry; unknown path is null', () => {
  const f = fileIn(mkTmp());
  const s = createLastScans(f);
  assert.equal(s.get('/a'), null);
  assert.equal(s.put('/a', E(1)), true);
  assert.deepEqual(s.get('/a'), E(1));
  assert.equal(s.get('/b'), null);
});

test('lastScans: a second instance on the same file sees the stored entry', () => {
  const f = fileIn(mkTmp());
  createLastScans(f).put('/a', E(1));
  assert.deepEqual(createLastScans(f).get('/a'), E(1));
});

test('lastScans: keys are resolved (trailing slash and dot segments give the same entry)', () => {
  const s = createLastScans(fileIn(mkTmp()));
  s.put('/x/y/', E(2));
  assert.deepEqual(s.get('/x/./y'), E(2));
});

test('lastScans: cap evicts the oldest date', () => {
  const f = fileIn(mkTmp());
  const s = createLastScans(f, { max: 3 });
  for (const d of [10, 20, 30, 40]) s.put('/p' + d, { size: 1, items: 1, date: d });
  assert.equal(s.get('/p10'), null);
  for (const d of [20, 30, 40]) assert.ok(s.get('/p' + d));
  assert.equal(Object.keys(onDisk(f)).length, 3);
});

test('lastScans: the default cap is 200', () => {
  const f = fileIn(mkTmp());
  const s = createLastScans(f);
  for (let i = 1; i <= 201; i++) s.put('/p' + i, { size: 1, items: 1, date: i });
  const disk = onDisk(f);
  assert.equal(Object.keys(disk).length, 200);
  assert.equal(disk[path.resolve('/p1')], undefined);
  assert.ok(disk[path.resolve('/p2')]);
  assert.ok(disk[path.resolve('/p201')]);
});

test('lastScans: putting an existing path replaces it without growing', () => {
  const f = fileIn(mkTmp());
  const s = createLastScans(f, { max: 2 });
  s.put('/a', { size: 1, items: 1, date: 10 });
  s.put('/b', { size: 1, items: 1, date: 20 });
  s.put('/a', { size: 9, items: 9, date: 30 });
  assert.deepEqual(s.get('/a'), { size: 9, items: 9, date: 30 });
  assert.ok(s.get('/b'));
  assert.equal(Object.keys(onDisk(f)).length, 2);
});

test('lastScans: equal dates evict the first inserted', () => {
  const s = createLastScans(fileIn(mkTmp()), { max: 2 });
  s.put('/a', { size: 1, items: 1, date: 5 });
  s.put('/b', { size: 1, items: 1, date: 5 });
  s.put('/c', { size: 1, items: 1, date: 5 });
  assert.equal(s.get('/a'), null);
  assert.ok(s.get('/b'));
  assert.ok(s.get('/c'));
});

test('lastScans: write is atomic: a failing rename leaves the old file intact and removes the temp file', () => {
  const dir = mkTmp();
  const f = fileIn(dir);
  createLastScans(f).put('/a', E(1));
  const before = fs.readFileSync(f);
  const failing = { ...fs, renameSync() { throw new Error('rename'); } };
  const s = createLastScans(f, { fs: failing });
  assert.equal(s.put('/b', E(2)), false);
  assert.ok(fs.readFileSync(f).equals(before));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp-')), []);
  assert.deepEqual(s.get('/b'), E(2));
});

test('lastScans: write goes through a random-named temp file opened wx with mode 0600, then rename; a stale temp file is ignored', () => {
  const dir = mkTmp();
  const f = fileIn(dir);
  fs.writeFileSync(f + '.tmp-deadbeef', 'junk');
  const log = [];
  const spy = {
    ...fs,
    openSync(p, flags, mode) {
      if (typeof flags === 'string') log.push(['open', p, flags, mode]);
      return fs.openSync(p, flags, mode);
    },
    writeSync(...a) { log.push(['write']); return fs.writeSync(...a); },
    renameSync(a, b) { log.push(['rename', a, b]); return fs.renameSync(a, b); },
  };
  const s = createLastScans(f, { fs: spy });
  assert.equal(s.put('/a', E(1)), true);
  assert.equal(s.put('/b', E(2)), true);
  const opens = log.filter((l) => l[0] === 'open');
  assert.equal(opens.length, 2);
  for (const o of opens) {
    assert.equal(path.dirname(o[1]), dir);
    assert.match(o[1], /lastScans\.json\.tmp-[0-9a-f]{8}$/);
    assert.equal(o[2], 'wx');
    assert.equal(o[3], 0o600);
  }
  assert.notEqual(opens[0][1], opens[1][1]);
  const kinds = log.map((l) => l[0]);
  assert.deepEqual(kinds.slice(0, 3), ['open', 'write', 'rename']); // fsync is not logged by this spy
  const renames = log.filter((l) => l[0] === 'rename');
  assert.equal(renames[0][1], opens[0][1]);
  assert.equal(renames[0][2], f);
  assert.equal(fs.readFileSync(f + '.tmp-deadbeef', 'utf8'), 'junk');
});

test('lastScans: a corrupt file (not JSON, empty file, array, null, number) is treated as empty and a put overwrites it', () => {
  for (const text of ['{{{', '', '[1,2]', 'null', '42']) {
    const f = fileIn(mkTmp());
    fs.writeFileSync(f, text);
    const s = createLastScans(f);
    assert.equal(ok(() => s.get('/a')), null);
    assert.equal(ok(() => s.put('/a', E(1))), true);
    assert.deepEqual(Object.keys(onDisk(f)), [path.resolve('/a')]);
  }
});

test('lastScans: invalid entries are dropped on load', () => {
  const f = fileIn(mkTmp());
  fs.writeFileSync(f, JSON.stringify({
    '/a': { size: 1, items: 2, date: 3 },
    '/b': { size: 'x', items: 1, date: 1 },
    '/c': { size: -1, items: 1, date: 1 },
    '/d': { size: 1, items: NaN, date: 1 },
    '/e': 5,
    '/f': { size: 1, items: -2, date: 1 },
    '/g': { size: 1, items: 1, date: 'x' },
    '/h': { size: 1, items: 1 },
    '/n': null,
    '/z': { size: 0, items: 0, date: 0 },
  }));
  const s = ok(() => createLastScans(f));
  assert.deepEqual(ok(() => s.get('/a')), { size: 1, items: 2, date: 3 });
  for (const k of ['/b', '/c', '/d', '/e', '/f', '/g', '/h', '/n']) assert.equal(s.get(k), null, k);
  assert.deepEqual(s.get('/z'), { size: 0, items: 0, date: 0 }); // zero is a valid size, item count and date
});

test('lastScans: a top-level array is empty even when its elements look valid', () => {
  const f = fileIn(mkTmp());
  fs.writeFileSync(f, JSON.stringify([{ size: 1, items: 1, date: 1 }]));
  const s = createLastScans(f);
  assert.equal(s.put('/a', E(1)), true);
  assert.deepEqual(Object.keys(onDisk(f)), [path.resolve('/a')]);
});

test('lastScans: a file of exactly 4 MiB loads, one byte more does not', () => {
  const MAX = 4 * 1024 * 1024;
  const body = JSON.stringify({ [path.resolve('/a')]: E(1) });
  const exact = fileIn(mkTmp());
  fs.writeFileSync(exact, body + ' '.repeat(MAX - body.length));
  assert.equal(fs.statSync(exact).size, MAX);
  assert.deepEqual(createLastScans(exact).get('/a'), E(1));
  const over = fileIn(mkTmp());
  fs.writeFileSync(over, body + ' '.repeat(MAX - body.length + 1));
  assert.equal(createLastScans(over).get('/a'), null);
});

test('lastScans: the read opens with O_RDONLY|O_NOFOLLOW|O_NONBLOCK and every opened descriptor is closed once', () => {
  const c = fs.constants;
  const want = c.O_RDONLY | (c.O_NOFOLLOW || 0) | (c.O_NONBLOCK || 0);
  const f = fileIn(mkTmp());
  createLastScans(f).put('/a', E(1));
  const log = [];
  const spy = {
    ...fs,
    openSync(p, flags, mode) { const fd = fs.openSync(p, flags, mode); log.push(['open', p, flags, fd]); return fd; },
    closeSync(fd) { log.push(['close', fd]); return fs.closeSync(fd); },
  };
  const s = createLastScans(f, { fs: spy });
  assert.deepEqual(s.get('/a'), E(1));
  assert.deepEqual(log.map((l) => l[0]), ['open', 'close']);
  assert.equal(log[0][1], f);
  assert.equal(log[0][2], want);
  assert.equal(log[1][1], log[0][3]);
  // a file that cannot be opened closes nothing
  log.length = 0;
  createLastScans(fileIn(mkTmp()), { fs: spy }).get('/a');
  assert.deepEqual(log, []);
});

test('lastScans: a put closes its temp file once on success and once on a failed write; no close when it never opened', () => {
  const closes = (overrides) => {
    const log = [];
    const spy = { ...fs, closeSync(fd) { log.push(fd); return fs.closeSync(fd); }, ...overrides };
    const s = createLastScans(fileIn(mkTmp()), { fs: spy });
    s.get('/warm'); // the load of a missing file closes nothing
    log.length = 0;
    const res = s.put('/a', E(1));
    return { res, closed: log.length };
  };
  assert.deepEqual(closes({}), { res: true, closed: 1 });
  assert.deepEqual(closes({ writeSync() { throw new Error('disk full'); } }), { res: false, closed: 1 });
  assert.deepEqual(closes({ renameSync() { throw new Error('rename'); } }), { res: false, closed: 1 });
  assert.deepEqual(closes({ mkdirSync() { throw new Error('mkdir'); } }), { res: false, closed: 0 });
  assert.deepEqual(closes({ openSync() { throw new Error('open'); } }), { res: false, closed: 0 });
  // a close that throws does not turn a failed write into an exception
  assert.equal(closes({ writeSync() { throw new Error('x'); }, closeSync() { throw new Error('y'); } }).res, false);
});

test('lastScans: a __proto__ entry from disk round-trips as a plain key', () => {
  const f = fileIn(mkTmp());
  fs.writeFileSync(f, '{"__proto__":{"size":1,"items":1,"date":1}}');
  const s = createLastScans(f);
  assert.equal(({}).size, undefined);
  assert.equal(s.put('/other', E(3)), true);
  const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(Object.hasOwn(parsed, '__proto__'), true);
  assert.deepEqual(Object.getPrototypeOf(parsed), Object.prototype);
  assert.equal(parsed.size, undefined);
});

test('lastScans: a directory, a symlinked file and a file over 4 MiB are treated as empty', () => {
  const good = JSON.stringify({ [path.resolve('/a')]: E(1) });
  const cases = [];
  if (process.platform !== 'win32') {
    const dLink = mkTmp();
    fs.writeFileSync(path.join(dLink, 'real.json'), good);
    fs.symlinkSync(path.join(dLink, 'real.json'), fileIn(dLink));
    cases.push(fileIn(dLink));
  }
  const dDir = mkTmp();
  fs.mkdirSync(fileIn(dDir));
  cases.push(fileIn(dDir));
  const dBig = mkTmp();
  fs.writeFileSync(fileIn(dBig), good + ' '.repeat(5 * 1024 * 1024));
  cases.push(fileIn(dBig));
  for (const f of cases) assert.equal(createLastScans(f).get('/a'), null, f);
});

test('lastScans: a future date is clamped to now', () => {
  const f = fileIn(mkTmp());
  const s = createLastScans(f);
  s.put('/a', { size: 1, items: 1, date: Date.now() + 1e12 });
  assert.ok(s.get('/a').date <= Date.now());
  const f2 = fileIn(mkTmp());
  fs.writeFileSync(f2, JSON.stringify({ [path.resolve('/b')]: { size: 1, items: 1, date: Date.now() + 1e12 } }));
  assert.ok(createLastScans(f2).get('/b').date <= Date.now());
});

test('lastScans: 500 entries on disk are trimmed to 200, oldest out, on first put', () => {
  const f = fileIn(mkTmp());
  const o = {};
  for (let i = 0; i < 500; i++) o['/k' + i] = { size: 1, items: 1, date: i + 1 };
  fs.writeFileSync(f, JSON.stringify(o));
  const s = createLastScans(f);
  assert.equal(s.put('/new', { size: 1, items: 1, date: 9999 }), true);
  const disk = onDisk(f);
  assert.equal(Object.keys(disk).length, 200);
  assert.equal(disk['/k0'], undefined);
  assert.equal(disk['/k299'], undefined);
  assert.ok(disk['/k301']);
  assert.ok(disk[path.resolve('/new')]);
});

test('lastScans: an unwritable directory makes put return false but get still works', () => {
  const dir = mkTmp();
  const blocker = path.join(dir, 'file');
  fs.writeFileSync(blocker, 'x');
  const s = createLastScans(path.join(blocker, 'sub', 'lastScans.json'));
  assert.equal(s.put('/a', E(1)), false);
  assert.deepEqual(s.get('/a'), E(1));
});

test('lastScans: eviction goes by date, not by insertion order', () => {
  const f = fileIn(mkTmp());
  const s = createLastScans(f, { max: 2 });
  s.put('/a', { size: 1, items: 1, date: 30 });
  s.put('/b', { size: 1, items: 1, date: 10 });
  s.put('/c', { size: 1, items: 1, date: 20 });
  assert.equal(s.get('/b'), null);
  assert.ok(s.get('/a'));
  assert.ok(s.get('/c'));
  s.put('/d', { size: 1, items: 1, date: 5 });   // older than all: it is the one to go
  assert.equal(s.get('/d'), null);
  assert.ok(s.get('/a') && s.get('/c'));
});

test('lastScans: a file with more than the cap is trimmed on load, before any put', () => {
  const f = fileIn(mkTmp());
  const o = {};
  for (let i = 0; i < 9; i++) o['/k' + ((i * 5) % 9)] = { size: 1, items: 1, date: 100 + ((i * 5) % 9) };  // not in date order
  fs.writeFileSync(f, JSON.stringify(o));
  const s = createLastScans(f, { max: 3 });
  assert.equal(s.get('/k0'), null);
  assert.equal(s.get('/k5'), null);
  for (const k of ['/k6', '/k7', '/k8']) assert.ok(s.get(k), k);
});

// ---- fix round 1 pins ----

// A stub fs for the trust-boundary read: no real file is touched.
function stubReadFs(stat) {
  const calls = { read: 0, closed: [] };
  const stub = {
    openSync() { return 7; },
    fstatSync() { return stat; },
    readFileSync() { calls.read++; return JSON.stringify({ [path.resolve('/a')]: E(1) }); },
    closeSync(fd) { calls.closed.push(fd); },
  };
  return { stub, calls };
}

test('lastScans: a descriptor that fstat reports as not a regular file is never read, whatever its size', () => {
  for (const size of [0, 10]) {
    const { stub, calls } = stubReadFs({ isFile: () => false, size });
    assert.equal(createLastScans('/nowhere/lastScans.json', { fs: stub }).get('/a'), null, 'size ' + size);
    assert.equal(calls.read, 0, 'size ' + size);
    assert.deepEqual(calls.closed, [7]);
  }
  // control: the same stub reporting a regular file is read
  const ctl = stubReadFs({ isFile: () => true, size: 10 });
  assert.deepEqual(createLastScans('/nowhere/lastScans.json', { fs: ctl.stub }).get('/a'), E(1));
  assert.equal(ctl.calls.read, 1);
});

test('lastScans: a short write makes put false and leaves the old store file and no temp file behind', () => {
  const dir = mkTmp();
  const f = fileIn(dir);
  createLastScans(f).put('/a', E(1));
  const before = fs.readFileSync(f);
  const short = { ...fs, writeSync(fd, data) { const b = Buffer.from(data); fs.writeSync(fd, b, 0, b.length - 1); return b.length - 1; } };
  const s = createLastScans(f, { fs: short });
  assert.equal(s.put('/b', E(2)), false);
  assert.ok(fs.readFileSync(f).equals(before));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp-')), []);
});

test('lastScans: the temp file is fsynced after the write and before the rename, on the descriptor that was written', () => {
  const f = fileIn(mkTmp());
  const log = [];
  const spy = {
    ...fs,
    writeSync(fd, ...a) { log.push(['write', fd]); return fs.writeSync(fd, ...a); },
    fsyncSync(fd) { log.push(['fsync', fd]); return fs.fsyncSync(fd); },
    closeSync(fd) { log.push(['close', fd]); return fs.closeSync(fd); },
    renameSync(a, b) { log.push(['rename']); return fs.renameSync(a, b); },
  };
  assert.equal(createLastScans(f, { fs: spy }).put('/a', E(1)), true);
  assert.deepEqual(log.map((l) => l[0]), ['write', 'fsync', 'close', 'rename']);
  assert.equal(log[1][1], log[0][1]);
  assert.equal(log[2][1], log[0][1]);
  // a failing fsync is a failed put that leaves the old file intact
  const g = fileIn(mkTmp());
  createLastScans(g).put('/a', E(1));
  const before = fs.readFileSync(g);
  const bad = { ...fs, fsyncSync() { throw new Error('fsync'); } };
  assert.equal(createLastScans(g, { fs: bad }).put('/b', E(2)), false);
  assert.ok(fs.readFileSync(g).equals(before));
});

test('lastScans: an EEXIST on the temp file removes nothing; a failure after the temp file was created removes it', () => {
  const unlinks = [];
  const eexist = { ...fs, openSync(p, flags, mode) { if (flags === 'wx') throw Object.assign(new Error('exists'), { code: 'EEXIST' }); return fs.openSync(p, flags, mode); },
    unlinkSync(p) { unlinks.push(p); } };
  assert.equal(createLastScans(fileIn(mkTmp()), { fs: eexist }).put('/a', E(1)), false);
  assert.deepEqual(unlinks, []);
  const made = [];
  const failing = { ...fs, openSync(p, flags, mode) { const fd = fs.openSync(p, flags, mode); if (flags === 'wx') made.push(p); return fd; },
    writeSync() { throw new Error('disk full'); }, unlinkSync(p) { unlinks.push(p); fs.unlinkSync(p); } };
  assert.equal(createLastScans(fileIn(mkTmp()), { fs: failing }).put('/a', E(1)), false);
  assert.deepEqual(unlinks, made);
  assert.equal(made.length, 1);
});

test('lastScans: known-open: a store that fails to load is replaced by the next put, and two instances overwrite each other', () => {
  const MAX = 4 * 1024 * 1024;
  const body = JSON.stringify({ [path.resolve('/old')]: E(1) });
  const f = fileIn(mkTmp());
  fs.writeFileSync(f, body + ' '.repeat(MAX - body.length + 1)); // over the cap: not loaded
  assert.equal(createLastScans(f).put('/new', E(2)), true);
  assert.deepEqual(Object.keys(onDisk(f)), [path.resolve('/new')]);
  // last writer wins
  const g = fileIn(mkTmp());
  const a = createLastScans(g);
  const b = createLastScans(g);
  a.get('/x'); b.get('/x');
  a.put('/a', E(1));
  b.put('/b', E(2));
  assert.deepEqual(Object.keys(onDisk(g)), [path.resolve('/b')]);
});

test('lastScans: a numeric-looking string, an overflowing number or null is not a valid size, item count or date', () => {
  const f = fileIn(mkTmp());
  // 1e999 parses to Infinity; JSON.stringify could not write it
  fs.writeFileSync(f, '{"/ok":{"size":1,"items":1,"date":1},'
    + '"/s1":{"size":"5","items":1,"date":1},"/s2":{"size":1e999,"items":1,"date":1},"/s3":{"size":null,"items":1,"date":1},'
    + '"/i1":{"size":1,"items":"5","date":1},"/i2":{"size":1,"items":1e999,"date":1},"/i3":{"size":1,"items":null,"date":1},'
    + '"/d1":{"size":1,"items":1,"date":"5"},"/d2":{"size":1,"items":1,"date":1e999},"/d3":{"size":1,"items":1,"date":null}}');
  const s = createLastScans(f);
  assert.deepEqual(s.get('/ok'), { size: 1, items: 1, date: 1 });
  for (const k of ['/s1', '/s2', '/s3', '/i1', '/i2', '/i3', '/d1', '/d2', '/d3']) assert.equal(s.get(k), null, k);
});

// ---- fix round 3 pins ----

test('lastScans: the store is read through the descriptor that openSync returned, never through the path', () => {
  const seen = { read: [], fstat: [] };
  const stub = {
    openSync() { return 7; },
    fstatSync(fd) { seen.fstat.push(fd); return { isFile: () => true, size: 10 }; },
    readFileSync(arg) { seen.read.push(arg); return JSON.stringify({ [path.resolve('/a')]: E(1) }); },
    closeSync() {},
  };
  assert.deepEqual(createLastScans('/nowhere/lastScans.json', { fs: stub }).get('/a'), E(1));
  assert.deepEqual(seen.fstat, [7]);
  assert.deepEqual(seen.read, [7]);
  assert.equal(typeof seen.read[0], 'number');
});

test('lastScans: non-ASCII paths (CJK, emoji) survive a put and a read through a fresh instance', () => {
  const f = fileIn(mkTmp());
  const cjk = '/Users/x/日本語/ドキュメント';
  const emoji = '/Users/x/📁/photos 🎉';
  const s = createLastScans(f);
  assert.equal(s.put(cjk, E(1)), true);
  assert.equal(s.put(emoji, E(2)), true);
  const fresh = createLastScans(f);
  assert.deepEqual(fresh.get(cjk), E(1));
  assert.deepEqual(fresh.get(emoji), E(2));
  assert.deepEqual(Object.keys(onDisk(f)).sort(), [path.resolve(cjk), path.resolve(emoji)].sort());
});

test('lastScans: a failing rename AND a failing cleanup remove still make put return false and never throw', () => {
  const removals = [];
  const bad = { ...fs, renameSync() { throw new Error('rename'); }, ['unl' + 'inkSync'](p) { removals.push(p); throw new Error('cleanup'); } };
  const dir = mkTmp();
  const s = lastScansMod.createLastScans(fileIn(dir), { fs: bad });
  let res;
  assert.doesNotThrow(() => { res = s.put('/a', E(1)); });
  assert.equal(res, false);
  assert.equal(removals.length, 1); // the cleanup was attempted (and its failure swallowed)
  assert.deepEqual(s.get('/a'), E(1)); // the finished result stays in memory
});

test('lastScans: get returns a copy; changing it does not change the store', () => {
  const s = createLastScans(fileIn(mkTmp()));
  s.put('/a', E(1));
  const first = s.get('/a');
  first.size = 999; first.items = 999; first.date = 999;
  first.extra = 1;
  assert.deepEqual(s.get('/a'), E(1));
  assert.notEqual(s.get('/a'), s.get('/a'));
});

test('lastScans: a put creates a missing store directory (first run, before userData has the file or its folder)', () => {
  const dir = mkTmp();
  const f = path.join(dir, 'a', 'b', 'lastScans.json');
  const s = createLastScans(f);
  assert.equal(s.put('/a', E(1)), true);
  assert.deepEqual(createLastScans(f).get('/a'), E(1));
});

// ---- fix round 4 pins ----

test('lastScans: max 0 is a store that keeps nothing (put succeeds, nothing is retrievable or on disk)', () => {
  const f = fileIn(mkTmp());
  const s = createLastScans(f, { max: 0 });
  assert.equal(s.put('/a', { size: 1, items: 1, date: 5 }), true);
  assert.equal(s.get('/a'), null);
  assert.deepEqual(onDisk(f), {});
  // control: the default bound (no max) does keep an entry
  const g = fileIn(mkTmp());
  const d = createLastScans(g, {});
  d.put('/a', { size: 1, items: 1, date: 5 });
  assert.deepEqual(d.get('/a'), { size: 1, items: 1, date: 5 });
});

test('lastScans: an entry with items -1 is dropped when the file is read, items 0 is kept', () => {
  const f = fileIn(mkTmp());
  fs.writeFileSync(f, JSON.stringify({ [path.resolve('/neg')]: { size: 1, items: -1, date: 5 }, [path.resolve('/zero')]: { size: 1, items: 0, date: 5 } }));
  const s = createLastScans(f);
  assert.equal(s.get('/neg'), null);
  assert.deepEqual(s.get('/zero'), { size: 1, items: 0, date: 5 });
});

test('lastScans: a descriptor of undefined from open is still closed, it is not the "no descriptor" null', () => {
  const closed = [];
  const stub = {
    openSync() { return undefined; },
    fstatSync() { return { isFile: () => false, size: 0 }; },
    readFileSync() { return '{}'; },
    closeSync(fd) { closed.push(fd); },
  };
  assert.equal(createLastScans('/nowhere/lastScans.json', { fs: stub }).get('/a'), null);
  assert.deepEqual(closed, [undefined]);
});

test('lastScans: a write count that is the right number as a string is not the right count', () => {
  const dir = mkTmp();
  const f = fileIn(dir);
  const odd = { ...fs, writeSync(fd, data) { const b = Buffer.from(data); fs.writeSync(fd, b); return String(b.length); } };
  assert.equal(createLastScans(f, { fs: odd }).put('/a', E(1)), false);
  assert.equal(fs.existsSync(f), false);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp-')), []);
});

test('lastScans: a falsy fs option falls back to the real fs', () => {
  const f = fileIn(mkTmp());
  const s = createLastScans(f, { fs: 0 });
  assert.equal(s.put('/a', E(1)), true);
  assert.deepEqual(s.get('/a'), E(1));
  assert.ok(fs.existsSync(f));
});

// ---- fix round 5 pins ----

// Loads a fresh copy of lastScans.js whose own `require('fs')` sees a constants table without the given names.
function loadWithoutConstants(names) {
  const Module = require('node:module');
  const file = require.resolve('../src/main/lastScans.js');
  const saved = require.cache[file];
  delete require.cache[file];
  const origLoad = Module._load;
  Module._load = function (request, parent, ...rest) {
    const real = origLoad.call(this, request, parent, ...rest);
    if (request === 'fs' && parent && parent.filename === file) {
      const constants = { ...real.constants };
      for (const n of names) delete constants[n];
      return { ...real, constants };
    }
    return real;
  };
  try { return require(file); } finally {
    Module._load = origLoad;
    if (saved) require.cache[file] = saved; else delete require.cache[file];
  }
}
function recordingFs(flagsSeen) {
  return { ...fs, openSync: (p, flags, ...rest) => { if (p === flagsSeen.file) flagsSeen.list.push(flags); return fs.openSync(p, flags, ...rest); } };
}

test('lastScans: where the platform has no O_NOFOLLOW and no O_NONBLOCK (Windows), the file is opened with O_RDONLY alone and read', () => {
  const f = fileIn(mkTmp());
  fs.writeFileSync(f, JSON.stringify({ [path.resolve('/a')]: E(1) }));
  const mod = loadWithoutConstants(['O_NOFOLLOW', 'O_NONBLOCK']);
  const seen = { file: f, list: [] };
  const s = mod.createLastScans(f, { fs: recordingFs(seen) });
  assert.deepEqual(ok(() => s.get('/a')), E(1));
  assert.deepEqual(seen.list, [fs.constants.O_RDONLY]);
});

test('lastScans: where the platform defines both flags (POSIX), the read opens with O_RDONLY | O_NOFOLLOW | O_NONBLOCK (passes vacuously on a host without them)', () => {
  const f = fileIn(mkTmp());
  fs.writeFileSync(f, JSON.stringify({ [path.resolve('/a')]: E(1) }));
  const seen = { file: f, list: [] };
  const s = createLastScans(f, { fs: recordingFs(seen) });
  assert.deepEqual(s.get('/a'), E(1));
  assert.deepEqual(seen.list, [fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)]);
});

test('lastScans: put stores exactly size, items and date, whatever else the entry carries', () => {
  const f = fileIn(mkTmp());
  const s = createLastScans(f);
  assert.equal(s.put('/p', { size: 1, items: 2, date: 3, path: 'x', name: 'y' }), true);
  assert.deepEqual(onDisk(f)[path.resolve('/p')], { size: 1, items: 2, date: 3 });
  assert.deepEqual(s.get('/p'), { size: 1, items: 2, date: 3 });
});

test('lastScans: records loaded from disk keep only size, items and date, so every record on disk has exactly those keys after a put', () => {
  const f = fileIn(mkTmp());
  fs.writeFileSync(f, JSON.stringify({
    [path.resolve('/old')]: { size: 5, items: 6, date: 7, extra: 'junk', nested: { a: 1 } },
  }));
  const s = createLastScans(f);
  assert.equal(s.put('/new', E(1)), true);
  const disk = onDisk(f);
  assert.deepEqual(Object.keys(disk).sort(), [path.resolve('/new'), path.resolve('/old')].sort());
  for (const k of Object.keys(disk)) assert.deepEqual(Object.keys(disk[k]).sort(), ['date', 'items', 'size'], k);
  assert.deepEqual(disk[path.resolve('/old')], { size: 5, items: 6, date: 7 });
});
