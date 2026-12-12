import { S, findNode } from './state.js';
import { el } from './elements.js';
import { rebuildRows, VS } from './tree.js';
import { updateStatusBar, flashStatus } from './statusBar.js';
import { countIncomplete, scanDoneStatus } from './partial.js';

// ── Delete progress overlay ──────────────────────────────────────────────
const delOverlay = () => document.getElementById('delete-overlay');

function showDeleteOverlay(total) {
  const overlay = delOverlay();
  if (!overlay) return;
  const title   = document.getElementById('delete-title');
  const detail  = document.getElementById('delete-detail');
  const bar     = document.getElementById('delete-progress-bar');
  const percent = document.getElementById('delete-percent');
  const spinner = document.getElementById('delete-spinner');
  if (title)   title.textContent   = total === 1 ? 'Deleting 1 item…' : `Deleting ${total} items…`;
  if (detail)  detail.textContent  = 'Preparing…';
  if (bar)     bar.style.width     = '0%';
  if (percent) percent.textContent = `0 / ${total}`;
  if (spinner) spinner.classList.remove('done');
  overlay.style.display = 'flex';
}

function hideDeleteOverlay() {
  const overlay = delOverlay();
  if (overlay) overlay.style.display = 'none';
}

// Register the progress + cancel listeners once
export function setupDeleteProgress() {
  window.dt.onDeleteProgress?.((d) => {
    const overlay = delOverlay();
    if (!overlay) return;
    const total = d.total || 1;
    if (d.current < total && overlay.style.display === 'none') {
      showDeleteOverlay(total);
    }
    const detail  = document.getElementById('delete-detail');
    const bar     = document.getElementById('delete-progress-bar');
    const percent = document.getElementById('delete-percent');
    const pct     = Math.min(100, Math.round((d.current / total) * 100));
    if (bar)     bar.style.width     = pct + '%';
    if (percent) percent.textContent = `${d.current} / ${total}`;
    if (detail)  detail.textContent  = d.path || `${d.deleted} deleted${d.failed ? `, ${d.failed} failed` : ''}`;
  });

  const cancelBtn = document.getElementById('delete-cancel-btn');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      cancelBtn.disabled = true;
      const detail = document.getElementById('delete-detail');
      if (detail) detail.textContent = 'Cancelling…';
      window.dt.cancelDelete?.();
    });
  }
}

// Called after a delete changed the tree, so a chart view can redraw (set by app.js).
let _afterDelete = null;
export function onAfterDelete(fn) { _afterDelete = fn; }

export async function deleteSelected() {
  return deletePaths([...S.selectedSet]);
}

// Delete exactly `paths`. The tree selection is cleared when it was what got deleted; a delete
// from a chart (paths given) only drops the deleted paths from it.
export async function deletePaths(paths, { fromSelection = sameAsSelection(paths) } = {}) {
  if (!paths.length) return;

  // ── Show loading state ──────────────────────────────────────────────────
  el.btnDelete.disabled = true;
  el.btnDelete.classList.add('deleting');
  flashStatus('Deleting…');

  const cancelBtn = document.getElementById('delete-cancel-btn');
  if (cancelBtn) cancelBtn.disabled = false;

  let lastError = null;
  let res;
  try {
    // only a partial tree can hold incomplete folders; skip the walk otherwise
    const incompleteCount = S.partial ? countIncomplete(paths, findNode) : 0;
    res = await window.dt.deleteItems(paths, { incompleteCount });
  } finally {
    hideDeleteOverlay();
  }

  if (res.cancelled && !(res.deletedPaths || []).length) {
    el.btnDelete.classList.remove('deleting');
    el.btnDelete.disabled = false;
    flashStatus('Delete cancelled.');
    return;
  }
  for (const p of res.deletedPaths || []) removeFromTree(p);
  if (res.errors?.length) lastError = res.errors.map(e => e.error).join('; ');
  const deletedCount = (res.deletedPaths || []).length;

  // ── Clear selection & refresh list ──────────────────────────────────────
  el.btnDelete.classList.remove('deleting');
  if (fromSelection) {
    S.selectedSet.clear();
    S.selected = null;
    S.anchor   = null;
  } else {
    for (const p of res.deletedPaths || []) dropFromSelection(p);
  }
  el.btnDelete.disabled     = !S.selectedSet.size;
  el.btnShowFinder.disabled = !S.selected;
  if (!S.selected) el.sbPath.textContent = '';

  rebuildRows();
  VS.update();
  if (deletedCount > 0) _afterDelete?.();

  // ── Status feedback ────────────────────────────────────────────────────
  if (lastError) {
    flashStatus('Delete failed: ' + lastError, true);
  } else if (res.cancelled && deletedCount > 0) {
    const label = deletedCount === 1 ? '1 item' : `${deletedCount} items`;
    flashStatus(`Cancelled — ${label} deleted`);
  } else if (deletedCount > 0) {
    const label = deletedCount === 1 ? '1 item' : `${deletedCount} items`;
    flashStatus(`${label} deleted ✓`);
  }
  if (S.tree) updateStatusBar(scanDoneStatus(S.partial), S.rootPath, S.tree.size, S.tree.files, S.tree.folders);
}

function sameAsSelection(paths) {
  return paths.length === S.selectedSet.size && paths.every(p => S.selectedSet.has(p));
}

// A deleted path also takes any selected items inside it.
function dropFromSelection(p) {
  const inside = q => q === p || q.startsWith(p + '/') || q.startsWith(p + '\\');
  for (const q of [...S.selectedSet]) if (inside(q)) S.selectedSet.delete(q);
  if (S.selected && inside(S.selected)) S.selected = null;
  if (S.anchor && inside(S.anchor)) S.anchor = null;
}

// Removes the node at `p` and takes its size and counts off every folder above it,
// up to the scan root, so totals and charts stay right.
export function removeFromTree(p, node = S.tree) {
  return _remove(p, node) !== null;
}

function _remove(p, node) {
  if (!node || !node.children) return null;
  const idx = node.children.findIndex(c => c.path === p);
  let rm = null;
  if (idx !== -1) {
    rm = node.children[idx];
    node.children.splice(idx, 1);
  } else {
    for (const c of node.children) if ((rm = _remove(p, c))) break;
    if (!rm) return null;
  }
  node.size      -= rm.size || 0;
  node.allocated -= rm.allocated || 0;
  node.files     -= rm.files ?? (rm.isDir ? 0 : 1);
  if (rm.isDir) node.folders -= 1 + (rm.folders || 0);
  return rm;
}
