'use strict';
// Where a progress estimate comes from when the count is not ready: the last normal scan of the
// folder, else the used bytes of the volume when the folder is a volume root, else nothing.
const fs = require('fs');
const path = require('path');

// An lstat error propagates to resolveEstimate, which answers null.
async function isVolumeRoot(r, lstat) {
  if (path.parse(r).root === r) return true;
  const here = await lstat(r);
  const parent = await lstat(path.dirname(r));
  return here.dev !== parent.dev;
}

// Never rejects. Returns null, {kind:'last', items, bytes, date} or {kind:'volume', bytes}.
async function resolveEstimate(rootPath, lastScans, deps) {
  const d = deps || {};
  const statfs = d.statfs || fs.promises.statfs;
  const lstat = d.lstat || fs.promises.lstat;
  try {
    const entry = lastScans.get(rootPath);
    if (entry && Number.isInteger(entry.items) && entry.items > 0) {
      return { kind: 'last', items: entry.items, bytes: entry.size, date: entry.date };
    }
    const r = path.resolve(rootPath);
    if (!(await isVolumeRoot(r, lstat))) return null;
    const s = await statfs(r);
    const used = (s.blocks - s.bfree) * s.bsize;
    return Number.isFinite(used) && used > 0 ? { kind: 'volume', bytes: used } : null;
  } catch (_) {
    return null;
  }
}

module.exports = { resolveEstimate };
