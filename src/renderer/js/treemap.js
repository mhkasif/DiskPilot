import { S } from './state.js';
import { el } from './elements.js';
import { fmt } from './format.js';
import { showItemTip, moveItemTip, hideItemTip } from './tooltip.js';
import { isIncomplete, markLabel } from './partial.js';
import { resolveChain, setViewPath, buildBreadcrumb, chartContextMenu } from './chartNav.js';

// ── State ─────────────────────────────────────────────────────────────────────
let _root   = null;   // node currently displayed (resolved from S.viewPath on every render)
let _pages  = [];     // the folder's pages of entries (see foldPages); [] when the last render drew nothing

// ── Zoom / Pan state ──────────────────────────────────────────────────────────
let _zoom      = { scale: 1, tx: 0, ty: 0 };
let _isPanning = false;
let _panStart  = { x: 0, y: 0, tx: 0, ty: 0 };
let _zoomBtn   = null;  // lazily created reset button

// ── Live view state (a running scan) ──────────────────────────────────────────
let _liveSvg   = null;          // the one svg of the live view, kept across ticks
const _liveCells = new Map();   // entry name (or the 'more' key) -> { g, rect, nameEl, sizeEl, state }
const SVG_NS = 'http://www.w3.org/2000/svg';

const MIN_SCALE = 0.5;
const MAX_SCALE = 12;

// ── Public API ────────────────────────────────────────────────────────────────
export function setupTreemap() {
  new ResizeObserver(() => {
    // The observer fires for a hidden container too: with a final tree, only the treemap view may redraw.
    if (S.tree && S.currentView !== 'treemap') return;
    if (el.chartWrap.style.display !== 'none') {
      _resetZoom(false);
      _render();
      if (S.tree) _buildBreadcrumb();   // the levels may have changed with the size
    }
  }).observe(el.treemapContainer);

  _setupZoom();
}

// Called when the treemap is (re)entered: zoom starts fresh, the folder comes from S.viewPath.
export function initTreemap() {
  S.tmMoreDepth = 0;
  _resetZoom(false);
}

// Drops the live view's references. The next renderLive starts from an empty container.
export function resetLive() {
  _liveSvg = null;
  _liveCells.clear();
}

export function renderTreemap() {
  if (!S.tree) return;
  _render();
  _buildBreadcrumb();
}

// ── Zoom helpers ──────────────────────────────────────────────────────────────
function _resetZoom(render = true) {
  _zoom = { scale: 1, tx: 0, ty: 0 };
  _applyZoom();
  if (render) _render();
}

function _applyZoom() {
  const svg = el.treemapContainer.querySelector('svg');
  if (svg) {
    svg.style.transform       = `translate(${_zoom.tx}px, ${_zoom.ty}px) scale(${_zoom.scale})`;
    svg.style.transformOrigin = '0 0';
  }
  _updateZoomBtn();
}

function _updateZoomBtn() {
  if (!_zoomBtn) return;
  const zoomed = Math.abs(_zoom.scale - 1) > 0.02 || _zoom.tx !== 0 || _zoom.ty !== 0;
  _zoomBtn.style.display = zoomed ? 'flex' : 'none';
  if (zoomed) _zoomBtn.textContent = `${_zoom.scale.toFixed(1)}×  Reset`;
}

function _setupZoom() {
  const c = el.treemapContainer;

  // Mouse wheel zoom – zooms toward cursor position
  c.addEventListener('wheel', e => {
    e.preventDefault();
    hideItemTip();
    const rect     = c.getBoundingClientRect();
    const mx       = e.clientX - rect.left;
    const my       = e.clientY - rect.top;
    const factor   = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const newScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, _zoom.scale * factor));
    _zoom.tx    = mx - (mx - _zoom.tx) * (newScale / _zoom.scale);
    _zoom.ty    = my - (my - _zoom.ty) * (newScale / _zoom.scale);
    _zoom.scale = newScale;
    _applyZoom();
  }, { passive: false });

  // Drag to pan (always available; at 1× it feels like browsing)
  c.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    _isPanning = false; // reset; mousemove will confirm if actual drag
    _panStart  = { x: e.clientX, y: e.clientY, tx: _zoom.tx, ty: _zoom.ty };
  });

  document.addEventListener('mousemove', e => {
    if (!_panStart || e.buttons !== 1) return;
    const dx = e.clientX - _panStart.x;
    const dy = e.clientY - _panStart.y;
    if (!_isPanning && Math.hypot(dx, dy) < 4) return; // ignore tiny jitter
    _isPanning = true;
    _zoom.tx = _panStart.tx + dx;
    _zoom.ty = _panStart.ty + dy;
    el.treemapContainer.style.cursor = 'grabbing';
    _applyZoom();
  });

  document.addEventListener('mouseup', () => {
    if (_isPanning) {
      _isPanning = false;
      el.treemapContainer.style.cursor = '';
    }
    _panStart = null;
  });

  // Double-click empty area to reset zoom
  c.addEventListener('dblclick', e => {
    if (!e.target.closest('.tm-cell')) _resetZoom();
  });
}

// ── Drill-down helpers ────────────────────────────────────────────────────────
function _drillTo(node) {
  _resetZoom(false);
  setViewPath(node.path);
  S.tmMoreDepth = 0;
  renderTreemap();
}

// Shows level `depth` of the current folder (0 = its largest entries; each "N more" tile opens the next one).
function _goToLevel(depth) {
  _resetZoom(false);
  S.tmMoreDepth = depth;
  renderTreemap();
}

// ── Breadcrumb ────────────────────────────────────────────────────────────────
// After the folder chain come the levels of smaller items that were opened, so each one can be left again.
function _buildBreadcrumb() {
  const levels = [];
  for (let d = 1; d <= S.tmMoreDepth && d <= _pages.length - 1; d++) {
    levels.push({ name: `${_pages[d - 1].rest.length.toLocaleString('en-US')} smaller items`, onPick: () => _goToLevel(d) });
  }
  buildBreadcrumb(el.chartBreadcrumb, resolveChain(), _drillTo, levels);
}

// ── Render ────────────────────────────────────────────────────────────────────
// The zoom reset button; created again whenever the container was cleared.
function _mountZoomBtn(container) {
  _zoomBtn = document.createElement('button');
  _zoomBtn.className = 'tm-zoom-reset';
  _zoomBtn.title     = 'Reset zoom  (or double-click map)';
  _zoomBtn.addEventListener('click', () => _resetZoom());
  container.appendChild(_zoomBtn);
  _updateZoomBtn();
}

function _render() {
  // No final tree: only a running scan draws, through the keyed live update.
  if (!S.tree) { if (S.scanning && S.liveTree) renderLive(S.liveTree); return; }
  const container = el.treemapContainer;
  container.innerHTML = '';
  _pages = [];   // nothing is drawn yet (and nothing is, on an early return)
  hideItemTip();   // the hovered tile may be gone without a mouseleave
  resetLive();   // the container no longer holds the live svg
  const chain = resolveChain();
  _root = chain.length ? chain[chain.length - 1] : null;

  _mountZoomBtn(container);   // re-create the zoom reset button (cleared by innerHTML above)

  const { width, height } = container.getBoundingClientRect();
  if (!_root || width < 4 || height < 4) return;

  const children = (_root.children || []).filter(n => Number.isFinite(n.size) && n.size > 0 && n.size <= Number.MAX_SAFE_INTEGER);
  if (!children.length) {
    const msg = document.createElement('div');
    msg.className   = 'tm-empty';
    msg.textContent = 'No items to display';
    container.appendChild(msg);
    return;
  }

  const totalSize = children.reduce((s, n) => s + n.size, 0);

  // Entries too small to draw go into a "more" tile; a level shows the next page of them. A depth that no
  // longer exists (the map got smaller) shows the last level.
  _pages = foldPages(children, width, height);
  const depth = Math.min(Math.max(0, Math.floor(S.tmMoreDepth) || 0), _pages.length - 1);
  S.tmMoreDepth = depth;
  const cells = pageCells(_pages[depth], width, height);

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width',  width);
  svg.setAttribute('height', height);

  // Preserve current zoom across re-renders
  svg.style.transform       = `translate(${_zoom.tx}px, ${_zoom.ty}px) scale(${_zoom.scale})`;
  svg.style.transformOrigin = '0 0';

  // Gradient defs
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  _addGrad(defs, 'tm-g1', '#ff5b3a', '#ff7a52');
  _addGrad(defs, 'tm-g2', '#f5a524', '#f8bb4d');
  _addGrad(defs, 'tm-g3', '#2f6bff', '#4d86ff');
  _addGrad(defs, 'tm-g4', '#c3c9d4', '#d0d5de');
  svg.appendChild(defs);

  for (const cell of cells) {
    const { node, more, x, y, w, h } = cell;
    const bytes = more ? more.bytes : node.size;
    const pct   = (bytes / totalSize) * 100;
    const tier  = pct >= 50 ? 1 : pct >= 20 ? 2 : pct >= 5 ? 3 : 4;

    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    if (more) {
      // Not an entry: no tier colour, no file or folder classes.
      g.classList.add('tm-cell', 'tm-more');
      if (more.incomplete) g.classList.add('is-incomplete');
    } else {
      g.classList.add('tm-cell', `tm-t${tier}`);
      if (!node.isDir) g.classList.add('is-file');
      if (isIncomplete(node)) g.classList.add('is-incomplete');
    }

    const GAP  = 1.5;
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x',      x + GAP);
    rect.setAttribute('y',      y + GAP);
    rect.setAttribute('width',  Math.max(0, w - GAP * 2));
    rect.setAttribute('height', Math.max(0, h - GAP * 2));
    rect.setAttribute('rx', 4);
    if (!more) rect.setAttribute('fill', `url(#tm-g${tier})`);
    g.appendChild(rect);

    const cx = x + w / 2, cy = y + h / 2;
    const showName = w > 52 && h > 26;
    const showSize = w > 60 && h > 46;
    const label = more ? `${more.count.toLocaleString('en-US')} more` : markLabel(node.name, node);

    if (showName) {
      const nameEl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      nameEl.classList.add('tm-name');
      nameEl.setAttribute('x', cx);
      nameEl.setAttribute('y', showSize ? cy - 9 : cy);
      nameEl.textContent = _truncate(label, w, 12.5);
      g.appendChild(nameEl);
    }
    if (showSize) {
      const sizeEl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      sizeEl.classList.add('tm-size');
      sizeEl.setAttribute('x', cx);
      sizeEl.setAttribute('y', cy + 10);
      sizeEl.textContent = fmt(bytes);
      g.appendChild(sizeEl);
    }

    if (more) {
      g.addEventListener('click', e => {
        if (_isPanning || e.detail > 1) return; // not while panning; the second click of a double-click is ignored
        _goToLevel(S.tmMoreDepth + 1);
        e.stopPropagation();
      });
    } else if (node.isDir && node.children && node.children.length) {
      g.addEventListener('click', e => {
        if (_isPanning) return; // suppress click if user was panning
        _drillTo(node);
        e.stopPropagation();
      });
    }

    g.addEventListener('contextmenu', e => {
      _isPanning = false; _panStart = null;   // a right-click is never a pan
      hideItemTip();
      // The more tile is no entry, and the menu has Delete: it gets no menu at all.
      chartContextMenu(e, more ? null : node);
    });

    // Full name on hover: the label on the tile is shortened to fit, or hidden on small tiles.
    const share = `${pct >= 0.1 ? pct.toFixed(1) : '<0.1'}%`;
    const tip = more
      ? { name: label, meta: `${fmt(bytes)} · ${share}`, path: '' }
      : {
        name: label,
        meta: `${fmt(bytes)} · ${share}` +
              (node.isDir && node.files != null ? ` · ${node.files.toLocaleString()} files` : ''),
        path: node.path,
      };
    g.addEventListener('mouseenter', e => { if (!_isPanning) showItemTip(e, tip); });
    g.addEventListener('mousemove',  e => { if (_isPanning) hideItemTip(); else moveItemTip(e); });
    g.addEventListener('mouseleave', hideItemTip);

    svg.appendChild(g);
  }

  container.appendChild(svg);
}

// ── Live layout (pure) ────────────────────────────────────────────────────────
// Tiles of a running scan. Entries without a size yet (pending, or scanning with 0 bytes) all get
// the same nominal area, shrunk together so that they never take more than a quarter of the map;
// sized entries share the rest in proportion to their bytes. Finished entries without bytes are dropped.
// A sized entry whose share would be smaller than LIVE_MIN_AREA is not drawn on its own: its bytes and
// one entry go into the "more" tile (made when the snapshot has none). Not folded, and so possibly thin:
// the "more" tile, the waiting folders (nominal area, shrunk when there are very many) and the folder
// being read. The folder being read (state "scanning") is never folded; when its share is smaller than the
// nominal area of a waiting folder it is drawn with that area, and the other sized entries share the rest.
// 256 = 16 x 16 px: after the 3 px gap a tile of that area in a normal aspect ratio is still a visible block.
export const LIVE_MIN_W = 64, LIVE_MIN_H = 36;
export const LIVE_MIN_AREA = 256;
const LIVE_MORE_KEY = '\u0000more';

export function liveLayout(children, width, height) {
  const recs = [];
  for (const child of children) {
    const unsized = child.state === 'pending' || (child.state === 'scanning' && child.bytes === 0);
    if (!unsized && !(child.bytes > 0)) continue;
    recs.push({ key: child.state === 'more' ? LIVE_MORE_KEY : child.name, child, unsized });
  }
  if (!recs.length) return [];
  const total   = width * height;
  const n       = recs.filter(r => r.unsized).length;
  const sized   = recs.filter(r => !r.unsized);
  const sizedBytes = sized.reduce((t, r) => t + r.child.bytes, 0);
  let unsizedArea = 0, sizedShare = 0;
  if (sized.length) {
    unsizedArea = Math.min(LIVE_MIN_W * LIVE_MIN_H, 0.25 * total / n);
    sizedShare  = total - n * unsizedArea;
  } else {
    unsizedArea = total / n;
  }
  // The folder being read is never drawn smaller than a waiting folder: when its share is below the nominal
  // area it gets that area instead, and the other sized entries share what is left (the total stays the same).
  let raised = sized.filter(r => r.child.state === 'scanning' && (r.child.bytes / sizedBytes) * sizedShare < unsizedArea);
  let restBytes = sizedBytes - raised.reduce((t, r) => t + r.child.bytes, 0);
  let restShare = sizedShare - raised.length * unsizedArea;
  // All sized entries raised means every share was below the nominal area, so restShare is below 0 then:
  // restShare > 0 alone also covers restBytes === 0.
  if (!(restShare > 0)) { raised = []; restBytes = sizedBytes; restShare = sizedShare; }
  const areaOf = r => (r.unsized || raised.includes(r)) ? unsizedArea : (r.child.bytes / restBytes) * restShare;
  let foldedBytes = 0, foldedCount = 0;
  const kept = [];
  for (const r of recs) {
    if (!r.unsized && r.child.state !== 'more' && r.child.state !== 'scanning' && areaOf(r) < LIVE_MIN_AREA) {
      foldedBytes += r.child.bytes;
      foldedCount += 1;
    } else {
      kept.push(r);
    }
  }
  if (foldedCount) {
    const at = kept.findIndex(r => r.key === LIVE_MORE_KEY);
    if (at >= 0) {
      const c = kept[at].child;
      kept[at] = { ...kept[at], child: { ...c, bytes: c.bytes + foldedBytes, count: (c.count || 0) + foldedCount } };
    } else {
      const c = children.find(ch => ch.state === 'more') || { name: '', state: 'more', bytes: 0, count: 0 };
      kept.push({ key: LIVE_MORE_KEY, child: { ...c, bytes: c.bytes + foldedBytes, count: (c.count || 0) + foldedCount }, unsized: false });
    }
  }
  const items = kept
    .map(r => ({ node: r, area: areaOf(r) }))
    .sort((a, b) => b.area - a.area);
  const cells = [];
  _squarify(items, 0, 0, width, height, cells);
  return cells.map(c => ({ key: c.node.key, child: c.node.child, x: c.x, y: c.y, w: c.w, h: c.h, unsized: c.node.unsized }));
}

// ── Live render (keyed update, view only) ─────────────────────────────────────
// Draws the snapshot of a running scan. The svg and one group per entry name are kept between
// ticks; only attributes and labels change. Names reach the DOM through textContent only.
export function renderLive(snapshot) {
  if (S.tree || !snapshot) return;
  try {
    const container = el.treemapContainer;
    if (!_liveSvg) {
      container.innerHTML = '';
      _liveCells.clear();
      _mountZoomBtn(container);
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.style.transform       = `translate(${_zoom.tx}px, ${_zoom.ty}px) scale(${_zoom.scale})`;
      svg.style.transformOrigin = '0 0';
      const defs = document.createElementNS(SVG_NS, 'defs');
      defs.appendChild(_hatchPattern());
      svg.appendChild(defs);
      container.appendChild(svg);
      _liveSvg = svg;
    }
    const { width, height } = container.getBoundingClientRect();
    _liveSvg.setAttribute('width',  width);
    _liveSvg.setAttribute('height', height);

    const cells = (width < 4 || height < 4) ? [] : liveLayout(snapshot.children || [], width, height);
    const seen = new Set();
    for (const c of cells) {
      seen.add(c.key);
      let rec = _liveCells.get(c.key);
      if (!rec) {
        rec = _newLiveCell(c.key);
        _liveCells.set(c.key, rec);
        _liveSvg.appendChild(rec.g);
      }
      _updateLiveCell(rec, c);
    }
    for (const [key, rec] of _liveCells) {
      if (!seen.has(key)) { rec.g.remove(); _liveCells.delete(key); }
    }
    _buildLiveBreadcrumb(snapshot);
  } catch (err) {
    resetLive();   // the next call clears the container and builds everything anew
    throw err;
  }
}

function _hatchPattern() {
  const pat = document.createElementNS(SVG_NS, 'pattern');
  pat.setAttribute('id', 'tm-hatch');
  pat.setAttribute('width', 8);
  pat.setAttribute('height', 8);
  pat.setAttribute('patternUnits', 'userSpaceOnUse');
  pat.setAttribute('patternTransform', 'rotate(45)');
  const base = document.createElementNS(SVG_NS, 'rect');
  base.setAttribute('width', 8); base.setAttribute('height', 8); base.setAttribute('fill', '#cbd5e1');
  const bar = document.createElementNS(SVG_NS, 'rect');
  bar.setAttribute('width', 4); bar.setAttribute('height', 8); bar.setAttribute('fill', '#94a3b8');
  pat.appendChild(base); pat.appendChild(bar);
  return pat;
}

function _newLiveCell(key) {
  const g = document.createElementNS(SVG_NS, 'g');
  g.classList.add('tm-cell', 'tm-live');
  g.dataset.key = key;
  const rect = document.createElementNS(SVG_NS, 'rect');
  rect.setAttribute('rx', 4);
  g.appendChild(rect);
  return { g, rect, nameEl: null, sizeEl: null, state: null };
}

// The drawn rectangle of a live tile: the cell minus a gap on each side. The gap shrinks for a small
// cell so that it keeps at least 1 px in that direction (a cell under 1 px is drawn as it is, with no gap).
const LIVE_GAP = 1.5;
export function liveInset(x, y, w, h) {
  const gx = Math.max(0, Math.min(LIVE_GAP, (w - 1) / 2));
  const gy = Math.max(0, Math.min(LIVE_GAP, (h - 1) / 2));
  return { x: x + gx, y: y + gy, w: w - gx * 2, h: h - gy * 2 };
}

function _updateLiveCell(rec, cell) {
  const { child, x, y, w, h } = cell;
  if (rec.state !== child.state) {
    if (rec.state) rec.g.classList.remove(`tm-live-${rec.state}`);
    rec.g.classList.add(`tm-live-${child.state}`);
    rec.state = child.state;
  }
  const box = liveInset(x, y, w, h);
  rec.rect.setAttribute('x',      box.x);
  rec.rect.setAttribute('y',      box.y);
  rec.rect.setAttribute('width',  box.w);
  rec.rect.setAttribute('height', box.h);
  if (child.state === 'pending') rec.rect.setAttribute('fill', 'url(#tm-hatch)');
  else rec.rect.removeAttribute('fill');

  const cx = x + w / 2, cy = y + h / 2;
  const showName = w > 40 && h > 16;
  const showSize = child.bytes > 0 && child.state !== 'pending' && w > 60 && h > 46;
  const label = child.state === 'more' ? `${child.count} more` : child.name;
  _syncLabel(rec, 'nameEl', 'tm-name', showName, cx, showSize ? cy - 9 : cy, () => _truncate(label, w, 12.5));
  _syncLabel(rec, 'sizeEl', 'tm-size', showSize, cx, cy + 10, () => fmt(child.bytes));
}

// Adds, updates or removes one label of a live tile so that it always matches the current data.
function _syncLabel(rec, field, cls, show, x, y, text) {
  let t = rec[field];
  if (!show) {
    if (t) { t.remove(); rec[field] = null; }
    return;
  }
  if (!t) {
    t = document.createElementNS(SVG_NS, 'text');
    t.classList.add(cls);
    rec.g.appendChild(t);
    rec[field] = t;
  }
  t.setAttribute('x', x);
  t.setAttribute('y', y);
  t.textContent = text();
}

function _buildLiveBreadcrumb(snapshot) {
  // In a path that starts with a slash a backslash is an ordinary name character; other paths may use either separator.
  const node = (p) => {
    const str = String(p);
    return { name: str.split(str.startsWith('/') ? '/' : /[\\/]/).filter(Boolean).pop() || '', path: p };
  };
  const chain = [node(S.rootPath)];
  if (typeof snapshot.liveRoot === 'string' && snapshot.liveRoot !== '' && snapshot.liveRoot !== S.rootPath) chain.push(node(snapshot.liveRoot));
  buildBreadcrumb(el.chartBreadcrumb, chain, () => {});   // view only: the crumbs do nothing
}

// ── Squarify layout (Bruls, Huizing, van Wijk) ────────────────────────────────
// A row runs along the short side of the free rectangle: in a wide rectangle its items are stacked top to
// bottom in a column (isHorizontal true), in a tall one they sit side by side (false).
function _squarify(items, x, y, w, h, result) {
  if (items.length === 0) return;
  if (items.length === 1) {
    result.push({ node: items[0].node, x, y, w, h });
    return;
  }

  let row       = [];
  let remaining = [...items];
  let rx = x, ry = y, rw = w, rh = h;

  while (remaining.length > 0) {
    const isWide = rw >= rh;
    const side   = isWide ? rh : rw;
    const newRow = [...row, remaining[0]];

    if (row.length === 0 || _worst(newRow, side) <= _worst(row, side)) {
      row = newRow;
      remaining.shift();
    } else {
      const rowArea = row.reduce((s, i) => s + i.area, 0);
      if (isWide) {
        const rowW = rw > 0 ? rowArea / rh : 0;
        _layoutRow(row, rx, ry, rowW, rh, true, result);
        rx += rowW; rw -= rowW;
      } else {
        const rowH = rh > 0 ? rowArea / rw : 0;
        _layoutRow(row, rx, ry, rw, rowH, false, result);
        ry += rowH; rh -= rowH;
      }
      row = [];
    }
  }

  if (row.length > 0) {
    const isWide  = rw >= rh;
    const rowArea = row.reduce((s, i) => s + i.area, 0);
    if (isWide) {
      const rowW = rh > 0 ? Math.min(rowArea / rh, rw) : rw;
      _layoutRow(row, rx, ry, rowW, rh, true, result);
    } else {
      const rowH = rw > 0 ? Math.min(rowArea / rw, rh) : rh;
      _layoutRow(row, rx, ry, rw, rowH, false, result);
    }
  }
}

export { _squarify as squarify };

// ── Pages: entries too small to draw go into a "more" tile ────────────────────
// Every final-treemap tile is drawn GAP px smaller on each side, so a cell thinner than a few px shows as
// nothing while its area stays reserved. A cell is fine ("ok") when its short side is at least
// MORE_MIN_SIDE px. A folder's sized entries are split into pages: a page shows the biggest entries
// (a prefix in size order) that fit and one "more" strip for the rest; the rest is the next page, and so on
// until nothing is left. Every page shows at least one entry, so every entry is on some page. A page that
// cannot have a strip (see _stripThickness) shows everything that is left, in the plain layout.
export const MORE_MIN_SIDE = 16;
// The more strip is at least this thick. On a wide map (a strip standing at the end of the long side) its
// thickness is also its text width, so it is raised to the width the whole label needs (_labelWidth).
export const MORE_STRIP_MIN = 56;

// Width in px that `chars` characters need on a tile: the estimate _truncate keeps characters by
// (16 px of padding, 12.5 px text at 0.6 em a character), plus one px against rounding.
const LABEL_FONT = 12.5;
// The strip is sized so the plain tile rules (w > 60 && h > 46, and _truncate) show the whole label and the size.
const _labelWidth = chars => Math.ceil(16 + chars * LABEL_FONT * 0.6) + 1;
// Characters of the longer of the more tile's two lines: "<count> more" and the size.
const _labelChars = (count, bytes) => Math.max(`${count.toLocaleString('en-US')} more`.length, fmt(bytes).length);

const _okCell = c => Math.min(c.w, c.h) >= MORE_MIN_SIDE - 1e-9;

// A map smaller than this keeps the plain layout: there is no room for a strip next to anything.
const _tooSmallToFold = (width, height) =>
  Math.min(width, height) < MORE_STRIP_MIN || Math.max(width, height) < 3 * MORE_STRIP_MIN;

// Cells of `nodes` (size descending, sizes above 0) in the rectangle, areas proportional to the sizes.
function _layoutNodes(nodes, x, y, w, h, layout) {
  const total = nodes.reduce((s, n) => s + n.size, 0);
  const items = nodes.map(n => ({ node: n, area: (n.size / total) * w * h }));
  const cells = [];
  layout(items, x, y, w, h, cells);
  return cells;
}

// The rectangle of the shown entries and the strip of the more tile, for a strip `thick` px thick at the
// end of the long side.
function _split(width, height, thick) {
  return width >= height
    ? { shown: { x: 0, y: 0, w: width - thick, h: height }, strip: { x: width - thick, y: 0, w: thick, h: height } }
    : { shown: { x: 0, y: 0, w: width, h: height - thick }, strip: { x: 0, y: height - thick, w: width, h: thick } };
}

// How thick the strip is for a page of `pageBytes` of which `count` entries with `restBytes` are folded:
// in proportion to the folded bytes (`proportional`) or just the minimum, and never thinner than
// MORE_STRIP_MIN, nor, on a wide map, than the whole label needs. A tall map's strip is as wide as the map,
// so when the map is narrower than the label there is no strip: null.
function _stripThickness(pageBytes, count, restBytes, width, height, proportional) {
  const need = _labelWidth(_labelChars(count, restBytes));
  const wide = width >= height;
  if (!wide && width < need) return null;
  const least = wide ? Math.max(MORE_STRIP_MIN, need) : MORE_STRIP_MIN;
  return proportional ? Math.max(least, (restBytes / pageBytes) * Math.max(width, height)) : least;
}

// Splits `nodes` (sizes finite and above 0) into pages of { shown, rest, thick } for a map of width x height
// px; `thick` is the strip's thickness (pageCells uses it, so a page is laid out as it was measured).
// Page i + 1 holds exactly what page i left over; the last page has nothing left over.
// `layout` is the squarify function (a parameter only so a test can count its calls).
export function foldPages(nodes, width, height, layout = _squarify) {
  const sorted = [...nodes].sort((a, b) => b.size - a.size);   // stable: ties keep the input order
  if (!sorted.length) return [];
  if (_tooSmallToFold(width, height)) return [{ shown: sorted, rest: [] }];

  // One layout call never gets more entries than could each have a MORE_MIN_SIDE square: the rest of the
  // page goes to the more tile without being laid out. That keeps thousands of entries cheap.
  const cap = Math.max(1, Math.floor((width * height) / (MORE_MIN_SIDE * MORE_MIN_SIDE)));
  const pages = [];
  let left = sorted;
  while (left.length) {
    if (left.length <= cap && _layoutNodes(left, 0, 0, width, height, layout).every(_okCell)) {
      pages.push({ shown: left, rest: [] });
      break;
    }
    const pageBytes = left.reduce((s, n) => s + n.size, 0);
    // restBytes[k] = bytes of left[k..]; shownBytes of the first k = pageBytes - restBytes[k].
    const restBytes = new Array(left.length + 1).fill(0);
    for (let i = left.length - 1; i >= 0; i--) restBytes[i] = restBytes[i + 1] + left[i].size;
    // A k (1..cap) whose first k entries all fit beside the strip, found by binary search. The test is not
    // monotone in k, so the k found fits but is not always the largest that does. The strip is proportional
    // to the folded bytes; when that leaves no room for even one entry, it keeps its minimum thickness instead.
    const thickFor = (k, proportional) =>
      _stripThickness(pageBytes, left.length - k, restBytes[k], width, height, proportional);
    const fits = (k, proportional) => {
      const thick = thickFor(k, proportional);
      if (thick === null) return false;
      const r = _split(width, height, thick).shown;
      if (Math.min(r.w, r.h) < MORE_MIN_SIDE) return false;
      return _layoutNodes(left.slice(0, k), r.x, r.y, r.w, r.h, layout).every(_okCell);
    };
    const top = Math.min(cap, left.length - 1);   // k == left.length would leave no more tile: handled above
    let k = 0, thick = 0;
    for (const mode of [true, false]) {
      if (!(top >= 1 && fits(1, mode))) continue;
      let lo = 1, hi = top;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (fits(mid, mode)) lo = mid; else hi = mid - 1;
      }
      k = lo; thick = thickFor(lo, mode);
      break;
    }
    if (!k) {   // no strip leaves room for an entry (or the map is narrower than the label): show it all, plain
      pages.push({ shown: left, rest: [] });
      break;
    }
    pages.push({ shown: left.slice(0, k), rest: left.slice(k), thick });
    left = left.slice(k);
  }
  return pages;
}

// Cells of one page: { node, more, x, y, w, h } for each shown entry, then the more tile ({ node: null,
// more: { count, bytes, incomplete } }) when the page has a rest.
export function pageCells(page, width, height, layout = _squarify) {
  const rest = page.rest;
  if (!rest.length) {
    return _layoutNodes(page.shown, 0, 0, width, height, layout).map(c => ({ ...c, more: null }));
  }
  const restBytes  = rest.reduce((s, n) => s + n.size, 0);
  const { shown, strip } = _split(width, height, page.thick);
  const cells = _layoutNodes(page.shown, shown.x, shown.y, shown.w, shown.h, layout).map(c => ({ ...c, more: null }));
  cells.push({
    node: null,
    more: { count: rest.length, bytes: restBytes, incomplete: rest.some(isIncomplete) },
    ...strip,
  });
  return cells;
}

function _worst(row, side) {
  if (!row.length || side <= 0) return Infinity;
  const total = row.reduce((s, i) => s + i.area, 0);
  const len   = total / side;
  if (len <= 0) return Infinity;
  return row.reduce((w, i) => {
    const s = i.area / len;
    return Math.max(w, Math.max(len / s, s / len));
  }, 0);
}

function _layoutRow(row, x, y, w, h, isHorizontal, result) {
  const rowArea = row.reduce((s, i) => s + i.area, 0);
  let pos = isHorizontal ? y : x;
  for (const item of row) {
    const frac = rowArea > 0 ? item.area / rowArea : 1 / row.length;
    if (isHorizontal) {
      result.push({ node: item.node, x, y: pos, w, h: h * frac });
      pos += h * frac;
    } else {
      result.push({ node: item.node, x: pos, y, w: w * frac, h });
      pos += w * frac;
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function _addGrad(defs, id, c1, c2) {
  const g = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
  g.id = id;
  g.setAttribute('x1', '0'); g.setAttribute('y1', '0');
  g.setAttribute('x2', '1'); g.setAttribute('y2', '1');
  g.setAttribute('gradientUnits', 'objectBoundingBox');
  const s1 = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
  s1.setAttribute('offset', '0%');   s1.setAttribute('stop-color', c1);
  const s2 = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
  s2.setAttribute('offset', '100%'); s2.setAttribute('stop-color', c2);
  g.appendChild(s1); g.appendChild(s2);
  defs.appendChild(g);
}

function _truncate(text, cellW, fontSize) {
  const maxChars = Math.max(3, Math.floor((cellW - 16) / (fontSize * 0.6)));
  return text.length <= maxChars ? text : text.slice(0, maxChars - 1) + '…';
}
