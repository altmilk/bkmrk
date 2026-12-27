/** Where a post was read: a site with a reader of its own, or `other` for a post a page publishes as schema.org data. Mastodon covers every instance. */
export type PostSite = "x" | "bluesky" | "mastodon" | "threads" | "reddit" | "hackernews" | "linkedin" | "other";

export const POST_SITES: readonly PostSite[] = ["x", "bluesky", "mastodon", "threads", "reddit", "hackernews", "linkedin", "other"];

/** Mastodon instances and other sites have no entry, so their posts' permalinks must be on the page's own host. */
export const POST_HOSTS: Readonly<Partial<Record<PostSite, readonly string[]>>> = {
  x: ["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"],
  bluesky: ["bsky.app"],
  threads: ["threads.com", "www.threads.com", "threads.net", "www.threads.net"],
  reddit: ["reddit.com", "www.reddit.com", "old.reddit.com", "new.reddit.com", "np.reddit.com", "sh.reddit.com"],
  hackernews: ["news.ycombinator.com"],
  linkedin: ["linkedin.com", "www.linkedin.com"],
};

export function hostPostSite(hostname: string): PostSite | undefined {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  for (const site of POST_SITES) if (POST_HOSTS[site]?.includes(host) === true) return site;
  return undefined;
}

function hostnameOf(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  const url = new URL(address);
  return url.protocol === "http:" || url.protocol === "https:" ? url.hostname.replace(/\.$/, "") : undefined;
}

/**
 * Whether a page may name `permalink` as one of its posts: on the page's host,
 * or on another host of the same site (`POST_HOSTS`). This keeps a page from
 * naming another site's address as its post.
 */
export function onPostSite(permalink: string, page: string): boolean {
  const host = hostnameOf(permalink);
  const pageHost = hostnameOf(page);
  if (host === undefined || pageHost === undefined) return false;
  if (host === pageHost) return true;
  const site = hostPostSite(pageHost);
  return site !== undefined && hostPostSite(host) === site;
}
