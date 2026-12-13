// Hover hints: one styled tooltip for every control, in place of the native title bubble.
// The text comes from the control's title (moved aside while hovered so the native bubble
// stays away), from data-tip, or from the table of descriptions below.
// Text cut short with an ellipsis (file names, paths, legends…) shows in full in the same hint.

const SHOW_DELAY = 420;   // first hint after resting on a control
const WARM_MS    = 400;   // moving to the next control within this shows its hint at once
const GAP        = 8;

const CONTROLS = 'button, select, [role="button"], [role="switch"], [data-tip]';

const isMac = navigator.platform.toUpperCase().includes('MAC');

// Descriptions for controls that have no title of their own.
const TIPS = [
  ['#nav-choose',                     'Pick any folder or drive to scan'],
  ['[data-nav-tool="junk"]',          'Find caches, build output and logs you can safely clear'],
  ['[data-nav-tool="duplicates"]',    'Find identical files that are wasting space'],
  ['[data-nav-tool="top100"]',        'The 100 biggest files in this scan'],
  ['[data-nav-tool="forgotten"]',     'Large files you haven’t touched in a long time'],
  ['[data-nav-tool="filetypes"]',     'See which kinds of files use the most space'],
  ['[data-nav-tool="snapshots"]',     'Save scans and see how your disk grows over time'],
  ['#onb-scan-btn',                   'Start scanning right away'],
  ['#onb-browse-btn',                 'Pick any folder or drive to scan'],
  ['#btn-start-scan',                 'Pick any folder or drive to scan'],
  ['#btn-cancel-scan',                'Stop this scan'],
  ['.theme-opt[data-theme="auto"]',   () => isMac ? 'Match the macOS appearance' : 'Match the system appearance'],
  ['.theme-opt[data-theme="light"]',  'Always use the light appearance'],
  ['.theme-opt[data-theme="dark"]',   'Always use the dark appearance'],
  ['#settings-units',                 'The unit every size is shown in'],
  ['#settings-expand-depth',          'How many levels Expand All opens'],
  ['#toggle-hidden',                  'Include files and folders whose names start with “.”'],
  ['#update-action-btn',              'Finish the update'],
  ['#delete-cancel-btn',              'Stop deleting; items already removed stay removed'],
  ['#dup-btn-close, #ft-btn-close, #junk-btn-close, #snap-btn-close, #top-btn-close',
                                      'Return to the folder view'],
  ['#junk-btn-cancel',                'Stop looking for junk'],
  ['#dup-btn-cancel',                 'Stop looking for duplicates'],
  ['#junk-btn-clean',                 'Delete the selected items — you’ll choose Trash or permanent'],
  ['#dup-btn-clean',                  'Delete the selected copies — you’ll choose Trash or permanent'],
  ['#dup-smart-select',                'Choose which copy in each group to keep'],
  ['#snap-btn-save',                  'Save this scan so you can compare it later'],
  ['#snap-btn-compare',               'Compare the two selected snapshots'],
  ['.snap-btn-del',                   'Delete this snapshot'],
  ['.onb-place',                      el => `Scan ${el.querySelector('.onb-place-path')?.textContent || 'this location'}`],
];

let tipEl = null;
let current = null;      // control the pointer is over
let shownFor = null;     // control whose hint is on screen
let suppressed = null;   // control that was clicked; no hint until the pointer leaves it
let timer = 0;
let warmUntil = 0;

// The element under the pointer, or one of its close ancestors, whose text is cut short with "…".
// The folder list has its own path tooltip, and inputs show their text by scrolling.
function truncatedAt(node) {
  for (let n = node, i = 0; n && n.nodeType === 1 && i < 4; n = n.parentElement, i++) {
    if (n.matches('input, textarea, select') || n.closest('#tree-scroll')) return null;
    if (getComputedStyle(n).textOverflow === 'ellipsis' && n.scrollWidth > n.clientWidth + 1) return n;
  }
  return null;
}

const isControl = target => target.matches(CONTROLS);

function fullText(target) {
  const own = target.dataset.hintTitle || target.getAttribute('title');
  if (own && own.trim()) return own.trim();
  return target.textContent.replace(/\s+/g, ' ').trim();
}

function describe(target) {
  if (!isControl(target)) return fullText(target);
  const own = target.dataset.tip || target.dataset.hintTitle || target.getAttribute('title');
  if (own && own.trim()) return own.trim();
  for (const [sel, text] of TIPS) {
    if (target.matches(sel)) return typeof text === 'function' ? text(target) : text;
  }
  const aria = target.getAttribute('aria-label');
  if (aria) return aria;
  const label = target.textContent.replace(/\s+/g, ' ').trim();
  return label.length && label.length <= 60 ? label : '';
}

// "Rescan (F5)" → label "Rescan", key "F5"
const KEY_RE = /^(.*?)\s*\(((?:⌘|⌃|⌥|⇧|Ctrl|Cmd|Alt|Shift|F\d{1,2}\b|⌫|Esc|Del)[^)]*)\)$/;

function render(text) {
  const m = text.match(KEY_RE);
  tipEl.textContent = '';
  const label = document.createElement('span');
  label.textContent = m ? m[1] : text;
  tipEl.appendChild(label);
  if (m) {
    const k = document.createElement('kbd');
    k.textContent = m[2];
    tipEl.appendChild(k);
  }
}

function place(target) {
  const r  = target.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  tipEl.style.left = '0px'; tipEl.style.top = '0px';
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;

  let x, y, side;
  if (target.closest('.sidebar') && r.right + GAP + w < vw - 8) {
    side = 'right';
    x = r.right + GAP;
    y = r.top + (r.height - h) / 2;
  } else if (r.bottom + GAP + h <= vh - 8) {
    side = 'below';
    x = r.left + (r.width - w) / 2;
    y = r.bottom + GAP;
  } else {
    side = 'above';
    x = r.left + (r.width - w) / 2;
    y = r.top - GAP - h;
  }
  x = Math.max(8, Math.min(x, vw - w - 8));
  y = Math.max(8, Math.min(y, vh - h - 8));
  tipEl.style.left = Math.round(x) + 'px';
  tipEl.style.top  = Math.round(y) + 'px';
  tipEl.dataset.side = side;
}

function show(target) {
  if (!target.isConnected || target.getClientRects().length === 0) return;
  const text = describe(target);
  if (!text) return;
  render(text);
  tipEl.classList.toggle('hint-full', !isControl(target));
  tipEl.classList.remove('show');
  tipEl.hidden = false;
  place(target);
  void tipEl.offsetWidth;            // restart the entrance transition
  tipEl.classList.add('show');
  shownFor = target;
}

function hide() {
  clearTimeout(timer);
  if (!shownFor) return;
  shownFor = null;
  warmUntil = performance.now() + WARM_MS;
  tipEl.classList.remove('show');
  tipEl.hidden = true;
}

// Keep the native bubble away while our hint owns the control.
function stashTitle(target) {
  const t = target.getAttribute('title');
  if (t === null) return;
  target.dataset.hintTitle = t;
  target.removeAttribute('title');
}

function restoreTitle(target) {
  if (!('hintTitle' in target.dataset)) return;
  // Code may have set a fresh title while the pointer was here; that one wins.
  if (!target.hasAttribute('title')) target.setAttribute('title', target.dataset.hintTitle);
  delete target.dataset.hintTitle;
}

function enter(target) {
  current = target;
  stashTitle(target);
  if (target === suppressed) return;
  clearTimeout(timer);
  if (performance.now() < warmUntil) show(target);
  else timer = setTimeout(() => { if (current === target) show(target); }, SHOW_DELAY);
}

function leave() {
  if (!current) return;
  restoreTitle(current);
  if (current === suppressed) suppressed = null;
  current = null;
  hide();
}

function onOver(e) {
  const target = e.target.closest?.(CONTROLS) || truncatedAt(e.target) || null;
  if (target === current) {
    // A title set by code while hovering would bring the native bubble back.
    if (target && target.hasAttribute('title')) {
      target.dataset.hintTitle = target.getAttribute('title');
      target.removeAttribute('title');
      if (shownFor === target) show(target);
    }
    return;
  }
  leave();
  if (target) enter(target);
}

export function setupHints() {
  tipEl = document.createElement('div');
  tipEl.className = 'hint';
  tipEl.setAttribute('role', 'tooltip');
  tipEl.hidden = true;
  document.body.appendChild(tipEl);

  document.addEventListener('pointerover', onOver, true);
  document.documentElement.addEventListener('pointerleave', leave);
  document.addEventListener('pointerdown', () => {
    if (current) suppressed = current;
    warmUntil = 0;
    hide();
  }, true);
  document.addEventListener('keydown', () => hide(), true);
  document.addEventListener('wheel',   () => hide(), { capture: true, passive: true });
  document.addEventListener('scroll',  () => hide(), true);
  window.addEventListener('blur',   leave);
  window.addEventListener('resize', hide);
}
