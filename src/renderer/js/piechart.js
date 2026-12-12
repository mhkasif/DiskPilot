import { S } from './state.js';
import { el } from './elements.js';
import { fmt } from './format.js';
import { resolveChain, setViewPath, buildBreadcrumb, chartContextMenu } from './chartNav.js';

// ── State ─────────────────────────────────────────────────────────────────────
let _root = null;   // node currently displayed (resolved from S.viewPath on every render)

const COLORS = [
  ['#ff5b3a', '#ff7a52'],
  ['#f5a524', '#f8bb4d'],
  ['#2f6bff', '#4d86ff'],
  ['#1fb59f', '#3cc9b3'],
  ['#7a5cf0', '#9479f5'],
  ['#e0457b', '#ea6795'],
  ['#2ba6de', '#4fbbe9'],
  ['#8aa93a', '#a1bd55'],
];

// ── Public API ────────────────────────────────────────────────────────────────
export function setupPiechart() {
  new ResizeObserver(() => {
    if (el.chartWrap.style.display !== 'none' && S.currentView === 'piechart' && S.tree) _render();
  }).observe(el.treemapContainer);
}

export function renderPiechart() {
  if (!S.tree) return;
  _render();
  _buildBreadcrumb();
}

// ── Navigation ────────────────────────────────────────────────────────────────
function _drillTo(node) {
  setViewPath(node.path);
  renderPiechart();
}

function _buildBreadcrumb() {
  buildBreadcrumb(el.chartBreadcrumb, resolveChain(), _drillTo);
}

// ── Render ────────────────────────────────────────────────────────────────────
function _render() {
  const container = el.treemapContainer;
  container.innerHTML = '';
  const chain = resolveChain();
  _root = chain.length ? chain[chain.length - 1] : null;
  if (!_root) return;

  const all = (_root.children || []).filter(n => n.size > 0).sort((a, b) => b.size - a.size);
  if (!all.length) {
    const msg = document.createElement('div');
    msg.className   = 'tm-empty';
    msg.textContent = 'No items to display';
    container.appendChild(msg);
    return;
  }

  const MAX_SEGS  = 8;
  const segs      = all.slice(0, MAX_SEGS);
  const otherSize = all.slice(MAX_SEGS).reduce((s, n) => s + n.size, 0);
  if (otherSize > 0) segs.push({ name: 'Other', size: otherSize, isOther: true });

  const total = segs.reduce((s, n) => s + n.size, 0);

  // ── SVG donut ────────────────────────────────────────────────────────────
  const { width, height } = container.getBoundingClientRect();
  const svgSize = Math.max(180, Math.min(width * 0.44, height - 40, 360));
  const cx = svgSize / 2, cy = svgSize / 2;
  const outerR = svgSize * 0.42;
  const innerR = outerR * 0.68;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width',  svgSize);
  svg.setAttribute('height', svgSize);
  svg.style.flexShrink = '0';

  // Gradient defs
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  segs.forEach((seg, i) => {
    const [c1, c2] = seg.isOther ? ['#a3a8b2', '#b8bcc4'] : COLORS[i % COLORS.length];
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
    g.id = `pc-g${i}`;
    g.setAttribute('x1', '0'); g.setAttribute('y1', '0');
    g.setAttribute('x2', '1'); g.setAttribute('y2', '1');
    g.setAttribute('gradientUnits', 'objectBoundingBox');
    const s1 = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s1.setAttribute('offset', '0%');   s1.setAttribute('stop-color', c1);
    const s2 = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s2.setAttribute('offset', '100%'); s2.setAttribute('stop-color', c2);
    g.appendChild(s1); g.appendChild(s2);
    defs.appendChild(g);
  });
  svg.appendChild(defs);

  // Draw sectors
  let startAngle = -Math.PI / 2;
  segs.forEach((seg, i) => {
    const angle    = (seg.size / total) * 2 * Math.PI;
    const endAngle = startAngle + angle;
    const largeArc = angle > Math.PI ? 1 : 0;

    const x1  = cx + outerR * Math.cos(startAngle);
    const y1  = cy + outerR * Math.sin(startAngle);
    const x2  = cx + outerR * Math.cos(endAngle);
    const y2  = cy + outerR * Math.sin(endAngle);
    const xi1 = cx + innerR * Math.cos(endAngle);
    const yi1 = cy + innerR * Math.sin(endAngle);
    const xi2 = cx + innerR * Math.cos(startAngle);
    const yi2 = cy + innerR * Math.sin(startAngle);

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', [
      `M ${x1} ${y1}`,
      `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2}`,
      `L ${xi1} ${yi1}`,
      `A ${innerR} ${innerR} 0 ${largeArc} 0 ${xi2} ${yi2}`,
      'Z',
    ].join(' '));
    path.setAttribute('fill',         `url(#pc-g${i})`);
    path.setAttribute('stroke',       'var(--bg)');
    path.setAttribute('stroke-width', '3');
    path.style.animationDelay = (i * 55) + 'ms';
    path.style.transition = 'opacity .15s, transform .15s';
    path.style.transformOrigin = `${cx}px ${cy}px`;

    const canDrill = !seg.isOther && seg.isDir && seg.children && seg.children.length;
    if (canDrill) {
      path.style.cursor = 'pointer';
      path.addEventListener('mouseenter', () => { path.style.transform = 'scale(1.04)'; });
      path.addEventListener('mouseleave', () => { path.style.transform = ''; });
      path.addEventListener('click', () => _drillTo(seg));
    } else {
      path.addEventListener('mouseenter', () => { path.style.opacity = '0.8'; });
      path.addEventListener('mouseleave', () => { path.style.opacity = '1'; });
    }

    path.addEventListener('contextmenu', e => chartContextMenu(e, seg));

    svg.appendChild(path);
    startAngle = endAngle;
  });

  // Centre labels
  const tLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  tLabel.setAttribute('x', cx); tLabel.setAttribute('y', cy - 4);
  tLabel.classList.add('pc-total');
  tLabel.setAttribute('text-anchor', 'middle');
  tLabel.setAttribute('fill', 'var(--text)');
  tLabel.setAttribute('font-size', '22');
  tLabel.setAttribute('font-weight', '700');
  tLabel.textContent = fmt(_root.size);
  svg.appendChild(tLabel);

  const tSub = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  tSub.setAttribute('x', cx); tSub.setAttribute('y', cy + 18);
  tSub.classList.add('pc-sub');
  tSub.setAttribute('text-anchor', 'middle');
  tSub.setAttribute('fill', 'var(--text3)');
  tSub.setAttribute('font-size', '11');
  tSub.textContent = 'TOTAL';
  svg.appendChild(tSub);

  // ── Legend ────────────────────────────────────────────────────────────────
  const legend = document.createElement('div');
  legend.className = 'pc-legend';

  segs.forEach((seg, i) => {
    const pct      = ((seg.size / total) * 100).toFixed(1);
    const [c1]     = seg.isOther ? ['#a3a8b2'] : COLORS[i % COLORS.length];
    const canDrill = !seg.isOther && seg.isDir && seg.children && seg.children.length;

    const item = document.createElement('div');
    item.className = canDrill ? 'pc-legend-item pc-clickable' : 'pc-legend-item';
    item.style.animationDelay = (i * 40 + 150) + 'ms';
    if (canDrill) item.addEventListener('click', () => _drillTo(seg));
    item.addEventListener('contextmenu', e => chartContextMenu(e, seg));

    const dot = document.createElement('span');
    dot.className = 'pc-dot';
    dot.style.background = c1;

    const name = document.createElement('span');
    name.className   = 'pc-leg-name';
    name.textContent = seg.name || seg.path;

    const size = document.createElement('span');
    size.className   = 'pc-leg-size';
    size.textContent = fmt(seg.size);

    const pctEl = document.createElement('span');
    pctEl.className   = 'pc-leg-pct';
    pctEl.textContent = pct + '%';

    item.appendChild(dot);
    item.appendChild(name);
    item.appendChild(size);
    item.appendChild(pctEl);
    legend.appendChild(item);
  });

  const wrap = document.createElement('div');
  wrap.className = 'pc-wrap';
  wrap.appendChild(svg);
  wrap.appendChild(legend);
  container.appendChild(wrap);
}
