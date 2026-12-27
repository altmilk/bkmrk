import type { Page } from "@playwright/test";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleOutcome } from "../lib/protocol.ts";
import { Cdp, databaseRows, expect, expectSaved, test } from "./fixtures.ts";

const SO = "https://stackoverflow.com/questions/79123456/why-does-my-kettle-timer-ring-twice";
const SO_TITLE = "python - Why does my kettle timer ring twice? - Stack Overflow";
const MATH = "https://math.stackexchange.com/questions/4801234/why-has-e-x2-no-elementary-antiderivative";
const MATH_TITLE = "calculus - Why has $e^{-x^2}$ no elementary antiderivative? - Mathematics Stack Exchange";

interface DetailsRow {
  id: string;
  details: Record<string, unknown>;
}

async function storedDetails(extensionPage: Page): Promise<DetailsRow[]> {
  return ((await databaseRows(extensionPage))["details"] ?? []) as DetailsRow[];
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

declare const chrome: { runtime: { sendMessage(message: unknown): Promise<unknown> } };

test("a saved question is a question in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({
  context,
  extensionPage,
  openManager,
  openPopup,
  pageServer,
  postServer,
  userDataDir,
  withStore,
}) => {
  const storedText = (address: string) =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);

  const address = postServer.serve(SO, "details/question-stackoverflow.html");
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  await expect(popup.getByText("Question · 3 answers · accepted", { exact: true })).toBeVisible();
  await expect(popup.locator(".banner:not(.room)")).toHaveCount(0);
  await popup.close();

  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(1);
  const [row] = await storedDetails(extensionPage);
  const { countsReadAt, ...details } = row?.details ?? {};
  expect(typeof countsReadAt).toBe("number");
  expect(details).toEqual({
    type: "question",
    body: [
      { text: "I wrote a small tea timer with threading.Timer. When I press the button twice, the kettle rings twice, four minutes apart from each press:" },
      { text: 'import threading\n\ndef start_timer(minutes):\n    def ring():\n        print("Tea is ready")\n    t = threading.Timer(minutes * 60, ring)\n    t.start()\n    return t\n\nstart_timer(4)\nstart_timer(4)', code: true },
      { text: "I expected the second call to replace the first. Why do both timers fire, and how do I keep only the newest one?" },
    ],
    author: "Wren Holloway",
    published: Date.parse("2025-02-11T08:14:03Z"),
    tags: ["python", "multithreading", "timer"],
    answers: 3,
    score: 57,
    answer: {
      body: [
        { text: "Each call to start_timer makes a new Timer, and nothing cancels the old one. Keep a reference and cancel it before you start the next:" },
        { text: "_timer = None\n\ndef start_timer(minutes):\n    global _timer\n    if _timer is not None:\n        _timer.cancel()\n    _timer = threading.Timer(minutes * 60, ring)\n    _timer.start()", code: true },
        { text: "A Timer runs once and then its thread ends, so cancelling one that already rang does nothing." },
      ],
      author: "Ivo Marsh",
      published: Date.parse("2025-02-11T08:31:10Z"),
      score: 88,
      accepted: true,
    },
  });
  await expect.poll(async () => (await storedText(address)) ?? "").toContain("def start_timer(minutes):\n    def ring():");
  const text = (await storedText(address)) ?? "";
  expect(text).toContain("Each call to start_timer makes a new Timer");
  expect(text).not.toMatch(/\bCopy\b/);

  const mathAddress = postServer.serve(MATH, "details/question-math.html");
  const math = await context.newPage();
  await math.goto(mathAddress);
  const mathPopup = await openPopup(math);
  await expectSaved(mathPopup);
  await expect(mathPopup.getByText("Question · 1 answer · accepted", { exact: true })).toBeVisible();
  await mathPopup.close();

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /kettle timer/ });
  await expect(listed.locator(".detail")).toHaveText("3 answers · accepted");
  await expect(listed.locator(".detail .accepted svg")).toHaveCount(1);
  await expect(listed.locator(".detail .accepted .visually-hidden")).toHaveText("· accepted");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Question · 3 answers · accepted");
  expect(await listed.locator(".detail").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:question", "type:qa", "type:Question"]) {
    await search.fill(query);
    await expect(titles, query).toHaveText([MATH_TITLE, SO_TITLE]);
  }
  for (const [query, title] of [
    ['by:"Wren Holloway"', SO_TITLE],
    ['by:"Oda Brightwater"', MATH_TITLE],
    ["type:qa threading", SO_TITLE],
    ["Ivo Marsh", SO_TITLE],
  ] as const) {
    await search.fill(query);
    await expect(titles, query).toHaveText([title]);
  }
  for (const query of ['by:"Ivo Marsh"', "-type:question"]) {
    await search.fill(query);
    await expect(titles, query).toHaveCount(0);
  }
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const question = pane.getByRole("region", { name: "Question" });
  await expect(question.locator(".byline")).toHaveText("Asked by Wren Holloway · Feb 11, 2025");
  await expect(question.locator(".topics")).toHaveText("python · multithreading · timer");
  await expect(question.locator("h3")).toHaveText(["Question", "Accepted answer"]);
  const asked = question.getByRole("group", { name: "Question text" });
  await expect(asked).toContainText("I wrote a small tea timer");
  await expect(asked.locator("pre.code")).toHaveText("import threading\n\ndef start_timer(minutes):");
  await expect(asked).not.toContainText("I expected the second call");
  const showQuestion = question.getByRole("button", { name: "Show all" });
  await showQuestion.focus();
  await manager.keyboard.press("Enter");
  await expect(asked).toContainText("I expected the second call to replace the first.");
  await expect(asked.locator("pre.code")).toHaveText(/^import threading\n\ndef start_timer\(minutes\):\n {4}def ring\(\):/);
  await expect(asked).toBeFocused();
  await expect(showQuestion).toHaveCount(0);
  await expect(question.locator("pre.code").last()).toHaveText(/^_timer = None\n\ndef start_timer\(minutes\):\n {4}global _timer/);
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Question · Asked by Wren Holloway · Feb 11, 2025 · 3 answers · accepted · \d+ words · \d+ min read$/);
  await manager.goBack();

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "kettle timer" });
  await expect(card.locator(".facts")).toHaveText("3 answers · accepted");
  await expect(card.locator(".blurb").first()).toHaveText(/^I wrote a small tea timer/);
  await expect(card.locator(".answer-label")).toHaveText("Accepted answer");
  await expect(card.locator(".blurb").last()).toHaveText(/^Each call to start_timer/);
  await manager.getByRole("button", { name: "List" }).click();

  const web = await context.newPage();
  await web.goto(pageServer.url("article.html"));
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
  const clipboard = async () => {
    await web.bringToFront();
    return web.evaluate(() => navigator.clipboard.readText());
  };
  await manager.bringToFront();
  await manager.getByRole("row", { name: /kettle timer/ }).click();
  const copy = pane.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “python - Why does my kettle timer/);
  const markdown = await clipboard();
  expect(markdown).toContain(
    "\nstackoverflow.com\n\nBy Wren Holloway · asked 2025-02-11\n\nTags: python, multithreading, timer\n\nI wrote a small tea timer with threading.Timer.",
  );
  expect(markdown).toContain('```text\nimport threading\n\ndef start_timer(minutes):\n    def ring():\n        print("Tea is ready")');
  expect(markdown).toContain("\n\n### Accepted answer\n\nBy Ivo Marsh · answered 2025-02-11\n\nEach call to start\\_timer");
  expect(markdown).not.toContain("votes");
  await manager.bringToFront();
  await copy.click({ modifiers: ["Shift"] });
  const preview = manager.getByRole("region", { name: "Markdown" });
  await preview.getByRole("checkbox", { name: "Counts" }).check();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  const counted = await clipboard();
  expect(counted).toMatch(/\n\n3 answers · 57 votes · counted \d{4}-\d{2}-\d{2}\n\n/);
  expect(counted).toContain("By Ivo Marsh · answered 2025-02-11 · 88 votes");
  await manager.bringToFront();
  await copy.click({ modifiers: ["Shift"] });
  await preview.getByRole("group", { name: "Text" }).getByRole("button", { name: "Full" }).click();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  const full = await clipboard();
  expect(full).toContain("If you use asyncio");
  expect(full).toContain("def start_timer(minutes):\n    global _timer\n    if _timer is not None:");
  expect(full).not.toContain("\u00A0");

  const id = row?.id as string;
  const rule = `export default function (bookmark) {
    console.log(bookmark.text.includes("\\u00A0") ? "no-break" : "spaces", bookmark.text.includes("\\n    def ring():"));
    if (bookmark.type === "question" && bookmark.details.answer?.accepted && bookmark.details.answers >= 3) return { addTags: ["answered", ...bookmark.details.tags] };
  }`;
  const [outcome] = await send<{ results: RuleOutcome[] }>(extensionPage, { type: "ruleDryRun", source: rule, permissions: [], ids: [id] }).then(({ results }) => results);
  expect(outcome).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["answered", "multithreading", "python", "timer"] } } });
  expect(JSON.stringify(outcome)).toContain("spaces true");

  await manager.bringToFront();
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
  // Once a popup's connection has taken over the browser's downloads, Playwright gets none and Chrome writes them to the
  // home's Downloads folder. This sets the folder through a connection that stays open until the file is written.
  const folder = test.info().outputPath("downloads");
  await mkdir(folder, { recursive: true });
  const cdp = await Cdp.connect(userDataDir);
  let exported = "";
  try {
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    await manager.getByRole("button", { name: "JSON", exact: true }).click();
    await expect(manager.getByRole("status").filter({ hasText: /^Saved bkmrk-/ })).toBeVisible();
    await expect
      .poll(async () => {
        const file = (await readdir(folder)).find((name) => !name.endsWith(".crdownload"));
        exported = file === undefined ? "" : await readFile(path.join(folder, file), "utf8");
        return exported.trimEnd().endsWith("}");
      })
      .toBe(true);
  } finally {
    cdp.close();
  }
  expect(exported).toContain('"accepted":true');
  const before = await storedDetails(extensionPage);
  await withStore(async (store) => {
    const live = (await store.db.bookmarks.toArray()).filter((record) => !record.deleted);
    await store.apply(
      live.map((record) => ({ kind: "bookmark" as const, type: "delete" as const, id: record.id })),
      { actor: { type: "user" } },
    );
  }, null);
  const liveCount = () => withStore(async (store) => (await store.db.bookmarks.toArray()).filter((record) => !record.deleted).length, null);
  await expect.poll(liveCount).toBe(0);
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name: "bkmrk.json", mimeType: "application/json", buffer: Buffer.from(exported) });
  await manager.getByRole("button", { name: /^Import/ }).last().click();
  await expect.poll(liveCount).toBe(2);
  const byAuthor = (a: Record<string, unknown>, b: Record<string, unknown>) => String(a["author"]).localeCompare(String(b["author"]));
  await expect
    .poll(async () =>
      (await storedDetails(extensionPage))
        .filter((stored) => !before.some((earlier) => earlier.id === stored.id))
        .map((stored) => stored.details)
        .sort(byAuthor),
    )
    .toEqual(before.map((stored) => stored.details).sort(byAuthor));
});

test("an answer's permalink stores the answer it names, a listing, an FAQ, and a stale single-page app store no question, and a Discourse topic keeps its offer for posts", async ({ context, extensionPage, openPopup, postServer, withStore }) => {
  const storedText = (address: string) =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);

  const linked = await context.newPage();
  await linked.goto(postServer.serve("https://stackoverflow.com/a/79123481", "details/question-stackoverflow.html"));
  const linkedPopup = await openPopup(linked);
  await expectSaved(linkedPopup);
  await expect(linkedPopup.getByText("Question · 3 answers", { exact: true })).toBeVisible();
  await linkedPopup.close();
  await expect.poll(async () => (await storedDetails(extensionPage)).map((row) => row.details["answer"])).toEqual([
    {
      body: [{ text: "If you use asyncio, keep the handle from loop.call_later and call cancel() on it:" }, { text: "handle = loop.call_later(240, ring)\nhandle.cancel()", code: true }],
      author: "Tess Quarry",
      published: Date.parse("2025-02-11T09:02:55Z"),
      score: 12,
      linked: true,
    },
  ]);

  // Opening a tab closes an open popup, so each popup is checked before the next save.
  for (const [address, file, shows] of [
    ["https://stackoverflow.com/questions", "details/question-stackoverflow-listing.html", "kettle"],
    ["https://kettle.example/help/descale", "details/question-faq.html", "descale"],
    ["https://meta.discourse.org/t/kettle-element-turned-brown/398001", "details/question-discourse-moved.html", "brown"],
  ] as const) {
    const page = await context.newPage();
    await page.goto(postServer.serve(address, file));
    const popup = await openPopup(page);
    await expectSaved(popup);
    await expect.poll(async () => ((await storedText(page.url())) ?? "").toLowerCase(), address).toContain(shows);
    await expect(popup.getByText(/^Question/), address).toHaveCount(0);
    await popup.close();
  }
  expect(await storedDetails(extensionPage)).toHaveLength(1);

  // Discourse marks every topic of a solved-enabled category a question, solved or not, so a topic keeps the popup's offer for its posts.
  const topic = await context.newPage();
  await topic.goto(postServer.serve("https://meta.discourse.org/t/descale-a-kettle-without-vinegar/412345", "details/question-discourse.html"));
  const topicPopup = await openPopup(topic);
  await expectSaved(topicPopup);
  await expect(topicPopup.getByText("Question · 2 answers · accepted", { exact: true })).toBeVisible();
  await expect(topicPopup.locator(".banner:not(.room)")).toHaveCount(1);
  await topicPopup.close();
  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(2);
});
