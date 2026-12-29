// ── App state ─────────────────────────────────────────────────────────────────
export const S = {
  tree       : null,
  liveTree   : null,    // last accepted live snapshot of a running scan (null otherwise)
  rows       : [],      // flat array of {node, depth} for every visible row
  expanded   : new Set(),
  selected   : null,    // primary / last-clicked path
  selectedSet: new Set(), // all selected paths (multi-select)
  anchor     : null,    // anchor for shift-range selection
  sortCol    : 'size',
  sortDir    : 'desc',
  unitMode   : 'auto',
  scanning   : false,
  scanId     : null,
  partial    : false,   // the shown tree is a user-cancelled partial result
  stopping   : false,   // Cancel pressed, waiting for the main process to stop
  scanStart  : 0,
  rootPath   : null,
  viewPath   : null,    // folder shown by the chart views (path string, resolved against tree each render)
  tmMoreDepth: 0,       // treemap: how many "N more" tiles deep the current folder is shown (0 = its largest entries)
  currentView: 'tree', // 'tree' | 'treemap' | 'barchart' | 'piechart' | 'panel'
  activePanel: null,   // null | 'duplicates' | 'junk' | 'filetypes' | 'top100' | 'forgotten' | 'snapshots'
  filter     : null,   // null | { query: string, raw: string, ext?: string, minSize?: number, isRegex?: boolean, regex?: RegExp }
  settings   : {
    theme      : 'auto',  // 'auto' | 'light' | 'dark'
    units      : 'auto',
    expandDepth: 3,
    showHidden : false,
  },
};

// ── Tree search ───────────────────────────────────────────────────────────────
export function findNode(p, node = S.tree) {
  if (!node) return null;
  if (node.path === p) return node;
  if (node.children) {
    for (const c of node.children) {
      const f = findNode(p, c);
      if (f) return f;
    }
  }
  return null;
}
