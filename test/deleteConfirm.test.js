'use strict';
// fs:deleteBatch confirm text for folders that were not fully scanned. The dialog is stubbed to
// answer Cancel, so nothing is ever deleted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const shown = [];
const handlers = new Map();
const electronStub = {
  ipcMain: { handle: (n, fn) => handlers.set(n, fn) },
  dialog: { showMessageBox: async (win, o) => { shown.push(o); return { response: 2 }; } },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  shell: {},
  clipboard: {},
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, ...rest);
};
const register = require(path.join(__dirname, '..', 'src/main/ipc/fileops.js'));
register();
Module._load = origLoad;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-test-delconfirm-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const mkDir = (n) => { const d = path.join(tmp, n); fs.mkdirSync(d); return d; };

const SINGLE = 'This folder was not fully scanned; its real size is larger.';
const PLURAL = 'Some of these folders were not fully scanned; their real size is larger.';
const sender = { send() {} };
test('delete confirm: the handler is registered', () => {
  assert.equal(typeof handlers.get('fs:deleteBatch'), 'function');
});

// Runs the handler and fails with an assertion (not a crash) if it throws or shows no dialog.
async function del(paths, opts) {
  shown.length = 0;
  const fn = handlers.get('fs:deleteBatch');
  assert.equal(typeof fn, 'function');
  let res;
  await assert.doesNotReject(async () => { res = await fn({ sender }, paths, opts); });
  assert.equal(shown.length, 1);
  return res;
}

test('delete confirm: an incomplete target adds the extra line', async () => {
  await del([mkDir('one')], { incompleteCount: 1 });
  assert.ok(shown[0].detail.includes(SINGLE));
});

test('delete confirm: several incomplete targets use the plural line', async () => {
  await del([mkDir('two-a'), mkDir('two-b')], { incompleteCount: 2 });
  assert.ok(shown[0].detail.includes(PLURAL));
  assert.ok(shown[0].detail.includes('Selected items will be removed.'));
  assert.ok(!shown[0].detail.includes(SINGLE));
});

test('delete confirm: no opts, zero, negative, fractional or non-number counts add nothing', async () => {
  const d = mkDir('none');
  const bad = [undefined, {}, { incompleteCount: 0 }, { incompleteCount: -1 }, { incompleteCount: 1.5 },
    { incompleteCount: '1' }, { incompleteCount: NaN }, null];
  for (const opts of bad) {
    await del([d], opts);
    assert.equal(shown[0].detail, 'This will permanently remove the folder and ALL its contents.', String(JSON.stringify(opts)));
  }
});

test('delete confirm: the extra line follows today\'s detail after a blank line', async () => {
  const d = mkDir('order');
  await del([d], { incompleteCount: 1 });
  assert.equal(shown[0].detail, `This will permanently remove the folder and ALL its contents.\n\n${SINGLE}`);
});

test('partialDeleteNote: 0, 1 and 2 map to the three texts', () => {
  assert.equal(register.partialDeleteNote(0), '');
  assert.equal(register.partialDeleteNote(1), SINGLE);
  assert.equal(register.partialDeleteNote(2), PLURAL);
});

const ONE_OF = 'One of the selected folders was not fully scanned; its real size is larger.';

test('delete confirm: one incomplete folder among several selected items says "One of the selected folders"', async () => {
  await del([mkDir('m-a'), mkDir('m-b'), mkDir('m-c')], { incompleteCount: 1 });
  assert.ok(shown[0].detail.includes(ONE_OF));
  assert.ok(!shown[0].detail.includes(SINGLE));
  assert.ok(shown[0].detail.includes('Selected items will be removed.'));
});

test('delete confirm: one incomplete folder with a single selected item keeps the single sentence', async () => {
  await del([mkDir('s-a')], { incompleteCount: 1 });
  assert.ok(shown[0].detail.includes(SINGLE));
  assert.ok(!shown[0].detail.includes(ONE_OF));
});

test('partialDeleteNote: the total number of selected items picks the one-of sentence', () => {
  assert.equal(register.partialDeleteNote(1, 1), SINGLE);
  assert.equal(register.partialDeleteNote(1, 2), ONE_OF);
  assert.equal(register.partialDeleteNote(2, 5), PLURAL);
  assert.equal(register.partialDeleteNote(0, 5), '');
});
