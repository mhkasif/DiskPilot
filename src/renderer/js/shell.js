// App shell: sidebar (locations, tools, scan summary), onboarding quick-starts, window niceties.
// Everything here drives existing behaviour through the same entry points the toolbar uses.
import { S } from './state.js';
import { el } from './elements.js';
import { fmt, fmtN } from './format.js';
import { triggerScan } from './scan.js';
import { browseScan } from './toolbar.js';
import { flashStatus } from './statusBar.js';
import { escapeHtml } from './escape.js';

const $ = (id) => document.getElementById(id);

const ICON = {
  home: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 9 10 3.5 16.5 9"/><path d="M5 7.8V16h3.6v-4.2h2.8V16H15V7.8"/></svg>',
  desktop: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.75" y="3.75" width="14.5" height="10" rx="1.6"/><path d="M7.5 16.5h5M10 13.75v2.75"/></svg>',
  documents: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 2.75h6l3.5 3.5v10a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1v-12.5a1 1 0 0 1 1-1z"/><path d="M11.5 2.75v3.5H15M7.5 10.5h5M7.5 13.5h3.5"/></svg>',
  downloads: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.25"/><path d="M10 6v7.5M7 10.5l3 3 3-3"/></svg>',
  drive: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.75" y="5.25" width="14.5" height="9.5" rx="2.2"/><path d="M2.75 10.5h14.5"/><circle cx="14" cy="12.6" r=".7" fill="currentColor" stroke="none"/></svg>',
  external: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 6.2 5.6 3.6a1.6 1.6 0 0 1 1.4-.85h6a1.6 1.6 0 0 1 1.4.85l1.4 2.6"/><rect x="2.75" y="6.25" width="14.5" height="8.5" rx="2.2"/><path d="M5.75 10.5h4"/><circle cx="14" cy="10.5" r=".7" fill="currentColor" stroke="none"/></svg>',
};

let _locations = [];   // [{ path, name, icon, kind }]
let _activeTool = null;

export async function setupShell() {
  const platform = window.dt.platform;
  document.body.classList.add(platform);
  if (platform === 'darwin') document.body.classList.add('vibrant');
  if (platform !== 'darwin') {
    for (const k of document.querySelectorAll('.onb-mod')) k.textContent = 'Ctrl';
    el.btnShowFinder.title = 'Show the selected item in Explorer';
    el.btnScan.title = 'Scan the folder in the path bar (Ctrl+O)';
    el.btnDelete.title = 'Delete selected items (Del)';
  }

  setupResizeFlag();
  await buildLocations();
  setupTools();
  setupOnboarding();
  watchState();
}

// ── Charts redraw on every resize frame; entrance motion is paused meanwhile ──
function setupResizeFlag() {
  let t = null;
  window.addEventListener('resize', () => {
    document.body.classList.add('is-resizing');
    clearTimeout(t);
    t = setTimeout(() => document.body.classList.remove('is-resizing'), 180);
  });
}

// ── Locations ────────────────────────────────────────────────────────────────
async function buildLocations() {
  const home = await window.dt.getHomeDir();
  const sep = home.includes('\\') ? '\\' : '/';
  const join = (a, b) => (a.endsWith(sep) ? a + b : a + sep + b);
  const base = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;

  const list = [{ path: home, name: base(home), icon: 'home', kind: 'Home folder' }];
  for (const [dir, icon] of [['Desktop', 'desktop'], ['Documents', 'documents'], ['Downloads', 'downloads']]) {
    const p = join(home, dir);
    try { if (await window.dt.exists(p)) list.push({ path: p, name: dir, icon, kind: dir }); } catch (_) {}
  }
  let drives = [];
  try { drives = await window.dt.getDrives(); } catch (_) {}
  drives.forEach((d, i) => {
    const name = d === '/' ? 'Computer' : (/^[A-Z]:\\$/.test(d) ? `Local Disk (${d.slice(0, 2)})` : base(d));
    list.push({ path: d, name, icon: i === 0 ? 'drive' : 'external', kind: 'Volume' });
  });
  _locations = list;

  const nav = $('nav-locations');
  nav.innerHTML = '';
  list.forEach((loc, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'nav-item';
    b.dataset.path = loc.path;
    b.title = loc.path;
    b.style.setProperty('--i', i);
    b.innerHTML = `<span class="nav-icon">${ICON[loc.icon]}</span><span class="nav-label">${escapeHtml(loc.name)}</span>`;
    b.addEventListener('click', () => scanLocation(loc.path));
    nav.appendChild(b);
  });

  $('nav-choose').addEventListener('click', () => browseScan());
}

function scanLocation(p) {
  if (el.btnScan.disabled) { flashStatus('A scan is already running'); return; }
  el.pathInput.value = p;
  triggerScan(p);
}

// ── Tools ───────────────────────────────────────────────────────────────────
function setupTools() {
  for (const item of document.querySelectorAll('[data-nav-tool]')) {
    item.addEventListener('click', () => {
      if (el.btnTools.disabled) {
        flashStatus('Scan a location first — tools work on the scanned folder');
        item.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(3px)' }, { transform: 'translateX(0)' }],
                     { duration: 260, easing: 'ease-in-out' });
        return;
      }
      const target = el.toolsMenu.querySelector(`[data-tool="${item.dataset.navTool}"]`);
      if (!target) return;
      target.click();
      _activeTool = item.dataset.navTool;
      syncActive();
    });
  }
}

// ── Onboarding ──────────────────────────────────────────────────────────────
function setupOnboarding() {
  $('onb-browse-btn')?.addEventListener('click', () => browseScan());

  const wrap = $('onb-places');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (const loc of _locations.slice(0, 5)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'onb-place';
    b.innerHTML =
      `<span class="onb-place-icon" style="color:var(--accent)">${ICON[loc.icon]}</span>` +
      `<span class="onb-place-text"><span class="onb-place-name">${escapeHtml(loc.name)}</span>` +
      `<span class="onb-place-path">${escapeHtml(loc.path)}</span></span>`;
    b.addEventListener('click', () => scanLocation(loc.path));
    wrap.appendChild(b);
  }
}

// ── Keep the sidebar in step with the app's state ───────────────────────────
function watchState() {
  const mo = new MutationObserver(() => syncActive());
  mo.observe(el.sbStatus, { childList: true, characterData: true, subtree: true });
  mo.observe(el.featurePanel, { attributes: true, attributeFilter: ['style'] });
  mo.observe(el.btnTools, { attributes: true, attributeFilter: ['disabled'] });
  syncActive();
}

function syncActive() {
  const panelOpen = el.featurePanel.style.display === 'flex';
  if (!panelOpen) _activeTool = null;

  for (const b of document.querySelectorAll('#nav-locations .nav-item')) {
    const isRoot = b.dataset.path === S.rootPath;
    b.classList.toggle('active', isRoot && !panelOpen);
    const live = b.querySelector('.nav-live');
    if (isRoot && S.scanning && !live) b.insertAdjacentHTML('beforeend', '<span class="nav-live"></span>');
    else if ((!isRoot || !S.scanning) && live) live.remove();
  }
  for (const b of document.querySelectorAll('[data-nav-tool]')) {
    b.classList.toggle('active', b.dataset.navTool === _activeTool && panelOpen);
    b.classList.toggle('is-idle', el.btnTools.disabled);
  }
  renderScanCard();
}

// ── Sidebar card: the scanned folder in one glance ──────────────────────────
let _cardFor = null;
function renderScanCard() {
  const card = $('scan-card');
  const t = S.tree;
  if (!t || S.scanning) { card.hidden = true; _cardFor = null; return; }
  if (_cardFor === t) return;   // same result: keep the bar (and its animation) as is
  _cardFor = t;

  const kids = (t.children || []).filter(n => n.size > 0).sort((a, b) => b.size - a.size);
  const total = t.size || 1;
  const top = kids.slice(0, 3);
  const rest = Math.max(0, total - top.reduce((s, n) => s + n.size, 0));
  const colors = ['var(--d1)', 'var(--d2)', 'var(--d3)', 'var(--d4)'];

  $('scan-card-name').textContent = t.name || t.path;
  $('scan-card-name').title = t.path;
  $('scan-card-size').textContent = fmt(t.size);

  const bar = $('scan-card-bar');
  bar.innerHTML = '';
  [...top.map(n => n.size), rest].forEach((sz, i) => {
    if (sz <= 0) return;
    const seg = document.createElement('i');
    seg.style.flex = `${sz / total} 0 0`;
    seg.style.background = colors[i];
    seg.style.setProperty('--i', i);
    bar.appendChild(seg);
  });

  const meta = $('scan-card-meta');
  meta.innerHTML = top.map((n, i) =>
    `<div class="leg"><i style="background:${colors[i]}"></i><span>${escapeHtml(n.name)}</span><b>${escapeHtml(fmt(n.size))}</b></div>`
  ).join('') + `<div class="leg" style="margin-top:2px"><span style="color:var(--text3)">${escapeHtml(fmtN(t.files))} files · ${escapeHtml(fmtN(t.folders))} folders</span></div>`;

  card.hidden = false;
  // restart the entrance animation for a fresh result
  card.style.animation = 'none'; void card.offsetWidth; card.style.animation = '';
}
