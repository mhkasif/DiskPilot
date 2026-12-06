// Pure rules for the live treemap: when the view switches, and where the final view opens.

export const LIVE_MIN_DELAY_MS = 300;

// The live view starts once, after 300 ms, and only when there is something to draw.
export function shouldGoLive({ elapsedMs, children, live }) {
  return !live && elapsedMs >= LIVE_MIN_DELAY_MS && Array.isArray(children) && children.length > 0;
}

// The folder the final chart view should open at, or null to leave the current one alone.
// The last snapshot knows the live root; without one, a finished tree with exactly one
// directory child names it. A partial tree shows only visited entries, so it never counts.
export function liveViewPath({ snapshotLiveRoot, tree, partial, rootPath }) {
  let liveRoot = null;
  if (typeof snapshotLiveRoot === 'string' && snapshotLiveRoot !== '') {
    liveRoot = snapshotLiveRoot;
  } else if (!partial && tree && Array.isArray(tree.children) && tree.children.length === 1 && tree.children[0].isDir) {
    liveRoot = tree.children[0].path;
  }
  return liveRoot !== null && liveRoot !== rootPath ? liveRoot : null;
}
