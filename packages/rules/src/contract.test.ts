// Pins rule API version 14: what a rule receives, what it may return, the
// globals it sees, the errors it gets, and the default limits. A change that
// makes any test here fail changes the API: bump RULE_API_VERSION in
// contract.ts, update docs/RULE-API.md, and pin the new behavior here.
import { DETAILS_MAX_LENGTH, nextDetails, prepareDetails, type BookmarkDetails, type Id } from "@bkmrk/core";
import { deviceA, Replica } from "@bkmrk/core/test-helpers";
import { beforeAll, describe, expect, test } from "vitest";
import { CHANGE_LIMITS } from "./changes.ts";
import { planChanges } from "./plan.ts";
import { DEFAULT_LIMITS, RESPONSE_HEADERS, RULE_API_VERSION, RULE_ERROR_KINDS, type BookmarkView, type RuleChanges } from "./contract.ts";
import { createSandbox, Sandbox } from "./sandbox.ts";
import { testView } from "./test-helpers.ts";
import { bookmarkView } from "./view.ts";
import { parseRunRequest } from "./wire.ts";

let sandbox: Sandbox;

beforeAll(async () => {
  sandbox = await createSandbox();
});

test("the rule API is version 14", () => {
  expect(RULE_API_VERSION).toBe(14);
});

describe("the view", () => {
  async function sent(address: string, details?: BookmarkDetails) {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id, set: { address } }]);
    const view = bookmarkView(replica.bookmark(id as Id), "", [], details);
    return { view, passes: parseRunRequest({ source: "export default () => ({})", views: [view], permissions: [] }) !== undefined };
  }

  test("a bookmark with an address of any stored length passes the message check", async () => {
    const { view, passes } = await sent(`https://example.com/?data=${"a".repeat(100_000)}#${"b".repeat(100_000)}`);
    expect(view.address.length).toBeGreaterThan(200_000);
    expect(passes).toBe(true);
  });

  test("details that their read time takes past the length cap pass the message check", async () => {
    let past = 0;
    for (let size = 1; size <= 40; size++) {
      const body = (length: number) => [{ text: `${'"'.repeat(length)} end` }];
      const read = prepareDetails({ type: "question", body: body(8_000), answer: { body: body(8_000 + size * 10) }, answers: 4 }) as BookmarkDetails;
      const stored = nextDetails(read, undefined, Date.UTC(2026, 10, 27));
      if (JSON.stringify(stored).length > DETAILS_MAX_LENGTH) past++;
      expect((await sent("https://example.com/", stored)).passes, `size ${size}`).toBe(true);
    }
    expect(past).toBeGreaterThan(0);
  });

  async function fixture(): Promise<BookmarkView> {
    const replica = new Replica(deviceA);
    const [reading, later, work, gone, bookmark] = [replica.newId(), replica.newId(), replica.newId(), replica.newId(), replica.newId()];
    await replica.apply([
      { kind: "collection", type: "create", id: reading, set: { name: "Reading", parent: null } },
      { kind: "collection", type: "create", id: later, set: { name: "Later", parent: reading } },
      { kind: "collection", type: "create", id: work, set: { name: "Work", parent: null } },
      { kind: "collection", type: "create", id: gone, set: { name: "Gone", parent: null } },
      {
        kind: "bookmark",
        type: "create",
        id: bookmark,
        createdAt: Date.UTC(2025, 5, 1),
        set: { address: "https://Example.com:8443/a/b?utm_source=news&q=caf%C3%A9&q=2#top", title: "Example", notes: "Some notes", text: "Page text" },
        add: { tags: ["Zeta", "alpha"], collections: [work, later, gone] },
      },
    ]);
    await replica.apply([{ kind: "collection", type: "delete", id: gone }]);
    replica.time += 1000;
    await replica.apply([{ kind: "bookmark", type: "update", id: bookmark, set: { archived: true, starred: true } }]);
    const collections = await replica.collections();
    return bookmarkView(replica.bookmark(bookmark as Id), await replica.text(bookmark), collections);
  }

  test("has exactly these fields for a fixture bookmark", async () => {
    const view = await fixture();
    expect(view).toEqual({
      id: view.id,
      address: "https://example.com:8443/a/b?utm_source=news&q=caf%C3%A9&q=2#top",
      origin: "https://example.com:8443",
      protocol: "https:",
      host: "example.com:8443",
      hostname: "example.com",
      port: "8443",
      pathname: "/a/b",
      search: "?utm_source=news&q=caf%C3%A9&q=2",
      hash: "#top",
      params: [
        ["utm_source", "news"],
        ["q", "café"],
        ["q", "2"],
      ],
      title: "Example",
      notes: "Some notes",
      tags: ["alpha", "zeta"],
      collections: [["Reading", "Later"], ["Work"]],
      text: "Page text",
      archived: true,
      starred: true,
      savedAt: Date.UTC(2025, 5, 1),
      changedAt: Date.UTC(2026, 0, 1) + 1000,
      type: null,
      kinds: [],
      details: null,
      suggestedTags: [],
      link: null,
    });
    expect(Object.keys(view)).toEqual([
      "id",
      "address",
      "origin",
      "protocol",
      "host",
      "hostname",
      "port",
      "pathname",
      "search",
      "hash",
      "params",
      "title",
      "notes",
      "tags",
      "collections",
      "text",
      "archived",
      "starred",
      "savedAt",
      "changedAt",
      "type",
      "kinds",
      "details",
      "suggestedTags",
      "link",
    ]);
  });

  test("holds what the link checks found once a check ran, and null before", async () => {
    const view = await fixture();
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id, createdAt: Date.UTC(2025, 5, 1), set: { address: "https://example.com/old", title: "Old" } }]);
    const bookmark = replica.bookmark(id as Id);
    const checkedAt = Date.UTC(2026, 0, 2);
    expect(bookmarkView(bookmark, "", [], undefined, [], { status: "unchecked" }).link).toBeNull();
    expect(bookmarkView(bookmark, "", [], undefined, [], { status: "moved", checkedAt, since: checkedAt, finalAddress: "https://example.com/new", outcome: { type: "moved", final: "https://example.com/new" } }).link).toEqual({
      status: "moved",
      checkedAt,
      finalAddress: "https://example.com/new",
    });
    expect(bookmarkView(bookmark, "", [], undefined, [], { status: "broken", checkedAt, since: checkedAt, outcome: { type: "gone", status: 404 } }).link).toEqual({ status: "broken", checkedAt });
    expect(view.link).toBeNull();
  });

  test("reaches the rule as the same data, frozen all the way down", async () => {
    const view = await fixture();
    const source = `export default (b) => {
      const frozen = (value) => typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
      console.log(JSON.stringify(b));
      return { archived: frozen(b) && Object.getPrototypeOf(b) === Object.prototype && Array.isArray(b.tags) };
    }`;
    const result = await sandbox.run(source, view);
    expect(result).toMatchObject({ ok: true, changes: { archived: true } });
    expect(JSON.parse(result.logs[0]?.text ?? "")).toEqual(view);
  });
});

describe("the suggested tags", () => {
  test("reach the rule as `{ tag, score }` items in the order given, frozen, and come from the run, not the bookmark", async () => {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/" }, add: { tags: ["kept"] } }]);
    const suggested = [
      { tag: "baking", score: 0.92 },
      { tag: "bread", score: 0.5 },
    ];
    const view = bookmarkView(replica.bookmark(id as Id), "", [], undefined, suggested);
    expect(view.suggestedTags).toEqual(suggested);
    expect(bookmarkView(replica.bookmark(id as Id), "", []).suggestedTags).toEqual([]);
    const source = `export default (b) => {
      const frozen = (value) => typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
      console.log(JSON.stringify(b.suggestedTags));
      return { addTags: b.suggestedTags.filter((s) => s.score >= 0.6).map((s) => s.tag), archived: frozen(b.suggestedTags) };
    }`;
    const result = await sandbox.run(source, view);
    expect(result).toMatchObject({ ok: true, changes: { addTags: ["baking"], archived: true } });
    expect(JSON.parse(result.logs[0]?.text ?? "")).toEqual(suggested);
  });
});

describe("the details", () => {
  const recipe = {
    type: "recipe",
    name: "Lentil soup",
    authors: ["Ada Cook"],
    yield: "4 servings",
    total: { minutes: 45 },
    ingredients: ["1 cup lentils", "2 carrots"],
    steps: ["Rinse the lentils.", "Simmer for 40 minutes."],
    sections: [{ name: "Soup", start: 0 }],
    rating: { value: 4.5, count: 12 },
  } satisfies BookmarkDetails;

  test("reach the rule as `type`, `kinds`, and `details`, frozen all the way down", async () => {
    const view = testView({ type: "recipe", details: recipe });
    const source = `export default (b) => {
      const frozen = (value) => typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(frozen));
      console.log(JSON.stringify([b.type, b.kinds, b.details]));
      return { archived: frozen(b.details) && frozen(b.kinds) && b.details.ingredients.length === 2 && b.details.total.minutes === 45 };
    }`;
    const result = await sandbox.run(source, view);
    expect(result).toMatchObject({ ok: true, changes: { archived: true } });
    expect(JSON.parse(result.logs[0]?.text ?? "")).toEqual(["recipe", ["recipe"], recipe]);
  });

  test("reach the rule as `kinds` from the type to its most general kind, from a stored bookmark's details", async () => {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://films.example/w/1" } }]);
    const movie = { type: "movie", kind: "episode", series: "Harbor Lights", season: 2, episode: 5 } satisfies BookmarkDetails;
    const view = bookmarkView(replica.bookmark(id as Id), "", [], movie);
    expect(view.kinds).toEqual(["movie", "video", "media"]);
    const source = `export default (b) => {
      if (b.kinds.includes("video")) return { addTags: [b.kinds.join(" ")] };
    }`;
    expect(await sandbox.run(source, view)).toMatchObject({ ok: true, changes: { addTags: ["movie video media"] } });
    expect(await sandbox.run(source, testView({ type: "podcast", details: { type: "podcast", kind: "episode" } }))).toMatchObject({ ok: true, changes: {} });
    expect(await sandbox.run(source, testView())).toMatchObject({ ok: true, changes: {} });
    expect(testView().kinds).toEqual([]);
  });

  test("reach the rule as a video's channel, length in seconds, day, description, and views", async () => {
    const video = {
      type: "video",
      channel: "Envenom",
      duration: 237,
      published: Date.UTC(2026, 10, 4),
      description: "Studio session.\nRecorded live.",
      views: 1_204_331,
      viewsReadAt: Date.UTC(2026, 11, 4),
    } satisfies BookmarkDetails;
    const view = testView({ type: "video", details: video });
    const source = `export default (b) => {
      console.log(JSON.stringify([b.type, b.details]));
      return b.type === "video" && b.details.duration > 180 ? { addTags: [b.details.channel] } : undefined;
    }`;
    const result = await sandbox.run(source, view);
    expect(result).toMatchObject({ ok: true, changes: { addTags: ["envenom"] } });
    expect(JSON.parse(result.logs[0]?.text ?? "")).toEqual(["video", video]);
  });

  test("reach the rule as a repository's owner, name, description, language, license, topics, counts, branch, and flags", async () => {
    const repository = {
      type: "repository",
      owner: "lumen-labs",
      name: "glowworm",
      description: "Tiny static site server with live reload",
      language: "Go",
      license: "MIT",
      topics: ["http", "live-reload"],
      stars: 12_345,
      forks: 874,
      countsReadAt: Date.UTC(2026, 11, 4),
      defaultBranch: "main",
      archived: true,
      fork: true,
    } satisfies BookmarkDetails;
    const view = testView({ type: "repository", details: repository });
    const source = `export default (b) => {
      console.log(JSON.stringify([b.type, b.details]));
      return b.type === "repository" && b.details.stars > 1000 ? { addTags: [b.details.language, b.details.owner + "/" + b.details.name] } : undefined;
    }`;
    const result = await sandbox.run(source, view);
    expect(result).toMatchObject({ ok: true, changes: { addTags: ["go", "lumen-labs/glowworm"] } });
    expect(JSON.parse(result.logs[0]?.text ?? "")).toEqual(["repository", repository]);
  });

  test("reach the rule as a snippet's owner, description, files, visibility, counts, and dates, with its code as the page text", async () => {
    const snippet = {
      type: "snippet",
      owner: "ana-ferro",
      description: "Print a day of tide times",
      files: [
        { name: "tide_table.py", language: "Python", lines: 17 },
        { name: "tides.csv", lines: 3, bytes: 64 },
      ],
      moreFiles: 2,
      visibility: "secret",
      stars: 42,
      forks: 7,
      countsReadAt: Date.UTC(2026, 11, 4),
      created: Date.UTC(2026, 2, 14),
      updated: Date.UTC(2026, 10, 20),
    } satisfies BookmarkDetails;
    const view = testView({ type: "snippet", details: snippet, text: "tide_table.py\n\ndef tide_heights_for(day):\n    return []" });
    const source = `export default (b) => {
      console.log(JSON.stringify([b.type, b.kinds, b.details]));
      const python = b.details.files.some((file) => file.language === "Python");
      return python && b.text.includes("\\n    return") ? { addTags: [b.details.owner, b.details.visibility] } : undefined;
    }`;
    const result = await sandbox.run(source, view);
    expect(result).toMatchObject({ ok: true, changes: { addTags: ["ana-ferro", "secret"] } });
    expect(JSON.parse(result.logs[0]?.text ?? "")).toEqual(["snippet", ["snippet"], snippet]);
  });

  test("reach the rule as a paper's title, authors, author count, venue, date, abstract, DOI, arXiv id, volume, issue, and pages", async () => {
    const paper = {
      type: "paper",
      title: "Lantern Fish Migrate by Moonlight",
      authors: ["Ferro, Ana", "Dmitri Okafor"],
      authorCount: 12,
      venue: "Journal of Night Fish",
      date: "2024-03",
      abstract: "We tagged 400 lantern fish.\nThey rose with the moon.",
      doi: "10.5555/jx.2024.0117",
      arxiv: "4903.01234",
      volume: "12",
      issue: "3",
      pages: "41–58",
    } satisfies BookmarkDetails;
    const view = testView({ type: "paper", details: paper });
    const source = `export default (b) => {
      console.log(JSON.stringify([b.type, b.details]));
      return b.type === "paper" && b.details.date.startsWith("2024") ? { addTags: [b.details.venue, b.details.authors[0]] } : undefined;
    }`;
    const result = await sandbox.run(source, view);
    expect(result).toMatchObject({ ok: true, changes: { addTags: ["ferro, ana", "journal of night fish"] } });
    expect(JSON.parse(result.logs[0]?.text ?? "")).toEqual(["paper", paper]);
  });

  test("reach the rule as a question's text, asker, day, tags, answer count, score, and one answer", async () => {
    const question = {
      type: "question",
      body: [{ text: "Why does my kettle whistle twice?" }, { text: "kettle.boil()\n  .whistle()", code: true }],
      author: "Wren Holloway",
      published: 1_700_000_000_000,
      tags: ["kettles", "acoustics"],
      answers: 3,
      score: -2,
      answer: { body: [{ text: "The lid rattles first." }], author: "Ivo Marsh", published: 1_700_000_600_000, score: 41, accepted: true },
      countsReadAt: 1_700_000_900_000,
    } satisfies BookmarkDetails;
    const view = testView({ type: "question", details: question });
    const source = `export default (b) => {
      console.log(JSON.stringify([b.type, b.details]));
      return b.type === "question" && b.details.answer.accepted ? { addTags: ["answered", ...b.details.tags] } : undefined;
    }`;
    const result = await sandbox.run(source, view);
    expect(result).toMatchObject({ ok: true, changes: { addTags: ["acoustics", "answered", "kettles"] } });
    expect(JSON.parse(result.logs[0]?.text ?? "")).toEqual(["question", question]);
  });

  test("reach the rule as a thread's opening post, author, day, forum, tags, counts, and linked host", async () => {
    const discussion = {
      type: "discussion",
      body: [{ text: "Show us your workbench." }, { text: "bench.level()\n  .clamp()", code: true }],
      author: "Tamsin Reed",
      published: 1_700_000_000_000,
      forum: "Workshop",
      tags: ["tools", "wood"],
      comments: 128,
      score: -3,
      linkHost: "bench.example",
      countsReadAt: 1_700_000_900_000,
    } satisfies BookmarkDetails;
    const view = testView({ type: "discussion", details: discussion });
    const source = `export default (b) => {
      console.log(JSON.stringify([b.type, b.details]));
      return b.type === "discussion" && b.details.comments > 100 ? { addTags: ["busy", b.details.forum, b.details.linkHost] } : undefined;
    }`;
    const result = await sandbox.run(source, view);
    expect(result).toMatchObject({ ok: true, changes: { addTags: ["bench.example", "busy", "workshop"] } });
    expect(JSON.parse(result.logs[0]?.text ?? "")).toEqual(["discussion", discussion]);
  });

  test("reach the rule as a book's, a movie's, a podcast's, and music's fields", async () => {
    const works = [
      { type: "book", authors: ["Mara Quillon"], isbn: "9781555550127", pages: 412, series: "Tidewater", position: "1", rating: { value: 4.12, best: 5, count: 18234 }, ratingReadAt: 1_700_000_900_000 },
      { type: "movie", kind: "episode", series: "Harbor Watch", season: 2, episode: 5, directors: ["Calder Fenn"], runtime: 52, contentRating: "TV-14" },
      { type: "podcast", kind: "episode", show: "Night Shift", episode: 42, duration: 3_130, hosts: ["Ada Loom"] },
      { type: "music", kind: "album", artists: ["Lantern Moth"], trackCount: 12, tracks: ["Low Tide Static", "Gull Choir"], label: "Tidepool Records" },
    ] satisfies BookmarkDetails[];
    const source = `export default (b) => {
      console.log(JSON.stringify([b.type, b.details]));
      const d = b.details;
      const by = { book: d.authors, movie: d.directors, podcast: d.hosts, music: d.artists }[b.type];
      return { addTags: [b.type, d.kind ?? "work", ...by] };
    }`;
    for (const details of works) {
      const result = await sandbox.run(source, testView({ type: details.type, details }));
      expect(JSON.parse(result.logs[0]?.text ?? ""), details.type).toEqual([details.type, details]);
      expect(result.ok && [...(result.changes.addTags ?? [])].sort(), details.type).toEqual([details.type, "kind" in details ? details.kind : "work", ...{ book: ["mara quillon"], movie: ["calder fenn"], podcast: ["ada loom"], music: ["lantern moth"] }[details.type]].sort());
    }
  });

  test("can't be written: assignment throws and no change field names them", async () => {
    const view = testView({ type: "recipe", details: recipe });
    const result = await sandbox.run(`export default (b) => { b.details.ingredients.push("salt"); }`, view);
    expect(result).toMatchObject({ ok: false, error: { kind: "runtime" } });
    expect(await sandbox.run(`export default (b) => { b.details = null; }`, view)).toMatchObject({ ok: false, error: { kind: "runtime" } });
    expect(await sandbox.run(`export default () => ({ details: { type: "article" } })`, view)).toMatchObject({ ok: false, error: { kind: "invalid-result" } });
    expect(await sandbox.run(`export default () => ({ type: "article" })`, view)).toMatchObject({ ok: false, error: { kind: "invalid-result" } });
  });
});

describe("the globals", () => {
  const STANDARD = [
    "Error",
    "EvalError",
    "RangeError",
    "ReferenceError",
    "SyntaxError",
    "TypeError",
    "URIError",
    "InternalError",
    "AggregateError",
    "Array",
    "Object",
    "Function",
    "Iterator",
    "parseInt",
    "parseFloat",
    "isNaN",
    "isFinite",
    "decodeURI",
    "decodeURIComponent",
    "encodeURI",
    "encodeURIComponent",
    "escape",
    "unescape",
    "Infinity",
    "NaN",
    "undefined",
    "Number",
    "Boolean",
    "String",
    "Math",
    "Reflect",
    "Symbol",
    "globalThis",
    "BigInt",
    "Date",
    "RegExp",
    "JSON",
    "Proxy",
    "Map",
    "Set",
    "WeakMap",
    "WeakSet",
    "ArrayBuffer",
    "SharedArrayBuffer",
    "Uint8ClampedArray",
    "Int8Array",
    "Uint8Array",
    "Int16Array",
    "Uint16Array",
    "Int32Array",
    "Uint32Array",
    "BigInt64Array",
    "BigUint64Array",
    "Float16Array",
    "Float32Array",
    "Float64Array",
    "DataView",
    "Promise",
    "WeakRef",
    "FinalizationRegistry",
    "console",
  ];
  const source = "export default () => ({ title: Reflect.ownKeys(globalThis).map(String).join(' ') })";
  const fetch = async () => {
    throw new Error("unused");
  };

  test("are the standard built-ins without eval, plus console", async () => {
    const result = await sandbox.run(source, testView(), { fetch });
    expect(result).toMatchObject({ ok: true, changes: { title: [...STANDARD, "Symbol(Symbol.toStringTag)"].join(" ") } });
  });

  test("add fetch with the network permission", async () => {
    const result = await sandbox.run(source, testView(), { permissions: ["network"], fetch });
    expect(result).toMatchObject({ ok: true, changes: { title: [...STANDARD, "fetch", "Symbol(Symbol.toStringTag)"].join(" ") } });
  });

  test("give console four levels and fetch's response these members", async () => {
    const respond = async () => ({ status: 200, statusText: "OK", url: "https://api.example.com/", redirected: false, headers: [], body: "" });
    const shape = `export default async () => {
      const response = await fetch("https://api.example.com/");
      return { addTags: Object.keys(console), title: Object.keys(response).join(" "), notes: Object.keys(response.headers).join(" ") };
    }`;
    expect(await sandbox.run(shape, testView(), { permissions: ["network"], fetch: respond })).toMatchObject({
      ok: true,
      changes: { addTags: ["error", "info", "log", "warn"], title: "ok status statusText url redirected headers text json", notes: "get has" },
    });
    expect(RESPONSE_HEADERS).toEqual(["content-language", "content-length", "content-type", "etag", "last-modified"]);
  });
});

describe("the changes", () => {
  test.each<[string, RuleChanges | undefined, unknown]>([
    ["nothing", undefined, {}],
    ["addTags", { addTags: ["Read Later", "read later"] }, { addTags: ["read later"] }],
    ["removeTags", { removeTags: ["Old"] }, { removeTags: ["old"] }],
    ["title", { title: " New\ttitle " }, { title: "New title" }],
    ["notes", { notes: "Line one\nline two" }, { notes: "Line one\nline two" }],
    ["address", { address: "HTTP://Example.com/?utm_source=x" }, { address: "http://example.com/?utm_source=x" }],
    ["archived", { archived: true }, { archived: true }],
    ["starred", { starred: false }, { starred: false }],
    ["collection", { collection: "Repos" }, { addCollections: [["Repos"]] }],
    ["collection as a path", { collection: ["Reading", "Later"] }, { addCollections: [["Reading", "Later"]] }],
    ["addCollections", { addCollections: ["Repos", ["Reading", "Later"]] }, { addCollections: [["Repos"], ["Reading", "Later"]] }],
    ["removeCollections", { removeCollections: ["Inbox"] }, { removeCollections: [["Inbox"]] }],
    ["remove", { remove: true }, { remove: true }],
  ])("returns %s in stored form", async (_kind, returned, expected) => {
    const result = await sandbox.run(`export default () => (${JSON.stringify(returned) ?? "undefined"})`, testView());
    expect(result).toMatchObject({ ok: true, changes: expected });
    if (result.ok) expect(result.changes).toEqual(expected);
  });

  test("name collections ignoring case", async () => {
    const replica = new Replica(deviceA);
    const [repos, bookmark] = [replica.newId(), replica.newId()];
    await replica.apply([
      { kind: "collection", type: "create", id: repos, set: { name: "repos", parent: null } },
      { kind: "bookmark", type: "create", id: bookmark, set: { address: "https://example.com/" }, add: { tags: ["old"] } },
    ]);
    const result = await sandbox.run('export default () => ({ addCollections: ["Repos", "REPOS", ["Repos", "New"]], removeTags: ["Old"] })', testView());
    expect(result).toMatchObject({ ok: true, changes: { addCollections: [["Repos"], ["Repos", "New"]] } });
    const plan = await planChanges(replica, [{ bookmark, changes: result.ok ? result.changes : {} }], replica.newId);
    const created = plan.changes.find((change) => change.kind === "collection");
    expect(created?.type === "create" && created.set).toEqual({ name: "New", parent: repos });
    expect(plan.changes.find((change) => change.kind === "bookmark")).toMatchObject({ add: { collections: [repos, created?.id] }, remove: { tags: ["old"] } });
  });

  test("are bounded by these limits", () => {
    expect(CHANGE_LIMITS).toEqual({ tags: 100, titleLength: 2000, notesLength: 100_000, addressLength: 8192, collections: 20, pathDepth: 10 });
  });
});

describe("the errors", () => {
  test("are these kinds", () => {
    expect(RULE_ERROR_KINDS).toEqual(["syntax", "export", "runtime", "timeout", "memory", "invalid-result", "permission", "internal"]);
  });

  test.each([
    ["syntax", "export default (b) => {\n  return { title: };\n}", { kind: "syntax", message: "unexpected token in expression: '}'", line: 2, column: 19 }],
    ["export", "export const rule = () => {}", { kind: "export", message: "The rule's default export must be a function" }],
    ["runtime", "export default (b) => {\n  b.missing();\n}", { kind: "runtime", message: "TypeError: not a function", line: 2, column: 12 }],
    ["timeout", "export default () => { for (;;) {} }", { kind: "timeout", message: "The rule ran longer than 200 ms" }],
    ["memory", "export default function f() { return f(); }", { kind: "memory", message: "The rule ran out of stack space" }],
    ["invalid-result", "export default () => ({ tags: ['x'] })", { kind: "invalid-result", message: "the result has an unknown field: tags" }],
    ["permission", "export default async () => {\n  await fetch('https://example.com/');\n}", { kind: "permission", message: "fetch needs the network permission", line: 2, column: 9 }],
  ])("%s", async (_kind, source, error) => {
    const result = await sandbox.run(source, testView());
    expect(result).toMatchObject({ ok: false, error });
  });

  test("permission, for an address on this device or a local network", async () => {
    const fetch = async () => {
      throw new Error("the host fetched");
    };
    const result = await sandbox.run("export default async () => {\n  await fetch('http://localhost:8080/');\n}", testView(), { permissions: ["network"], fetch });
    expect(result).toMatchObject({ ok: false, error: { kind: "permission", message: "rules can't fetch addresses on this device or a local network: localhost" } });
  });

  test("internal", async () => {
    const broken = new Sandbox({ wasm: async () => new ArrayBuffer(8) });
    expect(await broken.run("export default () => {}", testView())).toMatchObject({ ok: false, error: { kind: "internal", message: expect.stringMatching(/^QuickJS didn't load: /) } });
  });
});

test("the limits default to these values", () => {
  expect(DEFAULT_LIMITS).toEqual({
    cpuMs: 200,
    wallMs: 30_000,
    memoryBytes: 64 * 1024 * 1024,
    stackBytes: 64 * 1024,
    sourceLength: 100_000,
    resultLength: 256 * 1024,
    logLines: 100,
    logLength: 16 * 1024,
    fetchCount: 10,
    fetchLength: 1024 * 1024,
    fetchMs: 10_000,
  });
});
