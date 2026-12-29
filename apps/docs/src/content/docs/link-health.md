---
title: Link health
description: How bkmrk finds bookmarks whose pages are gone or moved, what the checks send, and what they can't tell.
---

Pages disappear. With **Check links** on, bkmrk visits your bookmarked pages about once a month and tells you which ones are gone.

## Turning it on

Turn on **Check links** in **Settings**, under **Link health**. It's off until you do. The browser asks you to give bkmrk access to all sites, because a check has to reach every site you bookmarked. If you decline, the switch stays off, and **Allow** asks again.

Firefox also asks for your consent to send bookmarks information and browsing activity: the addresses bkmrk visits. Firefox asks for the consent and the access in one prompt, and doesn't ask for anything bkmrk already has. The prompt says the extension wants to collect the data. We don't receive it. Each address goes to its own site.

If Settings says link checks are paused, click **Allow** to consent. If you deny it, **Check links** turns off. If you don't answer and later consent for a [rule's network access](/rules/network/#your-consent-in-firefox), the paused checks start, since that consent covers them too.

Firefox keeps your consent after you turn **Check links** off, though bkmrk then checks nothing. To take it back, open bkmrk in Firefox's Add-ons Manager and choose **Permissions and data**. If **Check links** is on, it turns off.

Turning it off stops every check. bkmrk gives up the access unless a rule or a running Save all tabs with page text still needs it. The setting belongs to this device.

This access doesn't let your rules read responses from all sites. bkmrk asks you about that separately: see [Network access](/rules/network/#access-to-all-sites).

**Follow redirects**, below **Check links**, is also off until you turn it on. Turn it on to find pages that moved or that lead to a home page. The risk: a site you bookmarked could then send a check to a device on your network, such as your router, and could tell from when bkmrk checks again whether that device answered.

## What a check sends

A check is a visit to the bookmark's address from your browser. The site sees a request with no cookies, no sign-in, and no referrer. It can't tell that you're signed in or which bookmark led there. bkmrk may ask for the address more than once: first for its headers, then for at most 32 KB of the page.

bkmrk makes these extra visits:

- When an address redirects, bkmrk doesn't visit where the redirect leads. It tries up to four versions of the bookmark's own address: with https, with or without `www.`, and with or without a slash at the end.
- With **Follow redirects** on, it follows the redirect instead, so the address the redirect names gets a visit too. bkmrk keeps only the site and path of where it led.
- To tell a lost connection from a broken site, it may visit one or two of your other bookmarks that worked before.
- When a page looks like a not-found page, it visits that site's home page to compare.

bkmrk never checks a local or private address, such as `localhost` or a `.local` name, or an address written as a number, such as `192.168.1.1`. It won't follow a redirect to one either. But a public name can point to a device on your network, and that device then gets the visit.

Nothing else about your bookmarks leaves the device. The checks send nothing to us, to the Internet Archive, or to any other service. The Wayback Machine sees an address only when you click **Open archived copy**.

## When checks run

bkmrk checks while the browser is open, about once an hour, a few bookmarks at a time. Each bookmark gets a check about every 30 days, and a new one gets its first after a week. It takes longer when you have thousands of bookmarks on one site or open the browser only a few hours a day.

bkmrk doesn't check while you're offline or on a data-saving or cellular connection. When many sites fail at once or show the same page, the cause is probably your connection, a Wi-Fi sign-in page, or a network filter. bkmrk ignores those results and checks again later.

**Check all now**, in Settings, checks every bookmark at the same pace. **Status** shows how many links bkmrk has checked, when it checks next, and how many results didn't count.

## What the checks find

bkmrk calls a link broken only after checks on different days agree, so a site that's down for an afternoon doesn't count.

| Shown | What the site did |
|---|---|
| Gone since … | Answered 404 or 410 on two days. For GitHub and similar sites, only 410 counts |
| Shows a “not found” page since … | Showed a not-found page that claims to be a working one, on three days over at least a week |
| Domain parked or for sale since … | Showed a parking or for-sale page on three days over at least a week |
| Not responding since … | Didn't respond on four days over at least 10 days |
| Works | Showed the page |
| Works at … | Redirected, and another version of the address showed the page |
| Now redirects to the home page | Sent a deeper page to the site's front page, on two days; only with **Follow redirects** on |
| Now redirects to … | Sent a deeper page to another site's front page, on two days; only with **Follow redirects** on |
| Moved to … | Redirected to the same new address on two days; only with **Follow redirects** on |

Sometimes a check can't tell. The site asks for sign-in, blocks the check, has a server error, takes too long, or redirects to an address bkmrk won't follow. bkmrk never counts these as broken. It tries again after a day, then less often.

GitHub, GitLab, Bitbucket, Codeberg, and Gitea answer 404 for private pages as well as deleted ones, and bkmrk checks without your sign-in. A 404 there shows "Not found, or private" and never counts as broken, so bkmrk won't notice a deleted repository on those sites.

## Broken links in the manager

**Broken links** in the sidebar lists the broken links that aren't archived. In any list, a marker beside the title shows a broken or moved bookmark.

The bookmark's pane has a **Link** line with what bkmrk found and when, and these actions:

- **Check now** checks the link at once.
- **Update address** changes the bookmark to the new address after you confirm. It warns you when the new address uses http instead of https. **Undo** puts the old one back.
- **Open** opens an address that redirects, so you can see where it goes.
- **Open archived copy** looks for the page in the Wayback Machine.
- **Read** opens the page text bkmrk saved, if it has any.
- **Archive** and **Remove** act on a broken link's bookmark.

To check many at once, choose **Check links now** in the list's **More** menu. It checks the selected bookmarks, or every bookmark the list shows, up to 500.

## Searching

`is:broken` finds broken links, `-is:broken` leaves them out, and `is:moved` finds pages that moved. `is:moved` needs **Follow redirects** on. Both read what this device's checks found.

## Rules

A rule reads what the checks found as `bookmark.link`, for every bookmark, even without network access. It's `null` while **Check links** is off. The [Flag dead links](/rules/recipes/#flag-dead-links) recipe tags broken links this way. See the [Rule reference](/rules/reference/).

## What stays on this device

What the checks found stays on this device. It isn't in History, exports, backups, or sync. Changing a bookmark's address starts its checks over.

## What the checks can't tell

- Your network can make a working page look broken. On a network that filters sites, a blocked site can count as gone, moved, or not answering. Turn **Check links** off there, or don't act on what it finds.
- Some dead pages go unnoticed. bkmrk recognizes not-found and parked pages from English titles and known parking services. It never counts a site as broken when even its home page shows the not-found page.
- Some sites block automated visits, so bkmrk can't check their pages.
- Chrome doesn't let extensions reach the Chrome Web Store. Firefox doesn't let them reach Firefox Add-ons, Mozilla Support, or Firefox account pages. Bookmarks there say "Your browser may not let bkmrk check this site" when a check gets no response, and that never counts as broken.
- "Not responding" has many causes: a missing domain, a refused connection, and a certificate error all look the same.
- In Firefox, an `http:` address never counts as broken. Firefox checks it over `https:`, so a failure usually says only "No response over https".
