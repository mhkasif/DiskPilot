import { S } from './state.js';
import { el } from './elements.js';
import { updateStatusBar } from './statusBar.js';
import { rebuildRows, VS } from './tree.js';
import { startScanView } from './chartNav.js';
import { rebuildTree, countNodes } from './treeTransfer.js';
import { PARTIAL_BANNER_TEXT, scanDoneStatus } from './partial.js';
import { progressView } from './progress.js';
import { shouldGoLive, liveViewPath } from './liveView.js';
import { renderLive, resetLive, initTreemap } from './treemap.js';

export const STOP_NOTICE_MS = 3000;
export const STOPPING_TEXT  = 'Stopping…';
export const STOP_SLOW_TEXT = 'Still stopping — one folder takes long to list';
export const POLL_GAP_MS    = 330;
export const VIEW_BUSY_TITLE = 'Available when the scan is done';

const _viewTitles = new Map(); // view button -> its own title while the busy title is shown

let _stopTimer = null;
let _liveShown = false; // the live treemap is on screen for the running scan
let _loadingId = null; // scanId whose finished result is being pulled (Cancel is ignored then)

function _clearStopTimer() {
  if (_stopTimer !== null) { clearTimeout(_stopTimer); _stopTimer = null; }
}

// ── State visibility ──────────────────────────────────────────────────────────
export function showState(s) {
  el.stateOnboarding.style.display = s === 'onboarding' ? 'flex'    : 'none';
  el.stateEmpty.style.display      = s === 'empty'      ? 'flex'    : 'none';
  el.scanHeader.style.display      = (s === 'scanning' || s === 'live') ? 'flex' : 'none';
  el.stateScanning.style.display   = s === 'scanning'   ? 'flex'    : 'none';
  el.treeWrap.style.display        = s === 'tree'       ? 'flex'    : 'none';
  el.chartWrap.style.display       = (s === 'chart' || s === 'live') ? 'flex' : 'none';
  el.chartWrap.classList.toggle('is-live', s === 'live');
  if (el.featurePanel) el.featurePanel.style.display = s === 'panel' ? 'flex' : 'none';
  el.gridHeader.style.visibility   = s === 'tree'       ? 'visible' : 'hidden';
  if (el.filterBar) el.filterBar.classList.toggle('hidden', s !== 'tree' || !S.tree);
  const showBanner = !!S.partial && !!S.tree && (s === 'tree' || s === 'chart' || s === 'panel');
  if (el.partialBanner) {
    el.partialBanner.classList.toggle('hidden', !showBanner);
    if (showBanner) el.partialBanner.textContent = PARTIAL_BANNER_TEXT;
  }
  // Track current view in state
  if (s === 'tree' || s === 'panel') S.currentView = s;
  // Sync view-toggle active state
  const hasTree = !!S.tree; // false while live: S.tree stays null until the final tree
  el.btnViewTree    .classList.toggle('view-active', s === 'tree');
  el.btnViewTreemap .classList.toggle('view-active', s === 'chart' && S.currentView === 'treemap');
  el.btnViewBarchart.classList.toggle('view-active', s === 'chart' && S.currentView === 'barchart');
  el.btnViewPiechart.classList.toggle('view-active', s === 'chart' && S.currentView === 'piechart');
  el.btnViewTree    .disabled = !hasTree;
  el.btnViewTreemap .disabled = !hasTree;
  el.btnViewBarchart.disabled = !hasTree;
  el.btnViewPiechart.disabled = !hasTree;
  if (el.btnTools) el.btnTools.disabled = !hasTree && s !== 'panel';

  if (s === 'chart' || s === 'tree') {
    window.dt.trackEvent('view_change', { view: s === 'chart' ? S.currentView : 'tree' });
  }
}

// ── Scan ──────────────────────────────────────────────────────────────────────
export async function triggerScan(dirPath) {
  // Trailing slashes go, but the filesystem root "/" stays "/".
  const p = (dirPath || el.pathInput.value.trim()).replace(/(.)\/+$/, '$1');
  if (!p) { flashInput(); return; }

  el.scanNotice.textContent = '';
  _clearStopTimer();
  S.partial  = false;
  S.stopping = false;
  el.btnCancelScan.disabled = false;
  el.btnStop.disabled = false;

  startScanView(p);   // chart folder: kept for a rescan of the same root, reset for a new root
  S.rootPath = p;
  S.selected = null;
  S.selectedSet.clear();
  S.anchor   = null;
  S.expanded.clear();
  S.tree     = null;
  S.scanning = true;
  S.scanStart = Date.now();
  S.scanId   = `scan-${Date.now()}`; // set NOW so cancel works immediately

  sessionStorage.setItem('dt-lastPath', p);
  el.pathInput.value = p;

  endLive();   // nothing of an earlier scan's live view may carry over
  showState('scanning');
  el.scanHeadline.textContent    = 'Scanning…';
  el.scanCurrentPath.textContent = p;
  el.scanCurrentSize.textContent = '';
  el.scanProgressBar.style.width = '';
  el.scanProgressBar.classList.toggle('indeterminate', true);

  setToolbarBusy(true);
  updateStatusBar('Scanning…', p);

  const myScanId = S.scanId;
  let result;
  const poll = createPoll(myScanId);
  try {
    const pending = window.dt.scan(p, myScanId);
    pollLoop(poll).catch(() => {}); // not awaited; stopped as soon as the scan call answers
    result = await pending;
  } catch (err) {
    poll.stop();
    if (S.scanId !== myScanId) return; // superseded: the newer scan owns the view
    _clearStopTimer();
    S.stopping = false;
    S.scanning = false;
    S.scanId   = null;
    setToolbarBusy(false);
    updateStatusBar(`Error: ${err.message || 'Unknown'}`);
    showState(S.tree ? 'tree' : 'empty');
    return;
  }

  poll.stop();
  window.dt.trackEvent('scan_start', { path: p });

  if (S.scanId !== myScanId) {
    // superseded (or cancelled) while the main process was scanning
    if (result.ok) window.dt.releaseScan(result.scanId);
    return;
  }

  if (!result.ok) {
    _clearStopTimer();
    S.stopping = false;
    S.scanning = false;
    S.scanId   = null;
    setToolbarBusy(false);
    updateStatusBar(result.cancelled ? 'Scan cancelled.' : `Error: ${result.error || 'Unknown'}`);
    showState(S.tree ? 'tree' : 'empty');
    return;
  }

  _clearStopTimer();
  el.scanNotice.textContent = '';
  el.scanProgressBar.style.width = '100%'; // the result is in; only now is it 100 %
  el.scanProgressBar.classList.toggle('indeterminate', false);
  S.stopping = false;
  setToolbarBusy(true);
  _loadingId = myScanId;

  // The tree arrives in bounded chunks (one huge IPC message would crash the app).
  // Stay in "scanning" state (cancel still works) until every chunk is in.
  const stale = () => !S.scanning || S.scanId !== myScanId; // cancelled or superseded meanwhile
  let tree;
  try {
    const chunks = [];
    for (let i = 0; i < result.chunkCount; i++) {
      const msg = `Loading results… ${i}/${result.chunkCount}`;
      el.scanHeadline.textContent = msg;
      updateStatusBar(msg, p);
      const part = await window.dt.scanChunk(result.scanId, i);
      if (stale()) return;
      if (!part.ok) throw new Error(part.error || 'Unknown');
      chunks.push(part);
    }
    tree = rebuildTree(chunks);
    if (!tree || countNodes(tree) !== result.nodeCount) throw new Error('Scan result is incomplete');
  } catch (err) {
    if (!stale()) {
      S.scanning = false;
      S.scanId   = null;
      setToolbarBusy(false);
      updateStatusBar(`Error: ${err.message || 'Unknown'}`);
      showState(S.tree ? 'tree' : 'empty');
    }
    return;
  } finally {
    window.dt.releaseScan(result.scanId); // free the main-process copy in every case
    if (_loadingId === myScanId) _loadingId = null;
  }

  S.scanning = false;
  S.scanId   = null;
  setToolbarBusy(false);

  S.tree   = tree;
  S.partial = result.partial === true;
  S.scanId = result.scanId;
  if (S.tree.isDir) S.expanded.add(S.tree.path);

  rebuildRows();
  VS.update();

  // After every scan the landing view is the list. The charts keep their folder for when they are
  // opened: a scan whose live root was a single child opens there; the last snapshot knows it even
  // when the live view never opened.
  const vp = liveViewPath({ snapshotLiveRoot: S.liveTree && S.liveTree.liveRoot, tree: S.tree, partial: !!S.partial, rootPath: S.rootPath });
  if (vp) S.viewPath = vp;
  endLive();
  el.treemapContainer.innerHTML = '';   // drop the live drawing; the charts draw fresh when opened
  initTreemap();
  showState('tree');

  const elapsed = ((Date.now() - S.scanStart) / 1000).toFixed(1);
  updateStatusBar(scanDoneStatus(S.partial), p, S.tree.size, S.tree.files, S.tree.folders, elapsed);

  window.dt.trackEvent('scan_complete', {
    path: p,
    size: S.tree.size,
    files: S.tree.files,
    elapsed_seconds: elapsed
  });
}

export function cancelScan() {
  if (!S.scanning || !S.scanId || S.stopping) return;
  if (_loadingId === S.scanId) return; // the result is complete; let it open
  S.stopping = true;
  window.dt.cancelScan(S.scanId);
  el.btnCancelScan.disabled = true;
  el.btnStop.disabled = true;
  el.scanHeadline.textContent = STOPPING_TEXT;
  el.scanNotice.textContent = '';
  updateStatusBar(STOPPING_TEXT, S.rootPath);
  setToolbarBusy(true);
  const id = S.scanId;
  _stopTimer = setTimeout(() => {
    if (S.stopping && S.scanId === id) el.scanNotice.textContent = STOP_SLOW_TEXT;
  }, STOP_NOTICE_MS);
}

export function setToolbarBusy(busy) {
  el.btnScan.disabled          = busy && !S.stopping;
  el.btnRefresh.disabled       = (busy && !S.stopping) || !S.rootPath;
  el.btnStop.style.display     = busy ? 'inline-flex' : 'none';
  el.btnExpandAll.disabled     = busy || !S.tree;
  el.btnCollapseAll.disabled   = busy || !S.tree;
  el.btnDelete.disabled        = busy || !S.selectedSet.size;
  el.btnShowFinder.disabled    = busy || !S.selected;
  el.btnViewTree    .disabled = busy || !S.tree;
  el.btnViewTreemap .disabled = busy || !S.tree;
  el.btnViewBarchart.disabled = busy || !S.tree;
  el.btnViewPiechart.disabled = busy || !S.tree;
  // While busy the view buttons explain why they are off; the original titles come back afterwards.
  for (const b of [el.btnViewTree, el.btnViewTreemap, el.btnViewBarchart, el.btnViewPiechart]) {
    if (busy) {
      if (!_viewTitles.has(b)) _viewTitles.set(b, b.title || b.dataset.hintTitle || '');
      b.title = VIEW_BUSY_TITLE;
    } else if (_viewTitles.has(b)) {
      b.title = _viewTitles.get(b);
      _viewTitles.delete(b);
    }
  }
}

// ── Progress polling ──────────────────────────────────────────────────────────
// The main process only keeps counters; the renderer pulls them every POLL_GAP_MS and turns them
// into bar and label with the pure progressView.
export function createPoll(scanId) {
  const poll = {
    scanId, lastSeq: 0, prev: null, stopped: false, timer: null, wake: null,
    stop() {
      poll.stopped = true;
      clearTimeout(poll.timer);
      if (typeof poll.wake === 'function') poll.wake();
    },
  };
  return poll;
}

export function applySnapshot(poll, reply, now = Date.now()) {
  if (poll.stopped || S.stopping) return false;
  if (!reply || reply.done || reply.stale || typeof reply.seq !== 'number') return false;
  if (reply.seq < poll.lastSeq) return false;
  if (S.scanId !== poll.scanId || !S.scanning) return false;
  poll.lastSeq = reply.seq;
  const view = progressView({
    elapsedMs: now - S.scanStart, items: reply.items, bytes: reply.bytes,
    count: reply.count, estimate: reply.estimate, prev: poll.prev,
  });
  poll.prev = view;
  el.scanProgressBar.style.width = view.pct == null ? '' : view.pct + '%';
  el.scanProgressBar.classList.toggle('indeterminate', view.pct == null);
  el.scanCurrentSize.textContent = view.label;
  el.scanCurrentPath.textContent = reply.currentPath;
  updateStatusBar('Scanning… ' + view.label, reply.currentPath);
  // A drawing error must not stop bar and label for the rest of the scan: pollLoop does not catch here.
  try { showLive(reply, now); } catch (err) { console.error('Live view update failed:', err); }
  return true;
}

// ── Live treemap ──────────────────────────────────────────────────────────────
// Called only for a reply that applySnapshot accepted. The live view starts once, after the delay, with
// something to draw, and is then updated in place by every later reply.
function showLive(reply, now) {
  if (!Array.isArray(reply.children)) return;
  S.liveTree = reply;
  if (shouldGoLive({ elapsedMs: now - S.scanStart, children: reply.children, live: _liveShown })) {
    showState('live');
    _liveShown = true;
  }
  if (_liveShown) renderLive(reply);
}

// Forgets the live view of the scan before: at the start of a scan and when a finished result takes over.
function endLive() {
  S.liveTree = null;
  _liveShown = false;
  resetLive();
}

const defaultDeps = {
  sleep: (ms, poll) => new Promise((r) => { poll.wake = r; poll.timer = setTimeout(r, ms); }),
};

export async function pollLoop(poll, deps = defaultDeps) {
  const live = () => !poll.stopped && S.scanning && S.scanId === poll.scanId;
  let seq = 0;
  while (live()) {
    await deps.sleep(POLL_GAP_MS, poll);
    if (!live()) break;
    let reply = null;
    try { reply = await window.dt.scanSnapshot(poll.scanId, ++seq); } catch (_) {}
    applySnapshot(poll, reply);
    if (reply && (reply.done || reply.stale)) break;
  }
}

function flashInput() {
  el.pathInput.style.background = 'rgba(239,68,68,.12)';
  setTimeout(() => { el.pathInput.style.background = ''; }, 500);
}
