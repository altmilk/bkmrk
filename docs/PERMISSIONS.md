# Permissions

What the extension asks the browser for, and why.

| Permission | Browser | Why |
|---|---|---|
| `activeTab` | both | The address and title of the tab the user saves, and one capture of it as the thumbnail |
| `scripting` | both | Reads the saved tab's text and icon at the moment of saving or Update from page, and each tab's after Save all tabs with page text |
| `unlimitedStorage` | both | Room past the browser's usual storage limit, and no eviction |
| `alarms` | both | Scheduled rules, automatic backups, link checks, and giving up `tabs` and all sites after a stopped save |
| `contextMenus` | both | "Save link to bkmrk" and "Save page to bkmrk" |
| `offscreen` | Chrome | Hosts the rule sandbox and the search engine's worker, and makes backup files' addresses |

Optional, asked for in the click that turns the feature on:

| Permission | Asked when | Given up when |
|---|---|---|
| `bookmarks` | Import from this browser | The import ends, the page closes, or the background starts |
| `tabs` | Save all tabs; the saved mark turns on | The save ends or its wait ends, and the saved mark is off |
| `downloads` | Automatic backups turn on; Back up now | Backups turn off |
| `http://*/*`, `https://*/*` | A rule's network access turns on; Allow access to all sites; Save all tabs with page text; Check links turns on | No tab save waits for it or reads pages, Check links is off, and either the rule editor didn't ask for it or no rule has network access |

## Firefox's data consent

In Firefox, bkmrk also needs the user's consent to the types of data a feature
sends to other servers (`data_collection_permissions` in the manifest, all
optional; `apps/extension/lib/data-types.ts`). The click that asks for all sites
asks for them too. One prompt names whatever is missing of both, and none appears
when the extension holds both.

| Feature | Types | Why |
|---|---|---|
| Check links | `bookmarksInfo`, `browsingActivity` | A check sends a bookmarked page's address to its own site |
| A rule's network access | Those, `personalCommunications`, `websiteContent` | A rule can send anything it reads: the address, title, notes, tags, page text, and saved posts, signed-in pages' included |

No other request of bkmrk's carries data from the library: a page's icon and
preview image load from the page, and carry none of it. Open archived copy is a
link: when the user clicks it, the browser opens the Internet Archive's page for the
bookmark's address. Without the consent, or in a Firefox that
can't ask for it, bkmrk sends nothing for the feature. Refusing it for
Check links turns the setting off. Consent for one rule covers every rule with
network access, and Check links. bkmrk never gives the consent back, so Firefox
keeps it after both features are off; the user can take it back in the extension's
Permissions and data tab. Chrome has no such consent.

## The manifest

The manifest has no host permissions or content scripts, sets `incognito` to
`not_allowed`, and declares the `bk` omnibox keyword, which takes no
permission. `apps/extension/e2e/manifest.ts` holds these grants, and the e2e
suite, `firefox:smoke`, and `check:store` fail on any other.
