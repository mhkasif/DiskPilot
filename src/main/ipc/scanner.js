'use strict';
const fs   = require('fs');
const path = require('path');
const { promisify } = require('util');
const { ipcMain, app } = require('electron');
const { stateFor, existingState } = require('../senderState');
const { createCtrl, cancelScanCtrl } = require('../scanCtrl');
const { onDirRead, bumpSlot, enterSlot, finishSlot, withLive } = require('../liveSlots');
const countPass = require('../countPass');
const { createLastScans } = require('../lastScans');
const { resolveEstimate } = require('../estimate');
const { flattenTree, chunkCount, sliceChunk } = require('../treeTransfer');

const readdirAsync = promisify(fs.readdir);
const lstatAsync   = promisify(fs.lstat);
const statAsync    = promisify(fs.stat);

// What a scan of `rootPath` must not walk into twice or at all. POSIX only: there dev/ino are
// exact, while on Windows mounted folders are junctions, which are never followed anyway.
// - other devices (external disks, network shares, /dev, /proc) are not part of this volume;
// - a directory reached twice (bind mounts, macOS firmlinks) is counted once;
// - on macOS, /System/Volumes/Data is a second view of /Users, /Applications, … through firmlinks.
function scanRootInfo(rootPath, platform = process.platform, statSync = fs.statSync) {
  const root = { path: rootPath, dev: null, seenDirs: new Set(), aliasDirs: new Set() };
  if (platform === 'win32') return root;
  let st;
  try { st = statSync(rootPath, { bigint: true }); } catch (_) { return root; }
  if (!st.isDirectory()) return root;
  root.dev = Number(st.dev);
  root.seenDirs.add(`${st.dev}:${st.ino}`);
  if (platform === 'darwin') {
    try {
      const d = statSync('/System/Volumes/Data', { bigint: true });
      const key = `${d.dev}:${d.ino}`;
      if (!root.seenDirs.has(key)) root.aliasDirs.add(key);
    } catch (_) {}
  }
  return root;
}

// "dev:ino" for an lstat result. Inode numbers above 2^53 (the macOS system volume has them) are
// rounded in a plain Stats, so distinct files would share a key: those are read again as BigInt.
function inodeKey(nodePath, st) {
  if (Number.isSafeInteger(st.ino)) return `${st.dev}:${st.ino}`;
  try {
    const b = fs.lstatSync(nodePath, { bigint: true });
    return `${b.dev}:${b.ino}`;
  } catch (_) { return null; }
}

// Why a directory below the root is not walked: 'mount' (another device) or 'alias' (seen before).
function skipReason(root, nodePath, st) {
  if (!root || root.dev === null) return null;
  if (st.dev !== root.dev) return 'mount';
  const key = inodeKey(nodePath, st);
  if (key === null) return null;
  if (root.aliasDirs.has(key) || root.seenDirs.has(key)) return 'alias';
  root.seenDirs.add(key);
  return null;
}

// The whole tree must never travel in one IPC message (V8 serializer limit ~2 GB): a finished
// scan is kept per window (senderState) and pulled in chunks by fs:scanChunk.
// The yield counter lives in each scan's ctrl (ctrl.yieldCounter), not in a module global.

function align(bytes, block = 4096) {
  return Math.ceil(bytes / block) * block;
}

async function scanNode(nodePath, sender, scanId, ctrl, seenInodes, slot) {
  if (ctrl.cancelled && ctrl.reason !== 'user') return null;

  ctrl.items++;
  ctrl.currentPath = nodePath;
  if (++ctrl.yieldCounter % 200 === 0)
    await new Promise(r => setImmediate(r));

  const node = {
    name    : path.basename(nodePath) || nodePath,
    path    : nodePath,
    isDir   : false,
    size    : 0,
    allocated: 0,
    files   : 0,
    folders : 0,
    mtime   : 0,
    ext     : '',
    error   : false,
    children: null,
  };

  // The root itself may be a symlink (macOS lists the boot disk as /Volumes/Macintosh HD -> /):
  // follow it there, and only there.
  const isRoot = !!(ctrl.root && ctrl.root.path === nodePath);
  let st;
  try { st = await (isRoot ? statAsync : lstatAsync)(nodePath); }
  catch (_) { node.error = true; return node; }

  node.mtime = st.mtimeMs;
  node.atime = st.atimeMs || 0;
  node.birthtime = st.birthtimeMs || 0;

  if (st.isSymbolicLink()) {
    // Record symlink itself (don't follow — avoids infinite loops and double-counting)
    node.size      = st.size;
    node.allocated = align(st.size);
    node.files     = 1;
    node.isSymlink = true;
    ctrl.bytes += node.size;
    bumpSlot(ctrl.live, slot, node.size);
    return node;
  }

  if (st.isFile()) {
    // Deduplicate hardlinks: only count the first path we see for a given inode
    const key = st.nlink > 1 ? inodeKey(nodePath, st) : null;
    if (key !== null && seenInodes.has(key)) {
      // Hardlink already counted via another path – show in tree but with 0 size
      node.files       = 1;
      node.isDuplicate = true;
    } else {
      if (key !== null) seenInodes.add(key);
      // Use actual disk blocks (st.blocks * 512) for accurate size on APFS/HFS+.
      // st.size is the logical size which over-reports due to clones, compression,
      // and sparse files. Falls back to st.size on Windows where blocks is undefined.
      node.size      = (st.blocks != null) ? st.blocks * 512 : st.size;
      node.allocated = (st.blocks != null) ? st.blocks * 512 : align(st.size);
      node.files     = 1;
      node.ext       = path.extname(nodePath).toLowerCase().slice(1);
      ctrl.bytes += node.size;
      bumpSlot(ctrl.live, slot, node.size);
    }
    return node;
  }

  if (st.isDirectory()) {
    node.isDir    = true;
    node.children = [];

    const skipped = isRoot ? null : skipReason(ctrl.root, nodePath, st);
    if (skipped) { node.skipped = skipped; return node; }

    let entries;
    try { entries = await readdirAsync(nodePath, { withFileTypes: true }); }
    catch (_) { node.error = true; return node; }

    if (ctrl.live) onDirRead(ctrl.live, nodePath, entries);
    const isLiveRoot = !!(ctrl.live && ctrl.live.slots && ctrl.live.liveRoot === nodePath);

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (ctrl.cancelled) {
        if (ctrl.reason !== 'user') return null;
        node.incomplete = true;
        break;
      }
      const childPath = path.join(nodePath, e.name);
      const childSlot = isLiveRoot ? i : slot;
      if (isLiveRoot) enterSlot(ctrl.live, i);
      const child     = await scanNode(childPath, sender, scanId, ctrl, seenInodes, childSlot);
      if (!child) return null;
      node.size      += child.size;
      node.allocated += child.allocated;
      if (child.isDir) {
        node.folders += 1 + child.folders;
        node.files   += child.files;
      } else {
        node.files   += 1;
      }
      node.children.push(child);
      if (child.incomplete) node.incomplete = true;
      else if (isLiveRoot) finishSlot(ctrl.live, i);
    }

    node.children.sort((a, b) => b.size - a.size);
  }

  return node;
}

// The caller's finished scan, if scanId is its current one.
function ownTransfer(event, scanId) {
  const st = existingState(event.sender);
  return st && st.transfer && st.transfer.id === scanId ? st : null;
}

module.exports = function registerScannerIpc() {
  const lastScans = createLastScans(path.join(app.getPath('userData'), 'lastScans.json'));

  ipcMain.handle('fs:scan', async (event, dirPath, scanId) => {
    if (!scanId) scanId = `${Date.now()}`;
    const st   = stateFor(event.sender);
    const scan = { id: scanId, ctrl: createCtrl(), count: { state: 'running', items: 0 }, estimate: null };
    if (st.scan) {
      cancelScanCtrl(st.scan.ctrl, 'superseded');
      st.scan.stopCount();
    }
    st.scan = scan;
    st.transfer = null;

    try {
      // The count starts before the first await; a synchronous failed update must win.
      const countHandle = countPass.startCount(dirPath, (update) => { scan.count = update; });
      let countStopped = false;
      scan.stopCount = () => {
        if (countStopped) return;
        countStopped = true;
        countHandle.stop();
      };
      resolveEstimate(dirPath, lastScans).then((e) => { scan.estimate = e; }, () => {});
      const seenInodes = new Set();
      scan.ctrl.root = scanRootInfo(dirPath);
      const data = await scanNode(dirPath, event.sender, scanId, scan.ctrl, seenInodes);
      // A user cancel keeps the partial tree; superseded and window cancels discard it.
      const keep = (!scan.ctrl.cancelled || scan.ctrl.reason === 'user') && !event.sender.isDestroyed();
      if (st.scan === scan) st.scan = null;
      if (!data || !keep) return { ok: false, cancelled: true };
      const partial = data.incomplete === true;
      if (partial) data.partial = true;
      const flat = flattenTree(data);
      // The one write of the last-scan store: a normal, complete end of a directory scan.
      if (!scan.ctrl.cancelled && !event.sender.isDestroyed() && !data.error && data.isDir) {
        lastScans.put(dirPath, { size: data.size, items: flat.nodes.length, date: Date.now() });
      }
      st.transfer = { id: scanId, flat };
      return { ok: true, scanId, partial, nodeCount: flat.nodes.length, chunkCount: chunkCount(flat.nodes.length) };
    } catch (err) {
      if (st.scan === scan) st.scan = null;
      return { ok: false, error: err.message };
    } finally {
      scan.stopCount();
      st.endedScanId = scanId;
    }
  });

  // Counters plus the live root and its children list; the whole reply is capped at SNAPSHOT_MAX_BYTES
  // (see withLive), so it never grows with the tree.
  ipcMain.handle('fs:scanSnapshot', (event, scanId, seq) => {
    const s = Number.isFinite(seq) ? seq : 0;
    if (typeof scanId !== 'string') return { seq: s, stale: true };
    const st = existingState(event.sender);
    if (st && st.scan && st.scan.id === scanId) {
      const { ctrl, count } = st.scan;
      return withLive({
        seq: s,
        items: ctrl.items,
        bytes: ctrl.bytes,
        currentPath: ctrl.currentPath.slice(-1024),
        count: { state: count.state, items: count.items },
        estimate: st.scan.estimate,
        done: false,
      }, ctrl.live);
    }
    if (st && st.endedScanId === scanId) return { seq: s, done: true };
    return { seq: s, stale: true };
  });

  ipcMain.handle('fs:scanChunk', (event, scanId, index) => {
    const st = ownTransfer(event, scanId);
    if (!st) return { ok: false, error: 'Scan result is no longer available' };
    const chunk = sliceChunk(st.transfer.flat, index);
    if (!chunk) return { ok: false, error: 'Invalid chunk index' };
    return { ok: true, nodes: chunk.nodes, parents: chunk.parents };
  });

  ipcMain.handle('fs:releaseScan', (event, scanId) => {
    const st = ownTransfer(event, scanId);
    if (st) st.transfer = null;
  });

  ipcMain.handle('fs:cancelScan', (event, scanId) => {
    const st = existingState(event.sender);
    if (!st) return;
    if (st.scan && st.scan.id === scanId) {
      cancelScanCtrl(st.scan.ctrl, 'user');
      st.scan.stopCount();
    }
  });
};

module.exports.scanNode = scanNode;
module.exports.scanRootInfo = scanRootInfo;
module.exports.cancelScanCtrl = cancelScanCtrl;
