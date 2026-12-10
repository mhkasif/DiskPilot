'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Builds the live-scan fixture (layout: the paths object below). Everything is removable until the
// very last step (chmod 000 on omega/locked).
function buildFixtureTree(rootDir) {
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory() || fs.readdirSync(rootDir).length !== 0) {
    throw new Error('fixture root must be an empty directory');
  }
  const p = (...s) => path.join(rootDir, ...s);
  const paths = {
    root: rootDir,
    alpha: p('alpha'), omega: p('omega'), empty: p('empty'),
    nested: p('alpha', 'nested'), deeper: p('alpha', 'nested', 'deeper'), locked: p('omega', 'locked'),
    topFile: p('top.txt'), bigFile: p('alpha', 'big.dat'), midFile: p('alpha', 'mid.dat'),
    deepFile: p('alpha', 'nested', 'deep.txt'), leafFile: p('alpha', 'nested', 'deeper', 'leaf.txt'),
    hardlinkA: p('alpha', 'hl-a.dat'), hardlinkB: p('omega', 'hl-b.dat'),
    upperFile: p('alpha', 'X.TXT'), symlink: p('alpha', 'link-to-big'), lockedChild: p('omega', 'locked', 'x'),
  };
  for (const d of [paths.alpha, paths.omega, paths.empty, paths.nested, paths.deeper, paths.locked]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const put = (f, n) => fs.writeFileSync(f, 'x'.repeat(n));
  put(paths.topFile, 5000);
  put(paths.bigFile, 16385);
  put(paths.midFile, 4097);
  put(paths.deepFile, 1);
  put(paths.upperFile, 1);
  put(paths.leafFile, 8193);
  put(paths.hardlinkA, 8193);
  fs.linkSync(paths.hardlinkA, paths.hardlinkB);
  fs.symlinkSync('big.dat', paths.symlink);
  fs.writeFileSync(paths.lockedChild, 'q');
  fs.chmodSync(paths.locked, 0o000);
  return { paths };
}

function cleanupFixtureTree(rootDir) {
  try { fs.chmodSync(path.join(rootDir, 'omega', 'locked'), 0o755); } catch (_) {}
  fs.rmSync(rootDir, { recursive: true, force: true });
}

module.exports = { buildFixtureTree, cleanupFixtureTree };
