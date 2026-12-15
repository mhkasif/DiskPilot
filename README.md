<p align="center">
  <img src="assets/playstore.png" alt="DiskPilot logo" width="96" height="96" />
</p>

<h1 align="center">DiskPilot</h1>

<p align="center">
  <b>See every byte. Reclaim your disk.</b><br/>
  A free, open-source disk space analyzer for macOS, Windows and Linux.
</p>

<p align="center">
  <a href="https://mhkasif.github.io/DiskPilot/"><b>Website</b></a> ·
  <a href="https://github.com/mhkasif/DiskPilot/releases/latest"><b>Download</b></a> ·
  <a href="https://mhkasif.github.io/DiskPilot/#faq">FAQ</a> ·
  <a href="https://mhkasif.github.io/DiskPilot/blog/">Blog</a>
</p>

<p align="center">
  <img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-blue" />
  <img alt="Electron" src="https://img.shields.io/badge/electron-33-47848f?logo=electron&logoColor=white" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-green" />
  <img alt="Latest release" src="https://img.shields.io/github/v/release/mhkasif/DiskPilot" />
</p>

<p align="center">
  <a href="https://www.trymacapps.com" target="_blank" rel="noopener">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://www.trymacapps.com/badge-dark.png" />
      <img src="https://www.trymacapps.com/badge.png" alt="Featured on TryMacApps" width="200" height="67" />
    </picture>
  </a>
</p>

<p align="center">
  <img src="docs/img/light-tree.webp" alt="DiskPilot tree view showing folders sorted by size with color-coded size bars" width="900" />
</p>

---

## What is DiskPilot?

Your OS shows you a storage bar. DiskPilot shows you **where the space actually went** — every folder and file, sorted by size — and gives you the tools to clean it up.

It scans any drive or folder, counts real on-disk usage (allocated blocks, hard links counted once), and lets you explore the result as a tree, a treemap, a bar chart or a pie chart. Then six built-in tools help you find duplicates, sweep developer junk, spot forgotten files and track growth over time.

No account. No subscription. Your files never leave your computer.

---

## Features

### See what's using your disk

- **Deep scan** — recursively walks any drive or folder, with live current path, size found, scan rate and ETA. Cancel any time.
- **Accurate totals** — sizes come from allocated blocks (the same numbers as `du`), and hard-linked files are counted once.
- **Tree view** — virtual scrolling for millions of rows; sortable **Size, On Disk, Files, Folders, Modified** columns; resizable columns that remember their width; color-coded size bars.
- **Treemap** — squarified layout; click to drill into any folder, breadcrumbs to climb back out.
- **Bar chart & pie chart** — rank the biggest items in a folder or see each one's share.
- **Search & filter** — by name, `ext:mp4`, minimum size `>500MB`, or regex `/\.log$/`.
- **Any drive or folder** — volume picker, typed path or browse dialog; internal disks, external drives, USB sticks and mounted network shares.
- **Units** — Auto, GB, MB, KB or bytes.

### Clean it up

- **Safe delete** — move to Trash / Recycle Bin or delete permanently, with confirmation, progress and cancel.
- **Multi-selection** — click, Shift+click, Cmd/Ctrl+click, Shift+arrows; combined size shown.
- **Context menu** — Open, Show in Finder / Explorer, Copy Path, Delete.
- **Quick Look** — press Space to preview on macOS (opens in the default app on Windows/Linux).

### Six tools (in the sidebar)

| Tool | What it does |
| --- | --- |
| **Duplicate Finder** | Byte-for-byte duplicates: same size → SHA-256 of first 64 KB → full SHA-256. Smart Select keeps the newest, oldest or shallowest copy. |
| **Junk Sweeper** | Build artifacts (`node_modules`, `dist`, `build`, `.next`, `target`, `.gradle`, `DerivedData`, `__pycache__`, `.pytest_cache`, `.turbo`, `vendor`), package caches (npm, Yarn, pnpm, pip, Homebrew), system caches & logs. System items are unchecked by default. |
| **File Types** | Space by category: videos, archives, images, audio, code, documents, executables, other. |
| **Top 100 Files** | The hundred largest files in the scan, wherever they are. |
| **Forgotten Files** | Large files not modified in 1, 3, 6 or 12 months, with a minimum-size filter. |
| **Snapshots & Growth** | Save a scan, then compare two snapshots to see which folders grew or shrank. |

### Feels native

- Light, dark or auto theme (follows the OS).
- Keyboard-first navigation (see shortcuts below).
- Native menus and About panel.
- Automatic updates on Windows and Linux; on macOS the update is downloaded and install steps are shown.
- "Expand All" depth limit and optional hidden files so huge trees never freeze.

---

## Screenshots

| | |
| --- | --- |
| ![Treemap view](docs/img/light-treemap.webp) | ![Pie chart view](docs/img/light-pie.webp) |
| ![Duplicate File Finder](docs/img/light-duplicates.webp) | ![Junk Sweeper](docs/img/light-junk.webp) |
| ![Forgotten Files](docs/img/light-forgotten.webp) | ![Dark mode](docs/img/dark-tree.webp) |

---

## Download

Get the latest build from **[Releases](https://github.com/mhkasif/DiskPilot/releases/latest)** or the **[website](https://mhkasif.github.io/DiskPilot/#download)**.

| Platform | Files | Requirements |
| --- | --- | --- |
| macOS | `DiskPilot-<version>-arm64.dmg` (Apple Silicon), `DiskPilot-<version>.dmg` (Intel) | macOS 11+ |
| Windows | `DiskPilot-Setup-<version>.exe` (installer), `DiskPilot-<version>-win.zip` (portable) | Windows 10/11, 64-bit |
| Linux | `DiskPilot-<version>.AppImage`, `diskpilot_<version>_amd64.deb` | x64 |

### Install

#### macOS

1. Open the `.dmg` and drag **DiskPilot** into **Applications**.
2. **First launch:** DiskPilot is free and not signed with a paid Apple Developer certificate, so Gatekeeper may say it's *"damaged and can't be opened"*. Fix it once with any of these:
   - **Terminal (quickest):**
     ```bash
     xattr -cr /Applications/DiskPilot.app
     ```
   - **System Settings:** Privacy & Security → Security → *"DiskPilot was blocked…"* → **Open Anyway**.
   - **Right-click:** in Applications, Control-click **DiskPilot.app** → **Open** → **Open**.

#### Windows

Run the `.exe` installer — DiskPilot installs and launches. Or unzip the portable build and run `DiskPilot.exe`.

#### Linux

```bash
# AppImage
chmod +x DiskPilot-*.AppImage && ./DiskPilot-*.AppImage

# Debian / Ubuntu
sudo dpkg -i diskpilot_*.deb
```

---

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| ↑ / ↓ | Move selection |
| Shift + ↑ / ↓ | Extend selection |
| → / ← | Expand / collapse folder |
| Enter | Expand folder or open file |
| Space | Quick Look preview |
| Backspace / Delete | Delete selected item(s) |
| Cmd/Ctrl + Click | Toggle selection |
| Shift + Click | Range select |
| Esc | Close context menu |
| Cmd+O / Ctrl+O | Scan a directory |
| F5 | Refresh current scan |

### Filter syntax

| Query | Matches |
| --- | --- |
| `invoice` | Names containing "invoice" |
| `ext:mp4` | Files with that extension |
| `>500MB` | Items larger than a size (`B`, `KB`, `MB`, `GB`) |
| `/regex/` | Names matching a regular expression (case-insensitive) |

---

## Privacy

Scanning, hashing and deletion all run locally — DiskPilot never uploads your files or their contents. The app sends basic usage analytics (app start, scan and view events, OS, app version and approximate location) via Google Analytics to help guide development. See [`src/main/analytics.js`](src/main/analytics.js) for exactly what is sent.

---

## Development

### Prerequisites

- Node.js 18+ (tests need Node.js ≥ 20.6)
- npm 9+

### Run

```bash
git clone https://github.com/mhkasif/DiskPilot.git
cd DiskPilot
npm install
npm start
```

> In development the dock/taskbar shows "Electron" because the app runs inside the Electron binary. Build the app to see "DiskPilot" everywhere.

### Test

```bash
npm test
```

### Build

| Command | Output |
| --- | --- |
| `npm run build:mac` | `.dmg` + `.zip` for Apple Silicon and Intel |
| `npm run build:win` | NSIS installer + portable zip |
| `npm run build:linux` | AppImage + `.deb` |
| `npm run build` | Current platform |

Distributables are written to `dist/`.

### Project structure

```
DiskPilot/
├── assets/                 App icons
├── docs/                   Website (GitHub Pages): landing page, blog, images
│   ├── css/  js/  img/
│   └── blog/               Generated by scripts/build-blog.js
├── blog/                   Blog sources (Markdown posts, config)
├── scripts/build-blog.js   Static blog + sitemap generator
├── src/
│   ├── main/               Electron main process
│   │   ├── index.js  menu.js  updater.js  analytics.js
│   │   └── ipc/            scanner, filesystem, fileops, duplicates,
│   │                       junk, snapshots, preview
│   ├── preload/index.js    Safe bridge exposed as window.dt
│   └── renderer/           UI (HTML, CSS, ES modules)
└── test/                   node:test suites
```

---

## Contributing

Contributions are welcome:

1. Fork the repository
2. Create a branch: `git checkout -b feature/my-feature`
3. Commit: `git commit -m "Add my feature"`
4. Push: `git push origin feature/my-feature`
5. Open a Pull Request

Please open an issue first for significant changes.

### Roadmap

- Export scan reports (CSV / JSON)
- Faster scanning on network drives
- Code-signed macOS builds

---

## License

MIT — see [LICENSE](LICENSE).

## About the author

DiskPilot is built and maintained by **Haseeb (MHKASIF)**, full-stack engineer and product builder.

- Portfolio: https://mhkasif.github.io
- LinkedIn: https://www.linkedin.com/in/mhkasif97/

If DiskPilot saved you some space, please ⭐ the repository — it helps others find it.
