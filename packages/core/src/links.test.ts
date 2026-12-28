import { describe, expect, test } from "vitest";
import type { Id } from "./id.ts";
import {
  addressPath,
  addressVariants,
  brokenConfirmed,
  classifyResponse,
  firstDue,
  homePath,
  htmlTitle,
  LINK_PACING,
  linkStatus,
  linkView,
  metaRefresh,
  nextLinkRow,
  parkedTitle,
  titleFinding,
  registrable,
  softNotFound,
  trivialMove,
  type LinkOutcome,
  type LinkResponse,
  type LinkRow,
} from "./links.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ADDRESS = "https://example.org/articles/lantern-fish";

const page = (title: string, body = "") => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const answer = (status: number, extra: Partial<LinkResponse> = {}): LinkResponse => ({ status, url: ADDRESS, type: "text/html; charset=utf-8", headers: {}, ...extra });

describe("classifyResponse", () => {
  const cases: [name: string, response: LinkResponse, expected: LinkOutcome][] = [
    ["a page that answers", answer(200, { prefix: page("Lantern fish") }), { type: "ok" }],
    ["a file that answers to HEAD", answer(200, { type: "application/pdf" }), { type: "ok" }],
    ["404", answer(404), { type: "gone", status: 404 }],
    ["410", answer(410), { type: "gone", status: 410 }],
    ["404 after redirects", answer(404, { url: "https://example.org/new" }), { type: "gone", status: 404, final: "https://example.org/new" }],
    ["429", answer(429), { type: "blocked", status: 429 }],
    ["401", answer(401), { type: "signin", status: 401 }],
    ["a redirect to a page a code host may hide", answer(404, { url: "https://github.com/o/moved" }), { type: "signin", status: 404, final: "https://github.com/o/moved" }],
    ["403 without a wall", answer(403, { prefix: page("Forbidden") }), { type: "signin", status: 403 }],
    ["403 from a challenge", answer(403, { headers: { "cf-mitigated": "challenge" } }), { type: "blocked", status: 403 }],
    ["403 with a challenge title", answer(403, { prefix: page("Just a moment...") }), { type: "blocked", status: 403 }],
    ["503 behind a wall", answer(503, { prefix: page("Attention Required! | Cloudflare") }), { type: "blocked", status: 503 }],
    ["503", answer(503), { type: "error", status: 503 }],
    ["500", answer(500), { type: "error", status: 500 }],
    ["418", answer(418), { type: "error", status: 418 }],
    ["a redirect it can't follow", answer(302), { type: "error", status: 302 }],
    ["a parking host", answer(200, { url: "https://www.sedoparking.com/example.org" }), { type: "replaced", why: "parked", final: "https://www.sedoparking.com/example.org" }],
    ["a parked title", answer(200, { prefix: page("example.org is for sale | Buy this domain") }), { type: "replaced", why: "parked" }],
    ["a 200 challenge", answer(200, { prefix: page("Just a moment...") }), { type: "blocked", status: 200 }],
    ["a redirect to a sign-in path on the same site", answer(200, { url: "https://example.org/login?next=%2Farticles", prefix: page("Sign in") }), { type: "signin", final: "https://example.org/login" }],
    ["a redirect to a sign-in host", answer(200, { url: "https://accounts.google.com/ServiceLogin", prefix: page("Sign in") }), { type: "signin", final: "https://accounts.google.com/ServiceLogin" }],
    ["a not-found title", answer(200, { prefix: page("Page not found | Example") }), { type: "soft404" }],
    ["a 404 title", answer(200, { prefix: page("404 - Example") }), { type: "soft404" }],
    ["http to https on the same page", answer(200, { url: "https://example.org/articles/lantern-fish/", prefix: page("Lantern fish") }), { type: "ok", final: "https://example.org/articles/lantern-fish/" }],
    ["www added", answer(200, { url: "https://www.example.org/Articles/Lantern-Fish", prefix: page("Lantern fish") }), { type: "ok", final: "https://www.example.org/Articles/Lantern-Fish" }],
    ["a redirect to the home page", answer(200, { url: "https://example.org/", prefix: page("Example") }), { type: "replaced", why: "home", final: "https://example.org/" }],
    ["a redirect to another site's root", answer(200, { url: "https://other.example.net/", prefix: page("Other") }), { type: "replaced", why: "site", final: "https://other.example.net/" }],
    ["a redirect to a language root", answer(200, { url: "https://example.org/en-us/", prefix: page("Example") }), { type: "replaced", why: "home", final: "https://example.org/en-us/" }],
    ["a redirect to another page", answer(200, { url: "https://example.org/fish/lantern", prefix: page("Lantern fish") }), { type: "moved", final: "https://example.org/fish/lantern" }],
    [
      "a meta refresh to another page",
      answer(200, { prefix: `<html><head><meta http-equiv="refresh" content="0; url=/fish/lantern"><title>Moved</title></head></html>` }),
      { type: "moved", final: "https://example.org/fish/lantern" },
    ],
    ["a slow meta refresh", answer(200, { prefix: `<html><head><meta http-equiv="refresh" content="30; url=/fish/lantern"><title>Lantern fish</title></head></html>` }), { type: "ok" }],
  ];

  test.each(cases)("%s", (_, response, expected) => {
    expect(classifyResponse(ADDRESS, response)).toEqual(expected);
  });

  test("an address a redirect led to keeps only its origin and path", () => {
    expect(classifyResponse(ADDRESS, answer(200, { url: "https://ana:secret@example.org/fish/lantern?sid=SECRET123#top", prefix: page("Lantern fish") }))).toEqual({ type: "moved", final: "https://example.org/fish/lantern" });
    expect(classifyResponse(ADDRESS, answer(200, { prefix: `<meta http-equiv="refresh" content="0; url=https://other.example.net/search?q=lantern&sid=SECRET123"><title>Moved</title>` }))).toEqual({
      type: "moved",
      final: "https://other.example.net/search",
    });
    expect(addressPath("https://ana:secret@example.org:8443/a/b?c=d#e")).toBe("https://example.org:8443/a/b");
  });

  test("a meta refresh to an address the checker never requests reads as a redirect it can't follow", () => {
    const refused = (address: string) => new URL(address).hostname === "nas.lan";
    const response = answer(200, { prefix: `<meta http-equiv="refresh" content="0; url=http://nas.lan/admin"><title>Moved</title>` });
    expect(classifyResponse(ADDRESS, response, { follow: true, refused })).toEqual({ type: "redirect" });
    expect(classifyResponse(ADDRESS, response, { follow: false, refused })).toEqual({ type: "ok" });
  });

  test("without redirects followed, a response is the address's own answer: no move, no meta refresh, no sign-in by redirect", () => {
    const own = { follow: false };
    expect(classifyResponse(ADDRESS, answer(200, { url: "https://example.org/fish/lantern", prefix: page("Lantern fish") }), own)).toEqual({ type: "ok" });
    expect(classifyResponse(ADDRESS, answer(200, { prefix: `<meta http-equiv="refresh" content="0; url=/fish/lantern"><title>Moved</title>` }), own)).toEqual({ type: "ok" });
    expect(classifyResponse(ADDRESS, answer(200, { url: "https://example.org/login", prefix: page("Sign in") }), own)).toEqual({ type: "ok" });
    expect(classifyResponse(ADDRESS, answer(404), own)).toEqual({ type: "gone", status: 404 });
    expect(classifyResponse(ADDRESS, answer(200, { prefix: page("Page not found | Example") }), own)).toEqual({ type: "soft404" });
    expect(classifyResponse(ADDRESS, answer(200, { prefix: page("example.org is for sale") }), own)).toEqual({ type: "replaced", why: "parked" });
    expect(classifyResponse(ADDRESS, answer(401), own)).toEqual({ type: "signin", status: 401 });
  });

  test("a home page's bookmark that redirects anywhere on its site stays ok", () => {
    expect(classifyResponse("https://example.org/", answer(200, { url: "https://example.org/welcome", prefix: page("Welcome") }))).toEqual({ type: "ok", final: "https://example.org/welcome" });
  });

  test("never throws: an address it can't parse reads by status", () => {
    expect(classifyResponse("not an address", answer(200))).toEqual({ type: "ok" });
    expect(classifyResponse("not an address", answer(302))).toEqual({ type: "error", status: 302 });
  });
});

test("a 404 from a site that hides private pages can't tell; a 410 there, and a 404 on a host that only ends like one, can", () => {
  for (const address of ["https://github.com/o/r", "https://gist.github.com/o/1", "https://raw.githubusercontent.com/o/r/main/a", "https://gitlab.com/o/r"]) {
    for (const follow of [true, false]) expect(classifyResponse(address, answer(404, { url: address }), { follow }), address).toEqual({ type: "signin", status: 404 });
    expect(classifyResponse(address, answer(410, { url: address }))).toEqual({ type: "gone", status: 410 });
  }
  for (const address of ["https://o.github.io/r", "https://notgithub.com/o/r"]) expect(classifyResponse(address, answer(404, { url: address })), address).toEqual({ type: "gone", status: 404 });
});

describe("the classifier's helpers", () => {
  test("htmlTitle reads the first title, decoded and collapsed, and nothing without one", () => {
    expect(htmlTitle("<title>\n  Fish &amp; chips &#8212; Example </title>")).toBe("Fish & chips — Example");
    expect(htmlTitle("<p>no title</p>")).toBeUndefined();
  });

  test("softNotFound matches a not-found title or one part of a title, and not a page about 404s", () => {
    for (const title of ["404", "Not Found", "Page Not Found – Example", "Example :: Page not found", "Oops! Page not found."]) expect(softNotFound(title), title).toBe(true);
    for (const title of ["How we fixed our 404 page", "Not found: a novel", "Lantern fish"]) expect(softNotFound(title), title).toBe(false);
  });

  test("a parking service's own page, and a page about bot walls, is a working page", () => {
    for (const follow of [true, false]) {
      const own = "https://sedo.com/us/about-us/";
      expect(classifyResponse(own, answer(200, { url: own, prefix: page("About us | Sedo") }), { follow })).toEqual({ type: "ok" });
      for (const title of ["Overview · Cloudflare Workers docs", "What is a CDN? | Cloudflare", "CAPTCHA - Wikipedia"]) expect(classifyResponse(ADDRESS, answer(200, { prefix: page(title) }), { follow }), title).toEqual({ type: "ok" });
    }
    expect(classifyResponse("https://www.squadhelp.com/blog/x", answer(200, { url: "https://www.atom.com/blog/x", prefix: page("Naming a company") }))).toMatchObject({ type: "moved" });
    expect(classifyResponse("https://www.hugedomains.com/domain", answer(200, { url: "https://www.hugedomains.com/domain", prefix: page("example.org is for sale | HugeDomains") }))).toEqual({ type: "ok" });
    // A redirect to a page about one is a move; to a page titled as one, the wall itself.
    for (const title of ["New post | The Cloudflare Blog", "CAPTCHA - Wikipedia"]) expect(classifyResponse(ADDRESS, answer(200, { url: "https://example.org/articles/new", prefix: page(title) })), title).toEqual({ type: "moved", final: "https://example.org/articles/new" });
    for (const url of ["https://validate.wall.example/?ssa=x", "https://example.org/captcha?r=5"]) expect(classifyResponse(ADDRESS, answer(200, { url, prefix: page("Captcha Page") })), url).toEqual({ type: "blocked", status: 200 });
    expect(classifyResponse(ADDRESS, answer(503, { prefix: page("example.org | 522: Connection timed out | Cloudflare") }))).toEqual({ type: "blocked", status: 503 });
  });

  test("parkedTitle matches domains for sale and parked", () => {
    for (const title of ["example.org is for sale!", "Buy this domain", "This domain is parked free", "The domain example.org may be for sale"]) expect(parkedTitle(title), title).toBe(true);
    expect(parkedTitle("Garage sale this Sunday")).toBe(false);
    expect(parkedTitle("Domain parking - Wikipedia")).toBe(false);
  });

  test("homePath and trivialMove", () => {
    for (const path of ["", "/", "/index.html", "/en/", "/en-us", "/default.aspx", "/home"]) expect(homePath(path), path).toBe(true);
    expect(homePath("/blog/")).toBe(false);
    expect(trivialMove("http://example.org/a/", "https://www.example.org/A")).toBe(true);
    expect(trivialMove("https://example.org/a", "https://example.org/b")).toBe(false);
    expect(trivialMove("https://example.org/a", "https://example.com/a")).toBe(false);
  });

  test("metaRefresh reads only a quick refresh to a web address", () => {
    expect(metaRefresh(`<meta http-equiv="refresh" content="0;URL='https://example.net/x'">`, ADDRESS)).toBe("https://example.net/x");
    expect(metaRefresh(`<meta http-equiv="refresh" content="0; url=javascript:alert(1)">`, ADDRESS)).toBeUndefined();
    expect(metaRefresh(`<meta http-equiv="refresh" content="60">`, ADDRESS)).toBeUndefined();
  });

  test("addressVariants: https for http, with and without www and the final slash, fewest changes first, at most 4, on the same registrable domain", () => {
    expect(addressVariants("http://example.org/a")).toEqual(["https://example.org/a", "http://www.example.org/a", "http://example.org/a/", "https://www.example.org/a"]);
    expect(addressVariants("https://www.example.org/a/?q=1#top")).toEqual(["https://www.example.org/a?q=1"]);
    expect(addressVariants("https://example.org/")).toEqual(["https://www.example.org/"]);
    expect(addressVariants("http://example.org:8080/")).toEqual(["https://example.org:8080/", "http://www.example.org:8080/", "https://www.example.org:8080/"]);
    expect(addressVariants("https://example.co.uk/a").every((variant) => new URL(variant).hostname.endsWith("example.co.uk"))).toBe(true);
    expect(addressVariants("https://intranet/a")).toEqual(["https://intranet/a/"]);
    expect(addressVariants("not an address")).toEqual([]);
    expect(addressVariants("http://example.com//")).toEqual(["https://example.com//", "http://www.example.com//", "https://www.example.com//"]);
    expect(addressVariants("https://example.com///")).toEqual(["https://www.example.com///"]);
  });

  test("addressVariants adds www. only to a host of two labels and drops a leading www. only where two labels remain", () => {
    expect(addressVariants("http://mybucket.s3.amazonaws.com/file.pdf")).toEqual(["https://mybucket.s3.amazonaws.com/file.pdf", "http://mybucket.s3.amazonaws.com/file.pdf/", "https://mybucket.s3.amazonaws.com/file.pdf/"]);
    expect(addressVariants("https://s3.amazonaws.com/some-bucket/report.pdf?X-Amz-Signature=abc")).toEqual(["https://s3.amazonaws.com/some-bucket/report.pdf/?X-Amz-Signature=abc"]);
    expect(addressVariants("https://user1.github.io/repo/")).toEqual(["https://user1.github.io/repo"]);
    expect(addressVariants("https://github.io/x")).toEqual(["https://www.github.io/x", "https://github.io/x/", "https://www.github.io/x/"]);
    expect(addressVariants("https://www.github.io/")).toEqual(["https://github.io/"]);
    expect(addressVariants("https://www.www.example.com/a")).toEqual(["https://www.example.com/a", "https://www.www.example.com/a/", "https://www.example.com/a/"]);
    expect(addressVariants("https://www.co.uk/a")).toEqual(["https://www.co.uk/a/"]);
    for (const address of ["http://mybucket.s3.amazonaws.com/f", "https://a.b.example.com/x?y=1", "https://www.example.com/a?sig=1"])
      for (const variant of addressVariants(address)) {
        const [from, to] = [new URL(address), new URL(variant)];
        expect(to.hostname === from.hostname || to.hostname === from.hostname.replace(/^www\./, "") || to.hostname === `www.${from.hostname}`, variant).toBe(true);
        if (to.hostname !== from.hostname) expect(to.search, variant).toBe("");
      }
  });

  test("addressVariants never moves an address with a query to another host, where a listing page can answer for a dead item", () => {
    expect(addressVariants("http://www.shop.example.com/item?id=42")).toEqual(["https://www.shop.example.com/item?id=42", "http://www.shop.example.com/item/?id=42", "https://www.shop.example.com/item/?id=42"]);
    expect(addressVariants("http://example.com/item?id=42")).toEqual(["https://example.com/item?id=42", "http://example.com/item/?id=42", "https://example.com/item/?id=42"]);
    for (const address of ["https://www.example.com/a?sig=1", "http://example.org/?q", "https://www.shop.example.com/item?id=42"]) for (const variant of addressVariants(address)) expect(new URL(variant).hostname, variant).toBe(new URL(address).hostname);
    expect(addressVariants("http://www.shop.example.com/item")).toContain("http://shop.example.com/item");
  });

  test("registrable keeps three labels under a short second level", () => {
    expect(registrable("www.example.co.uk")).toBe("example.co.uk");
    expect(registrable("a.b.example.org")).toBe("example.org");
  });
});

describe("nextLinkRow", () => {
  const id = "01000000-0000-7000-8000-000000000001" as Id;
  const start = Date.UTC(2026, 10, 2, 12);
  const fresh = (): LinkRow => ({ id, address: ADDRESS, status: "unchecked", due: start });
  const day = (time: number) => new Date(time).toISOString().slice(0, 10);
  const step = (row: LinkRow, outcome: LinkOutcome, at: number, random = 0.5) => nextLinkRow(row, outcome, at, () => random, day);

  test("one 404 waits for a check on another day, and two on different days confirm it broken", () => {
    const first = step(fresh(), { type: "gone", status: 404 }, start);
    expect(first.status).toBe("pending");
    expect(first.due - start).toBeGreaterThanOrEqual(LINK_PACING.confirmMs);
    expect(first.due - start).toBeLessThan(LINK_PACING.confirmMs + LINK_PACING.confirmSpreadMs);
    const sameDay = step(first, { type: "gone", status: 404 }, start + HOUR);
    expect(sameDay.status).toBe("pending");
    const confirmed = step(sameDay, { type: "gone", status: 404 }, first.due);
    expect(confirmed.status).toBe("broken");
    expect(confirmed.broken?.since).toBe(start);
    expect(confirmed.due - first.due).toBe(LINK_PACING.recheckMs);
  });

  test("a check that couldn't tell between two 404s keeps the streak; an answer ends it", () => {
    let row = step(fresh(), { type: "gone", status: 404 }, start);
    row = step(row, { type: "error", status: 503 }, start + DAY);
    expect(row.status).toBe("pending");
    expect(step(row, { type: "gone", status: 410 }, start + 2 * DAY).status).toBe("broken");
    const back = step(row, { type: "ok" }, start + 2 * DAY);
    expect(back.status).toBe("ok");
    expect(back.broken).toBeUndefined();
    expect(back.okAt).toBe(start + 2 * DAY);
  });

  test("a soft 404 and a redirect to the home page count as broken findings", () => {
    const soft = step(step(fresh(), { type: "soft404" }, start), { type: "soft404" }, start + DAY);
    expect(soft.status).toBe("pending");
    const home = step(step(fresh(), { type: "replaced", why: "home", final: "https://example.org/" }, start), { type: "replaced", why: "home", final: "https://example.org/" }, start + DAY);
    expect(linkView(home, ADDRESS)).toMatchObject({ status: "broken", finalAddress: "https://example.org/", since: start });
  });

  test("findings that rest on a page's title confirm only on three days spanning seven, and the checks wait for that span", () => {
    for (const outcome of [{ type: "soft404" }, { type: "replaced", why: "parked" }] as const) {
      let row = fresh();
      let at = start;
      const days: number[] = [];
      while (row.status !== "broken") {
        row = step(row, outcome, at, 0.5);
        days.push(Math.round((at - start) / DAY));
        if (row.status !== "broken") expect(row.status, JSON.stringify(outcome)).toBe("pending");
        at = row.due;
        expect(days.length).toBeLessThan(6);
      }
      expect(days, JSON.stringify(outcome)).toEqual([0, 1, 8]);
      expect(brokenConfirmed(row.broken)).toBe(true);
      expect(linkView(row, ADDRESS)).toMatchObject({ status: "broken", outcome, since: start });
    }
    let close = fresh();
    for (const offset of [0, 1, 2, 3]) close = step(close, { type: "soft404" }, start + offset * DAY);
    expect(close.status).toBe("pending");
    expect(step(close, { type: "soft404" }, start + 7 * DAY).status).toBe("broken");
    let mixed = step(fresh(), { type: "soft404" }, start);
    mixed = step(mixed, { type: "error", status: 503 }, start + DAY);
    mixed = step(mixed, { type: "soft404" }, start + 2 * DAY);
    expect(mixed.status).toBe("pending");
    expect(step(mixed, { type: "soft404" }, start + 9 * DAY).status).toBe("broken");
    expect(step(mixed, { type: "ok" }, start + 9 * DAY).broken).toBeUndefined();
  });

  test("two findings that don't rest on a title confirm on two days, whatever title findings lie between", () => {
    let row = step(fresh(), { type: "gone", status: 404 }, start);
    row = step(row, { type: "soft404" }, start + DAY);
    expect(row.status).toBe("pending");
    expect(row.broken?.hard).toEqual([day(start)]);
    expect(row.due - (start + DAY)).toBeLessThan(LINK_PACING.confirmMs + LINK_PACING.confirmSpreadMs);
    expect(step(row, { type: "gone", status: 410 }, start + 2 * DAY).status).toBe("broken");
    let late = step(fresh(), { type: "soft404" }, start);
    late = step(late, { type: "gone", status: 404 }, start + DAY);
    expect(late.status).toBe("pending");
    expect(step(late, { type: "gone", status: 404 }, start + 2 * DAY).status).toBe("broken");
    expect(brokenConfirmed({ days: ["2026-11-02", "2026-11-03"], since: start, last: { type: "gone", status: 404 } })).toBe(true);
    expect(brokenConfirmed({ days: ["2026-11-02", "2026-11-03"], since: start, last: { type: "soft404" } })).toBe(false);
    expect(titleFinding({ type: "replaced", why: "home" })).toBe(false);
    expect(titleFinding({ type: "replaced", why: "parked" })).toBe(true);
  });

  test("a move confirms on two days to the same page, and a move elsewhere starts over", () => {
    const moved = { type: "moved", final: "https://example.org/new" } as const;
    const first = step(fresh(), moved, start);
    expect(first.status).toBe("ok");
    expect(first.due - start).toBeLessThan(LINK_PACING.confirmMs + LINK_PACING.confirmSpreadMs);
    expect(step(first, { type: "moved", final: "https://example.org/other" }, start + DAY).status).toBe("ok");
    const confirmed = step(first, moved, start + DAY);
    expect(confirmed.status).toBe("moved");
    expect(linkView(confirmed, ADDRESS)).toMatchObject({ status: "moved", finalAddress: "https://example.org/new" });
  });

  test("checks that couldn't tell back off 1, 3, 7, and 14 days, within 10%, and never count as broken", () => {
    let row = fresh();
    let at = start;
    for (const [i, wait] of LINK_PACING.backoffMs.entries()) {
      row = step(row, { type: "signin", status: 401 }, at, i % 2);
      expect(row.status).toBe("unknown");
      expect(row.due - at).toBeGreaterThanOrEqual(wait * 0.9);
      expect(row.due - at).toBeLessThanOrEqual(wait * 1.1);
      at = row.due;
    }
    row = step(row, { type: "blocked", status: 429 }, at);
    expect(row.due - at).toBeLessThanOrEqual(LINK_PACING.backoffMs.at(-1) as number * 1.1);
    expect(row.tries).toBe(5);
  });

  test("a run counts only its days within 30 days of its newest, so old findings kept alive by checks that couldn't tell don't confirm", () => {
    let row = step(fresh(), { type: "soft404" }, start);
    let at = start;
    for (let i = 0; i < 6; i++) {
      at += 14 * DAY;
      row = step(row, { type: "blocked", status: 429 }, at);
    }
    at += 30 * DAY;
    row = step(row, { type: "soft404" }, at);
    expect(row.status).toBe("pending");
    expect(row.broken?.days).toEqual([day(at)]);
    at += DAY;
    row = step(row, { type: "soft404" }, at);
    expect(row.status).toBe("pending");
    expect(row.broken?.days).toEqual([day(at - DAY), day(at)]);
    expect(row.due - at).toBeGreaterThan(5 * DAY);
    expect(step(row, { type: "soft404" }, at + 7 * DAY).status).toBe("broken");
    expect(brokenConfirmed({ days: ["2026-10-01", "2026-11-02", "2026-11-03"], since: 0, last: { type: "soft404" }, hard: [] })).toBe(false);
    expect(brokenConfirmed({ days: ["2026-10-01", "2026-11-03"], since: 0, last: { type: "gone", status: 404 }, hard: ["2026-10-01", "2026-11-03"] })).toBe(false);
    expect(brokenConfirmed({ days: ["2026-10-20", "2026-11-03"], since: 0, last: { type: "gone", status: 404 }, hard: ["2026-10-20", "2026-11-03"] })).toBe(true);
    const dead = (days: string[]): LinkRow => ({ id, address: ADDRESS, status: "pending", due: start, outcome: { type: "unreachable" }, dead: { days, since: 0, last: { type: "unreachable" } } });
    expect(linkStatus(dead(["2026-09-01", "2026-10-20", "2026-10-25", "2026-11-03"]))).not.toBe("broken");
    expect(linkStatus(dead(["2026-10-20", "2026-10-25", "2026-10-28", "2026-11-03"]))).toBe("broken");
  });

  test("a run whose days fall after today, as after the clock moved back, or run out of order starts again and confirms nothing", () => {
    const ahead: LinkRow = { id, address: ADDRESS, status: "pending", due: start, outcome: { type: "gone", status: 404 }, broken: { days: ["2026-11-05"], since: start + 3 * DAY, last: { type: "gone", status: 404 }, hard: ["2026-11-05"] } };
    const restarted = step(ahead, { type: "gone", status: 404 }, start);
    expect(restarted.status).toBe("pending");
    expect(restarted.broken).toEqual({ days: [day(start)], since: start, last: { type: "gone", status: 404 }, hard: [day(start)] });
    expect(brokenConfirmed({ days: ["2026-11-03", "2026-11-02"], since: 0, last: { type: "gone", status: 404 }, hard: ["2026-11-03", "2026-11-02"] })).toBe(false);
    expect(brokenConfirmed({ days: ["2026-11-02", "2026-11-03"], since: 0, last: { type: "gone", status: 404 }, hard: ["2026-11-03", "2026-11-02"] })).toBe(false);
    const mixed: LinkRow = { ...ahead, broken: { days: ["2026-11-01", "2026-10-30"], since: 0, last: { type: "gone", status: 404 }, hard: ["2026-11-01", "2026-10-30"] } };
    expect(step(mixed, { type: "gone", status: 404 }, start).broken?.days).toEqual([day(start)]);
    const deadAhead: LinkRow = { id, address: ADDRESS, status: "pending", due: start, outcome: { type: "unreachable" }, dead: { days: ["2026-11-20"], since: 0, last: { type: "unreachable" } } };
    expect(step(deadAhead, { type: "unreachable" }, start).dead?.days).toEqual([day(start)]);
  });

  test("no answer confirms broken only on four days spanning ten, and a timeout, an upgraded http address, or a barred site never does", () => {
    let row = fresh();
    let at = start;
    const days: number[] = [];
    while (row.status !== "broken") {
      row = step(row, { type: "unreachable" }, at, 0.5);
      days.push(Math.round((at - start) / DAY));
      at = row.due;
      expect(days.length).toBeLessThan(10);
    }
    expect(days).toEqual([0, 1, 4, 11]);
    expect(linkView(row, ADDRESS)).toMatchObject({ status: "broken", outcome: { type: "unreachable" }, since: start });
    for (const outcome of [{ type: "unreachable", timeout: true }, { type: "unreachable", https: true }, { type: "unreachable", barred: true }] as const) {
      let quiet = fresh();
      for (let i = 0; i < 8; i++) quiet = step(quiet, outcome, start + i * 3 * DAY);
      expect(quiet.status, JSON.stringify(outcome)).toBe("unknown");
      expect(quiet.dead).toBeUndefined();
    }
    expect(step(row, { type: "error", status: 500 }, at).status).toBe("unknown");
    expect(step(row, { type: "unreachable", barred: true }, at).status).toBe("unknown");
  });

  test("the re-check interval is 30 days within 20% either way", () => {
    expect(step(fresh(), { type: "ok" }, start, 0).due - start).toBe(LINK_PACING.recheckMs * 0.8);
    expect(step(fresh(), { type: "ok" }, start, 1).due - start).toBe(LINK_PACING.recheckMs * 1.2);
  });

  test("a redirect not followed couldn't tell: it shows as redirects, backs off 1, 3, 7, then 14 days, ends runs of moves and of redirects to elsewhere, and keeps a 404's run", () => {
    const redirects = { type: "redirects" } as const;
    const first = step(fresh(), redirects, start, 0);
    expect(first).toMatchObject({ status: "redirects", tries: 1, due: start + DAY * 0.9 });
    const waits = [first];
    for (let i = 1; i < 6; i++) waits.push(step(waits.at(-1) as LinkRow, redirects, start + i * 20 * DAY, 0.5));
    expect(waits.slice(1).map((row, i) => (row.due - (start + (i + 1) * 20 * DAY)) / DAY)).toEqual([3, 7, 14, 14, 14]);
    const working = step(fresh(), { type: "ok" }, start);
    const flipped = step(working, redirects, start + 30 * DAY, 0.5);
    expect(flipped).toMatchObject({ status: "redirects", due: start + 31 * DAY, okAt: start });
    const waiting = step(fresh(), { type: "gone", status: 404 }, start);
    expect(step(waiting, redirects, start + DAY, 0.5)).toMatchObject({ status: "pending", due: start + 2 * DAY });
    const moved = { type: "moved", final: "https://example.org/new" } as const;
    const unmoved = step(step(step(fresh(), moved, start), moved, start + DAY), redirects, start + 2 * DAY);
    expect(unmoved.status).toBe("redirects");
    expect(unmoved.moved).toBeUndefined();
    const home = { type: "replaced", why: "home", final: "https://example.org/" } as const;
    const broken = step(step(fresh(), home, start), home, start + DAY);
    expect(broken.status).toBe("broken");
    const unbroken = step(broken, redirects, start + 2 * DAY);
    expect(unbroken.status).toBe("redirects");
    expect(unbroken.broken).toBeUndefined();
    const gone = step(step(fresh(), { type: "gone", status: 404 }, start), { type: "gone", status: 404 }, start + DAY);
    expect(step(gone, redirects, start + 2 * DAY).status).toBe("broken");
    const dead = step(fresh(), { type: "unreachable" }, start);
    expect(step(dead, redirects, start + DAY).dead).toBeUndefined();
  });

  test("an address variant that answered shows in linkView", () => {
    const row = step(fresh(), { type: "ok", variant: "https://www.example.org/articles/lantern-fish" }, start);
    expect(linkView(row, ADDRESS)).toMatchObject({ status: "ok", variant: "https://www.example.org/articles/lantern-fish" });
  });

  test("a local address is skipped", () => {
    expect(step(fresh(), { type: "skipped", why: "local" }, start).status).toBe("skipped");
  });

  test("linkView applies only to the address the row checked", () => {
    const row = step(fresh(), { type: "ok" }, start);
    expect(linkView(row, ADDRESS)).toEqual({ status: "ok", checkedAt: start, outcome: { type: "ok" } });
    expect(linkView(row, "https://example.org/elsewhere")).toBeUndefined();
    expect(linkView(undefined, ADDRESS)).toBeUndefined();
  });
});

describe("firstDue", () => {
  const saved = Date.UTC(2026, 0, 1);

  test("a new bookmark waits a week; an old one is due now, spread over the days its library's first checks take", () => {
    expect(firstDue(saved, saved, 10, () => 0)).toBe(saved + LINK_PACING.newMs);
    const now = saved + 100 * DAY;
    expect(firstDue(saved, now, 1, () => 0)).toBe(now);
    expect(firstDue(saved, now, 1, () => 0.999_999)).toBeLessThan(now + HOUR);
    expect(firstDue(saved, now, 15_000, () => 0.999_999)).toBeLessThan(now + 10 * DAY);
    expect(firstDue(saved, now, 15_000, () => 0.999_999)).toBeGreaterThan(now + 9 * DAY);
    expect(firstDue(saved, now, 1_000_000, () => 0.999_999)).toBeLessThan(now + LINK_PACING.recheckMs);
  });

  test("the passes' caps keep a 50,000-bookmark library on its 30-day cycle with headroom", () => {
    const perDay = 50_000 / (LINK_PACING.recheckMs / DAY);
    expect(perDay).toBeLessThan(LINK_PACING.dayLimit);
    expect(LINK_PACING.passLimit * 12).toBeGreaterThan(perDay);
  });
});
