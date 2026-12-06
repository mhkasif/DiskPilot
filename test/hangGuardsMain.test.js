'use strict';
// Guards against a walk that never ends. The walk blocks the thread it runs on, so a hang is invisible in the file
// that also runs the walk in process (the runner loses that file's results). Here nothing runs in process: the
// walk runs in a child process with a hard time limit and a hang fails by assertion in a file that still ends.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const WORKER_FILE = path.join(__dirname, '..', 'src', 'main', 'countWorker.js');
const roots = [];
test.after(() => { for (const r of roots) { try { fs.rmSync(r, { recursive: true, force: true }); } catch (_) {} } });

function tree() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-test-hang-'));
  roots.push(r);
  fs.writeFileSync(path.join(r, 'f1'), 'x');
  fs.mkdirSync(path.join(r, 'a', 'b'), { recursive: true });
  fs.writeFileSync(path.join(r, 'a', 'f2'), 'x');
  fs.writeFileSync(path.join(r, 'a', 'b', 'f3'), 'x');
  fs.mkdirSync(path.join(r, 'empty'));
  return r;
}

test('count: the real walk finishes on a small tree within the time limit and returns the item count', () => {
  const root = tree();
  const code = `process.stdout.write(String(require(${JSON.stringify(WORKER_FILE)}).countItems(${JSON.stringify(root)})))`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 15000 });
  assert.equal(r.error, undefined, 'the child finished in time (no endless walk)');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '7');
});
