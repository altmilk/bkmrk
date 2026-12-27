import { normalizeAddress } from "@bkmrk/core/address";
import { afterEach, expect, test, vi } from "vitest";
import { captureReader } from "./capture-read.ts";
import { load, unload } from "./page-details-testing.ts";
import { LIMITS } from "./page-reader.ts";

const ADDRESS = "https://example.com/page";

afterEach(() => {
  vi.restoreAllMocks();
  unload();
});

/** Reads a page of `paragraphs` while the computer stalls past the time limit each time the elements are counted, `stalls` times at most. */
async function readStalled(paragraphs: number, stalls: number): Promise<unknown> {
  const page = await load(`<title>Page</title>${"<p>Some words to keep from this page.</p>".repeat(paragraphs)}`);
  const now = performance.now.bind(performance);
  let late = 0;
  let left = stalls;
  vi.spyOn(performance, "now").mockImplementation(() => now() + late);
  const elements = page.getElementsByTagName.bind(page);
  // `readPage` counts the elements right after it sets its deadline.
  vi.spyOn(page, "getElementsByTagName").mockImplementation(((name: string) => {
    if (name === "*" && left-- > 0) late += LIMITS.budgetMs + 1;
    return elements(name);
  }) as typeof page.getElementsByTagName);
  return captureReader(page, () => ADDRESS)(normalizeAddress(ADDRESS) as string, "text", undefined);
}

test("a small page keeps its text when the computer stalls during the read", async () => {
  expect(await readStalled(1, 1)).toEqual({ address: ADDRESS, text: "Some words to keep from this page." });
});

test("a small page has no text when the computer keeps stalling", async () => {
  expect(await readStalled(1, Infinity)).toEqual({ address: ADDRESS, text: "" });
});

test("a large page that runs out of time isn't read again", async () => {
  expect(await readStalled(1_000, 1)).toEqual({ address: ADDRESS, text: "" });
});
