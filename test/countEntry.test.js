'use strict';
// Loading the count modules on the main thread must start nothing. Each check runs in a fresh
// process, where the module body really runs, and only asserts on the exit status, so a
// module that crashes on load fails here by assertion.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = path.join(__dirname, '..', 'src', 'main');

for (const name of ['countWorker.js', 'countPass.js']) {
  test(`${name}: requiring it on the main thread exits cleanly and exports its functions`, () => {
    const file = path.join(dir, name);
    const code = `const m = require(${JSON.stringify(file)}); const want = ${JSON.stringify(name === 'countWorker.js' ? ['countItems'] : ['countItemsSync', 'startCount', 'activeCount'])}; for (const k of want) if (typeof m[k] !== 'function') process.exit(3);`;
    const r = spawnSync(process.execPath, ['-e', code], { timeout: 10000 });
    assert.equal(r.status, 0, String(r.stderr));
  });
}
