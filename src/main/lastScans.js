'use strict';
// Bounded persistent store of the last normally finished scan per folder: { [path]: {size, items, date} }.
// The file holds the folder paths the user scanned, locally in userData; nothing is sent anywhere.
const nodeFs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_FILE_BYTES = 4 * 1024 * 1024;

function validEntry(e) {
  return e != null
    && Number.isFinite(e.size) && e.size >= 0
    && Number.isFinite(e.items) && e.items >= 0
    && Number.isFinite(e.date);
}

const READ_FLAGS = nodeFs.constants.O_RDONLY | (nodeFs.constants.O_NOFOLLOW || 0) | (nodeFs.constants.O_NONBLOCK || 0);

function createLastScans(filePath, opts) {
  const o = opts || {};
  const max = o.max ?? 200;
  const fs = o.fs || nodeFs;
  let map = null; // Map: resolved path -> {size, items, date}

  const clampDate = (d) => Math.min(d, Date.now());

  // Oldest date out first; the sort is stable, so equal dates evict the first inserted.
  function trim() {
    if (map.size <= max) return;
    const byAge = [...map].sort((x, y) => x[1].date - y[1].date);
    for (const [k] of byAge.slice(0, map.size - max)) map.delete(k);
  }

  const closeQuietly = (fd) => {
    if (fd === null) return;
    try { fs.closeSync(fd); } catch (_) {}
  };

  function load() {
    if (map) return;
    map = new Map();
    let fd = null;
    let text;
    try {
      fd = fs.openSync(filePath, READ_FLAGS);
      const st = fs.fstatSync(fd);
      if (st.isFile() && st.size <= MAX_FILE_BYTES) text = String(fs.readFileSync(fd));
    } catch (_) {
    } finally {
      closeQuietly(fd);
    }
    let data = null;
    try { data = JSON.parse(text); } catch (_) {}
    if (!data || Array.isArray(data)) return;
    for (const [k, v] of Object.entries(data)) {
      if (validEntry(v)) map.set(k, { size: v.size, items: v.items, date: clampDate(v.date) });
    }
    trim();
  }

  function write() {
    const tmp = filePath + '.tmp-' + crypto.randomBytes(4).toString('hex');
    let fd = null;
    let created = false; // only a temp file this call created may be removed (EEXIST is not ours)
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fd = fs.openSync(tmp, 'wx', 0o600);
      created = true;
      const buf = Buffer.from(JSON.stringify(Object.fromEntries(map)));
      if (fs.writeSync(fd, buf) !== buf.length) throw new Error('short write');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, filePath);
      return true;
    } catch (_) {
      closeQuietly(fd);
      if (created) { try { fs.unlinkSync(tmp); } catch (_) {} }
      return false;
    }
  }

  return {
    get(p) {
      load();
      const e = map.get(path.resolve(p));
      return e ? { size: e.size, items: e.items, date: e.date } : null;
    },
    put(p, entry) {
      load();
      map.set(path.resolve(p), { size: entry.size, items: entry.items, date: clampDate(entry.date) });
      trim();
      return write();
    },
  };
}

module.exports = { createLastScans };
