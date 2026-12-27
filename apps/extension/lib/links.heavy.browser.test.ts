import { LINK_PACING, localDay, type Change, type Id, type LinkRow } from "@bkmrk/core";
import { openStore, type IndexedDbStore } from "@bkmrk/storage";
import { afterEach, expect, test } from "vitest";
import type { LinkAnswer } from "./link-fetch.ts";
import { LINK_PASSES_KEY, LinkChecks, SITE_CYCLE_CHECKS, siteRecheck, type LinksAside } from "./links.ts";

// The scheduler over a large library with many dead links, on a clock the
// test moves an hour per pass: every bookmark is checked within its first
// cycle and again within every re-check interval after.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const opened: { store: IndexedDbStore; name: string }[] = [];

afterEach(async () => {
  for (const { store, name } of opened.splice(0)) {
    store.close();
    await new Promise((resolve) => (indexedDB.deleteDatabase(name).onsuccess = resolve));
  }
});

function seeded(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
}

type Kind = "ok" | "dead" | "gone" | "redirects" | "stock";

function mixed(size: number, dominant: number, random: () => number): { address: string; kind: Kind }[] {
  return Array.from({ length: size }, (_, i) => {
    const roll = random();
    if (i < dominant) return { address: `https://github.com/u/r${i}`, kind: roll < 0.02 ? "gone" : "ok" };
    const kind: Kind = roll < 0.1 ? "dead" : roll < 0.15 ? "gone" : roll < 0.2 ? "redirects" : roll < 0.23 ? "stock" : "ok";
    return { address: `https://site${i}.org/page`, kind };
  });
}

function answer(kind: Kind | undefined, address: string): LinkAnswer {
  const page = (status: number, title: string): LinkAnswer => ({ kind: "response", response: { status, url: address, type: "text/html", headers: {}, prefix: `<title>${title}</title>` } });
  switch (kind) {
    case "dead":
      return { kind: "failed", timeout: false };
    case "gone":
      return page(404, "Not Found");
    case "redirects":
      return { kind: "redirects" };
    case "stock":
      return page(200, "Welcome to nginx!");
    default:
      return page(200, address);
  }
}

async function simulate(size: number, deadShare: number, days: number) {
  const name = `links-heavy-${crypto.randomUUID()}`;
  const db = await openStore(name);
  opened.push({ store: db, name });
  const random = seeded(7);
  const start = Date.UTC(2026, 10, 2, 0, 30);
  const dead = new Set<string>();
  const ids: Id[] = [];
  for (let at = 0; at < size; at += 1000) {
    const changes: Change[] = [];
    for (let i = at; i < Math.min(size, at + 1000); i++) {
      const address = `https://site${i}.org/page`;
      if (random() < deadShare) dead.add(address);
      const id = db.newId();
      ids.push(id);
      changes.push({ kind: "bookmark", type: "create", id, createdAt: start - 100 * DAY, set: { address, title: `Page ${i}` } });
    }
    await db.apply(changes, { actor: { type: "user" } });
  }
  const clock = { now: start };
  const written = new Map<Id, number[]>();
  const links = new LinkChecks({
    store: async () => db,
    enabled: async () => true,
    followRedirects: async () => false,
    send: async (request): Promise<LinkAnswer> =>
      dead.has(request.address) ? { kind: "failed", timeout: false } : { kind: "response", response: { status: 200, url: request.address, type: "text/html", headers: {}, prefix: `<title>${request.address}</title>` } },
    online: () => true,
    alarm: async () => {},
    nextAlarm: async () => undefined,
    changed: (changed) => {
      for (const id of changed) written.set(id, [...(written.get(id) ?? []), clock.now]);
    },
    keepAlive: () => {},
    sleep: async () => {},
    now: () => clock.now,
    random,
  });
  const offline: number[] = [];
  for (let hour = 0; hour < days * 24; hour++) {
    clock.now = start + hour * HOUR;
    await links.pass();
    const aside = ((await db.db.meta.get(LINK_PASSES_KEY))?.value as { aside?: LinksAside } | undefined)?.aside;
    if (aside?.why === "offline" && aside.at === clock.now) offline.push(hour);
  }
  return { ids, written, offline, end: start + days * 24 * HOUR, start };
}

/** The longest re-check interval, plus a day for the hourly passes and the day's cap. */
const LONGEST_WAIT = LINK_PACING.recheckMs * (1 + LINK_PACING.recheckJitter) + DAY;

for (const deadShare of [0.1, 0.4]) {
  test(`5,000 bookmarks, ${deadShare * 100}% of them dead: every bookmark is checked within its first cycle and again within every re-check interval, and no pass looks offline`, async () => {
    const { ids, written, offline, start, end } = await simulate(5_000, deadShare, 75);
    expect(offline).toEqual([]);
    const late: string[] = [];
    for (const id of ids) {
      const times = written.get(id) ?? [];
      if (times.length === 0 || (times[0] as number) - start > LINK_PACING.recheckMs) late.push(`${id}: first ${times.length === 0 ? "never" : `day ${((times[0] as number) - start) / DAY}`}`);
      const gaps = [...times, end].slice(1).map((time, i) => time - (times[i] as number));
      if (times.length < 2 || gaps.some((gap) => gap > LONGEST_WAIT)) late.push(`${id}: checks on days ${times.map((time) => Math.floor((time - start) / DAY)).join(", ")}`);
    }
    expect(late.slice(0, 10)).toEqual([]);
  }, 1_800_000);
}

test("5,000 bookmarks, 60% of them on one site, with dead pages, redirects, a stock page many sites show, and a lone check each day: every bookmark is asked within its first cycle and again within every re-check interval, and every one whose answer isn't the shared stock page is written as often", async () => {
  const name = `links-heavy-${crypto.randomUUID()}`;
  const db = await openStore(name);
  opened.push({ store: db, name });
  const random = seeded(11);
  const start = Date.UTC(2026, 10, 2, 0, 30);
  const days = 75;
  const library = mixed(5_000, 3_000, random);
  const kinds = new Map(library.map((each) => [each.address, each.kind]));
  const ids: Id[] = [];
  for (let at = 0; at < library.length; at += 1000) {
    const changes = library.slice(at, at + 1000).map((each, i): Change => {
      const id = db.newId();
      ids.push(id);
      return { kind: "bookmark", type: "create", id, createdAt: start - 100 * DAY, set: { address: each.address, title: `Page ${at + i}` } };
    });
    await db.apply(changes, { actor: { type: "user" } });
  }
  const addressOf = new Map(library.map((each, i) => [ids[i] as Id, each.address]));
  const clock = { now: start };
  const asked = new Map<string, number[]>();
  const written = new Map<Id, number[]>();
  const links = new LinkChecks({
    store: async () => db,
    enabled: async () => true,
    followRedirects: async () => false,
    send: async (request): Promise<LinkAnswer> => {
      // A check's first request goes to the bookmark's own address; later ones of the same check go to its variants.
      if (request.method === "HEAD" && kinds.has(request.address)) asked.set(request.address, [...(asked.get(request.address) ?? []), clock.now]);
      return answer(kinds.get(request.address), request.address);
    },
    online: () => true,
    alarm: async () => {},
    nextAlarm: async () => undefined,
    changed: (changed) => {
      for (const id of changed) written.set(id, [...(written.get(id) ?? []), clock.now]);
    },
    keepAlive: () => {},
    sleep: async () => {},
    now: () => clock.now,
    random,
  });
  const lone = ids.filter((id) => kinds.get(addressOf.get(id) as string) === "gone" && !(addressOf.get(id) as string).includes("github"));
  const offline: number[] = [];
  for (let hour = 0; hour < days * 24; hour++) {
    clock.now = start + hour * HOUR;
    await links.pass();
    const aside = ((await db.db.meta.get(LINK_PASSES_KEY))?.value as { aside?: LinksAside } | undefined)?.aside;
    if (aside?.why === "offline" && aside.at === clock.now) offline.push(hour);
    if (hour % 24 === 12) await links.checkNow([lone[(hour / 24) % lone.length] as Id], () => {}, new AbortController().signal);
  }
  const end = start + days * 24 * HOUR;
  expect(offline).toEqual([]);
  const late = (times: number[], label: string) => {
    if (times.length === 0 || (times[0] as number) - start > LINK_PACING.recheckMs) return [`${label}: first ${times.length === 0 ? "never" : `day ${((times[0] as number) - start) / DAY}`}`];
    const gaps = [...times, end].slice(1).map((time, i) => time - (times[i] as number));
    return times.length < 2 || gaps.some((gap) => gap > LONGEST_WAIT) ? [`${label}: on days ${times.map((time) => Math.floor((time - start) / DAY)).join(", ")}`] : [];
  };
  const lateAsked = library.flatMap((each) => late(asked.get(each.address) ?? [], `${each.kind} ${each.address} asked`));
  const lateWritten = ids.flatMap((id) => (kinds.get(addressOf.get(id) as string) === "stock" ? [] : late(written.get(id) ?? [], `${kinds.get(addressOf.get(id) as string)} ${addressOf.get(id)} written`)));
  expect(lateAsked.slice(0, 10)).toEqual([]);
  expect(lateWritten.slice(0, 10)).toEqual([]);
}, 1_800_000);

test("a site with more bookmarks than passes check in a re-check interval gets a longer one, which the summary names", async () => {
  expect(SITE_CYCLE_CHECKS).toBe(7_200);
  expect(siteRecheck(3_000)).toBe(LINK_PACING.recheckMs);
  expect(siteRecheck(10_000) / DAY).toBeCloseTo(41.67, 1);
  const name = `links-heavy-${crypto.randomUUID()}`;
  const db = await openStore(name);
  opened.push({ store: db, name });
  const now = Date.UTC(2026, 10, 2, 12);
  const count = SITE_CYCLE_CHECKS * 2;
  const addresses = [...Array.from({ length: count }, (_, i) => `https://big.example.com/p${i}`), "https://small.example.org/"];
  for (let at = 0; at < addresses.length; at += 2_000) {
    const part = addresses.slice(at, at + 2_000);
    const ids = part.map(() => db.newId());
    await db.apply(part.map((address, i): Change => ({ kind: "bookmark", type: "create", id: ids[i] as Id, createdAt: now - 100 * DAY, set: { address, title: `Page ${i}` } })), { actor: { type: "user" } });
    await db.db.links.bulkPut(part.map((address, i): LinkRow => ({ id: ids[i] as Id, address, status: "ok", okAt: now - 31 * DAY, checkedAt: now - 31 * DAY, outcome: { type: "ok" }, due: now - HOUR })));
  }
  const links = new LinkChecks({
    store: async () => db,
    enabled: async () => true,
    followRedirects: async () => false,
    send: async (request): Promise<LinkAnswer> => answer("ok", request.address),
    online: () => true,
    alarm: async () => {},
    nextAlarm: async () => undefined,
    changed: () => {},
    keepAlive: () => {},
    sleep: async () => {},
    now: () => now,
    random: () => 0,
  });
  await links.pass();
  expect((await links.summary()).slow).toEqual([{ site: "example.com", bookmarks: count, days: 60 }]);
  const after = (await db.db.links.toArray()).filter((row) => row.checkedAt === now);
  const big = after.filter((row) => row.address.includes("big."));
  expect(big).toHaveLength(LINK_PACING.passHostLimit);
  expect(big.every((row) => row.due === now + Math.round(2 * LINK_PACING.recheckMs * 0.8))).toBe(true);
  expect(after.find((row) => row.address.includes("small."))?.due).toBe(now + Math.round(LINK_PACING.recheckMs * 0.8));
});

test("a pass reads a bounded number of rows however large one site's backlog, checks the other sites' due rows in its first pass, and reads past the backlog", async () => {
  const name = `links-heavy-${crypto.randomUUID()}`;
  const db = await openStore(name);
  opened.push({ store: db, name });
  const now = { at: Date.UTC(2026, 10, 2, 12) };
  const backlog = 50_000;
  const addresses = [...Array.from({ length: backlog }, (_, i) => `https://github.com/u/r${i}`), ...Array.from({ length: 40 }, (_, i) => `https://site${i}.org/`)];
  const ids: Id[] = [];
  for (let at = 0; at < addresses.length; at += 5_000) {
    const part = addresses.slice(at, at + 5_000);
    const partIds = part.map(() => db.newId());
    ids.push(...partIds);
    await db.apply(part.map((address, i): Change => ({ kind: "bookmark", type: "create", id: partIds[i] as Id, createdAt: now.at - 100 * DAY, set: { address, title: `Page ${at + i}` } })), { actor: { type: "user" } });
  }
  // The backlog is due earlier than the other sites' rows, so it fills the head of the due index.
  await db.db.links.bulkPut(addresses.map((address, i): LinkRow => ({ id: ids[i] as Id, address, status: "unchecked", due: i < backlog ? now.at - DAY - i : now.at - HOUR })));
  const asked: string[] = [];
  const links = new LinkChecks({
    store: async () => db,
    enabled: async () => true,
    followRedirects: async () => false,
    send: async (request): Promise<LinkAnswer> => {
      if (request.method === "HEAD") asked.push(request.address);
      return answer("ok", request.address);
    },
    online: () => true,
    alarm: async () => {},
    nextAlarm: async () => undefined,
    changed: () => {},
    keepAlive: () => {},
    sleep: async () => {},
    now: () => now.at,
    random: seeded(3),
  });
  const steps = { records: 0, keys: 0 };
  const proto = IDBCursor.prototype;
  const original = { continue: proto.continue, advance: proto.advance, continuePrimaryKey: proto.continuePrimaryKey };
  const count = (cursor: IDBCursor, by = 1) => void (cursor instanceof IDBCursorWithValue ? (steps.records += by) : (steps.keys += by));
  proto.continue = function (this: IDBCursor, key?: IDBValidKey) {
    count(this);
    return original.continue.call(this, key);
  };
  proto.advance = function (this: IDBCursor, by: number) {
    count(this, by);
    return original.advance.call(this, by);
  };
  proto.continuePrimaryKey = function (this: IDBCursor, key: IDBValidKey, primaryKey: IDBValidKey) {
    count(this);
    return original.continuePrimaryKey.call(this, key, primaryKey);
  };
  const bound = LINK_PACING.passLimit * 20;
  const others = new Set(addresses.slice(backlog));
  try {
    const passes: { day: string; records: number; keys: number; github: number; others: number }[] = [];
    for (let pass = 0; pass < 24; pass++) {
      steps.records = 0;
      steps.keys = 0;
      asked.length = 0;
      const day = localDay(now.at);
      await links.pass();
      passes.push({ day, ...steps, github: asked.filter((address) => address.includes("github.com")).length, others: asked.filter((address) => others.has(address)).length });
      now.at += HOUR;
    }
    // The first pass of each local day counts the sites from the address index's keys. Every pass reads at most the bound of due rows, and the cursor that moves rows later steps over about as many keys.
    for (const [i, pass] of passes.entries()) {
      if (i === 0 || pass.day !== passes[i - 1]?.day) expect(pass.keys, String(i)).toBeGreaterThanOrEqual(backlog);
      else expect(pass.keys, String(i)).toBeLessThanOrEqual(Math.ceil(bound * 1.1));
      expect(pass.records, String(i)).toBeLessThanOrEqual(bound + 2);
      expect(pass.github, String(i)).toBe(LINK_PACING.passHostLimit);
    }
    expect(passes.some((pass) => pass.records < bound)).toBe(true);
    expect(passes[0]?.others).toBe(others.size);
  } finally {
    Object.assign(proto, original);
  }
}, 600_000);
