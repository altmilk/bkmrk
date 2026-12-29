import { readFile } from "node:fs/promises";
import { beforeEach, describe, expect, test } from "vitest";
import { OpError } from "./errors.ts";
import { exportHtml } from "./export-html.ts";
import { BkmrkJsonReader, exportJson, readBkmrkJson, type ExportLibrary } from "./export-json.ts";
import { groupInfo } from "./groups.ts";
import type { Id } from "./id.ts";
import { IMPORT_LIMITS, ImportError, type ImportRule, type ParsedImport } from "./import-model.ts";
import { planImport, type ImportReport } from "./import-plan.ts";
import { parseImport } from "./import.ts";
import { collectionParents, MAX_COLLECTION_DEPTH } from "./collections.ts";
import { readBrowserBookmarks, type BrowserBookmarkNode } from "./import-browser.ts";
import { isLive, type AnyRecord, type Bookmark, type Collection, type Kind, type Rule, type SavedFilter, type Trigger } from "./records.ts";
import type { ListedView } from "./views.ts";
import { deepChain, deviceA, deviceB, growth, parsedFromPaths, pathItems, preparedGrowth, Replica, synced, type PathItem } from "./test-helpers.ts";

const fixture = (name: string) => readFile(new URL(`../fixtures/import/${name}`, import.meta.url), "utf8");

let replica: Replica;

beforeEach(() => {
  replica = new Replica(deviceA);
});

const item = (address: string, fields: Partial<PathItem> = {}): PathItem => ({ address, title: "", notes: "", tags: [], folders: [[]], savedAt: undefined, archived: false, ...fields });

const parsedOf = parsedFromPaths;

async function importInto(parsed: ParsedImport, parent: Id | null = null): Promise<{ group: Id; report: ImportReport }> {
  const { changes, report } = await planImport(replica, parsed, { parent, newId: replica.newId, now: replica.time });
  const group = replica.newId();
  await replica.apply(changes, { type: "user" }, group, parsed.source);
  replica.time += 1000;
  return { group, report };
}

const records = <T extends AnyRecord>(kind: string) =>
  [...replica.records.entries()].filter(([key]) => key.startsWith(`${kind}:`)).map(([, record]) => record as T);

function collectionPaths(): Map<Id, string> {
  const collections = records<Collection>("collection");
  const parents = collectionParents(collections);
  const names = new Map(collections.map((collection) => [collection.id, collection.name]));
  const path = (id: Id): string => {
    const parent = parents.get(id) ?? null;
    return parent === null ? (names.get(id) as string) : `${path(parent)} / ${names.get(id) as string}`;
  };
  return new Map([...parents.keys()].map((id) => [id, path(id)]));
}

function library() {
  const paths = collectionPaths();
  const searchNames = new Map(records<SavedFilter>("filter").filter(isLive).map((filter) => [filter.id, filter.name]));
  const view = (scope: ListedView) =>
    scope.type === "collection" ? { type: "collection", path: paths.get(scope.id) } : scope.type === "saved" ? { type: "saved", name: searchNames.get(scope.id) } : scope;
  const trigger = (value: Trigger) => (value.type === "schedule" ? { ...value, view: view(value.view) } : value);
  return {
    collections: [...paths.values()].sort(),
    bookmarks: records<Bookmark>("bookmark")
      .filter(isLive)
      .map((bookmark) => ({
        address: bookmark.address,
        title: bookmark.title,
        notes: bookmark.notes,
        tags: [...bookmark.tags].sort(),
        collections: bookmark.collections.flatMap((id) => paths.get(id) ?? []).sort(),
        archived: bookmark.archived,
        savedAt: bookmark.createdAt,
        ...(bookmark.starred && { starred: true }),
      }))
      .sort((a, b) => (a.address < b.address ? -1 : 1)),
    rules: records<Rule>("rule")
      .filter(isLive)
      .map((rule) => ({ name: rule.name, code: rule.code, trigger: trigger(rule.trigger) }))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
    searches: records<SavedFilter>("filter")
      .filter(isLive)
      .map((filter) => ({ name: filter.name, query: filter.query, view: view(filter.view) }))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
  };
}

async function exportedLibrary(): Promise<ExportLibrary> {
  return { bookmarks: records<Bookmark>("bookmark"), collections: records<Collection>("collection"), rules: records<Rule>("rule"), filters: records<SavedFilter>("filter") };
}

const exportFile = (fields: Record<string, unknown>, version = 2) =>
  JSON.stringify({ format: "bkmrk", version, exportedAt: "2026-11-27T00:00:00.000Z", pageText: false, collections: [], bookmarks: [], rules: [], ...fields });

async function collect(chunks: AsyncIterable<string> | Iterable<string>): Promise<string> {
  let text = "";
  for await (const chunk of chunks) text += chunk;
  return text;
}

describe("planImport", () => {
  test("a Chrome file: folders become collections, web addresses import with their saved times, and other schemes are skipped", async () => {
    const { group, report } = await importInto(parseImport(await fixture("chrome.html"), "html"));
    expect(report).toMatchObject({ add: 5, merge: 0, unchanged: 0, duplicates: 0, skipped: [["not-web", 2]], collections: 4, tags: 0, rules: 0, undated: 0 });
    expect(library().collections).toEqual(["Recipes", "Recipes / Desserts", "Recipes / Empty", "Work"]);
    expect(library().bookmarks.find((bookmark) => bookmark.title === "Crème brûlée")).toEqual({
      address: "https://food.example.org/cr%C3%A8me-br%C3%BBl%C3%A9e",
      title: "Crème brûlée",
      notes: "",
      tags: [],
      collections: ["Recipes / Desserts"],
      archived: false,
      savedAt: 1700000240000,
    });
    const info = await groupInfo(group, replica.group(group), (kind, id) => replica.get(kind, id) as Promise<AnyRecord | undefined>);
    expect(info.action).toEqual({ type: "import", count: 5, source: "file" });
  });

  test("a bookmark already saved gains tags and collections and keeps its title, notes, saved time, and archived flag", async () => {
    const work = replica.newId();
    const saved = replica.newId();
    await replica.apply([
      { kind: "collection", type: "create", id: work, set: { name: "work" } },
      { kind: "bookmark", type: "create", id: saved, createdAt: 1600000000000, set: { address: "https://a.example.com/", title: "Mine", notes: "My notes", archived: true }, add: { tags: ["kept"] } },
    ]);
    const { report } = await importInto(
      parsedOf(
        [
          item("https://a.example.com/", { title: "Theirs", notes: "Their notes", tags: ["Kept", "New"], folders: [["Work"], ["Other"]], savedAt: 1700000000000, archived: false }),
          item("HTTPS://A.EXAMPLE.COM/#:~:text=x", { tags: ["third"] }),
        ],
        { extra: [["Work"], ["Other"]] },
      ),
    );
    expect(report).toMatchObject({ add: 0, merge: 1, duplicates: 1, collections: 1, tags: 2 });
    expect(report.sample).toEqual([{ address: "https://a.example.com/", title: "Mine", tags: ["new", "third"], collections: [["work"], ["Other"]], status: "merge" }]);
    expect(library().bookmarks).toEqual([
      { address: "https://a.example.com/", title: "Mine", notes: "My notes", tags: ["kept", "new", "third"], collections: ["Other", "work"], archived: true, savedAt: 1600000000000 },
    ]);
    expect(library().collections).toEqual(["Other", "work"]);
  });

  test("a starred entry stars a bookmark already saved, an unstarred one leaves its star, and repeats in the file star the first when any is starred", async () => {
    const plain = replica.newId();
    const starred = replica.newId();
    await replica.apply([
      { kind: "bookmark", type: "create", id: plain, set: { address: "https://plain.example.com/", title: "Plain" } },
      { kind: "bookmark", type: "create", id: starred, set: { address: "https://starred.example.com/", title: "Starred", starred: true } },
    ]);
    const { report } = await importInto(
      parsedOf([
        item("https://plain.example.com/", { starred: true }),
        item("https://starred.example.com/", { starred: false }),
        item("https://new.example.com/", { title: "New" }),
        item("https://new.example.com/#:~:text=x", { starred: true }),
      ]),
    );
    expect(report).toMatchObject({ add: 1, merge: 1, duplicates: 1 });
    expect(report.sample.map(({ address, status }) => ({ address, status }))).toEqual([
      { address: "https://plain.example.com/", status: "merge" },
      { address: "https://new.example.com/", status: "add" },
    ]);
    expect(library().bookmarks.map(({ address, starred }) => ({ address, starred: starred === true }))).toEqual([
      { address: "https://new.example.com/", starred: true },
      { address: "https://plain.example.com/", starred: true },
      { address: "https://starred.example.com/", starred: true },
    ]);
  });

  test("importing the same file twice changes nothing the second time", async () => {
    const parsed = parseImport(await fixture("firefox.html"), "html");
    await importInto(parsed);
    const before = library();
    const { report } = await importInto(parsed);
    expect(report).toMatchObject({ add: 0, merge: 0, unchanged: 5, collections: 0 });
    expect(library()).toEqual(before);
  });

  test("entries with one address merge into the first: its title and notes, every entry's tags and folders", async () => {
    const { report } = await importInto(parseImport(await fixture("firefox.html"), "html"));
    expect(report.duplicates).toBe(1);
    expect(report.skipped).toEqual([["not-web", 1]]);
    const longRead = library().bookmarks.find((bookmark) => bookmark.address === "https://essays.example.com/long-read");
    expect(longRead).toMatchObject({ title: "A Long Read", notes: "Saved for the weekend.", tags: ["essays", "longform", "weekend"], collections: ["Reading"] });
  });

  test("into a parent collection: folders nest under it, unfiled bookmarks go in it, and sibling names reuse collections ignoring case", async () => {
    const parent = replica.newId();
    const reading = replica.newId();
    await replica.apply([
      { kind: "collection", type: "create", id: parent, set: { name: "Imported" } },
      { kind: "collection", type: "create", id: reading, set: { name: "READING", parent } },
    ]);
    const { report } = await importInto(parseImport(await fixture("firefox.html"), "html"), parent);
    expect(report.collections).toBe(0);
    expect(library().collections).toEqual(["Imported", "Imported / READING"]);
    expect(library().bookmarks.map((bookmark) => [bookmark.address, bookmark.collections])).toEqual([
      ["https://blog.example.net/post", ["Imported / READING"]],
      ["https://essays.example.com/long-read", ["Imported", "Imported / READING"]],
      ["https://mail.example.com/", ["Imported"]],
      ["https://search.example.com/?q=%s", ["Imported / READING"]],
      ["https://www.example.org/", ["Imported"]],
    ]);
  });

  test("a parent that isn't a live collection fails the plan", async () => {
    await expect(planImport(replica, parsedOf([item("https://a.example.com/")]), { parent: replica.newId(), newId: replica.newId, now: replica.time })).rejects.toThrow(OpError);
  });

  test("times: none or more than a day ahead take the import's time and count as undated", async () => {
    const { report } = await importInto(
      parsedOf([item("https://a.example.com/", { savedAt: 1500000000000 }), item("https://b.example.com/"), item("https://c.example.com/", { savedAt: replica.time + 2 * 86_400_000 })]),
    );
    expect(report.undated).toBe(2);
    expect(library().bookmarks.map((bookmark) => bookmark.savedAt)).toEqual([1500000000000, replica.time - 1000, replica.time - 1000]);
  });

  test("tags normalize, and tags that can't be stored are dropped and counted", async () => {
    const { report } = await importInto(parsedOf([item("https://a.example.com/", { tags: ["  Two   Words ", "x".repeat(101), "bell\u0007", "Ünïcode"] })]));
    expect(report.droppedTags).toBe(2);
    expect(library().bookmarks[0]?.tags).toEqual(["two words", "ünïcode"]);
  });

  test("addresses that aren't web addresses are skipped by reason, and unreadable entries are counted", async () => {
    const { report } = await importInto(
      parsedOf([item("javascript:alert(1)"), item("JavaScript:void(0)"), item("data:text/html,hi"), item("file:///etc/passwd"), item("not an address"), item("https://ok.example.com/")], { unreadable: 2 }),
    );
    expect(report.add).toBe(1);
    expect(report.skipped).toEqual([["not-web", 4], ["invalid", 1], ["unreadable", 2]]);
    expect(library().bookmarks.map((bookmark) => bookmark.address)).toEqual(["https://ok.example.com/"]);
  });

  test("folder names that can't be stored become a usable name", async () => {
    await importInto(parsedOf([item("https://a.example.com/", { folders: [["", "y".repeat(250)]] })], { extra: [["", "y".repeat(250)]] }));
    expect(library().collections).toEqual(["Untitled folder", `Untitled folder / ${"y".repeat(200)}`]);
  });

  test("rules import turned off and without permissions; one with the name and code of a live rule is skipped", async () => {
    await replica.apply([{ kind: "rule", type: "create", id: replica.newId(), set: { name: "Tag news", code: "export default () => {}" } }]);
    const rules: ImportRule[] = [
      { name: "Tag news", code: "export default () => {}", trigger: { type: "manual" as const }, enabled: true, permissions: [] },
      { name: "Fetch", code: "export default () => {}", trigger: { type: "manual" as const }, enabled: true, permissions: ["network"] },
    ];
    const { report } = await importInto(parsedOf([], { format: "bkmrk-json", source: "bkmrk", rules }));
    expect(report.rules).toBe(1);
    const created = records<Rule>("rule").find((rule) => rule.name === "Fetch");
    expect(created).toMatchObject({ enabled: false, permissions: [] });
  });

  test("an import can't turn a rule on or give it network access, a new one's or a live one's", async () => {
    const live = replica.newId();
    await replica.apply([{ kind: "rule", type: "create", id: live, set: { name: "Mine", code: "export default () => ({})", trigger: { type: "save" } } }]);
    const file = exportFile({
      rules: [
        { name: "Mine", code: "export default () => ({})", trigger: { type: "save" }, enabled: true, permissions: ["network"] },
        { name: "On save", code: "export default () => ({ addTags: ['a'] })", trigger: { type: "save" }, enabled: true, permissions: ["network"] },
        { name: "Hourly", code: "export default () => ({})", trigger: { type: "schedule", everyMinutes: 60, view: { type: "unfiled" } }, enabled: true, permissions: ["network", "network"] },
      ],
    });
    const parsed = parseImport(file, "bkmrk-json");
    expect(parsed.rules.map((rule) => [rule.enabled, rule.permissions])).toEqual([[true, ["network"]], [true, ["network"]], [true, ["network", "network"]]]);
    const { changes } = await planImport(replica, parsed, { parent: null, newId: replica.newId, now: replica.time });
    expect(changes.every((change) => change.kind === "rule" && change.type === "create" && change.set.enabled === false && change.add === undefined)).toBe(true);
    const { report } = await importInto(parsed);
    expect(report.rules).toBe(2);
    expect(records<Rule>("rule").map((rule) => ({ name: rule.name, enabled: rule.enabled, permissions: rule.permissions, trigger: rule.trigger }))).toEqual([
      { name: "Mine", enabled: false, permissions: [], trigger: { type: "save" } },
      { name: "On save", enabled: false, permissions: [], trigger: { type: "save" } },
      { name: "Hourly", enabled: false, permissions: [], trigger: { type: "schedule", everyMinutes: 60, view: { type: "unfiled" } } },
    ]);
  });

  test("a saved search whose name is taken is skipped, and a schedule on it runs on the library's saved search of that name", async () => {
    const mine = replica.newId();
    await replica.apply([{ kind: "filter", type: "create", id: mine, set: { name: "Reading", query: "is:unread" } }]);
    const file = exportFile({
      collections: [{ id: "c1", name: "Work", parent: null }],
      searches: [
        { id: "s1", name: "READING", query: "tag:later", view: { type: "all" } },
        { id: "s2", name: "Work news", query: "news", view: { type: "collection", id: "c1" } },
        { id: "s3", name: "work NEWS", query: "other", view: { type: "all" } },
      ],
      rules: [
        { name: "Sort reading", code: "export default () => ({})", trigger: { type: "schedule", everyMinutes: 60, view: { type: "saved", id: "s1" } }, enabled: false, permissions: [] },
        { name: "Sort work", code: "export default () => ({})", trigger: { type: "schedule", everyMinutes: 60, view: { type: "saved", id: "s3" } }, enabled: false, permissions: [] },
      ],
    });
    const { report } = await importInto(parseImport(file, "bkmrk-json"));
    expect(report).toMatchObject({ searches: 1, rules: 2, collections: 1, rescoped: 0 });
    const searches = records<SavedFilter>("filter").filter(isLive);
    expect(searches.map((search) => search.name)).toEqual(["Reading", "Work news"]);
    expect(library().searches).toEqual([
      { name: "Reading", query: "is:unread", view: { type: "all" } },
      { name: "Work news", query: "news", view: { type: "collection", path: "Work" } },
    ]);
    expect(library().rules.map((rule) => rule.trigger)).toEqual([
      { type: "schedule", everyMinutes: 60, view: { type: "saved", name: "Reading" } },
      { type: "schedule", everyMinutes: 60, view: { type: "saved", name: "Work news" } },
    ]);
  });

  test("a view that names a collection or saved search the file doesn't hold, or one it can't read, falls back to All bookmarks and counts as rescoped", async () => {
    const file = exportFile({
      collections: [{ id: "c1", name: "Work", parent: null }],
      searches: [
        { id: "s1", name: "Lost collection", query: "x", view: { type: "collection", id: "missing" } },
        { id: "s2", name: "Kept", query: "y", view: { type: "collection", id: "c1" } },
        { id: "s3", name: "Bad query", query: "\u0001", view: { type: "all" } },
        { id: "s4", name: "Bad view", query: "z", view: { type: "saved", id: "s2" } },
      ],
      rules: [
        { name: "Lost search", code: "a", trigger: { type: "schedule", everyMinutes: 360, view: { type: "saved", id: "nowhere" } }, enabled: false, permissions: [] },
        { name: "Unreadable search", code: "b", trigger: { type: "schedule", everyMinutes: 360, view: { type: "saved", id: "s3" } }, enabled: false, permissions: [] },
        { name: "Lost collection", code: "c", trigger: { type: "schedule", everyMinutes: 360, view: { type: "collection", id: "missing" } }, enabled: false, permissions: [] },
        { name: "Bad schedule", code: "d", trigger: { type: "schedule", everyMinutes: 0, view: { type: "all" } }, enabled: false, permissions: [] },
      ],
    });
    const parsed = parseImport(file, "bkmrk-json");
    expect(parsed.unreadable).toBe(3);
    const { report } = await importInto(parsed);
    expect(report).toMatchObject({ searches: 2, rules: 3, rescoped: 4, skipped: [["unreadable", 3]] });
    expect(library().searches).toEqual([
      { name: "Kept", query: "y", view: { type: "collection", path: "Work" } },
      { name: "Lost collection", query: "x", view: { type: "all" } },
    ]);
    expect(library().rules.map((rule) => [rule.name, rule.trigger])).toEqual([
      ["Lost collection", { type: "schedule", everyMinutes: 360, view: { type: "all" } }],
      ["Lost search", { type: "schedule", everyMinutes: 360, view: { type: "all" } }],
      ["Unreadable search", { type: "schedule", everyMinutes: 360, view: { type: "all" } }],
    ]);
  });

  test("a schedule whose interval the rule editor doesn't offer gets the nearest offered interval that isn't shorter, or weekly, and counts as rescheduled", async () => {
    const intervals = [1, 59, 60, 61, 1440, 10_081, 366 * 24 * 60];
    const file = exportFile({
      rules: intervals.map((everyMinutes) => ({ name: `Every ${everyMinutes}`, code: String(everyMinutes), trigger: { type: "schedule", everyMinutes, view: { type: "all" } }, enabled: true, permissions: [] })),
    });
    const { report } = await importInto(parseImport(file, "bkmrk-json"));
    expect(report).toMatchObject({ rules: 7, rescheduled: 5, skipped: [] });
    const stored = new Map(records<Rule>("rule").map((rule) => [rule.code, rule.trigger]));
    expect(intervals.map((everyMinutes) => (stored.get(String(everyMinutes)) as { everyMinutes: number }).everyMinutes)).toEqual([60, 60, 60, 360, 1440, 10_080, 10_080]);
  });

  test("a version 1 export, without saved searches and with schedules that name no view, imports; a newer version is refused", async () => {
    const file = exportFile({ rules: [{ name: "Old schedule", code: "a", trigger: { type: "schedule", everyMinutes: 60 }, enabled: true, permissions: [] }] }, 1);
    const { report } = await importInto(parseImport(file, "bkmrk-json"));
    expect(report).toMatchObject({ rules: 1, searches: 0, rescoped: 0, skipped: [] });
    expect(library().rules[0]?.trigger).toEqual({ type: "schedule", everyMinutes: 60, view: { type: "all" } });
    expect(() => parseImport(exportFile({}, 3), "bkmrk-json")).toThrow(new ImportError("The file comes from a newer version of bkmrk."));
  });

  test("an undo of the import group removes everything it created and takes back what it added", async () => {
    const saved = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id: saved, set: { address: "https://essays.example.com/long-read", title: "Mine" }, add: { tags: ["kept"] } }]);
    replica.time += 1000;
    const before = library();
    const { group } = await importInto(parseImport(await fixture("firefox.html"), "html"));
    expect(library()).not.toEqual(before);
    const undone = await replica.undo(group);
    expect(undone.outcomes.filter((outcome) => !outcome.undone)).toEqual([]);
    expect(library()).toEqual(before);
  });
});

describe("imported log entries", () => {
  test("name a known source, sync to other devices, and summarize there as the same import", async () => {
    await expect(replica.apply([{ kind: "bookmark", type: "create", id: replica.newId(), set: { address: "https://a.example.com/" } }], { type: "user" }, undefined, "elsewhere" as never)).rejects.toThrow(OpError);
    const { group } = await importInto(parseImport(await fixture("pocket.csv"), "pocket-csv"));
    const other = new Replica(deviceB, 2);
    await other.merge(synced(replica.log));
    const lookup = (on: Replica) => (kind: Kind, id: Id) => on.get(kind, id) as Promise<AnyRecord | undefined>;
    const here = await groupInfo(group, replica.group(group), lookup(replica));
    const there = await groupInfo(group, other.group(group), lookup(other));
    expect(there.action).toEqual({ type: "import", count: 3, source: "pocket" });
    expect(there.action).toEqual(here.action);
    const forged = synced(replica.group(group)).map((entry) => ({ ...entry, imported: "elsewhere" }));
    await expect(new Replica(deviceB, 3).merge(forged as never)).rejects.toThrow(OpError);
  });

  test("keep their source when later text erases theirs, merge on another device as the same entries, and an undo and a redo of the import summarize as it", async () => {
    const { group } = await importInto(parsedOf([item("https://a.example.com/", { title: "A", text: "imported words" }), item("https://b.example.com/", { title: "B" })], { format: "bkmrk-json", source: "bkmrk" }));
    const other = new Replica(deviceB, 2);
    await other.merge(synced(replica.log));
    const bookmark = records<Bookmark>("bookmark").find((record) => record.address === "https://a.example.com/") as Bookmark;
    await replica.apply([{ kind: "bookmark", type: "update", id: bookmark.id, set: { text: "captured words" } }]);
    const erased = replica.group(group).find((entry) => entry.erased === true);
    expect(erased).toMatchObject({ imported: "bkmrk", op: { id: bookmark.id } });
    await other.merge(synced(replica.log));
    await other.merge(synced(replica.log));
    expect(await other.text(bookmark.id)).toBe("captured words");
    expect(other.group(group).every((entry) => entry.imported === "bkmrk")).toBe(true);
    expect(other.group(group).find((entry) => entry.op.id === bookmark.id && entry.erased === true)).toBeDefined();

    const lookup = (kind: Kind, id: Id) => replica.get(kind, id) as Promise<AnyRecord | undefined>;
    const imported = await groupInfo(group, replica.group(group), lookup);
    expect(imported.action).toEqual({ type: "import", count: 2, source: "bkmrk" });
    const undo = await replica.undo(group);
    expect(replica.group(undo.group).some((entry) => entry.imported !== undefined)).toBe(false);
    const undone = await groupInfo(undo.group, replica.group(undo.group), lookup, { info: imported, entries: replica.group(group) });
    expect(undone).toMatchObject({ depth: 1, root: group, action: imported.action });
    const redo = await replica.undo(undo.group);
    const redone = await groupInfo(redo.group, replica.group(redo.group), lookup, { info: undone, entries: replica.group(undo.group) });
    expect(redone).toMatchObject({ depth: 2, root: group, action: imported.action });
    expect(records<Bookmark>("bookmark").filter(isLive).map((record) => record.title).sort()).toEqual(["A", "B"]);
  });
});

describe("exports", () => {
  beforeEach(async () => {
    const parent = replica.newId();
    await replica.apply([{ kind: "collection", type: "create", id: parent, set: { name: "Imported" } }]);
    await importInto(parseImport(await fixture("chrome.html"), "html"));
    await importInto(parseImport(await fixture("raindrop.csv"), "raindrop-csv"), parent);
    await importInto(parseImport(await fixture("pocket.html"), "pocket-html"));
    const board = records<Bookmark>("bookmark").find((record) => record.address === "https://tracker.example.com/board") as Bookmark;
    const recipes = records<Collection>("collection").find((record) => record.name === "Recipes") as Collection;
    await replica.apply([{ kind: "bookmark", type: "update", id: board.id, set: { notes: 'Line one & <two>\n"three"', starred: true }, add: { collections: [recipes.id] } }]);
    const gone = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id: gone, set: { address: "https://deleted.example.com/" } }]);
    await replica.apply([{ kind: "bookmark", type: "delete", id: gone }]);
    await replica.apply([{ kind: "rule", type: "create", id: replica.newId(), set: { name: "Tag news", code: "export default (b) => ({ addTags: ['news'] })" } }]);
    const desserts = records<Collection>("collection").find((record) => record.name === "Desserts") as Collection;
    const [sweet, news, everything, removed] = [replica.newId(), replica.newId(), replica.newId(), replica.newId()];
    await replica.apply([
      { kind: "filter", type: "create", id: sweet, set: { name: "Sweet things", query: "brûlée -tag:old", view: { type: "collection", id: desserts.id } } },
      { kind: "filter", type: "create", id: news, set: { name: "News sites", query: "site:example.com", view: { type: "tag", tag: "news" } } },
      { kind: "filter", type: "create", id: everything, set: { name: "Everything unread", query: "is:unread", view: { type: "all" } } },
      { kind: "filter", type: "create", id: removed, set: { name: "Removed search", query: "gone" } },
      { kind: "filter", type: "create", id: replica.newId(), set: { name: "Starred news", query: "news", view: { type: "starred" } } },
      { kind: "rule", type: "create", id: replica.newId(), set: { name: "Hourly sweets", code: "export default () => ({})", trigger: { type: "schedule", everyMinutes: 60, view: { type: "saved", id: sweet } }, enabled: true }, add: { permissions: ["network"] } },
      { kind: "rule", type: "create", id: replica.newId(), set: { name: "Nightly imports", code: "export default () => ({})", trigger: { type: "schedule", everyMinutes: 1440, view: { type: "collection", id: parent } } } },
      { kind: "rule", type: "create", id: replica.newId(), set: { name: "Weekly archive", code: "export default () => ({})", trigger: { type: "schedule", everyMinutes: 10080, view: { type: "archived" } }, enabled: true } },
      { kind: "rule", type: "create", id: replica.newId(), set: { name: "On save", code: "export default () => ({ addTags: ['saved'] })", trigger: { type: "save" }, enabled: true } },
    ]);
    await replica.apply([{ kind: "filter", type: "delete", id: removed }]);
  });

  test("JSON: importing the export into an empty library gives the same bookmarks, collections, saved searches, and rules with their triggers", async () => {
    const original = library();
    expect(original.searches.map((search) => search.name)).toEqual(["Everything unread", "News sites", "Starred news", "Sweet things"]);
    expect(original.bookmarks.filter((bookmark) => bookmark.starred === true).map((bookmark) => bookmark.address)).toEqual(["https://forms.example.com/t/abc", "https://tracker.example.com/board"]);
    expect(original.rules.find((rule) => rule.name === "Hourly sweets")?.trigger).toEqual({ type: "schedule", everyMinutes: 60, view: { type: "saved", name: "Sweet things" } });
    const text = await collect(exportJson(await exportedLibrary(), { now: replica.time }));
    expect(text).not.toContain("deleted.example.com");
    expect(text).not.toContain("Removed search");
    replica = new Replica(deviceA, 2);
    const { report } = await importInto(parseImport(text, "bkmrk-json"));
    expect(report).toMatchObject({ skipped: [], searches: 4, rules: 5, rescoped: 0 });
    expect(library()).toEqual(original);
    expect(records<Rule>("rule").map((rule) => [rule.enabled, rule.permissions])).toEqual(Array.from({ length: 5 }, () => [false, []]));

    const again = await planImport(replica, parseImport(text, "bkmrk-json"), { parent: null, newId: replica.newId, now: replica.time });
    expect(again.report).toMatchObject({ add: 0, collections: 0, searches: 0, rules: 0 });
    expect(again.changes).toEqual([]);
  });

  test("JSON: the export lists the taught post patterns, and both readers read past them", async () => {
    const pattern = { host: "x.com", pattern: { path: [{ tag: "article", attributes: [["data-testid", "tweet"]] as [string, string][] }] }, taught: 1_795_000_000_000 };
    const text = await collect(exportJson({ ...(await exportedLibrary()), patterns: [pattern] }, { now: replica.time }));
    expect((JSON.parse(text) as { patterns: unknown }).patterns).toEqual([pattern]);
    const whole = readBkmrkJson(text);
    const reader = new BkmrkJsonReader();
    const parts = [...reader.push(text), ...reader.end()];
    expect(parts.filter((part) => part.type === "item")).toHaveLength(whole.items.length);
    expect(whole.items.length).toBeGreaterThan(0);
  });

  test("JSON into a collection: saved searches and schedules name the collections the import resolved below it", async () => {
    const text = await collect(exportJson(await exportedLibrary(), { now: replica.time }));
    replica = new Replica(deviceA, 2);
    const into = replica.newId();
    await replica.apply([{ kind: "collection", type: "create", id: into, set: { name: "From backup" } }]);
    const { group } = await importInto(parseImport(text, "bkmrk-json"), into);
    const { searches, rules } = library();
    expect(searches.find((search) => search.name === "Sweet things")?.view).toEqual({ type: "collection", path: "From backup / Recipes / Desserts" });
    expect(rules.find((rule) => rule.name === "Nightly imports")?.trigger).toEqual({ type: "schedule", everyMinutes: 1440, view: { type: "collection", path: "From backup / Imported" } });
    await replica.undo(group);
    expect(library()).toMatchObject({ bookmarks: [], collections: ["From backup"], searches: [], rules: [] });
  });

  test("JSON with page text carries each bookmark's text", async () => {
    const texts = async (bookmarks: readonly Bookmark[]) => bookmarks.map((bookmark) => `Text of ${bookmark.address}`);
    const text = await collect(exportJson(await exportedLibrary(), { now: replica.time, texts }));
    const parsed = parseImport(text, "bkmrk-json");
    expect(parsed.items.every((entry) => entry.text === `Text of ${entry.address}`)).toBe(true);
    replica = new Replica(deviceA, 2);
    await importInto(parsed);
    const imported = records<Bookmark>("bookmark")[0] as Bookmark;
    expect(await replica.text(imported.id)).toBe(`Text of ${imported.address}`);
  });

  test("HTML: importing the export gives the same bookmarks, tags, notes, collections, archived flags, and times to the second", async () => {
    const original = library();
    const text = await collect(exportHtml(await exportedLibrary()));
    expect(text).not.toContain("deleted.example.com");
    replica = new Replica(deviceA, 2);
    await importInto(parseImport(text, "html"));
    const seconds = (bookmarks: typeof original.bookmarks) => bookmarks.map((bookmark) => ({ ...bookmark, savedAt: Math.floor(bookmark.savedAt / 1000) }));
    expect(seconds(library().bookmarks)).toEqual(seconds(original.bookmarks));
    expect(library().collections).toEqual(original.collections);
  });

  test("HTML: tags with commas, titles a plain bookmark file can't hold, and exact notes come back the same, and importing again changes nothing", async () => {
    replica = new Replica(deviceA, 3);
    const awkward = [
      { address: "https://awkward.example.com/commas", title: "Commas", tags: ["a, b", "c", 'say "hi"', "<x> & y"], notes: "  Leading spaces\r\nWindows lines\r\n\r\nAnd a trailing newline\n" },
      { address: "https://awkward.example.com/same", title: "https://awkward.example.com/same", tags: [], notes: "\t" },
      { address: "https://awkward.example.com/none", title: "[no title]", tags: ["über"], notes: "</DD><DT>not a link" },
      { address: "https://awkward.example.com/markup", title: "<b>Bold</b> &amp; plain", tags: [","], notes: "" },
      { address: "https://awkward.example.com/empty", title: "", tags: [], notes: "\n\n" },
    ];
    for (const fields of awkward) {
      const { tags, ...set } = fields;
      await replica.apply([{ kind: "bookmark", type: "create", id: replica.newId(), set, add: { tags } }]);
    }
    const original = library();
    expect(original.bookmarks.map((bookmark) => bookmark.title)).toEqual(["Commas", "", "<b>Bold</b> &amp; plain", "[no title]", "https://awkward.example.com/same"]);
    const text = await collect(exportHtml(await exportedLibrary()));
    replica = new Replica(deviceA, 4);
    await importInto(parseImport(text, "html"));
    const seconds = (bookmarks: typeof original.bookmarks) => bookmarks.map((bookmark) => ({ ...bookmark, savedAt: Math.floor(bookmark.savedAt / 1000) }));
    expect(seconds(library().bookmarks)).toEqual(seconds(original.bookmarks));
    const { report } = await importInto(parseImport(text, "html"));
    expect(report).toMatchObject({ add: 0, merge: 0, unchanged: awkward.length, tags: 0 });
  });

  test("HTML: a bookmark in two collections appears in both folders, and archived ones in the Archived folder", async () => {
    const text = await collect(exportHtml(await exportedLibrary()));
    const parsed = parseImport(text, "html");
    const multi = pathItems(parsed).filter((entry) => entry.notes.startsWith("Line one"));
    expect(multi.map((entry) => entry.folders)).toEqual([[["Recipes"]], [["Work"]]]);
    expect(multi[0]?.notes).toBe('Line one & <two>\n"three"');
    expect(parsed.items.filter((entry) => entry.archived).map((entry) => entry.address)).toEqual(["https://archive.example.com/old"]);
    expect(text).toContain('<DT><H3 DATA-BKMRK="archived">Archived</H3>');
  });
});

function deepest(): number {
  const parents = collectionParents(records<Collection>("collection"));
  let most = 0;
  for (const id of parents.keys()) {
    let depth = 0;
    for (let at: Id | null = id; at !== null; at = parents.get(at) ?? null) depth++;
    most = Math.max(most, depth);
  }
  return most;
}

async function freshImport(text: string, format: Parameters<typeof parseImport>[1]): Promise<ImportReport> {
  replica = new Replica(deviceA);
  return (await importInto(parseImport(text, format))).report;
}

function importGrowth(small: string, large: string, format: Parameters<typeof parseImport>[1]): Promise<number> {
  return growth(() => freshImport(small, format), () => freshImport(large, format), 3);
}

const nestedHtml = (depth: number, inside: string) => `<DL><p>${"<DT><H3>a</H3><DL><p>".repeat(depth)}${inside}`;

describe("deeply nested and large files", { timeout: 30_000 }, () => {
  test(`40,000 nested folders import as ${MAX_COLLECTION_DEPTH} collections, the bookmark in the deepest, the rest counted as merged`, async () => {
    const nested = (depth: number) => nestedHtml(depth, '<DT><A HREF="https://deep.example.com/">Deep</A>');
    const report = await freshImport(nested(40_000), "html");
    expect(report).toMatchObject({ add: 1, collections: MAX_COLLECTION_DEPTH, flattened: 40_000 - MAX_COLLECTION_DEPTH });
    expect(deepest()).toBe(MAX_COLLECTION_DEPTH);
    expect(library().bookmarks[0]?.collections[0]?.split(" / ")).toHaveLength(MAX_COLLECTION_DEPTH);
    expect(await importGrowth(nested(10_000), nested(40_000), "html")).toBeLessThan(8);
  });

  test("a bkmrk JSON file with a chain of 4,000 parents imports in linear time", async () => {
    const file = (length: number) => {
      const collections = Array.from({ length }, (_, i) => ({ id: `c${i}`, name: `n${i}`, parent: i === 0 ? null : `c${i - 1}` }));
      const bookmarks = [{ address: "https://chain.example.com/", title: "Chain", notes: "", tags: [], collections: [`c${length - 1}`], archived: false, savedAt: "2026-01-01T00:00:00.000Z" }];
      return JSON.stringify({ format: "bkmrk", version: 1, exportedAt: "2026-11-27T00:00:00.000Z", pageText: false, collections, bookmarks, rules: [] });
    };
    const report = await freshImport(file(4000), "bkmrk-json");
    expect(report).toMatchObject({ add: 1, collections: MAX_COLLECTION_DEPTH, flattened: 4000 - MAX_COLLECTION_DEPTH });
    expect(library().bookmarks[0]?.collections[0]?.split(" / ").at(-1)).toBe(`n${MAX_COLLECTION_DEPTH - 1}`);
    expect(await importGrowth(file(1000), file(4000), "bkmrk-json")).toBeLessThan(8);
  });

  test("20,000 links under 1,000 nested folders import in linear time", async () => {
    const file = (depth: number, count: number) => {
      let links = "";
      for (let i = 0; i < count; i++) links += `<DT><A HREF="https://links.example.com/${i}" ADD_DATE="${1600000000 + i}">Page ${i}</A>\n`;
      return nestedHtml(depth, links);
    };
    const report = await freshImport(file(1000, 20_000), "html");
    expect(report).toMatchObject({ add: 20_000, collections: MAX_COLLECTION_DEPTH, flattened: 1000 - MAX_COLLECTION_DEPTH });
    expect(await importGrowth(file(250, 2500), file(1000, 10_000), "html")).toBeLessThan(8);
  });

  test("a Raindrop folder cell of 4,000 names imports in linear time, its names past 1,024 dropped", async () => {
    const header = "id,title,note,excerpt,url,folder,tags,created,cover,highlights,favorite\n";
    const file = (names: number) => `${header}1,Deep,,,https://raindrop.example.com/,${Array.from({ length: names }, (_, i) => `f${i}`).join("/")},,2026-01-01T00:00:00Z,,,\n`;
    const report = await freshImport(file(4000), "raindrop-csv");
    expect(report).toMatchObject({ add: 1, collections: MAX_COLLECTION_DEPTH, flattened: 1024 - MAX_COLLECTION_DEPTH });
    expect(await importGrowth(file(1000), file(4000), "raindrop-csv")).toBeLessThan(8);
  });

  test("browser bookmarks 5,000 folders deep import as 32 collections", async () => {
    let node: BrowserBookmarkNode = { id: "link", title: "Deep", url: "https://deep.example.com/" };
    for (let i = 5000; i >= 1; i--) node = { id: `f${i}`, title: `Folder ${i}`, children: [node] };
    const parsed = readBrowserBookmarks([{ id: "root", title: "", children: [{ id: "bar", title: "Bookmarks bar", children: [node] }] }]);
    expect(parsed.folders).toHaveLength(MAX_COLLECTION_DEPTH);
    expect(parsed.flattened).toBe(5000 - MAX_COLLECTION_DEPTH);
    const { report } = await importInto(parsed);
    expect(report).toMatchObject({ add: 1, collections: MAX_COLLECTION_DEPTH });
  });

  test("folders imported into a nested collection stop at the limit counted from the top", async () => {
    let parent: Id | null = null;
    for (let i = 0; i < MAX_COLLECTION_DEPTH - 2; i++) {
      const id = replica.newId();
      await replica.apply([{ kind: "collection", type: "create", id, set: { name: `Level ${i + 1}`, parent } }]);
      parent = id;
    }
    const { report } = await importInto(parseImport(nestedHtml(3, '<DT><A HREF="https://nested.example.com/">Nested</A>'), "html"), parent);
    expect(report).toMatchObject({ add: 1, collections: 2, flattened: 1 });
    expect(deepest()).toBe(MAX_COLLECTION_DEPTH);
  });

  test("undoing an import that created 16,000 collections takes time linear in their number", async () => {
    const imported = async (count: number) => {
      replica = new Replica(deviceA);
      const { group } = await importInto(parseImport(`<DL><p>${"<DT><H3>f</H3><DL><p></DL><p>".repeat(count).replaceAll("<H3>f", () => `<H3>f${replica.newId()}`)}`, "html"));
      const undone = replica;
      return () => undone.undo(group);
    };
    const undo = await imported(16_000);
    expect(records<Collection>("collection").filter(isLive)).toHaveLength(16_000);
    await undo();
    expect(records<Collection>("collection").filter(isLive)).toEqual([]);
    expect(await preparedGrowth(() => imported(4000), () => imported(16_000), 3)).toBeLessThan(8);
  });

  test(`a file of 200,000 bookmarks reads and plans, and one of more than ${IMPORT_LIMITS.items.toLocaleString("en-US")} is refused`, { timeout: 60_000 }, async () => {
    const links = (count: number) => {
      const parts: string[] = [];
      for (let i = 0; i < count; i++) parts.push(`<DT><A HREF="https://many.example.com/${i}">Page ${i}</A>`);
      return `<DL><p>${parts.join("\n")}`;
    };
    const parsed = parseImport(links(200_000), "html");
    const { report } = await planImport(replica, parsed, { parent: null, newId: replica.newId, now: replica.time });
    expect(report.add).toBe(200_000);
    const refused = (text: string, format: Parameters<typeof parseImport>[1]) => {
      try {
        parseImport(text, format);
      } catch (error) {
        return error instanceof ImportError ? error.message : error;
      }
      return "read";
    };
    const tooMany = "The file has more than 250,000 bookmarks, the most bkmrk can import at once.";
    const over = IMPORT_LIMITS.items + 1;
    expect(refused(links(over), "html")).toBe(tooMany);
    expect(refused(`url\n${"https://many.example.com/\n".repeat(over)}`, "pocket-csv")).toBe(tooMany);
    expect(refused(`[${'{"href":"https://many.example.com/"},'.repeat(over)}{}]`, "pinboard-json")).toBe(tooMany);
    expect(refused(`<DL><p>${"<DT><H3>f</H3><DL><p></DL><p>".repeat(IMPORT_LIMITS.folders + 1)}`, "html")).toBe("The file has more than 250,000 folders, the most bkmrk can import at once.");
    const rules = Array.from({ length: IMPORT_LIMITS.rules + 1 }, (_, i) => ({ name: `Rule ${i}`, code: "export default () => ({})", trigger: { type: "manual" } }));
    const bkmrk = JSON.stringify({ format: "bkmrk", version: 1, exportedAt: "2026-11-27T00:00:00.000Z", pageText: false, collections: [], bookmarks: [], rules });
    expect(refused(bkmrk, "bkmrk-json")).toBe("The file has more than 10,000 rules, the most bkmrk can import at once.");
    expect(refused(`${"[".repeat(1_000_000)}${"]".repeat(1_000_000)}`, "pinboard-json")).toBe("The file has more than bkmrk can import at once.");
  });
});

describe("a library merged 5,000 collections deep", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    const { entries, ids } = await deepChain(5000);
    replica.time += 10_000;
    await replica.merge(entries);
    const bookmark = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id: bookmark, set: { address: "https://deepest.example.com/", title: "Deepest" }, add: { collections: [ids.at(-1) as Id] } }]);
  }, 60_000);

  test("HTML: the export writes each collection once, nested as shown, and imports back", async () => {
    const text = await collect(exportHtml(await exportedLibrary()));
    expect(text.match(/<H3 /g)).toHaveLength(5000);
    let depth = 0;
    let most = 0;
    for (const tag of text.matchAll(/<DL><p>|<\/DL><p>/g)) {
      depth += tag[0] === "<DL><p>" ? 1 : -1;
      most = Math.max(most, depth);
    }
    expect(most).toBe(MAX_COLLECTION_DEPTH + 1);
    replica = new Replica(deviceA, 2);
    const { report } = await importInto(parseImport(text, "html"));
    expect(report).toMatchObject({ add: 1, collections: 5000, flattened: 0 });
    expect(deepest()).toBe(MAX_COLLECTION_DEPTH);
  });

  test("JSON: the export lists each collection once, parents first, and imports back", async () => {
    const text = await collect(exportJson(await exportedLibrary(), { now: replica.time }));
    const listed = (JSON.parse(text) as { collections: { id: Id; parent: Id | null }[] }).collections;
    expect(new Set(listed.map((collection) => collection.id)).size).toBe(5000);
    const seen = new Set<Id | null>([null]);
    for (const collection of listed) {
      expect(seen.has(collection.parent)).toBe(true);
      seen.add(collection.id);
    }
    replica = new Replica(deviceA, 2);
    const { report } = await importInto(parseImport(text, "bkmrk-json"));
    expect(report).toMatchObject({ add: 1, collections: 5000, flattened: 0 });
    expect(deepest()).toBe(MAX_COLLECTION_DEPTH);
  });
});
