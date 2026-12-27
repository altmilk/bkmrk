// The debug build's background injects this into the top frame of the saved
// tab. It reads only when the document's address normalizes to the saved page's.
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { normalizeAddress } from "@bkmrk/core/address";
import { readCapture, type CaptureState } from "../lib/capture-read.ts";
import type { PageCapture, PageDetailsCapture, PagePostsCapture } from "../lib/protocol.ts";
import { DEBUG_READER, type PageRead } from "./protocol.ts";
import { serializeDocument } from "./serialize.ts";
import { traceReaders } from "./trace.ts";

function debugRead(expected: string, pattern: unknown): PageRead | null {
  const address = document.URL;
  if (normalizeAddress(address) !== expected) return null;
  const html = serializeDocument(document);
  // A fresh state, so the reads run as they do in a document the capture reader hasn't read.
  const state: CaptureState = { article: false, taken: undefined, asked: undefined };
  const text = readCapture(document, state, expected, "text", pattern) as PageCapture | null;
  const article = state.article;
  const details = readCapture(document, state, expected, "details", pattern) as PageDetailsCapture | null;
  const posts = readCapture(document, state, expected, "posts", pattern) as PagePostsCapture | null;
  const outcome = {
    text: text?.text ?? "",
    article,
    details: details?.details,
    unrecognized: details?.unrecognized === true,
    posts: posts?.posts.length ?? 0,
    repeated: posts?.repeated === true,
  };
  return {
    address,
    title: document.title,
    html,
    text: outcome.text,
    article,
    ...(outcome.details !== undefined && { details: outcome.details }),
    unrecognized: outcome.unrecognized,
    posts: posts?.posts ?? [],
    repeated: outcome.repeated,
    trace: traceReaders(document, address, outcome),
  };
}

export default defineUnlistedScript(() => {
  if (Object.getOwnPropertyDescriptor(globalThis, DEBUG_READER) !== undefined) return;
  Object.defineProperty(globalThis, DEBUG_READER, { value: debugRead, configurable: true });
});
