# bkmrk privacy policy

Effective December 27, 2026.

bkmrk is a bookmark manager that runs in your browser. It has no server and no
accounts. Altmilk Labs LLC, which makes bkmrk, receives none of your data.

## What bkmrk stores, and where

Everything stays in your browser's storage for the bkmrk extension, on your
device:

- Your bookmarks: address, title, notes, tags, collections, and whether each is
  starred or archived.
- The readable text of each page you save, for full-text search.
- A small icon and a thumbnail of each page you save from its tab. bkmrk takes
  them when you save the page, and again only when you click Update from page.
- The details of a recipe, product, article, video, repository, snippet, paper,
  question, discussion, book, movie, podcast, music, event, place, app, or job
  page you save from its tab.
- The social posts you save from a page, with their author, text, time, and
  counts.
- What posts look like on each site where you picked a post: the site's
  host and the tag names, roles, and attributes of a post's block.
- What Check links found for each bookmark, if you turn it on.
- The history of the last 90 days of changes, so you can undo them. However old
  it is, bkmrk also keeps the change that set each bookmark's current page text,
  with the other values that change set, such as a saved page's title and
  address.
- Your rules, saved searches, settings, and the search index.

A bookmark you remove stays in storage so you can restore it. bkmrk erases its
page text, details, icon, and thumbnail 30 days after you remove it. You can
also remove a bookmark's page text, details, or thumbnail in its pane at any
time. Erased text can stay in the browser's own storage files until
the browser cleans them up.

bkmrk doesn't run in private windows.

### Thumbnails

A page with a password field, or with text in the field you were typing in, gets
no thumbnail, since it would show what you typed. To stop taking thumbnails, turn
off Save thumbnails in the popup's More menu. That keeps the ones already stored,
which you can remove one by one in a bookmark's pane.

### Page details

Details are things like a recipe's ingredients, a product's price, a paper's
authors and abstract, a question and one of its answers, a thread's opening post,
an event's time and venue, a business's street, phone, and hours, or a job's
employer and pay. bkmrk reads them when you save the page or click Update from
page, and never fetches anything for them. They come from the page's own
structured data and citation tags, a code host's repository or snippet page, a
Q&A site's question page, or a Lobsters story's page.

bkmrk never reads an email field, map coordinates, or a person's address or phone,
and keeps no street or phone for a home. It keeps a description as the page
wrote it, so it can include anything the page put there.

### Social posts

bkmrk reads posts from the page in the open tab when you save them, without
scrolling, clicking, or loading anything. While it collects posts, the page shows
only a count. You choose and save in bkmrk's popup, so nothing from your library
appears in the page.

### Automatic backups

If you turn on automatic backups, bkmrk saves a copy of your library, with page
text, in the bkmrk folder of your downloads folder, one file for each day it runs.
It keeps the newest 7 and deletes older ones. In Firefox, it can delete only those
it wrote since Firefox started. The other files stay until you delete them. Old
backups still have page text you've since removed from bkmrk.

### Mark saved pages on the toolbar button

If you turn on this setting, bkmrk reads the address of the tab you're looking at
each time it changes, compares it with your saved bookmarks on your device, and
shows a check on its toolbar button when one matches. It doesn't store, log, or
send anything it reads.

### Save all tabs with page text

If you turn on With page text in Save all tabs, the browser asks for access to all
sites for that save. bkmrk then reads the text, details, icon, and preview image
of each tab it just saved that is loaded and still shows the saved page. It takes
no screenshot, and doesn't load, reload, or switch to any tab.

That includes pages you're signed in to, so the saved text can include what those
pages show you. bkmrk gives the access up when it finishes reading, unless a rule
with network access or Check links still uses it.

## What leaves your device

bkmrk sends nothing to us. It makes requests only in the three cases below.

### Icons and preview images

When you save a page from its tab, click Update from page, or save all tabs with
page text, bkmrk reads the page's icon. If it has no screenshot of the page, it
also reads the page's preview image. It loads them from inside the page, as the
page would, and the browser often answers from its cache. These requests go only
to the servers the page names and carry nothing from your library.

### Check links

Check links is off until you turn it on in Settings. The browser then asks for
access to all sites, and bkmrk visits each bookmarked page's address about once a
month to find the ones that are gone. It visits a page sooner when the last check
found a problem or when you click Check now. It keeps what it found on your device
only, outside History, exports, and backups.

- bkmrk requests the page's own address, as your browser would when you open it,
  but without cookies, other credentials, or a referrer. It sends nothing else
  about your library.
- When an address redirects, bkmrk tries up to four versions of it (https, with or
  without `www.`, with or without a slash at the end). It doesn't request the
  address it redirects to, so the site learns only that someone visited that address
  from your connection.
- To tell a lost connection from a broken site, bkmrk may also visit one or two of
  your other bookmarks that worked before, and the home page of a site whose page
  shows a not-found page.
- bkmrk never checks a local or private address.

Follow redirects, a separate setting that is off by default, also finds pages that
moved. With it on, bkmrk follows a redirect to its target. A site you bookmarked
can then make bkmrk request a page from another server, including a device on your
network that a public name leads to. The site can tell from when bkmrk checks again
whether that server answered.

### Rules with network access

Network access is off for every rule until you turn it on for that rule. The rule's
requests then go from your browser straight to the addresses its code requests. They
carry no cookies or other credentials, but they can include anything the rule reads,
such as a bookmark's address or text.

A rule without network access can still change a bookmark's address. Opening that
bookmark then sends your browser to the address the rule set.
With Check links on, bkmrk visits it too.

### Things you send yourself

- **Open archived copy** opens the Internet Archive's page for a bookmark's address
  when you click it. Nothing contacts the Internet Archive otherwise.
- **Export** and backups save files to your device through your browser's downloads.
  Files you import are read in your browser and never uploaded.
- **Copy** puts the bookmarks you choose on your clipboard, with their page text
  when you include it. What you paste, and where, is up to you.
- **Write with AI** copies a prompt to your clipboard. It includes the rule API and the
  field names and value types of a few bookmarks, not their content. It goes only
  where you paste it.

bkmrk has no analytics, no tracking, no advertising, and no crash reporting.

### Your consent in Firefox

Firefox asks for your consent before Check links or a rule can send anything. It
asks for the consent and the access to all sites in one prompt, and doesn't ask
for anything bkmrk already has. The consent covers:

- For Check links: bookmarks information and browsing activity. These cover the
  addresses it visits.
- For rules with network access: those two, personal communications, and website
  content. These cover what a rule can read, such as your notes and the text of
  your saved pages.

Firefox's prompt says the extension wants to collect this data. We receive none of
it: it goes only to the sites Check links visits and the addresses a rule's code
requests.

If you don't consent, Check links stays off and rules with network access don't
run. Consent you give for one rule covers every rule with network access. It also
covers Check links: checks that were paused because you hadn't answered start once
you consent for a rule.

Firefox keeps your consent after you turn Check links and every rule's network
access off, and bkmrk then sends nothing for them. You can take it back at any time:
in Firefox's Add-ons Manager, open bkmrk and choose Permissions and data. Check links
then turns off, and those rules stop.

## How bkmrk uses your data

bkmrk uses your data only to store, search, and change your bookmarks. Nobody at
Altmilk Labs can read it, and we never sell it or use it for ads. bkmrk's use of your
data complies with the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including its Limited Use requirements.

## Permissions

| Permission | Why |
|---|---|
| `activeTab` | Lets bkmrk read the tab you save: its address, title, and page, and one capture of it as the bookmark's thumbnail |
| `scripting` | Reads the text, details, posts, icon, and preview image of the page you save, in that tab only, and of the tabs Save all tabs just saved when you turn on With page text |
| `unlimitedStorage` | Lets your library grow past the browser's usual storage limit, and keeps the browser from clearing it to free space |
| `alarms` | Wakes bkmrk to run scheduled rules, automatic backups, and link checks, and to give up the tabs permission and access to all sites after Save all tabs |
| `contextMenus` | Adds "Save link to bkmrk" and "Save page to bkmrk" to the right-click menu |
| `offscreen` | Chrome only: runs rules in a sandbox, runs the search engine, and builds backup files |
| `bookmarks` | Optional: asked for when you import this browser's bookmarks, then given up |
| `downloads` | Optional: asked for when you choose Daily or Weekly backups or click Back up now, and given up when you turn backups off |
| `tabs` | Optional: asked for when you save all tabs, and given up after. Also asked for when you turn on Mark saved pages on the toolbar button, and given up when you turn it off |
| `http://*/*`, `https://*/*` | Optional: asked for when you turn on a rule's network access, save all tabs with page text, or turn on Check links. Given up once no rule has network access, the tabs are read, and Check links is off |

In Firefox, bkmrk also asks for your consent to what Check links and rules with
network access send, as Your consent in Firefox describes.

## Deleting your data

Remove the extension, and the browser deletes everything bkmrk stored in it. If you
want to keep a copy, export first from Import and export. Backup files in your
downloads folder stay until you delete them.

## Contact

support@bkmrk.app
