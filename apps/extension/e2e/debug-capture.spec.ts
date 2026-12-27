import type { Page } from "@playwright/test";
import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DETAILS_TYPES } from "@bkmrk/core/details";
import { startCollector } from "../../../scripts/debug/collector.ts";
import { debugPolicy } from "../debug/policy.ts";
import { expect, expectSaved, RULE_HOST, STORE_BUILD, test } from "./fixtures.ts";

const DEBUG_BUILD = path.resolve(import.meta.dirname, "../.output/chrome-mv3-debug");
const FIREFOX_BUILD = path.resolve(import.meta.dirname, "../.output/firefox-mv3");
const MARKER = "bkmrk-debug-capture";

/** The collector on 127.0.0.1, under a name the store build's `connect-src` allows. */
const collectorAddress = (collector: { url: string }) => collector.url.replace(/capture$/, "").replace("127.0.0.1", RULE_HOST);

const WATCH = "https://www.youtube.com/watch?v=Xb7Rk2Lm9Qp";
const DESCRIPTION = "Blackwater, recorded live at the Annex in Durham on October 30. Mixed by Ana Ruiz. Shot on three cameras by the Annex crew. Thanks to everyone who came out and sang along with...";
const REPOSITORY = "https://github.com/lumen-labs/glowworm";
const LUMA = "https://luma.com/k3x9q2wd";
const GIST = "https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f";
const REVIEW = "https://harboreats.example/2026/11/tide-pantry-review/";
const README = "glowworm serves a folder of static files over HTTP and reloads every open page the moment a file in the folder changes.";

test.use({ extensionDir: DEBUG_BUILD });

interface Capture {
  address: string;
  trigger: string;
  outcome: string;
  title: string;
  browser: { name: string; version: string };
  build: { commit: string };
  html: { content?: string; file?: string; bytes: number; truncated: boolean; shadowRoots: number };
  stored: { detailsType: string | null; details: Record<string, unknown> | null; text: string | null; settled: string };
  read: { article: boolean; detailsType: string | null; posts: number; banner: string };
  trace: { reader: string; verdict: string; reason: string }[];
}

async function files(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

async function folders(dir: string, host: string): Promise<string[]> {
  return (await readdir(dir)).filter((name) => name.includes(`-${host}-`)).sort();
}

async function captureIn(dir: string, folder: string): Promise<{ capture: Capture; html: string; summary: string }> {
  const capture = JSON.parse(await readFile(path.join(dir, folder, "capture.json"), "utf8")) as Capture;
  return { capture, html: await readFile(path.join(dir, folder, "page.html"), "utf8"), summary: await readFile(path.join(dir, folder, "summary.txt"), "utf8") };
}

function strip(popup: Page) {
  return popup.getByRole("region", { name: "Debug capture" });
}

/** Waits until the debug database holds the address, since closing the popup drops a write still in flight. */
async function setCollector(popup: Page, address: string): Promise<void> {
  await strip(popup).getByLabel("Collector").fill(address);
  await strip(popup).getByLabel("Collector").blur();
  const stored = () =>
    popup.evaluate(
      (marker) =>
        new Promise<unknown>((resolve, reject) => {
          const request = indexedDB.open(marker);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const read = db.transaction("values").objectStore("values").get("collector");
            read.onsuccess = () => {
              db.close();
              resolve(read.result);
            };
            read.onerror = () => reject(read.error);
          };
        }),
      MARKER,
    );
  await expect.poll(stored).toBe(address);
}

test("the store build holds no debug code and the debug build does", async () => {
  const builds = [STORE_BUILD, ...(await access(FIREFOX_BUILD).then(() => [FIREFOX_BUILD], () => []))];
  for (const build of builds) {
    for (const file of await files(build)) {
      const bytes = await readFile(path.join(build, file));
      expect(bytes.includes(MARKER), `${path.basename(build)}/${file} holds ${MARKER}`).toBe(false);
      expect(bytes.includes("debug capture"), `${path.basename(build)}/${file} holds "debug capture"`).toBe(false);
    }
  }
  const manifest = JSON.parse(await readFile(path.join(DEBUG_BUILD, "manifest.json"), "utf8")) as {
    name: string;
    action: { default_title: string };
    permissions: string[];
    host_permissions?: string[];
    content_security_policy: { extension_pages: string };
  };
  expect(manifest.name).toBe("bkmrk (debug capture)");
  expect(manifest.action.default_title).toBe("bkmrk (debug capture)");
  const store = JSON.parse(await readFile(path.join(STORE_BUILD, "manifest.json"), "utf8")) as typeof manifest;
  expect(manifest.permissions).toEqual(store.permissions);
  expect(manifest.host_permissions).toEqual(store.host_permissions);
  const directives = (policy: string) => policy.split(";").map((directive) => directive.trim()).filter((directive) => directive !== "");
  const storePolicy = store.content_security_policy.extension_pages;
  expect(directives(storePolicy).some((directive) => directive.startsWith("connect-src "))).toBe(true);
  expect(directives(manifest.content_security_policy.extension_pages)).toEqual(directives(storePolicy));
  const withCollector = directives(debugPolicy(storePolicy, "http://192.0.2.10:4830/", "chrome"));
  expect(withCollector).toEqual(directives(storePolicy).map((directive) => (directive.startsWith("connect-src ") ? `${directive} http://192.0.2.10:4830` : directive)));
  for (const file of ["background.js", "debug-capture.js"]) expect((await readFile(path.join(DEBUG_BUILD, file))).includes(MARKER), file).toBe(true);
});

test("a save from the toolbar button and Update from page send the page and what bkmrk read to the collector", async ({ context, openPopup, pageServer, postServer }) => {
  test.setTimeout(120_000);
  const dir = await mkdtemp(path.join(os.tmpdir(), "bkmrk-e2e-captures-"));
  const lines: string[] = [];
  const collector = await startCollector({ dir, host: "127.0.0.1", port: 0, log: (line) => lines.push(line) });
  try {
    const article = await context.newPage();
    await article.goto(pageServer.url("article.html"));
    await article.evaluate(() => {
      const added = document.createElement("p");
      added.textContent = "Added after the page loaded.";
      document.body.append(added);
      const host = document.createElement("div");
      host.attachShadow({ mode: "open" }).append("Words in an open shadow root.");
      document.body.append(host);
    });
    let popup = await openPopup(article);
    await expectSaved(popup);
    await expect(strip(popup).locator("[aria-live]")).toHaveText(/Not sent: no collector address\.$/, { timeout: 30_000 });
    const download = popup.waitForEvent("download");
    await strip(popup).getByRole("button", { name: "Download capture" }).click();
    const file = await (await download).path();
    const downloaded = JSON.parse(await readFile(file, "utf8")) as Capture;
    expect(downloaded.address).toBe(pageServer.url("article.html"));
    expect(downloaded.html.content).toContain("Added after the page loaded.");
    expect(downloaded.html.content).toContain('<template shadowrootmode="open">Words in an open shadow root.</template>');
    expect(downloaded.html.shadowRoots).toBe(1);
    expect(downloaded.browser.name).toMatch(/Chrom/);
    expect(downloaded.build.commit).toMatch(/^[0-9a-f]{12}(-dirty)?$/);

    await setCollector(popup, collectorAddress(collector));
    await popup.close();

    const video = await context.newPage();
    const watch = postServer.serve(WATCH, "details/video-youtube.html");
    await video.goto(watch);
    popup = await openPopup(video);
    await expectSaved(popup);
    await expect(strip(popup).getByLabel("Collector")).toHaveValue(collectorAddress(collector));
    await expect(strip(popup).locator("[aria-live]")).toHaveText(/Sent to http:\/\/rules\.example\.com:\d+ as \d{8}T\d{6}\.\d{3}Z-www\.youtube\.com-[0-9a-f]{8}$/, { timeout: 30_000 });
    await popup.close();
    const [watched] = await folders(dir, "www.youtube.com");
    const { capture: videoCapture, html: videoHtml, summary: videoSummary } = await captureIn(dir, watched as string);
    expect(videoCapture.address).toBe(watch);
    expect(videoCapture.trigger).toBe("save");
    expect(videoCapture.outcome).toBe("created");
    expect(videoCapture.html.content).toBeUndefined();
    expect(videoHtml).toContain("Shot on three cameras by the Annex crew.");
    expect(videoCapture.stored.detailsType).toBe("video");
    expect(videoCapture.stored.details).toMatchObject({ type: "video", channel: "Envenom", duration: 237 });
    expect(videoCapture.stored.text).toBe(DESCRIPTION);
    expect(videoCapture.stored.settled).toBe("matched");
    expect(videoCapture.read.detailsType).toBe("video");
    expect(videoCapture.trace).toContainEqual({ reader: "jsonLd", verdict: "accepted", reason: "1 scripts, types VideoObject" });
    expect(videoCapture.trace).toContainEqual({ reader: "readDetails", verdict: "accepted", reason: "type video" });
    expect(videoCapture.trace).toContainEqual(expect.objectContaining({ reader: "detailsPageText", verdict: "accepted" }));
    expect(videoCapture.trace).toContainEqual({ reader: "type:video", verdict: "accepted", reason: expect.stringMatching(/^the page reads as video; from JSON-LD/) });
    expect(videoCapture.trace).toContainEqual({ reader: "type:event", verdict: "rejected", reason: "nothing on the page describes one" });
    expect(videoCapture.trace.filter((line) => line.reader.startsWith("type:")).map((line) => line.reader)).toEqual(DETAILS_TYPES.map((type) => `type:${type}`));
    expect(videoSummary).toMatch(/^ {2}accepted +jsonLd +1 scripts, types VideoObject$/m);
    expect(lines.some((line) => line.includes(watched as string) && line.includes("video"))).toBe(true);

    const repository = await context.newPage();
    const home = postServer.serve(REPOSITORY, "details/github-repo.html");
    await repository.goto(home);
    popup = await openPopup(repository);
    await expectSaved(popup);
    await expect(strip(popup).locator("[aria-live]")).toHaveText(/Sent to .* as .*-github\.com-/, { timeout: 30_000 });
    await popup.close();
    popup = await openPopup(repository);
    await expect.poll(async () => (await folders(dir, "github.com")).length, { timeout: 30_000 }).toBe(2);
    await popup.getByRole("button", { name: "Update from page" }).click();
    await expect(popup.getByText("Updated", { exact: true })).toBeVisible();
    await expect.poll(async () => (await folders(dir, "github.com")).length, { timeout: 30_000 }).toBe(3);
    await popup.close();
    const captures = await Promise.all((await folders(dir, "github.com")).map((folder) => captureIn(dir, folder)));
    for (const { capture, html } of captures) {
      expect(capture.address).toBe(home);
      expect(html).toContain(README);
      expect(capture.stored.detailsType).toBe("repository");
      expect(capture.stored.details).toMatchObject({ type: "repository", owner: "lumen-labs", name: "glowworm", language: "Go" });
      expect(capture.stored.text).toContain(README);
      expect(capture.trace).toContainEqual(expect.objectContaining({ reader: "repositoryHint", verdict: "accepted", reason: expect.stringMatching(/^repository lumen-labs\/glowworm/) }));
      expect(capture.trace).toContainEqual({ reader: "readDetails", verdict: "accepted", reason: "type repository" });
      expect(capture.trace).toContainEqual({ reader: "type:repository", verdict: "accepted", reason: expect.stringContaining("repositoryHint") });
    }
    expect(captures.map(({ capture }) => [capture.trigger, capture.outcome])).toEqual([
      ["save", "created"],
      ["save", "existing"],
      ["update", "saved"],
    ]);
  } finally {
    await collector.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the trace says which type each source offered and why the page reads as one type and not another", async ({ context, openPopup, postServer }) => {
  test.setTimeout(120_000);
  const dir = await mkdtemp(path.join(os.tmpdir(), "bkmrk-e2e-captures-"));
  const collector = await startCollector({ dir, host: "127.0.0.1", port: 0, log: () => undefined });
  try {
    const event = await context.newPage();
    await event.goto(postServer.serve(LUMA, "details/event-luma.html"));
    let popup = await openPopup(event);
    await expectSaved(popup);
    await setCollector(popup, collectorAddress(collector));
    await popup.close();
    popup = await openPopup(event);
    await popup.getByRole("button", { name: "Update from page" }).click();
    await expect(strip(popup).locator("[aria-live]")).toHaveText(/Sent to .* as .*-luma\.com-/, { timeout: 30_000 });
    await popup.close();
    const review = await context.newPage();
    await review.goto(postServer.serve(REVIEW, "details/place-review.html"));
    popup = await openPopup(review);
    await expectSaved(popup);
    await expect(strip(popup).locator("[aria-live]")).toHaveText(/Sent to .* as .*-harboreats\.example-/, { timeout: 30_000 });
    await popup.close();

    const gist = await context.newPage();
    await gist.goto(postServer.serve(GIST, "details/snippet-gist.html"));
    popup = await openPopup(gist);
    await expectSaved(popup);
    await expect(strip(popup).locator("[aria-live]")).toHaveText(/Sent to .* as .*-gist\.github\.com-/, { timeout: 30_000 });
    await popup.close();

    const [luma] = await folders(dir, "luma.com");
    const { capture: eventCapture } = await captureIn(dir, luma as string);
    expect(eventCapture.stored.detailsType).toBe("event");
    expect(eventCapture.trace).toContainEqual({ reader: "schemaReads", verdict: "accepted", reason: "JSON-LD: event (og:type or its address)" });
    expect(eventCapture.trace).toContainEqual({ reader: "type:event", verdict: "accepted", reason: expect.stringMatching(/^the page reads as event; from JSON-LD/) });

    const [harbor] = await folders(dir, "harboreats.example");
    const { capture: reviewCapture } = await captureIn(dir, harbor as string);
    expect(reviewCapture.stored.detailsType).toBe("article");
    expect(reviewCapture.trace).toContainEqual({ reader: "type:article", verdict: "accepted", reason: expect.stringMatching(/^the page reads as article/) });
    expect(reviewCapture.trace).toContainEqual({ reader: "type:place", verdict: "rejected", reason: expect.stringMatching(/^the data has Restaurant nodes, none the page's own: /) });

    const [gistFolder] = await folders(dir, "gist.github.com");
    const { capture: gistCapture } = await captureIn(dir, gistFolder as string);
    expect(gistCapture.stored.detailsType).toBe("snippet");
    expect(gistCapture.trace).toContainEqual({ reader: "snippetHint", verdict: "accepted", reason: "snippet by ana-ferro, 1 files (tide_table.py)" });
    expect(gistCapture.trace).toContainEqual({ reader: "fallbackText", verdict: "accepted", reason: expect.stringMatching(/^read the snippet's files alone, /) });
    expect(gistCapture.trace).toContainEqual({ reader: "type:snippet", verdict: "accepted", reason: expect.stringMatching(/^the page reads as snippet; from .*snippetHint/) });
  } finally {
    await collector.close();
    await rm(dir, { recursive: true, force: true });
  }
});
