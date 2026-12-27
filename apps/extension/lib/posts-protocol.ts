// Messages between the page, the popup, and the background for collecting
// posts as the user scrolls and for picking a post. Every decision is made in
// the popup, which connects to the script in the tab with a `COLLECT_PORT` or
// `PICK_PORT` port.
//
// On Save, the script connects a `POSTS_PORT` port and sends the posts in
// chunks of at most `POSTS_CHUNK`, each after the background answers `held` to
// the one before, then `save`. The background takes the page's address from
// the port's sender, never from a message, and writes every post in one
// transaction or none. A port that disconnects before `save` drops what it
// held. When no reply came, the script sends everything again with the same
// key, so a save already written answers with what it wrote.
import type { PostPattern } from "@bkmrk/core/patterns";
import type { PostSaveOptions, PostsSaved } from "./protocol.ts";

export const POSTS_PORT = "bkmrk-posts";
export const POSTS_CHUNK = 200;

export const SAVE_KEY_LENGTH = 64;

export type CollectorMessage = { type: "posts"; posts: unknown[] } | ({ type: "save"; key: string; pattern?: PostPattern } & PostSaveOptions);

/** `refused`: the posts went past the limits, or a message didn't read; nothing was written. */
export type CollectorReply = { type: "held"; count: number } | { type: "saved"; result: PostsSaved } | { type: "refused" };

export const COLLECTOR = "bkmrkCollectPosts";
export const PICKER = "bkmrkTeachPosts";

export const COLLECT_PORT = "bkmrk-collect";
export const PICK_PORT = "bkmrk-pick";

/** `paused`: the tab shows another page than the one collecting started on. `stopped`: after 30 minutes or at `MAX_POSTS`. */
export interface CollectState {
  type: "state";
  count: number;
  state: "running" | "paused" | "stopped";
  options: PostSaveOptions;
}

/** `missed`: the last click found nothing the page repeats. */
export interface PickState {
  type: "state";
  chosen?: { blocks: number; posts: number; index: number; wider: boolean; narrower: boolean };
  missed?: true;
  options: PostSaveOptions;
}

/** Save names the count the popup showed, and for the picker the choice (`index`). */
export type SessionCommand = { type: "save"; count: number; index?: number; key: string; options: PostSaveOptions } | { type: "cancel" } | { type: "wider" } | { type: "narrower" };

/** `changed`: the posts differ from the count the popup showed. `failed`: no save reached the background. */
export type SessionReply = { type: "saved"; result: PostsSaved } | { type: "changed" } | { type: "failed" };

export type SessionEvent = { type: "postSessionEvent"; event: "count"; count: number } | { type: "postSessionEvent"; event: "ended" };

function posts(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "post" : "posts"}`;
}

export function savedPostsText(result: PostsSaved): string {
  if (result.status !== "saved") return result.status === "missing" ? "That collection was removed. Nothing was saved." : "No posts to save.";
  const { saved, existing, collection } = result;
  const already = existing === 0 ? "" : ` ${existing.toLocaleString("en-US")} already saved.`;
  if (saved === 0) return existing === 1 ? "That post is already saved." : `All ${posts(existing)} are already saved.`;
  return `Saved ${posts(saved)}${collection === undefined ? "" : ` to ${collection}`}.${already}`;
}
