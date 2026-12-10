'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

class Sender extends EventEmitter {
  constructor(id) { super(); this.id = id; this.sent = []; }
  send(channel, payload) { this.sent.push({ channel, payload }); }
  isDestroyed() { return false; }
}

// Loads a tree's REAL src/main/ipc/scanner.js with a stubbed `electron`. Every call gets fresh
// modules and its own handler map, so it can be called repeatedly and with any scannerRoot.
function loadScanner({ scannerRoot, userDataDir } = {}) {
  const root = scannerRoot || path.join(__dirname, '..', '..');
  const entry = path.join(root, 'src', 'main', 'ipc', 'scanner.js');
  if (!fs.existsSync(entry)) throw new Error(`scanner.js not found under ${root}`);
  const realRoot = fs.realpathSync(root);
  const realEntry = path.join(realRoot, 'src', 'main', 'ipc', 'scanner.js');
  const prefix = path.join(realRoot, 'src', 'main') + path.sep;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(prefix)) delete require.cache[key];
  }

  const handlers = new Map();
  let created = null;
  let userData = userDataDir || null;
  const getUserData = () => {
    if (!userData) {
      userData = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-loader-'));
      created = userData;
    }
    return userData;
  };
  const getPathNames = []; // every name the code under test asked app.getPath for
  const electron = {
    ipcMain: { handle: (n, fn) => handlers.set(n, fn) },
    app: { getPath: (name) => { getPathNames.push(name); return getUserData(); }, getVersion: () => '0.0.0-test' },
  };

  const origLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'electron') return electron;
    return origLoad.call(this, request, ...rest);
  };
  try { require(realEntry)(); } finally { Module._load = origLoad; }

  return {
    handlers,
    electron,
    getPathNames,
    get userData() { return getUserData(); },
    makeSender: (id = 1) => new Sender(id),
    call: (name, sender, ...args) => handlers.get(name)({ sender }, ...args),
    cleanup() {
      if (created) { fs.rmSync(created, { recursive: true, force: true }); }
    },
  };
}

module.exports = { loadScanner };
