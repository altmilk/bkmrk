// Site-specific address rules. The detector works without them; a hint only
// refines a post's address, id, and time.
import { hostPostSite, type PostSite } from "@bkmrk/core/posts";
import { one, rootOf } from "./dom.ts";
import { snowflakeTime } from "./text.ts";

export interface SiteHints {
  site: PostSite;
  /** Reads a post's own address; `undefined` when `url` isn't one. */
  item(url: URL): { permalink: string; id: string } | undefined;
  /** The time an id encodes, in milliseconds since the Unix epoch. */
  idTime?(id: string): number | undefined;
  /** Whether a handle without a domain belongs to the page's host, as a Mastodon account does. */
  localHandles?: true;
  /**
   * Reads a post's address from an attribute value such as LinkedIn's
   * `urn:li:activity:<id>`. `weak` means another value may name it better.
   */
  named?(value: string, origin: string): { permalink: string; id: string; weak?: true } | undefined;
}

/** Twitter's id epoch. */
const X_EPOCH = 1_288_834_974_657;
const TID_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";

/** An AT Protocol record key's time: 13 base32 characters whose top bits count microseconds. */
function tidTime(id: string): number | undefined {
  if (!/^[2-7a-z]{13}$/.test(id)) return undefined;
  let value = 0n;
  for (const character of id) value = (value << 5n) | BigInt(TID_ALPHABET.indexOf(character));
  const time = Number(value >> 10n) / 1000;
  return time > Date.UTC(2020, 0, 1) && time < Date.UTC(2200, 0, 1) ? Math.floor(time) : undefined;
}

/** Decodes the post id in a comment box's key: a base64 protobuf message with the id as a zigzag varint in field 1 (activity) or 2 (ugcPost). */
function commentToolsItem(value: string, origin: string): { permalink: string; id: string } | undefined {
  const key = /^([A-Za-z0-9_+/-]{8,64})-replaceableCommentTools/.exec(value)?.[1];
  if (key === undefined) return undefined;
  let bytes: number[];
  try {
    bytes = [...atob(key.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(key.length / 4) * 4, "="))].map((character) => character.charCodeAt(0));
  } catch {
    return undefined;
  }
  let at = 0;
  const varint = (): bigint | undefined => {
    let result = 0n;
    for (let shift = 0n; at < bytes.length && shift < 70n; shift += 7n) {
      const byte = bytes[at++] as number;
      result |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return result;
    }
    return undefined;
  };
  const outer = varint();
  if (outer === undefined || (outer & 7n) !== 2n) return undefined;
  const kind = outer >> 3n === 1n ? "activity" : outer >> 3n === 2n ? "ugcPost" : undefined;
  if (kind === undefined || varint() === undefined || varint() !== 8n) return undefined;
  const raw = varint();
  if (raw === undefined) return undefined;
  const id = String((raw >> 1n) ^ -(raw & 1n));
  return /^\d{10,20}$/.test(id) ? { permalink: `${origin}/feed/update/urn:li:${kind}:${id}/`, id } : undefined;
}

export const HINTS: Partial<Record<PostSite, SiteHints>> = {
  // https://x.com/<handle>/status/<id>
  x: {
    site: "x",
    idTime: (id) => snowflakeTime(id, X_EPOCH),
    item(url) {
      const match = /^\/([A-Za-z0-9_]{1,15}|i(?:\/web)?)\/status\/(\d{1,20})(?:\/|$)/.exec(url.pathname);
      if (match === null) return undefined;
      return { permalink: `${url.origin}/${match[1] as string}/status/${match[2] as string}`, id: match[2] as string };
    },
  },
  // https://bsky.app/profile/<handle or DID>/post/<rkey>
  bluesky: {
    site: "bluesky",
    idTime: tidTime,
    item(url) {
      const match = /^\/profile\/([^/]{1,253})\/post\/([a-z0-9]{1,64})\/?$/.exec(url.pathname);
      if (match === null) return undefined;
      return { permalink: `${url.origin}/profile/${match[1] as string}/post/${match[2] as string}`, id: match[2] as string };
    },
  },
  // https://<instance>/@<account>/<id>, and GoToSocial's https://<instance>/@<account>/statuses/<ULID>
  mastodon: {
    site: "mastodon",
    localHandles: true,
    item(url) {
      const match = /^\/@([^/]{1,300})\/(\d{1,20})\/?$/.exec(url.pathname);
      if (match !== null) return { permalink: `${url.origin}/@${match[1] as string}/${match[2] as string}`, id: match[2] as string };
      const status = /^\/@([^/]{1,300})\/statuses\/([0-9A-HJKMNP-TV-Z]{26})\/?$/.exec(url.pathname);
      return status === null ? undefined : { permalink: `${url.origin}/@${status[1] as string}/statuses/${status[2] as string}`, id: status[2] as string };
    },
  },
  // https://www.threads.com/@<handle>/post/<code>
  threads: {
    site: "threads",
    item(url) {
      const match = /^\/@([A-Za-z0-9_.]{1,64})\/post\/([A-Za-z0-9_-]{1,64})(?:\/|$)/.exec(url.pathname);
      if (match === null) return undefined;
      return { permalink: `${url.origin}/@${match[1] as string}/post/${match[2] as string}`, id: match[2] as string };
    },
  },
  // https://www.reddit.com/r/<sub>/comments/<id>/<slug>/ and …/comments/<id>/comment/<comment id>/
  reddit: {
    site: "reddit",
    item(url) {
      const match = /^\/r\/([A-Za-z0-9_]{1,64})\/comments\/([a-z0-9]{1,16})(?:\/([^/]{0,300}))?(?:\/([a-z0-9]{1,16}))?\/?$/.exec(url.pathname);
      if (match === null) return undefined;
      const [, sub = "", post = "", slug = "", comment] = match;
      if (slug === "comment" && comment !== undefined) return { permalink: `${url.origin}/r/${sub}/comments/${post}/comment/${comment}/`, id: comment };
      if (comment !== undefined) return { permalink: `${url.origin}/r/${sub}/comments/${post}/comment/${comment}/`, id: comment };
      return { permalink: `${url.origin}/r/${sub}/comments/${post}/${slug === "" ? "" : `${slug}/`}`, id: post };
    },
  },
  // https://news.ycombinator.com/item?id=<id>
  hackernews: {
    site: "hackernews",
    item(url) {
      const id = url.pathname === "/item" ? url.searchParams.get("id") : null;
      return id !== null && /^\d{1,12}$/.test(id) ? { permalink: `${url.origin}/item?id=${id}`, id } : undefined;
    },
  },
  // https://www.linkedin.com/feed/update/urn:li:activity:<id>/
  linkedin: {
    site: "linkedin",
    idTime: (id) => snowflakeTime(id, 0),
    named(value, origin) {
      const tools = commentToolsItem(value, origin);
      if (tools !== undefined) return tools;
      // A comment's urn names the post it answers, as `urn:li:comment:(activity:<id>,<comment id>)`.
      const match = /(?<![A-Za-z0-9])urn:li:(activity|ugcPost|share):(\d{10,20})\b/.exec(value) ?? /(?<![A-Za-z0-9])urn:li:comment:\((activity|ugcPost):(\d{10,20}),/.exec(value);
      if (match !== null) return { permalink: `${origin}/feed/update/urn:li:${match[1] as string}:${match[2] as string}/`, id: match[2] as string };
      // The share or content id sits in a translation key; the content id is the post's address only when nothing names its activity.
      const share = /\bshareId=(\d{10,20})\b/.exec(value)?.[1];
      if (share !== undefined) return { permalink: `${origin}/feed/update/urn:li:share:${share}/`, id: share };
      const content = /\buserGeneratedContentId=(\d{10,20})\b/.exec(value)?.[1];
      return content === undefined ? undefined : { permalink: `${origin}/feed/update/urn:li:ugcPost:${content}/`, id: content, weak: true };
    },
    item(url) {
      const feed = /^\/feed\/update\/urn:li:(activity|ugcPost|share):(\d{10,20})\/?$/.exec(url.pathname);
      const post = /^\/posts\/[^/]*-(activity|ugcPost|share)-(\d{10,20})-[^/]*\/?$/.exec(url.pathname);
      const match = feed ?? post;
      if (match === null) return undefined;
      return { permalink: `${url.origin}/feed/update/urn:li:${match[1] as string}:${match[2] as string}/`, id: match[2] as string };
    },
  },
};

export function isMastodonPage(document: Document): boolean {
  const root = rootOf(document);
  if (root === null) return false;
  if (one(root, 'link[rel="alternate"][type="application/activity+json"]') !== null) return true;
  const markers = ["div#mastodon", "body.app-body", 'script#initial-state[type="application/json"]', 'meta[name="applicationServerKey"]'];
  return markers.filter((selector) => one(root, selector) !== null).length >= 2;
}

export function hintsFor(document: Document, url: URL, enabled = true): { site: PostSite; hints?: SiteHints } {
  const site = hostPostSite(url.hostname) ?? (isMastodonPage(document) ? "mastodon" : "other");
  const hints = enabled ? HINTS[site] : undefined;
  return { site, ...(hints !== undefined && { hints }) };
}
