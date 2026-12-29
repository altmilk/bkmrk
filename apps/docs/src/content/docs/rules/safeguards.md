---
title: Safeguards
description: "What keeps a rule from damaging your library: tests, all-or-nothing runs, your edits, the removal limit, pausing, and Undo."
---

## Test before you apply

**Test** lists every change the rule would make, without changing anything. You can **Apply** only after a test of the code as it stands. If the code or your bookmarks changed after the test, the editor asks for a new one.

**Apply** runs the rule again. A rule that reads the clock or `Math.random()` can make other changes than the test showed.

## All or nothing

A run makes all of its changes or none of them. It changes nothing if you cancel it, if the rule's code or permissions change while it runs, if the rule times out on 3 bookmarks in a row, or if the run goes past its [time budget](/rules/limits/#stopping-a-whole-run).

A rule's changes never start other rules.

## Your edits win

A save rule never overwrites what you changed after the save: a title, note, address, star, tag, or collection, or that you archived the bookmark. A tag you took off stays off, and what you undid stays undone. A save rule doesn't remove a bookmark you changed since the save.

A scheduled rule keeps only the edits you make while it runs. It can change what you edited before that.

## Addresses stay on their site

An automatic run never moves a bookmark to another site. It skips a bookmark whose new address has another host name, and the rules list says how many it skipped. `www.example.com` and `example.com` count as one site, but `m.youtube.com` and `www.youtube.com` don't.

**Test** lists each move, and **Apply** and **Run rule…** do make them.

## The removal limit

An automatic run that would remove more than 50 bookmarks changes nothing and counts as a failure. A rule's scheduled runs together remove at most 50 bookmarks in 24 hours. A run that would go over that changes nothing and tries again next time, without counting as a failure. Archiving isn't removing.

## Pausing after failures

After 3 failed automatic runs in a row, bkmrk pauses the rule on that device. The rules list and the editor say why. Fix the rule, then choose **Resume**. You can still run a paused rule yourself.

A run fails when:

- the rule fails on every bookmark
- the run stops early, or has too many changes to apply
- it would remove more than 50 bookmarks
- the collection or saved search it runs on is gone, or the saved search has a problem
- the browser interrupts it twice

A run's time budget is a minute plus a second per bookmark. A slow rule with network access can run past that on a big **Save all tabs**. The bookmarks stay saved, and you can use **Run rule…** on them afterward.

## Undo

Each run that changes something is one entry in History under the rule's name, and **Undo** reverts all of it, including collections the rule created. Anything you edited after the run keeps your value. The popup also offers **Undo** for each save rule that ran on the page.

## What rules can't do

- A rule doesn't run on its own until you turn on its **On** switch. That includes recipes and imported rules.
- Rules can't change rules, saved searches, or page text.
- No schedule runs more often than hourly.
- Rules run in a sandbox. They can't reach your tabs, the extension, or, unless you turn on [network access](/rules/network/), the network.
