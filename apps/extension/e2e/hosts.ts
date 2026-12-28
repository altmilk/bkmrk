// Names the test browsers resolve to 127.0.0.1: Chrome through
// `--host-resolver-rules` (`fixtures.ts`), Firefox through the
// `network.dns.localDomains` pref (`scripts/firefox-smoke.ts`).

/** A public name, for servers that rules may fetch from; rules may not fetch 127.0.0.1. */
export const RULE_HOST = "rules.example.com";

/** Names on this device or a local network, which rules may not fetch. Each reaches the tests' servers, so a request that isn't refused shows. */
export const LOCAL_HOSTS = [
  "localhost.localdomain",
  "a.localhost.localdomain",
  "localhost6",
  "localhost6.localdomain6",
  "printer.local",
  "nas.lan",
  "router.home",
  "nas.home.arpa",
  "wiki.corp",
  "portal.intranet",
  "files.private",
  "app.test",
  "www.example",
  "x.invalid",
  "x.alt",
  "intranet",
  "jenkins.svc",
  "kubernetes.default.svc",
];

/**
 * Real sites' hosts that the tests' post server answers at, since the extension
 * matches these hosts exactly. The extension knows nothing of this list.
 */
export const POST_HOSTS = ["x.com", "twitter.com", "bsky.app", "mastodon.social", "www.threads.com", "www.reddit.com", "old.reddit.com", "news.ycombinator.com", "www.linkedin.com", "chirp.example", "murmur.example", "www.youtube.com", "vimeo.com", "github.com", "gist.github.com", "gitlab.com", "codeberg.org", "pastebin.com", "arxiv.org", "journals.plos.org", "journal.example", "stackoverflow.com", "math.stackexchange.com", "meta.discourse.org", "kettle.example", "lobste.rs", "forum.example", "community.example", "www.goodreads.com", "ledger.example", "bookshop.org", "letterboxd.com", "www.themoviedb.org", "www.netflix.com", "lanternmoth.bandcamp.com", "charts.example", "www.discogs.com", "nightshift.example", "rss.com", "oldshop.example", "luma.com", "www.eventbrite.com", "lanternconf.example", "gullwinghotels.example", "tidepantry.example", "harboreats.example", "harborguide.example", "apps.microsoft.com", "tidewriter.example", "jobs.ashbyhq.com", "jobs.lever.co", "job-boards.greenhouse.io", "harborbusiness.example"];

export const LINK_LABELS = [
  "ok",
  "gone",
  "removed",
  "chain",
  "signin",
  "elsewhere",
  "loop",
  "private",
  "lan",
  "refresh",
  "hijack",
  "head",
  "slow",
  "big",
  "big-title",
  "big-header",
  "soft",
  "parked",
  "busy",
  "down",
  "wall",
  "tls",
  "refused",
  "slash",
  "www",
  "portal-a",
  "portal-b",
  "portal-c",
  "portal-d",
] as const;

/** Each site is a registrable domain of its own, so the checks' per-site pause and cap don't slow the tests. */
export function linkHost(label: string): string {
  return `${label}-links.net`;
}

/**
 * `www.example.org` is another site's home page that a redirect ends at.
 * `home-router.net` is a public name that leads to a device on this machine, as
 * an attacker's DNS can point a name at a router.
 */
export const LINK_HOSTS = [...LINK_LABELS.flatMap((label) => [linkHost(label), `www.${linkHost(label)}`]), "www.example.org", "home-router.net"];

/** A site Chrome bars extensions from. No test server answers at it. */
export const STORE_HOST = "chromewebstore.google.com";
