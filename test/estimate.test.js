'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveEstimate } = require('../src/main/estimate.js');

const store = (entries) => ({ get: (p) => (entries && entries[p]) || null });
const STAT = { blocks: 100, bfree: 40, bsize: 4096 };

test('estimate: a store hit wins even for a volume root', async () => {
  let statfsCalls = 0;
  const deps = { statfs: async () => { statfsCalls++; return STAT; }, lstat: async () => ({ dev: 1 }) };
  const r = await resolveEstimate('/', store({ '/': { size: 500, items: 42, date: 7 } }), deps);
  assert.deepEqual(r, { kind: 'last', items: 42, bytes: 500, date: 7 });
  assert.equal(statfsCalls, 0);
});

test('estimate: a store entry without positive items falls through to volume/null', async () => {
  const deps = { statfs: async () => STAT, lstat: async () => ({ dev: 1 }) };
  for (const items of [0, undefined, -1, 1.5, NaN]) {
    const s = store({ '/': { size: 1, items, date: 1 } });
    assert.deepEqual(await resolveEstimate('/', s, deps), { kind: 'volume', bytes: 60 * 4096 }, String(items));
    assert.equal(await resolveEstimate('/some/dir', s, deps), null);
  }
});

test('estimate: path.parse root equals the path gives volume used bytes', async () => {
  const deps = { statfs: async () => STAT, lstat: async () => ({ dev: 1 }) };
  assert.deepEqual(await resolveEstimate('/', store(), deps), { kind: 'volume', bytes: 60 * 4096 });
});

test('estimate: a dev change from the parent is a volume root, the same dev is not', async () => {
  let statfsCalls = 0;
  const statfs = async () => { statfsCalls++; return STAT; };
  const changed = { statfs, lstat: async (p) => ({ dev: p === '/Volumes/X' ? 2 : 1 }) };
  assert.deepEqual(await resolveEstimate('/Volumes/X', store(), changed), { kind: 'volume', bytes: 60 * 4096 });
  assert.equal(statfsCalls, 1);
  const same = { statfs, lstat: async () => ({ dev: 1 }) };
  assert.equal(await resolveEstimate('/Volumes/X', store(), same), null);
  assert.equal(statfsCalls, 1);
});

test('estimate: an ordinary folder with no store entry is null', async () => {
  const deps = { statfs: async () => STAT, lstat: async () => ({ dev: 1 }) };
  assert.equal(await resolveEstimate('/home/u/docs', store(), deps), null);
});

test('estimate: statfs errors give null', async () => {
  const lstat = async () => ({ dev: 1 });
  const variants = [
    async () => { throw new Error('x'); },
    () => { throw new Error('sync'); },
    async () => ({ blocks: NaN, bfree: 1, bsize: 4096 }),
    async () => ({ blocks: 10, bfree: 10, bsize: 4096 }),
    async () => ({ blocks: 10, bfree: 11, bsize: 4096 }),
  ];
  for (const statfs of variants) assert.equal(await resolveEstimate('/', store(), { statfs, lstat }), null);
});

test('estimate: lstat errors give null', async () => {
  const deps = { statfs: async () => STAT, lstat: async () => { throw new Error('x'); } };
  assert.equal(await resolveEstimate('/Volumes/X', store(), deps), null);
  const half = { statfs: async () => STAT, lstat: async (p) => { if (p === '/') throw new Error('x'); return { dev: 2 }; } };
  assert.equal(await resolveEstimate('/Volumes/X', store(), half), null);
});

test('estimate: a trailing slash is normalized', async () => {
  const deps = { statfs: async () => STAT, lstat: async (p) => ({ dev: p === '/Volumes/X' ? 2 : 1 }) };
  assert.deepEqual(await resolveEstimate('/Volumes/X/', store(), deps), { kind: 'volume', bytes: 60 * 4096 });
});

test('estimate: real fs smoke', { skip: process.platform === 'win32' }, async () => {
  const r = await resolveEstimate('/', store());
  assert.equal(r.kind, 'volume');
  assert.ok(r.bytes > 0);
});

test('estimate: statfs and lstat are asked about the resolved path and its parent', async () => {
  const statfsArgs = [];
  const lstatArgs = [];
  const deps = {
    statfs: async (p) => { statfsArgs.push(p); return STAT; },
    lstat: async (p) => { lstatArgs.push(p); return { dev: p === '/Volumes/X' ? 2 : 1 }; },
  };
  const asked = [];
  const spyStore = { get: (p) => { asked.push(p); return null; } };
  assert.deepEqual(await resolveEstimate('/Volumes/X/', spyStore, deps), { kind: 'volume', bytes: 60 * 4096 });
  assert.deepEqual(asked, ['/Volumes/X/']);
  assert.deepEqual(statfsArgs, ['/Volumes/X']);
  assert.deepEqual(lstatArgs, ['/Volumes/X', '/Volumes']);
  assert.deepEqual(await resolveEstimate('/', spyStore, deps), { kind: 'volume', bytes: 60 * 4096 });
  assert.deepEqual(statfsArgs, ['/Volumes/X', '/']);
});

test('estimate: with no deps the default statfs runs on a real volume root and gives used bytes', { skip: process.platform === 'win32' }, async () => {
  const r = await resolveEstimate('/', { get: () => undefined });
  assert.notEqual(r, null);
  assert.equal(r.kind, 'volume');
  assert.ok(r.bytes > 0);
});

// A real mount point (its dev differs from its parent's and it reports used bytes), or null on this host.
async function findMountPoint() {
  const fs = require('node:fs');
  const path = require('node:path');
  for (const c of ['/dev', '/System/Volumes/Data', '/dev/shm', '/run', '/boot', '/mnt', '/home']) {
    try {
      const here = fs.lstatSync(c);
      const up = fs.lstatSync(path.dirname(c));
      const s = await fs.promises.statfs(c);
      if (here.dev !== up.dev && (s.blocks - s.bfree) * s.bsize > 0) return c;
    } catch (_) { /* not on this machine */ }
  }
  return null;
}

test('estimate: with no deps the default lstat tells a real mount point from its parent', { skip: process.platform === 'win32' }, async (t) => {
  const found = await findMountPoint();
  if (!found) return t.skip('skipped: no mount point');
  const r = await resolveEstimate(found, { get: () => undefined });
  assert.notEqual(r, null, found);
  assert.equal(r.kind, 'volume');
  assert.ok(r.bytes > 0);
});

test('estimate: with no deps a symlink to a mount point is not a volume root (default lstat does not follow it)', { skip: process.platform === 'win32' }, async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const found = await findMountPoint();
  if (!found) return t.skip('skipped: no mount point');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-test-est-'));
  const link = path.join(dir, 'to-mount');
  // No recursive delete here: the link points to a real mount point.
  t.after(() => {
    try { fs.lstatSync(link); fs.unlinkSync(link); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    fs.rmdirSync(dir);
  });
  fs.symlinkSync(found, link);
  assert.equal(await resolveEstimate(link, { get: () => undefined }), null, link + ' -> ' + found);
  // control: the mount point itself is a volume root
  assert.equal((await resolveEstimate(found, { get: () => undefined })).kind, 'volume');
});

test('estimate: a non-finite used size gives null, not a volume estimate', async () => {
  const lstat = async () => ({ dev: 1 });
  for (const bsize of [Infinity, -Infinity]) {
    assert.equal(await resolveEstimate('/', store(), { statfs: async () => ({ blocks: 100, bfree: 40, bsize }), lstat }), null, String(bsize));
  }
  assert.deepEqual(await resolveEstimate('/', store(), { statfs: async () => ({ blocks: 100, bfree: 40, bsize: 4096 }), lstat }), { kind: 'volume', bytes: 60 * 4096 });
});

// ---- fix round 4 pins ----

test('estimate: with no deps the default statfs bytes match the real used bytes of the same root within 1 %', { skip: process.platform === 'win32' }, async () => {
  const fs = require('node:fs');
  const r = await resolveEstimate('/', { get: () => undefined });
  assert.equal(r && r.kind, 'volume');
  const s = await fs.promises.statfs('/');
  const used = (s.blocks - s.bfree) * s.bsize;
  assert.ok(used > 0);
  assert.ok(Math.abs(r.bytes - used) <= used * 0.01, `${r.bytes} vs ${used}`);
});

test('estimate: a store entry of exactly one item is a last-scan reference', async () => {
  const deps = { statfs: async () => STAT, lstat: async () => ({ dev: 1 }) };
  assert.deepEqual(await resolveEstimate('/some/dir', store({ '/some/dir': { size: 9, items: 1, date: 3 } }), deps),
    { kind: 'last', items: 1, bytes: 9, date: 3 });
});

test('estimate: exactly one used byte is a volume estimate, zero is not', async () => {
  const lstat = async () => ({ dev: 1 });
  assert.deepEqual(await resolveEstimate('/', store(), { statfs: async () => ({ blocks: 1, bfree: 0, bsize: 1 }), lstat }),
    { kind: 'volume', bytes: 1 });
  assert.equal(await resolveEstimate('/', store(), { statfs: async () => ({ blocks: 1, bfree: 1, bsize: 1 }), lstat }), null);
});

test('estimate: dev numbers are compared strictly, a string dev equal to the number is a different device', async () => {
  const deps = { statfs: async () => STAT, lstat: async (p) => ({ dev: p === '/Volumes/X' ? '1' : 1 }) };
  assert.deepEqual(await resolveEstimate('/Volumes/X', store(), deps), { kind: 'volume', bytes: 60 * 4096 });
  // control: the same number on both sides is the same device
  const same = { statfs: async () => STAT, lstat: async () => ({ dev: 1 }) };
  assert.equal(await resolveEstimate('/Volumes/X', store(), same), null);
});

test('estimate: falsy statfs or lstat deps fall back to the real ones (vacuous without a mount point)', { skip: process.platform === 'win32' }, async (t) => {
  const r = await resolveEstimate('/', { get: () => undefined }, { statfs: 0 });
  assert.equal(r && r.kind, 'volume');
  const found = await findMountPoint();
  if (!found) return t.skip('skipped: no mount point');
  const m = await resolveEstimate(found, { get: () => undefined }, { lstat: 0 });
  assert.equal(m && m.kind, 'volume', found);
});
