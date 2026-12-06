// Helpers and copy for a partial (user-cancelled) scan result. DOM-free, no imports.

export const PARTIAL_BANNER_TEXT = 'Partial result — scan was stopped. Sizes of marked folders are lower bounds.';
export const PARTIAL_STATUS_TEXT = 'Partial scan — sizes are lower bounds';
export const PARTIAL_DUP_TEXT    = 'Partial scan — may miss duplicates';
export const INCOMPLETE_TITLE    = 'Not fully scanned — size is a lower bound';

// A directory cut by a user cancel carries incomplete === true (only that exact value counts).
export function isIncomplete(node) {
  return node != null && node.incomplete === true;
}

export function markLabel(text, node) {
  return isIncomplete(node) ? `${text} …` : text;
}

export function scanDoneStatus(partial) {
  return partial ? PARTIAL_STATUS_TEXT : 'Scan complete';
}

export function countIncomplete(paths, find) {
  let n = 0;
  for (const p of paths) if (isIncomplete(find(p))) n++;
  return n;
}
