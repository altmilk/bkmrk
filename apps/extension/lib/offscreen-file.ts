import { browser } from "wxt/browser";
import type { FileAddress } from "./backup.ts";
import { ensureOffscreenDocument } from "./offscreen-document.ts";
import { OFFSCREEN_TARGET } from "./rule-protocol.ts";
import { sized } from "./transfer.ts";

/** In UTF-16 code units: at most 12 MiB as UTF-8, well under Chrome's 64 MiB limit on a message. */
const FILE_PART = 4 << 20;

/**
 * Messages that build a file in Chrome's offscreen document, which can make
 * an object address where the service worker can't. `filePart` is refused
 * unless the part is the next in order, and `fileUrl` unless the document
 * holds `parts` parts of `length` UTF-16 code units in all, so a document
 * that closed and opened again midway refuses the rest. The document drops a
 * file 15 minutes after the last message about it.
 */
export type OffscreenFile = { target: typeof OFFSCREEN_TARGET; file: string } & OffscreenFileStep;

export type OffscreenFileStep = { type: "fileStart" } | { type: "filePart"; index: number; data: string } | { type: "fileUrl"; parts: number; length: number } | { type: "fileRevoke" };

export type OffscreenFileReply = { ok: true; url?: string; bytes?: number } | { ok: false; error: string };

export async function offscreenFile(chunks: AsyncIterable<string>): Promise<FileAddress> {
  await ensureOffscreenDocument();
  const file = crypto.randomUUID();
  const send = async (message: OffscreenFileStep) => {
    const request: OffscreenFile = { target: OFFSCREEN_TARGET, file, ...message };
    const reply = (await browser.runtime.sendMessage(request)) as OffscreenFileReply | undefined;
    if (reply === undefined) throw new Error("the offscreen document didn't answer");
    if (!reply.ok) throw new Error(reply.error);
    return reply;
  };
  const revoke = () => send({ type: "fileRevoke" }).then(() => {}, () => {});
  try {
    await send({ type: "fileStart" });
    let parts = 0;
    let length = 0;
    for await (const data of sized(chunks, FILE_PART)) {
      await send({ type: "filePart", index: parts, data });
      parts++;
      length += data.length;
    }
    const { url, bytes } = await send({ type: "fileUrl", parts, length });
    if (url === undefined || bytes === undefined) throw new Error("the offscreen document sent no address");
    return { url, bytes, revoke };
  } catch (error) {
    await revoke();
    throw error;
  }
}
