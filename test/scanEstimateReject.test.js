'use strict';
// fs:scan swallows a rejecting estimate lookup. The real resolveEstimate never rejects, so the lookup is replaced
// by one that does, through a Module._load hook that is in place only while the scanner handlers are registered.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const origLoad = Module._load;
Module._load = function (request, parent, ...rest) {
  if (request === '../estimate' && parent && /ipc[\\/]scanner\.js$/.test(parent.filename)) {
    return { resolveEstimate: () => Promise.reject(new Error('estimate boom')) };
  }
  return origLoad.call(this, request, parent, ...rest);
};
const { makeHarness } = require('./mainHarness');
const h = makeHarness();
Module._load = origLoad;

const tick = () => new Promise((r) => setImmediate(r));

test('scan: a rejecting estimate lookup is swallowed, the scan succeeds and nothing is left unhandled', async () => {
  const seen = [];
  const onRejection = (e) => seen.push(e && e.message);
  // the runner's own handler would fail the test with the rejection itself; take it out for the test so that the assertion decides
  const runnerHandlers = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', onRejection);
  try {
    const dir = h.mkTmp('estrej');
    fs.writeFileSync(path.join(dir, 'f'), 'x');
    const S = h.makeSender(1);
    const res = await h.call('fs:scan', S, dir, 'est-rej');
    assert.equal(res.ok, true);
    await tick();
    await tick();
    assert.deepEqual(seen, []);
    assert.equal(h.existingState(S).endedScanId, 'est-rej');
    await h.call('fs:releaseScan', S, 'est-rej');
  } finally {
    process.off('unhandledRejection', onRejection);
    for (const fn of runnerHandlers) process.on('unhandledRejection', fn);
  }
});
