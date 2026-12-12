'use strict';
const { app, BrowserWindow, nativeImage, ipcMain, nativeTheme } = require('electron');
const path = require('path');

// Set app name early so the dock / taskbar shows "DiskPilot" not "Electron"
app.name = 'DiskPilot';

const buildMenu          = require('./menu');
const registerFilesystem = require('./ipc/filesystem');
const registerScanner    = require('./ipc/scanner');
const registerFileops    = require('./ipc/fileops');
const registerDuplicates = require('./ipc/duplicates');
const registerJunk       = require('./ipc/junk');
const registerSnapshots  = require('./ipc/snapshots');
const registerPreview    = require('./ipc/preview');
const setupAutoUpdater   = require('./updater');
const { trackEvent }     = require('./analytics');

let mainWindow;

// ─── Window ───────────────────────────────────────────────────────────────────

function createWindow() {
  const iconFile = process.platform === 'win32'
    ? path.join(__dirname, '../../assets/favicon.ico')
    : path.join(__dirname, '../../assets/playstore.png');

  mainWindow = new BrowserWindow({
    width : 1380,
    height: 860,
    minWidth : 980,
    minHeight: 620,
    webPreferences: {
      preload          : path.join(__dirname, '../preload/index.js'),
      contextIsolation : true,
      nodeIntegration  : false,
    },
    titleBarStyle        : process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition : { x: 18, y: 19 },
    // macOS: a real translucent sidebar material behind the renderer's transparent sidebar
    ...(process.platform === 'darwin'
      ? { vibrancy: 'sidebar', visualEffectState: 'followWindow', backgroundColor: '#00000000' }
      : { backgroundColor: '#ffffff' }),
    title                : 'DiskPilot',
    icon                 : iconFile,
    show                 : false,
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
}

// ─── App lifecycle ────────────────────────────────────────────────────────────

// ─── Version IPC (sync) ───────────────────────────────────────────────────────
// ─── Version IPC (sync) ───────────────────────────────────────────────────────
ipcMain.on('app:version', (e) => { e.returnValue = app.getVersion(); });
// Keep native materials (sidebar vibrancy, menus, dialogs) in step with the in-app theme choice
ipcMain.on('theme:set', (_e, theme) => {
  nativeTheme.themeSource = theme === 'dark' || theme === 'light' ? theme : 'system';
});
ipcMain.handle('analytics:track-event', (e, name, params) => {
  trackEvent(name, params);
});

app.whenReady().then(() => {
  // Set macOS dock icon explicitly (BrowserWindow.icon is ignored on macOS)
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setIcon(path.join(__dirname, '../../assets/playstore.png'));
  }

  // Customise the About panel so it shows DiskPilot info, not Electron's
  const appIcon = nativeImage.createFromPath(
    path.join(__dirname, '../../assets/playstore.png')
  );
  app.setAboutPanelOptions({
    applicationName   : 'DiskPilot',
    applicationVersion: app.getVersion(),
    version           : '',
    copyright         : 'MIT License — mhkasif97@gmail.com',
    credits           : 'Your disk space, visualized & reclaimed.',
    icon              : appIcon,        // macOS/Windows use nativeImage, not iconPath
  });

  createWindow();
  buildMenu();
  registerFilesystem();
  registerScanner();
  registerFileops();
  registerDuplicates();
  registerJunk();
  registerSnapshots();
  registerPreview();
  setupAutoUpdater();

  trackEvent('app_start', {
    version:  app.getVersion(),
    app_name: 'DiskPilot',
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
