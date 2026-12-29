---
title: Network access
description: What a rule's network access allows, and what access to all sites adds.
---

A rule starts without network access: it has no `fetch` and reads only the bookmark bkmrk passes it.

It can still set a bookmark's address. When you open that bookmark, the browser requests the address, with anything the rule put in it. With [Check links](/link-health/) on, bkmrk requests it too, and the rule can read the result as `bookmark.link`.

## Turn it on

Set **Network** to **On** in the rule editor. The rule then has `fetch`, and its requests can carry anything it reads: the bookmark's address, title, notes, tags, and page text. Turn it on only for rules you trust with that.

Recipes, [rule files](/rules/files/), and rules in a bkmrk export all start without network access.

## Access to all sites

When you turn on a rule's network access, the browser asks you to give bkmrk access to all sites.

- **With it**, the rule reads any public server's status and response.
- **Without it**, the rule reads only responses the server lets every site read. Any other response is an error, so the rule can't tell a page that's there from one that isn't. **Allow access to all sites** in the rule editor asks again.

Rules can't run in the pages you visit. The access doesn't change which addresses a rule can fetch, and rules still can't follow redirects.

bkmrk gives up the access once no rule has network access, **Check links** is off, and no Save all tabs is reading pages.

### When Check links or Save all tabs has the access

[Check links](/link-health/) and [Save all tabs with page text](/saving/#with-page-text) use the same access. Rules can't use it until you allow it for them: turn on a rule's **Network** or click **Allow access to all sites**. bkmrk then asks "Let rules read responses from all sites?", and **Allow** lets them.

Until you do, a rule's requests get no more than they would without the access, and sometimes less:

- A response the server doesn't let every site read fails with a cross-origin error, though the request still reached the server. So does a redirect.
- The rule sees only the headers browsers show every site, such as `content-type` and `last-modified`, and not `etag`.
- Only these request headers go out: `accept`, `accept-language`, `content-language`, and a `range` with a start and an end, each given once and up to 128 characters. A request with any other header fails before it's sent.

Every rule can read what Check links found, as `bookmark.link`, even without network access: the status and, with **Follow redirects** on, the site and path a redirect led to.

## Your consent in Firefox

Firefox also asks for your consent to what a rule can send: bookmarks information, browsing activity, personal communications, and website content. That covers everything a rule reads, such as your notes and the text of pages you saved while signed in. Firefox's prompt says the extension wants to collect it. We don't receive it; a rule's requests go only to the addresses its code requests.

Firefox asks in one prompt for whatever is missing of this and the access to all sites, so you allow all of it or none. If you deny the consent, **Network** stays off. When bkmrk already has both, Firefox doesn't ask.

Consent you give for one rule covers every rule with **Network** on. It also covers [Check links](/link-health/): checks that were paused because you hadn't answered start once you consent for a rule.

Without your consent, no rule with network access runs, not even in **Test**, and each says it needs it. **Allow** asks again.

Firefox keeps your consent after you turn **Network** off for every rule. bkmrk then sends nothing for rules, and Firefox doesn't ask again if you turn it back on. To take your consent back, open bkmrk in Firefox's Add-ons Manager and choose **Permissions and data**.

## What a request can do

- `GET` or `HEAD` to an `http:` or `https:` address, with at most 20 headers.
- At most 10 requests for each bookmark, each up to 10 s, with a response body of up to 1,048,576 characters.
- No cookies or other credentials.
- No redirects. A response that redirects fails the request.
- No addresses on this device or a local or private network, such as `localhost` or `jenkins.svc`, and no host written as an IP address. These fail with a `permission` error.
- In Firefox, `http:` requests go out as `https:`.

The [reference](/rules/reference/#fetch) describes `fetch` and its response in full.
