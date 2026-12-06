'use strict';
// Starts the count worker for a scan; the one implementation of the rules lives in countWorker.js.
const path = require('path');
const { Worker } = require('worker_threads');
const { countItems } = require('./countWorker.js');

const live = new Set(); // workers started and neither stopped nor exited

function countItemsSync(rootPath) {
  return countItems(rootPath);
}

function activeCount() {
  return live.size;
}

// onUpdate({state: 'running'|'done'|'failed', items}); returns { stop() }. After stop() no update
// is delivered. A failed or exited worker never affects the scan itself.
function startCount(rootPath, onUpdate, opts) {
  const o = opts || {};
  const WorkerCtor = o.Worker || Worker;
  const workerFile = o.workerFile || path.join(__dirname, 'countWorker.js');
  let stopped = false;
  let settled = false; // done or failed was reported
  let lastItems = 0;
  let worker = null;

  const emit = (update) => { if (!stopped) onUpdate(update); };
  const fail = () => {
    if (settled) return;
    settled = true;
    emit({ state: 'failed', items: lastItems });
  };

  try {
    worker = new WorkerCtor(workerFile, { workerData: { countRoot: rootPath } });
  } catch (_) {
    fail();
    return { stop() {} };
  }
  live.add(worker);

  worker.on('message', (msg) => {
    if (!msg || settled) return; // after stop() emit() is silent
    if (msg.failed) { fail(); return; }
    if (msg.done) {
      settled = true;
      emit({ state: 'done', items: msg.items });
      return;
    }
    lastItems = msg.items;
    emit({ state: 'running', items: msg.items });
  });
  worker.on('error', fail);
  worker.on('exit', () => {
    live.delete(worker);
    fail();
  });

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      live.delete(worker);
      // Known residual: a worker stuck in a synchronous syscall (hung mount) cannot be terminated and
      // keeps running although activeCount() no longer lists it; the main scan hangs on the same mount
      // and the UI falls back to the estimate. No extra mechanism by design.
      try { Promise.resolve(worker.terminate()).catch(() => {}); } catch (_) {}
    },
  };
}

module.exports = { countItemsSync, startCount, activeCount };
