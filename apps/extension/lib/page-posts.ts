import type { PostPattern } from "@bkmrk/core/patterns";
import { browser } from "wxt/browser";
import type { PostCandidate } from "./posts/types.ts";
import { POSTS_CHUNK, POSTS_PORT, type CollectorReply } from "./posts-protocol.ts";
import type { PostSaveOptions, PostsSaved } from "./protocol.ts";

function send(posts: readonly PostCandidate[], save: PostSaveOptions & { pattern?: PostPattern; key: string }): Promise<PostsSaved | "refused" | undefined> {
  return new Promise((resolve) => {
    const port = browser.runtime.connect({ name: POSTS_PORT });
    let next = 0;
    const chunk = () => {
      if (next < posts.length) port.postMessage({ type: "posts", posts: posts.slice(next, next + POSTS_CHUNK) });
      else port.postMessage({ type: "save", ...save });
      next += POSTS_CHUNK;
    };
    port.onMessage.addListener((message: CollectorReply) => {
      if (message.type === "held") chunk();
      else {
        resolve(message.type === "saved" ? message.result : "refused");
        port.disconnect();
      }
    });
    port.onDisconnect.addListener(() => resolve(undefined));
    chunk();
  });
}

/**
 * The browser can stop the background at any time, so a port that closes
 * before the reply sends everything again with the same key, and the
 * background answers a save it already wrote with what it wrote. `undefined`
 * when no attempt got a reply or the background refused the posts.
 */
export async function sendPosts(posts: readonly PostCandidate[], save: PostSaveOptions & { pattern?: PostPattern; key: string }): Promise<PostsSaved | undefined> {
  let result: PostsSaved | "refused" | undefined;
  for (let attempt = 0; attempt < 3 && result === undefined; attempt++) result = await send(posts, save);
  return result === "refused" ? undefined : result;
}
