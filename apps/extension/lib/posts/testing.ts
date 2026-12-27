import { prepareDetails, type PostDetails } from "@bkmrk/core";
import { readNamedPost, readPosts, type PagePosts } from "./index.ts";
import type { PostCandidate } from "./types.ts";

const frames: HTMLIFrameElement[] = [];

export function unload(): void {
  for (const frame of frames.splice(0)) frame.remove();
}

/** Lets a fixture run inline scripts and styles but load nothing, so its image addresses reach no server. */
const OFFLINE = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">`;

export async function load(html: string): Promise<Document> {
  const frame = document.createElement("iframe");
  frame.style.width = "1000px";
  frame.style.height = "800px";
  frames.push(frame);
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  frame.srcdoc = /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (head) => `${head}${OFFLINE}`) : `${OFFLINE}${html}`;
  document.body.append(frame);
  await loaded;
  return frame.contentDocument as Document;
}

export function stored(post: PostCandidate, address: string): PostDetails | undefined {
  return prepareDetails({ type: "post", ...post }, address) as PostDetails | undefined;
}

export async function posts(html: string, address: string): Promise<PagePosts | undefined> {
  return readPosts(await load(html), address);
}

export async function named(html: string, address: string): Promise<ReturnType<typeof readNamedPost>> {
  return readNamedPost(await load(html), address);
}
