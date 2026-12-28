import { LINK_PACING, type Change, type Id, type LinkRow } from "@bkmrk/core";
import { openStore, type IndexedDbStore } from "@bkmrk/storage";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LinkAnswer, LinkRequest } from "./link-fetch.ts";
import { LINK_PASSES_KEY, LinkChecks, offlineChunk, Pacer, type LinkHost } from "./links.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const opened: { store: IndexedDbStore; name: string }[] = [];

afterEach(async () => {
  for (const { store, name } of opened.splice(0)) {
    store.close();
    await new Promise((resolve) => (indexedDB.deleteDatabase(name).onsuccess = resolve));
  }
});

async function store(): Promise<IndexedDbStore> {
  const name = `links-${crypto.randomUUID()}`;
  const db = await openStore(name);
  opened.push({ store: db, name });
  return db;
}

const html = (status: number, url: string, title = `Page at ${url}`): LinkAnswer => ({ kind: "response", response: { status, url, type: "text/html", headers: {}, prefix: `<title>${title}</title>` } });

function host(db: IndexedDbStore, answer: (request: LinkRequest) => LinkAnswer | Promise<LinkAnswer>, options: { enabled?: boolean; online?: boolean; follow?: boolean; random?: () => number; keepAlive?: () => void } = {}) {
  const state = {
    now: Date.UTC(2026, 10, 2, 12),
    enabled: options.enabled ?? true,
    follow: options.follow ?? false,
    online: options.online ?? true,
    requests: [] as LinkRequest[],
    changed: [] as Id[][],
    alarm: undefined as boolean | undefined,
    sleeps: [] as number[],
  };
  const linkHost: LinkHost = {
    store: async () => db,
    enabled: async () => state.enabled,
    followRedirects: async () => state.follow,
    send: async (request) => {
      state.requests.push(request);
      return answer(request);
    },
    online: () => state.online,
    alarm: async (on) => {
      state.alarm = on;
    },
    nextAlarm: async () => (state.alarm === true ? state.now + HOUR : undefined),
    changed: (ids) => state.changed.push(ids),
    keepAlive: options.keepAlive ?? (() => {}),
    sleep: async (ms) => {
      state.sleeps.push(ms);
    },
    now: () => state.now,
    // The shortest jitter: first checks of old bookmarks fall due at once.
    random: options.random ?? (() => 0),
  };
  return { state, links: new LinkChecks(linkHost) };
}

async function save(db: IndexedDbStore, addresses: string[], now: number, age = 100 * DAY): Promise<Id[]> {
  const ids = addresses.map(() => db.newId());
  await db.apply(
    addresses.map((address, i): Change => ({ kind: "bookmark", type: "create", id: ids[i] as Id, createdAt: now - age, set: { address, title: `Page ${i}` } })),
    { actor: { type: "user" } },
  );
  return ids;
}

async function allDue(db: IndexedDbStore, now: number): Promise<void> {
  await db.db.links.toCollection().modify((row) => {
    row.due = now;
  });
}

function seeded(seed = 1): () => number {
  let n = seed;
  return () => ((n = (n * 9301 + 49297) % 233280), n / 233280);
}

async function rows(db: IndexedDbStore): Promise<Map<Id, LinkRow>> {
  return new Map((await db.db.links.toArray()).map((row) => [row.id, row]));
}

describe("Pacer", () => {
  test("runs at most `limit` requests at once and one per host, pausing `gapMs` after each before the host's next", async () => {
    const sleeps: number[] = [];
    const pacer = new Pacer(2, 2000, async (ms) => void sleeps.push(ms));
    let active = 0;
    let most = 0;
    const order: string[] = [];
    const hosts = new Map<string, number>();
    const body = (host: string, label: string) => async () => {
      active++;
      hosts.set(host, (hosts.get(host) ?? 0) + 1);
      most = Math.max(most, active);
      expect(hosts.get(host)).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(label);
      hosts.set(host, (hosts.get(host) ?? 1) - 1);
      active--;
    };
    await Promise.all([pacer.run("a", body("a", "a1")), pacer.run("a", body("a", "a2")), pacer.run("b", body("b", "b1")), pacer.run("c", body("c", "c1")), pacer.run("a", body("a", "a3"))]);
    expect(most).toBe(2);
    expect(order.filter((label) => label.startsWith("a"))).toEqual(["a1", "a2", "a3"]);
    expect(sleeps.every((ms) => ms === 2000)).toBe(true);
    expect(sleeps.length).toBeGreaterThanOrEqual(2);
  });
});

test("a run that loses consent before it compared a not-found page with the site's home page doesn't count the page as a finding", async () => {
  const db = await store();
  const page = "https://alpha.org/page";
  let allowed = false;
  const { state, links } = host(db, ({ address }) => {
    if (address === "https://alpha.org/" && !allowed) return { kind: "canceled" };
    return address === page ? html(200, address, "Page not found") : html(200, address, "Welcome");
  });
  const [id, other] = (await save(db, [page, "https://example.org/"], state.now)) as [Id, Id];
  const check = () => links.checkNow([id, other], () => {}, new AbortController().signal);
  await check();
  expect((await rows(db)).get(id)?.outcome).toBeUndefined();
  allowed = true;
  await check();
  expect((await rows(db)).get(id)?.outcome).toMatchObject({ type: "soft404" });
});

describe("offlineChunk", () => {
  const result = (site: string, type: "ok" | "unreachable" | "redirect" | "gone", retry = false) => ({ planned: { site, retry }, raw: type === "gone" ? { type, status: 404 } : { type } });

  test("drops a chunk where most checks on several hosts got no answer, and keeps one site that doesn't answer", () => {
    const hosts = ["a.example", "b.example", "c.example"];
    expect(offlineChunk(Array.from({ length: 12 }, (_, i) => result(hosts[i % 3] as string, "unreachable")))).toBe(true);
    expect(offlineChunk(Array.from({ length: 12 }, (_, i) => result(hosts[i % 3] as string, i < 9 ? "unreachable" : "ok")))).toBe(true);
    expect(offlineChunk(Array.from({ length: 12 }, (_, i) => result(hosts[i % 3] as string, i < 8 ? "unreachable" : "ok")))).toBe(false);
    expect(offlineChunk(Array.from({ length: 12 }, () => result("a.example", "unreachable")))).toBe(false);
    expect(offlineChunk(Array.from({ length: 5 }, (_, i) => result(hosts[i % 3] as string, "unreachable")))).toBe(false);
  });

  test("weighs only no answer at all, and only rows whose last check got an answer", () => {
    const hosts = ["a.example", "b.example", "c.example"];
    expect(offlineChunk(Array.from({ length: 12 }, (_, i) => result(hosts[i % 3] as string, "redirect")))).toBe(false);
    expect(offlineChunk(Array.from({ length: 12 }, (_, i) => result(hosts[i % 3] as string, "gone")))).toBe(false);
    expect(offlineChunk(Array.from({ length: 12 }, (_, i) => result(hosts[i % 3] as string, "unreachable", true)))).toBe(false);
    expect(offlineChunk(Array.from({ length: 12 }, (_, i) => result(hosts[i % 3] as string, i < 4 ? "unreachable" : "ok", i < 4)))).toBe(false);
    expect(offlineChunk(Array.from({ length: 12 }, (_, i) => ({ planned: { site: hosts[i % 3] as string, retry: false }, raw: { type: "unreachable", barred: true } })))).toBe(false);
  });
});

describe("LinkChecks", () => {
  test("a pass gives every live bookmark a row, a new one first due a week after its save, and checks only what is due", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => html(200, request.address));
    const [old] = await save(db, ["https://old.example.org/a"], state.now);
    const [young] = await save(db, ["https://young.example.org/a"], state.now, HOUR);
    expect(await links.pass()).toBe(1);
    const stored = await rows(db);
    expect(stored.get(old as Id)).toMatchObject({ status: "ok", checkedAt: state.now });
    expect(stored.get(young as Id)).toMatchObject({ status: "unchecked" });
    expect((stored.get(young as Id)?.due ?? 0) - (state.now - HOUR)).toBeGreaterThanOrEqual(LINK_PACING.newMs);
    expect(state.requests.map((request) => `${request.method} ${request.address}${request.manual === true ? " manual" : ""}`)).toEqual(["HEAD https://old.example.org/a manual", "GET https://old.example.org/a manual"]);
    expect(state.changed).toEqual([[old]]);
    expect((await db.db.meta.get(LINK_PASSES_KEY))?.value).toMatchObject({ checked: 1, last: state.now });
  });

  test("a 404 on two different days confirms a broken link; the same day doesn't", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => (request.address.includes("gone") ? html(404, request.address, "Not Found") : html(200, request.address)));
    // A run needs an answer from an unrelated site before its findings count.
    const [id] = await save(db, ["https://gone.example.org/page", "https://live.example.net/"], state.now);
    await links.pass();
    expect((await rows(db)).get(id as Id)?.status).toBe("pending");
    await allDue(db, state.now);
    state.now += 60_000;
    await links.pass();
    expect((await rows(db)).get(id as Id)?.status).toBe("pending");
    state.now += DAY;
    await allDue(db, state.now);
    await links.pass();
    expect((await rows(db)).get(id as Id)).toMatchObject({ status: "broken", outcome: { type: "gone", status: 404 } });
    expect((await links.summary()).broken).toBe(1);
    await db.apply([{ kind: "bookmark", type: "update", id: id as Id, set: { archived: true } }], { actor: { type: "user" } });
    expect((await links.summary()).broken).toBe(0);
  });

  test("a pass checks at most `passHostLimit` bookmarks of one host and `passLimit` in all, and stops at the day's cap", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => html(200, request.address));
    await save(db, Array.from({ length: 30 }, (_, i) => `https://${i % 2 === 0 ? "www." : ""}one.example.org/${i}`), state.now);
    await save(db, Array.from({ length: 200 }, (_, i) => `https://site${i}.org/`), state.now);
    state.changed.length = 0;
    expect(await links.pass()).toBe(LINK_PACING.passLimit);
    const checked = state.changed.flat();
    const stored = await db.getMany("bookmark", checked);
    expect(stored.filter((bookmark) => bookmark?.address.includes("one.example.org/")).length).toBeLessThanOrEqual(LINK_PACING.passHostLimit);
    await db.db.meta.put({ key: LINK_PASSES_KEY, value: { day: new Date(state.now).toLocaleDateString("sv"), checked: LINK_PACING.dayLimit - 3 } });
    await allDue(db, state.now);
    expect(await links.pass()).toBe(3);
    expect(await links.pass()).toBe(0);
  });

  test("a pass that looks offline writes nothing, ends, and moves the rows it checked an hour on, then longer each pass in a row", async () => {
    const db = await store();
    const { state, links } = host(db, () => ({ kind: "failed", timeout: false }));
    await save(db, Array.from({ length: 24 }, (_, i) => `https://site${i}.org/`), state.now);
    await links.pass();
    const after = [...(await rows(db)).values()];
    expect(after.every((row) => row.checkedAt === undefined)).toBe(true);
    expect(state.requests.length).toBeLessThan(24 * 3);
    const checked = new Set(state.requests.map((request) => request.address));
    const moved = after.filter((row) => checked.has(row.address));
    expect(moved.length).toBeGreaterThanOrEqual(12);
    expect(moved.every((row) => row.due >= state.now + 0.8 * HOUR && row.due <= state.now + 1.2 * HOUR)).toBe(true);
    expect(after.filter((row) => !checked.has(row.address)).every((row) => row.due <= state.now)).toBe(true);
    expect((await links.summary()).aside).toMatchObject({ why: "offline", at: state.now });
    state.now += HOUR;
    state.requests.length = 0;
    await links.pass();
    const again = new Set(state.requests.map((request) => request.address));
    expect([...(await rows(db)).values()].filter((row) => again.has(row.address)).every((row) => row.due >= state.now + 0.8 * 3 * HOUR)).toBe(true);
    state.online = false;
    await allDue(db, state.now);
    state.requests.length = 0;
    expect(await links.pass()).toBe(0);
    expect(state.requests).toEqual([]);
  });

  test("a check whose bookmark moved to another address during it writes nothing", async () => {
    const db = await store();
    const saved: { id?: Id } = {};
    const { links } = host(db, async (request) => {
      if (request.method === "GET" && saved.id !== undefined) await db.apply([{ kind: "bookmark", type: "update", id: saved.id, set: { address: "https://new.example.org/" } }], { actor: { type: "user" } });
      return html(404, request.address);
    });
    [saved.id] = (await save(db, ["https://old.example.org/"], Date.UTC(2026, 10, 2, 12))) as [Id];
    await links.pass();
    expect((await rows(db)).get(saved.id as Id)).toBeUndefined();
  });

  test("turning checks off ends a pass in progress and clears the alarm; off, nothing runs", async () => {
    const db = await store();
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const { state, links } = host(db, async (request) => {
      await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }));
      release();
      return { kind: "canceled" };
    });
    await save(db, Array.from({ length: 8 }, (_, i) => `https://site${i}.org/`), state.now);
    const pass = links.pass();
    await new Promise((resolve) => setTimeout(resolve, 50));
    state.enabled = false;
    await links.turned(false);
    await waiting;
    expect(await pass).toBe(0);
    expect(state.alarm).toBe(false);
    expect([...(await rows(db)).values()].every((row) => row.checkedAt === undefined)).toBe(true);
    state.requests.length = 0;
    expect(await links.pass()).toBe(0);
    expect(await links.checkNow([...(await rows(db)).keys()], () => {}, new AbortController().signal)).toBe(0);
    expect(state.requests).toEqual([]);
  });

  test("Check now checks the live bookmarks it names at once, outside the passes' caps, and reports its progress", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => html(200, request.address));
    const ids = await save(db, Array.from({ length: 15 }, (_, i) => `https://one.example.org/${i}`), state.now, HOUR);
    const steps: [number, number][] = [];
    expect(await links.checkNow([...ids, "missing" as Id], (done, total) => steps.push([done, total]), new AbortController().signal)).toBe(15);
    expect(steps[0]).toEqual([0, 15]);
    expect(steps.at(-1)).toEqual([15, 15]);
    expect([...(await rows(db)).values()].filter((row) => row.status === "ok")).toHaveLength(15);
  });

  test("Check all now makes every bookmark due, and the summary counts what the checks found", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => html(request.address.includes("gone") ? 410 : 200, request.address));
    await save(db, ["https://a.example.org/gone", "https://b.example.net/"], state.now, HOUR);
    await links.pass();
    expect(await links.summary()).toMatchObject({ checked: 0, total: 2, broken: 0 });
    await links.queueAll();
    await links.pass();
    expect(await links.summary()).toMatchObject({ checked: 2, total: 2, broken: 0, unknown: 0, last: state.now });
  });
});

const response = (status: number, url: string, title = `Page at ${url}`, type = "text/html"): LinkAnswer => ({ kind: "response", response: { status, url, type, headers: {}, prefix: `<title>${title}</title>` } });

describe("redirects", () => {
  test("by default a check never follows a redirect: it asks the address's variants, and one that answers makes the link ok with that variant", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => {
      if (request.manual !== true) throw new Error(`a request that follows redirects: ${request.address}`);
      return request.address === "https://www.example.org/docs" ? response(200, request.address, "Docs") : { kind: "redirects" };
    });
    const [id] = await save(db, ["http://example.org/docs"], state.now);
    await save(db, ["https://live.example.net/"], state.now);
    await links.pass();
    expect((await rows(db)).get(id as Id)).toMatchObject({ status: "ok", outcome: { type: "ok", variant: "https://www.example.org/docs" } });
    expect(state.requests.filter((request) => request.address.includes("example.org")).map((request) => `${request.method} ${request.address}`)).toEqual([
      "HEAD http://example.org/docs",
      "GET https://example.org/docs",
      "GET http://www.example.org/docs",
      "GET http://example.org/docs/",
      "GET https://www.example.org/docs",
    ]);
  });

  test("an address that redirects with no variant answering shows as redirects, after at most 4 more requests, and never as broken or moved", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => (request.address.includes("example.net") ? response(200, request.address) : { kind: "redirects" }));
    const [id] = await save(db, ["http://example.org/docs"], state.now);
    await save(db, ["https://live.example.net/"], state.now);
    await links.pass();
    state.now += 2 * DAY;
    await allDue(db, state.now);
    await links.pass();
    expect((await rows(db)).get(id as Id)).toMatchObject({ status: "redirects", outcome: { type: "redirects" } });
    expect(state.requests.filter((request) => request.address.includes("example.org"))).toHaveLength(2 * 5);
    expect((await links.summary()).redirects).toBe(1);
  });

  test("with Follow redirects on, a redirect to another page confirms as moved, keeping only the new address's origin and path, and each check sends the same requests whatever the hops answer", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => (request.address.includes("old") ? response(200, "https://example.org/new?sid=SECRET123#top", "New") : response(200, request.address)), { follow: true });
    const [id] = await save(db, ["https://example.org/old", "https://live.example.net/"], state.now);
    await links.pass();
    state.now += DAY;
    await allDue(db, state.now);
    await links.pass();
    expect((await rows(db)).get(id as Id)).toMatchObject({ status: "moved", outcome: { type: "moved", final: "https://example.org/new" } });
    const sent = state.requests.filter((request) => request.address.includes("old")).map((request) => `${request.method} ${request.manual === true ? "manual" : "follow"}${request.range === true ? " range" : ""}`);
    expect(sent).toEqual(["HEAD manual", "GET follow range", "HEAD manual", "GET follow range"]);
  });

  test("turning Follow redirects on or off makes the rows whose findings depend on it due again", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => (request.address.includes("old") ? response(200, "https://example.org/new", "New") : response(200, request.address)), { follow: true });
    const [moved, plain] = await save(db, ["https://example.org/old", "https://live.example.net/"], state.now);
    await links.pass();
    await links.redirectsTurned(true);
    const stored = await rows(db);
    expect(stored.get(moved as Id)?.due).toBeLessThanOrEqual(state.now);
    expect(stored.get(plain as Id)?.due).toBeGreaterThan(state.now);
  });

  test("turning Follow redirects off drops at once the moves and the findings only following made, so no Update address offer stays", async () => {
    const db = await store();
    const { state, links } = host(
      db,
      (request) => (request.address.includes("old") ? response(200, "https://example.org/new", "New") : request.address.includes("lost") ? response(404, "https://example.org/missing", "Not Found") : response(200, request.address)),
      { follow: true },
    );
    const [moved, lost, plain] = await save(db, ["https://example.org/old", "https://other.example.com/lost", "https://live.example.net/"], state.now);
    await links.pass();
    state.now += DAY;
    await allDue(db, state.now);
    await links.pass();
    expect((await rows(db)).get(moved as Id)).toMatchObject({ status: "moved" });
    expect((await rows(db)).get(lost as Id)).toMatchObject({ status: "broken" });
    state.changed.length = 0;
    await links.redirectsTurned(false);
    const stored = await rows(db);
    expect(stored.get(moved as Id)).toMatchObject({ status: "redirects", outcome: { type: "redirects" } });
    expect(stored.get(moved as Id)?.moved).toBeUndefined();
    expect(stored.get(lost as Id)).toMatchObject({ status: "redirects", outcome: { type: "redirects" } });
    expect(stored.get(lost as Id)?.broken).toBeUndefined();
    expect(stored.get(plain as Id)).toMatchObject({ status: "ok" });
    expect(state.changed.flat().sort()).toEqual([moved, lost].sort());
  });

  test("a run whose write lands after Follow redirects turned off, and after that turn's own rewrite, keeps nothing that following found", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => (request.address.includes("old") ? response(200, "https://example.org/new", "New") : response(200, request.address)), { follow: true });
    const [moved, plain] = await save(db, ["https://example.org/old", "https://live.example.net/"], state.now);
    const push = state.changed.push.bind(state.changed);
    state.changed.push = (...items) => {
      state.follow = false;
      return push(...items);
    };
    await links.pass();
    const stored = await rows(db);
    expect(stored.get(moved as Id)?.moved).toBeUndefined();
    expect(stored.get(moved as Id)?.outcome).toEqual({ type: "redirects" });
    expect(stored.get(moved as Id)?.due).toBeLessThanOrEqual(state.now);
    expect(stored.get(plain as Id)).toMatchObject({ status: "ok" });
  });

  test("a run in progress when Follow redirects turns off writes no finding that following made, and its row comes due at once", async () => {
    const db = await store();
    const { state, links } = host(
      db,
      (request) => {
        if (request.address.includes("live")) state.follow = false;
        return request.address.includes("old") ? response(200, "https://example.org/new", "New") : response(200, request.address);
      },
      { follow: true },
    );
    const [moved, plain] = await save(db, ["https://example.org/old", "https://live.example.net/"], state.now);
    await links.pass();
    const stored = await rows(db);
    expect(stored.get(moved as Id)).toMatchObject({ status: "unchecked" });
    expect(stored.get(moved as Id)?.due).toBe(state.now);
    expect(stored.get(plain as Id)).toMatchObject({ status: "ok" });
  });
});

describe("answers many sites give alike, and findings without an unrelated answer", () => {
  const sites = ["alpha.org", "bravo.net", "charlie.com", "delta.io"];

  test("a captive portal's redirect of every site to its sign-in page, followed: no finding is written, and the rows come due again the next day", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => response(200, `http://portal.example.com/?from=${encodeURIComponent(request.address)}`, "Hotel Wi-Fi: sign in"), { follow: true });
    const ids = await save(db, sites.map((site) => `https://${site}/article`), state.now);
    await links.pass();
    const stored = await rows(db);
    for (const id of ids) {
      expect(stored.get(id)).toMatchObject({ status: "unchecked" });
      expect(stored.get(id)?.due).toBeGreaterThanOrEqual(state.now + LINK_PACING.confirmMs);
    }
    expect((await links.summary()).aside).toMatchObject({ why: "alike", count: sites.length });
  });

  test("a network's redirect of every site to a search page, followed, is set aside too", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => response(200, `http://search.isp.example.com/search?q=${encodeURIComponent(request.address)}&sid=SECRET123`, `Results for ${request.address}`), { follow: true });
    const ids = await save(db, sites.map((site) => `https://${site}/article`), state.now);
    await links.pass();
    const stored = await rows(db);
    expect(ids.map((id) => stored.get(id)?.status)).toEqual(ids.map(() => "unchecked"));
  });

  test("a portal that answers every site with the same page is set aside, with redirects followed or not", async () => {
    for (const follow of [false, true]) {
      const db = await store();
      const { state, links } = host(db, (request) => response(200, request.address, "Page not found"), { follow });
      const ids = await save(db, sites.map((site) => `https://${site}/article`), state.now);
      await links.pass();
      const stored = await rows(db);
      expect(ids.map((id) => stored.get(id)?.status), String(follow)).toEqual(ids.map(() => "unchecked"));
    }
  });

  test("a finding counts only with an ordinary answer from an unrelated site: from the run, or from a bookmark found ok before, checked again", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => (request.address.includes("gone") ? response(404, request.address, "Not Found") : response(200, request.address)));
    const [gone] = await save(db, ["https://gone.example.org/page"], state.now);
    await links.pass();
    expect((await rows(db)).get(gone as Id)).toMatchObject({ status: "unchecked" });
    expect((await links.summary()).aside).toMatchObject({ why: "lone", count: 1 });
    const [live] = await save(db, ["https://live.example.net/"], state.now);
    await allDue(db, state.now);
    await links.pass();
    expect((await rows(db)).get(gone as Id)?.status).toBe("pending");
    expect((await links.summary()).aside).toBeUndefined();
    // The next check runs alone, so a check of the page found ok before stands in for the unrelated answer.
    state.now += DAY;
    await db.db.links.update(gone as Id, { due: state.now });
    state.requests.length = 0;
    await links.pass();
    expect((await rows(db)).get(gone as Id)?.status).toBe("broken");
    expect(state.requests.some((request) => request.address === "https://live.example.net/")).toBe(true);
    expect((await rows(db)).get(live as Id)?.status).toBe("ok");
  });
});

describe("the pass's queue", () => {
  test("rows whose last check got no answer or couldn't tell take at most a quarter of a pass", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => (request.address.includes("dead") ? { kind: "failed", timeout: false } : response(200, request.address)));
    await save(db, Array.from({ length: 200 }, (_, i) => (i % 2 === 0 ? `https://dead${i}.org/` : `https://live${i}.org/`)), state.now);
    await links.pass();
    await links.pass();
    const stored = [...(await rows(db)).values()];
    expect(stored.filter((row) => row.address.includes("dead") && row.tries === 1)).toHaveLength(100);
    await allDue(db, state.now);
    await save(db, Array.from({ length: 200 }, (_, i) => `https://fresh${i}.org/`), state.now);
    state.requests.length = 0;
    await links.pass();
    const asked = new Set(state.requests.map((request) => request.address));
    expect([...asked].filter((address) => address.includes("dead")).length).toBe(Math.floor(LINK_PACING.passLimit / 4));
    expect(asked.size).toBe(LINK_PACING.passLimit);
  });

  test("retries past a pass's share at the head of the due rows don't keep older fresh rows behind the newest due ones", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => html(200, request.address));
    const now = state.now;
    const retryAddresses = Array.from({ length: 1600 }, (_, i) => `https://retry${i}.org/`);
    const middleAddresses = Array.from({ length: 20 }, (_, i) => `https://middle${i}.org/`);
    const newestAddresses = Array.from({ length: 1600 }, (_, i) => `https://newest${i}.org/`);
    const retryIds = await save(db, retryAddresses, now);
    const middleIds = await save(db, middleAddresses, now);
    const newestIds = await save(db, newestAddresses, now);
    await db.db.links.bulkPut([
      ...retryIds.map((id, i): LinkRow => ({ id, address: retryAddresses[i] as string, status: "unknown", due: now - 10 * DAY + i, tries: 1, outcome: { type: "error", status: 503 } })),
      ...middleIds.map((id, i): LinkRow => ({ id, address: middleAddresses[i] as string, status: "ok", due: now - 5 * DAY + i, outcome: { type: "ok" } })),
      ...newestIds.map((id, i): LinkRow => ({ id, address: newestAddresses[i] as string, status: "ok", due: now - HOUR + i, outcome: { type: "ok" } })),
    ]);
    const passes: number[] = [];
    for (let pass = 0; pass < 3; pass++) {
      passes.push(await links.pass());
      state.now += HOUR;
    }
    const after = await rows(db);
    expect(middleIds.filter((id) => after.get(id)?.checkedAt !== undefined)).toHaveLength(20);
    expect(passes.every((checked) => checked === LINK_PACING.passLimit)).toBe(true);
    expect(retryIds.filter((id) => after.get(id)?.checkedAt !== undefined).length).toBeGreaterThanOrEqual(3 * Math.floor(LINK_PACING.passLimit / 4));
  });
});

describe("one site's backlog, stock pages, and redirects that start at once", () => {
  async function checked(db: IndexedDbStore, addresses: string[], now: number, due: (i: number) => number): Promise<Id[]> {
    const ids = await save(db, addresses, now);
    await db.db.links.bulkPut(addresses.map((address, i): LinkRow => ({ id: ids[i] as Id, address, status: "ok", okAt: now - 31 * DAY, checkedAt: now - 31 * DAY, outcome: { type: "ok" }, due: due(i) })));
    return ids;
  }

  test("overdue rows of one site take at most `passHostLimit` of each pass, and the rest of the pass goes to other sites", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => response(200, request.address));
    const big = 900;
    // Due earlier than the rest, so they fill the head of the due index.
    await checked(db, Array.from({ length: big }, (_, i) => `https://github.com/u/r${i}`), state.now, (i) => state.now - DAY - i);
    await checked(db, Array.from({ length: 800 }, (_, i) => `https://site${i}.org/`), state.now, () => state.now - HOUR);
    for (let pass = 0; pass < 5; pass++) {
      state.requests.length = 0;
      await links.pass();
      const heads = state.requests.filter((request) => request.method === "HEAD").map((request) => request.address);
      expect(heads.filter((address) => address.includes("github.com")), String(pass)).toHaveLength(LINK_PACING.passHostLimit);
      expect(heads.filter((address) => !address.includes("github.com")), String(pass)).toHaveLength(LINK_PACING.passLimit - LINK_PACING.passHostLimit);
      state.now += HOUR;
    }
  });

  test("due rows of removed bookmarks move a re-check interval on instead of filling the head of the due index", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => response(200, request.address));
    const removed = await checked(db, Array.from({ length: 400 }, (_, i) => `https://gone${i}.org/`), state.now, (i) => state.now - DAY - i);
    await db.apply(removed.map((id): Change => ({ kind: "bookmark", type: "delete", id })), { actor: { type: "user" } });
    await checked(db, Array.from({ length: 100 }, (_, i) => `https://live${i}.org/`), state.now, () => state.now - HOUR);
    let total = 0;
    for (let pass = 0; pass < 4; pass++) total += await links.pass();
    expect(total).toBe(100);
    expect((await db.db.links.bulkGet(removed)).every((row) => row !== undefined && row.due >= state.now + LINK_PACING.recheckMs)).toBe(true);
  });

  test("three unrelated dead pages that show the same stock not-found page are set aside while they come due together, and confirm within about two weeks", async () => {
    const db = await store();
    const dead = ["https://a-shop.com/item/1", "https://b-blog.net/post/2", "https://c-club.org/event/3"];
    const filler = "x".repeat(40_000);
    const { state, links } = host(
      db,
      (request) => ({
        kind: "response",
        response: { status: 200, url: request.address, type: "text/html", headers: {}, prefix: `${dead.includes(request.address) ? "<title>Page Not Found</title>" : `<title>${request.address}</title>`}${filler}` },
      }),
      { random: seeded() },
    );
    const ids = await checked(db, [...dead, ...Array.from({ length: 6 }, (_, i) => `https://live${i}.org/`)], state.now, () => state.now - HOUR);
    const start = state.now;
    await links.pass();
    expect((await db.db.links.bulkGet(ids.slice(0, 3))).map((row) => row?.status)).toEqual(["ok", "ok", "ok"]);
    expect((await links.summary()).aside).toMatchObject({ why: "alike", count: 3 });
    // The rows set aside come due again spread over hours, so hourly passes check them apart.
    const confirmed = new Map<Id, number>();
    for (let hour = 1; hour <= 16 * 24 && confirmed.size < 3; hour++) {
      state.now = start + hour * HOUR;
      await links.pass();
      for (const row of await db.db.links.bulkGet(ids.slice(0, 3))) if (row?.status === "broken" && !confirmed.has(row.id)) confirmed.set(row.id, state.now - start);
    }
    expect(confirmed.size).toBe(3);
    for (const after of confirmed.values()) expect(after).toBeLessThanOrEqual(15 * DAY);
  });

  test("pages that share a title such as Home but differ in their markup aren't set aside", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => ({ kind: "response", response: { status: 200, url: `${new URL(request.address).origin}/`, type: "text/html", headers: {}, prefix: `<title>Home</title><body><h1>${new URL(request.address).hostname.split(".")[0]}</h1>` } }));
    const ids = await save(db, ["https://alpha.org/old", "https://bravo.net/old", "https://charlie.com/old", "https://delta.io/"], state.now);
    await links.pass();
    const stored = await rows(db);
    expect(ids.map((id) => stored.get(id)?.status)).not.toContain("unchecked");
  });

  test("new redirects from three sites found ok are set aside, and the rows read ok again within a day once the portal goes", async () => {
    const db = await store();
    const portal = { on: true };
    const { state, links } = host(db, (request) => (portal.on && !request.address.includes("live") ? { kind: "redirects" } : response(200, request.address)));
    const ids = await checked(db, ["https://alpha.org/a", "https://bravo.net/b", "https://charlie.com/c", "https://live.example.net/"], state.now, () => state.now - HOUR);
    await links.pass();
    const stored = await rows(db);
    expect(ids.slice(0, 3).map((id) => stored.get(id)?.status)).toEqual(["ok", "ok", "ok"]);
    expect((await links.summary()).aside).toMatchObject({ why: "alike", count: 3 });
    portal.on = false;
    state.now += DAY + 8 * HOUR;
    await links.pass();
    const after = await rows(db);
    expect(ids.slice(0, 3).map((id) => after.get(id)).every((row) => row?.status === "ok" && row.checkedAt === state.now)).toBe(true);
  });

  test("a new redirect of one site found ok is written as redirects and checked again the next day", async () => {
    const db = await store();
    const portal = { on: true };
    const { state, links } = host(db, (request) => (portal.on && request.address.includes("alpha") ? { kind: "redirects" } : response(200, request.address)));
    const [alpha] = await checked(db, ["https://alpha.org/a", "https://bravo.net/b", "https://live.example.net/"], state.now, () => state.now - HOUR);
    await links.pass();
    expect((await rows(db)).get(alpha as Id)).toMatchObject({ status: "redirects", tries: 1 });
    portal.on = false;
    state.now += DAY;
    await links.pass();
    expect((await rows(db)).get(alpha as Id)).toMatchObject({ status: "ok", checkedAt: state.now });
  });
});

describe("networks that answer some or all sites with their own page", () => {
  const PORTAL = `<!doctype html><html><head><title>Page Not Found</title></head><body><h1>Wi-Fi</h1><form action="/login"><input name="room"></form></body></html>`;

  /**
   * Runs passes over working bookmarks on a network that answers the addresses
   * `intercepted` picks with `PORTAL`, and returns every status one had after a
   * pass. `natural` runs hourly passes with rows due as their checks set them;
   * otherwise one pass a day finds every row due.
   */
  async function network(intercepted: (address: string) => boolean, options: { sites: number; days: number; natural: boolean }): Promise<Set<string>> {
    const db = await store();
    const { state, links } = host(
      db,
      (request) => {
        const prefix = request.method === "HEAD" ? undefined : intercepted(request.address) ? PORTAL : `<title>Real ${request.address}</title><p>${request.address}</p>`;
        return { kind: "response", response: { status: 200, url: request.address, type: "text/html", headers: {}, ...(prefix !== undefined && { prefix }) } };
      },
      { random: seeded() },
    );
    const addresses = Array.from({ length: options.sites }, (_, i) => `https://site${i}.org/article/${i}`);
    const ids = await save(db, addresses, state.now);
    await db.db.links.bulkPut(addresses.map((address, i): LinkRow => ({ id: ids[i] as Id, address, status: "ok", okAt: state.now - 31 * DAY, checkedAt: state.now - 31 * DAY, outcome: { type: "ok" }, due: state.now - HOUR })));
    const statuses = new Set<string>();
    const start = state.now;
    for (let hour = 0; hour < options.days * 24; hour += options.natural ? 1 : 24) {
      state.now = start + hour * HOUR;
      if (!options.natural) await allDue(db, state.now);
      await links.pass();
      for (const row of await db.db.links.bulkGet(ids)) statuses.add(row?.status ?? "none");
    }
    return statuses;
  }

  const scenarios = [
    ["a portal that answers every site", () => true, 30],
    ["a walled garden that lets two sites through", (address: string) => !/site[01]\.org/.test(address), 30],
    ["a filter that blocks five sites of twelve", (address: string) => /site[0-4]\.org/.test(address), 12],
  ] as const;

  for (const [name, intercepted, sites] of scenarios)
    test(`${name} with a page titled Page Not Found never marks a working bookmark broken or pending over ten days, every row due each day`, async () => {
      const statuses = await network(intercepted, { sites, days: 10, natural: false });
      expect([...statuses].filter((status) => status !== "ok")).toEqual([]);
    });

  for (const [name, intercepted, sites] of scenarios)
    test(`${name}, rows due as their checks set them, never marks a working bookmark broken or pending over three weeks of hourly passes`, async () => {
      const statuses = await network(intercepted, { sites, days: 21, natural: true });
      expect([...statuses].filter((status) => status !== "ok")).toEqual([]);
    });

  test("a finding read from a page's title is set aside when a control check gets the same page", async () => {
    for (const portal of [true, false]) {
      const db = await store();
      const { state, links } = host(db, (request) => (request.address === "https://alpha.org/a" || (portal && request.address.includes("ctl")) ? response(200, request.address, "Page Not Found") : response(200, request.address)), { random: seeded() });
      const [alpha] = await save(db, ["https://alpha.org/a"], state.now);
      const controls = await save(db, ["https://ctl1.net/", "https://ctl2.com/"], state.now);
      await db.db.links.bulkPut([
        { id: alpha as Id, address: "https://alpha.org/a", status: "ok", okAt: state.now - 31 * DAY, checkedAt: state.now - 31 * DAY, outcome: { type: "ok" }, due: state.now - HOUR },
        ...controls.map((id, i): LinkRow => ({ id, address: ["https://ctl1.net/", "https://ctl2.com/"][i] as string, status: "ok", okAt: state.now - DAY, checkedAt: state.now - DAY, outcome: { type: "ok" }, due: state.now + 20 * DAY })),
      ]);
      await links.pass();
      expect((await rows(db)).get(alpha as Id)?.status, String(portal)).toBe(portal ? "ok" : "pending");
      expect(state.requests.some((request) => request.address.includes("ctl")), String(portal)).toBe(true);
    }
  });

  test("a run stopped before it could compare a title finding with the control check or the home page writes nothing for it", async () => {
    const db = await store();
    const { state, links } = host(db, (request) => (request.address.includes("filtered.org") ? html(200, request.address, "Page not found") : html(200, request.address)));
    const [ok, filtered] = await save(db, ["https://live.org/a", "https://filtered.org/article/1"], state.now);
    await links.checkNow([ok as Id, filtered as Id], () => {}, new AbortController().signal);
    expect((await rows(db)).get(filtered as Id)).toBeUndefined();
    const stop = new AbortController();
    state.requests.length = 0;
    await links.checkNow([ok as Id, filtered as Id], (done, total) => done === total && stop.abort(), stop.signal);
    expect((await rows(db)).get(filtered as Id)).toBeUndefined();
    expect(state.requests.map((request) => `${request.method} ${request.address}`)).not.toContain("GET https://filtered.org/");
    expect((await rows(db)).get(ok as Id)?.status).toBe("ok");
  });

  test("a not-found page that its site's home page shows too is set aside; one on a working site counts", async () => {
    for (const blocked of [true, false]) {
      const db = await store();
      const { state, links } = host(
        db,
        (request) => (request.address.startsWith("https://alpha.org/a") || (blocked && request.address.startsWith("https://alpha.org/")) ? response(200, request.address, "Page Not Found") : response(200, request.address)),
        { random: seeded() },
      );
      const [alpha] = await save(db, ["https://alpha.org/a", "https://live.example.net/"], state.now);
      await links.pass();
      await allDue(db, state.now);
      await links.pass();
      expect((await rows(db)).get(alpha as Id)?.status, String(blocked)).toBe(blocked ? "unchecked" : "pending");
      expect(state.requests.filter((request) => request.address === "https://alpha.org/" && request.method === "GET").length, String(blocked)).toBe(1);
    }
  });

  test("the background is held until the results are written, and a site's home page is asked once a run", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const db = await store();
      let held = 0;
      let heldAtHome: number | undefined;
      const { state, links } = host(
        db,
        async (request) => {
          if (request.address === "https://alpha.org/" && request.method === "GET") {
            const before = held;
            vi.advanceTimersByTime(60_000);
            heldAtHome = held - before;
          }
          return html(200, request.address, request.address.startsWith("https://alpha.org/a") ? "Page Not Found" : undefined);
        },
        { random: seeded(), keepAlive: () => void held++ },
      );
      const ids = await save(db, ["https://alpha.org/a1", "https://alpha.org/a2", "https://alpha.org/a3", "https://live.example.net/"], state.now);
      await links.checkNow(ids, () => {}, new AbortController().signal);
      expect(heldAtHome).toBeGreaterThan(0);
      expect(state.requests.filter((request) => request.address === "https://alpha.org/" && request.method === "GET")).toHaveLength(1);
      expect((await db.db.links.bulkGet(ids)).map((row) => row?.status)).toEqual(["pending", "pending", "pending", "ok"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a portal that refuses https and answers http with its page marks nothing broken", async () => {
    for (const httpDue of [1, 0]) {
      const db = await store();
      const { state, links } = host(
        db,
        (request) => (request.address.startsWith("https:") ? { kind: "failed", timeout: false } : { kind: "response", response: { status: 200, url: request.address, type: "text/html", headers: {}, ...(request.method === "GET" && { prefix: "<title>Hotel Wi-Fi</title><form>room</form>" }) } }),
        { random: seeded() },
      );
      const due = [...Array.from({ length: 20 }, (_, i) => `https://s${i}.org/a`), ...Array.from({ length: httpDue }, (_, i) => `http://h${i}.org/a`)];
      const idle = Array.from({ length: 10 }, (_, i) => `http://idle${i}.org/a`);
      const ids = await save(db, [...due, ...idle], state.now);
      await db.db.links.bulkPut([...due, ...idle].map((address, i): LinkRow => ({ id: ids[i] as Id, address, status: "ok", okAt: state.now - 31 * DAY, checkedAt: state.now - 31 * DAY, outcome: { type: "ok" }, due: i < due.length ? state.now - HOUR : state.now + 20 * DAY })));
      for (let day = 0; day < 3; day++) {
        await db.db.links.where("id").anyOf(ids.slice(0, due.length)).modify((row) => void (row.due = state.now));
        await links.pass();
        const stored = await db.db.links.bulkGet(ids.slice(0, due.length));
        expect(stored.filter((row) => row?.address.startsWith("https:")).map((row) => row?.status), `${httpDue} ${day}`).toEqual(Array.from({ length: 20 }, () => "unknown"));
        expect(stored.some((row) => row?.status === "broken" || row?.status === "pending"), `${httpDue} ${day}`).toBe(false);
        state.now += DAY;
      }
    }
  });
});
