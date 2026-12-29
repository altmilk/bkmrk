---
title: Backups and removed bookmarks
description: Automatic backups to your downloads folder, restoring a backup, and bringing back removed bookmarks.
---

Your library lives in this browser's storage, on this device. A backup is a copy you keep outside it.

## Automatic backups

In **Settings**, open **Backups** and set **Automatic backups** to **Daily** or **Weekly**. The browser asks you to let bkmrk save files. bkmrk keeps that permission while backups are on and gives it up when you turn them off.

A backup is a JSON export with page text, saved in your downloads folder as `bkmrk/bkmrk-backup-YYYY-MM-DD.json`. It isn't encrypted, so anything on this computer can read it. It stays there if you remove bkmrk.

When a backup is due, bkmrk writes one if your library has changed or the last backup's file is gone. In Firefox, it also writes one if Firefox restarted since the last backup. It keeps the newest 7 and deletes older ones. In Firefox it can delete only the backups it wrote since Firefox started, so you may need to delete older ones yourself.

Old backups still have page text you've since removed from bkmrk.

**Back up now** writes a backup right away. **Last backup** shows when the last one ran and where it is. If a backup fails, **Last backup** says why, and bkmrk tries again within the hour. Until a backup succeeds, a line above your bookmarks says the last one failed, and **See why** opens Backups. If the browser takes away the permission, click **Allow saving files**.

## Restoring a backup

Import the backup file under **Import and export** in Settings. It brings back:

- your bookmarks, with their page text, [details](/details/), collections, tags, notes, stars, and archived state
- your saved searches
- your rules, turned off and without network access

It doesn't bring back History, removed bookmarks, settings, icons, or thumbnails.

Bookmarks you already have keep their title, notes, and text, and get the backup's tags and collections.

## Removed bookmarks

**Removed** in the sidebar lists the bookmarks you removed. **Restore** brings one back, or several if you tick them. You can't restore a bookmark while another one has the same address.

After 30 days, bkmrk erases a removed bookmark's page text, details, icon, and thumbnail. You can still restore the bookmark itself.
