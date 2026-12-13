import { el } from './elements.js';

export function setupTooltip() {
  el.treeScroll.addEventListener('mouseover', e => {
    const row = e.target.closest('.tree-row');
    if (!row) { el.tooltip.style.display = 'none'; return; }
    el.tooltip.classList.remove('tooltip-rich');
    el.tooltip.textContent   = row.dataset.path || '';
    el.tooltip.style.display = 'block';
  });
  el.treeScroll.addEventListener('mousemove', e => {
    el.tooltip.style.left = (e.clientX + 14) + 'px';
    el.tooltip.style.top  = (e.clientY + 18) + 'px';
  });
  el.treeScroll.addEventListener('mouseleave', () => {
    el.tooltip.style.display = 'none';
  });
}

// ── Rich hover card for chart items (treemap tiles) ──────────────────────────
// Shows the full name, which a tile shortens to fit, plus size, share and path.
// Long names and paths wrap instead of being cut.
export function showItemTip(e, { name, meta, path }) {
  const t = el.tooltip;
  t.classList.add('tooltip-rich');
  t.textContent = '';
  const n = document.createElement('div'); n.className = 'tt-name'; n.textContent = name; t.appendChild(n);
  if (meta) { const m = document.createElement('div'); m.className = 'tt-meta'; m.textContent = meta; t.appendChild(m); }
  if (path) { const p = document.createElement('div'); p.className = 'tt-path'; p.textContent = path; t.appendChild(p); }
  t.style.display = 'block';
  moveItemTip(e);
}

export function moveItemTip(e) {
  const t = el.tooltip;
  if (t.style.display === 'none') return;
  const w = t.offsetWidth, h = t.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
  let x = e.clientX + 14, y = e.clientY + 18;
  if (x + w > vw - 8) x = Math.max(8, e.clientX - 14 - w);
  if (y + h > vh - 8) y = Math.max(8, e.clientY - 12 - h);
  t.style.left = Math.round(x) + 'px';
  t.style.top  = Math.round(y) + 'px';
}

export function hideItemTip() {
  el.tooltip.style.display = 'none';
  el.tooltip.classList.remove('tooltip-rich');
}
