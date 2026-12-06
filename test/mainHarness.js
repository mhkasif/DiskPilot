'use strict';
// Main-side test harness for scan tests (map R16). Wraps test/helpers/loadScanner.js (which
// purges require.cache for src/main/* and registers the real scanner handlers against a stubbed
// electron) and only AFTER that requires the modules tests need handles on, from the same cache.
// Test files must not require any src/main module before makeHarness(); one harness per file.
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadScanner } = require('./helpers/loadScanner');

const PREFIX = 'diskpilot-test-';

// Replaces ctrl.yieldCounter by an accessor whose setter calls action() once when the stored
// value becomes exactly n. scanNode increments the counter at the very start of every visit
// (root = visit 1, then pre-order), so action() runs at the entry of visit n, before its lstat.
function cutAtVisit(ctrl, n, action) {
  let value = ctrl.yieldCounter;
  let fired = false;
  Object.defineProperty(ctrl, 'yieldCounter', {
    enumerable: true,
    configurable: true,
    get() { return value; },
    set(v) {
      value = v;
      if (!fired && v === n) { fired = true; action(); }
    },
  });
}

function chmodTree(dir) {
  try { fs.chmodSync(dir, 0o755); } catch (_) { return; }
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    if (e.isDirectory()) chmodTree(path.join(dir, e.name));
  }
}

function makeHarness(opts) {
  const loaded = loadScanner(opts || {});
  const root = (opts && opts.scannerRoot) || path.join(__dirname, '..');
  const scannerMod = require(path.join(root, 'src', 'main', 'ipc', 'scanner.js'));
  const { existingState } = require(path.join(root, 'src', 'main', 'senderState.js'));
  const tmpDirs = [];

  const mkTmp = (name) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${PREFIX}${name}-`));
    tmpDirs.push(dir);
    return dir;
  };

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    loaded.cleanup();
    for (const dir of tmpDirs) {
      try { chmodTree(dir); fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  };
  test.after(cleanup);

  return {
    call: loaded.call,
    makeSender: loaded.makeSender,
    handlers: loaded.handlers,
    getPathNames: loaded.getPathNames,
    get userData() { return loaded.userData; },
    cleanup,
    existingState,
    cutAtVisit,
    mkTmp,
    scanner: { scanNode: scannerMod.scanNode, cancelScanCtrl: scannerMod.cancelScanCtrl },
  };
}

module.exports = { makeHarness, cutAtVisit };
