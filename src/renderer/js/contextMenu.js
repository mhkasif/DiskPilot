import { S, findNode } from './state.js';
import { el } from './elements.js';
import { selectPath } from './tree.js';
import { deleteSelected, deletePaths } from './fileops.js';
import { flashStatus } from './statusBar.js';

// Node the open menu acts on when it was opened from a chart (opts.target); null for the tree menu.
let _target = null;

// opts.hideDelete hides the Delete item (and its separator); every call sets the state, so a
// later menu without it gets Delete back.
export function showCtx(e, node, opts = {}) {
  e.preventDefault(); e.stopPropagation();
  for (const n of el.ctxMenu.querySelectorAll('[data-hide-in-chart]')) {
    n.style.display = opts.hideDelete ? 'none' : '';
  }
  _target = opts.target || null;
  if (!_target) {
    // If right-clicking outside the current selection, reset to just this item
    if (!S.selectedSet.has(node.path)) {
      selectPath(node.path);
    } else {
      S.selected = node.path; // promote as primary without clearing set
    }
  }
  el.ctxMenu.style.display = 'block';
  let x = e.clientX, y = e.clientY;
  el.ctxMenu.style.left = x + 'px';
  el.ctxMenu.style.top  = y + 'px';
  const r = el.ctxMenu.getBoundingClientRect();
  if (r.right  > window.innerWidth)  el.ctxMenu.style.left = (x - r.width)  + 'px';
  if (r.bottom > window.innerHeight) el.ctxMenu.style.top  = (y - r.height) + 'px';
}

export function hideCtx() { el.ctxMenu.style.display = 'none'; _target = null; }

export function setupContextMenu() {
  document.addEventListener('click', hideCtx);
  el.ctxMenu.addEventListener('click', async e => {
    const item = e.target.closest('.ctx-item'); if (!item) return;
    const action = item.dataset.action;
    const node   = _target || findNode(S.selected || '');
    const fromChart = !!_target;
    hideCtx();
    if (!node) return;
    switch (action) {
      case 'open'      : window.dt.openItem(node.path); break;
      case 'showInDir' : window.dt.showInDir(node.path); break;
      case 'copyPath'  : window.dt.copyPath(node.path); flashStatus('Path copied to clipboard'); break;
      case 'delete'    : if (fromChart) deletePaths([node.path]); else deleteSelected(); break;
    }
  });
}
