'use strict';
// Live scan view, main side: the live root rule, per-entry running slots and the snapshot selection.
// Slots exist for the entries of one directory only (the live root), so every update is O(1).

const path = require('node:path');

// The whole fs:scanSnapshot reply, serialized, is at most this many bytes.
const SNAPSHOT_MAX_BYTES = 131072;

function createLiveState() {
  return { liveRoot: null, slots: null, decided: false };
}

function buildSlots(entries) {
  return entries.map(e => ({ name: e.name, bytes: 0, state: 'pending' }));
}

// Called with the entries of every directory that was read. Decides the live root on the first call
// (the scan root): a single directory child becomes the live root, anything else keeps the scan root.
function onDirRead(live, nodePath, entries) {
  if (live.slots) return;
  if (!live.decided) {
    live.decided = true;
    if (entries.length === 1 && entries[0].isDirectory()) {
      live.liveRoot = path.join(nodePath, entries[0].name);
      return;
    }
    live.liveRoot = nodePath;
    live.slots = buildSlots(entries);
    return;
  }
  if (nodePath === live.liveRoot) live.slots = buildSlots(entries);
}

// One slot read per call. All three are no-ops without live state, without slots or without a slot index.
function bumpSlot(live, slot, bytes) {
  if (!live || !live.slots || slot === undefined) return;
  live.slots[slot].bytes += bytes;
}

function enterSlot(live, slot) {
  if (!live || !live.slots || slot === undefined) return;
  live.slots[slot].state = 'scanning';
}

function finishSlot(live, slot) {
  if (!live || !live.slots || slot === undefined) return;
  live.slots[slot].state = 'done';
}

// Heap of the best K finished slots. The root is the worst kept one: smallest bytes, then the highest index.
function worse(a, b) {
  return a.bytes < b.bytes || (a.bytes === b.bytes && a.i > b.i);
}

function siftDown(h, k) {
  const n = h.length;
  for (;;) {
    let m = k;
    const l = 2 * k + 1;
    const r = l + 1;
    if (l < n && worse(h[l], h[m])) m = l;
    if (r < n && worse(h[r], h[m])) m = r;
    if (m === k) return;
    [h[k], h[m]] = [h[m], h[k]];
    k = m;
  }
}

function siftUp(h, k) {
  while (k > 0) {
    const p = (k - 1) >> 1;
    if (!worse(h[k], h[p])) return;
    [h[k], h[p]] = [h[p], h[k]];
    k = p;
  }
}

// Which slots a snapshot carries: all scanning slots first, then finished slots by size (ties by slot index),
// then pending slots in scan order; at most K of them, and at most maxBytes serialized (a prefix of that
// order, so the smallest and the pending ones go first). Anything left out is summed in one trailing 'more'
// entry (totals minus kept, so the sums are exact). Two O(n) passes (one counts the scanning slots, one
// selects and adds up the totals) and O(n log K) for the selection; only the at most K kept entries are
// sorted. The input is not touched.
function pickChildren(slots, K = 2000, maxBytes = SNAPSHOT_MAX_BYTES - 16384 - 256) {
  const scanning = [];
  const pending = [];
  const heap = [];
  let totBytes = 0;
  let scanKept = 0;
  // scanning slots are always kept (up to K), so the heap only gets what is left of K
  let scanCount = 0;
  for (let i = 0; i < slots.length; i++) if (slots[i].state === 'scanning') scanCount++;
  const heapCap = Math.max(0, K - scanCount);

  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    totBytes += s.bytes;
    if (s.state === 'scanning') {
      if (scanKept < K) { scanning.push(i); scanKept++; }
    } else if (s.state === 'pending') {
      if (pending.length < K) pending.push(i);
    } else if (heapCap > 0) {
      const e = { i, bytes: s.bytes };
      if (heap.length < heapCap) {
        heap.push(e);
        siftUp(heap, heap.length - 1);
      } else if (worse(heap[0], e)) {
        heap[0] = e;
        siftDown(heap, 0);
      }
    }
  }

  heap.sort((a, b) => b.bytes - a.bytes || a.i - b.i);
  const order = scanning.concat(heap.map(e => e.i));
  for (let j = 0; j < pending.length && order.length < K; j++) order.push(pending[j]);

  // Byte budget: keep a prefix of the priority order whose serialized list fits into maxBytes
  // (two brackets, and one comma per child). Trimmed slots count as left out, so the sums stay exact.
  const out = [];
  let keptBytes = 0;
  let used = 1;
  for (const i of order) {
    const s = slots[i];
    const child = { name: s.name, bytes: s.bytes, state: s.state };
    used += Buffer.byteLength(JSON.stringify(child)) + 1;
    if (used > maxBytes) break;
    out.push(child);
    keptBytes += s.bytes;
  }
  if (out.length < slots.length) {
    out.push({ name: '', bytes: totBytes - keptBytes, state: 'more', count: slots.length - out.length });
  }
  return out;
}

// The running snapshot reply: base plus the live root and the capped children list. The whole serialized
// reply stays at most cap bytes, in every return. If the reply without children (base, live root, an empty
// list) is already over cap in bytes (a lone surrogate or a control character is 6 bytes in JSON), the reply
// carries no live root (null) and no children. Otherwise 256 bytes stay free for the trailing 'more' entry
// and the rest is the children budget; no room means an empty list and the live root is kept.
function withLive(base, live, cap = SNAPSHOT_MAX_BYTES) {
  const liveRoot = live && typeof live.liveRoot === 'string' ? live.liveRoot : null;
  const emptyLen = Buffer.byteLength(JSON.stringify({ ...base, liveRoot, children: [] }));
  const tooBig = emptyLen > cap;
  const root = tooBig ? null : liveRoot;
  if (!live || !live.slots) return { ...base, liveRoot: root, children: [] };
  const budget = tooBig ? 0 : cap - emptyLen - 256;
  if (budget <= 0) return { ...base, liveRoot: root, children: [] };
  return { ...base, liveRoot: root, children: pickChildren(live.slots, 2000, budget) };
}

module.exports = { createLiveState, onDirRead, bumpSlot, enterSlot, finishSlot, pickChildren, withLive, SNAPSHOT_MAX_BYTES };
