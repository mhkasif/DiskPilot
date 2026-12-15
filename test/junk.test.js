'use strict';
// Junk Sweeper: a build-output folder is ticked ('safe') only when a project file next to it shows
// it is regenerated; ~/.docker (config and registry logins) is never listed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

function loadJunk() {
  const origLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'electron') return { ipcMain: { handle() {} } };
    return origLoad.call(this, request, ...rest);
  };
  try {
    const entry = require.resolve('../src/main/ipc/junk.js');
    delete require.cache[entry];
    return require(entry);
  } finally { Module._load = origLoad; }
}

const junk = loadJunk();
const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function project(files) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-junk-'));
  dirs.push(r);
  for (const f of files) {
    const p = path.join(r, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (f.endsWith('/')) fs.mkdirSync(p, { recursive: true });
    else fs.writeFileSync(p, 'x');
  }
  return r;
}

async function sweep(root) {
  const results = [];
  await junk.scanProjectArtifacts(root, { cancelled: false }, null, results);
  return Object.fromEntries(results.map(r => [path.relative(root, r.path), r.badge]));
}

test('artifactBadge: a manifest next to the folder makes it safe, none makes it caution', () => {
  const has = (...f) => new Set(f);
  assert.equal(junk.artifactBadge('node_modules', has('package.json')), 'safe');
  assert.equal(junk.artifactBadge('node_modules', has()), 'caution');
  assert.equal(junk.artifactBadge('target', has('Cargo.toml')), 'safe');
  assert.equal(junk.artifactBadge('vendor', has('go.mod')), 'caution'); // Go vendor is often committed
  assert.equal(junk.artifactBadge('vendor', has('composer.json')), 'safe');
  assert.equal(junk.artifactBadge('build', has('notes.txt')), 'caution');
  assert.equal(junk.artifactBadge('__pycache__', has()), 'safe');
});

test('sweep: real projects get safe, look-alike folders get caution', async () => {
  const r = project([
    'web/package.json', 'web/node_modules/a/index.js', 'web/dist/app.js',
    'rust/Cargo.toml', 'rust/target/debug/bin',
    'goapp/go.mod', 'goapp/vendor/lib/x.go',
    'scripts/build/deploy.sh',
    'py/__pycache__/m.pyc',
  ]);
  const got = await sweep(r);
  assert.deepEqual(got, {
    [path.join('web', 'node_modules')]: 'safe',
    [path.join('web', 'dist')]: 'safe',
    [path.join('rust', 'target')]: 'safe',
    [path.join('goapp', 'vendor')]: 'caution',
    [path.join('scripts', 'build')]: 'caution',
    [path.join('py', '__pycache__')]: 'safe',
  });
});

test('sweep: ~/.docker is not junk', async () => {
  const r = project(['.docker/config.json', '.docker/contexts/', 'app/package.json', 'app/node_modules/x']);
  const got = await sweep(r);
  assert.equal(got['.docker'], undefined);
  assert.equal(got[path.join('app', 'node_modules')], 'safe');
});
