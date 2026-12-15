'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { protectedReason, findProtected } = require('../src/main/protectedPaths');

// A fake fs where nothing is a symlink and everything is on one device, unless told otherwise.
function fakeFs({ links = {}, devs = {} } = {}) {
  return {
    // Like the real one: any symlinked ancestor is resolved, longest link first.
    realpathSync: (p) => {
      for (const from of Object.keys(links).sort((a, b) => b.length - a.length)) {
        if (p === from) return links[from];
        if (p.startsWith(from + '/')) return path.posix.join(links[from], p.slice(from.length + 1));
      }
      return p;
    },
    lstatSync: (p) => ({ isDirectory: () => true, dev: devs[p] ?? 1 }),
    statSync: (p) => ({ isDirectory: () => true, dev: devs[p] ?? 1 }),
  };
}
const mac = (p, extra = {}) => protectedReason(p, { platform: 'darwin', home: '/Users/me', fs: fakeFs(extra), env: {} });
const linux = (p, extra = {}) => protectedReason(p, { platform: 'linux', home: '/home/me', fs: fakeFs(extra), env: {} });
const win = (p) => protectedReason(p, {
  platform: 'win32', home: 'C:\\Users\\me', fs: fakeFs(),
  env: { SystemDrive: 'C:', SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
});

test('macOS: disk roots, the home folder and OS folders are refused', () => {
  for (const p of ['/', '/Users', '/Users/me', '/Users/me/', '/Users/me/Library', '/Users/me/Documents',
    '/Applications', '/Library', '/System', '/System/Library/Fonts', '/usr', '/usr/bin/ls', '/bin', '/Volumes',
    '/Volumes/Work', '/private/etc/hosts', '/usr/local']) {
    assert.ok(mac(p), `${p} should be refused`);
  }
});

test('macOS: ordinary things the user owns are allowed', () => {
  for (const p of ['/Users/me/Downloads/big.dmg', '/Users/me/code/app/node_modules', '/Users/me/Library/Caches/Yarn',
    '/Applications/Some.app', '/usr/local/Cellar/old', '/Volumes/Work/project/dist', '/opt/homebrew/Caskroom/x']) {
    assert.equal(mac(p), null, `${p} should be allowed`);
  }
});

test('macOS: case is ignored, as APFS ignores it', () => {
  assert.ok(mac('/system/library'));
  assert.ok(mac('/users/ME'));
});

test('parent symlinks are resolved: /Volumes/Macintosh HD/System is /System', () => {
  const links = { '/Volumes/Macintosh HD': '/', '/etc': '/private/etc' };
  assert.ok(mac('/Volumes/Macintosh HD/System', { links }));
  assert.ok(mac('/Volumes/Macintosh HD/Users/me', { links }));
  assert.ok(mac('/etc/hosts', { links }));
  assert.equal(mac('/Volumes/Macintosh HD/Users/me/old.zip', { links }), null);
});

test('a mount point (other device than its parent) is refused, what is inside it is not', () => {
  const devs = { '/home/me/nas': 2, '/home/me/nas/old': 2 };
  assert.ok(linux('/home/me/nas', { devs }));
  assert.equal(linux('/home/me/nas/old', { devs }), null);
});

test('Linux: system folders refused, user files allowed', () => {
  for (const p of ['/', '/home', '/home/me', '/etc/fstab', '/usr/lib', '/proc/1', '/boot', '/home/me/.config']) assert.ok(linux(p), p);
  for (const p of ['/home/me/.cache/pip', '/home/me/.config/old-app', '/tmp/x', '/usr/local/share/junk']) assert.equal(linux(p), null, p);
});

test('Windows: drive roots, Windows, Program Files and the profile are refused', () => {
  for (const p of ['C:\\', 'D:\\', 'C:\\Windows', 'c:\\windows\\System32', 'C:\\Program Files', 'C:\\Users',
    'C:\\Users\\me', 'C:\\Users\\me\\AppData', 'C:\\Users\\me\\AppData\\Local', 'C:\\Users\\me\\Documents']) {
    assert.ok(win(p), p);
  }
  for (const p of ['C:\\Program Files\\Old App', 'C:\\Users\\me\\AppData\\Local\\Temp', 'D:\\Games\\old', 'C:\\Users\\me\\Downloads\\x.iso']) {
    assert.equal(win(p), null, p);
  }
});

test('invalid input is refused', () => {
  for (const p of [undefined, null, 42, '', '   ', 'relative/path', '/a\0b']) assert.ok(mac(p), String(p));
});

test('findProtected lists only the refused paths, with reasons', () => {
  const out = findProtected(['/Users/me/x.zip', '/System'], { platform: 'darwin', home: '/Users/me', fs: fakeFs(), env: {} });
  assert.equal(out.length, 1);
  assert.equal(out[0].path, '/System');
  assert.match(out[0].reason, /operating system/);
});

test('real fs: a temp folder can be deleted, its disk root cannot', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'diskpilot-prot-'));
  try {
    assert.equal(protectedReason(path.join(d, 'file.txt')), null);
    assert.equal(protectedReason(d), null);
    assert.ok(protectedReason(path.parse(d).root));
    assert.ok(protectedReason(os.homedir()));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
