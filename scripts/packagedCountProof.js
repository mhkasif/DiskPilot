#!/usr/bin/env node
'use strict';
// Proof that the count worker thread loads and runs inside a built DiskPilot.app (the worker file
// lives inside app.asar there). Not part of `npm test`.
//
//   node scripts/packagedCountProof.js <path-to-DiskPilot.app>
//
// Starts the app with a remote debugging port and a fresh user-data dir, calls window.dt.scan on a
// generated tree over the Chrome DevTools Protocol, polls window.dt.scanSnapshot and prints
//   PACKAGED_COUNT_PROOF state=<done|running|failed|none> items=<n> expected=<countItemsSync(DIR)>
// Exit 0 only for state=done with items === expected; 2 when the scan ended while the count was
// still running in both attempts; 1 otherwise (including a missing app).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { buildFixtureTree, cleanupFixtureTree } = require('../test/fixtures/buildTree');
const { countItemsSync } = require('../src/main/countPass.js');

const OVERALL_MS = 120000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = new Set(); // pids of app process groups started here
const tmpDirs = new Set();

function killGroups(signal) {
  for (const pid of children) { try { process.kill(-pid, signal); } catch (_) {} }
}
function cleanupAll() {
  killGroups('SIGKILL');
  for (const d of tmpDirs) {
    try { fs.chmodSync(path.join(d, 'omega', 'locked'), 0o755); } catch (_) {}
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
  }
  tmpDirs.clear();
}
process.on('exit', cleanupAll);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanupAll(); process.exit(130); });

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

async function waitForPage(port, deadline) {
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === 'page' && String(t.url).endsWith('index.html'));
      if (page && page.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch (_) {}
    await sleep(250);
  }
  throw new Error('the app window did not appear');
}

function connectCdp(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let nextId = 1;
    const pending = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    });
    ws.addEventListener('error', () => reject(new Error('devtools connection failed')));
    ws.addEventListener('open', () => resolve({
      evaluate(expression) {
        const id = nextId++;
        return new Promise((res, rej) => {
          pending.set(id, { resolve: res, reject: rej });
          ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
        }).then((r) => {
          if (r.exceptionDetails) throw new Error('page error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
          return r.result.value;
        });
      },
      close() { try { ws.close(); } catch (_) {} },
    }));
  });
}

function makeTree(folders) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-proof-'));
  tmpDirs.add(dir);
  buildFixtureTree(dir);
  for (let d = 0; d < folders; d++) {
    const sub = path.join(dir, 'bulk' + d);
    fs.mkdirSync(sub);
    for (let f = 0; f < 1000; f++) fs.writeFileSync(path.join(sub, 'f' + f), '');
  }
  return dir;
}

async function attempt(appPath, folders, deadline) {
  const dir = makeTree(folders);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-proof-ud-'));
  tmpDirs.add(userData);
  const port = await freePort();
  const exe = path.join(appPath, 'Contents', 'MacOS', 'DiskPilot');
  const child = spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { detached: true, stdio: 'ignore' });
  children.add(child.pid);
  let cdp = null;
  try {
    cdp = await connectCdp(await waitForPage(port, deadline));
    const scanId = 'proof-1';
    // not awaited by the page: evaluate() must return while the scan runs
    await cdp.evaluate(`void (window.__proofScan = window.dt.scan(${JSON.stringify(dir)}, ${JSON.stringify(scanId)}).then((r) => { window.__proofDone = r; }))`);
    const states = new Set();
    let lastItems = 0;
    for (let n = 1; Date.now() < deadline; n++) {
      const reply = await cdp.evaluate(`window.dt.scanSnapshot(${JSON.stringify(scanId)}, ${n})`);
      if (process.env.PROOF_DEBUG) console.error('snapshot', n, JSON.stringify(reply));
      if (reply && reply.count) {
        states.add(reply.count.state);
        lastItems = reply.count.items;
      }
      if (reply && (reply.done || reply.stale)) break;
      await sleep(100);
    }
    const res = await cdp.evaluate('window.__proofScan.then(() => window.__proofDone && window.__proofDone.ok)');
    if (res !== true) throw new Error('the scan call did not finish ok');
    await cdp.evaluate(`window.dt.releaseScan(${JSON.stringify(scanId)})`);
    const state = states.has('done') ? 'done' : states.has('failed') ? 'failed' : states.has('running') ? 'running' : 'none';
    return { state, items: lastItems, expected: countItemsSync(dir) };
  } finally {
    if (cdp) cdp.close();
    try { process.kill(-child.pid, 'SIGTERM'); } catch (_) {}
    await sleep(500);
    try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {}
    children.delete(child.pid);
    fs.rmSync(userData, { recursive: true, force: true });
    cleanupFixtureTree(dir);
    tmpDirs.delete(dir);
    tmpDirs.delete(userData);
  }
}

async function main() {
  const appPath = process.argv[2];
  if (!appPath || !fs.existsSync(path.join(appPath, 'Contents', 'MacOS', 'DiskPilot'))) {
    console.error('usage: node scripts/packagedCountProof.js <path-to-DiskPilot.app> (no DiskPilot executable found there)');
    return 1;
  }
  const deadline = Date.now() + OVERALL_MS;
  const timer = setTimeout(() => { console.error('PACKAGED_COUNT_PROOF timed out'); cleanupAll(); process.exit(1); }, OVERALL_MS);
  try {
    let r = null;
    for (const folders of [30, 90]) {
      r = await attempt(appPath, folders, deadline);
      console.log(`PACKAGED_COUNT_PROOF state=${r.state} items=${r.items} expected=${r.expected}`);
      if (r.state !== 'running') break;
    }
    if (r.state === 'done' && r.items === r.expected) return 0;
    return r.state === 'running' ? 2 : 1;
  } finally {
    clearTimeout(timer);
  }
}

main().then((code) => { process.exitCode = code; }, (err) => {
  console.error('PACKAGED_COUNT_PROOF error: ' + (err && err.message));
  process.exitCode = 1;
});
