---
title: How to Free Up Disk Space on Mac, Windows & Linux (2026 Guide)
description: A practical, safe checklist for reclaiming storage — find what is really using your disk, then clear caches, old backups, updates and developer junk on macOS, Windows and Linux.
date: 2026-10-07
tags: macOS, Windows, Linux
---

"Your disk is almost full" always shows up at the worst moment. The good news: on most computers, **10–50 GB** is sitting in caches, old backups and leftovers you will never miss. This guide shows you where to look and how to clear it safely.

> **Rule #1:** never delete what you can't identify. Find out *what* is big first, then decide.

## Step 1: Find out what is actually using your space

Built-in storage screens lump everything into vague buckets like "System Data" or "Other". A disk space analyzer shows you the real folders and files, sorted by size.

1. Download [DiskPilot](https://github.com/mhkasif/DiskPilot/releases) (free, open source).
2. Scan your home folder or whole drive.
3. Sort by size and expand the biggest folders — or switch to the treemap view to spot giant files at a glance.

Most of the time, two or three folders account for most of the problem. Then use the sections below to clean them safely.

{{ad}}

## Step 2: Back up before you delete anything big

Cleaning up is the moment people accidentally delete something important. If you don't already have a backup, now is the time:

- **Cloud backup** runs quietly in the background and keeps copies of everything — services like [Backblaze](aff:backblaze) or [pCloud](aff:pcloud).
- **An external SSD** such as the [Samsung T7](aff:samsung-t7) is also a great place to move old photos, videos and projects you want to keep but don't need on your laptop.

## Free up space on macOS

### Empty caches you don't need

Apps store temporary data in `~/Library/Caches`. It is safe to delete the contents of app folders in there — apps rebuild what they need. Quit the app first.

### Remove old iPhone and iPad backups

Device backups can be tens of gigabytes each. Open **Finder → your device → Manage Backups**, or look in:

```
~/Library/Application Support/MobileSync/Backup
```

### Delete Time Machine local snapshots

"System Data" is often local Time Machine snapshots. List and remove them in Terminal:

```
tmutil listlocalsnapshots /
sudo tmutil deletelocalsnapshots <snapshot-date>
```

### Developer leftovers (Xcode, Homebrew)

- Xcode build data: `~/Library/Developer/Xcode/DerivedData` — safe to delete.
- Old device support files: `~/Library/Developer/Xcode/iOS DeviceSupport`.
- Unused simulators: `xcrun simctl delete unavailable`
- Homebrew downloads: `brew cleanup --prune=all`

## Free up space on Windows

### Run Disk Cleanup with system files

Search for **Disk Cleanup**, pick drive C:, then click **Clean up system files**. Tick *Windows Update Cleanup*, *Delivery Optimization Files* and *Temporary files*. This alone often frees several gigabytes.

### Turn on Storage Sense

**Settings → System → Storage → Storage Sense** automatically empties the Recycle Bin and temp files on a schedule.

### Shrink the component store

Open Command Prompt as administrator and run:

```
Dism.exe /Online /Cleanup-Image /StartComponentCleanup
```

### Remove the hibernation file (optional)

`hiberfil.sys` can be as big as your RAM. If you never hibernate, run `powercfg /h off` as administrator. Note that this also disables Fast Startup.

## Free up space on Linux

### Clean the package cache

```
sudo apt autoremove
sudo apt clean
```

On Fedora use `sudo dnf clean all`; on Arch, `sudo paccache -r`.

### Shrink the system journal

```
sudo journalctl --vacuum-size=200M
```

### Old Snap and Flatpak versions

Snap keeps old versions of every app. Keep just two with `sudo snap set system refresh.retain=2`. For Flatpak, run `flatpak uninstall --unused`.

## For developers: the biggest hidden space hogs

- **node_modules** — every project has its own copy. Run `npx npkill` to find and delete old ones interactively.
- **Docker** — check usage with `docker system df`. `docker system prune` removes stopped containers and dangling images; add `-a` to remove *all* unused images (they will be downloaded again when needed).
- **Package caches** — `~/.npm`, `~/.cache/pip`, `~/.gradle/caches` and `~/.cargo/registry` can all grow to many gigabytes and are safe to clear.

DiskPilot's **Junk Sweeper** tool finds most of these automatically, so you don't have to remember every path.

## Step 3: Keep it from filling up again

- Re-scan once a month and compare with a saved **snapshot** to see what grew.
- Move finished projects, raw videos and old photo libraries to an external drive or cloud storage like [pCloud](aff:pcloud) or [Dropbox](aff:dropbox).
- Use the **Forgotten Files** view to find big files you haven't opened in a year.

---

Freeing up disk space isn't about running a "cleaner" that deletes things blindly. It's about seeing what is really there and removing what you don't need. Scan first, back up, then clean with confidence.
