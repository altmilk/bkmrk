import { expect, test } from "./fixtures.ts";
import { clipboardReader, dryRun, exportAndImport, save, storedDetails, storedText } from "./typed-details.ts";

const GOODREADS = "https://www.goodreads.com/book/show/91234567-the-salt-lantern";
const BOOK_TITLE = "The Salt Lantern (Tidewater, #1) by Mara Quillon | Goodreads";
const LETTERBOXD = "https://letterboxd.com/film/tidewater-lights/";
const EPISODE = "https://www.themoviedb.org/tv/240117-harbor-watch/season/2/episode/5";
const SERIES = "https://www.themoviedb.org/tv/240117-harbor-watch";
const PODCAST = "https://nightshift.example/podcast/the-lighthouse-keepers-two-nights-on-the-last-manned-light/";
const PODCAST_TITLE = "The Lighthouse Keepers: Two Nights on the Last Manned Light - Night Shift";
const SHOW = "https://nightshift.example/";
const SHOW_TITLE = "Night Shift · A podcast about people who work while you sleep";
const ALBUM = "https://lanternmoth.bandcamp.com/album/harbor-lights";
const TRACK = "https://lanternmoth.bandcamp.com/track/bellbuoy";

test("a saved book is a book in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({ context, extensionPage, openManager, openPopup, pageServer, postServer, userDataDir, withStore }) => {
  const address = postServer.serve(GOODREADS, "details/book-goodreads.html");
  await save(context, openPopup, address, "Book · Mara Quillon");
  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(1);
  const [row] = await storedDetails(extensionPage);
  const { ratingReadAt, ...details } = row?.details ?? {};
  expect(typeof ratingReadAt).toBe("number");
  expect(details).toEqual({ type: "book", authors: ["Mara Quillon"], isbn: "9781555550127", pages: 412, format: "Hardcover", rating: { value: 4.12, best: 5, count: 18234 } });
  await expect.poll(async () => (await storedText(withStore, address)) ?? "").toContain("A lighthouse keeper’s daughter finds a lantern that burns on seawater");
  expect(await storedText(withStore, address)).toContain("the lantern keeps asking for more salt.");

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /The Salt Lantern/ });
  await expect(listed.locator(".detail")).toHaveText("Mara Quillon");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Book · Mara Quillon");
  expect(await listed.locator(".detail").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:book", "type:Book", 'by:"Mara Quillon"', 'by:"Quillon, Mara"', "rating:>4", "type:book salt"]) {
    await search.fill(query);
    await expect(titles, query).toHaveText([BOOK_TITLE]);
  }
  for (const query of ["-type:book", "rating:>4.5", "type:movie", "by:quillon"]) {
    await search.fill(query);
    await expect(titles, query).toHaveCount(0);
  }
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const book = pane.getByRole("region", { name: "Book" });
  await expect(book.locator(".kind")).toHaveText("Book");
  await expect(book.locator(".byline")).toHaveText("By Mara Quillon");
  await expect(book.locator(".venue")).toHaveText("Hardcover");
  await expect(book.locator(".ids")).toHaveText("412 pages · ISBN 9781555550127");
  await expect(book.getByText(/^★ 4\.1 of 5 · 18,234 ratings · read /)).toBeVisible();
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Book · By Mara Quillon · \d+ words · \d+ min read$/);
  await manager.goBack();

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "The Salt Lantern" });
  await expect(card.locator(".facts")).toHaveText("Mara Quillon");
  await expect(card.locator(".venue")).toHaveText("Book · Hardcover · ★ 4.1 of 5");
  await manager.getByRole("button", { name: "List" }).click();

  const clipboard = await clipboardReader(context, pageServer.url("article.html"));
  await manager.bringToFront();
  await manager.getByRole("row", { name: /The Salt Lantern/ }).click();
  const copy = pane.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “The Salt Lantern/);
  const markdown = await clipboard();
  expect(markdown).toContain("\ngoodreads.com\n\nBook\n\nBy Mara Quillon\n\nHardcover\n\nISBN `9781555550127` · 412 pages\n\n");
  expect(markdown).not.toContain("Rated ");
  expect(markdown.slice(markdown.indexOf("Page text:"))).toContain("the lantern keeps asking for more salt.");
  await manager.bringToFront();
  await copy.click({ modifiers: ["Shift"] });
  const preview = manager.getByRole("region", { name: "Markdown" });
  await preview.getByRole("checkbox", { name: "Counts" }).check();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  expect(await clipboard()).toMatch(/\n\nRated 4\.12 of 5 · 18,234 ratings · read \d{4}-\d{2}-\d{2}\n\n/);

  const rule = `export default function (bookmark) {
    if (bookmark.type === "book" && bookmark.details.pages > 400) return { addTags: [bookmark.details.isbn, bookmark.details.authors[0]] };
  }`;
  expect(await dryRun(extensionPage, rule, row?.id as string)).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["9781555550127", "mara quillon"] } } });

  expect(await exportAndImport(manager, extensionPage, userDataDir, withStore)).toContain('"isbn":"9781555550127"');
});

test("a review of a book, a retailer's and a publisher's pages, and an author's page store no book", async ({ context, extensionPage, openPopup, postServer }) => {
  for (const [address, file] of [
    ["https://ledger.example/books/2025/03/salt-lantern-review", "details/book-review.html"],
    ["https://bookshop.org/p/books/the-salt-lantern-mara-quillon/5a1b2c3d4e5f6071?ean=9781555550127", "details/book-retailer.html"],
    ["https://www.goodreads.com/author/show/5551234.Mara_Quillon", "details/book-author.html"],
  ] as const) {
    await save(context, openPopup, postServer.serve(address, file), /^Book/);
  }
  await expect.poll(async () => (await storedDetails(extensionPage)).map((row) => row.details["type"]).sort()).toEqual(["article", "product"]);
});

test("saved movies and episodes are movies in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({ context, extensionPage, openManager, openPopup, pageServer, postServer, userDataDir, withStore }) => {
  const film = postServer.serve(LETTERBOXD, "details/movie-letterboxd.html");
  await save(context, openPopup, film, "Movie · 2024 · 1 hr 58 min");
  const episode = postServer.serve(EPISODE, "details/movie-tmdb-episode.html");
  await save(context, openPopup, episode, "Episode · Harbor Watch · S2 E5");
  await save(context, openPopup, postServer.serve(SERIES, "details/movie-tmdb-series.html"), "TV series · 2024");
  await save(context, openPopup, postServer.serve("https://www.netflix.com/title/81990012", "details/movie-netflix.html"), /^(Movie|TV series|Episode)/);
  await save(context, openPopup, postServer.serve("https://www.themoviedb.org/tv/240117-harbor-watch/season/2", "details/movie-season.html"), /^(Movie|TV series|Episode)/);

  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(3);
  const rows = await storedDetails(extensionPage);
  const filmRow = rows.find((row) => row.details["kind"] === "movie");
  const episodeRow = rows.find((row) => row.details["kind"] === "episode");
  expect(filmRow?.details).toMatchObject({ type: "movie", kind: "movie", directors: ["Anouk Delacroix-Fenn"], date: "2024-09-12", runtime: 118, genres: ["Drama", "Romance"], rating: { value: 4.1, best: 5, count: 38211 } });
  expect(filmRow?.details["cast"]).toHaveLength(20);
  const { ratingReadAt, ...episodeDetails } = episodeRow?.details ?? {};
  expect(typeof ratingReadAt).toBe("number");
  expect(episodeDetails).toEqual({
    type: "movie",
    kind: "episode",
    series: "Harbor Watch",
    season: 2,
    episode: 5,
    date: "2025-10-19",
    runtime: 52,
    description: "The ferry runs one last trip before the ice closes the channel, and Nell has to choose who stays behind.",
    rating: { value: 8.4, best: 10, count: 96 },
  });
  const synopsis = "learning the names of the people he carried for thirty years.";
  await expect.poll(async () => ((await storedText(withStore, film)) ?? "").split(synopsis).length - 1).toBe(1);
  await expect.poll(async () => ((await storedText(withStore, episode)) ?? "").split("Nell has to choose who stays behind.").length - 1).toBe(1);

  const manager = await openManager();
  const filmRowListed = manager.getByRole("row", { name: /Tidewater Lights \(2024\)/ });
  const episodeListed = manager.getByRole("row", { name: /S2E5 - The Long Crossing/ });
  await expect(filmRowListed.locator(".detail")).toHaveText("2024 · 1h 58m");
  await expect(filmRowListed.locator(".detail")).toHaveAttribute("title", "Movie · 2024 · 1 hr 58 min");
  await expect(episodeListed.locator(".detail")).toHaveText("S2 E5");
  for (const listed of [filmRowListed, episodeListed]) expect(await listed.locator(".detail").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:movie", "type:film", "type:tv"]) {
    await search.fill(query);
    await expect(titles, query).toHaveCount(3);
  }
  for (const [query, title] of [
    ['by:"Anouk Delacroix-Fenn"', /Tidewater Lights/],
    ["type:movie ferry captain", /Tidewater Lights/],
    ["rating:>4.1", /S2E5/],
  ] as const) {
    await search.fill(query);
    await expect(titles, query).toHaveText([title]);
  }
  for (const query of ['by:"Calder Fenn"', "-type:movie", "type:book"]) {
    await search.fill(query);
    await expect(titles, query).toHaveCount(0);
  }
  await search.press("Escape");

  await filmRowListed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const movie = pane.getByRole("region", { name: "Movie or TV" });
  await expect(movie.locator(".kind")).toHaveText("Movie");
  await expect(movie.locator(".byline")).toHaveText("Directed by Anouk Delacroix-Fenn");
  await expect(movie.locator(".venue")).toHaveText("Sep 12, 2024 · 1 hr 58 min");
  await expect(movie.locator(".topics").last()).toHaveText("Drama · Romance");
  const cast = movie.locator(".authors");
  await expect(cast).toHaveText("With Odile Brackwater, Teodor Lusk, Wendeline Marsh, Calder Fenn, Sabine Oyelaran, Hollis Pruett, and 14 more");
  await movie.getByRole("button", { name: "and 14 more" }).click();
  await expect(cast).toContainText("Priya Castellane, Oswin Larkspur");
  await expect(cast).toBeFocused();
  await expect(movie.getByText(/^★ 4\.1 of 5 · 38,211 ratings · read /)).toBeVisible();
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Movie · Directed by Anouk Delacroix-Fenn · Sep 12, 2024 · 1 hr 58 min · \d+ words · \d+ min read$/);
  await manager.goBack();
  await episodeListed.click();
  await expect(movie.locator(".kind")).toHaveText("Episode");
  await expect(movie.locator(".byline")).toHaveText("Harbor Watch · S2 E5");
  await expect(movie.locator(".venue")).toHaveText("Oct 19, 2025 · 52 min");

  await manager.getByRole("button", { name: "Cards" }).click();
  const filmCard = manager.locator(".viewport.cards [role=row]").filter({ hasText: "Tidewater Lights (2024)" });
  await expect(filmCard.locator(".facts")).toHaveText("Anouk Delacroix-Fenn");
  await expect(filmCard.locator(".venue")).toHaveText("Movie · 2024 · 1 hr 58 min · ★ 4.1 of 5");
  const episodeCard = manager.locator(".viewport.cards [role=row]").filter({ hasText: "The Long Crossing" });
  await expect(episodeCard.locator(".brand")).toHaveText("Harbor Watch");
  await expect(episodeCard.locator(".venue")).toHaveText("Episode · S2 E5 · 52 min · ★ 8.4 of 10");
  await expect(episodeCard.locator(".blurb")).toHaveText(/^The ferry runs one last trip/);
  await manager.getByRole("button", { name: "List" }).click();

  const clipboard = await clipboardReader(context, pageServer.url("article.html"));
  await manager.bringToFront();
  await filmRowListed.click();
  await pane.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “.*Tidewater Lights/);
  const markdown = await clipboard();
  expect(markdown).toContain("\n\nMovie\n\nDirected by Anouk Delacroix-Fenn\n\nreleased 2024-09-12 · 1 hr 58 min\n\nCast: Odile Brackwater, Teodor Lusk, ");
  expect(markdown).toContain("Oswin Larkspur\n\nGenres: Drama, Romance\n\n```text\nA ferry captain");
  expect(markdown).not.toContain("Rated ");

  const rule = `export default function (bookmark) {
    if (bookmark.type === "movie" && bookmark.details.kind === "episode") return { addTags: ["s" + bookmark.details.season + "e" + bookmark.details.episode, bookmark.details.runtime + "min"] };
  }`;
  expect(await dryRun(extensionPage, rule, episodeRow?.id as string)).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["52min", "s2e5"] } } });
  expect(await dryRun(extensionPage, rule, filmRow?.id as string)).toMatchObject({ status: "ran", result: { ok: true } });

  expect(await exportAndImport(manager, extensionPage, userDataDir, withStore)).toContain('"series":"Harbor Watch"');
});

test("a saved podcast episode and show are podcasts in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({ context, extensionPage, openManager, openPopup, pageServer, postServer, userDataDir, withStore }) => {
  const address = postServer.serve(PODCAST, "details/podcast-wordpress.html");
  await save(context, openPopup, address, "Podcast · Night Shift");
  await save(context, openPopup, postServer.serve(SHOW, "details/podcast-show.html"), "Podcast show · Ada Loom");
  await save(context, openPopup, postServer.serve("https://rss.com/podcasts/small-hours/3112408/", "details/podcast-rsscom.html"), /^Podcast/);

  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(2);
  const rows = await storedDetails(extensionPage);
  const description = "We spend two nights with the last keepers on the coast, and learn what a fog signal sounds like from inside. […]";
  const episodeRow = rows.find((row) => row.details["kind"] === "episode");
  expect(episodeRow?.details).toEqual({ type: "podcast", kind: "episode", show: "Night Shift", date: "2026-09-11", description });
  expect(rows.find((row) => row.details["kind"] === "show")?.details).toEqual({ type: "podcast", kind: "show", hosts: ["Ada Loom"], description: "Stories from people who work while you sleep: keepers, bakers, nurses, and the last bus driver." });
  await expect.poll(async () => (await storedText(withStore, address)) ?? "").toMatch(/^The Lighthouse Keepers: Two Nights on the Last Manned Light\n/);
  const text = (await storedText(withStore, address)) ?? "";
  expect(text).not.toContain("We spend two nights");
  expect(text).toContain("Her relief, Osric Tamm, arrived in the spring and is still learning which stair creaks.");
  expect(text).toContain("Thanks to the coastal trust for the archive recordings.");

  const manager = await openManager();
  const episodeListed = manager.getByRole("row", { name: /The Lighthouse Keepers/ });
  const showListed = manager.getByRole("row", { name: /A podcast about people/ });
  await expect(episodeListed.locator(".detail")).toHaveText("Night Shift");
  await expect(episodeListed.locator(".detail")).toHaveAttribute("title", "Podcast · Night Shift");
  await expect(showListed.locator(".detail")).toHaveText("Ada Loom");
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  await search.fill("type:podcast");
  await expect(titles).toHaveText([SHOW_TITLE, PODCAST_TITLE]);
  for (const [query, title] of [
    ['by:"Ada Loom"', SHOW_TITLE],
    ["type:podcast fog signal", PODCAST_TITLE],
  ] as const) {
    await search.fill(query);
    await expect(titles, query).toHaveText([title]);
  }
  await search.fill("-type:podcast");
  await expect(titles).toHaveText(["Episode 12: The Weather Diaries | Small Hours"]);
  await search.fill("type:music");
  await expect(titles).toHaveCount(0);
  await search.press("Escape");

  await episodeListed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const podcast = pane.getByRole("region", { name: "Podcast" });
  await expect(podcast.locator(".kind")).toHaveText("Podcast");
  await expect(podcast.locator(".byline")).toHaveText("Night Shift");
  await expect(podcast.locator(".venue")).toHaveText("Sep 11, 2026");
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Podcast · Night Shift · Sep 11, 2026 · \d+ words · \d+ min read$/);
  await manager.goBack();
  await showListed.click();
  await expect(podcast.locator(".kind")).toHaveText("Podcast show");
  await expect(podcast.locator(".byline")).toHaveText("Hosted by Ada Loom");

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "The Lighthouse Keepers" });
  await expect(card.locator(".brand")).toHaveText("Night Shift");
  await expect(card.locator(".venue")).toHaveText("Podcast · 2026");
  await expect(card.locator(".blurb")).toHaveText(description);
  await manager.getByRole("button", { name: "List" }).click();

  const clipboard = await clipboardReader(context, pageServer.url("article.html"));
  await manager.bringToFront();
  await episodeListed.click();
  await pane.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “The Lighthouse Keepers/);
  const markdown = await clipboard();
  expect(markdown).toContain("\nnightshift.example\n\nPodcast · Night Shift\n\npublished 2026-09-11\n\n```");
  expect(markdown).toContain("what a fog signal sounds like from inside. […]\n```");
  expect(markdown.slice(markdown.indexOf("Page text:"))).toContain("Page text:\n\n```text\nThe Lighthouse Keepers: Two Nights on the Last Manned Light\n");

  const rule = `export default function (bookmark) {
    if (bookmark.type === "podcast") return { addTags: [bookmark.details.kind, bookmark.details.show ?? bookmark.details.hosts[0]] };
  }`;
  expect(await dryRun(extensionPage, rule, episodeRow?.id as string)).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["episode", "night shift"] } } });

  expect(await exportAndImport(manager, extensionPage, userDataDir, withStore)).toContain('"show":"Night Shift"');
});

test("a saved album and track are music in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({ context, extensionPage, openManager, openPopup, pageServer, postServer, userDataDir, withStore }) => {
  const album = postServer.serve(ALBUM, "details/music-bandcamp-album.html");
  await save(context, openPopup, album, "Album · Lantern Moth · 2025");
  await save(context, openPopup, postServer.serve(TRACK, "details/music-bandcamp-track.html"), "Track · Lantern Moth · Harbor Lights");
  await save(context, openPopup, postServer.serve("https://charts.example/ambient/weekly", "details/music-chart.html"), /^(Album|Track)/);
  await save(context, openPopup, postServer.serve("https://www.discogs.com/release/30011223-Lantern-Moth-Harbor-Lights", "details/music-discogs.html"), /^(Album|Track)/);

  await expect.poll(async () => (await storedDetails(extensionPage)).map((row) => row.details["type"]).sort()).toEqual(["music", "music", "product"]);
  const rows = await storedDetails(extensionPage);
  const albumRow = rows.find((row) => row.details["kind"] === "album");
  const tracks = ["Low Tide Static", "Gull Choir", "Bellbuoy", "Saltglass", "The Long Crossing", "Fog Signal", "Night Ferry", "Harbor Lights (Reprise)", "Kelp Forest", "Breakwater", "Driftwood Radio", "Last Boat Home"];
  expect(albumRow?.details).toEqual({ type: "music", kind: "album", artists: ["Lantern Moth"], date: "2025-02-14", trackCount: 12, tracks });
  expect(rows.find((row) => row.details["kind"] === "track")?.details).toEqual({ type: "music", kind: "track", artists: ["Lantern Moth"], album: "Harbor Lights", date: "2025-02-14", duration: 245 });
  await expect.poll(async () => (await storedText(withStore, album)) ?? "").toContain("Twelve pieces built from a winter of recordings on the ferry dock");

  const manager = await openManager();
  const albumListed = manager.getByRole("row", { name: /Harbor Lights \| Lantern Moth/ });
  const trackListed = manager.getByRole("row", { name: /Bellbuoy \| Lantern Moth/ });
  await expect(albumListed.locator(".detail")).toHaveText("Lantern Moth");
  await expect(albumListed.locator(".detail")).toHaveAttribute("title", "Album · Lantern Moth · 2025");
  await expect(trackListed.locator(".detail")).toHaveAttribute("title", "Track · Lantern Moth · Harbor Lights");
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:music", 'by:"Lantern Moth"']) {
    await search.fill(query);
    await expect(titles, query).toHaveText(["Bellbuoy | Lantern Moth", "Harbor Lights | Lantern Moth"]);
  }
  await search.fill("-type:music -type:product");
  await expect(titles).toHaveText(["Top Ambient Tracks This Week - Tidepool Charts"]);
  await search.fill("type:album");
  await expect(manager.getByRole("list", { name: "Problems with the search" })).toHaveText(/^type: expects article, .*, or job\. Ignored for now\.$/);
  await search.press("Escape");

  await albumListed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const music = pane.getByRole("region", { name: "Music" });
  await expect(music.locator(".kind")).toHaveText("Album");
  await expect(music.locator(".byline")).toHaveText("By Lantern Moth");
  await expect(music.locator(".venue")).toHaveText("Feb 14, 2025 · 12 tracks");
  await expect(music.locator(".tracks li")).toHaveText(tracks.slice(0, 6));
  await music.getByRole("button", { name: "Show all 12" }).click();
  await expect(music.locator(".tracks li")).toHaveText(tracks);
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Album · By Lantern Moth · Feb 14, 2025 · \d+ words · \d+ min read$/);
  await manager.goBack();
  await trackListed.click();
  await expect(music.locator(".kind")).toHaveText("Track");
  await expect(music.locator(".byline").first()).toHaveText("From Harbor Lights");
  await expect(music.locator(".venue")).toHaveText("Feb 14, 2025 · 4:05");

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "Harbor Lights | Lantern Moth" });
  await expect(card.locator(".facts")).toHaveText("Lantern Moth");
  await expect(card.locator(".venue")).toHaveText("Album · 2025 · 12 tracks");
  await expect(card.locator(".lines li")).toHaveText(["Low Tide Static", "Gull Choir", "Bellbuoy", "9 more"]);
  await manager.getByRole("button", { name: "List" }).click();

  const clipboard = await clipboardReader(context, pageServer.url("article.html"));
  await manager.bringToFront();
  await albumListed.click();
  await pane.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “Harbor Lights/);
  const markdown = await clipboard();
  expect(markdown).toContain("\nlanternmoth.bandcamp.com\n\nAlbum\n\nBy Lantern Moth\n\nreleased 2025-02-14 · 12 tracks\n\n1. Low Tide Static\n2. Gull Choir\n3. Bellbuoy\n");
  expect(markdown).toContain("\n12. Last Boat Home\n");

  const rule = `export default function (bookmark) {
    if (bookmark.type === "music" && bookmark.details.kind === "album") return { addTags: [bookmark.details.artists[0], bookmark.details.tracks.length + " tracks"] };
  }`;
  expect(await dryRun(extensionPage, rule, albumRow?.id as string)).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["12 tracks", "lantern moth"] } } });

  expect(await exportAndImport(manager, extensionPage, userDataDir, withStore)).toContain('"tracks":["Low Tide Static"');
});
