'use strict';
// Locations DiskPilot never deletes, whatever the renderer asks for. Checked in the main process
// before the delete confirmation, so no renderer bug (or a stray click on a skipped mount folder)
// can send a disk root, the home folder or the OS to the Trash.
//
// - EXACT: the folder itself is refused, things inside it are fine (e.g. /Applications/Foo.app).
// - TREE:  the folder and everything inside it is refused (the OS itself).
// Parent symlinks are resolved first (/Volumes/Macintosh HD/System is /System); the leaf is not,
// so deleting a symlink that points somewhere important still only removes the link.

const nodeFs = require('fs');
const nodeOs = require('os');
const nodePath = require('path');

function rules(platform, home, env) {
  if (platform === 'win32') {
    const sysDrive = (env.SystemDrive || 'C:') + '\\';
    const win = env.SystemRoot || env.windir || `${sysDrive}Windows`;
    return {
      exact: [
        `${sysDrive}Users`, `${sysDrive}ProgramData`,
        env.ProgramFiles || `${sysDrive}Program Files`,
        env['ProgramFiles(x86)'] || `${sysDrive}Program Files (x86)`,
        home,
        ...['AppData', 'AppData\\Local', 'AppData\\Roaming', 'AppData\\LocalLow',
          'Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos'].map((d) => `${home}\\${d}`),
      ],
      tree: [win, `${sysDrive}System Volume Information`, `${sysDrive}$Recycle.Bin`, `${sysDrive}Recovery`, `${sysDrive}Boot`],
    };
  }
  const homeDirs = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Movies', 'Videos', 'Public', 'Library', '.config', '.local'];
  const exact = [
    home, nodePath.posix.dirname(home),
    '/Applications', '/Library', '/Users', '/Volumes', '/private', '/var', '/tmp', '/opt', '/cores',
    '/home', '/root', '/mnt', '/media', '/srv', '/snap', '/run',
    '/usr/local', '/private/var', '/private/tmp',
    ...homeDirs.map((d) => `${home}/${d}`),
  ];
  const tree = ['/System', '/bin', '/sbin', '/etc', '/private/etc', '/dev', '/proc', '/sys', '/boot',
    '/lib', '/lib32', '/lib64', '/libx32', '/usr'];
  return { exact, tree };
}

// Resolve symlinks in the parent folders only. A path that does not exist is checked as given.
function resolveParents(p, fs, path) {
  const parent = path.dirname(p);
  if (parent === p) return p;
  try { return path.join(fs.realpathSync(parent), path.basename(p)); } catch (_) { return p; }
}

// Why `p` must not be deleted, or null when it may be.
function protectedReason(p, opts = {}) {
  const platform = opts.platform || process.platform;
  const fs = opts.fs || nodeFs;
  const path = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  const env = opts.env || process.env;
  const home = path.resolve(opts.home || nodeOs.homedir());

  if (typeof p !== 'string' || p.trim() === '' || p.includes('\0')) return 'not a valid path';
  if (!path.isAbsolute(p)) return 'not an absolute path';

  const fold = platform === 'linux' ? (s) => s : (s) => s.toLowerCase(); // APFS/NTFS ignore case
  const norm = (s) => {
    const r = path.resolve(s);
    return fold(r.length > 1 && r.endsWith(path.sep) && path.parse(r).root !== r ? r.slice(0, -1) : r);
  };

  const candidates = new Set([norm(p), norm(resolveParents(path.resolve(p), fs, path))]);
  const { exact, tree } = rules(platform, home, env);
  const exactSet = new Set(exact.map(norm));
  const treeList = tree.map(norm);

  for (const c of candidates) {
    if (path.parse(c).root.toLowerCase() === c.toLowerCase()) return 'it is the root of a disk';
    if (platform !== 'win32' && path.dirname(c) === '/volumes') return 'it is the root of a mounted disk';
    if (c === norm(home)) return 'it is your home folder';
    if (exactSet.has(c)) return 'it is a system or personal folder';
    for (const t of treeList) {
      if (c === t || c.startsWith(t + path.sep)) {
        if (t === '/usr' && (c === '/usr/local' || c.startsWith('/usr/local/'))) continue;
        return 'it is part of the operating system';
      }
    }
  }
  if (platform !== 'win32' && isMountPoint(path.resolve(p), fs, path)) return 'it is the root of a mounted disk';
  return null;
}

// A folder on another device than its parent is where a disk or share is mounted.
function isMountPoint(p, fs, path) {
  const parent = path.dirname(p);
  if (parent === p) return true;
  try {
    const st = fs.lstatSync(p);
    if (!st.isDirectory()) return false;
    return st.dev !== fs.statSync(parent).dev;
  } catch (_) { return false; }
}

// [{ path, reason }] for every protected path in `paths`.
function findProtected(paths, opts) {
  const out = [];
  for (const p of paths) {
    const reason = protectedReason(p, opts);
    if (reason) out.push({ path: String(p), reason });
  }
  return out;
}

module.exports = { protectedReason, findProtected };
