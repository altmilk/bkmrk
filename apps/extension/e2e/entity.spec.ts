import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { clipboardReader, dryRun, exportAndImport, save, storedDetails, storedText } from "./typed-details.ts";

const LUMA = "https://luma.com/k3x9q2wd";
const LUMA_TITLE = "Tide Pool Reading Series, Vol. 4 · Luma";
const EVENTBRITE = "https://www.eventbrite.com/e/harbor-arts-winter-showcase-tickets-1987654321098";
const HOTEL = "https://gullwinghotels.example/gullwing-wharf";
const RESTAURANT = "https://tidepantry.example/";
const RESTAURANT_TITLE = "Tide Pantry | Soups and Bread in Austin";
const MSSTORE = "https://apps.microsoft.com/detail/9nlant3rn0tw?hl=en-US&gl=US";
const MSSTORE_TITLE = "Tidewriter - Notes and Outlines - Free download and install on Windows | Microsoft Store";
const APP_HOME = "https://tidewriter.example/";
const ASHBY = "https://jobs.ashbyhq.com/lanternlabs/7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ASHBY_TITLE = "Platform Engineer - Remote @ Lantern Labs";
const LEVER = "https://jobs.lever.co/lanternlabs/5f0c2a1e-1b2c-4d3e-8f90-1234567890ab";

const WHEN = "Sat, Dec 12, 2026, 8:00 PM – 11:00 PM UTC−6";

async function eventPane(manager: Page) {
  await manager.getByRole("row", { name: /Tide Pool Reading Series/ }).click();
  return manager.getByRole("region", { name: "Bookmark" }).getByRole("region", { name: "Event" });
}

test.describe("in a time zone with another offset than the event's", () => {
  test.use({ timezone: "Europe/Paris" });

  test("a saved event is an event in the popup, the list, search, the card, the pane with the viewer's time, the reader, Copy, a rule, and an export that imports back", async ({ context, extensionPage, openManager, openPopup, pageServer, postServer, userDataDir, withStore }) => {
    const address = postServer.serve(LUMA, "details/event-luma.html");
    await save(context, openPopup, address, "Event · Sat, Dec 12, 2026, 8:00 PM UTC−6 · Austin");
    await save(context, openPopup, postServer.serve(EVENTBRITE, "details/event-eventbrite.html"), "Event · Sat, Dec 12, 2026, 7:30 PM UTC−6 · Austin");
    await save(context, openPopup, postServer.serve("https://lanternconf.example/", "details/event-conference.html"), /^Event/);
    await save(context, openPopup, postServer.serve("https://www.eventbrite.com/d/tx--austin/music/", "details/event-listing.html"), /^Event/);

    await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(2);
    const rows = await storedDetails(extensionPage);
    const row = rows.find((stored) => stored.details["organizer"] === "Tide Pool Press");
    const { priceReadAt, ...details } = row?.details ?? {};
    expect(typeof priceReadAt).toBe("number");
    expect(details).toEqual({
      type: "event",
      start: "2026-12-12T20:00-06:00",
      end: "2026-12-12T23:00-06:00",
      locality: "Austin",
      region: "Texas",
      country: "US",
      attendance: "offline",
      status: "scheduled",
      organizer: "Tide Pool Press",
      price: { min: 10, currency: "USD" },
      description: "The last reading of the year! Five writers, one microphone, and cocoa after.\nDoors at 7:30.",
    });
    expect(rows.find((stored) => stored.details["organizer"] === "Harbor Arts Collective")?.details).not.toHaveProperty("venue");
    await expect.poll(async () => ((await storedText(withStore, address)) ?? "").split("Five writers, one microphone").length - 1).toBe(1);

    const manager = await openManager();
    const listed = manager.getByRole("row", { name: /Tide Pool Reading Series/ });
    // Once its year has passed, the date shows the year and leaves no room for the place.
    await expect(listed.locator(".detail")).toHaveText(/^Dec 12( · Austin|, 2026)$/);
    await expect(listed.locator(".detail")).toHaveAttribute("title", "Event · Sat, Dec 12, 2026, 8:00 PM UTC−6 · Austin");
    expect(await listed.locator(".detail").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    const titles = manager.getByRole("row").locator(".title");
    await search.fill("type:event");
    await expect(titles).toHaveCount(2);
    for (const query of ['by:"Tide Pool Press"', "type:event lamp room"]) {
      await search.fill(query);
      await expect(titles, query).toHaveText([LUMA_TITLE]);
    }
    for (const query of ['by:"Lantern Moth"', "type:place"]) {
      await search.fill(query);
      await expect(titles, query).toHaveCount(0);
    }
    await search.fill("-type:event");
    await expect(titles).toHaveCount(2);
    await search.press("Escape");

    const event = await eventPane(manager);
    await expect(event.locator(".kind")).toHaveText("Event");
    await expect(event.locator(".byline strong")).toHaveText(WHEN);
    // Paris is an hour ahead of UTC in December, seven ahead of the event.
    await expect(event.getByText("Your time: Sun, Dec 13, 3:00 AM GMT+1", { exact: true })).toBeVisible();
    await expect(event.locator(".venue")).toHaveText("Austin, Texas · In person");
    await expect(event.getByText("Organized by Tide Pool Press", { exact: true })).toBeVisible();
    await expect(event.getByText(/^Tickets \$10\.00 · read /)).toBeVisible();
    const pane = manager.getByRole("region", { name: "Bookmark" });
    await pane.getByRole("link", { name: "Read" }).click();
    await expect(manager.locator(".reader header .meta")).toHaveText(new RegExp(`^Event · Organized by Tide Pool Press · ${WHEN} · Austin, Texas · \\d+ words · \\d+ min read$`));
    await manager.goBack();

    await manager.getByRole("button", { name: "Cards" }).click();
    const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "Tide Pool Reading Series" });
    await expect(card.locator(".facts")).toHaveText(WHEN);
    await expect(card.locator(".venue")).toHaveText("Austin, Texas · $10.00");
    await expect(card.locator(".blurb")).toHaveText(/^The last reading of the year!/);
    await manager.getByRole("button", { name: "List" }).click();

    const clipboard = await clipboardReader(context, pageServer.url("article.html"));
    await manager.bringToFront();
    await listed.click();
    await pane.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(manager.locator(".toast-text")).toHaveText(/^Copied “Tide Pool Reading Series/);
    const markdown = await clipboard();
    expect(markdown).toMatch(/\nluma\.com\n\nEvent\n\n2026-12-12 20:00–23:00 UTC−6\n\nAustin, Texas, US · In person\n\nOrganized by Tide Pool Press\n\nTickets: 10\.00 USD · price read \d{4}-\d{2}-\d{2}\n\n```text\nThe last reading of the year!/);
    expect(markdown).not.toContain("tidepool.example");

    const rule = `export default function (bookmark) {
      if (bookmark.type === "event") return { addTags: [bookmark.details.start.slice(0, 10), bookmark.details.locality] };
    }`;
    expect(await dryRun(extensionPage, rule, row?.id as string)).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["2026-12-12", "austin"] } } });

    expect(await exportAndImport(manager, extensionPage, userDataDir, withStore)).toContain('"locality":"Austin","region":"Texas"');
  });
});

test.describe("in a time zone with the event's offset", () => {
  test.use({ timezone: "America/Chicago" });

  test("an event shows its own time once, without the viewer's", async ({ context, extensionPage, openManager, openPopup, postServer }) => {
    await save(context, openPopup, postServer.serve(LUMA, "details/event-luma.html"), "Event · Sat, Dec 12, 2026, 8:00 PM UTC−6 · Austin");
    await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(1);
    const manager = await openManager();
    const event = await eventPane(manager);
    await expect(event.locator(".byline strong")).toHaveText(WHEN);
    await expect(event.getByText(/^Your time:/)).toHaveCount(0);
  });
});

test("saved places are places in the popup, the list, search, the card, the pane with their hours, the reader, Copy, a rule, and an export that imports back", async ({ context, extensionPage, openManager, openPopup, pageServer, postServer, userDataDir, withStore }) => {
  const restaurant = postServer.serve(RESTAURANT, "details/place-restaurant.html");
  await save(context, openPopup, restaurant, "Restaurant · Austin, TX");
  await save(context, openPopup, postServer.serve(HOTEL, "details/place-hotel.html"), "Hotel · Austin, TX");
  await save(context, openPopup, postServer.serve("https://harboreats.example/2026/11/tide-pantry-review/", "details/place-review.html"), /^(Restaurant|Place)/);
  await save(context, openPopup, postServer.serve("https://harborguide.example/austin/noodles", "details/place-listing.html"), /^(Restaurant|Place)/);

  await expect.poll(async () => (await storedDetails(extensionPage)).map((stored) => stored.details["type"]).sort()).toEqual(["article", "place", "place"]);
  const rows = await storedDetails(extensionPage);
  const row = rows.find((stored) => stored.details["kind"] === "restaurant");
  const { ratingReadAt, ...details } = row?.details ?? {};
  expect(typeof ratingReadAt).toBe("number");
  expect(details).toEqual({
    type: "place",
    kind: "restaurant",
    street: "12 Harbor Row",
    locality: "Austin",
    region: "TX",
    postalCode: "78702",
    country: "US",
    phone: "(512) 555-0177",
    hours: [1, 2, 3, 4, 5].map((day) => ({ day, opens: "11:00", closes: "21:00" })).concat([6, 7].map((day) => ({ day, opens: "09:00", closes: "15:00" }))),
    cuisines: ["Soup", "Bakery"],
    priceRange: "$$",
    rating: { value: 4.6, best: 5, count: 212 },
  });
  expect(JSON.stringify(rows.map((stored) => stored.details))).not.toMatch(/@|Mara|30\.26/u);
  await expect.poll(async () => (await storedText(withStore, restaurant)) ?? "").toContain("Soup, bread, and a long table by the harbor.");

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /Tide Pantry \|/ });
  await expect(listed.locator(".detail")).toHaveText("Restaurant · Austin");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Restaurant · Austin, TX");
  expect(await listed.locator(".detail").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  await search.fill("type:place");
  await expect(titles).toHaveCount(2);
  for (const query of ["rating:>4", "type:place soup"]) {
    await search.fill(query);
    await expect(titles, query).toHaveText([RESTAURANT_TITLE]);
  }
  await search.fill("type:event");
  await expect(titles).toHaveCount(0);
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const place = pane.getByRole("region", { name: "Place" });
  await expect(place.locator(".kind")).toHaveText("Restaurant");
  await expect(place.locator(".byline")).toHaveText(["12 Harbor Row", "Austin, TX 78702, US"]);
  await expect(place.locator(".venue")).toHaveText("(512) 555-0177");
  await expect(place.locator(".topics")).toHaveText("Soup, Bakery · $$");
  await expect(place.getByText(/^★ 4\.6 of 5 · 212 ratings · read /)).toBeVisible();
  await expect(place.locator("table.hours tr")).toHaveText(["Mon–Fri11:00 AM–9:00 PM", "Sat–Sun9:00 AM–3:00 PM"]);
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Restaurant · 12 Harbor Row · Austin, TX · \(512\) 555-0177 · \d+ words · \d+ min read$/);
  await manager.goBack();

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "Tide Pantry |" });
  await expect(card.locator(".facts")).toHaveText("Restaurant · Austin, TX");
  await expect(card.locator(".venue")).toHaveText("Soup, Bakery · $$ · ★ 4.6 of 5");
  await expect(card.locator(".blurb")).toHaveText("12 Harbor Row");
  await manager.getByRole("button", { name: "List" }).click();

  const clipboard = await clipboardReader(context, pageServer.url("article.html"));
  await manager.bringToFront();
  await listed.click();
  await pane.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “Tide Pantry/);
  const markdown = await clipboard();
  expect(markdown).toContain("\ntidepantry.example\n\nRestaurant\n\n12 Harbor Row, Austin, TX 78702, US\n\nPhone: \\(512\\) 555-0177\n\nCuisines: Soup, Bakery · Price range: \\$\\$\n\nHours: Mon–Fri 11:00–21:00; Sat–Sun 09:00–15:00\n\n");
  expect(markdown).not.toContain("Rated ");

  const rule = `export default function (bookmark) {
    if (bookmark.type === "place" && bookmark.details.kind === "restaurant") return { addTags: [bookmark.details.locality, bookmark.details.hours.length + " openings"] };
  }`;
  expect(await dryRun(extensionPage, rule, row?.id as string)).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["7 openings", "austin"] } } });

  expect(await exportAndImport(manager, extensionPage, userDataDir, withStore)).toContain('"street":"12 Harbor Row"');
});

test("saved apps are apps in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({ context, extensionPage, openManager, openPopup, pageServer, postServer, userDataDir, withStore }) => {
  const store = postServer.serve(MSSTORE, "details/app-msstore.html");
  await save(context, openPopup, store, "App · Lantern Labs · Windows 10 · Free");
  await save(context, openPopup, postServer.serve(APP_HOME, "details/app-home.html"), "App · Lantern Labs · Mac · Free");
  await save(context, openPopup, postServer.serve("https://tidewriter.example/docs/getting-started", "details/app-docs.html"), /^App/);
  await save(context, openPopup, postServer.serve("https://apps.microsoft.com/collections/top-free-productivity?hl=en-US&gl=US", "details/app-chart.html"), /^App/);

  await expect.poll(async () => (await storedDetails(extensionPage)).map((stored) => stored.details["type"]).sort()).toEqual(["app", "app", "article"]);
  const rows = await storedDetails(extensionPage);
  const row = rows.find((stored) => stored.details["rating"] !== undefined);
  const { priceReadAt, ratingReadAt, ...details } = row?.details ?? {};
  expect([typeof priceReadAt, typeof ratingReadAt]).toEqual(["number", "number"]);
  const description = "Write notes that fold into outlines. Tidewriter keeps every note on your device and syncs only when you ask.\n\nFold any heading, drag sections to reorder them, and export to Markdown.";
  expect(details).toEqual({ type: "app", kind: "app", developer: "Lantern Labs", platforms: ["Windows 10"], category: "Productivity", price: 0, rating: { value: 4.4, best: 5, count: 1834 }, description });
  await expect.poll(async () => (await storedText(withStore, store)) ?? "").toMatch(/^Write notes that fold into outlines\. Tidewriter keeps every note on your device and syncs only when you ask\.\n/);
  expect(await storedText(withStore, store)).toContain("Tidewriter - Notes and Outlines");

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /Tidewriter - Notes and Outlines/ });
  await expect(listed.locator(".detail")).toHaveText("Windows 10 · Free");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "App · Lantern Labs · Windows 10 · Free");
  expect(await listed.locator(".detail").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:app", 'by:"Lantern Labs"']) {
    await search.fill(query);
    await expect(titles, query).toHaveCount(2);
  }
  for (const query of ["rating:>4", "type:app reorder"]) {
    await search.fill(query);
    await expect(titles, query).toHaveText([MSSTORE_TITLE]);
  }
  await search.fill("type:game");
  await expect(manager.getByRole("list", { name: "Problems with the search" })).toHaveText(/^type: expects article, .*, app, or job\. Ignored for now\.$/);
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const app = pane.getByRole("region", { name: "App or game" });
  await expect(app.locator(".kind")).toHaveText("App · Productivity");
  await expect(app.locator(".byline")).toHaveText("By Lantern Labs");
  await expect(app.locator(".venue")).toHaveText("Free");
  await expect(app.locator(".topics")).toHaveText("Windows 10");
  await expect(app.getByText(/^★ 4\.4 of 5 · 1,834 ratings · read /)).toBeVisible();
  await expect(app.getByText(/^Price read /)).toBeVisible();
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^App · By Lantern Labs · Windows 10 · Free · \d+ words · \d+ min read$/);
  await manager.goBack();

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "Tidewriter - Notes and Outlines" });
  await expect(card.locator(".brand")).toHaveText("Lantern Labs");
  await expect(card.locator(".facts")).toHaveText("Productivity · Windows 10");
  await expect(card.locator(".venue")).toHaveText("Free · ★ 4.4 of 5");
  await expect(card.locator(".blurb")).toHaveText(/^Write notes that fold into outlines\./);
  await manager.getByRole("button", { name: "List" }).click();

  const clipboard = await clipboardReader(context, pageServer.url("article.html"));
  await manager.bringToFront();
  await listed.click();
  await pane.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “Tidewriter/);
  const markdown = await clipboard();
  expect(markdown).toMatch(/\napps\.microsoft\.com\n\nApp · Productivity\n\nBy Lantern Labs\n\nWindows 10 · free · price read \d{4}-\d{2}-\d{2}\n\n```text\nWrite notes that fold into outlines\./);
  expect(markdown).not.toContain("Rated ");

  const rule = `export default function (bookmark) {
    if (bookmark.type === "app") return { addTags: [bookmark.details.developer, bookmark.details.platforms[0]] };
  }`;
  expect(await dryRun(extensionPage, rule, row?.id as string)).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["lantern labs", "windows 10"] } } });

  expect(await exportAndImport(manager, extensionPage, userDataDir, withStore)).toContain('"developer":"Lantern Labs"');
});

test("saved job postings are jobs in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({ context, extensionPage, openManager, openPopup, pageServer, postServer, userDataDir, withStore }) => {
  const ashby = postServer.serve(ASHBY, "details/job-ashby.html");
  await save(context, openPopup, ashby, "Job · Lantern Labs · Remote or Austin, Texas");
  await save(context, openPopup, postServer.serve(LEVER, "details/job-lever.html"), "Job · Lantern Labs · London, United Kingdom");
  await save(context, openPopup, postServer.serve("https://job-boards.greenhouse.io/lanternlabs/jobs/4567890123", "details/job-greenhouse.html"), /^Job/);
  await save(context, openPopup, postServer.serve("https://harborbusiness.example/2026/12/lantern-labs-hiring/", "details/job-news.html"), /^Job/);

  await expect.poll(async () => (await storedDetails(extensionPage)).map((stored) => stored.details["type"]).sort()).toEqual(["article", "job", "job"]);
  const rows = await storedDetails(extensionPage);
  const row = rows.find((stored) => stored.details["salary"] !== undefined);
  const { salaryReadAt, ...details } = row?.details ?? {};
  expect(typeof salaryReadAt).toBe("number");
  expect(details).toEqual({
    type: "job",
    organization: "Lantern Labs",
    locations: [{ locality: "Austin", region: "Texas", country: "United States" }],
    remote: true,
    remoteAreas: ["United States"],
    employment: ["full-time"],
    salary: { min: 150000, max: 210000, currency: "USD", unit: "year" },
    posted: "2026-11-15",
    validThrough: "2027-01-31T23:59-05:00",
    description: "About the team\n\nThe platform team keeps Lantern Labs' alerting running for every customer. You will own the queues that carry alerts, and the tools that tell us when they slow down.\n\nCompensation\n\n$150K – $210K",
  });
  // The read times come from the clock, which can show 555, so the check reads only what came from the page.
  expect(JSON.stringify(rows.map((stored) => stored.details), (key, value: unknown) => (key.endsWith("ReadAt") ? undefined : value))).not.toMatch(/@|Dana|555/u);
  await expect.poll(async () => (await storedText(withStore, ashby)) ?? "").toContain("You will own the queues that carry alerts");

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /Platform Engineer - Remote/ });
  await expect(listed.locator(".detail")).toHaveText("Lantern Labs");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Job · Lantern Labs · Remote or Austin, Texas");
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:job", 'by:"Lantern Labs"']) {
    await search.fill(query);
    await expect(titles, query).toHaveCount(2);
  }
  await search.fill("type:job queues");
  await expect(titles).toHaveText([ASHBY_TITLE]);
  await search.fill("-type:job");
  await expect(titles).toHaveCount(2);
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const job = pane.getByRole("region", { name: "Job" });
  await expect(job.locator(".kind")).toHaveText("Job");
  await expect(job.locator(".byline")).toHaveText("Lantern Labs");
  await expect(job.locator(".venue")).toHaveText("Full-time");
  await expect(job.locator(".topics")).toHaveText(["Remote · United States", "Austin, Texas"]);
  await expect(job.getByText(/^\$150,000–\$210,000 a year · read /)).toBeVisible();
  await expect(job.getByText("Posted Nov 15, 2026 · Closes Sun, Jan 31, 2027", { exact: true })).toBeVisible();
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Job · Lantern Labs · Remote or Austin, Texas · Full-time · \$150,000–\$210,000 a year · \d+ words · \d+ min read$/);
  await manager.goBack();

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "Platform Engineer - Remote" });
  await expect(card.locator(".brand")).toHaveText("Lantern Labs");
  await expect(card.locator(".facts")).toHaveText("Remote or Austin, Texas · Full-time");
  await expect(card.locator(".venue")).toHaveText("$150,000–$210,000 a year");
  await manager.getByRole("button", { name: "List" }).click();

  const clipboard = await clipboardReader(context, pageServer.url("article.html"));
  await manager.bringToFront();
  await listed.click();
  await pane.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “Platform Engineer/);
  const markdown = await clipboard();
  expect(markdown).toMatch(/\njobs\.ashbyhq\.com\n\nJob · Lantern Labs\n\nAustin, Texas, United States; remote \(United States\)\n\nFull-time · 150,000\.00 USD to 210,000\.00 USD per year · pay read \d{4}-\d{2}-\d{2}\n\nposted 2026-11-15 · closes 2027-01-31 23:59 UTC−5\n\n```text\nAbout the team/);
  expect(markdown).not.toMatch(/Dana|lanternlabs\.example/u);

  const rule = `export default function (bookmark) {
    if (bookmark.type === "job" && bookmark.details.remote) return { addTags: ["remote", bookmark.details.salary.unit] };
  }`;
  expect(await dryRun(extensionPage, rule, row?.id as string)).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["remote", "year"] } } });

  expect(await exportAndImport(manager, extensionPage, userDataDir, withStore)).toContain('"organization":"Lantern Labs"');
});
