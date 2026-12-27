import { describe, expect, test } from "vitest";
import { DETAILS_MAX_LENGTH, detailsAuthors, detailsText, nextDetails, prepareDetails, type BookmarkDetails } from "./details.ts";
import { ENTITY_LIMITS, eventInstant, parseEventTime, parsePhone, type AppDetails, type EntityDetails, type EventDetails, type JobDetails, type PlaceDetails } from "./entity.ts";
import { metaEntity, withEntityMeta } from "./entity-schema.ts";
import { mediaOutranks } from "./media-schema.ts";
import { detailsPageText } from "./page-text.ts";
import { schemaDetails, schemaReads, type DataPage, type PageMeta } from "./schema-details.ts";
import { searchDocument } from "./search.ts";
import { deviceA, Replica } from "./test-helpers.ts";

const graph = (...nodes: unknown[]) => [{ "@context": "https://schema.org", "@graph": nodes }];
const at = (address: string, title: string, headings: string[] = [], og: { ogType?: string; ogUrl?: string } = {}): DataPage => ({ address, title, titles: [title, ...headings], ...og });
const entity = (roots: unknown[], page: DataPage) => schemaReads(roots, page)?.entity;
const read = (roots: unknown[], page: DataPage) => entity(roots, page)?.details;

const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

describe("times and phone numbers", () => {
  test("an event's time keeps the page's precision and offset, never converted", () => {
    expect(parseEventTime("2026-12-12")).toBe("2026-12-12");
    expect(parseEventTime("2026-12-12T19:30")).toBe("2026-12-12T19:30");
    expect(parseEventTime("2026-12-12T19:30:00-05:00")).toBe("2026-12-12T19:30-05:00");
    expect(parseEventTime("2026-12-12 19:30:45.123+0530")).toBe("2026-12-12T19:30+05:30");
    expect(parseEventTime("2026-12-12T19:30:00Z")).toBe("2026-12-12T19:30Z");
    expect(parseEventTime("2026-12-12T19:30+01")).toBe("2026-12-12T19:30+01:00");
    expect(parseEventTime(" 2026-02-28T00:00 ")).toBe("2026-02-28T00:00");
    for (const value of ["2026-12-12", "2026-12-12T19:30", "2026-12-12T19:30-05:00", "2026-12-12T19:30Z"]) expect(parseEventTime(parseEventTime(value))).toBe(parseEventTime(value));
  });

  test("garbage dates and offsets read as nothing", () => {
    for (const bad of ["2026-02-30", "2026-13-01", "2026-00-10", "1899-12-31", "2200-01-01", "2026-12-12T24:00", "2026-12-12T19:60", "2026-12-12T19:30+15:00", "2026-12-12T19:30+05:10", "2026-12-12T19:30+14:30", "2026-12-12T19:30 EST", "Dec 12, 2026", "tomorrow", "12/12/2026", "", "2".repeat(100), 1_765_000_000_000, null, {}]) expect(parseEventTime(bad), String(bad)).toBeUndefined();
  });

  test("an instant comes only from a time with its offset", () => {
    expect(eventInstant("2026-12-12T19:30-05:00")).toBe(Date.UTC(2026, 11, 13, 0, 30));
    expect(eventInstant("2026-12-12T19:30Z")).toBe(Date.UTC(2026, 11, 12, 19, 30));
    expect(eventInstant("2026-12-12T19:30")).toBeUndefined();
    expect(eventInstant("2026-12-12")).toBeUndefined();
  });

  test("a business phone keeps its digits and separators; anything else reads as nothing", () => {
    expect(parsePhone("+1 512-555-0134")).toBe("+1 512-555-0134");
    expect(parsePhone("tel:+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(parsePhone("(512) 555-0134 ext. 12")).toBe("(512) 555-0134 ext. 12");
    for (const bad of ["call us", "555", "info@cafe.example", "https://cafe.example", "+1 512 555 0134 0000 0000 0000 0", "12345678901234567890123", "+1\u202E512", "<b>555-0134</b>", "", null, 5125550134]) expect(parsePhone(bad), String(bad)).toBeUndefined();
  });
});

describe("prepareDetails for events, places, apps, and jobs", () => {
  test("an event needs its start, keeps known fields in a fixed order, and returns its own result unchanged", () => {
    const raw = {
      type: "event",
      priceReadAt: Date.UTC(2026, 11, 1),
      description: "Bring a lantern.\n\n\n\nDoors at 7.",
      price: { min: 15, max: 40, currency: "USD", extra: 1 },
      performers: ["Lantern Moth", "Lantern Moth", "The Tidepools"],
      organizer: "Harbor Arts Collective",
      status: "cancelled",
      attendance: "mixed",
      country: "US",
      region: "TX",
      locality: "Austin",
      venue: "The Lamp Room",
      end: "2026-12-12T23:00-06:00",
      start: "2026-12-12T19:30-06:00",
      unknown: "dropped",
    };
    const once = prepareDetails(raw, "https://events.example/e/1") as EventDetails;
    expect(once).toEqual({ type: "event", start: "2026-12-12T19:30-06:00", end: "2026-12-12T23:00-06:00", venue: "The Lamp Room", locality: "Austin", region: "TX", country: "US", attendance: "mixed", status: "cancelled", organizer: "Harbor Arts Collective", performers: ["Lantern Moth", "The Tidepools"], price: { min: 15, max: 40, currency: "USD" }, description: "Bring a lantern.\n\nDoors at 7.", priceReadAt: Date.UTC(2026, 11, 1) });
    expect(Object.keys(once)).toEqual(["type", "start", "end", "venue", "locality", "region", "country", "attendance", "status", "organizer", "performers", "price", "description", "priceReadAt"]);
    expect(JSON.stringify(prepareDetails(once, "https://events.example/e/1"))).toBe(JSON.stringify(once));
    expect(prepareDetails({ type: "event", venue: "The Lamp Room" })).toBeUndefined();
    expect(prepareDetails({ type: "event", start: "soon" })).toBeUndefined();
    expect(prepareDetails({ type: "event", start: "2026-12-12T19:30-06:00", end: "2026-12-12T18:00-06:00", status: "maybe", attendance: "virtual", price: { max: 10 } })).toEqual({ type: "event", start: "2026-12-12T19:30-06:00" });
    expect(prepareDetails({ type: "event", start: "2026-12-12", end: "2026-12-11" })).toEqual({ type: "event", start: "2026-12-12" });
    expect(prepareDetails({ type: "event", start: "2026-12-12", end: "2026-12-12T21:00" })).toEqual({ type: "event", start: "2026-12-12", end: "2026-12-12T21:00" });
    expect(prepareDetails({ type: "event", start: "2026-12-12", price: { min: 0, max: 0, currency: "usd" } })).toEqual({ type: "event", start: "2026-12-12", price: { min: 0 } });
  });

  test("a place needs its kind and keeps a valid weekly table; one bad entry drops the table", () => {
    const hours = [
      { day: 6, opens: "10:00", closes: "23:00" },
      { day: 1, opens: "17:00", closes: "22:00" },
      { day: 1, opens: "11:00", closes: "14:00" },
      { day: 5, opens: "18:00", closes: "02:00" },
      { day: 7, opens: "00:00", closes: "24:00" },
      { day: 1, opens: "11:00", closes: "14:00" },
    ];
    const once = prepareDetails({ type: "place", kind: "restaurant", ratingReadAt: 5, rating: { value: 4.5, best: 5, count: 210 }, priceRange: "$$", cuisines: ["Mexican", "Tex-Mex"], hours, phone: "+1 512-555-0134", country: "US", postalCode: "78701", region: "TX", locality: "Austin", street: "100 Lantern St" }) as PlaceDetails;
    expect(once.hours).toEqual([
      { day: 1, opens: "11:00", closes: "14:00" },
      { day: 1, opens: "17:00", closes: "22:00" },
      { day: 5, opens: "18:00", closes: "02:00" },
      { day: 6, opens: "10:00", closes: "23:00" },
      { day: 7, opens: "00:00", closes: "24:00" },
    ]);
    expect(Object.keys(once)).toEqual(["type", "kind", "street", "locality", "region", "postalCode", "country", "phone", "hours", "cuisines", "priceRange", "rating", "ratingReadAt"]);
    expect(JSON.stringify(prepareDetails(once))).toBe(JSON.stringify(once));
    expect(prepareDetails({ type: "place", street: "1 Main St" })).toBeUndefined();
    expect(prepareDetails({ type: "place", kind: "castle" })).toBeUndefined();
    for (const bad of [{ day: 8, opens: "10:00", closes: "11:00" }, { day: 1, opens: "25:00", closes: "26:00" }, { day: 1, opens: "9:00", closes: "17:00" }, { day: 1, opens: "24:00", closes: "02:00" }, { day: 1, opens: "10:00", closes: "10:00" }, { day: "Mo", opens: "10:00", closes: "11:00" }, null]) {
      expect(prepareDetails({ type: "place", kind: "cafe", hours: [{ day: 2, opens: "08:00", closes: "16:00" }, bad] }), JSON.stringify(bad)).toEqual({ type: "place", kind: "cafe" });
    }
  });

  test("an app needs its kind; a price of 0 is free and keeps its currency only with a price", () => {
    const once = prepareDetails({ type: "app", kind: "game", developer: "Tidepool Games", publisher: "Harbor Interactive", platforms: ["Windows", "macOS", "Windows"], category: "Game", genres: ["Puzzle"], price: 0, currency: "USD", rating: { value: 91, best: 100, count: 1200 }, version: "1.4.2", released: "2026-03-04", contentRating: "PEGI 7", description: "Light the harbor.", priceReadAt: 7, ratingReadAt: Date.UTC(2026, 0, 1) }) as AppDetails;
    expect(Object.keys(once)).toEqual(["type", "kind", "developer", "publisher", "platforms", "category", "genres", "price", "currency", "rating", "version", "released", "contentRating", "description", "priceReadAt", "ratingReadAt"]);
    expect(prepareDetails({ type: "app", kind: "app", priceReadAt: 7, ratingReadAt: 7 })).toEqual({ type: "app", kind: "app" });
    expect(once.platforms).toEqual(["Windows", "macOS"]);
    expect(prepareDetails({ type: "app", currency: "USD" })).toBeUndefined();
    expect(prepareDetails({ type: "app", kind: "app", currency: "USD", price: -1, released: "someday" })).toEqual({ type: "app", kind: "app" });
  });

  test("a job keeps its locations without streets, its employment as known words, and a sane salary", () => {
    const once = prepareDetails({
      type: "job",
      organization: "Lantern Labs",
      locations: [{ locality: "Austin", region: "TX", country: "US", street: "100 Lantern St" }, { locality: "Austin", region: "TX", country: "US" }, { country: "Canada" }, {}, "Remote"],
      remote: true,
      remoteAreas: ["United States", "https://lantern.example"],
      employment: ["full-time", "seasonal", "contract", "full-time"],
      salary: { min: 120_000, max: 160_000, currency: "USD", unit: "year", bonus: 1 },
      posted: "2026-11-30",
      validThrough: "2027-01-15T23:59-06:00",
      description: "Build lanterns.",
      salaryReadAt: Date.UTC(2026, 11, 1),
    }) as JobDetails;
    expect(once).toEqual({ type: "job", organization: "Lantern Labs", locations: [{ locality: "Austin", region: "TX", country: "US" }, { country: "Canada" }], remote: true, remoteAreas: ["United States"], employment: ["full-time", "contract"], salary: { min: 120_000, max: 160_000, currency: "USD", unit: "year" }, posted: "2026-11-30", validThrough: "2027-01-15T23:59-06:00", description: "Build lanterns.", salaryReadAt: Date.UTC(2026, 11, 1) });
    expect(JSON.stringify(prepareDetails(once))).toBe(JSON.stringify(once));
    for (const pay of [{ min: -5 }, { min: 10, max: 5 }, { min: Number.NaN }, { min: "100" }, { max: 2e9 }, { currency: "USD" }]) expect(prepareDetails({ type: "job", organization: "Lantern Labs", salary: pay }), JSON.stringify(pay)).toEqual({ type: "job", organization: "Lantern Labs" });
    expect(prepareDetails({ type: "job", salary: { min: 25, unit: "fortnight", currency: "dollars" } })).toEqual({ type: "job", salary: { min: 25 } });
    expect(prepareDetails({ type: "job", remote: "yes", remoteAreas: ["US"] })).toEqual({ type: "job" });
  });

  test("keeps no email, no address, and no name that is the page's own host, and strips direction and invisible characters", () => {
    const place = prepareDetails({ type: "place", kind: "cafe", street: "mail@cafe.example", locality: "https://cafe.example", phone: "hi@cafe.example", priceRange: "<b>$$</b>" }, "https://cafe.example/");
    expect(place).toEqual({ type: "place", kind: "cafe" });
    const event = prepareDetails({ type: "event", start: "2026-12-12", organizer: "events.example", venue: "Lamp\u202E Room\u200B", performers: ["ana@example.org", "Ana\u2066 Okafor"] }, "https://events.example/e/1");
    expect(event).toEqual({ type: "event", start: "2026-12-12", venue: "Lamp Room", performers: ["Ana Okafor"] });
  });

  test("caps 10,000 performers, locations, hours entries, and platforms, and a 10 MB description, within the stored size", () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `Person ${i}`);
    const huge = "word ".repeat(2_000_000);
    const event = prepareDetails({ type: "event", start: "2026-12-12", performers: names, description: huge }) as EventDetails;
    expect(event.performers).toHaveLength(ENTITY_LIMITS.performers);
    expect(event.description?.length).toBeLessThanOrEqual(ENTITY_LIMITS.description);
    const job = prepareDetails({ type: "job", locations: names.map((locality) => ({ locality })), remote: true, remoteAreas: names, description: huge }) as JobDetails;
    expect(job.locations).toHaveLength(ENTITY_LIMITS.locations);
    expect(job.remoteAreas).toHaveLength(ENTITY_LIMITS.remoteAreas);
    expect(job.description?.length).toBeLessThanOrEqual(ENTITY_LIMITS.jobDescription);
    const app = prepareDetails({ type: "app", kind: "app", platforms: names, genres: names, description: huge }) as AppDetails;
    expect(app.platforms).toHaveLength(ENTITY_LIMITS.platforms);
    expect(app.genres).toHaveLength(ENTITY_LIMITS.genres);
    const hours = Array.from({ length: 10_000 }, (_, i) => ({ day: (i % 7) + 1, opens: "09:00", closes: "17:00" }));
    expect(prepareDetails({ type: "place", kind: "shop", hours })).toEqual({ type: "place", kind: "shop" });
    for (const found of [event, job, app]) expect(JSON.stringify(found).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
  });

  test("prepares generated entities near each cap once: a second pass deep-equals and JSON-equals the first, within the stored size", () => {
    const next = random(41);
    const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T;
    const text = (length: number, escaped: number) => Array.from({ length: Math.max(1, Math.round(length / 11)) }, () => (next() < escaped ? pick(['""""""""""', "\\\\\\\\\\"]) : "plain word")).join(" ");
    let cut = 0;
    let whole = 0;
    for (let i = 0; i < 400; i++) {
      const escaped = next();
      const size = 150 + next() * 100;
      const names = (count: number) => Array.from({ length: count }, (_, n) => `${text(size, escaped)}${n}`);
      const kind = pick(["event", "app", "job", "place"] as const);
      const description = text(kind === "job" ? 1_500 + next() * 1_000 : 4_000 + next() * 2_000, escaped);
      const raw =
        kind === "event"
          ? { type: "event", start: "2026-12-12T19:30-06:00", venue: text(size, escaped), performers: names(12), description, ...(next() < 0.5 && { price: { min: 5, max: 9, currency: "USD" }, priceReadAt: Date.UTC(2026, 10, 1) }) }
          : kind === "app"
            ? { type: "app", kind: "game", platforms: names(12), genres: names(12), description, rating: { value: 4, best: 5 }, ratingReadAt: Date.UTC(2026, 10, 1) }
            : kind === "job"
              ? { type: "job", organization: "Lantern Labs", locations: names(12).map((name) => ({ locality: name, region: name, country: name })), remote: true, remoteAreas: names(12), description, salary: { min: 1, max: 2, currency: "USD", unit: "hour" }, salaryReadAt: Date.UTC(2026, 10, 1) }
              : { type: "place", kind: "restaurant", street: text(size, escaped), cuisines: names(12), hours: Array.from({ length: 28 }, (_, n) => ({ day: (n % 7) + 1, opens: `${String(n % 20).padStart(2, "0")}:00`, closes: "23:00" })) };
      const once = prepareDetails(raw, "https://things.example/t/1");
      expect(once, `case ${i}`).toBeDefined();
      if (once === undefined) continue;
      if (kind !== "place") {
        if ((once as { description?: string }).description !== description.trim()) cut++;
        else whole++;
      }
      const twice = prepareDetails(once, "https://things.example/t/1");
      expect(twice, `case ${i}`).toEqual(once);
      expect(JSON.stringify(twice), `case ${i}`).toBe(JSON.stringify(once));
      expect(JSON.stringify(prepareDetails(once)), `case ${i} without the page`).toBe(JSON.stringify(once));
      expect(JSON.stringify(once).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    }
    expect(cut).toBeGreaterThan(20);
    expect(whole).toBeGreaterThan(20);
  });

  test("nextDetails stamps each price, rating, and salary last; search reads names, by: matches organizers, developers, and employers, and rating: a place's or an app's stars", async () => {
    const event = prepareDetails({ type: "event", start: "2026-12-12", organizer: "Harbor Arts Collective", performers: ["Lantern Moth"], venue: "The Lamp Room", locality: "Austin", price: { min: 0 } }) as BookmarkDetails;
    expect(Object.keys(nextDetails(event, undefined, Date.UTC(2026, 0, 1))).at(-1)).toBe("priceReadAt");
    expect(detailsText(event).split("\n")).toEqual(["The Lamp Room", "Austin", "Harbor Arts Collective", "Lantern Moth"]);
    expect(detailsAuthors(event)).toEqual(["harbor arts collective"]);
    const app = prepareDetails({ type: "app", kind: "app", developer: "Tidepool Labs", publisher: "Harbor Soft", platforms: ["iOS"], price: 2.99, currency: "USD", rating: { value: 9, best: 10 } }) as BookmarkDetails;
    const stamped = nextDetails(app, undefined, Date.UTC(2026, 0, 1));
    expect(Object.keys(stamped).slice(-2)).toEqual(["priceReadAt", "ratingReadAt"]);
    expect(JSON.stringify(prepareDetails(stamped))).toBe(JSON.stringify(stamped));
    expect(detailsAuthors(app)).toEqual(["tidepool labs", "harbor soft"]);
    const job = prepareDetails({ type: "job", organization: "Lantern Labs", locations: [{ locality: "Austin", region: "TX" }], salary: { min: 50, currency: "USD", unit: "hour" } }) as BookmarkDetails;
    expect(Object.keys(nextDetails(job, undefined, 9)).at(-1)).toBe("salaryReadAt");
    expect(detailsText(job)).toBe("Lantern Labs\nAustin\nTX");
    expect(detailsAuthors(job)).toEqual(["lantern labs"]);
    const place = prepareDetails({ type: "place", kind: "cafe", street: "1 Harbor Rd", locality: "Austin", cuisines: ["Coffee"], rating: { value: 4.2, best: 5 } }) as BookmarkDetails;
    expect(detailsAuthors(place)).toEqual([]);
    expect(nextDetails(prepareDetails({ type: "place", kind: "cafe" }) as BookmarkDetails, undefined, 9)).toEqual({ type: "place", kind: "cafe" });
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://cafe.example/" } }]);
    expect(searchDocument(replica.bookmark(id), "", place)?.rating).toBe(4.2);
    expect(searchDocument(replica.bookmark(id), "", app)?.rating).toBe(4.5);
    expect(searchDocument(replica.bookmark(id), "", job)?.rating).toBe(-1);
  });

  test("an event's, an app's, or a job's description goes before only a short page text that lacks it; a place keeps the page's text", () => {
    const description = "An evening of lantern-lit music on the harbor wall, with food stalls and a ferry home.";
    for (const type of ["event", "app", "job"]) {
      const details = prepareDetails({ type, start: "2026-12-12", kind: "app", description }) as BookmarkDetails;
      expect(detailsPageText(details, "Tickets", false), type).toBe(`${description}\nTickets`);
      expect(detailsPageText(details, `Tickets. ${description}`, false), type).toBe(`Tickets. ${description}`);
      expect(detailsPageText(details, "", false), type).toBe(description);
      expect(detailsPageText(details, "word ".repeat(200).trim(), false), type).toBe("word ".repeat(200).trim());
    }
    expect(detailsPageText(prepareDetails({ type: "place", kind: "cafe" }), "Menu", false)).toBe("Menu");
  });
});

const EVENT_PAGE = "https://tickets.example/e/lantern-night-123";
const eventPage = at(EVENT_PAGE, "Lantern Night Tickets, Sat, Dec 12, 2026 at 7:30 PM | Tickets", ["Lantern Night"]);
const lanternNight = (fields: Record<string, unknown> = {}) => ({
  "@type": "MusicEvent",
  name: "Lantern Night",
  url: EVENT_PAGE,
  startDate: "2026-12-12T19:30:00-06:00",
  endDate: "2026-12-12T23:00:00-06:00",
  eventStatus: "https://schema.org/EventScheduled",
  eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
  location: { "@type": "MusicVenue", name: "The Lamp Room", address: { "@type": "PostalAddress", streetAddress: "100 Lantern St", addressLocality: "Austin", addressRegion: "TX", postalCode: "78701", addressCountry: "US" } },
  organizer: { "@type": "Organization", name: "Harbor Arts Collective", url: "https://harbor.example", email: "hello@harbor.example", telephone: "+1 512 555 0100" },
  performer: [{ "@type": "MusicGroup", name: "Lantern Moth" }, { "@type": "Person", name: "Ada Loom", email: "ada@example.org", telephone: "+1 512 555 0199", address: { "@type": "PostalAddress", streetAddress: "9 Quiet Lane" } }],
  offers: [{ "@type": "Offer", price: "15.00", priceCurrency: "USD" }, { "@type": "Offer", price: "40.00", priceCurrency: "USD" }],
  description: "<p>Bring a lantern.</p><p>Doors at 7.</p>",
  ...fields,
});

describe("an event from structured data", () => {
  test("reads an event whose own address covers the page, with its offset, venue's city, people's names only, and prices", () => {
    expect(read([lanternNight()], eventPage)).toEqual({
      type: "event",
      start: "2026-12-12T19:30-06:00",
      end: "2026-12-12T23:00-06:00",
      venue: "The Lamp Room",
      locality: "Austin",
      region: "TX",
      country: "US",
      attendance: "offline",
      status: "scheduled",
      organizer: "Harbor Arts Collective",
      performers: ["Lantern Moth", "Ada Loom"],
      price: { min: 15, max: 40, currency: "USD" },
      description: "Bring a lantern.\n\nDoors at 7.",
    });
    expect(JSON.stringify(read([lanternNight()], eventPage))).not.toMatch(/Lantern St|Quiet Lane|@|555/);
  });

  test("a cancelled, an online, and a moved-online event say so; a free event costs 0", () => {
    expect(read([lanternNight({ eventStatus: "EventCancelled" })], eventPage)).toMatchObject({ status: "cancelled" });
    expect(read([lanternNight({ eventStatus: "https://schema.org/EventMovedOnline" })], eventPage)).toMatchObject({ status: "scheduled", attendance: "online" });
    const online = read([lanternNight({ eventAttendanceMode: undefined, location: { "@type": "VirtualLocation", url: "https://stream.example/x" } })], eventPage) as EventDetails;
    expect(online).toMatchObject({ attendance: "online" });
    expect(online.venue).toBeUndefined();
    expect(read([lanternNight({ eventAttendanceMode: undefined, location: [{ "@type": "VirtualLocation" }, { "@type": "Place", name: "The Lamp Room", sameAs: "https://lamproom.example/" }] })], eventPage)).toMatchObject({ attendance: "mixed", venue: "The Lamp Room" });
    expect(read([lanternNight({ offers: { "@type": "Offer", price: 0, priceCurrency: "USD" } })], eventPage)).toMatchObject({ price: { min: 0, currency: "USD" } });
  });

  test("an event at a home or a private address keeps only its city", () => {
    for (const location of [
      { "@type": "SingleFamilyResidence", name: "The Okafors'", address: { "@type": "PostalAddress", streetAddress: "9 Quiet Lane", addressLocality: "Austin" } },
      { "@type": "Place", name: "9 Quiet Lane", address: { "@type": "PostalAddress", streetAddress: "9 Quiet Lane", addressLocality: "Austin" } },
      { "@type": "Place", name: "9 1st Quiet Ave", address: { "@type": "PostalAddress", streetAddress: "9 1st Quiet Ave", addressLocality: "Austin" } },
      { "@type": "Place", name: "Private residence (address shared after RSVP)", address: { "@type": "PostalAddress", addressLocality: "Austin" } },
      { "@type": "PostalAddress", streetAddress: "9 Quiet Lane", addressLocality: "Austin" },
    ]) {
      const found = read([lanternNight({ location })], eventPage) as EventDetails;
      expect(found.venue, JSON.stringify(location)).toBeUndefined();
      expect(found.locality).toBe("Austin");
      expect(JSON.stringify(found)).not.toContain("Quiet");
    }
    const text = read([lanternNight({ location: "9 Quiet Lane, Austin" })], eventPage) as EventDetails;
    expect(text.venue).toBeUndefined();
    expect(text.locality).toBeUndefined();
  });

  test("counts an event the data declares, or one only Open Graph or its own address declares where the page is open", () => {
    const bare = lanternNight({ url: undefined });
    expect(read([bare], eventPage)).toBeUndefined();
    expect(entity([lanternNight()], eventPage)?.og).toBe(true);
    expect(entity([{ ...bare, mainEntityOfPage: EVENT_PAGE }], eventPage)?.og).toBe(false);
    expect(entity([{ "@type": "WebPage", url: EVENT_PAGE, mainEntity: bare }], eventPage)?.og).toBe(false);
    expect(entity(graph({ "@type": "WebPage", "@id": `${EVENT_PAGE}#webpage`, url: EVENT_PAGE, mainEntityOfPage: `${EVENT_PAGE}#event` }, { ...bare, "@id": `${EVENT_PAGE}#event` }), eventPage)?.og).toBe(false);
    expect(entity([bare], { ...eventPage, ogType: "event", ogUrl: EVENT_PAGE })?.og).toBe(true);
    for (const claim of [true, { "@type": "WebPage" }, "https://tickets.example/e/other"]) expect(read([{ ...bare, mainEntityOfPage: claim }], eventPage), JSON.stringify(claim)).toBeUndefined();
    const article = { "@type": "Article", headline: "Lantern Night", mainEntityOfPage: EVENT_PAGE, author: { "@type": "Person", name: "Ines Okafor" } };
    expect(schemaDetails([article, lanternNight()], eventPage)?.type).toBe("article");
    expect(schemaDetails([article, lanternNight({ mainEntityOfPage: EVENT_PAGE })], eventPage)?.type).toBe("event");
  });

  test("ties the event's name to the title or a heading; a page whose title moved on ties nothing", () => {
    expect(read([lanternNight({ name: "Harbor Lights Gala" })], eventPage)).toBeUndefined();
    expect(read([lanternNight()], at(EVENT_PAGE, "Lantern Night | Tickets"))?.type).toBe("event");
  });

  test("an article about an event, a review of it, a venue's page listing events, a calendar, and several main entities give no event", () => {
    const news = at("https://news.example/2026/lantern-night", "What to expect at Lantern Night - News", ["Lantern Night"]);
    expect(read(graph({ "@type": "NewsArticle", headline: "What to expect", about: { "@id": "#event" } }, lanternNight({ "@id": "#event", url: news.address })), news)).toBeUndefined();
    expect(read(graph({ "@type": "Review", itemReviewed: { "@id": "#event" } }, lanternNight({ "@id": "#event", url: news.address })), news)).toBeUndefined();
    const venue = at("https://lamproom.example/events", "Events - The Lamp Room", ["Lantern Night"]);
    expect(read(graph({ "@type": "MusicVenue", name: "The Lamp Room", event: [{ "@id": "#e1" }, { "@id": "#e2" }] }, lanternNight({ "@id": "#e1", url: undefined }), lanternNight({ "@id": "#e2", name: "Harbor Lights", url: undefined })), venue)).toBeUndefined();
    const calendar = Array.from({ length: 40 }, (_, i) => lanternNight({ name: i === 3 ? "Lantern Night" : `Night ${i}`, url: `https://tickets.example/e/${i}` }));
    expect(read(calendar, at("https://tickets.example/austin/this-weekend", "Lantern Night and more this weekend", ["Lantern Night"]))).toBeUndefined();
    expect(read([{ "@type": "ItemList", itemListElement: calendar.map((item, position) => ({ "@type": "ListItem", position, item })) }], eventPage)).toBeUndefined();
    expect(read([{ "@type": "WebPage", mainEntity: [lanternNight(), lanternNight({ startDate: "2026-12-13T19:30:00-06:00" })] }], eventPage)).toBeUndefined();
    expect(read([lanternNight(), lanternNight({ startDate: "2026-12-13" })], eventPage)).toBeUndefined();
    expect(read([lanternNight(), { "@type": "WebPage", mainEntity: lanternNight({ startDate: "2026-12-13" }) }], eventPage)).toMatchObject({ start: "2026-12-13" });
    expect(read([{ "@type": "EventSeries", name: "Lantern Night", url: EVENT_PAGE }], eventPage)).toBeUndefined();
  });

  test("an event outranks a video the data doesn't name as its main entity, a movie, and an article, and gives way to a recipe, a product, a repository, and a main video", () => {
    const event = prepareDetails({ type: "event", start: "2026-12-12" }) as EntityDetails;
    const other = (type: string) => ({ type }) as BookmarkDetails;
    for (const type of ["recipe", "product", "repository"]) expect(mediaOutranks(event, other(type)), type).toBe(false);
    for (const type of ["video", "paper", "question", "discussion", "article", "post", "movie", "podcast", "music", "book"]) expect(mediaOutranks(event, other(type)), type).toBe(true);
    expect(mediaOutranks(event, other("video"), { videoMain: true })).toBe(false);
    for (const type of ["video", "article", "post", "question", "movie"]) expect(mediaOutranks(event, other(type), { og: true }), type).toBe(false);
    expect(mediaOutranks(event, other("article"), { og: true, open: true })).toBe(true);
    expect(mediaOutranks(prepareDetails({ type: "movie", kind: "movie" }) as never, event)).toBe(false);
    const stream = { "@type": "VideoObject", name: "Lantern Night live", embedUrl: "https://video.example/embed/1", uploadDate: "2026-12-12" };
    expect(schemaDetails([lanternNight({ mainEntityOfPage: EVENT_PAGE }), stream], eventPage)?.type).toBe("event");
    expect(schemaDetails([lanternNight({ mainEntityOfPage: EVENT_PAGE }), { "@type": "WebPage", mainEntity: stream }], eventPage)?.type).toBe("video");
    const film = { "@type": "Movie", name: "Lantern Night", mainEntityOfPage: EVENT_PAGE, director: { "@type": "Person", name: "Calder Fenn" } };
    expect(schemaDetails([film, lanternNight({ "@type": "ScreeningEvent", mainEntityOfPage: EVENT_PAGE })], eventPage)?.type).toBe("event");
  });

  test("hostile data stays within its limits: 10,000 performers, a 10 MB description, markup, bidi, garbage dates and offers", () => {
    const performer = Array.from({ length: 10_000 }, (_, i) => ({ "@type": "Person", name: `Player ${i}` }));
    const found = read([lanternNight({ performer, description: `<b>Bold</b> \u202Etext\u200B ${"x ".repeat(5_000_000)}`, endDate: "2026-02-30T10:00", offers: [{ price: "free!" }, { price: -5 }, { price: "1e400" }] })], eventPage) as EventDetails;
    expect(found.performers).toHaveLength(ENTITY_LIMITS.performers);
    expect(found.description?.startsWith("Bold text x")).toBe(true);
    expect(found.description?.length).toBeLessThanOrEqual(ENTITY_LIMITS.description);
    expect(found.end).toBeUndefined();
    expect(found.price).toBeUndefined();
    expect(read([lanternNight({ startDate: "next Friday" })], eventPage)).toBeUndefined();
  });
});

const CAFE = "https://lanterncafe.example/";
const cafePage = at(CAFE, "Lantern Cafe | Coffee and pastries in Austin", ["Lantern Cafe"]);
const lanternCafe = (fields: Record<string, unknown> = {}) => ({
  "@type": "CafeOrCoffeeShop",
  "@id": `${CAFE}#business`,
  name: "Lantern Cafe",
  url: CAFE,
  telephone: "+1 512-555-0134",
  email: "hello@lanterncafe.example",
  address: { "@type": "PostalAddress", streetAddress: "100 Lantern St", addressLocality: "Austin", addressRegion: "TX", postalCode: "78701", addressCountry: { "@type": "Country", name: "US" } },
  geo: { "@type": "GeoCoordinates", latitude: 30.26, longitude: -97.74 },
  servesCuisine: "Coffee, Pastries",
  priceRange: "$",
  openingHoursSpecification: [
    { "@type": "OpeningHoursSpecification", dayOfWeek: ["https://schema.org/Monday", "Tuesday", "Wednesday", "Thursday", "Friday"], opens: "07:00:00", closes: "15:00:00" },
    { "@type": "OpeningHoursSpecification", dayOfWeek: "Saturday", opens: "8:00", closes: "14:00" },
    { "@type": "OpeningHoursSpecification", validFrom: "2026-12-25", validThrough: "2026-12-25", opens: "00:00", closes: "00:00" },
  ],
  aggregateRating: { "@type": "AggregateRating", ratingValue: "4.6", reviewCount: "212" },
  ...fields,
});

describe("a place from structured data", () => {
  test("reads a business on its own home page: kind, street, city, phone, hours, cuisine, price range, rating; never its email or coordinates", () => {
    const found = read(graph({ "@type": "WebSite", url: CAFE, publisher: { "@id": `${CAFE}#business` } }, { "@type": "WebPage", url: CAFE, about: { "@id": `${CAFE}#business` } }, lanternCafe()), cafePage);
    expect(found).toEqual({
      type: "place",
      kind: "cafe",
      street: "100 Lantern St",
      locality: "Austin",
      region: "TX",
      postalCode: "78701",
      country: "US",
      phone: "+1 512-555-0134",
      hours: [1, 2, 3, 4, 5].map((day) => ({ day, opens: "07:00", closes: "15:00" })).concat([{ day: 6, opens: "08:00", closes: "14:00" }]),
      cuisines: ["Coffee", "Pastries"],
      priceRange: "$",
      rating: { value: 4.6, best: 5, count: 212 },
    });
    expect(JSON.stringify(found)).not.toMatch(/@|30\.26|97\.74/);
  });

  test("each schema type gives its kind; an organization with an office address is no place", () => {
    const kind = (type: string | string[]) => (read([lanternCafe({ "@type": type })], cafePage) as PlaceDetails | undefined)?.kind;
    expect(kind("Restaurant")).toBe("restaurant");
    expect(kind(["LocalBusiness", "BarOrPub"])).toBe("bar");
    expect(kind("Hotel")).toBe("hotel");
    expect(kind("BookStore")).toBe("shop");
    expect(kind("Museum")).toBe("attraction");
    expect(kind("Dentist")).toBe("other");
    for (const type of ["Organization", "Corporation", "OnlineStore", "Place", "Person", ["Restaurant", "Person"], ["Restaurant", "Product"]]) expect(kind(type), JSON.stringify(type)).toBeUndefined();
  });

  test("opening hours read from text; a table with one bad entry, or only dated entries, reads as none; open all day reads as 24 hours", () => {
    const hours = (fields: Record<string, unknown>) => (read([lanternCafe({ openingHoursSpecification: undefined, ...fields })], cafePage) as PlaceDetails).hours;
    expect(hours({ openingHours: ["Mo-Fr 07:00-15:00", "Sa,Su 8:00-14:00"] })).toEqual([1, 2, 3, 4, 5].map((day) => ({ day, opens: "07:00", closes: "15:00" })).concat([6, 7].map((day) => ({ day, opens: "08:00", closes: "14:00" }))));
    expect(hours({ openingHours: "Mo-Th 11:00-22:00, Fr-Sa 11:00-23:30; Su 12:00-21:00" })).toHaveLength(7);
    expect(hours({ openingHours: "Fr-Mo 18:00-02:00" })).toEqual([5, 6, 7, 1].map((day) => ({ day, opens: "18:00", closes: "02:00" })).sort((a, b) => a.day - b.day));
    expect(hours({ openingHours: "Mo-Su 00:00-23:59" })).toEqual([1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, opens: "00:00", closes: "24:00" })));
    for (const bad of ["Mon-Sat 11am-10pm", "Mo-Fr 25:00-26:00", "Xx 10:00-11:00", "Mo-Fr", "open daily", "Mo-Fr 09:00-17:00 Sa 10:00-12:00 x"]) expect(hours({ openingHours: bad }), bad).toBeUndefined();
    expect(hours({ openingHoursSpecification: [{ dayOfWeek: "Monday", opens: "09:00", closes: "17:00" }, { dayOfWeek: "Funday", opens: "09:00", closes: "17:00" }] })).toBeUndefined();
    expect(hours({ openingHoursSpecification: [{ dayOfWeek: "Monday", opens: "9am", closes: "5pm" }] })).toBeUndefined();
    expect(hours({ openingHoursSpecification: [{ validFrom: "2026-12-25", validThrough: "2026-12-25", dayOfWeek: "Friday", opens: "00:00", closes: "00:00" }] })).toBeUndefined();
    const many = Array.from({ length: 10_000 }, (_, i) => ({ dayOfWeek: "Monday", opens: `${String(i % 24).padStart(2, "0")}:00`, closes: "23:59" }));
    expect(hours({ openingHoursSpecification: many })).toBeUndefined();
  });

  test("a home or a vacation rental keeps no street, postal code, or phone", () => {
    for (const type of ["VacationRental", ["LodgingBusiness", "House"], "Apartment"]) {
      const found = read([lanternCafe({ "@type": type })], cafePage) as PlaceDetails | undefined;
      if (found === undefined) continue;
      expect(found.street, JSON.stringify(type)).toBeUndefined();
      expect(found.postalCode).toBeUndefined();
      expect(found.phone).toBeUndefined();
      expect(found.locality).toBe("Austin");
    }
    expect((read([lanternCafe({ "@type": "VacationRental" })], cafePage) as PlaceDetails).kind).toBe("other");
  });

  test("the business every page of its site carries counts only on the page it names, never on its blog posts or menu", () => {
    const post = at(`${CAFE}blog/winter-menu`, "Our winter menu | Lantern Cafe", ["Our winter menu"]);
    const site = graph({ "@type": "WebSite", url: CAFE, publisher: { "@id": `${CAFE}#business` } }, { "@type": "BlogPosting", headline: "Our winter menu", mainEntityOfPage: post.address, author: { "@id": `${CAFE}#business` } }, lanternCafe());
    expect(read(site, post)).toBeUndefined();
    expect(schemaDetails(site, post)?.type).toBe("article");
    const menu = at(`${CAFE}menu`, "Menu | Lantern Cafe", ["Menu"]);
    expect(read(graph({ "@type": "WebPage", url: menu.address, about: { "@id": `${CAFE}#business` } }, lanternCafe()), menu)).toBeUndefined();
    expect(read([lanternCafe({ url: undefined, "@id": undefined })], cafePage)).toBeUndefined();
    expect(read([lanternCafe({ mainEntityOfPage: true })], post)).toBeUndefined();
  });

  test("a review of a restaurant, a review whose main entity is it, an article about it, and a near-me list give no place", () => {
    const review = at("https://reviews.example/r/1", "Lantern Cafe review - Reviews", ["Lantern Cafe"]);
    expect(read(graph({ "@type": "Review", itemReviewed: { "@id": "#cafe" } }, lanternCafe({ "@id": "#cafe", url: review.address })), review)).toBeUndefined();
    expect(read([{ "@type": "Review", reviewBody: "Good.", mainEntity: lanternCafe({ url: review.address }) }], review)).toBeUndefined();
    expect(read(graph({ "@type": "Article", headline: "Coffee in Austin", mentions: [{ "@id": "#cafe" }] }, lanternCafe({ "@id": "#cafe", url: review.address })), review)).toBeUndefined();
    const near = Array.from({ length: 20 }, (_, i) => lanternCafe({ "@id": `#c${i}`, name: i === 0 ? "Lantern Cafe" : `Cafe ${i}`, url: `https://reviews.example/biz/${i}` }));
    expect(read([{ "@type": "ItemList", itemListElement: near }], at("https://reviews.example/search?q=coffee", "Lantern Cafe and 19 more coffee near Austin"))).toBeUndefined();
    expect(read(near, at("https://reviews.example/search?q=coffee", "Lantern Cafe and 19 more coffee near Austin"))).toBeUndefined();
  });

  test("an event's venue and a job's office in the same graph are no place of the page", () => {
    const venue = lanternCafe({ "@id": "#venue", url: EVENT_PAGE, name: "Lantern Night" });
    expect(read(graph(lanternNight({ location: { "@id": "#venue" } }), venue), eventPage)?.type).toBe("event");
    const posting = { "@type": "JobPosting", title: "Lantern Night", hiringOrganization: { "@id": "#venue" }, jobLocation: { "@id": "#venue" }, url: EVENT_PAGE };
    expect(read(graph(posting, venue), eventPage)?.type).toBe("job");
  });

  test("a place the page names as its main entity counts though another node names it as its container, as a hotel's bar does", () => {
    const hotel = at("https://lodge.example/harbor", "Affordable rooms on the harbor | Harbor Lodge", ["Affordable rooms on the harbor"]);
    const site = graph(
      { "@type": "Hotel", "@id": `${hotel.address}#hotel`, url: hotel.address, name: "Harbor Lodge", parentOrganization: { "@id": "https://lodge.example/#chain" } },
      { "@type": "WebPage", "@id": `${hotel.address}#webpage`, url: hotel.address, mainEntity: { "@id": `${hotel.address}#hotel` } },
      { "@type": "LodgingBusiness", "@id": "https://lodge.example/#chain", url: "https://lodge.example/", name: "Harbor Lodges" },
      { "@type": "BarOrPub", "@id": `${hotel.address}#bar`, url: `${hotel.address}/bar`, name: "Harbor Bar", containedInPlace: { "@id": `${hotel.address}#hotel` } },
    );
    expect(read(site, hotel)).toMatchObject({ type: "place", kind: "hotel" });
    expect(read(site.map((root) => ({ ...root, "@graph": (root["@graph"] as Record<string, unknown>[]).filter((node) => node["@type"] !== "WebPage") })), hotel)).toBeUndefined();
  });

  test("Open Graph alone gives a place where the page is open, with a business's own contact properties and no email", () => {
    const meta: PageMeta = { article: false, ogType: "restaurant.restaurant", url: CAFE, contact: { street: "100 Lantern St", locality: "Austin", region: "TX", postalCode: "78701", country: "United States", phone: "+1 512 555 0134" }, cuisine: "Coffee", priceRating: "2" };
    expect(metaEntity(meta, CAFE)).toEqual({ type: "place", kind: "restaurant", street: "100 Lantern St", locality: "Austin", region: "TX", postalCode: "78701", country: "United States", phone: "+1 512 555 0134", cuisines: ["Coffee"], priceRange: "$$" });
    expect(metaEntity({ ...meta, url: `${CAFE}other` }, CAFE)).toBeUndefined();
    expect(metaEntity({ ...meta, contact: { country: "US" } }, CAFE)).toBeUndefined();
    expect(metaEntity({ ...meta, ogType: "article" }, CAFE)).toBeUndefined();
    const data = read([lanternCafe({ telephone: undefined, address: undefined })], cafePage) as EntityDetails;
    expect(withEntityMeta(data, { ...meta, ogType: "business.business" }, CAFE)).toMatchObject({ kind: "cafe", street: "100 Lantern St", phone: "+1 512 555 0134" });
  });

  test("a recipe on a restaurant's site stays a recipe; a place outranks an article only the meta elements give", () => {
    const recipe = { "@type": "Recipe", name: "Lantern Cafe", recipeIngredient: ["1 cup flour"], mainEntityOfPage: CAFE };
    expect(schemaDetails([recipe, lanternCafe({ mainEntityOfPage: CAFE })], cafePage)?.type).toBe("recipe");
    expect(mediaOutranks(prepareDetails({ type: "place", kind: "cafe" }) as EntityDetails, { type: "article" } as BookmarkDetails, { og: true, open: true })).toBe(true);
  });
});

const APP = "https://apps.example/app/lantern-notes/id123";
const appPage = at(APP, "Lantern Notes on the App Shelf", ["Lantern Notes"]);
const lanternNotes = (fields: Record<string, unknown> = {}) => ({
  "@type": "SoftwareApplication",
  name: "Lantern Notes",
  url: APP,
  operatingSystem: "iOS 17.0 or later, iPadOS",
  applicationCategory: "ProductivityApplication",
  author: { "@type": "Organization", name: "Tidepool Labs", url: "https://tidepool.example" },
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  aggregateRating: { "@type": "AggregateRating", ratingValue: 4.7, ratingCount: 1200 },
  softwareVersion: "3.2",
  datePublished: "2026-10-01",
  contentRating: "4+",
  description: "Notes that glow.",
  ...fields,
});

describe("an app from structured data", () => {
  test("reads an app store's page: developer, platforms, category, free price, rating, version, date, content rating", () => {
    expect(read([lanternNotes()], appPage)).toEqual({ type: "app", kind: "app", developer: "Tidepool Labs", platforms: ["iOS 17.0 or later", "iPadOS"], category: "Productivity", price: 0, currency: "USD", rating: { value: 4.7, best: 5, count: 1200 }, version: "3.2", released: "2026-10-01", contentRating: "4+", description: "Notes that glow." });
  });

  test("a video game or a game category is a game, with its platforms and genres", () => {
    expect(read([lanternNotes({ "@type": "VideoGame", gamePlatform: ["PC", "Nintendo Switch"], genre: ["Puzzle", "Cozy"], operatingSystem: undefined, applicationCategory: undefined, publisher: { "@type": "Organization", name: "Harbor Interactive" } })], appPage)).toMatchObject({ kind: "game", platforms: ["PC", "Nintendo Switch"], genres: ["Puzzle", "Cozy"], publisher: "Harbor Interactive" });
    expect(read([lanternNotes({ applicationCategory: "GameApplication" })], appPage)).toMatchObject({ kind: "game", category: "Game" });
    expect(read([lanternNotes({ applicationCategory: "SocialNetworkingApplication" })], appPage)).toMatchObject({ category: "Social networking" });
    expect(read([lanternNotes({ applicationCategory: "https://tracker.example/cat/1" })], appPage)).not.toHaveProperty("category");
  });

  test("an app with offers is an app; one that is also a product, or a product page beside it, reads as the product; a repository stays a repository", () => {
    const both = [lanternNotes({ "@type": ["SoftwareApplication", "Product"] })];
    expect(read(both, appPage)).toBeUndefined();
    expect(schemaDetails(both, appPage)?.type).toBe("product");
    const boxed = { "@type": "Product", name: "Lantern Notes (boxed)", offers: { "@type": "Offer", price: "49.00", priceCurrency: "USD" } };
    expect(schemaDetails([boxed, lanternNotes({ mainEntityOfPage: APP })], appPage)?.type).toBe("product");
    const repo = at("https://code.example/tidepool/lantern-notes", "tidepool/lantern-notes", ["lantern-notes"]);
    const source = { "@type": "SoftwareSourceCode", name: "lantern-notes", codeRepository: repo.address };
    expect(schemaDetails([source, lanternNotes({ name: "lantern-notes", mainEntityOfPage: repo.address })], repo)?.type).toBe("repository");
  });

  test("the app every page of its marketing site carries counts only on the page its address names, never on a docs page", () => {
    const home = "https://lanternnotes.example/";
    const site = lanternNotes({ url: home });
    expect(read([site], at(home, "Lantern Notes - Notes that glow", ["Notes that glow"]))?.type).toBe("app");
    expect(read([site, { "@type": "TechArticle", headline: "Sync your notes", mainEntityOfPage: `${home}docs/sync` }], at(`${home}docs/sync`, "Sync your notes | Lantern Notes", ["Sync your notes"]))).toBeUndefined();
    expect(read([{ "@type": "BlogPosting", headline: "Lantern Notes 3.2", about: lanternNotes({ url: `${home}blog/3-2` }) }], at(`${home}blog/3-2`, "Lantern Notes 3.2", ["Lantern Notes"]))).toBeUndefined();
  });

  test("an app store chart gives nothing", () => {
    const chart = Array.from({ length: 50 }, (_, i) => lanternNotes({ name: `App ${i}`, url: `https://apps.example/app/${i}` }));
    expect(read([{ "@type": "ItemList", itemListElement: chart }], at("https://apps.example/charts/top-free", "Top free apps"))).toBeUndefined();
    expect(read(chart, at("https://apps.example/charts/top-free", "App 3 and more"))).toBeUndefined();
  });
});

const JOB = "https://jobs.example/lantern-labs/jobs/4512";
const jobPage = at(JOB, "Job Application for Lantern Engineer at Lantern Labs", ["Lantern Engineer"]);
const lanternJob = (fields: Record<string, unknown> = {}) => ({
  "@type": "JobPosting",
  title: "Lantern Engineer",
  url: JOB,
  datePosted: "2026-11-30T09:00:00Z",
  validThrough: "2027-01-15T23:59:00-06:00",
  employmentType: ["FULL_TIME", "CONTRACTOR"],
  hiringOrganization: { "@type": "Organization", name: "Lantern Labs", sameAs: "https://lanternlabs.example", logo: "https://lanternlabs.example/logo.png" },
  jobLocation: [{ "@type": "Place", address: { "@type": "PostalAddress", streetAddress: "100 Lantern St", addressLocality: "Austin", addressRegion: "TX", postalCode: "78701", addressCountry: "US" } }],
  baseSalary: { "@type": "MonetaryAmount", currency: "USD", value: { "@type": "QuantitativeValue", minValue: 120000, maxValue: 160000, unitText: "YEAR" } },
  applicationContact: { "@type": "ContactPoint", name: "Ana Recruiter", email: "ana@lanternlabs.example", telephone: "+1 512 555 0177" },
  description: "&lt;p&gt;Build lanterns.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Glass&lt;/li&gt;&lt;li&gt;Wicks&lt;/li&gt;&lt;/ul&gt;",
  identifier: { "@type": "PropertyValue", name: "Lantern Labs", value: "4512" },
  ...fields,
});

describe("a job from structured data", () => {
  test("reads a posting: employer, city without street, employment, salary, dates, description; no recruiter contact", () => {
    const found = read([lanternJob()], jobPage);
    expect(found).toEqual({ type: "job", organization: "Lantern Labs", locations: [{ locality: "Austin", region: "TX", country: "US" }], employment: ["full-time", "contract"], salary: { min: 120_000, max: 160_000, currency: "USD", unit: "year" }, posted: "2026-11-30", validThrough: "2027-01-15T23:59-06:00", description: "Build lanterns.\n\nGlass\n\nWicks" });
    expect(JSON.stringify(found)).not.toMatch(/Ana|@|555|Lantern St/);
  });

  test("a remote job says so with the areas it takes applicants from; a person hiring keeps only a name", () => {
    expect(read([lanternJob({ jobLocation: undefined, jobLocationType: "TELECOMMUTE", applicantLocationRequirements: [{ "@type": "Country", name: "United States" }, "Canada"] })], jobPage)).toMatchObject({ remote: true, remoteAreas: ["United States", "Canada"] });
    expect(read([lanternJob({ hiringOrganization: { "@type": "Person", name: "Ana Okafor", email: "ana@example.org", telephone: "+1 512 555 0101" } })], jobPage)).toMatchObject({ organization: "Ana Okafor" });
  });

  test("a salary as one number, as a plain number with the posting's currency, and garbage", () => {
    const pay = (baseSalary: unknown, more: Record<string, unknown> = {}) => (read([lanternJob({ baseSalary, ...more })], jobPage) as JobDetails).salary;
    expect(pay({ "@type": "MonetaryAmount", currency: "EUR", value: { "@type": "QuantitativeValue", value: 30, unitText: "HOUR" } })).toEqual({ min: 30, max: 30, currency: "EUR", unit: "hour" });
    expect(pay(55000, { salaryCurrency: "GBP" })).toEqual({ min: 55000, max: 55000, currency: "GBP" });
    for (const bad of [{ value: { minValue: 160000, maxValue: 120000 } }, { value: { minValue: -5 } }, { value: "competitive" }, "DOE", { value: { minValue: "1e999" } }]) expect(pay(bad), JSON.stringify(bad)).toBeUndefined();
  });

  test("a posting that names no address counts as the page's, as job boards write them, only where it is the one such posting and the page is open", () => {
    const bare = lanternJob({ url: undefined });
    expect(entity([bare], jobPage)).toMatchObject({ details: { type: "job", organization: "Lantern Labs" }, og: true });
    expect(read([bare, lanternJob({ url: undefined, title: "Lantern Engineer II" })], jobPage)).toBeUndefined();
    expect(read([lanternJob({ url: "https://jobs.example/lantern-labs/jobs/9" })], jobPage)).toBeUndefined();
    expect(schemaDetails([{ "@type": "NewsArticle", headline: "Lantern Engineer", mainEntityOfPage: JOB, author: { "@type": "Person", name: "Ines Okafor" } }, bare], jobPage)?.type).toBe("article");
  });

  test("a news story about a company hiring, a board's list, and an employer's page give no job", () => {
    const news = at("https://news.example/lantern-labs-hiring", "Lantern Engineer roles open at Lantern Labs", ["Lantern Engineer"]);
    expect(read(graph({ "@type": "NewsArticle", headline: "Lantern Labs is hiring", about: { "@id": "#job" } }, lanternJob({ "@id": "#job", url: news.address })), news)).toBeUndefined();
    const board = Array.from({ length: 30 }, (_, i) => lanternJob({ title: i === 0 ? "Lantern Engineer" : `Role ${i}`, url: `https://jobs.example/lantern-labs/jobs/${i}` }));
    expect(read(board, at("https://jobs.example/lantern-labs", "Lantern Engineer and 29 more at Lantern Labs", ["Lantern Engineer"]))).toBeUndefined();
    expect(read([{ "@type": "Organization", name: "Lantern Labs", address: { "@type": "PostalAddress", streetAddress: "100 Lantern St", addressLocality: "Austin" }, url: "https://jobs.example/lantern-labs" }], at("https://jobs.example/lantern-labs", "Lantern Labs"))).toBeUndefined();
  });
});

describe("garbage geo and markup", () => {
  test("coordinates are never stored, whatever they hold", () => {
    for (const geo of [{ latitude: 999, longitude: "x" }, { latitude: 30.26, longitude: -97.74 }, "30.26,-97.74"]) expect(JSON.stringify(read([lanternCafe({ geo })], cafePage))).not.toMatch(/latitude|longitude|30\.26/);
  });

  test("markup, direction, and invisible characters leave names and addresses", () => {
    const found = read([lanternCafe({ name: "Lantern Cafe", address: { "@type": "PostalAddress", streetAddress: "<b>100</b> Lan\u202Etern\u200B St", addressLocality: "Aus\u2066tin" }, servesCuisine: ["Cof\u200Bfee", "<i>Tea</i>"] })], cafePage) as PlaceDetails;
    expect(found.street).toBe("100 Lantern St");
    expect(found.locality).toBe("Austin");
    expect(found.cuisines).toEqual(["Coffee", "Tea"]);
  });
});

describe("a site's business or app is the place or app of its own page only", () => {
  const POST = `${CAFE}blog/new-spring-menu/`;
  const post = at(POST, "Our new spring menu – Lantern Cafe", ["Our new spring menu"]);
  const posting = { "@type": "BlogPosting", headline: "Our new spring menu", mainEntityOfPage: POST, author: { "@type": "Person", name: "Mara Chef" } };

  test("a business whose own address is another page is no place, whatever its mainEntityOfPage or the page's mainEntity says; the post stays an article", () => {
    for (const claim of [POST, { "@id": `${POST}#webpage` }]) {
      const site = graph(lanternCafe({ mainEntityOfPage: claim }), { "@type": "WebPage", "@id": `${POST}#webpage`, url: POST, about: { "@id": `${CAFE}#business` } }, posting);
      expect(read(site, post), JSON.stringify(claim)).toBeUndefined();
      expect(schemaDetails(site, post)?.type).toBe("article");
      expect(read(site.map((root) => ({ ...root, "@graph": root["@graph"].slice(0, 2) })), post)).toBeUndefined();
    }
    expect(read(graph(lanternCafe(), { "@type": "WebPage", "@id": `${POST}#webpage`, url: POST, mainEntity: { "@id": `${CAFE}#business` } }), post)).toBeUndefined();
    expect(read([lanternCafe({ url: undefined, "@id": CAFE, mainEntityOfPage: POST })], post)).toBeUndefined();
  });

  test("a business that names no page of its own counts only on the site's root", () => {
    const main = (address: string) => [{ "@type": "WebPage", url: address, mainEntity: lanternCafe({ url: undefined, "@id": undefined }) }];
    expect(read(main(CAFE), cafePage)).toMatchObject({ type: "place", kind: "cafe" });
    expect(read(main(POST), post)).toBeUndefined();
  });

  test("a listing site's page for one business reads as the place when the business's own address is that page", () => {
    const LISTING = "https://harborguide.example/biz/lantern-cafe-austin";
    const listing = at(LISTING, "Lantern Cafe - Austin, TX - Harbor Guide", ["Lantern Cafe"]);
    expect(read([lanternCafe({ "@id": undefined, url: LISTING })], listing)).toMatchObject({ type: "place", kind: "cafe", street: "100 Lantern St" });
    expect(read([lanternCafe({ "@id": undefined })], listing)).toBeUndefined();
  });

  test("a place only its own address declares ties by the whole title, its first part, or a main heading, never a later part; a declared place ties as any work does", () => {
    const later = at(CAFE, "Coffee and pastries in Austin | Lantern Cafe");
    expect(read([lanternCafe()], later)).toBeUndefined();
    expect(read([lanternCafe()], at(CAFE, "Lantern Cafe"))?.type).toBe("place");
    expect(read([lanternCafe()], at(CAFE, "Lantern Cafe – Coffee and pastries in Austin"))?.type).toBe("place");
    expect(read([lanternCafe()], { ...later, titles: [later.title ?? "", "Lantern Cafe"] })?.type).toBe("place");
    expect(read([{ "@type": "WebPage", url: CAFE, mainEntity: lanternCafe() }], later)?.type).toBe("place");
  });

  test("an article the data declares as the page's own outranks a place or an app the data declares there too", () => {
    const home = at(CAFE, "Lantern Cafe", ["Lantern Cafe"]);
    const article = { "@type": "Article", headline: "Lantern Cafe", mainEntityOfPage: CAFE, author: { "@type": "Person", name: "Mara Chef" } };
    expect(schemaDetails([article, lanternCafe({ mainEntityOfPage: CAFE })], home)?.type).toBe("article");
    expect(schemaDetails([{ "@type": "WebPage", url: CAFE, mainEntity: [article, lanternCafe()] }], home)?.type).toBe("article");
    expect(schemaDetails([{ ...article, "@type": "NewsArticle", mainEntityOfPage: APP }, lanternNotes({ mainEntityOfPage: APP })], appPage)?.type).toBe("article");
    expect(schemaDetails([{ ...article, "@type": "BlogPosting", headline: "Lantern Notes", mainEntityOfPage: APP }, lanternNotes({ url: undefined, mainEntityOfPage: APP })], appPage)?.type).toBe("article");
    expect(schemaDetails([{ ...article, mainEntityOfPage: EVENT_PAGE }, lanternNight({ mainEntityOfPage: EVENT_PAGE })], eventPage)?.type).toBe("event");
  });

  test("an app whose own address is another page is no app; one that names no address stays as it was", () => {
    const BLOG = "https://lanternnotes.example/blog/release-3";
    const blog = at(BLOG, "Lantern Notes 3 – Lantern Notes", ["Lantern Notes 3"]);
    expect(read([lanternNotes({ url: "https://lanternnotes.example/", mainEntityOfPage: BLOG })], blog)).toBeUndefined();
    expect(read([lanternNotes({ url: undefined, mainEntityOfPage: APP })], appPage)?.type).toBe("app");
    expect(read([{ "@type": "WebPage", url: APP, mainEntity: lanternNotes({ url: undefined }) }], appPage)?.type).toBe("app");
  });
});

describe("Open Graph alone gives a place only on the site's root page", () => {
  const meta: PageMeta = { article: false, ogType: "business.business", url: CAFE, contact: { street: "100 Lantern St", locality: "Austin", phone: "+1 512 555 0134" } };

  test("og:type on every page of a site makes only its home page a place", () => {
    expect(metaEntity(meta, CAFE)).toMatchObject({ type: "place", kind: "other", street: "100 Lantern St" });
    for (const path of ["contact/", "about/", "menu/", "privacy/", "nope/", "blog/new-spring-menu/"]) {
      expect(metaEntity({ ...meta, url: `${CAFE}${path}` }, `${CAFE}${path}`), path).toBeUndefined();
      expect(metaEntity({ ...meta, ogType: "place", url: `${CAFE}${path}` }, `${CAFE}${path}`), path).toBeUndefined();
    }
  });

  test("its name, og:title or else og:site_name, ties to the whole title or its first part; a page that names none ties by its root alone", () => {
    const page = { title: "Lantern Cafe | Coffee and pastries in Austin" };
    expect(metaEntity({ ...meta, title: "Lantern Cafe" }, CAFE, page)?.type).toBe("place");
    expect(metaEntity({ ...meta, siteName: "Lantern Cafe" }, CAFE, page)?.type).toBe("place");
    expect(metaEntity({ ...meta, title: "Lantern Cafe | Coffee and pastries in Austin" }, CAFE, page)?.type).toBe("place");
    expect(metaEntity({ ...meta, title: "Coffee and pastries in Austin" }, CAFE, page)).toBeUndefined();
    expect(metaEntity({ ...meta, title: "Harbor Guide" }, CAFE, page)).toBeUndefined();
    expect(metaEntity(meta, CAFE, page)?.type).toBe("place");
  });

  test("an event, an app, or a job only og:type declares ties to the page as one the data declares does", () => {
    const bare = lanternNight({ url: undefined });
    expect(read([bare], { ...eventPage, ogType: "event", ogUrl: EVENT_PAGE })?.type).toBe("event");
    expect(read([{ ...bare, name: "Harbor Lights Gala" }], { ...eventPage, ogType: "event", ogUrl: EVENT_PAGE })).toBeUndefined();
  });
});

describe("a venue's name is kept only for a public venue", () => {
  const venue = (location: unknown) => (read([lanternNight({ location })], eventPage) as EventDetails).venue;
  const address = { "@type": "PostalAddress", streetAddress: "12 Oak St", addressLocality: "Austin" };

  test("a venue by its type, or a place with its own address, keeps its name; a plain place, an address, a home, a lodging, or an online place keeps only its city", () => {
    for (const type of ["MusicVenue", "EventVenue", "CivicStructure", "PerformingArtsTheater", "StadiumOrArena", "Hotel", "BarOrPub", "Library", "Museum", "Park", ["Place", "LocalBusiness"]]) expect(venue({ "@type": type, name: "The Lamp Room", address }), JSON.stringify(type)).toBe("The Lamp Room");
    expect(venue({ "@type": "Place", name: "The Lamp Room", url: "https://lamproom.example/" })).toBe("The Lamp Room");
    expect(venue({ "@type": "Place", name: "The Lamp Room", sameAs: ["https://lamproom.example/"] })).toBe("The Lamp Room");
    for (const type of ["Place", "PostalAddress", "Residence", "SingleFamilyResidence", "Accommodation", "Apartment", "VirtualLocation", ["House", "LocalBusiness"]]) {
      const found = read([lanternNight({ location: { "@type": type, name: "The Lamp Room", address, addressLocality: "Austin" } })], eventPage) as EventDetails;
      expect(found.venue, JSON.stringify(type)).toBeUndefined();
      if (type !== "VirtualLocation") expect(found.locality, JSON.stringify(type)).toBe("Austin");
    }
    expect(venue({ "@type": "Person", name: "Sam Doe", address: "12 Oak St" })).toBeUndefined();
    expect(venue("12 Oak St, Austin")).toBeUndefined();
  });

  const PRIVATE = ["Sam's house", "Sam’s apartment", "Private residence", "My place", "Our house", "TBA", "TBD", "To be announced", "Venue TBA", "Location to be confirmed", "Secret location", "Oak Street Backyard (DM for address)", "Address shared after RSVP", "Apt 4B, 12 Oak St", "12 Oak St", "Unit 3, Harbor Lofts", "sam@example.com", "Call 512-555-0177 for address", "Text 5125550177", "https://lamproom.example/rsvp"];

  test("a venue name that holds an email, a phone number, a street address, a private place, or a placeholder goes, at read", () => {
    for (const name of PRIVATE) expect(venue({ "@type": "MusicVenue", name, address }), name).toBeUndefined();
    for (const name of ["The Lamp Room", "Harbor’s Place", "Joe's Place", "Studio 54", "Pier 39 Hall", "The 1975 Room"]) expect(venue({ "@type": "MusicVenue", name, address }), name).toBe(name);
  });

  test("the same names go on import, and the event keeps the rest", () => {
    for (const name of PRIVATE) expect(prepareDetails({ type: "event", start: "2026-12-12", venue: name, locality: "Austin" }), name).toEqual({ type: "event", start: "2026-12-12", locality: "Austin" });
    expect(prepareDetails({ type: "event", start: "2026-12-12", venue: "Harbor’s Place" })).toEqual({ type: "event", start: "2026-12-12", venue: "Harbor’s Place" });
  });
});

describe("terms and price ranges hold no contact details", () => {
  test("cuisines, genres, platforms, categories, and remote areas drop a term with an email, an address, or a phone number, at read and on import", () => {
    const junk = ["info@lanterncafe.example", "https://evil.example", "512 555 0177", "call 5125550177"];
    expect((read([lanternCafe({ servesCuisine: ["Coffee", ...junk] })], cafePage) as PlaceDetails).cuisines).toEqual(["Coffee"]);
    expect((read([lanternCafe({ servesCuisine: `Coffee, ${junk.join(", ")}` })], cafePage) as PlaceDetails).cuisines).toEqual(["Coffee"]);
    expect(read([lanternNotes({ "@type": "VideoGame", operatingSystem: undefined, gamePlatform: ["PC", ...junk], genre: ["Puzzle", ...junk] })], appPage)).toMatchObject({ platforms: ["PC"], genres: ["Puzzle"] });
    expect(read([lanternJob({ jobLocation: undefined, jobLocationType: "TELECOMMUTE", applicantLocationRequirements: ["Canada", ...junk] })], jobPage)).toMatchObject({ remoteAreas: ["Canada"] });
    expect(prepareDetails({ type: "place", kind: "cafe", cuisines: ["Coffee", ...junk] })).toEqual({ type: "place", kind: "cafe", cuisines: ["Coffee"] });
    expect(prepareDetails({ type: "app", kind: "game", platforms: ["PC", ...junk], genres: ["Puzzle", ...junk], category: "hi@apps.example" })).toEqual({ type: "app", kind: "game", platforms: ["PC"], genres: ["Puzzle"] });
    expect(prepareDetails({ type: "job", remote: true, remoteAreas: ["Canada", ...junk] })).toEqual({ type: "job", remote: true, remoteAreas: ["Canada"] });
    expect(prepareDetails({ type: "app", kind: "app", platforms: ["Windows 10", "iOS 17.0 or later"] })).toMatchObject({ platforms: ["Windows 10", "iOS 17.0 or later"] });
  });

  test("a price range keeps only short price-like text", () => {
    const range = (priceRange: unknown) => (prepareDetails({ type: "place", kind: "cafe", priceRange }) as PlaceDetails).priceRange;
    for (const kept of ["$", "$$$", "€€", "USD 10-20", "$10–$20", "£15 - £30", "¥1,000~¥2,000", "20+ EUR"]) expect(range(kept), kept).toBe(kept);
    for (const dropped of ["call 555-0177", "info@lanterncafe.example", "Reasonable", "<b>$$</b>", "$10 - $20 per person, drinks extra", "https://lanterncafe.example/menu"]) expect(range(dropped), dropped).toBeUndefined();
    expect((read([lanternCafe({ priceRange: "call 555-0177" })], cafePage) as PlaceDetails).priceRange).toBeUndefined();
  });
});

describe("opening hours at midnight and on holidays", () => {
  const hours = (fields: Record<string, unknown>) => (read([lanternCafe({ openingHoursSpecification: undefined, ...fields })], cafePage) as PlaceDetails).hours;
  const spec = (dayOfWeek: unknown, opens: string, closes: string, more: Record<string, unknown> = {}) => ({ "@type": "OpeningHoursSpecification", dayOfWeek, opens, closes, ...more });

  test("00:00 to 00:00 reads as closed; 00:00 to 23:59 or 24:00 reads as open all day", () => {
    expect(hours({ openingHours: "Mo 00:00-00:00; Tu 09:00-17:00" })).toEqual([{ day: 2, opens: "09:00", closes: "17:00" }]);
    expect(hours({ openingHours: "Mo-Su 00:00-24:00" })).toEqual([1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, opens: "00:00", closes: "24:00" })));
    expect(hours({ openingHoursSpecification: [spec("Sunday", "00:00", "00:00"), spec("Monday", "00:00", "23:59"), spec("Tuesday", "00:00:00", "24:00:00"), spec("Wednesday", "09:00", "17:00")] })).toEqual([
      { day: 1, opens: "00:00", closes: "24:00" },
      { day: 2, opens: "00:00", closes: "24:00" },
      { day: 3, opens: "09:00", closes: "17:00" },
    ]);
  });

  test("a PublicHolidays entry without dates drops only itself", () => {
    expect(hours({ openingHoursSpecification: [spec("Monday", "09:00", "17:00"), spec("PublicHolidays", "00:00", "00:00"), spec("https://schema.org/PublicHolidays", "10:00", "14:00")] })).toEqual([{ day: 1, opens: "09:00", closes: "17:00" }]);
  });
});

describe("a remote job location and phone numbers", () => {
  test("a job location of Remote sets the remote flag instead of a city, at read and on import", () => {
    expect(read([lanternJob({ jobLocation: "Remote" })], jobPage)).toMatchObject({ remote: true });
    expect(read([lanternJob({ jobLocation: "Remote" })], jobPage)).not.toHaveProperty("locations");
    const mixed = read([lanternJob({ jobLocation: [lanternJob().jobLocation[0], { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: "Remote, US" } }] })], jobPage) as JobDetails;
    expect(mixed).toMatchObject({ remote: true, locations: [{ locality: "Austin", region: "TX", country: "US" }] });
    expect(prepareDetails({ type: "job", locations: [{ locality: "Anywhere" }, { locality: "Austin" }] })).toEqual({ type: "job", locations: [{ locality: "Austin" }], remote: true });
  });

  test("a phone number holds 7 to 15 digits", () => {
    expect(parsePhone("555-0177")).toBe("555-0177");
    expect(parsePhone("+44 (0)20 7946 0018")).toBe("+44 (0)20 7946 0018");
    for (const bad of ["()()()12345", "12345", "----12345", "+1 512 555 0177 0000 0", "1234567890123456"]) expect(parsePhone(bad), bad).toBeUndefined();
  });
});
