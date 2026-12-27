import type { BookmarkDetails } from "@bkmrk/core";
import { prepareDetails } from "@bkmrk/core";
import { expect } from "vitest";
import { DETAILS_BUDGET_MS, readDetails } from "./page-details.ts";
import { readPage } from "./page-reader.ts";

const frames: HTMLIFrameElement[] = [];

export function unload(): void {
  for (const frame of frames.splice(0)) frame.remove();
}

export function unloadNewest(): void {
  frames.pop()?.remove();
}

/** Loads `html` into a shown frame, where its own scripts run. */
export async function load(html: string): Promise<Document> {
  const frame = document.createElement("iframe");
  frame.style.width = "1000px";
  frame.style.height = "800px";
  frames.push(frame);
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  frame.srcdoc = html;
  document.body.append(frame);
  await loaded;
  return frame.contentDocument as Document;
}

export async function read(html: string, address?: string): Promise<BookmarkDetails | undefined> {
  const page = await load(html);
  const found = readDetails(page, readPage(page).article, DETAILS_BUDGET_MS, () => performance.now(), address);
  // The background prepares what the page side returns again, which must change nothing.
  expect(prepareDetails(found)).toEqual(found);
  return found;
}
