import { DETAILS_LIMITS, DETAILS_MAX_LENGTH, prepareDetails, type BookmarkDetails } from "@bkmrk/core";
import { countWords, detailsPageText, PAPER_TEXT_WORDS, preparePageText } from "@bkmrk/core/page-text";
import { ReadBudget } from "@bkmrk/core/schema-details";
import { TestClock } from "@bkmrk/core/test-helpers";
import { afterEach, describe, expect, test } from "vitest";
import { DETAILS_BUDGET_MS, readDetails } from "./page-details.ts";
import { LIMITS, readPage } from "./page-reader.ts";
import { repositoryHint } from "./repository-hints.ts";
import SNAPSHOT_JSON from "./fixture-reads.json";
import { normalizeAddress } from "@bkmrk/core/address";
import { captureReader } from "./capture-read.ts";
import type { PageCapture, PageDetailsCapture } from "./protocol.ts";
import { load, read, unload, unloadNewest } from "./page-details-testing.ts";

const FIXTURES = import.meta.glob<string>("../e2e/pages/details/*.html", { query: "?raw", import: "default", eager: true });

/** What the capture script read from each page (`fixture-reads.json`'s `about`). */
const SNAPSHOT: { pages: Partial<Record<string, { length: number; sha256: string; type: string | null }>>; real: Record<string, { address: string; length: number; sha256: string; type: string | null }> } = SNAPSHOT_JSON;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

afterEach(unload);

function fixture(name: string): string {
  const html = FIXTURES[`../e2e/pages/details/${name}.html`];
  if (html === undefined) throw new Error(`no fixture ${name}`);
  return html;
}

const page = (name: string, address?: string) => read(fixture(name), address);

const POSTS = import.meta.glob<string>("../e2e/pages/posts/*/*.html", { query: "?raw", import: "default", eager: true });
const EXPECTED = import.meta.glob<Record<string, { address?: string }>>("../e2e/pages/posts/*/expected.json", { import: "default", eager: true });

function post(site: string, name: string): string {
  const html = POSTS[`../e2e/pages/posts/${site}/${name}.html`];
  if (html === undefined) throw new Error(`no fixture ${site}/${name}`);
  return html;
}

const expectations = (site: string) => EXPECTED[`../e2e/pages/posts/${site}/expected.json`] ?? {};

async function captured(html: string, address: string): Promise<{ text: string; details: BookmarkDetails | undefined }> {
  const reader = captureReader(await load(html), () => address);
  const expected = normalizeAddress(address);
  if (expected === undefined) throw new Error(`${address} doesn't normalize`);
  const text = (reader(expected, "text", undefined) as PageCapture | null)?.text ?? "";
  return { text, details: (reader(expected, "details", undefined) as PageDetailsCapture | null)?.details as BookmarkDetails | undefined };
}

describe("recipes", () => {
  test("JSON-LD with steps, an author object, durations, nutrition, and a rating", async () => {
    expect(await page("recipe-jsonld")).toEqual({
      type: "recipe",
      name: "Weeknight Dal",
      description: "Red lentils simmered with turmeric, finished with a garlic tadka.",
      authors: ["Priya Rao"],
      yield: "4 servings",
      prep: { minutes: 10 },
      cook: { minutes: 35 },
      total: { minutes: 45 },
      ingredients: ["1 cup red lentils", "3 cups water", "½ tsp turmeric", "2 cloves garlic, sliced", "1 tbsp ghee", "salt to taste"],
      steps: ["Rinse the lentils until the water runs clear.", "Simmer the lentils with the water and turmeric for 25 minutes.", "Fry the garlic in the ghee and pour it over the dal."],
      cuisine: ["Indian"],
      category: ["Dinner"],
      keywords: ["dal", "lentils", "vegetarian"],
      calories: "320 kcal",
      rating: { value: 4.8, count: 212 },
    });
  });

  test("a @graph with an author by @id and named sections, over an article on the same page", async () => {
    expect(await page("recipe-graph")).toEqual({
      type: "recipe",
      name: "Sourdough Loaf",
      authors: ["Sam Baker"],
      yield: "1 loaf",
      prep: { minutes: 30 },
      cook: { minutes: 45 },
      ingredients: ["500 g bread flour", "350 g water", "100 g active starter", "10 g salt"],
      steps: ["Mix the flour and water and rest 1 hour.", "Add the starter and salt and fold.", "Shape and proof overnight in the fridge.", "Bake covered at 250 °C for 20 minutes, then uncovered for 25."],
      sections: [
        { name: "Dough", start: 0 },
        { name: "Bake", start: 2 },
      ],
      category: ["Bread", "Baking"],
    });
  });

  test("microdata with a nested author, a time element, and a rating in meta elements", async () => {
    expect(await page("recipe-microdata")).toEqual({
      type: "recipe",
      name: "Tomato Soup",
      description: "A quick soup from a can of tomatoes.",
      authors: ["Ada Cook"],
      yield: "2",
      total: { minutes: 25 },
      ingredients: ["1 (14 oz) can tomatoes", "1 small onion, diced", "2 tbsp butter", "1/2 cup cream"],
      steps: ["Soften the onion in the butter.", "Add the tomatoes and simmer 15 minutes.", "Blend and stir in the cream."],
      rating: { value: 4.2, count: 31 },
    });
  });

  test("steps as one text, authors as strings, a numeric yield, and a time that isn't a duration", async () => {
    expect(await page("recipe-text-steps")).toEqual({
      type: "recipe",
      name: "Overnight Oats",
      authors: ["Lee Park", "Mo Chen"],
      yield: "2",
      total: { text: "About 8 hours" },
      ingredients: ["1 cup rolled oats", "1 cup milk", "1–2 tbsp maple syrup", "¼ tsp cinnamon", "a pinch of salt"],
      steps: ["Stir everything together in a jar.", "Cover and chill overnight.", "Top with fruit in the morning."],
      keywords: ["breakfast", "make-ahead"],
    });
  });

  test("a recipe as a page's mainEntity, with entities decoded, over a blog post", async () => {
    expect(await page("recipe-main-entity")).toMatchObject({
      type: "recipe",
      name: "Lemon Bars & Shortbread",
      description: 'Tart "lemon" curd on a butter crust.',
      total: { minutes: 70 },
      steps: ["Press the flour, sugar, and butter into a pan and bake 20 minutes.", "Whisk the eggs, sugar, flour, and juice; pour over the crust and bake 30 minutes."],
      cuisine: ["American"],
    });
  });

  test("RDFa", async () => {
    expect(await page("recipe-rdfa")).toEqual({
      type: "recipe",
      name: "Guacamole",
      authors: ["Rosa Diaz"],
      yield: "2 cups",
      prep: { minutes: 15 },
      ingredients: ["3 ripe avocados", "1 lime, juiced", "1/4 cup chopped cilantro", "salt"],
      steps: ["Mash the avocados with the lime juice, then fold in the cilantro and salt."],
    });
  });
});

describe("products", () => {
  test("JSON-LD with one offer, a brand, codes, and a rating", async () => {
    expect(await page("product-jsonld")).toEqual({
      type: "product",
      name: "Acme Electric Kettle 1.7 L",
      brand: "Acme",
      description: "A stainless steel kettle that boils a liter in three minutes.",
      price: { text: "49.99", amount: 49.99 },
      currency: "USD",
      availability: "in-stock",
      rating: { value: 4.6, count: 1289 },
      sku: "AK-170",
      gtin: "0614141123452",
    });
  });

  test("an aggregate offer's range", async () => {
    expect(await page("product-aggregate")).toEqual({ type: "product", name: "Linen Shirt", brand: "Fieldhouse", price: { text: "39.00", amount: 39 }, currency: "GBP", lowPrice: 39, highPrice: 59, availability: "in-stock" });
  });

  test("several offers: the cheapest in the first currency, in stock when any is", async () => {
    expect(await page("product-offers")).toEqual({ type: "product", name: "Arc Desk Lamp", brand: "Lumen", price: { text: "74.50", amount: 74.5 }, currency: "USD", lowPrice: 74.5, highPrice: 89, availability: "in-stock" });
  });

  test("microdata with a price in content and availability in a link", async () => {
    expect(await page("product-microdata")).toEqual({
      type: "product",
      name: "Trail Runner 3",
      brand: "Northpeak",
      description: "Light shoes for rocky paths.",
      price: { text: "129.00", amount: 129 },
      currency: "USD",
      availability: "preorder",
      sku: "TR3-BLK-42",
    });
  });

  test("Open Graph product tags alone", async () => {
    expect(await page("product-og")).toEqual({
      type: "product",
      name: "Ceramic Mug, Speckled",
      brand: "Kiln Goods",
      description: "A 12 oz stoneware mug.",
      price: { text: "24.00", amount: 24 },
      currency: "USD",
      availability: "in-stock",
    });
  });

  test("a price specification with a decimal comma, an MPN as the SKU, and a rating out of 10", async () => {
    expect(await page("product-price-spec")).toEqual({
      type: "product",
      name: "Barista Pro Espresso Machine",
      brand: "Caffè Uno",
      price: { text: "1.299,00", amount: 1299 },
      currency: "EUR",
      availability: "preorder",
      rating: { value: 4.55, count: 57 },
      sku: "BP-900",
      gtin: "4006381333931",
    });
  });
});

describe("articles", () => {
  test("a news article with two authors, a publisher, dates, a section, and a word count", async () => {
    expect(await page("article-jsonld")).toEqual({
      type: "article",
      headline: "City votes to add 40 miles of bike lanes",
      description: "The council approved the plan 7 to 2 after a six-hour meeting.",
      authors: ["Jane Doe", "Omar Haddad"],
      publisher: "The Daily Example",
      published: Date.UTC(2026, 10, 2, 13),
      modified: Date.UTC(2026, 10, 2, 19, 30),
      section: "Local",
      wordCount: 1450,
    });
  });

  test("a @graph's mainEntity over another post, with its author and publisher by @id", async () => {
    expect(await page("article-graph")).toEqual({ type: "article", headline: "Notes on caching", authors: ["Kim Lee"], publisher: "Example Engineering", published: Date.UTC(2026, 9, 15) });
  });

  test("og:type article on a page Readability reads as an article, and nothing when it doesn't", async () => {
    expect(await page("article-og")).toEqual({
      type: "article",
      headline: "Why rivers bend",
      description: "Meanders, erosion, and a sandbox.",
      authors: ["Ana Souza"],
      publisher: "Field Notes",
      published: Date.UTC(2026, 8, 1, 12),
    });
    const withoutArticle = fixture("article-og").replace(/<\/?article>/g, "");
    expect(await read(withoutArticle.replace(/<p>.*<\/p>/g, "<p>Short.</p>"))).toBeUndefined();
  });

  test("microdata", async () => {
    expect(await page("article-microdata")).toEqual({
      type: "article",
      headline: "How to prune roses in late winter",
      description: "Cut back to outward-facing buds before the leaves open.",
      authors: ["Grace Hill"],
      publisher: "Garden Weekly",
      published: Date.UTC(2026, 1, 10),
    });
  });

  test("gaps filled from meta author, description, site name, and the article's time element", async () => {
    expect(await page("article-meta-author")).toEqual({
      type: "article",
      headline: "Five tax changes for this year",
      description: "What changes for filers this year.",
      authors: ["Priyanka Shah"],
      publisher: "Money Desk",
      published: Date.UTC(2026, 0, 20, 9),
    });
  });

  test("a @type array and an organization as the author", async () => {
    expect(await page("article-type-array")).toEqual({ type: "article", headline: "Migrating to the new API", authors: ["Platform Team"], published: Date.UTC(2026, 5, 30), section: "Guides" });
  });
});

describe("videos", () => {
  const WATCH = "https://www.youtube.com/watch?v=Xb7Rk2Lm9Qp";
  const CUT = "Blackwater, recorded live at the Annex in Durham on October 30. Mixed by Ana Ruiz. Shot on three cameras by the Annex crew. Thanks to everyone who came out and sang along with...";

  test("a YouTube watch page joins its JSON-LD date to its microdata channel, duration, description, and views", async () => {
    expect(await page("video-youtube", WATCH)).toEqual({
      type: "video",
      channel: "Envenom",
      duration: 237,
      published: Date.UTC(2026, 10, 4, 17, 30),
      description: CUT,
      views: 48210,
    });
  });

  test("the same page at an address with a start time is still the video, and at another video's address it describes nothing", async () => {
    expect(await page("video-youtube", `${WATCH}&t=42s`)).toMatchObject({ type: "video", channel: "Envenom" });
    expect(await page("video-youtube", "https://www.youtube.com/watch?v=other")).toBeUndefined();
  });

  test("a Vimeo page with its description's line breaks", async () => {
    expect(await page("video-vimeo", "https://vimeo.com/90512367")).toEqual({
      type: "video",
      channel: "Lena Park",
      duration: 728,
      published: Date.UTC(2026, 8, 14, 12, 12, 44),
      description: "A one-take session in the old cannery, recorded the morning after the storm.\n\nMusic: Tidewater Quartet\nCamera and edit: Lena Park\n\n• Shot on one camera\n• No overdubs\n• Mixed in a single afternoon",
      views: 9312,
    });
  });

  test("a page whose one video, in a @graph, is the talk it shows", async () => {
    expect(await page("video-jsonld", "https://media.example/talks/quiet-servers")).toEqual({
      type: "video",
      channel: "Homelab Conf",
      duration: 3725,
      published: Date.UTC(2026, 5, 20),
      description: "A talk on homelabs that power down when nobody uses them.\nSlides and notes follow the talk.",
    });
  });

  test("meta elements alone describe a video when og:url covers the page", async () => {
    const html = `<head>
      <meta property="og:type" content="video.other">
      <meta property="og:url" content="https://vimeo.com/90512367">
      <meta property="og:video:url" content="https://player.vimeo.com/video/90512367">
      <meta property="og:description" content="One take in the cannery.">
      <meta property="video:duration" content="728">
      <meta property="video:release_date" content="2026-09-14">
    </head><p>Text</p>`;
    expect(await read(html, "https://vimeo.com/90512367")).toEqual({ type: "video", duration: 728, published: Date.UTC(2026, 8, 14), description: "One take in the cannery." });
    expect(await read(html, "https://vimeo.com/111")).toBeUndefined();
    expect(await read(html.replace(/<meta property="og:video:url"[^>]*>/, "").replace(/<meta property="video:duration"[^>]*>/, ""), "https://vimeo.com/90512367")).toBeUndefined();
  });

  test("a news story with an embedded video, and one more that claims the page, is an article", async () => {
    expect(await page("video-news", "https://news.example/river-plan")).toEqual({
      type: "article",
      headline: "Council approves the river plan",
      authors: ["Rita Reporter"],
      published: Date.UTC(2026, 10, 2),
    });
  });

  test("a product page with a demo video, and og:type video.other, is a product", async () => {
    expect(await page("video-product", "https://shop.example/annex-30")).toMatchObject({ type: "product", name: "Annex 30 amplifier", brand: "Annex Audio", currency: "USD" });
  });

  test("a channel's videos page describes nothing", async () => {
    expect(await page("video-channel", "https://www.youtube.com/@envenom/videos")).toBeUndefined();
  });

  describe("an embed snippet's video, with no address of its own", () => {
    const ld = (node: unknown) => `<script type="application/ld+json">${JSON.stringify(node)}</script>`;
    const promo = { "@context": "https://schema.org", "@type": "VideoObject", name: "Acme in 90 seconds", description: "Watch our demo.", uploadDate: "2025-01-01", embedUrl: "https://www.youtube.com/embed/abc" };
    const paragraph = `<p>${"The council met for six hours and heard from forty residents before the vote. ".repeat(3)}</p>`;

    test("doesn't make a landing page or an article a video", async () => {
      const nav = `<nav><a href="/">Home</a><a href="/p">Pricing</a><a href="/c">Contact</a></nav>`;
      expect(await read(`<head>${ld(promo)}</head>${nav}<h1>Acme tools</h1><div>We build hammers.</div><div>Fast shipping to forty countries.</div>`, "https://acme.example/")).toBeUndefined();
      expect(await read(`<head><meta property="og:type" content="article">${ld(promo)}</head><article><h1>Post</h1>${paragraph.repeat(4)}</article>`, "https://blog.example/post")).toBeUndefined();
    });

    test("gives way to a product, a recipe, or an article that another source describes", async () => {
      const product = `<div itemscope itemtype="https://schema.org/Product"><h1 itemprop="name">Annex 30</h1><div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="price" content="499"><meta itemprop="priceCurrency" content="USD"></div></div>`;
      expect(await read(`<head>${ld(promo)}</head>${product}`, "https://shop.example/amp")).toMatchObject({ type: "product", name: "Annex 30" });
      const recipe = `<div itemscope itemtype="https://schema.org/Recipe"><h1 itemprop="name">Soup</h1><span itemprop="recipeIngredient">1 onion</span><span itemprop="recipeIngredient">2 carrots</span><div itemprop="recipeInstructions">Boil it all.</div></div>`;
      expect(await read(`<head>${ld(promo)}</head>${recipe}`, "https://food.example/soup")).toMatchObject({ type: "recipe", name: "Soup" });
      const article = `<div itemscope itemtype="https://schema.org/NewsArticle"><h1 itemprop="headline">Story</h1><span itemprop="author" itemscope itemtype="https://schema.org/Person"><span itemprop="name">Rita</span></span></div>`;
      expect(await read(`<head>${ld(promo)}</head>${article}`, "https://news.example/story")).toEqual({ type: "article", headline: "Story", authors: ["Rita"] });
      const subject = { "@context": "https://schema.org", "@type": "Product", name: "Amp", offers: { "@type": "Offer", price: "5", priceCurrency: "USD" }, subjectOf: { "@type": "VideoObject", name: "demo", description: "d" } };
      expect(await read(`<head>${ld(subject)}</head><h1>Amp</h1>`, "https://shop.example/amp")).toMatchObject({ type: "product", name: "Amp" });
    });

    test("wins over another source's product as the page's main entity", async () => {
      const product = `<div itemscope itemtype="https://schema.org/Product"><h1 itemprop="name">Annex 30</h1></div>`;
      expect(await read(`<head>${ld({ "@context": "https://schema.org", "@type": "WebPage", mainEntity: promo })}</head>${product}`, "https://shop.example/amp")).toMatchObject({ type: "video", description: "Watch our demo." });
    });

    test("counts on a video.* page only when og:url covers the page", async () => {
      const head = `<meta property="og:type" content="video.other"><meta property="og:video" content="https://news.example/clip.mp4"><meta name="description" content="Short teaser.">`;
      expect(await read(`<head>${head}</head><h1>Clip</h1>`, "https://news.example/clip")).toBeUndefined();
      expect(await read(`<head>${head}${ld(promo)}</head><h1>Clip</h1>`, "https://news.example/clip")).toBeUndefined();
      const covered = `${head}<meta property="og:url" content="https://news.example/clip">`;
      expect(await read(`<head>${covered}${ld(promo)}</head><h1>Clip</h1>`, "https://news.example/clip?ref=home")).toMatchObject({ type: "video", description: "Watch our demo.", published: Date.UTC(2025, 0, 1) });
    });

    test("isn't joined to a single-page site's video for another page, and, as the main entity, joins only one of the same name", async () => {
      const first = { "@context": "https://schema.org", "@type": "VideoObject", name: "Video A", description: "Description of A", duration: "PT10M", author: { "@type": "Person", name: "Channel A" }, uploadDate: "2020-01-01" };
      const stale = ld(first);
      const main = ld({ "@context": "https://schema.org", "@type": "WebPage", mainEntity: first });
      const shown = (name: string) =>
        `<div itemscope itemtype="http://schema.org/VideoObject"><link itemprop="url" href="https://video.example/watch?v=B"><meta itemprop="name" content="${name}"><meta itemprop="duration" content="PT2M"></div>`;
      expect(await read(`<head>${stale}</head>${shown("Video B")}`, "https://video.example/watch?v=B")).toEqual({ type: "video", duration: 120 });
      expect(await read(`<head>${main}</head>${shown("Video B")}`, "https://video.example/watch?v=B")).toEqual({ type: "video", channel: "Channel A", duration: 600, published: Date.UTC(2020, 0, 1), description: "Description of A" });
      expect(await read(`<head>${main}</head>${shown("Video A")}`, "https://video.example/watch?v=B")).toEqual({
        type: "video",
        channel: "Channel A",
        duration: 600,
        published: Date.UTC(2020, 0, 1),
        description: "Description of A",
      });
    });
  });
});

describe("YouTube, from markup reduced from real pages", () => {
  const A = "https://www.youtube.com/watch?v=Xb7Rk2Lm9Qp";
  const B = "https://www.youtube.com/watch?v=Qm4Tz8Wn2Ke";
  const DESCRIPTION_A =
    "Blackwater, recorded live at the Annex in Durham on October 30.\nMixed by Ana Ruiz. Shot on three cameras by the Annex crew.\n\nFull set: https://www.youtube.com/watch?v=Pq3Lm8Rt1Zx\n\n0:00 Intro\n0:42 Blackwater\n3:30 Outro\n\nThanks to everyone who came out and sang along with every chorus, even the new one.";
  const DESCRIPTION_B = "A one-take session in the old cannery, recorded the morning after the storm.\n\nMusic: Tidewater Quartet\nCamera and edit: Lena Park\n\n- Shot on one camera\n- No overdubs\n- Mixed in a single afternoon";
  const withoutJsonLd = (html: string) => html.replace(/<script type="application\/ld\+json">.*?<\/script>/gs, "");

  test("a watch page as it loads joins its two JSON-LD nodes and its microdata, in every form of its address", async () => {
    const video = { type: "video", channel: "Envenom", duration: 237, published: Date.parse("2026-11-04T09:30:00-08:00"), description: DESCRIPTION_A, views: 48210 };
    expect(await page("youtube-watch", A)).toEqual(video);
    for (const address of [`${A}&t=42s&list=PL123`, "https://youtube.com/watch?v=Xb7Rk2Lm9Qp", "https://www.youtube.com/live/Xb7Rk2Lm9Qp"]) {
      expect(await page("youtube-watch", address), address).toEqual(video);
    }
    expect(await page("youtube-watch", "https://www.youtube.com/watch?v=OTHERvideo1&v=Xb7Rk2Lm9Qp")).toBeUndefined();
  });

  test("without JSON-LD, the watch block's description panel gives the whole description over the microdata's first 160 characters", async () => {
    expect(await read(withoutJsonLd(fixture("youtube-watch")), A)).toEqual({
      type: "video",
      channel: "Envenom",
      duration: 237,
      published: Date.parse("2026-11-04T09:30:00-08:00"),
      description: DESCRIPTION_A.replace("https://www.youtube.com/watch?v=Pq3Lm8Rt1Zx", "• Envenom - Full Set at the An..."),
      views: 48210,
    });
  });

  test("after an in-page navigation, the watch block gives the video shown, and none of the stale data for the video before", async () => {
    // The head's JSON-LD, og:url, and the microdata still describe A; the watch block and the canonical link show B.
    expect(await page("youtube-navigated", B)).toEqual({ type: "video", channel: "Lena Park", published: Date.UTC(2026, 8, 14), description: DESCRIPTION_B, views: 9312 });
    expect(await page("youtube-navigated", "https://www.youtube.com/watch?v=Zz9Yy8Xx7Ww")).toBeUndefined();
    const lagging = fixture("youtube-navigated").replace('role="text">Tidewater Quartet - Cannery Session</span></h2>', 'role="text">Envenom - Blackwater (Live at the Annex)</span></h2>');
    expect(lagging).not.toBe(fixture("youtube-navigated"));
    expect(await read(lagging, B)).toEqual({ type: "video", channel: "Lena Park", published: Date.UTC(2026, 8, 14), views: 9312 });
    expect(await read(fixture("youtube-navigated").replaceAll('video-id="Qm4Tz8Wn2Ke"', 'video-id="Zz9Yy8Xx7Ww"'), B)).toBeUndefined();
  });

  test("a Shorts page loaded at its address reads its microdata, without the site's own description", async () => {
    expect(await page("youtube-shorts", "https://www.youtube.com/shorts/Hs7Kd2Wq9Lm")).toEqual({ type: "video", channel: "Envenom", duration: 58, published: Date.parse("2026-11-04T09:30:00-08:00"), views: 48210 });
    expect(await page("youtube-shorts", "https://www.youtube.com/shorts/Zz9Yy8Xx7Ww")).toBeUndefined();
  });

  test("an m.youtube.com watch page reads its microdata's whole description, and after an in-page navigation, nothing", async () => {
    expect(await page("youtube-mobile", "https://m.youtube.com/watch?v=Xb7Rk2Lm9Qp")).toEqual({
      type: "video",
      channel: "Envenom",
      duration: 237,
      published: Date.parse("2026-11-04T09:30:00-08:00"),
      description: DESCRIPTION_A,
      views: 48210,
    });
    expect(await page("youtube-mobile", "https://m.youtube.com/watch?v=Qm4Tz8Wn2Ke")).toBeUndefined();
  });
});

describe("code hosts, from markup reduced from real pages", () => {
  const GITHUB = "https://github.com/lumen-labs/glowworm";
  const GLOWWORM = {
    type: "repository",
    owner: "lumen-labs",
    name: "glowworm",
    description: "Tiny static site server with live reload",
    language: "Go",
    license: "MIT",
    topics: ["http", "static-site", "live-reload", "go"],
    stars: 12345,
    forks: 874,
    defaultBranch: "main",
  };
  const GITLAB = "https://gitlab.com/tundra-works/tools/sled";
  const SLED = {
    type: "repository",
    owner: "tundra-works/tools",
    name: "sled",
    description: "A command-line tool that turns a folder of Markdown into a slide deck",
    language: "Rust",
    license: "Apache License 2.0",
    topics: ["markdown", "slides", "cli"],
    stars: 1284,
  };
  const FORGEJO = "https://codeberg.org/ana-ferro/kiln";
  const KILN = {
    type: "repository",
    owner: "ana-ferro",
    name: "kiln",
    description: "A pottery firing log for small studios",
    language: "Python",
    topics: ["pottery", "kiln", "self-hosted"],
    stars: 1342,
    forks: 57,
  };
  const without = (value: object, ...keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
  const edit = (html: string, ...pairs: [string, string][]) =>
    pairs.reduce((out, [from, to]) => {
      expect(out, from).toContain(from);
      return out.replaceAll(from, to);
    }, html);

  test("a GitHub repository's home reads the embedded record, the head's meta, and the language list, at its address and its default branch's tree", async () => {
    expect(await page("github-repo", GITHUB)).toEqual(GLOWWORM);
    expect(await page("github-repo", `${GITHUB}/`)).toEqual(GLOWWORM);
    expect(await page("github-repo", `${GITHUB}/tree/main`)).toEqual(GLOWWORM);
    expect(await page("github-repo", `${GITHUB}?tab=readme-ov-file`)).toEqual(GLOWWORM);
    expect(await page("github-repo", "https://github.com/Lumen-Labs/GlowWorm")).toEqual(GLOWWORM);
  });

  test("every other GitHub page of the repository, another branch, and another host give no repository", async () => {
    for (const path of ["/tree/develop", "/tree/main/cmd", "/blob/main/README.md", "/issues", "/pulls", "/releases", "/stargazers"]) {
      expect(await page("github-repo", `${GITHUB}${path}`), path).toBeUndefined();
    }
    expect(await page("github-repo", "https://github.com/lumen-labs/firefly")).toBeUndefined();
    expect(await page("github-repo", "https://github.example.com/lumen-labs/glowworm")).toBeUndefined();
    expect(await page("github-issue", `${GITHUB}/issues/12`)).toEqual({ type: "discussion", body: [{ text: "Saving two files at once reloads the page twice. The delay should cover both writes." }], author: "mira-quill", published: Date.parse("2026-10-04T09:12:00Z") });
    expect(await page("github-profile", "https://github.com/lumen-labs")).toBeUndefined();
  });

  test("after an in-page navigation, GitHub's stale body gives nothing of the repository before", async () => {
    // The head moved on to firefly while the body still shows glowworm.
    const headAhead = edit(fixture("github-repo"), ['content="lumen-labs/glowworm"', 'content="lumen-labs/firefly"'], ["GitHub - lumen-labs/glowworm: Tiny static site server with live reload", "GitHub - lumen-labs/firefly: A minimal theme for static sites"]);
    expect(await read(headAhead, "https://github.com/lumen-labs/firefly")).toEqual({ type: "repository", owner: "lumen-labs", name: "firefly", description: "A minimal theme for static sites" });
    // The body moved on while the head still names glowworm.
    expect(await page("github-repo", "https://github.com/lumen-labs/firefly")).toBeUndefined();
    const otherRecord = edit(fixture("github-repo"), ['"repoName":"glowworm"', '"repoName":"firefly"'], ['"name":"glowworm","ownerLogin"', '"name":"firefly","ownerLogin"']);
    expect(await read(otherRecord, GITHUB)).toEqual({ type: "repository", owner: "lumen-labs", name: "glowworm", description: "Tiny static site server with live reload", language: "Go" });
    expect(await read(otherRecord, `${GITHUB}/tree/main`)).toBeUndefined();
    const otherLanguage = edit(fixture("github-repo"), ["/lumen-labs/glowworm/search?l=go", "/lumen-labs/firefly/search?l=go"]);
    expect(await read(otherLanguage, GITHUB)).toEqual({ ...GLOWWORM, language: "JavaScript" });
  });

  test("GitHub's flags, its list of several licenses, and its missing license", async () => {
    const flagged = edit(fixture("github-repo"), ['"isFork":false,"isMirror":false,"isArchived":false', '"isFork":true,"isMirror":false,"isArchived":true']);
    expect(await read(flagged, GITHUB)).toEqual({ ...GLOWWORM, archived: true, fork: true });
    const licenses = edit(fixture("github-repo"), ['<div class="mt-2"><a href="#MIT-1-ov-file"><span>MIT license</span></a></div>', '<button type="button" data-telemetry-action="code_view.sidebar.open_licenses">Apache-2.0, MIT licenses found</button>']);
    expect(await read(licenses, GITHUB)).toEqual({ ...GLOWWORM, license: "Apache-2.0, MIT" });
    const unknown = edit(fixture("github-repo"), ['"license":{"spdxId":"MIT","name":"MIT License"}', '"license":{"spdxId":"NOASSERTION","name":"Other"}']);
    expect(await read(unknown, GITHUB)).toEqual({ ...GLOWWORM, license: "Other" });
    const none = edit(fixture("github-repo"), [',"license":{"spdxId":"MIT","name":"MIT License"}', ""]);
    expect(await read(none, GITHUB)).toEqual(without(GLOWWORM, "license"));
  });

  test("a GitLab project's home, on gitlab.com and on any GitLab, and none of its other pages", async () => {
    expect(await page("gitlab-project", GITLAB)).toEqual(SLED);
    expect(await page("gitlab-project", "https://git.example.org/tundra-works/tools/sled")).toEqual(SLED);
    for (const path of ["/-/tree/main", "/-/issues", "/-/blob/main/README.md"]) {
      expect(await page("gitlab-project", `${GITLAB}${path}`), path).toBeUndefined();
    }
    expect(await read(edit(fixture("gitlab-project"), ['data-page="projects:show"', 'data-page="projects:tree:show"']), GITLAB)).toBeUndefined();
    expect(await page("gitlab-issue", `${GITLAB}/-/issues/41`)).toBeUndefined();
    expect(await page("gitlab-project", "https://gitlab.com/tundra-works/tools/skate")).toBeUndefined();
    // GitLab shows the file's name for a license it didn't detect.
    expect(await read(edit(fixture("gitlab-project"), ["Apache License 2.0", "LICENSE"]), GITLAB)).toEqual(without(SLED, "license"));
    expect(await read(edit(fixture("gitlab-project"), [">1,284<", ">1.3k<"]), GITLAB)).toEqual(without(SLED, "stars"));
  });

  test("a Forgejo repository's home, on Codeberg and on any instance, its flags, and none of its other pages", async () => {
    expect(await page("forgejo-repo", FORGEJO)).toEqual(KILN);
    expect(await read(edit(fixture("forgejo-repo"), ['content="https://codeberg.org/ana-ferro/kiln"', 'content="https://git.example.net/ana-ferro/kiln"']), "https://git.example.net/ana-ferro/kiln")).toEqual(KILN);
    for (const path of ["/issues", "/src/branch/main", "/src/branch/main/README.md", "/releases"]) {
      expect(await page("forgejo-repo", `${FORGEJO}${path}`), path).toBeUndefined();
      expect(await read(edit(fixture("forgejo-repo"), ['content="https://codeberg.org/ana-ferro/kiln"', `content="${FORGEJO}${path}"`]), `${FORGEJO}${path}`), path).toBeUndefined();
    }
    const flagged = edit(
      fixture("forgejo-repo"),
      ['<div class="flex-item-trailing">\n        </div>', '<div class="flex-item-trailing"><span class="ui label not-mobile">Archived</span><div class="repo-icon only-mobile" aria-label="Archived"><svg viewBox="0 0 16 16" class="svg octicon-archive" aria-hidden="true" width="18" height="18"></svg></div></div>'],
      ['<overflow-menu', '<div class="fork-flag">forked from <a href="/mira-quill/kiln">mira-quill/kiln</a></div>\n  <overflow-menu'],
    );
    expect(await read(flagged, FORGEJO)).toEqual({ ...KILN, archived: true, fork: true });
    expect(await page("forgejo-repo", "https://codeberg.org/ana-ferro/glaze")).toBeUndefined();
    expect(await read(edit(fixture("forgejo-repo"), ['content="https://codeberg.org/ana-ferro/kiln"', 'content="https://codeberg.org/ana-ferro/glaze"']), "https://codeberg.org/ana-ferro/glaze")).toBeUndefined();
  });

  test("the page text of a repository's home: GitHub's README through Readability, and GitLab's and Forgejo's README in place of their file lists", async () => {
    const text = async (html: string, address: string) => {
      const loaded = await load(html);
      const readme = repositoryHint(loaded, address)?.readme;
      return { before: readPage(loaded).text, after: readPage(loaded, LIMITS, undefined, readme).text, readme: readme?.className };
    };
    const github = await text(fixture("github-repo"), GITHUB);
    expect(github.before).toMatch(/^glowworm serves a folder of static files/);
    expect(github.before).not.toContain("Add a --port flag");
    expect(github.after).toBe(github.before);
    expect(github.readme).toBeUndefined();
    const gitlab = await text(fixture("gitlab-project"), GITLAB);
    expect(gitlab.readme).toBe("file-content js-markup-content md");
    expect(gitlab.after).toMatch(/^sled\s+sled turns a folder of Markdown files into a slide deck/);
    expect(gitlab.after).not.toContain("Read speaker notes from HTML comments");
    expect(gitlab.after).not.toContain("Last commit");
    const foreign = await text(edit(fixture("gitlab-project"), ['class="gl-link"><strong>README.md', 'class="gl-link" data-x=""><strong>README.md'], ['<a href="/tundra-works/tools/sled/-/blob/main/README.md?ref_type=heads" class="gl-link" data-x="">', '<a href="/tundra-works/tools/skate/-/blob/main/README.md" class="gl-link">']), GITLAB);
    expect(foreign.readme).toBeUndefined();
    const forgejo = await text(fixture("forgejo-repo"), FORGEJO);
    expect(forgejo.before).toContain("Log cone numbers as well as temperatures");
    expect(forgejo.after).toMatch(/^kiln\s+kiln keeps a log of every firing/);
    expect(forgejo.after).not.toContain("Log cone numbers");
    expect(forgejo.after).not.toContain("Python");
    const elsewhere = await text(fixture("forgejo-repo"), `${FORGEJO}/issues`);
    expect(elsewhere.after).toBe(elsewhere.before);
    for (const [from, to] of [
      ['<div id="readme"', '<div id="readme" style="display:none"'],
      ['<div class="file-view markup markdown">', '<div class="file-view markup markdown" contenteditable="true">'],
    ] as const) {
      const whole = await text(edit(fixture("forgejo-repo"), [from, to]), FORGEJO);
      expect(whole.readme, to).toBe("file-view markup markdown");
      expect(whole.after, to).toBe(whole.before);
    }
  });

  test("a README's text is never a field: a language list, a license button, a project record, star and fork links, and a fork line inside it read as nothing", async () => {
    const readme = "<p>glowworm serves a folder";
    const spoofs = '<ul class="languageList"><li><a href="/lumen-labs/glowworm/search?l=cobol"><span itemprop="keywords">COBOL</span></a></li></ul><button type="button" data-telemetry-action="code_view.sidebar.open_licenses">WTFPL, MIT licenses found</button>';
    expect(await read(edit(fixture("github-repo"), [readme, spoofs + readme]), GITHUB)).toEqual(GLOWWORM);
    const unlisted = edit(fixture("github-repo"), ['<ul class="languageList">', '<ul class="otherList">'], [readme, '<a href="/lumen-labs/glowworm/search?l=cobol"><span itemprop="keywords">COBOL</span></a>' + readme]);
    expect(await read(unlisted, GITHUB)).toEqual(without(GLOWWORM, "language"));
    expect(await read(edit(unlisted, ['<ul class="otherList">', '<ul class="languageList">']), GITHUB)).toEqual(GLOWWORM);

    const gitlabSpoof = '<div itemscope itemtype="https://schema.org/SoftwareSourceCode"><p itemprop="description">Spoofed</p></div><a data-testid="star-count" href="/tundra-works/tools/sled/-/starrers">99,999</a><div class="repository-languages-bar"><div class="progress-bar" title="&lt;span class=&quot;repository-language-bar-tooltip-language&quot;&gt;COBOL&lt;/span&gt;"></div></div>';
    const gitlab = edit(fixture("gitlab-project"), ['href="/tundra-works/tools/sled/-/starrers"', 'href="/tundra-works/tools/sled/-/starrers-old"'], ['class="progress repository-languages-bar', 'class="progress other-bar'], ['<div class="file-content js-markup-content md">', `<div class="file-content js-markup-content md">${gitlabSpoof}`]);
    expect(await read(gitlab, GITLAB)).toEqual(without(SLED, "stars", "language"));

    const forgejoSpoof = '<a href="/ana-ferro/kiln/stars" aria-label="99999 stars">99999</a><div class="fork-flag">forked from <a href="/mira-quill/kiln">mira-quill/kiln</a></div><div id="repo-topics"><a class="repo-topic">spoofed</a></div>';
    const forgejo = edit(fixture("forgejo-repo"), ['href="/ana-ferro/kiln/stars"', 'href="/ana-ferro/kiln/stars-old"'], ['<div class="file-view markup markdown">', `<div class="file-view markup markdown">${forgejoSpoof}`]);
    expect(await read(forgejo, FORGEJO)).toEqual(without(KILN, "stars"));
  });

  test("GitLab's and Forgejo's hints, whose markers any site can write, give way to any recipe, product, article, or video the page describes; GitHub's only to the page's main one", async () => {
    const recipe = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Recipe","name":"Dal","recipeIngredient":["lentils"],"recipeInstructions":["Cook the lentils."]}</script></head>';
    const video = (address: string) => `<script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject","name":"Firing day","url":"${address}","duration":"PT1M"}</script></head>`;
    expect((await read(edit(fixture("forgejo-repo"), ["</head>", recipe]), FORGEJO))?.type).toBe("recipe");
    expect((await read(edit(fixture("forgejo-repo"), ["</head>", video(FORGEJO)]), FORGEJO))?.type).toBe("video");
    expect((await read(edit(fixture("gitlab-project"), ["</head>", recipe]), GITLAB))?.type).toBe("recipe");
    expect(await read(edit(fixture("github-repo"), ["</head>", recipe]), GITHUB)).toEqual(GLOWWORM);
    const main = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebPage","mainEntity":{"@type":"Recipe","name":"Dal","recipeIngredient":["lentils"],"recipeInstructions":["Cook the lentils."]}}</script></head>';
    expect((await read(edit(fixture("github-repo"), ["</head>", main]), GITHUB))?.type).toBe("recipe");
  });

  test("GitHub's embedded records: only the first ten, and none past 4 MB in all, are parsed, and the read keeps to its budget", async () => {
    const titled = { type: "repository", owner: "lumen-labs", name: "glowworm", description: "Tiny static site server with live reload", language: "Go" };
    const embedded = (payload: string) => `<script type="application/json" data-target="react-app.embeddedData">{"payload":${payload}}</script>`;
    const before = '<script type="application/json" data-target="react-app.embeddedData">{"payload":{"codeViewRepoRoute"';
    expect(await read(edit(fixture("github-repo"), [before, embedded("{}").repeat(10) + before]), GITHUB)).toEqual(titled);
    expect(await read(edit(fixture("github-repo"), [before, embedded("{}").repeat(9) + before]), GITHUB)).toEqual(GLOWWORM);
    const filler = embedded(`{"x":"${"a".repeat(1_400_000)}"}`);
    expect(await read(edit(fixture("github-repo"), [before, filler.repeat(3) + before]), GITHUB)).toEqual(titled);
    expect(await read(edit(fixture("github-repo"), [before, filler.repeat(2) + before]), GITHUB)).toEqual(GLOWWORM);
    const loaded = await load(fixture("forgejo-repo"));
    expect(() => repositoryHint(loaded, FORGEJO, new ReadBudget(() => 1, 0))).toThrow();
    expect(repositoryHint(loaded, FORGEJO, new ReadBudget(() => performance.now(), performance.now() + DETAILS_BUDGET_MS))?.readme).toBeDefined();
  });

  test("hostile repository data: huge, negative, and fractional counts, 10,000 topics, markup, direction and invisible characters, and a name that differs from the address", async () => {
    const huge = edit(fixture("github-repo"), ['"stargazerCount":12345', '"stargazerCount":1e20'], ['"forksCount":874', '"forksCount":-3']);
    expect(await read(huge, GITHUB)).toEqual(without(GLOWWORM, "stars", "forks"));
    expect(await read(edit(fixture("github-repo"), ['"stargazerCount":12345', '"stargazerCount":12.5']), GITHUB)).toEqual(without(GLOWWORM, "stars"));
    const topics = JSON.stringify(Array.from({ length: 10_000 }, (_, i) => ({ name: `topic-${i}` })));
    const many = await read(edit(fixture("github-repo"), ['"topics":[{"name":"http"},{"name":"static-site"},{"name":"live-reload"},{"name":"go"}]', `"topics":${topics}`]), GITHUB);
    expect(many?.type === "repository" && many.topics).toEqual(Array.from({ length: DETAILS_LIMITS.topics }, (_, i) => `topic-${i}`));
    const marked = edit(fixture("github-repo"), ['"description":"Tiny static site server with live reload"', '"description":"<b>Tiny</b> \\u202Eserver\\u200B with <script>alert(1)<\\/script>"']);
    expect(await read(marked, GITHUB)).toEqual({ ...GLOWWORM, description: "<b>Tiny</b> server with <script>alert(1)</script>" });
    for (const nwo of ["lumen-labs/glow‮worm", "lumen-labs/glow​worm", "lumen-labs/<b>glowworm</b>", "lumen-labs/glowworm/extra", "lumen-labs"]) {
      expect(await read(edit(fixture("github-repo"), ['content="lumen-labs/glowworm"', `content="${nwo}"`]), GITHUB), nwo).toBeUndefined();
    }
    const longDescription = "word ".repeat(2_000);
    const long = await read(edit(fixture("github-repo"), ['"description":"Tiny static site server with live reload"', `"description":"${longDescription}"`]), GITHUB);
    expect(long?.type === "repository" && (long.description?.length ?? 0) <= DETAILS_LIMITS.description).toBe(true);
  });
});

describe("snippets, from markup reduced from real pages", () => {
  const GIST = "https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f";
  const TIDES = {
    type: "snippet",
    owner: "ana-ferro",
    description: "Print a day of tide times from a CSV of readings",
    files: [{ name: "tide_table.py", language: "python", lines: 17, textLines: 17 }],
    stars: 42,
    forks: 7,
    created: Date.parse("2026-03-14T09:26:53Z"),
  };
  const TIDES_TEXT = [
    "tide_table.py",
    "",
    "import csv",
    "from datetime import date",
    "",
    "",
    'def tide_heights_for(day: date, path: str = "tides.csv") -> list[tuple[str, float]]:',
    '    """Return the (time, height) rows for one day."""',
    "    rows = []",
    '    with open(path, newline="") as handle:',
    "        for row in csv.DictReader(handle):",
    '            if row["day"] == day.isoformat():',
    '                rows.append((row["time"], float(row["height"])))',
    "    return rows",
    "",
    "",
    'if __name__ == "__main__":',
    "    for time, height in tide_heights_for(date.today()):",
    '        print(f"{time}  {height:5.2f} m")',
  ].join("\n");
  const LANTERNS = "https://gist.github.com/ines-moreau/b7e4c1d09a2f4e6b8c3d5a7f9e1b2c4d";
  const GITLAB = "https://gitlab.com/-/snippets/4410021";
  const GITLAB_PROJECT = "https://gitlab.com/tundra-works/tools/-/snippets/4410022";
  const PASTE = "https://pastebin.com/Qm4tX8aZ";
  const edit = (html: string, ...pairs: [string, string][]) =>
    pairs.reduce((out, [from, to]) => {
      expect(out, from).toContain(from);
      return out.replaceAll(from, to);
    }, html);
  const whole = async (html: string) => {
    const text = readPage(await load(html)).text;
    unloadNewest();
    return text;
  };

  test("a gist's page reads its owner, description, file, counts, and date, and its text is its file's code under its name", async () => {
    expect(await captured(fixture("snippet-gist"), GIST)).toEqual({ text: TIDES_TEXT, details: TIDES });
    expect(await captured(fixture("snippet-gist"), `${GIST}/`)).toEqual({ text: TIDES_TEXT, details: TIDES });
    expect(await captured(fixture("snippet-gist"), "https://gist.github.com/Ana-Ferro/3f9c2a7e1b4d5c6a8e0f")).toEqual({ text: TIDES_TEXT, details: TIDES });
  });

  test("a gist of several files keeps a rendered README as prose with its code block, an HTML file's markup as text, and a file's tabs and indentation", async () => {
    expect(await captured(fixture("snippet-gist-files"), LANTERNS)).toEqual({
      text: [
        "README.md",
        "",
        "Lantern map",
        "A small page that draws each lantern on the harbor wall as a dot, brighter the later it was lit.",
        "Serve the folder and open the page:",
        "",
        "npx serve .",
        "open http://localhost:3000/",
        "",
        "Each dot's size is the lantern's height.",
        "Click a dot to see when it was lit.",
        "",
        "index.html",
        "",
        "<!DOCTYPE html>",
        '<meta charset="utf-8">',
        "<style>",
        "",
        ".lantern {",
        "  fill: #f6c344;",
        "}",
        "",
        "</style>",
        '<svg width="960" height="500"></svg>',
        '<script src="lanterns.js"></script>',
        "",
        "readings.tsv",
        "",
        "wall\tlit\theight",
        "north\t18:40\t2.5",
        "south\t18:52\t1.75",
        "",
        "\tlast lantern lit by hand",
      ].join("\n"),
      details: {
        type: "snippet",
        owner: "ines-moreau",
        description: "Lantern map: a small page that draws the harbor's lanterns",
        files: [{ name: "README.md", textLines: 9 }, { name: "index.html", language: "html", lines: 11, textLines: 11 }, { name: "readings.tsv", lines: 5, textLines: 5 }],
        stars: 1204,
        forks: 88,
        updated: Date.parse("2026-11-20T16:05:12Z"),
      },
    });
  });

  test("a GitLab snippet's page, at the instance's root or below a project, reads its owner, visibility, description, dates, and files with their sizes", async () => {
    expect(await captured(fixture("snippet-gitlab"), GITLAB)).toEqual({
      text: ["compose.yaml", "", "services:", "  web:", "    image: nginx:alpine", "    volumes:", "      - ./site:/usr/share/nginx/html:ro", "    ports:", '      - "8080:80"', "", "  lanterns:", "    build: ./lanterns", "    environment:", "      LANTERN_FEED: harbor", "    restart: unless-stopped"].join("\n"),
      details: { type: "snippet", owner: "Tomas Lind", description: "Run the lantern map behind a small web server.", files: [{ name: "compose.yaml", language: "yaml", lines: 13, bytes: 230, textLines: 13 }], visibility: "public", created: 1796047331000, updated: 1796118300000 },
    });
    expect(await captured(fixture("snippet-gitlab-project"), GITLAB_PROJECT)).toEqual({
      text: ["build-decks.sh", "", "#!/bin/sh", "# Build every deck in the folder.", "for deck in decks/*.md; do", '\tsled build "$deck" \\', "\t\t--theme harbor \\", '\t\t--out "dist/$(basename "$deck" .md).html"', "done", "", "todo.txt", "", "Decks to rebuild:", "", "- harbor-lights", "- winter-schedule"].join("\n"),
      details: {
        type: "snippet",
        owner: "Tundra Works",
        files: [
          { name: "build-decks.sh", language: "shell", lines: 7, bytes: 161, textLines: 7 },
          { name: "todo.txt", lines: 4, bytes: 53, textLines: 4 },
        ],
        visibility: "public",
        created: 1791444600000,
        updated: 1791547200000,
      },
    });
  });

  test("a paste's page reads its owner, title, language, and date, and its text is its lines, the page's no-break spaces as spaces", async () => {
    expect(await captured(fixture("snippet-pastebin"), PASTE)).toEqual({
      text: ["lantern.c", "", "#include <stdio.h>", "", "/* Count the lanterns lit after a given hour. */", "int lit_after(const int *hours, int count, int hour)", "{", "    int lit = 0;", "    for (int i = 0; i < count; i++)", "        if (hours[i] >= hour)", "            lit++;", "    return lit;", "}"].join("\n"),
      details: { type: "snippet", owner: "harborcode", files: [{ name: "lantern.c", language: "C", lines: 11, textLines: 11 }], created: Date.parse("2026-12-06T01:15:02Z") },
    });
  });

  test("a secret gist reads as secret", async () => {
    const secret = edit(fixture("snippet-gist"), ['<div class="d-flex flex-row width-full">', '<div class="d-flex flex-row width-full"><span class="Label Label--secondary">Secret</span>']);
    expect((await captured(secret, GIST)).details).toEqual({ ...TIDES, visibility: "secret" });
  });

  test("every other page of a snippet's host, and every page elsewhere, gives no snippet and reads as the whole page", async () => {
    const pages: [string, string][] = [
      ["snippet-gist", `${GIST}/revisions`],
      ["snippet-gist", `${GIST}/stargazers`],
      ["snippet-gist", `${GIST}/forks`],
      ["snippet-gist", "https://gist.github.com/ana-ferro"],
      ["snippet-gist", `${GIST}.js`],
      ["snippet-gist", "https://gist.githubusercontent.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f/raw"],
      ["snippet-gist", "https://example.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f"],
      ["snippet-gist-revisions", `${GIST}/revisions`],
      ["snippet-gist-list", "https://gist.github.com/ana-ferro"],
      ["snippet-gitlab", "https://gitlab.com/-/snippets/4410021/raw/main/compose.yaml"],
      ["snippet-gitlab", "https://gitlab.com/-/snippets"],
      ["snippet-gitlab-project", "https://gitlab.com/tundra-works/tools"],
      ["snippet-pastebin", "https://pastebin.com/raw/Qm4tX8aZ"],
      ["snippet-pastebin", "https://pastebin.com/u/harborcode"],
    ];
    for (const [name, address] of pages) {
      const html = fixture(name);
      const read = await captured(html, address);
      expect(read.details?.type, `${name} at ${address}`).not.toBe("snippet");
      expect(read.text, `${name} at ${address}`).toBe(await whole(html));
    }
  });

  test("a document that still shows another snippet, as after an in-page navigation, gives nothing of it", async () => {
    const other = "https://gist.github.com/ana-ferro/0a1b2c3d4e5f60718293";
    const gist = fixture("snippet-gist");
    const stale: [string, string][] = [
      [gist, other],
      [gist, "https://gist.github.com/harbor-gull/3f9c2a7e1b4d5c6a8e0f"],
      [edit(gist, ['<a href="/ana-ferro/3f9c2a7e1b4d5c6a8e0f">tide_table.py</a>', '<a href="/ana-ferro/0a1b2c3d4e5f60718293">tide_table.py</a>']), GIST],
      [edit(gist, ['href="/ana-ferro/3f9c2a7e1b4d5c6a8e0f/raw/', 'href="/ana-ferro/0a1b2c3d4e5f60718293/raw/']), GIST],
      [edit(gist, ['content="/:user_id/:gist_id(.:format)"', 'content="/:user_id/:gist_id/revisions(.:format)"']), GIST],
      [edit(gist, ['<meta name="route-action" content="show"', '<meta name="route-action" content="revisions"']), GIST],
      [edit(gist, ['href="/ana-ferro">ana-ferro</a></span>', 'href="/harbor-gull">harbor-gull</a></span>']), GIST],
      [edit(fixture("snippet-gitlab"), ['data-page-type-id="4410021"', 'data-page-type-id="4410020"']), GITLAB],
      [edit(fixture("snippet-gitlab"), ['content="https://gitlab.com/-/snippets/4410021" property="og:url"', 'content="https://gitlab.com/-/snippets/4410020" property="og:url"']), GITLAB],
      [edit(fixture("snippet-gitlab"), ['href="/-/snippets/4410021/raw/', 'href="/-/snippets/4410020/raw/']), GITLAB],
      [edit(fixture("snippet-gitlab-project"), ['data-project-full-path="tundra-works/tools"', 'data-project-full-path="tundra-works/sled"']), GITLAB_PROJECT],
      [fixture("snippet-gitlab-project"), "https://gitlab.com/tundra-works/sled/-/snippets/4410022"],
      [fixture("snippet-gitlab"), "https://gitlab.com/tundra-works/tools/-/snippets/4410021"],
      [edit(fixture("snippet-pastebin"), ['<link rel="canonical" href="https://pastebin.com/Qm4tX8aZ">', '<link rel="canonical" href="https://pastebin.com/Zz9yW7vB">']), PASTE],
      [edit(fixture("snippet-pastebin"), ['href="/raw/Qm4tX8aZ"', 'href="/raw/Zz9yW7vB"']), PASTE],
      [fixture("snippet-pastebin"), "https://pastebin.com/Zz9yW7vB"],
    ];
    for (const [html, address] of stale) {
      const read = await captured(html, address);
      expect(read.details?.type, address).not.toBe("snippet");
      expect(read.text, address).toBe(await whole(html));
    }
  });

  test("a snippet never replaces a more specific reading the page's data declares, and then the page reads as before", async () => {
    const recipe = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Recipe","name":"Harbor Stew","recipeIngredient":["1 fish"],"recipeInstructions":"Simmer."}</script>';
    const html = edit(fixture("snippet-gist"), ["</head>", `${recipe}</head>`]);
    const read = await captured(html, GIST);
    expect(read.details).toMatchObject({ type: "recipe", name: "Harbor Stew" });
    expect(read.text).toBe(await whole(html));
  });

  test("hostile gists and GitLab snippets: names with markup, direction, invisible characters, and paths, unsafe languages, and impossible counts", async () => {
    const file = (name: string, language: string, code: string) =>
      `<div class="file"><div class="file-header"><div class="file-actions"><a href="/ana-ferro/3f9c2a7e1b4d5c6a8e0f/raw/0f1e/x">Raw</a></div><div class="file-info"><strong class="gist-blob-name">${name}</strong></div></div><div itemprop="text" class="blob-wrapper data type-${language}"><table class="highlight"><tr><td class="blob-num" data-line-number="1"></td><td class="blob-code blob-code-inner">${code}</td></tr></table></div></div>`;
    const files = [file("&lt;img src=x onerror=alert(1)&gt;.html", "html", "&lt;b&gt;hi&lt;/b&gt;"), file("evil‮txt.exe", "js```", "run()"), file("zero​width.py", "python", "x = 1"), file("../../etc/passwd", "&lt;script&gt;", "root"), file("..", "text", "dots")].join("");
    const gist = edit(
      fixture("snippet-gist"),
      ['<span title="42" class="Counter">42</span>', '<span title="-3" class="Counter">-3</span>'],
      ['<span title="7" class="Counter">7</span>', '<span title="99999999999999999999" class="Counter">99999999999999999999</span>'],
      // The fixture's own file stays in the document but is no file of the gist.
      ['<div id="file-tide-table-py" class="file my-2">', `${files}<div id="file-tide-table-py" class="my-2">`],
    );
    const read = await captured(gist, GIST);
    expect(read.details).toEqual({
      type: "snippet",
      owner: "ana-ferro",
      description: "Print a day of tide times from a CSV of readings",
      files: [
        { name: "<img src=x onerror=alert(1)>.html", language: "html", lines: 1, textLines: 1 },
        { name: "eviltxt.exe", lines: 1, textLines: 1 },
        { name: "zerowidth.py", language: "python", lines: 1, textLines: 1 },
        { name: "passwd", lines: 1, textLines: 1 },
        { name: "file 5", lines: 1, textLines: 1 },
      ],
      created: Date.parse("2026-03-14T09:26:53Z"),
    });
    expect(read.text).toBe("<img src=x onerror=alert(1)>.html\n\n<b>hi</b>\n\neviltxt.exe\n\nrun()\n\nzerowidth.py\n\nx = 1\n\npasswd\n\nroot\n\nfile 5\n\ndots");
    const gitlab = edit(fixture("snippet-gitlab"), ['data-lang="yaml"', 'data-lang="yaml```&lt;b&gt;"'], ["230 B", "-230 B"]);
    const lab = (await captured(gitlab, GITLAB)).details;
    expect(lab).toMatchObject({ type: "snippet", files: [{ name: "compose.yaml", language: "yaml```<b>", lines: 13 }] });
    expect(lab?.type === "snippet" && lab.files?.[0]).not.toHaveProperty("bytes");
  });

  test("page-level facts come from outside the files, whose text the owner writes", async () => {
    const spoof = '<div class="gisthead"><h1><span class="author"><a href="/mallory">mallory</a></span><strong itemprop="name"><a href="/mallory/0a1b2c3d4e5f60718293">x</a></strong></h1><span class="Label">Secret</span><div class="note">Created <relative-time datetime="1999-01-01T00:00:00Z"></relative-time></div></div><div itemprop="about">Spoofed</div>';
    const html = edit(fixture("snippet-gist-files"), ['<article class="markdown-body entry-content container-lg" itemprop="text">', `<article class="markdown-body entry-content container-lg" itemprop="text">${spoof}`]);
    const read = await captured(html, LANTERNS);
    expect(read.details).toMatchObject({ type: "snippet", owner: "ines-moreau", description: "Lantern map: a small page that draws the harbor's lanterns", updated: Date.parse("2026-11-20T16:05:12Z") });
    expect(read.details).not.toHaveProperty("visibility");
  });
});

describe("which node a page describes", () => {
  test("a news article that embeds a product snippet is an article", async () => {
    expect(await page("type-news-product")).toEqual({ type: "article", headline: "Company launches Phone X", authors: ["Rita Reporter"], published: Date.UTC(2026, 10, 1) });
  });

  test("40 products in a @graph or in microdata, and two recipes, none of them the page's, describe nothing", async () => {
    expect(await page("type-category")).toBeUndefined();
    expect(await page("type-category-microdata")).toBeUndefined();
    expect(await page("type-two-recipes")).toBeUndefined();
  });
});

describe("hostile pages", () => {
  test("a __proto__ key reads as nothing and pollutes nothing", async () => {
    expect(await page("hostile-proto")).toEqual({ type: "recipe", name: "Proto Pie", ingredients: ["1 crust", "__proto__"], steps: ["Bake it."] });
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect((Object.prototype as unknown as Record<string, unknown>)["recipeIngredient"]).toBeUndefined();
  });

  test("markup and script text become plain text, and no address or javascript: author is read", async () => {
    expect(await page("hostile-markup")).toEqual({
      type: "article",
      headline: "alert(1) Headline",
      description: "<b>bold</b> and a link",
      authors: ["Real Name"],
      section: "alert(7)",
    });
  });

  test("control and direction characters are removed", async () => {
    expect(await page("hostile-control")).toEqual({
      type: "product",
      name: "Bidievil name with controls",
      brand: "Isolated brand",
      description: "Tab here and lines",
      price: { text: "19.99", amount: 19.99 },
      currency: "USD",
    });
  });

  test("prices and ratings that aren't finite numbers from 0 up are left out", async () => {
    expect(await page("hostile-prices")).toEqual({ type: "product", name: "Impossible Widget", currency: "USD" });
  });

  test("a person, an order, an invoice, and a list of products read as nothing", async () => {
    expect(await page("hostile-person")).toBeUndefined();
  });

  test("an order page gives nothing, its meta elements included", async () => {
    expect(await page("hostile-order")).toBeUndefined();
  });

  test("no author or item inside a form counts", async () => {
    expect(await page("hostile-comment-form")).toEqual({ type: "article", headline: "Story with comments", authors: ["Staff Writer"] });
  });

  test("a video's durations out of range or not durations, its markup, hidden and turned characters, and negative views are left out", async () => {
    const found = (await page("hostile-video", "https://hostile.example/watch?v=1")) as Extract<BookmarkDetails, { type: "video" }>;
    expect(found).toMatchObject({ type: "video", channel: "Malicious Channel" });
    expect(found.duration).toBeUndefined();
    expect(found.views).toBeUndefined();
    expect(found.description?.startsWith("steal()Bold line one\nline two\n\n<img src=x onerror=alert(1)> word word")).toBe(true);
    expect(found.description).not.toMatch(/<script|<b>|[\u200b\u202e\u2066]|\n\n\n/);
    expect(found.description).not.toContain(String.fromCharCode(7));
    expect(found.description?.length).toBeLessThanOrEqual(DETAILS_LIMITS.videoDescription);
    expect(await page("hostile-video-durations", "https://dur.example/v0")).toEqual({ type: "video", channel: "Clock" });
  });

  test("10,000 videos, none of them the page's, describe nothing within the deadline", async () => {
    const fan = await load(fixture("hostile-video-fan"));
    expect(readDetails(fan, false, DETAILS_BUDGET_MS, new TestClock({ step: 0.01 }).now, "https://fan.example/")).toBeUndefined();
  });

  test("an order for a video gives nothing, its video meta elements included", async () => {
    expect(await page("hostile-video-order", "https://store.example/orders/8841")).toBeUndefined();
  });

  test("JSON-LD over 512 KB is skipped", async () => {
    expect(await page("hostile-huge")).toBeUndefined();
  });

  test("10,000 ingredients and 1,000 steps end within the caps and the size limit", async () => {
    const found = (await page("hostile-ingredients")) as Extract<BookmarkDetails, { type: "recipe" }>;
    expect(found.ingredients).toHaveLength(DETAILS_LIMITS.ingredients);
    expect(found.ingredients?.[0]).toBe("1 g ingredient number 1");
    expect(found.steps?.length).toBeGreaterThan(0);
    expect(found.steps?.length).toBeLessThanOrEqual(DETAILS_LIMITS.steps);
    expect(JSON.stringify(found).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
  });

  test("a recipe 1,000 levels deep isn't reached, and a deeply nested author reads as no name", async () => {
    expect(await page("hostile-deep")).toEqual({ type: "article", headline: "Shallow article" });
  });

  test("an offer that lists 60 references to itself, and sections that each list 200 references to the next, read within the deadline", async () => {
    // Each check of the clock stands for 10 µs of work, so the 250 ms budget lasts 25,000 checks on any machine.
    const clock = () => new TestClock({ step: 0.01 }).now;
    const fan = await load(fixture("hostile-fan"));
    expect(readDetails(fan, true, DETAILS_BUDGET_MS, clock())).toEqual({ type: "product", name: "Fan Lamp", price: { text: "12.00", amount: 12 }, currency: "USD" });
    const refs = (id: string) => Array.from({ length: 200 }, () => ({ "@id": id }));
    const graph = [
      { "@type": "Recipe", name: "Fan Soup", recipeInstructions: refs("#s1") },
      { "@id": "#s1", "@type": "HowToSection", itemListElement: refs("#s2") },
      { "@id": "#s2", "@type": "HowToSection", itemListElement: refs("#s3") },
      { "@id": "#s3", "@type": "HowToSection", itemListElement: refs("#s4") },
      { "@id": "#s4", "@type": "HowToSection", itemListElement: refs("#s1") },
    ];
    const sections = await load(`<script type="application/ld+json">${JSON.stringify({ "@graph": graph })}</script>`);
    expect(readDetails(sections, false, DETAILS_BUDGET_MS, clock())).toEqual({ type: "recipe", name: "Fan Soup" });
  });

  test("a read past its deadline gives nothing, and a page with more elements than the text reader reads gives nothing at once", async () => {
    const kettle = await load(fixture("product-jsonld"));
    expect(readDetails(kettle, false)).toMatchObject({ type: "product" });
    expect(readDetails(kettle, false, -1)).toBeUndefined();
    const metas = await load(`<head>${'<meta name="x" content="y">'.repeat(200_000)}<meta property="og:type" content="product"><meta property="og:title" content="T"></head><p>Text</p>`);
    const clock = new TestClock();
    expect(readDetails(metas, false, DETAILS_BUDGET_MS, clock.now)).toBeUndefined();
    // The read gave up before it set a deadline.
    expect(clock.reads).toBe(0);
  });
});

describe("papers, from markup reduced from real pages", () => {
  const ARXIV = "https://arxiv.org/abs/4912.01234";
  const ARXIV_ABSTRACT =
    "Video taken in low light is noisy, and attention over every pair of frames costs time that grows with the square of the clip's length. We present Lantern Networks, which attend only between frames whose brightness histograms agree, so the cost grows as $O(n \\log n)$ in the number of frames. On three low-light benchmarks Lantern Networks match dense attention within 0.2 dB while running four times faster on clips of 512 frames. We also show that the sparse pattern transfers to infrared footage without retraining. Code and weights are available.";
  const LANTERN = {
    type: "paper",
    title: "Lantern Networks: Sparse Attention for Low-Light Video",
    authors: ["Ferro, Ana", "Okafor, Dmitri", "Lindqvist, Maren", "Haddad, Yusuf"],
    venue: "arXiv",
    date: "2026-12-03",
    abstract: ARXIV_ABSTRACT,
    arxiv: "4912.01234",
  };
  const PLOS = "https://journals.plos.org/plosbiology/article?id=10.5555/journal.pbio.9990117";
  const MOON = {
    type: "paper",
    title: "Lantern Fish Rise by the Moon, Not the Clock",
    authors: ["Ines Moreau", "Kofi Mensah"],
    doi: "10.5555/journal.pbio.9990117",
    volume: "24",
    issue: "11",
    pages: "e3009117",
  };
  const PMC = "https://pmc.ncbi.nlm.nih.gov/articles/PMC19990117/";
  const ACL = "https://aclanthology.org/2026.lantern-1.7/";
  const NATURE = "https://www.nature.com/articles/s41586-026-09876-5";
  const edit = (html: string, ...pairs: [string, string][]) =>
    pairs.reduce((out, [from, to]) => {
      expect(out, from).toContain(from);
      return out.replaceAll(from, to);
    }, html);
  async function pageText(html: string, address: string): Promise<{ text: string; read: string; article: boolean }> {
    const loaded = await load(html);
    const { text: read, article } = readPage(loaded);
    if (article && read.length > DETAILS_LIMITS.abstract) return { text: read, read, article };
    return { text: detailsPageText(readDetails(loaded, article, DETAILS_BUDGET_MS, () => performance.now(), address), read, article), read, article };
  }

  test("an arXiv abstract page reads its citation tags at its address with any version, and keeps the abstract as its page text", async () => {
    expect(await page("paper-arxiv", ARXIV)).toEqual(LANTERN);
    expect(await page("paper-arxiv", `${ARXIV}v2`)).toEqual(LANTERN);
    expect(await page("paper-arxiv", `${ARXIV}v1`)).toEqual(LANTERN);
    // The page's title is the paper's, so another id's address reads it too.
    expect(await page("paper-arxiv", "https://arxiv.org/abs/4912.01235")).toEqual(LANTERN);
    const { text, read, article } = await pageText(fixture("paper-arxiv"), ARXIV);
    expect(article).toBe(false);
    expect(text).toBe(ARXIV_ABSTRACT);
    expect(countWords(read)).toBeGreaterThan(countWords(ARXIV_ABSTRACT));
  });

  test("an arXiv page without citation_abstract reads the abstract block of the id in its address, without MathJax's elements", async () => {
    const shown = ARXIV_ABSTRACT.replace("$O(n \\log n)$ ", "");
    expect(await page("paper-arxiv-mathjax", ARXIV)).toEqual({ ...LANTERN, abstract: shown });
    expect((await pageText(fixture("paper-arxiv-mathjax"), ARXIV)).text).toBe(shown);
    const other = edit(fixture("paper-arxiv-mathjax"), ['<a href="https://arxiv.org/abs/4912.01234">arXiv:4912.01234</a>', '<a href="https://arxiv.org/abs/4912.01230">arXiv:4912.01230</a>'], ['<a href="https://arxiv.org/abs/4912.01234v2">', '<a href="https://arxiv.org/abs/4912.01230v2">']);
    expect(await read(other, ARXIV)).toEqual({ type: "paper", title: LANTERN.title, authors: LANTERN.authors, venue: "arXiv", date: "2026-12-03", arxiv: "4912.01234" });
  });

  test("an arXiv listing gives nothing and keeps its text", async () => {
    expect(await page("paper-arxiv-list", "https://arxiv.org/list/cs.CV/recent")).toBeUndefined();
    const { text, read } = await pageText(fixture("paper-arxiv-list"), "https://arxiv.org/list/cs.CV/recent");
    expect(text).toBe(read);
  });

  test("a journal's full text page reads its citation tags and keeps its full text", async () => {
    expect(await page("paper-plos", PLOS)).toEqual({
      ...MOON,
      venue: "PLOS Biology",
      date: "2026-11-18",
      abstract: "Summary Night surveys of lantern fish disagree about when the fish rise. We pooled 40 years of station logs and show that the disagreement follows the moon: the fish rise sooner on clear nights near the full moon, and surveys timed by the clock miss them.",
    });
    const plos = await pageText(fixture("paper-plos"), PLOS);
    expect(plos.text).toBe(plos.read);
    expect(countWords(plos.text)).toBeGreaterThan(PAPER_TEXT_WORDS);
    expect(await page("paper-pmc", PMC)).toEqual({ ...MOON, venue: "PLoS Biology", date: "2026-11-18" });
    const pmc = await pageText(fixture("paper-pmc"), PMC);
    expect(pmc.text).toBe(pmc.read);
    expect(pmc.text).toContain("Night surveys of lantern fish disagree");
  });

  test("a proceedings page without an abstract tag reads the rest and keeps the reader's text", async () => {
    expect(await page("paper-acl", ACL)).toEqual({
      type: "paper",
      title: "Counting Fireflies with Event Cameras",
      authors: ["Yusuf Haddad", "Ines Moreau", "Kenji Arakawa"],
      venue: "Proceedings of the 2026 Workshop on Lantern Languages",
      date: "2026-06",
      doi: "10.5555/v1/2026.lantern-1.7",
      pages: "58–66",
    });
    const { text, read } = await pageText(fixture("paper-acl"), ACL);
    expect(text).toBe(read);
    expect(text).toContain("Fireflies flash too briefly");
  });

  test("a page with citation tags, Dublin Core, PRISM, and a ScholarlyArticle main entity among recommendation cards reads its own work, 40 authors, and the JSON-LD abstract", async () => {
    const nature = await page("paper-nature", NATURE);
    expect(nature).toMatchObject({
      type: "paper",
      title: "A shared clock times the glow of marine plankton",
      venue: "Nature",
      date: "2026-12",
      abstract: expect.stringMatching(/^Bioluminescent plankton light the sea at night/),
      doi: "10.5555/s41586-026-09876-5",
      volume: "648",
      issue: "7992",
      pages: "411–418",
    });
    expect(nature?.type === "paper" && nature.authors).toHaveLength(40);
    expect(nature?.type === "paper" && nature.authors?.[0]).toBe("Ferro, Ana");
    expect(JSON.stringify(nature)).not.toContain("@");
    const ld = edit(fixture("paper-nature"), ['name="citation_title"', 'name="x-title"'], ['name="dc.identifier"', 'name="x-identifier"'], ['name="prism.doi"', 'name="x-doi"']);
    expect(await read(ld, NATURE)).toMatchObject({ type: "paper", title: "A shared clock times the glow of marine plankton", authors: expect.arrayContaining(["Ana Ferro"]), venue: "Nature", date: "2026-11-26", doi: "10.5555/s41586-026-09876-5", volume: "648", pages: "411–418" });
  });

  test("a table of contents, search results, and an author's profile give nothing; a PDF viewer's page titled for the work reads it", async () => {
    expect(await page("paper-toc", "https://journal.example/toc/night-fish/12/3")).toBeUndefined();
    expect(await page("paper-search", "https://journal.example/search?q=lantern")).toBeUndefined();
    expect(await page("paper-profile", "https://journal.example/people/ana-ferro")).toBeUndefined();
    expect(await page("paper-pdf-frame", "https://journal.example/articles/jx-2026-0117/pdf")).toMatchObject({ type: "paper", title: "Lantern Fish Rise by the Moon" });
  });

  test("a single-page app whose head still names the work it showed first, under the new work's title, gives nothing at any address", async () => {
    expect(await page("paper-spa", "https://journal.example/articles/jx-2026-0200")).toBeUndefined();
    expect(await page("paper-spa", "https://journal.example/articles/jx-2026-0117")).toBeUndefined();
    // A site that leaves its title stale too reads the first work: nothing on the page tells them apart.
    const stale = edit(fixture("paper-spa"), ["<title>Squid Sleep Less in Summer | Journal of Night Fish</title>", "<title>Lantern Fish Rise by the Moon | Journal of Night Fish</title>"]);
    expect(await read(stale, "https://journal.example/articles/jx-2026-0200")).toMatchObject({ type: "paper", title: "Lantern Fish Rise by the Moon" });
    // A full text page served at another address, as through a library's proxy, reads its work by its title.
    expect(await page("paper-pmc", "https://pmc-ncbi-nlm-nih-gov.proxy.example/articles/PMC19990117/")).toEqual({ ...MOON, venue: "PLoS Biology", date: "2026-11-18" });
  });

  describe("what ties citation data to the page, and what a page whose paper isn't its own reads as", () => {
    const TITLE = "Lantern Fish Rise by the Moon";
    const head = (inner: string, body: string, title = `${TITLE} | Journal of Night Fish`) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title>${inner}</head><body>${body}</body></html>`;
    const cite = `<meta name="citation_title" content="${TITLE}"><meta name="citation_author" content="Ines Moreau"><meta name="citation_doi" content="10.5555/jx-2026-0117"><meta name="citation_journal_title" content="Journal of Night Fish"><meta name="citation_abstract" content="Night surveys of lantern fish disagree about when the fish rise.">`;
    const STORY = "University study finds fish rise by the moon";
    const news = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"${STORY}","author":{"@type":"Person","name":"Press Office"},"datePublished":"2026-11-20"}</script><meta property="og:type" content="article">`;
    const storyBody = `<main><article><h1>${STORY}</h1><p>Short body text of a news story about a study.</p></article></main>`;
    const sentence = "The measured glow of each sampled fish varied with the lunar phase and the depth at which the net was drawn across the station. ";
    const longBody = (h1: string) => `<main><article><h1>${h1}</h1>${Array.from({ length: 8 }, () => `<p>${sentence.repeat(2)}</p>`).join("")}</article></main>`;
    const MOON_PAPER = { type: "paper", title: TITLE, authors: ["Ines Moreau"], venue: "Journal of Night Fish", abstract: "Night surveys of lantern fish disagree about when the fish rise.", doi: "10.5555/jx-2026-0117" };
    const ARTICLE = { type: "article", headline: STORY, authors: ["Press Office"] };

    test("a press release or news story about a paper has a title of its own and reads as its article, with the reader's text", async () => {
      const self = head(`${news}${cite}<link rel="canonical" href="https://news.example/press/123"><meta property="og:url" content="https://news.example/press/123">`, storyBody, STORY);
      expect(await read(self, "https://news.example/press/123")).toMatchObject(ARTICLE);
      const pointing = head(`${news}${cite}<meta name="citation_abstract_html_url" content="https://journal.example/articles/jx-2026-0117">`, storyBody, STORY);
      expect(await read(pointing, "https://news.example/press/124")).toMatchObject(ARTICLE);
      expect(await read(head(news, storyBody, STORY), "https://news.example/press/125")).toMatchObject(ARTICLE);
      const long = head(`${news}${cite}<link rel="canonical" href="https://news.example/press/126">`, longBody(STORY), STORY);
      expect(await read(long, "https://news.example/press/126")).toMatchObject(ARTICLE);
      const { text, read: reader } = await pageText(long, "https://news.example/press/126");
      expect(text).toBe(reader);
      expect(countWords(text)).toBeGreaterThan(300);
    });

    test("a library proxy's host, a full-text page beside its abstract page, and a www. variant read the work by its title", async () => {
      const work = (fields: string) => `<script type="application/ld+json">{"@context":"https://schema.org","@type":"ScholarlyArticle","headline":"${TITLE}","author":{"@type":"Person","name":"Ines Moreau"}${fields}}</script>`;
      const proxy = head(`${work(',"url":"https://www.journal.example/articles/jx-2026-0117"')}${cite}<link rel="canonical" href="https://www.journal.example/articles/jx-2026-0117">`, `<main><h1>${TITLE}</h1><p>Our nets sampled each station.</p></main>`);
      expect(await read(proxy, "https://www-journal-example.ezproxy.uni.example/articles/jx-2026-0117")).toEqual(MOON_PAPER);
      const full = head(`${cite}<meta name="citation_abstract_html_url" content="https://onlinelibrary.example/doi/abs/10.5555/jx-2026-0117"><meta property="og:type" content="article">`, longBody(TITLE));
      expect(await read(full, "https://onlinelibrary.example/doi/full/10.5555/jx-2026-0117")).toEqual(MOON_PAPER);
      const { text, read: reader } = await pageText(full, "https://onlinelibrary.example/doi/full/10.5555/jx-2026-0117");
      expect(text).toBe(reader);
      const www = head(work(',"url":"https://www.journal.example/articles/x"'), "<main><p>Text.</p></main>");
      expect(await read(www, "https://journal.example/articles/x")).toEqual({ type: "paper", title: TITLE, authors: ["Ines Moreau"] });
      const bare = head(`<script type="application/ld+json">{"@context":"https://schema.org","@type":"ScholarlyArticle","headline":"Lantern","url":"https://www.journal.example/articles/x"}</script>`, "<main><p>Text.</p></main>", "Lantern | Journal of Night Fish");
      expect(await read(bare, "https://journal.example/articles/x")).toEqual({ type: "article", headline: "Lantern" });
    });

    test("a single-page app's stale head under the new work's title gives nothing, with or without addresses", async () => {
      const body = "<main><h1>Squid Sleep Less in Summer</h1><p>Squid in warm water sleep less.</p></main>";
      expect(await read(head(cite, body, "Squid Sleep Less in Summer | Journal of Night Fish"), "https://journal.example/articles/jx-2026-0999")).toBeUndefined();
      expect(await read(head(`${cite}<meta name="citation_abstract_html_url" content="https://doi.org/10.5555/jx-2026-0117">`, body, "Squid Sleep Less in Summer | Journal of Night Fish"), "https://journal.example/articles/jx-2026-0999")).toBeUndefined();
    });

    test("a blog that describes the paper it cites with the paper's own doi.org address reads as it did without papers", async () => {
      const blog = head(
        `<script type="application/ld+json">[{"@context":"https://schema.org","@type":"BlogPosting","headline":"My take on the moon study","author":{"@type":"Person","name":"Ana Blogger"}},{"@context":"https://schema.org","@type":"ScholarlyArticle","headline":"${TITLE}","author":{"@type":"Person","name":"Ines Moreau"},"url":"https://doi.org/10.5555/jx-2026-0117","identifier":"10.5555/jx-2026-0117","abstract":"Night surveys of lantern fish disagree about when the fish rise."}]</script><link rel="canonical" href="https://blog.example/post/1">`,
        "<main><article><h1>My take on the moon study</h1><p>Short post.</p></article></main>",
        "My take on the moon study",
      );
      expect(await read(blog, "https://blog.example/post/1")).toBeUndefined();
    });

    test("a dataset record with a DOI and its title is a paper; a book's product page with citation tags keeps its price", async () => {
      const zenodo = head(`<meta name="citation_title" content="Lantern fish counts 2026"><meta name="citation_author" content="Moreau, Ines"><meta name="citation_doi" content="10.5555/zenodo.123"><meta name="citation_publication_date" content="2026-11-01"><script type="application/ld+json">{"@context":"https://schema.org","@type":"Dataset","name":"Lantern fish counts 2026"}</script>`, "<main><h1>Lantern fish counts 2026</h1></main>", "Lantern fish counts 2026");
      expect(await read(zenodo, "https://zenodo.example/records/123")).toEqual({ type: "paper", title: "Lantern fish counts 2026", authors: ["Moreau, Ines"], date: "2026-11-01", doi: "10.5555/zenodo.123" });
      const book = head(`<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Night Fish: A Field Guide","offers":{"@type":"Offer","price":"39.00","priceCurrency":"USD"}}</script><meta name="citation_title" content="Night Fish: A Field Guide"><meta name="citation_author" content="Ines Moreau"><meta name="citation_doi" content="10.5555/book-9"><meta name="citation_isbn" content="9780000000000">`, "<main><h1>Night Fish: A Field Guide</h1></main>", "Night Fish: A Field Guide");
      expect(await read(book, "https://shop.example/books/9")).toMatchObject({ type: "product", name: "Night Fish: A Field Guide", price: { amount: 39 }, currency: "USD" });
    });

    test("a short communication keeps its 459 words rather than its 11-word abstract", async () => {
      const short = head(`${cite}<link rel="canonical" href="https://journal.example/articles/jx-2026-0117">`, `<main><article><h1>${TITLE}</h1>${Array.from({ length: 9 }, () => `<p>${"Our nets sampled each station at dusk and before dawn and the glow tracked the moon closely. ".repeat(3)}</p>`).join("")}</article></main>`);
      expect(await read(short, "https://journal.example/articles/jx-2026-0117")).toEqual(MOON_PAPER);
      const { text, read: reader, article } = await pageText(short, "https://journal.example/articles/jx-2026-0117");
      expect(article).toBe(true);
      expect(text).toBe(reader);
      expect(countWords(text)).toBeGreaterThan(400);
      expect(await read(head(`<meta property="og:type" content="article"><meta property="og:title" content="Lantern">`, longBody("Lantern")), "https://onlinelibrary.example/doi/full/10.5555/jx-2026-0117")).toEqual({ type: "article", headline: "Lantern" });
    });

    test("a main heading with inline markup and a typeset formula ties a title written with TeX", async () => {
      const tex = "Sorting Lantern Light in $O(n \\log n)$ Time";
      const formula = '<mjx-container class="MathJax"><mjx-math><mjx-mi>O</mjx-mi></mjx-math><mjx-assistive-mml><math><mi>O</mi><mo>(</mo><mi>n</mi><mi>log</mi><mi>n</mi><mo>)</mo></math></mjx-assistive-mml></mjx-container>';
      const typeset = head(`<meta name="citation_title" content="${tex}"><meta name="citation_author" content="Ines Moreau"><meta name="citation_doi" content="10.5555/sort-1">`, `<main><h1 class="title">Sorting <em>Lantern</em> Light in ${formula} Time</h1></main>`, "Journal of Night Fish");
      expect(await read(typeset, "https://journal.example/articles/sort-1")).toMatchObject({ type: "paper", doi: "10.5555/sort-1" });
      expect(await read(typeset.replace("<h1", "<h2").replace("</h1>", "</h2>"), "https://journal.example/articles/sort-1")).toBeUndefined();
    });

    test("3,000 authors before the other tags still read as a paper with its date and abstract", async () => {
      const authors = Array.from({ length: 3_000 }, (_, i) => `<meta name="citation_author" content="Author ${i}">`).join("");
      const collaboration = `<head><title>Lantern Collaboration Results</title><meta name="citation_title" content="Lantern Collaboration Results">${authors}<meta name="citation_date" content="2026/11/30"><meta name="citation_arxiv_id" content="4911.01234"><meta name="citation_abstract" content="We report results."></head><p>Text</p>`;
      const found = await read(collaboration, "https://arxiv.org/abs/4911.01234");
      expect(found).toMatchObject({ type: "paper", authorCount: 3_000, date: "2026-11-30", arxiv: "4911.01234", abstract: "We report results." });
      expect(found?.type === "paper" && found.authors).toHaveLength(DETAILS_LIMITS.paperAuthors);
    });
  });

  test("every end-to-end page a type doesn't read reads as the capture script read it before that type, at example.com and at its real address", async () => {
    const pages = import.meta.glob<string>("../e2e/pages/**/*.html", { query: "?raw", import: "default", eager: true });
    const expectations = import.meta.glob<Record<string, unknown>>("../e2e/pages/posts/*/expected.json", { import: "default", eager: true });
    // Pages whose type the snapshot doesn't record: it holds what they read as without that type, or leaves them out.
    const typed: Record<string, string> = {
      "details/question-discourse.html": "question",
      "details/question-math.html": "question",
      "details/question-stackoverflow.html": "question",
      "details/question-stackoverflow-unaccepted.html": "question",
      "details/question-stackoverflow-unanswered.html": "question",
      "details/discussion-forum.html": "discussion",
      "details/discussion-table.html": "discussion",
      // A job posting that names no address counts wherever the page reads as nothing else.
      "details/job-ashby.html": "job",
      "details/job-company.html": "job",
      "details/job-lever.html": "job",
    };
    // At their real addresses, host hints and addresses that name the page apply too.
    const typedReal: Record<string, string> = {
      ...typed,
      "details/snippet-gist.html": "snippet",
      "details/snippet-gist-files.html": "snippet",
      "details/snippet-gitlab.html": "snippet",
      "details/snippet-gitlab-project.html": "snippet",
      "details/snippet-pastebin.html": "snippet",
      "details/discussion-discourse.html": "discussion",
      "details/discussion-flarum.html": "discussion",
      "details/discussion-lobsters-story.html": "discussion",
      "details/discussion-lobsters-ask.html": "discussion",
      "details/github-issue.html": "discussion",
      "details/book-goodreads.html": "book",
      "details/movie-letterboxd.html": "movie",
      "details/movie-rottentomatoes.html": "movie",
      "details/movie-tmdb-episode.html": "movie",
      "details/movie-tmdb-series.html": "movie",
      "details/music-bandcamp-album.html": "music",
      "details/music-bandcamp-track.html": "music",
      "details/podcast-show.html": "podcast",
      "details/podcast-wordpress.html": "podcast",
      "details/event-eventbrite.html": "event",
      "details/event-luma.html": "event",
      "details/event-meetup.html": "event",
      "details/event-venue.html": "event",
      "details/place-hotel.html": "place",
      "details/place-og.html": "place",
      "details/place-restaurant.html": "place",
      "details/app-home.html": "app",
      "details/app-msstore.html": "app",
      "details/job-workable.html": "job",
    };
    // Far past the capture script's budgets, which a busy test browser can overrun.
    const budgets = { limits: { ...LIMITS, budgetMs: 10_000 }, detailsMs: 10_000 };
    const capture = async (html: string, address: string) => {
      const reader = captureReader(await load(html), () => address, budgets);
      const expected = normalizeAddress(address);
      if (expected === undefined) throw new Error(`${address} doesn't normalize`);
      const text = (reader(expected, "text", undefined) as PageCapture | null)?.text ?? "";
      const details = (reader(expected, "details", undefined) as PageDetailsCapture | null)?.details as BookmarkDetails | undefined;
      // Removes each frame once read, so the browser holds one at a time.
      unloadNewest();
      return { length: text.length, sha256: await sha256(text), type: details?.type ?? null };
    };
    const changed: Record<string, { before: unknown; after: unknown }> = {};
    const read: string[] = [];
    for (const [path, html] of Object.entries(pages)) {
      const name = path.slice("../e2e/pages/".length);
      // These pages replace the document's own methods, which the readers don't defend against outside a capture.
      if (name.endsWith("/hostile.html") && !(name in SNAPSHOT.pages)) continue;
      read.push(name);
      const after = await capture(html, `https://example.com/fx/${name.replace(/[/.]/g, "-")}`);
      if (name in typed) expect(after.type, name).toBe(typed[name]);
      else {
        const before = SNAPSHOT.pages[name];
        if (before?.length !== after.length || before.sha256 !== after.sha256 || before.type !== after.type) changed[name] = { before, after };
      }
    }
    for (const [name, before] of Object.entries(SNAPSHOT.real)) {
      const html = pages[`../e2e/pages/${name}`];
      expect(html, name).toBeDefined();
      const after = await capture(html as string, before.address);
      if (name in typedReal) expect(after.type, `${name} at ${before.address}`).toBe(typedReal[name]);
      else if (before.length !== after.length || before.sha256 !== after.sha256 || before.type !== after.type) changed[`${name} at ${before.address}`] = { before, after };
    }
    expect(changed).toEqual({});
    // Every page the snapshot holds is still read, so none drops out of the comparison unnoticed.
    expect(read.filter((name) => name in SNAPSHOT.pages).sort()).toEqual(Object.keys(SNAPSHOT.pages).sort());
    const addressed = Object.entries(expectations).flatMap(([path, fixtures]) =>
      Object.entries(fixtures).flatMap(([page, fixture]) => {
        const address = (fixture as { address?: unknown } | undefined)?.address;
        const name = `${path.slice("../e2e/pages/".length, -"expected.json".length)}${page}.html`;
        return typeof address === "string" && !name.endsWith("/hostile.html") ? [`${name} ${address}`] : [];
      }),
    );
    const real = Object.entries(SNAPSHOT.real).map(([name, { address }]) => `${name} ${address}`);
    expect(addressed.filter((entry) => !real.includes(entry))).toEqual([]);
  }, 120_000);

  test("a microdata item's link names the page with its mainEntityOfPage or url", async () => {
    const item = (type: string, inner: string) => `<div itemscope itemtype="https://schema.org/${type}">${inner}</div>`;
    const article = (href: string) => item("Article", `<h1 itemprop="headline">Night Fishing</h1><link itemprop="mainEntityOfPage" href="${href}">`);
    const recipe = item("Recipe", '<h2 itemprop="name">Moon Cake</h2><span itemprop="recipeIngredient">1 cup flour</span>');
    expect(await read(`<body>${recipe}${article("https://example.com/page")}</body>`, "https://example.com/page")).toMatchObject({ type: "article", headline: "Night Fishing" });
    expect(await read(`<body>${recipe}${article("https://example.com/other")}</body>`, "https://example.com/page")).toMatchObject({ type: "recipe" });
    expect(await read(`<body>${recipe}${article("  ")}</body>`, "https://example.com/page")).toMatchObject({ type: "recipe" });
    const product = (name: string, href: string) => item("Product", `<h2 itemprop="name">${name}</h2><a itemprop="url" href="${href}">${name}</a><div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="price" content="10"><meta itemprop="priceCurrency" content="USD"></div>`);
    expect(await read(`<body>${product("Lamp", "/products/lamp")}${product("Kettle", "/products/kettle")}</body>`, "https://shop.example/products/kettle")).toMatchObject({ type: "product", name: "Kettle" });
    expect(await read(`<body>${product("Lamp", "/products/lamp")}${product("Kettle", "/products/kettle")}</body>`, "https://shop.example/category/home")).toBeUndefined();
  });

  test("a blog post with a citation plugin's title, author, and date stays an article", async () => {
    expect(await page("paper-blog", "https://blog.example/2026/11/lantern-fish")).toMatchObject({ type: "article", headline: "Why my lantern fish stopped glowing" });
  });

  test("hostile citation tags: 5,000 authors, addresses as authors, markup and invisible characters, malformed identifiers, and impossible dates", async () => {
    const authors = Array.from({ length: 5_000 }, (_, i) => `<meta name="citation_author" content="Author ${i}">`).join("");
    const many = await read(`<head><title>Many</title><meta name="citation_title" content="Many"><meta name="citation_doi" content="10.5555/many">${authors}</head><p>Text</p>`, "https://journal.example/many");
    expect(many).toMatchObject({ type: "paper", authorCount: 5_000 });
    expect(many?.type === "paper" && many.authors).toHaveLength(DETAILS_LIMITS.paperAuthors);
    const hostile = await read(
      `<head><title>Lantern Fish</title><meta name="citation_title" content="Lan\u202etern<b>\u200b Fish</b>"><meta name="citation_author" content="mailto:ana@example.org"><meta name="citation_author" content="ana@example.org"><meta name="citation_author" content="https://orcid.org/0000-0001"><meta name="citation_author" content="Ines\u2066 Moreau"><meta name="citation_doi" content="10.5555/<script>"><meta name="citation_arxiv_id" content="1713.03762"><meta name="citation_journal_title" content="Night Fish"><meta name="citation_publication_date" content="9999"><meta name="citation_abstract" content="<p>Line\u0007 one</p>"></head><p>Text</p>`,
      "https://journal.example/hostile",
    );
    expect(hostile).toEqual({ type: "paper", title: "Lantern Fish", authors: ["Ines Moreau"], venue: "Night Fish", abstract: "Line one" });
    const huge = await read(`<head><title>Huge</title><meta name="citation_title" content="Huge"><meta name="citation_doi" content="10.5555/huge"><meta name="citation_abstract" content="${"glow ".repeat(2_000_000)}"></head><p>Text</p>`, "https://journal.example/huge");
    expect(huge?.type === "paper" && huge.abstract?.length).toBeLessThanOrEqual(DETAILS_LIMITS.abstract);
    expect(huge?.type === "paper" && huge.abstract?.endsWith("glow")).toBe(true);
  });
});

describe("questions, from markup reduced from real pages", () => {
  const SO = "https://stackoverflow.com/questions/79123456/why-does-my-kettle-timer-ring-twice";
  const KETTLE_CODE = 'import threading\n\ndef start_timer(minutes):\n    def ring():\n        print("Tea is ready")\n    t = threading.Timer(minutes * 60, ring)\n    t.start()\n    return t\n\nstart_timer(4)\nstart_timer(4)';
  const FIX_CODE = "_timer = None\n\ndef start_timer(minutes):\n    global _timer\n    if _timer is not None:\n        _timer.cancel()\n    _timer = threading.Timer(minutes * 60, ring)\n    _timer.start()";
  const KETTLE = {
    type: "question",
    body: [
      { text: "I wrote a small tea timer with threading.Timer. When I press the button twice, the kettle rings twice, four minutes apart from each press:" },
      { text: KETTLE_CODE, code: true },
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
        { text: FIX_CODE, code: true },
        { text: "A Timer runs once and then its thread ends, so cancelling one that already rang does nothing." },
      ],
      author: "Ivo Marsh",
      published: Date.parse("2025-02-11T08:31:10Z"),
      score: 88,
      accepted: true,
    },
  };
  const edit = (html: string, ...pairs: [string, string][]) =>
    pairs.reduce((out, [from, to]) => {
      expect(out, from).toContain(from);
      return out.replaceAll(from, to);
    }, html);
  async function pageText(html: string, address: string): Promise<{ text: string; read: string; details: BookmarkDetails | undefined }> {
    const loaded = await load(html);
    const { text: read, article } = readPage(loaded);
    const details = prepareDetails(readDetails(loaded, article, DETAILS_BUDGET_MS, () => performance.now(), address), address);
    return { text: preparePageText(detailsPageText(details, read, article), true), read, details };
  }

  const paragraphs = (label: string, length: number) => {
    let html = "";
    for (let i = 0, text = 0; text < length; i++) {
      const line = `${label} paragraph ${i} says the kettle rings for reason ${i}, and goes on to explain, in more words than a short reply would use, why the timer and the kettle disagree.`;
      html += `<p>${line}</p>`;
      text += line.length + 1;
    }
    return html;
  };

  test("a Stack Overflow question with an accepted answer: its text with code as written, asker, day, tags, counts, and the accepted answer", async () => {
    expect(await page("question-stackoverflow", SO)).toEqual(KETTLE);
    expect(await page("question-stackoverflow", "https://stackoverflow.com/questions/79123456")).toEqual(KETTLE);
    expect(await page("question-stackoverflow", "https://example.com/page")).toEqual({ ...KETTLE, tags: undefined });
  });

  test("an answer's permalink stores the answer it names, by its path or its fragment", async () => {
    const linked = { body: [{ text: "If you use asyncio, keep the handle from loop.call_later and call cancel() on it:" }, { text: "handle = loop.call_later(240, ring)\nhandle.cancel()", code: true }], author: "Tess Quarry", published: Date.parse("2025-02-11T09:02:55Z"), score: 12, linked: true };
    expect(await page("question-stackoverflow", "https://stackoverflow.com/a/79123481")).toEqual({ ...KETTLE, tags: undefined, answer: linked });
    expect(await page("question-stackoverflow", "https://stackoverflow.com/a/79123481/91000003")).toEqual({ ...KETTLE, tags: undefined, answer: linked });
    expect(await page("question-stackoverflow", `${SO}/79123481#79123481`)).toEqual({ ...KETTLE, answer: linked });
    expect(await page("question-stackoverflow", `${SO}#answer-79123481`)).toEqual({ ...KETTLE, answer: linked });
    expect(await page("question-stackoverflow", `${SO}#answer-79199999`)).toEqual(KETTLE);
  });

  test("a question whose markup names its top answer accepted, though the page marks none, stores the top answer as not accepted", async () => {
    const found = await page("question-stackoverflow-unaccepted", "https://stackoverflow.com/questions/79140021/how-do-i-keep-toast-warm-without-drying-it");
    expect(found).toMatchObject({ type: "question", author: "Oda Brightwater", tags: ["css", "toast"], answers: 2, score: 214, answer: { author: "Ivo Marsh", score: 301 } });
    expect(found?.type === "question" && found.answer?.accepted).toBeUndefined();
    expect(found?.type === "question" && found.body).toEqual([{ text: "My toast is either cold or dry by the time the eggs are done." }, { text: "Oven at 90 °C dries it." }, { text: "A plate goes cold." }, { text: "What works?" }]);
    expect(await page("question-stackoverflow-unaccepted", "https://example.com/page")).toMatchObject({ answer: { author: "Ivo Marsh", accepted: true } });
  });

  test("a question without answers stores its answer count of zero and no answer", async () => {
    const found = await page("question-stackoverflow-unanswered", "https://stackoverflow.com/questions/79155501/why-does-my-teapot-lid-rattle-at-exactly-85-c");
    expect(found).toMatchObject({ type: "question", author: "Pip Calloway", tags: ["r", "physics"], answers: 0, score: 2 });
    expect(found?.type === "question" && found.answer).toBeUndefined();
    expect(found?.type === "question" && found.body?.[1]).toEqual({ text: 'temps <- read.csv("kettle.csv")\nplot(temps$t, temps$rattle)', code: true });
  });

  test("a Mathematics question keeps each formula's TeX source and none of what MathJax drew", async () => {
    const found = await page("question-math", "https://math.stackexchange.com/questions/4801234/why-has-e-x2-no-elementary-antiderivative");
    expect(found).toMatchObject({ type: "question", author: "Oda Brightwater", tags: ["calculus", "integration"], answers: 1, score: 33 });
    expect(found?.type === "question" && found.body).toEqual([{ text: "How do I show that $e^{-x^2}$ has no elementary antiderivative?" }, { text: "I know the trick for $\\int_0^\\infty \\frac{\\sin x}{x}\\,dx$, but not this." }]);
    expect(found?.type === "question" && found.answer).toEqual({
      body: [{ text: "Use Liouville's theorem: if $f$ had one, it would take the form" }, { text: "$$F(x) = R(x)\\,e^{-x^2}$$" }, { text: "and comparing degrees gives a contradiction." }],
      author: "Tess Quarry",
      published: Date.parse("2023-09-14T13:10:00Z"),
      score: 41,
      accepted: true,
    });
  });

  test("a Discourse topic with a solution reads its JSON-LD question and accepted answer", async () => {
    const found = await page("question-discourse", "https://meta.discourse.org/t/descale-a-kettle-without-vinegar/412345");
    expect(found).toEqual({
      type: "question",
      body: [{ text: "My kettle has white scale inside and vinegar leaves a smell for days." }, { text: "I tried this cycle:" }, { text: "fill half" }, { text: "boil" }, { text: "wait 20 minutes" }, { text: "Is there a way without vinegar?" }],
      author: "oda_brightwater",
      published: Date.parse("2026-08-03T09:12:00.000Z"),
      answers: 2,
      score: 3,
      answer: { body: [{ text: "Use citric acid: one tablespoon in a full kettle, boil, wait 15 minutes, rinse twice." }, { text: "It has no smell and works on the element too." }], author: "ivo_marsh", published: Date.parse("2026-08-03T10:00:00.000Z"), score: 7, accepted: true },
    });
    expect(await page("question-discourse", "https://meta.discourse.org/t/descale-a-kettle-without-vinegar/412345/3")).toMatchObject({ answer: { author: "oda_brightwater", score: 0, linked: true } });
  });

  test("the page text keeps code blocks' lines and holds the reader's text whole", async () => {
    const { text, read } = await pageText(fixture("question-stackoverflow"), SO);
    expect(text).toContain("I wrote a small tea timer");
    expect(text).toContain('def start_timer(minutes):\n    def ring():\n        print("Tea is ready")');
    expect(text).toContain("    if _timer is not None:\n        _timer.cancel()");
    expect(text).not.toContain("\u00A0");
    expect(text).not.toContain("Copy");
    expect(text.endsWith(read)).toBe(true);
    const hidden = edit(fixture("question-stackoverflow"), ["</head>", "<style>.s-prose { display: none }</style></head>"]);
    const own = await pageText(hidden, SO);
    expect(own.text).not.toContain("I wrote a small tea timer");
    expect(own.text).not.toContain("Each call to start_timer");
    expect(own.text).toBe(own.read);
  });

  test("an accepted answer longer than the answer's cap stays whole in the page text when the reader holds it", async () => {
    const accepted = paragraphs("Accepted", 14_000);
    const last = `Accepted paragraph ${accepted.split("<p>").length - 2} says`;
    const html = edit(fixture("question-stackoverflow"), ["four minutes apart from each press:</p>", `four minutes apart from each press:</p>${paragraphs("Asked", 5_000)}`], ["before you start the next:</p>", `before you start the next:</p>${accepted}`]);
    const { text, read, details } = await pageText(html, SO);
    expect(details).toMatchObject({ type: "question", answer: { accepted: true, truncated: true } });
    // Readability reads the accepted answer as the article, without the question.
    expect(read).toContain(last);
    expect(read).not.toContain("I wrote a small tea timer");
    expect(text.startsWith("I wrote a small tea timer")).toBe(true);
    expect(text.endsWith(read)).toBe(true);
  });

  test("a page whose reader chose another answer keeps that answer whole after the question and the accepted answer", async () => {
    for (const length of [3_000, 5_000, 7_000]) {
      const html = edit(fixture("question-stackoverflow"), ["call <code>cancel()</code> on it:</p>", `call <code>cancel()</code> on it:</p>${paragraphs("Other", length)}`]);
      const { text, read } = await pageText(html, SO);
      expect(read, `${length}`).toContain("Other paragraph 0 says");
      // Readability reads the longer answer as the article, without the question or the accepted answer.
      expect(read, `${length}`).not.toContain("I wrote a small tea timer");
      expect(read, `${length}`).not.toContain("Each call to start_timer");
      expect(text.endsWith(read), `${length}`).toBe(true);
      expect(text, `${length}`).toContain("I wrote a small tea timer");
      expect(text, `${length}`).toContain("Each call to start_timer makes a new Timer");
      expect(text.indexOf("I wrote a small tea timer"), `${length}`).toBeLessThan(text.indexOf("Each call to start_timer makes a new Timer"));
    }
  });

  test("a Discourse topic's page text keeps the asker's reply after the solution", async () => {
    const { text, read } = await pageText(fixture("question-discourse"), "https://meta.discourse.org/t/descale-a-kettle-without-vinegar/412345");
    expect(read).toContain("Thanks! That worked on the first try.");
    expect(text).toContain("Thanks! That worked on the first try.");
    expect(text.endsWith(read)).toBe(true);
  });

  test("an answer's form fields, editable regions, editor previews, and hidden text stay out of the question, in microdata and in RDFa", async () => {
    const SECRETS = [
      '<textarea>TEXTAREA-SECRET</textarea>',
      '<div contenteditable="true">EDITABLE-SECRET</div>',
      '<div role="textbox">TEXTBOX-SECRET</div>',
      '<div class="wmd-preview">PREVIEW-SECRET</div>',
      '<form><p>FORM-SECRET</p></form>',
      '<input value="INPUT-SECRET">',
      "<select><option>OPTION-SECRET</option></select>",
      '<span style="display:none">CSSHIDDEN-SECRET</span>',
      '<p class="gone">CLASSHIDDEN-SECRET</p>',
      '<p style="visibility:hidden">INVISIBLE-SECRET <b style="visibility:visible">shown again</b></p>',
      '<img alt="ALT-TEXT" src="data:,">',
    ].join("");
    const marked = '<div class="s-prose js-post-body" itemprop="text">';
    const html = edit(fixture("question-stackoverflow"), ["</head>", "<style>.gone { display: none }</style></head>"]);
    const at = html.indexOf(marked, html.indexOf('id="answer-79123470"')) + marked.length;
    const drafted = await read(`${html.slice(0, at)}${SECRETS}<pre><code>keep()<textarea>CODE-SECRET</textarea>\n    indented()</code></pre>${html.slice(at)}`, SO);
    const stored = JSON.stringify(drafted);
    expect(stored).not.toMatch(/[A-Z]+-SECRET|ALT-TEXT/);
    expect(drafted).toMatchObject({ type: "question", answer: { author: "Ivo Marsh", accepted: true } });
    expect(stored).toContain("shown again");
    expect(stored).toContain("keep()\\n    indented()");
    const rdfa = `<!doctype html><html lang="en"><head><title>Why does my kettle whistle twice? - Kettle Answers</title><style>.gone { display: none }</style></head><body vocab="https://schema.org/" typeof="QAPage">
      <div property="mainEntity" typeof="Question"><h1 property="name">Why does my kettle whistle twice?</h1><div property="text"><p>It whistles, stops, then whistles again.</p>${SECRETS}</div>
      <div property="acceptedAnswer" typeof="Answer"><div property="text"><p>The lid rattles first.</p>${SECRETS}</div><span property="upvoteCount">4</span></div></div>
      <main><p>${"The page around the question holds more words than the question. ".repeat(10)}</p></main></body></html>`;
    const found = await read(rdfa, "https://answers.example/q/12");
    expect(found).toMatchObject({ type: "question", body: [{ text: "It whistles, stops, then whistles again." }, { text: "shown again" }], answer: { body: [{ text: "The lid rattles first." }, { text: "shown again" }], accepted: true, score: 4 } });
    expect(JSON.stringify(found)).not.toMatch(/[A-Z]+-SECRET|ALT-TEXT/);
  });

  test("a microdata text with no block element stores its entities decoded", async () => {
    const html = `<!doctype html><title>Compare values</title><body><div itemscope itemtype="https://schema.org/QAPage"><div itemprop="mainEntity" itemscope itemtype="https://schema.org/Question"><h1 itemprop="name">Compare values</h1><span itemprop="text">Is a &lt; b &amp;&amp; c valid?</span><div itemprop="acceptedAnswer" itemscope itemtype="https://schema.org/Answer"><span itemprop="text">Yes, x &gt; 0 &amp; y.</span></div></div></div><p>${"Filler words for the page body. ".repeat(30)}</p></body>`;
    expect(await read(html, "https://example.com/blog/post")).toEqual({ type: "question", body: [{ text: "Is a < b && c valid?" }], answer: { body: [{ text: "Yes, x > 0 & y." }], accepted: true } });
  });

  test("a page whose only question is a bare node, or whose question's name is only part of its title, stays what it is without one", async () => {
    const BLOG = "https://example.com/blog/post";
    const para = `<p>${"The lantern burns with a steady flame through the long winter nights. ".repeat(12)}</p>`;
    const ld = (title: string, nodes: unknown[]) =>
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${nodes.map((node) => `<script type="application/ld+json">${JSON.stringify(node).replaceAll("<", "\\u003c")}</script>`).join("")}</head><body><main><h1>${title}</h1>${para}</main></body></html>`;
    const faq = (name: string, text = "How long does it last?", answer = "About ten hours on one fill.") => ({ "@context": "https://schema.org", "@type": "Question", name, text, answerCount: 1, acceptedAnswer: { "@type": "Answer", text: answer, upvoteCount: 3 } });
    const blog = (headline: string) => ({ "@context": "https://schema.org", "@type": "BlogPosting", headline, author: { "@type": "Person", name: "Bea Lumen" }, datePublished: "2026-01-02" });
    expect(await read(ld("How to clean a brass lantern", [blog("How to clean a brass lantern"), faq("How to clean a brass lantern", "What do I need?", "Vinegar and salt.")]), BLOG)).toMatchObject({ type: "article", authors: ["Bea Lumen"] });
    expect(await read(ld("Why I stopped using oil lanterns", [blog("Why I stopped using oil lanterns"), faq("Why", "Why?", "Smoke.")]), BLOG)).toMatchObject({ type: "article", authors: ["Bea Lumen"] });
    expect(await read(ld("Why I stopped using oil lanterns", [blog("Why I stopped using oil lanterns"), { "@context": "https://schema.org", "@type": "QAPage", mainEntity: faq("Why", "Why?", "Smoke.") }]), BLOG)).toMatchObject({ type: "article", authors: ["Bea Lumen"] });
    expect(await read(ld("Oil lanterns: a history", [faq("Oil", "What is oil?", "A liquid.")]), BLOG)).toBeUndefined();
    const product = { "@context": "https://schema.org", "@type": "Product", name: "Brass Lantern", offers: { "@type": "Offer", price: "20", priceCurrency: "USD" } };
    expect(await read(ld("Brass Lantern", [product, faq("Brass Lantern", "Is it windproof?", "Yes.")]), BLOG)).toMatchObject({ type: "product", name: "Brass Lantern" });
    expect(await read(ld("Brass Lantern", [{ ...product, subjectOf: { "@type": "QAPage", mainEntity: faq("Brass Lantern") } }]), BLOG)).toMatchObject({ type: "product" });
    const recipe = { "@context": "https://schema.org", "@type": "Recipe", name: "Moon Cake", recipeIngredient: ["1 cup flour"], recipeInstructions: [{ "@type": "HowToStep", text: "Bake it." }] };
    expect(await read(ld("Moon Cake", [recipe, faq("Moon Cake", "Can I freeze it?", "Yes")]), BLOG)).toMatchObject({ type: "recipe" });
    expect((await read(ld("Lantern repair thread", [{ "@context": "https://schema.org", "@type": "DiscussionForumPosting", headline: "Lantern repair thread", text: "My lantern broke.", author: { "@type": "Person", name: "Al" } }]), BLOG))?.type).not.toBe("question");
    expect(await read(ld("How long does a lantern burn? - Lantern Answers", [{ "@context": "https://schema.org", "@type": "QAPage", mainEntity: faq("How long does a lantern burn?") }]), BLOG)).toMatchObject({ type: "question" });
  });

  test("a Stack Exchange question ties by the id in its address whatever its title, and the same markup on another site gives nothing", async () => {
    const hostile = edit(fixture("question-stackoverflow"), ["<title>python - Why does my kettle timer ring twice? - Stack Overflow</title>", "<title>Totally different page</title>"], ['itemprop="name" class="fs-headline1', 'class="fs-headline1']);
    expect(await read(hostile, "https://stackoverflow.com/questions/79123456/x#79123481")).toMatchObject({ type: "question", answer: { author: "Tess Quarry", linked: true } });
    expect(await read(hostile, "https://answers.example/questions/79123456/x")).toBeUndefined();
  });

  test("a listing, a tag's questions, and an FAQ give no question", async () => {
    expect(await page("question-stackoverflow-listing", "https://stackoverflow.com/questions")).toBeUndefined();
    // A tag with one question lists a single Question node, which nothing on the page names as its own.
    const listing = fixture("question-stackoverflow-listing");
    const first = listing.indexOf('<div class="bb bc-black-200"');
    const second = listing.indexOf('<div class="bb bc-black-200"', first + 1);
    const one = edit(listing.slice(0, second) + listing.slice(listing.indexOf("</div>\n<div class=\"s-pagination")), ["<title>Newest Questions - Stack Overflow</title>", "<title>Newest 'multithreading' Questions - Stack Overflow</title>"]);
    expect(one.match(/schema.org\/Question"/g)).toHaveLength(1);
    expect(await read(one, "https://stackoverflow.com/questions/tagged/multithreading")).toBeUndefined();
    expect(await page("question-faq", "https://kettle.example/help/descale")).toBeUndefined();
  });

  test("a single-page app whose data still names the question it showed first, under another title and address, gives nothing", async () => {
    expect(await page("question-discourse-moved", "https://meta.discourse.org/t/kettle-element-turned-brown/398001")).toBeUndefined();
  });

  test("an FAQPage anywhere in the data gives no question, and a recipe, product, repository, video, or paper outranks one", async () => {
    const faq = '<script type="application/ld+json">{"@type":"FAQPage","mainEntity":[{"@type":"Question","name":"Q?"}]}</script>';
    expect(await read(fixture("question-stackoverflow").replace("</head>", `${faq}</head>`), SO)).toBeUndefined();
    const recipe = '<script type="application/ld+json">{"@type":"Recipe","name":"Kettle tea","recipeIngredient":["water"]}</script>';
    expect(await read(fixture("question-stackoverflow").replace("</head>", `${recipe}</head>`), SO)).toMatchObject({ type: "recipe" });
    const paper = '<meta name="citation_title" content="Why does my kettle timer ring twice?"><meta name="citation_author" content="Wren Holloway"><meta name="citation_doi" content="10.5555/kettle-1">';
    expect(await read(fixture("question-stackoverflow").replace("</head>", `${paper}</head>`), SO)).toMatchObject({ type: "paper" });
    const article = '<script type="application/ld+json">{"@type":"Article","headline":"Why does my kettle timer ring twice?"}</script>';
    expect(await read(fixture("question-discourse").replace("</head>", `${article}</head>`), "https://meta.discourse.org/t/descale-a-kettle-without-vinegar/412345")).toMatchObject({ type: "question" });
  });

  test("on Stack Exchange, a question that names itself nowhere the page shows ties by the id in the address", async () => {
    const unnamed = edit(fixture("question-stackoverflow"), ["<title>python - Why does my kettle timer ring twice? - Stack Overflow</title>", "<title>Stack Overflow</title>"], ['<h1 itemprop="name" class=', '<h1 class=']);
    expect(await read(unnamed, SO)).toMatchObject({ type: "question", author: "Wren Holloway", tags: ["python", "multithreading", "timer"] });
    expect(await read(unnamed, "https://stackoverflow.com/questions/79123557/why-does-my-oven-timer-skip-a-minute")).toBeUndefined();
    expect(await read(unnamed, "https://example.com/questions/79123456")).toBeUndefined();
  });
});

describe("discussions, from markup reduced from real pages", () => {
  const LOBSTERS = "https://lobste.rs/s/k3vq9z/where_glass_floats_drift_after_storm";
  const LOBSTERS_ASK = "https://lobste.rs/s/p8wd2m/what_are_you_building_this_weekend";
  const DISCOURSE = "https://forum.example/t/which-bench-vise-for-a-small-shop/2048";
  const FLARUM = "https://community.example/d/7124-glue-up-order-for-a-frame-and-panel-door";
  const TABLE = "https://oldshop.example/viewtopic.php?t=4410";
  const FORUM = "https://bench.example/threads/restoring-a-rusted-hand-plane.3301/";
  const HACKER_NEWS = expectations("hackernews");
  const edit = (html: string, ...pairs: [string, string][]) =>
    pairs.reduce((out, [from, to]) => {
      expect(out, from).toContain(from);
      return out.replaceAll(from, to);
    }, html);
  async function pageText(html: string, address: string): Promise<{ text: string; read: string; details: BookmarkDetails | undefined }> {
    const loaded = await load(html);
    const { text: read } = readPage(loaded);
    return { ...(await captured(html, address)), read };
  }

  test("Hacker News item pages read as before: a story, an Ask HN item, and a long thread are the posts their addresses name", async () => {
    for (const page of ["item-story", "item-ask", "item-long"]) {
      const address = HACKER_NEWS[page]?.address as string;
      expect(await read(post("hackernews", page), address), page).toBeUndefined();
      expect((await captured(post("hackernews", page), address)).details?.type, page).toBe("post");
    }
  });

  test("a Lobsters link story: its submitter, time, tags, votes, comment count, and the linked host", async () => {
    expect(await page("discussion-lobsters-story", LOBSTERS)).toEqual({
      type: "discussion",
      author: "saltmarsh",
      published: Date.UTC(2026, 11, 1, 14, 22, 8),
      tags: ["science", "history"],
      comments: 2,
      score: 31,
      linkHost: "drift.example",
    });
    expect(await page("discussion-lobsters-story", "https://lobste.rs/s/k3vq9z")).toMatchObject({ type: "discussion", linkHost: "drift.example" });
  });

  test("a Lobsters text story: its text with its code lines, its tags, and no linked host", async () => {
    expect(await page("discussion-lobsters-ask", LOBSTERS_ASK)).toEqual({
      type: "discussion",
      body: [
        { text: "Tell us what you are building this weekend, and ask for help or feedback." },
        { text: "My plan is a tiny log parser:" },
        { text: 'for line in open("bench.log"):\n    day, task = line.split("  ", 1)', code: true },
        { text: "Doing nothing at all counts too." },
      ],
      author: "fernvale",
      published: Date.UTC(2026, 10, 30, 16, 5, 10),
      tags: ["ask", "programming"],
      comments: 43,
      score: 17,
    });
  });

  test("Lobsters: the front page, a comment's page, a tag's page, and another story's id give nothing", async () => {
    expect(await page("discussion-lobsters-front", "https://lobste.rs/")).toBeUndefined();
    expect(await page("discussion-lobsters-story", "https://lobste.rs/c/q2w8ne")).toBeUndefined();
    expect(await page("discussion-lobsters-front", "https://lobste.rs/t/science")).toBeUndefined();
    expect(await page("discussion-lobsters-story", "https://lobste.rs/s/zz9zz9/other")).toBeUndefined();
  });

  test("a Discourse topic's crawler markup: the opening post with its code, author, day, category, tags, and likes", async () => {
    expect(await page("discussion-discourse", DISCOURSE)).toEqual({
      type: "discussion",
      body: [
        { text: "My shop is a corner of the garage, about two meters of bench. I want one vise that holds boards for planing and small parts for filing." },
        { text: "I sketched the mount like this:" },
        { text: "bench edge\n  |-- 12 mm plywood spacer\n  |-- vise jaw (150 mm)", code: true },
        { text: "Leg vise, quick-release, or a cheap face vise to start?" },
      ],
      author: "plumbline",
      published: Date.UTC(2026, 11, 1, 14, 22, 8),
      forum: "Tools",
      tags: ["vises", "benches"],
      score: 6,
    });
  });

  test("a Flarum topic's JSON-LD: the opening post, author, day, comment count, and likes", async () => {
    expect(await page("discussion-flarum", FLARUM)).toEqual({
      type: "discussion",
      body: [
        { text: "I glue the rails into the stiles first, then slide the panel in, and the panel binds every time." },
        { text: "What order do you use? I dry-fit with:" },
        { text: "rails -> stiles -> panel" },
      ],
      author: "hidejoint",
      published: Date.UTC(2026, 10, 28, 9, 12, 44),
      comments: 2,
      score: 5,
    });
  });

  test("a board that names the thread as its page's main entity, with no address of its own, reads at any address", async () => {
    expect(await page("discussion-forum", "https://bench.example/threads/restoring-a-rusted-hand-plane.3301/")).toEqual({
      type: "discussion",
      body: [{ text: "Found a No. 4 at a yard sale, covered in rust." }, { text: "I soaked it in vinegar overnight. Is that too harsh for the sole?" }],
      author: "irongrain",
      published: Date.UTC(2026, 10, 30, 16, 5, 10),
      forum: "Hand Tools",
      comments: 4,
      score: 12,
    });
  });

  test("a later page of a thread, a reply's permalink, a listing, and another thread's address give nothing", async () => {
    expect(await page("discussion-flarum", `${FLARUM}?page=2`)).toBeUndefined();
    expect(await page("discussion-flarum", `${FLARUM}/21`)).toBeUndefined();
    expect(await page("discussion-flarum", `${FLARUM}/2#post-90211`)).toBeUndefined();
    expect(await page("discussion-discourse", `${DISCOURSE}/3`)).toBeUndefined();
    expect(await page("discussion-discourse", `${DISCOURSE}?page=2`)).toBeUndefined();
    expect(await page("discussion-forum", "https://bench.example/threads/restoring-a-rusted-hand-plane.3301/?page=2")).toBeUndefined();
    expect(await page("discussion-discourse-listing", "https://forum.example/c/tools/7")).toBeUndefined();
    expect(await page("discussion-flarum", "https://community.example/d/7150-drawbore-pins-steel-or-oak")).toBeUndefined();
  });

  test("a single-page app whose data still names the thread it showed first, under another title and address, gives nothing", async () => {
    expect(await page("discussion-flarum-moved", "https://community.example/d/7150-drawbore-pins-steel-or-oak")).toBeUndefined();
    expect(await page("discussion-flarum-moved", FLARUM)).toBeUndefined();
  });

  test("a thread's page keeps the reader's text whole, with the opening post before it only where the reader's text lacks it", async () => {
    const ask = await pageText(fixture("discussion-lobsters-ask"), LOBSTERS_ASK);
    expect(ask.details?.type).toBe("discussion");
    expect(ask.text).toBe(ask.read);
    const table = await pageText(fixture("discussion-table"), TABLE);
    expect(table.details?.type).toBe("discussion");
    expect(table.text.endsWith(table.read)).toBe(true);
    expect(table.text.split("\n").filter((line) => line.startsWith(" "))).toEqual(["  hone on 1000", "    roll burr at 5 degrees"]);
    const flarum = await pageText(fixture("discussion-flarum"), FLARUM);
    expect(flarum.text).toBe(flarum.read);
    expect(flarum.text).toContain("Panel first, always.");
  });

  test("a recipe, product, repository, video, paper, or question outranks a discussion, and a discussion outranks an article", async () => {
    const at = (extra: string) => edit(fixture("discussion-flarum"), ["</head>", `${extra}</head>`]);
    const recipe = '<script type="application/ld+json">{"@type":"Recipe","name":"Hide glue","recipeIngredient":["glue"]}</script>';
    expect(await read(at(recipe), FLARUM)).toMatchObject({ type: "recipe" });
    const paper = '<meta name="citation_title" content="Glue-up order for a frame and panel door"><meta name="citation_author" content="Ana Ferro"><meta name="citation_doi" content="10.5555/glue-1">';
    expect(await read(at(paper), FLARUM)).toMatchObject({ type: "paper" });
    const question = `<script type="application/ld+json">{"@type":"QAPage","mainEntity":{"@type":"Question","name":"Glue-up order for a frame and panel door","text":"Q","answerCount":1}}</script>`;
    expect(await read(at(question), FLARUM)).toMatchObject({ type: "question" });
    const video = `<script type="application/ld+json">{"@type":"VideoObject","name":"Glue-up","url":"${FLARUM}","uploadDate":"2026-11-28","duration":"PT4M"}</script>`;
    expect(await read(at(video), FLARUM)).toMatchObject({ type: "video" });
    // The Flarum thread names itself only by its address, so an article node outranks it; an article read from meta elements alone doesn't.
    const article = '<script type="application/ld+json">{"@type":"Article","headline":"Glue-up order for a frame and panel door","author":{"@type":"Person","name":"Ana Ferro"}}</script>';
    expect(await read(at(article), FLARUM)).toMatchObject({ type: "article", authors: ["Ana Ferro"] });
    const meta = edit(fixture("discussion-flarum"), ['<meta property="og:type" content="website">', '<meta property="og:type" content="article">']);
    expect(await read(meta, FLARUM)).toMatchObject({ type: "discussion" });
    // The forum declares its thread as the page's main entity, which outranks an article the page doesn't declare.
    const forum = (extra: string) => edit(fixture("discussion-forum"), ["</head>", `${extra}</head>`]);
    expect(await read(forum('<script type="application/ld+json">{"@type":"Article","headline":"Restoring a rusted hand plane","author":{"@type":"Person","name":"Ana Ferro"}}</script>'), FORUM)).toMatchObject({ type: "discussion" });
    expect(await read(forum(`<script type="application/ld+json">{"@type":"BlogPosting","headline":"Restoring a rusted hand plane","author":{"@type":"Person","name":"Ana Ferro"},"mainEntityOfPage":"${FORUM}"}</script>`), FORUM)).toMatchObject({ type: "article" });
  });

  test("a Lobsters link item's page text holds the target's address after its title, and its details only the host", async () => {
    const story = await pageText(fixture("discussion-lobsters-story"), LOBSTERS);
    expect(story.details).toMatchObject({ type: "discussion", linkHost: "drift.example" });
    expect(JSON.stringify(story.details)).not.toContain("kelpline");
    expect(story.text).toContain("\nWhere glass floats drift after a storm\nhttps://drift.example/notes/kelpline-charts\nscience\n");
    const ask = await pageText(fixture("discussion-lobsters-ask"), LOBSTERS_ASK);
    expect(ask.text).not.toContain("https://");
  });
});

describe("books, movies, podcasts, and music, from markup reduced from real pages", () => {
  const GOODREADS = "https://www.goodreads.com/book/show/91234567-the-salt-lantern";
  const LETTERBOXD = "https://letterboxd.com/film/tidewater-lights/";
  const RT = "https://www.rottentomatoes.com/m/tidewater_lights";
  const EPISODE = "https://www.themoviedb.org/tv/240117-harbor-watch/season/2/episode/5";
  const SERIES = "https://www.themoviedb.org/tv/240117-harbor-watch";
  const ALBUM = "https://lanternmoth.bandcamp.com/album/harbor-lights";
  const TRACK = "https://lanternmoth.bandcamp.com/track/bellbuoy";
  const PODCAST = "https://nightshift.example/podcast/the-lighthouse-keepers-two-nights-on-the-last-manned-light/";
  async function pageText(html: string, address: string): Promise<{ text: string; reader: string; details: BookmarkDetails | undefined }> {
    const loaded = await load(html);
    const { text: reader, article } = readPage(loaded);
    const details = prepareDetails(readDetails(loaded, article, DETAILS_BUDGET_MS, () => performance.now(), address), address);
    return { text: detailsPageText(details, reader, article), reader, details };
  }

  test("Goodreads: the book its og:type declares, with its author, ISBN, pages, format, and rating, and the reader's text whole", async () => {
    expect(await page("book-goodreads", GOODREADS)).toEqual({ type: "book", authors: ["Mara Quillon"], isbn: "9781555550127", pages: 412, format: "Hardcover", rating: { value: 4.12, best: 5, count: 18234 } });
    const { text, reader } = await pageText(fixture("book-goodreads"), GOODREADS);
    expect(text).toBe(reader);
    expect(await page("book-goodreads", "https://www.goodreads.com/book/show/1-other")).toBeUndefined();
  });

  test("a publisher's page that sells the book, a retailer's Product and Book, a review of the book, and an author's page read as they did before books", async () => {
    expect(await page("book-publisher", "https://www.penguinrandomhouse.com/books/735512/orchard-weather-anniversary-edition-by-tobin-varga/")).toMatchObject({ type: "product", price: { amount: 18 } });
    expect(await page("book-retailer", "https://bookshop.org/p/books/the-salt-lantern-mara-quillon/5a1b2c3d4e5f6071?ean=9781555550127")).toMatchObject({ type: "product", gtin: "09781555550127" });
    expect(await page("book-review", "https://ledger.example/books/2025/03/salt-lantern-review")).toMatchObject({ type: "article", authors: ["Ines Okafor"] });
    expect(await page("book-author", "https://www.goodreads.com/author/show/5551234.Mara_Quillon")).toBeUndefined();
  });

  test("Letterboxd: the film in a commented CDATA section, its first 20 actors, runtime in minutes, and rating; its text already holds the description", async () => {
    const film = await page("movie-letterboxd", LETTERBOXD);
    expect(film).toMatchObject({ type: "movie", kind: "movie", directors: ["Anouk Delacroix-Fenn"], date: "2024-09-12", runtime: 118, genres: ["Drama", "Romance"], rating: { value: 4.1, best: 5, count: 38211 } });
    expect(film?.type === "movie" && film.cast).toHaveLength(20);
    const { text, reader } = await pageText(fixture("movie-letterboxd"), LETTERBOXD);
    expect(text).toBe(reader);
  });

  test("Rotten Tomatoes: a score out of 100 and a content rating; the description goes before the reader's text, which stays whole", async () => {
    expect(await page("movie-rottentomatoes", RT)).toMatchObject({ type: "movie", kind: "movie", contentRating: "PG-13", rating: { value: 91, best: 100, count: 212 } });
    const { text, reader, details } = await pageText(fixture("movie-rottentomatoes"), RT);
    const description = details?.type === "movie" ? details.description : undefined;
    expect(description).toMatch(/^Discover reviews/);
    expect(text).toBe(`${description}\n${reader}`);
  });

  test("TMDB: an episode's series, season, and number, and a series as a series", async () => {
    expect(await page("movie-tmdb-episode", EPISODE)).toEqual({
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
    expect(await page("movie-tmdb-series", SERIES)).toMatchObject({ type: "movie", kind: "series", date: "2024-01-14", rating: { value: 7.9, best: 10, count: 611 } });
  });

  test("a series no og:type declares and a season's page give nothing", async () => {
    expect(await page("movie-netflix", "https://www.netflix.com/title/81990012")).toBeUndefined();
    expect(await page("movie-season", "https://www.themoviedb.org/tv/240117-harbor-watch/season/2")).toBeUndefined();
  });

  test("Bandcamp: an album's artist, day, and track names from its item list, and a track's album and length", async () => {
    expect(await page("music-bandcamp-album", ALBUM)).toEqual({
      type: "music",
      kind: "album",
      artists: ["Lantern Moth"],
      date: "2025-02-14",
      trackCount: 12,
      tracks: ["Low Tide Static", "Gull Choir", "Bellbuoy", "Saltglass", "The Long Crossing", "Fog Signal", "Night Ferry", "Harbor Lights (Reprise)", "Kelp Forest", "Breakwater", "Driftwood Radio", "Last Boat Home"],
    });
    expect(await page("music-bandcamp-track", TRACK)).toEqual({ type: "music", kind: "track", artists: ["Lantern Moth"], album: "Harbor Lights", date: "2025-02-14", duration: 245 });
    const { text, reader } = await pageText(fixture("music-bandcamp-album"), ALBUM);
    expect(text).toBe(reader);
  });

  test("a release sold as a product stays a product, and a chart and an undeclared release give nothing", async () => {
    expect(await page("music-discogs", "https://www.discogs.com/release/30011223-Lantern-Moth-Harbor-Lights")).toMatchObject({ type: "product", lowPrice: 24.99 });
    expect(await page("music-chart", "https://charts.example/ambient/weekly")).toBeUndefined();
    expect(await page("music-musicbrainz", "https://musicbrainz.org/release/7a1c0f52-3b0e-4d4a-9f8e-2c5d1e6b7a90")).toBeUndefined();
  });

  test("a WordPress podcast plugin's episode, which its WebPage names, with its show and day; the reader's text of more than 100 words stays the page text without the excerpt", async () => {
    const description = "We spend two nights with the last keepers on the coast, and learn what a fog signal sounds like from inside. […]";
    expect(await page("podcast-wordpress", PODCAST)).toEqual({ type: "podcast", kind: "episode", show: "Night Shift", date: "2026-09-11", description });
    const { text, reader } = await pageText(fixture("podcast-wordpress"), PODCAST);
    expect(text).toBe(reader);
    const short = fixture("podcast-wordpress").replace(/<p>Wren Halvorsen[\s\S]*?<\/ul>/u, "");
    const trimmed = await pageText(short, PODCAST);
    expect(trimmed.text).toBe(`${description}\n${trimmed.reader}`);
  });

  test("a show's own page reads as the show; an episode its page doesn't declare gives nothing", async () => {
    expect(await page("podcast-show", "https://nightshift.example/")).toEqual({ type: "podcast", kind: "show", hosts: ["Ada Loom"], description: "Stories from people who work while you sleep: keepers, bakers, nurses, and the last bus driver." });
    expect(await page("podcast-rsscom", "https://rss.com/podcasts/small-hours/3112408/")).toBeUndefined();
  });

  test("microdata: a book the page's og:type declares", async () => {
    const html = `<!DOCTYPE html><html><head><title>The Salt Lantern | Books</title><meta property="og:type" content="book"><meta property="og:url" content="${GOODREADS}"><meta property="book:isbn" content="978-1-55555-012-7"></head><body><div itemscope itemtype="https://schema.org/Book"><h1 itemprop="name">The Salt Lantern</h1><span itemprop="author" itemscope itemtype="https://schema.org/Person"><span itemprop="name">Mara Quillon</span></span><span itemprop="numberOfPages">412</span></div></body></html>`;
    expect(await read(html, GOODREADS)).toEqual({ type: "book", authors: ["Mara Quillon"], isbn: "9781555550127", pages: 412 });
  });

  test("hostile media: 10,000 authors, markup and invisible characters, bad ISBNs and lengths, a script that isn't JSON inside CDATA, and several main entities", async () => {
    const ld = (data: unknown, title = "The Salt Lantern") =>
      `<!DOCTYPE html><html><head><title>${title}</title><meta property="og:type" content="books.book"><meta property="og:url" content="${GOODREADS}"><script type="application/ld+json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script></head><body><h1>${title}</h1></body></html>`;
    const authors = Array.from({ length: 10_000 }, (_, i) => ({ "@type": "Person", name: `A${i}` }));
    const many = await read(ld({ "@type": "Book", name: "The Salt Lantern", author: authors, isbn: "9781555550128", numberOfPages: -3, description: "<p>Hidden\u202E text\u200B <b>here</b></p><script>alert(1)</script>" }), GOODREADS);
    expect(many).toEqual({ type: "book", authors: ["A0", "A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9"], description: "Hidden text here\nalert(1)" });
    expect(await read(ld({ "@type": "WebPage", mainEntity: [{ "@type": "Book", name: "The Salt Lantern" }, { "@type": "Book", name: "The Salt Lantern", isbn: "9795555550124" }] }), GOODREADS)).toBeUndefined();
    const movie = `<!DOCTYPE html><html><head><title>Tidewater Lights</title><meta property="og:type" content="video.movie"><meta property="og:url" content="${LETTERBOXD}"><script type="application/ld+json">/* <![CDATA[ */ {"@type":"Movie","name":"Tidewater Lights", /* ]]> */</script></head><body><h1>Tidewater Lights</h1></body></html>`;
    expect(await read(movie, LETTERBOXD)).toBeUndefined();
    const garbage = movie.replace('{"@type":"Movie","name":"Tidewater Lights", ', '{"@type":"Movie","name":"Tidewater Lights","duration":"forever","dateCreated":"1994-13-45","director":{"@type":"Person","name":"https://evil.example"}}');
    expect(await read(garbage, LETTERBOXD)).toEqual({ type: "movie", kind: "movie" });
  });
});

describe("events, places, apps, and jobs, from markup reduced from real pages", () => {
  const EVENTBRITE = "https://www.eventbrite.com/e/harbor-arts-winter-showcase-tickets-1987654321098";
  const LUMA = "https://luma.com/k3x9q2wd";
  const VENUE = "https://harborshall.example/event/lantern-moth-2/harbors-hall/austin-texas/";
  const HOTEL = "https://gullwinghotels.example/gullwing-wharf";
  const RESTAURANT = "https://tidepantry.example/";
  const MSSTORE = "https://apps.microsoft.com/detail/9nlant3rn0tw?hl=en-US&gl=US";
  const ASHBY = "https://jobs.ashbyhq.com/lanternlabs/7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  async function pageText(html: string, address: string): Promise<{ text: string; reader: string; details: BookmarkDetails | undefined }> {
    const loaded = await load(html);
    const { text: reader, article } = readPage(loaded);
    const details = prepareDetails(readDetails(loaded, article, DETAILS_BUDGET_MS, () => performance.now(), address), address);
    return { text: detailsPageText(details, reader, article), reader, details };
  }

  test("Eventbrite: the event its own address names, in its own offset, without a venue that reads as a street address; the reader's text already holds the description", async () => {
    expect(await page("event-eventbrite", EVENTBRITE)).toEqual({
      type: "event",
      start: "2026-12-12T19:30-06:00",
      end: "2026-12-12T23:00-06:00",
      locality: "Austin",
      region: "TX",
      country: "US",
      attendance: "offline",
      status: "scheduled",
      organizer: "Harbor Arts Collective",
      price: { min: 15, max: 40, currency: "USD" },
      description: "An evening of new work from the collective's winter residents, with live music after.",
    });
    const { text, reader } = await pageText(fixture("event-eventbrite"), EVENTBRITE);
    expect(text).toBe(reader);
    expect(await page("event-eventbrite", "https://www.eventbrite.com/e/other-tickets-1")).toBeUndefined();
  });

  test("Luma: an organizer that is a person keeps only the name, never an email or a phone; a plain place names no venue", async () => {
    const event = await page("event-luma", LUMA);
    expect(event).toEqual({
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
    expect(JSON.stringify(event)).not.toMatch(/@|555/u);
  });

  test("a venue's own page: an offset written without a colon, a plain place's name left out, and a free ticket; Meetup's event with a city only", async () => {
    expect(await page("event-venue", VENUE)).toEqual({ type: "event", start: "2027-04-02T20:00-05:00", price: { min: 0 } });
    expect(await page("event-meetup", "https://www.meetup.com/lantern-js/events/312345678/")).toMatchObject({ type: "event", start: "2026-12-16T18:15-06:00", locality: "Austin", organizer: "Lantern JS" });
  });

  test("a conference's home whose event names no address of its own, and a listing of events, read as they did before events", async () => {
    expect(await page("event-conference", "https://lanternconf.example/")).toBeUndefined();
    expect(await page("event-listing", "https://www.eventbrite.com/d/tx--austin/music/")).toBeUndefined();
  });

  test("a hotel the page names as its main entity, whose bar names it as its container: its street and phone, never its email or position", async () => {
    const hotel = await page("place-hotel", HOTEL);
    expect(hotel).toEqual({ type: "place", kind: "hotel", street: "40 Wharf Lane", locality: "Austin", region: "TX", postalCode: "78701", country: "US", phone: "+1-512-555-0142" });
    expect(JSON.stringify(hotel)).not.toMatch(/@|30\.26|97\.74/u);
  });

  test("a restaurant's own home: its hours, cuisines, price range, and rating; neither its email nor its founder", async () => {
    const place = await page("place-restaurant", RESTAURANT);
    expect(place).toEqual({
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
    expect(JSON.stringify(place)).not.toMatch(/@|Mara/u);
  });

  test("a restaurant only its Open Graph properties describe, without the email they name", async () => {
    expect(await page("place-og", "https://lanternnoodle.example/")).toEqual({ type: "place", kind: "restaurant", street: "301 Lamp Street", locality: "Austin", region: "TX", country: "United States", phone: "+1 512 555 0123", cuisines: ["Noodles"], priceRange: "$$" });
    expect(await page("place-og", "https://lanternnoodle.example/menu")).toBeUndefined();
  });

  test("a blog post with its business in the data, a chain's home that describes a branch, a review, and a list of places read as they did before places", async () => {
    expect(await page("place-restaurant-post", "https://tidepantry.example/blog/winter-soup-week/")).toMatchObject({ type: "article", headline: "Winter Soup Week" });
    expect(await page("place-restaurant-branch", "https://quillbakery.example/")).toBeUndefined();
    expect(await page("place-review", "https://harboreats.example/2026/11/tide-pantry-review/")).toMatchObject({ type: "article" });
    expect(await page("place-listing", "https://harborguide.example/austin/noodles")).toBeUndefined();
  });

  test("the Microsoft Store: the app its address names, without its query; its description goes before the reader's short text", async () => {
    expect(await page("app-msstore", MSSTORE)).toEqual({
      type: "app",
      kind: "app",
      developer: "Lantern Labs",
      platforms: ["Windows 10"],
      category: "Productivity",
      price: 0,
      rating: { value: 4.4, best: 5, count: 1834 },
      description: "Write notes that fold into outlines. Tidewriter keeps every note on your device and syncs only when you ask.\n\nFold any heading, drag sections to reorder them, and export to Markdown.",
    });
    const { text, reader, details } = await pageText(fixture("app-msstore"), MSSTORE);
    expect(details?.type === "app" && details.description).toBeTruthy();
    expect(text.startsWith("Write notes that fold into outlines.")).toBe(true);
    expect(text.endsWith(reader)).toBe(true);
  });

  test("an app's own home reads as the app; its docs, a store whose data names another address, a game sold as a product, and a chart read as they did before apps", async () => {
    expect(await page("app-home", "https://tidewriter.example/")).toMatchObject({ type: "app", kind: "app", developer: "Lantern Labs", platforms: ["Mac", "Linux", "Windows"], price: 0 });
    expect(await page("app-docs", "https://tidewriter.example/docs/getting-started")).toMatchObject({ type: "article" });
    expect(await page("app-googleplay", "https://play.google.com/store/apps/details?id=example.lanternlabs.tidewriter&hl=en_US")).toBeUndefined();
    expect(await page("app-itch", "https://lanternmoth.itch.io/gull-choir")).toMatchObject({ type: "product" });
    expect(await page("app-chart", "https://apps.microsoft.com/collections/top-free-productivity?hl=en-US&gl=US")).toBeUndefined();
  });

  test("Ashby: salary, remote areas, and a closing time; never the recruiter's contact", async () => {
    const job = await page("job-ashby", ASHBY);
    expect(job).toEqual({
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
    expect(JSON.stringify(job)).not.toMatch(/@|Dana|555/u);
  });

  test("Lever, Workable, and a company's own careers page with an escaped description", async () => {
    expect(await page("job-lever", "https://jobs.lever.co/lanternlabs/5f0c2a1e-1b2c-4d3e-8f90-1234567890ab")).toMatchObject({ type: "job", organization: "Lantern Labs", locations: [{ locality: "London, United Kingdom" }], employment: ["full-time"], posted: "2026-11-12" });
    expect(await page("job-workable", "https://apply.workable.com/lanternlabs/j/1A2B3C4D5E/")).toMatchObject({ type: "job", organization: "Lantern Labs", remote: true, employment: ["full-time"] });
    const company = await page("job-company", "https://careers.lanternlabs.example/us/en/job/R172001/Product-Manager");
    expect(company).toMatchObject({ type: "job", organization: "Lantern Labs", locations: [{ locality: "Austin", region: "Texas", country: "United States of America" }] });
    expect(company?.type === "job" && company.description).toMatch(/^Are you motivated by quiet nights\?\n/u);
  });

  test("Greenhouse's Open Graph properties, a board of postings, and news about hiring read as they did before jobs", async () => {
    expect(await page("job-greenhouse", "https://job-boards.greenhouse.io/lanternlabs/jobs/4567890123")).toBeUndefined();
    expect(await page("job-board", "https://harborjobs.example/search?q=engineer&l=austin")).toBeUndefined();
    expect(await page("job-news", "https://harborbusiness.example/2026/12/lantern-labs-hiring/")).toMatchObject({ type: "article", headline: "Lantern Labs is hiring 40 engineers in Austin" });
  });
});

describe("an event, a place, an app, or a job reads only on its own page", () => {
  const LOREM = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. ".repeat(12).trim();
  const html = (markup: string) => `<!doctype html><html><head><meta charset=utf-8>${markup}`;
  const RESTAURANT = `"@type": "Restaurant", "name": "Lantern Cafe", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}`;
  /** Each page's name, address, markup after the charset, and the type it reads as. */
  const SITE_PAGES: [string, string, string, BookmarkDetails["type"] | undefined][] = [
    ["real-rest-recipe", "https://lantern.example/recipes/tomato-soup/", `<title>Tomato Soup – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}, {"@type": "Recipe", "name": "Tomato Soup", "recipeIngredient": ["tomato", "salt"], "recipeInstructions": ["Cook it.", "Eat it."], "author": {"@id": "https://lantern.example/#organization"}}]}</script></head><body><article><h1>Tomato Soup</h1><p>${LOREM}</p></article></body></html>`, "recipe"],
    ["real-rest-post", "https://lantern.example/blog/new-spring-menu/", `<title>Our new spring menu – Lantern Cafe</title><meta property="og:type" content="article"><meta property="og:url" content="https://lantern.example/blog/new-spring-menu/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}, {"@type": "WebPage", "@id": "https://lantern.example/blog/new-spring-menu/#webpage", "url": "https://lantern.example/blog/new-spring-menu/", "name": "Our new spring menu \\u2013 Lantern Cafe", "about": {"@id": "https://lantern.example/#organization"}, "isPartOf": {"@id": "https://lantern.example/#website"}}, {"@type": "BlogPosting", "headline": "Our new spring menu", "author": {"@type": "Person", "name": "Chef"}, "datePublished": "2026-03-01", "mainEntityOfPage": {"@id": "https://lantern.example/blog/new-spring-menu/#webpage"}, "publisher": {"@id": "https://lantern.example/#organization"}}]}</script></head><body><article><h1>Our new spring menu</h1><p>${LOREM}</p></article></body></html>`, "article"],
    ["real-rest-post-careless-meop", "https://lantern.example/blog/new-spring-menu/", `<title>Our new spring menu – Lantern Cafe</title><meta property="og:type" content="article"><meta property="og:url" content="https://lantern.example/blog/new-spring-menu/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup", "mainEntityOfPage": "https://lantern.example/blog/new-spring-menu/"}, {"@type": "WebPage", "@id": "https://lantern.example/blog/new-spring-menu/#webpage", "url": "https://lantern.example/blog/new-spring-menu/", "name": "Our new spring menu \\u2013 Lantern Cafe", "about": {"@id": "https://lantern.example/#organization"}, "isPartOf": {"@id": "https://lantern.example/#website"}}, {"@type": "BlogPosting", "headline": "Our new spring menu", "author": {"@type": "Person", "name": "Chef"}, "datePublished": "2026-03-01", "mainEntityOfPage": {"@id": "https://lantern.example/blog/new-spring-menu/#webpage"}, "publisher": {"@id": "https://lantern.example/#organization"}}]}</script></head><body><article><h1>Our new spring menu</h1><p>${LOREM}</p></article></body></html>`, "article"],
    ["real-rest-post-careless-meop-id", "https://lantern.example/blog/new-spring-menu/", `<title>Our new spring menu – Lantern Cafe</title><meta property="og:type" content="article"><meta property="og:url" content="https://lantern.example/blog/new-spring-menu/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup", "mainEntityOfPage": {"@id": "https://lantern.example/blog/new-spring-menu/#webpage"}}, {"@type": "WebPage", "@id": "https://lantern.example/blog/new-spring-menu/#webpage", "url": "https://lantern.example/blog/new-spring-menu/", "name": "Our new spring menu \\u2013 Lantern Cafe", "about": {"@id": "https://lantern.example/#organization"}, "isPartOf": {"@id": "https://lantern.example/#website"}}, {"@type": "BlogPosting", "headline": "Our new spring menu", "author": {"@type": "Person", "name": "Chef"}, "datePublished": "2026-03-01", "mainEntityOfPage": {"@id": "https://lantern.example/blog/new-spring-menu/#webpage"}, "publisher": {"@id": "https://lantern.example/#organization"}}]}</script></head><body><article><h1>Our new spring menu</h1><p>${LOREM}</p></article></body></html>`, "article"],
    ["real-rest-post-careless-meop-noarticle", "https://lantern.example/blog/new-spring-menu/", `<title>Our new spring menu – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup", "mainEntityOfPage": "https://lantern.example/blog/new-spring-menu/"}, {"@type": "WebPage", "@id": "https://lantern.example/blog/new-spring-menu/#webpage", "url": "https://lantern.example/blog/new-spring-menu/", "name": "Our new spring menu \\u2013 Lantern Cafe", "about": {"@id": "https://lantern.example/#organization"}, "isPartOf": {"@id": "https://lantern.example/#website"}}]}</script></head><body><article><h1>Our new spring menu</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-rest-post-noarticle", "https://lantern.example/blog/new-spring-menu/", `<title>Our new spring menu – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}, {"@type": "WebPage", "@id": "https://lantern.example/blog/new-spring-menu/#webpage", "url": "https://lantern.example/blog/new-spring-menu/", "name": "Our new spring menu \\u2013 Lantern Cafe", "about": {"@id": "https://lantern.example/#organization"}, "isPartOf": {"@id": "https://lantern.example/#website"}}]}</script></head><body><article><h1>Our new spring menu</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-rest-post-noarticle-webpage-mainentity", "https://lantern.example/blog/new-spring-menu/", `<title>Our new spring menu – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}, {"@type": "WebPage", "@id": "https://lantern.example/blog/new-spring-menu/#webpage", "url": "https://lantern.example/blog/new-spring-menu/", "name": "Our new spring menu \\u2013 Lantern Cafe", "about": {"@id": "https://lantern.example/#organization"}, "isPartOf": {"@id": "https://lantern.example/#website"}, "mainEntity": {"@id": "https://lantern.example/#organization"}}]}</script></head><body><article><h1>Our new spring menu</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-rest-post-noarticle-og-biz", "https://lantern.example/blog/new-spring-menu/", `<title>Our new spring menu – Lantern Cafe</title><meta property="og:type" content="business.business"><meta property="og:url" content="https://lantern.example/blog/new-spring-menu/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}, {"@type": "WebPage", "@id": "https://lantern.example/blog/new-spring-menu/#webpage", "url": "https://lantern.example/blog/new-spring-menu/", "name": "Our new spring menu \\u2013 Lantern Cafe", "about": {"@id": "https://lantern.example/#organization"}, "isPartOf": {"@id": "https://lantern.example/#website"}}]}</script></head><body><article><h1>Our new spring menu</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-rest-post-og-biz-only-meta", "https://lantern.example/blog/new-spring-menu/", `<title>Our new spring menu – Lantern Cafe</title><meta property="og:type" content="business.business"><meta property="og:url" content="https://lantern.example/blog/new-spring-menu/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"><meta property="business:contact_data:phone_number" content="(512) 555-0177"><meta property="business:contact_data:email" content="hi@lantern.example"></head><body><article><h1>Our new spring menu</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-rest-og-biz-contact", "https://lantern.example/contact/", `<title>Contact – Lantern Cafe</title><meta property="og:type" content="business.business"><meta property="og:url" content="https://lantern.example/contact/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Contact</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-place-meta-only-contact", "https://lantern.example/contact/", `<title>Contact – Lantern Cafe</title><meta property="og:type" content="place"><meta property="og:url" content="https://lantern.example/contact/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"></head><body><article><h1>Contact</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-plain-contact", "https://lantern.example/contact/", `<title>Contact – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Contact</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-biz-about", "https://lantern.example/about/", `<title>About us – Lantern Cafe</title><meta property="og:type" content="business.business"><meta property="og:url" content="https://lantern.example/about/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>About us</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-place-meta-only-about", "https://lantern.example/about/", `<title>About us – Lantern Cafe</title><meta property="og:type" content="place"><meta property="og:url" content="https://lantern.example/about/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"></head><body><article><h1>About us</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-plain-about", "https://lantern.example/about/", `<title>About us – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>About us</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-biz-404", "https://lantern.example/nope/", `<title>Page not found – Lantern Cafe</title><meta property="og:type" content="business.business"><meta property="og:url" content="https://lantern.example/nope/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Page not found</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-place-meta-only-404", "https://lantern.example/nope/", `<title>Page not found – Lantern Cafe</title><meta property="og:type" content="place"><meta property="og:url" content="https://lantern.example/nope/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"></head><body><article><h1>Page not found</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-plain-404", "https://lantern.example/nope/", `<title>Page not found – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Page not found</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-biz-menu", "https://lantern.example/menu/", `<title>Menu – Lantern Cafe</title><meta property="og:type" content="business.business"><meta property="og:url" content="https://lantern.example/menu/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Menu</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-place-meta-only-menu", "https://lantern.example/menu/", `<title>Menu – Lantern Cafe</title><meta property="og:type" content="place"><meta property="og:url" content="https://lantern.example/menu/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"></head><body><article><h1>Menu</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-plain-menu", "https://lantern.example/menu/", `<title>Menu – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Menu</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-biz-privacy", "https://lantern.example/privacy/", `<title>Privacy Policy – Lantern Cafe</title><meta property="og:type" content="business.business"><meta property="og:url" content="https://lantern.example/privacy/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Privacy Policy</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-place-meta-only-privacy", "https://lantern.example/privacy/", `<title>Privacy Policy – Lantern Cafe</title><meta property="og:type" content="place"><meta property="og:url" content="https://lantern.example/privacy/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"></head><body><article><h1>Privacy Policy</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-plain-privacy", "https://lantern.example/privacy/", `<title>Privacy Policy – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Privacy Policy</h1><p>Short page text.</p></article></body></html>`, undefined],
    ["real-rest-og-biz-home", "https://lantern.example/", `<title>Lantern Cafe | Soup and bread in Austin</title><meta property="og:type" content="business.business"><meta property="og:url" content="https://lantern.example/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Lantern Cafe</h1><p>Short page text.</p></article></body></html>`, "place"],
    ["real-rest-og-place-meta-only-home", "https://lantern.example/", `<title>Lantern Cafe | Soup and bread in Austin</title><meta property="og:type" content="place"><meta property="og:url" content="https://lantern.example/"><meta property="business:contact_data:street_address" content="1 Oak Ave"><meta property="business:contact_data:locality" content="Austin"></head><body><article><h1>Lantern Cafe</h1><p>Short page text.</p></article></body></html>`, "place"],
    ["real-rest-plain-home", "https://lantern.example/", `<title>Lantern Cafe | Soup and bread in Austin</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script></head><body><article><h1>Lantern Cafe</h1><p>Short page text.</p></article></body></html>`, "place"],
    ["real-org-postal", "https://lantern.example/", `<title>Lantern Cafe | Soup and bread in Austin</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave"}}</script></head><body><article><h1>Lantern Cafe</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["article--place--a-two-mains", "https://site.example/x/night-harbor", `<title>Night Harbor | News</title><meta property="og:type" content="article"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "WebPage", "@id": "https://site.example/x/night-harbor", "url": "https://site.example/x/night-harbor", "mainEntity": [{"@id": "https://site.example/x/night-harbor#w"}, {"@id": "https://site.example/x/night-harbor#e"}]}, {"@type": "NewsArticle", "headline": "Night Harbor", "author": {"@type": "Person", "name": "Reporter"}, "datePublished": "2024-03-01", "mainEntityOfPage": "https://site.example/x/night-harbor", "@id": "https://site.example/x/night-harbor#w"}, {"@type": "LocalBusiness", "name": "Night Harbor", "telephone": "512-555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Pier Rd", "addressLocality": "Austin"}, "@id": "https://site.example/x/night-harbor#e"}]}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "article"],
    ["article--place--b-own-meop", "https://site.example/x/night-harbor", `<title>Night Harbor | News</title><meta property="og:type" content="article"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "WebPage", "@id": "https://site.example/x/night-harbor", "url": "https://site.example/x/night-harbor", "mainEntity": {"@id": "https://site.example/x/night-harbor#w"}}, {"@type": "NewsArticle", "headline": "Night Harbor", "author": {"@type": "Person", "name": "Reporter"}, "datePublished": "2024-03-01", "mainEntityOfPage": "https://site.example/x/night-harbor", "@id": "https://site.example/x/night-harbor#w"}, {"@type": "LocalBusiness", "name": "Night Harbor", "telephone": "512-555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Pier Rd", "addressLocality": "Austin"}, "mainEntityOfPage": "https://site.example/x/night-harbor"}]}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "article"],
    ["article--app--a-two-mains", "https://site.example/x/night-harbor", `<title>Night Harbor | News</title><meta property="og:type" content="article"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "WebPage", "@id": "https://site.example/x/night-harbor", "url": "https://site.example/x/night-harbor", "mainEntity": [{"@id": "https://site.example/x/night-harbor#w"}, {"@id": "https://site.example/x/night-harbor#e"}]}, {"@type": "NewsArticle", "headline": "Night Harbor", "author": {"@type": "Person", "name": "Reporter"}, "datePublished": "2024-03-01", "mainEntityOfPage": "https://site.example/x/night-harbor", "@id": "https://site.example/x/night-harbor#w"}, {"@type": "SoftwareApplication", "name": "Night Harbor", "operatingSystem": "Windows", "applicationCategory": "GameApplication", "@id": "https://site.example/x/night-harbor#e"}]}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "article"],
    ["article--app--b-own-meop", "https://site.example/x/night-harbor", `<title>Night Harbor | News</title><meta property="og:type" content="article"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "WebPage", "@id": "https://site.example/x/night-harbor", "url": "https://site.example/x/night-harbor", "mainEntity": {"@id": "https://site.example/x/night-harbor#w"}}, {"@type": "NewsArticle", "headline": "Night Harbor", "author": {"@type": "Person", "name": "Reporter"}, "datePublished": "2024-03-01", "mainEntityOfPage": "https://site.example/x/night-harbor", "@id": "https://site.example/x/night-harbor#w"}, {"@type": "SoftwareApplication", "name": "Night Harbor", "operatingSystem": "Windows", "applicationCategory": "GameApplication", "mainEntityOfPage": "https://site.example/x/night-harbor"}]}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "article"],
    ["paper--app--a-two-mains", "https://site.example/x/night-harbor", `<title>Night Harbor | Journal</title><meta name="citation_title" content="Night Harbor"><meta name="citation_author" content="Ferro, Ana"><meta name="citation_doi" content="10.1234/abcd.5678"><meta name="citation_journal_title" content="J. Things"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "WebPage", "@id": "https://site.example/x/night-harbor", "url": "https://site.example/x/night-harbor", "mainEntity": [{"@id": "https://site.example/x/night-harbor#w"}, {"@id": "https://site.example/x/night-harbor#e"}]}, {"@type": "ScholarlyArticle", "headline": "Night Harbor", "author": {"@type": "Person", "name": "Ana Ferro"}, "identifier": "https://doi.org/10.1234/abcd.5678", "@id": "https://site.example/x/night-harbor#w"}, {"@type": "SoftwareApplication", "name": "Night Harbor", "operatingSystem": "Windows", "applicationCategory": "GameApplication", "@id": "https://site.example/x/night-harbor#e"}]}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "paper"],
    ["real-app-pricing-noaddr", "https://acmenotes.example/pricing", `<title>Pricing – Acme Notes</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}}</script></head><body><article><h1>Pricing</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-pricing-url-home", "https://acmenotes.example/pricing", `<title>Pricing – Acme Notes</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "url": "https://acmenotes.example/"}</script></head><body><article><h1>Pricing</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-pricing-meop-true", "https://acmenotes.example/pricing", `<title>Pricing – Acme Notes</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "mainEntityOfPage": true}</script></head><body><article><h1>Pricing</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-blog-noaddr", "https://acmenotes.example/blog/release-3", `<title>Acme Notes 3.0 is out – Acme Notes</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}}</script></head><body><article><h1>Acme Notes 3.0 is out</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-blog-url-home", "https://acmenotes.example/blog/release-3", `<title>Acme Notes 3.0 is out – Acme Notes</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "url": "https://acmenotes.example/"}</script></head><body><article><h1>Acme Notes 3.0 is out</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-blog-meop-true", "https://acmenotes.example/blog/release-3", `<title>Acme Notes 3.0 is out – Acme Notes</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "mainEntityOfPage": true}</script></head><body><article><h1>Acme Notes 3.0 is out</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-changelog-noaddr", "https://acmenotes.example/changelog", `<title>Changelog – Acme Notes</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}}</script></head><body><article><h1>Changelog</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-changelog-url-home", "https://acmenotes.example/changelog", `<title>Changelog – Acme Notes</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "url": "https://acmenotes.example/"}</script></head><body><article><h1>Changelog</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-changelog-meop-true", "https://acmenotes.example/changelog", `<title>Changelog – Acme Notes</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "mainEntityOfPage": true}</script></head><body><article><h1>Changelog</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-home-noaddr", "https://acmenotes.example/", `<title>Acme Notes – notes that sync</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}}</script></head><body><article><h1>Acme Notes</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-home-url-home", "https://acmenotes.example/", `<title>Acme Notes – notes that sync</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "url": "https://acmenotes.example/"}</script></head><body><article><h1>Acme Notes</h1><p>${LOREM}</p></article></body></html>`, "app"],
    ["real-app-home-meop-true", "https://acmenotes.example/", `<title>Acme Notes – notes that sync</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "mainEntityOfPage": true}</script></head><body><article><h1>Acme Notes</h1><p>${LOREM}</p></article></body></html>`, undefined],
    ["real-app-blog-article-plus-app", "https://acmenotes.example/blog/release-3", `<title>Acme Notes 3.0 is out – Acme Notes</title><meta property="og:type" content="article"><meta property="og:url" content="https://acmenotes.example/blog/release-3"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "BlogPosting", "headline": "Acme Notes 3.0 is out", "mainEntityOfPage": "https://acmenotes.example/blog/release-3", "author": {"@type": "Person", "name": "Dev"}, "datePublished": "2026-01-01"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Acme Notes", "operatingSystem": "Windows, macOS", "applicationCategory": "ProductivityApplication", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"}, "url": "https://acmenotes.example/blog/release-3"}</script></head><body><article><h1>Acme Notes 3.0 is out</h1><p>${LOREM}</p></article></body></html>`, "article"],
  ];

  test.each(SITE_PAGES)("a site's business or app: %s", async (_name, address, markup, expected) => {
    expect((await read(html(markup), address))?.type).toBe(expected);
  });

  test("a restaurant's home page reads as its place, from its data or its Open Graph properties alone", async () => {
    const [, address, markup] = SITE_PAGES.find(([name]) => name === "real-rest-plain-home") ?? [];
    expect(await read(html(markup ?? ""), address)).toEqual({ type: "place", kind: "restaurant", street: "1 Oak Ave", locality: "Austin", postalCode: "78701", phone: "(512) 555-0177", cuisines: ["Soup"] });
    const og = (title: string) => html(`<title>Lantern Cafe | Soup and bread in Austin</title><meta property="og:type" content="place"><meta property="og:url" content="https://lantern.example/"><meta property="og:title" content="${title}"><meta property="business:contact_data:locality" content="Austin"></head><body><article><h1>Lantern Cafe</h1><p>${LOREM}</p></article></body></html>`);
    expect(await read(og("Lantern Cafe"), "https://lantern.example/")).toEqual({ type: "place", kind: "other", locality: "Austin" });
    expect(await read(og("Harbor Guide"), "https://lantern.example/")).toBeUndefined();
  });

  test("a listing site's page for one business, whose data names that page, reads as the place; one whose data names the business's own site doesn't", async () => {
    const LISTING = "https://harborguide.example/biz/lantern-cafe-austin";
    const listing = (url: string) => html(`<title>Lantern Cafe - Austin, TX - Harbor Guide</title><script type="application/ld+json">{"@context": "https://schema.org", ${RESTAURANT}, "url": "${url}"}</script></head><body><article><h1>Lantern Cafe</h1><p>${LOREM}</p></article></body></html>`);
    expect(await read(listing(LISTING), LISTING)).toMatchObject({ type: "place", kind: "restaurant", locality: "Austin" });
    expect(await read(listing("https://lantern.example/"), LISTING)).toBeUndefined();
  });

  test("an event at a private address names no venue, whatever its location's name holds", async () => {
    const event = await read(html(`<title>Garden Party | Events</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SocialEvent", "name": "Garden Party", "startDate": "2026-06-01T18:00-05:00", "url": "https://events.example/e/garden-party", "location": {"@type": "Place", "name": "Apt 4B, 12 Oak St", "address": {"@type": "PostalAddress", "streetAddress": "12 Oak St", "addressLocality": "Austin"}}}</script></head><body><article><h1>Garden Party</h1><p>${LOREM}</p></article></body></html>`), "https://events.example/e/garden-party");
    expect(event).toEqual({ type: "event", start: "2026-06-01T18:00-05:00", locality: "Austin" });
  });
});

describe("a weakly declared event, place, app, or job never replaces a weakly declared work", () => {
  const LOREM = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. ".repeat(12).trim();
  const html = (markup: string) => `<!doctype html><html><head><meta charset=utf-8>${markup}`;
  /** Each page's name, address, markup after the charset, and the type it reads as. */
  const PAGES: [string, string, string, BookmarkDetails["type"] | undefined][] = [
    ["real-cinema-1-screening", "https://cinema.example/films/night-harbor", `<title>Night Harbor | Cinema</title><meta property="og:type" content="video.movie"><meta property="og:url" content="https://cinema.example/films/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "ScreeningEvent", "name": "Night Harbor", "startDate": "2026-12-10T19:30-06:00", "url": "https://cinema.example/films/night-harbor", "workPresented": {"@type": "Movie", "name": "Night Harbor"}}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "movie"],
    ["real-cinema-1-screening-noog", "https://cinema.example/films/night-harbor", `<title>Night Harbor | Cinema</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "url": "https://cinema.example/films/night-harbor"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "ScreeningEvent", "name": "Night Harbor", "startDate": "2026-12-10T19:30-06:00", "url": "https://cinema.example/films/night-harbor", "workPresented": {"@type": "Movie", "name": "Night Harbor"}}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "event"],
    ["real-book-tour-named-dune", "https://books.example/dune", `<title>Dune by Writer Person | Books</title><meta property="og:type" content="book"><meta property="og:url" content="https://books.example/dune"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "isbn": "9780441172719"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "LiteraryEvent", "name": "Dune", "startDate": "2026-03-01T19:00-06:00", "url": "https://books.example/dune"}</script></head><body><article><h1>Dune by Writer Person</h1><p>${LOREM}</p></article></body></html>`, "book"],
    ["movie--event--e-roots-own-url", "https://site.example/x/night-harbor", `<title>Night Harbor (2024) | Films</title><meta property="og:type" content="video.movie"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Event", "name": "Night Harbor", "startDate": "2026-12-12T19:30-06:00", "location": {"@type": "Place", "name": "Harbor Hall", "address": {"@type": "PostalAddress", "addressLocality": "Austin"}}, "url": "https://site.example/x/night-harbor"}</script></head><body><article><h1>Night Harbor (2024)</h1><p>${LOREM}</p></article></body></html>`, "movie"],
    ["movie--screening--e-roots-own-url", "https://site.example/x/night-harbor", `<title>Night Harbor (2024) | Films</title><meta property="og:type" content="video.movie"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "ScreeningEvent", "name": "Night Harbor", "startDate": "2026-12-12T19:30-06:00", "url": "https://site.example/x/night-harbor"}</script></head><body><article><h1>Night Harbor (2024)</h1><p>${LOREM}</p></article></body></html>`, "movie"],
    ["music--place--e-roots-own-url", "https://site.example/x/night-harbor", `<title>Night Harbor | Lantern Moth</title><meta property="og:type" content="music.album"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "MusicAlbum", "name": "Night Harbor", "byArtist": {"@type": "MusicGroup", "name": "Lantern Moth"}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "LocalBusiness", "name": "Night Harbor", "telephone": "512-555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Pier Rd", "addressLocality": "Austin"}, "url": "https://site.example/x/night-harbor"}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "music"],
    ["book--app--e-roots-own-url", "https://site.example/x/night-harbor", `<title>Night Harbor by Writer Person | Books</title><meta property="og:type" content="book"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Night Harbor", "author": {"@type": "Person", "name": "Writer Person"}, "isbn": "9780441172719"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "SoftwareApplication", "name": "Night Harbor", "operatingSystem": "Windows", "applicationCategory": "GameApplication", "url": "https://site.example/x/night-harbor"}</script></head><body><article><h1>Night Harbor by Writer Person</h1><p>${LOREM}</p></article></body></html>`, "book"],
    ["movie--job--f-roots-bare", "https://site.example/x/night-harbor", `<title>Night Harbor (2024) | Films</title><meta property="og:type" content="video.movie"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "JobPosting", "title": "Night Harbor", "datePosted": "2026-11-01", "hiringOrganization": {"@type": "Organization", "name": "Harbor Co"}}</script></head><body><article><h1>Night Harbor (2024)</h1><p>${LOREM}</p></article></body></html>`, "movie"],
    ["book--job--f-roots-bare", "https://site.example/x/night-harbor", `<title>Night Harbor by Writer Person | Books</title><meta property="og:type" content="book"><meta property="og:url" content="https://site.example/x/night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Night Harbor", "author": {"@type": "Person", "name": "Writer Person"}, "isbn": "9780441172719"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "JobPosting", "title": "Night Harbor", "datePosted": "2026-11-01", "hiringOrganization": {"@type": "Organization", "name": "Harbor Co"}}</script></head><body><article><h1>Night Harbor by Writer Person</h1><p>${LOREM}</p></article></body></html>`, "book"],
    ["real-podcast-live-show-sameurl", "https://pod.example/episodes/42-live-in-austin", `<title>Episode 42: Live in Austin | Pod Show</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "PodcastEpisode", "name": "Episode 42: Live in Austin", "url": "https://pod.example/episodes/42-live-in-austin", "partOfSeries": {"@type": "PodcastSeries", "name": "Pod Show"}, "datePublished": "2026-01-01"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Event", "name": "Episode 42: Live in Austin", "startDate": "2026-02-01T20:00-06:00", "url": "https://pod.example/episodes/42-live-in-austin"}</script></head><body><article><h1>Episode 42: Live in Austin</h1><p>${LOREM}</p></article></body></html>`, "event"],
    ["real-careers-one-posting", "https://lantern.example/careers/", `<title>Careers – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "JobPosting", "title": "Barista", "datePosted": "2026-11-01", "hiringOrganization": {"@type": "Organization", "name": "Lantern Cafe"}}</script></head><body><article><h1>Careers</h1><h2>Barista</h2><p>Join us.</p></article></body></html>`, undefined],
    ["real-careers-one-posting-titled", "https://lantern.example/careers/", `<title>Barista – Careers – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "JobPosting", "title": "Barista", "datePosted": "2026-11-01", "hiringOrganization": {"@type": "Organization", "name": "Lantern Cafe"}}</script></head><body><article><h1>Barista</h1><p>${LOREM}</p></article></body></html>`, "job"],
    ["real-home-hiring-snippet", "https://lantern.example/", `<title>Lantern Cafe | Soup and bread in Austin</title><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": ["Restaurant", "Organization"], "@id": "https://lantern.example/#organization", "name": "Lantern Cafe", "url": "https://lantern.example/", "telephone": "(512) 555-0177", "address": {"@type": "PostalAddress", "streetAddress": "1 Oak Ave", "addressLocality": "Austin", "postalCode": "78701"}, "servesCuisine": "Soup"}]}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "JobPosting", "title": "Lantern Cafe", "datePosted": "2026-11-01", "hiringOrganization": {"@id": "https://lantern.example/#organization"}}</script></head><body><article><h1>Lantern Cafe</h1><p>${LOREM}</p></article></body></html>`, "job"],
    ["real-news-hiring", "https://lantern.example/news/we-are-hiring/", `<title>We are hiring a Barista – Lantern Cafe</title><meta property="og:type" content="article"><meta property="og:url" content="https://lantern.example/news/we-are-hiring/"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "NewsArticle", "headline": "We are hiring a Barista", "mainEntityOfPage": "https://lantern.example/news/we-are-hiring/", "author": {"@type": "Person", "name": "Chef"}, "datePublished": "2026-01-01"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "JobPosting", "title": "Barista", "datePosted": "2026-11-01"}</script></head><body><article><h1>We are hiring a Barista</h1><p>${LOREM}</p></article></body></html>`, "article"],
    ["real-blogpost-jobposting-title-tie", "https://lantern.example/blog/barista/", `<title>Barista – Lantern Cafe</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "JobPosting", "title": "Barista", "datePosted": "2026-11-01"}</script></head><body><article><h1>Barista</h1><p>${LOREM}</p></article></body></html>`, "job"],
  ];

  test.each(PAGES)("%s", async (_name, address, markup, expected) => {
    expect((await read(html(markup), address))?.type).toBe(expected);
  });

  test("a job posting that names no address counts only where the page reads as nothing, never over an article from meta elements alone", async () => {
    const posting = (og: string) => html(`<title>Barista – Lantern Cafe</title>${og}<script type="application/ld+json">{"@context": "https://schema.org", "@type": "JobPosting", "title": "Barista", "datePosted": "2026-11-01"}</script></head><body><article><h1>Barista</h1><p>${LOREM}</p></article></body></html>`);
    expect(await read(posting(""), "https://lantern.example/blog/barista/")).toMatchObject({ type: "job", posted: "2026-11-01" });
    expect((await read(posting(`<meta property="og:type" content="article"><meta property="og:title" content="Barista"><meta name="author" content="Mara Chef">`), "https://lantern.example/blog/barista/"))?.type).toBe("article");
  });
});

describe("a work never replaces a more specific reading the page's data declares", () => {
  const LOREM = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. ".repeat(12).trim();
  /** Each page's name, address, markup after the charset, and either the details it reads as with its text's length, or a work's type. */
  const PAGES: [string, string, string, BookmarkDetails | string, number | undefined][] = [
    ["video-movie-og", "https://www.example.org/watch?v=abc", `<title>Night Harbor - Example Video</title><meta property="og:type" content="video.movie"><meta property="og:url" content="https://www.example.org/watch?v=abc"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "VideoObject", "name": "Night Harbor", "url": "https://www.example.org/watch?v=abc", "uploadDate": "2024-01-02", "duration": "PT2M30S", "author": {"@type": "Person", "name": "Trailer Channel"}, "description": "Official trailer.", "interactionStatistic": {"@type": "InteractionCounter", "interactionType": {"@type": "WatchAction"}, "userInteractionCount": 12345}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024"}</script></head><body><article><h1>Night Harbor - Example Video</h1><p>${LOREM}</p></article></body></html>`, {"type": "video", "channel": "Trailer Channel", "duration": 150, "published": 1704153600000, "description": "Official trailer.", "views": 12345}, 1211],
    ["video-other-og", "https://www.example.org/watch?v=abc", `<title>Night Harbor - Example Video</title><meta property="og:type" content="video.other"><meta property="og:url" content="https://www.example.org/watch?v=abc"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "VideoObject", "name": "Night Harbor", "url": "https://www.example.org/watch?v=abc", "uploadDate": "2024-01-02", "duration": "PT2M30S", "author": {"@type": "Person", "name": "Trailer Channel"}, "description": "Official trailer.", "interactionStatistic": {"@type": "InteractionCounter", "interactionType": {"@type": "WatchAction"}, "userInteractionCount": 12345}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024"}</script></head><body><article><h1>Night Harbor - Example Video</h1><p>${LOREM}</p></article></body></html>`, {"type": "video", "channel": "Trailer Channel", "duration": 150, "published": 1704153600000, "description": "Official trailer.", "views": 12345}, 1211],
    ["video-song-og", "https://www.example.org/watch?v=abc", `<title>Night Harbor - Example Video</title><meta property="og:type" content="music.song"><meta property="og:url" content="https://www.example.org/watch?v=abc"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "VideoObject", "name": "Night Harbor", "url": "https://www.example.org/watch?v=abc", "uploadDate": "2024-01-02", "duration": "PT2M30S", "author": {"@type": "Person", "name": "Trailer Channel"}, "description": "Official trailer.", "interactionStatistic": {"@type": "InteractionCounter", "interactionType": {"@type": "WatchAction"}, "userInteractionCount": 12345}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "MusicRecording", "name": "Night Harbor", "byArtist": {"@type": "MusicGroup", "name": "Lantern Moth"}}</script></head><body><article><h1>Night Harbor - Example Video</h1><p>${LOREM}</p></article></body></html>`, {"type": "video", "channel": "Trailer Channel", "duration": 150, "published": 1704153600000, "description": "Official trailer.", "views": 12345}, 1211],
    ["news-review-itemreviewed", "https://news.example.com/2024/review-night-harbor", `<title>Night Harbor | Example News</title><meta property="og:type" content="article"><meta property="og:url" content="https://news.example.com/2024/review-night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "NewsArticle", "headline": "Night Harbor", "author": {"@type": "Person", "name": "Reviewer Person"}, "datePublished": "2024-03-01", "mainEntityOfPage": "https://news.example.com/2024/review-night-harbor"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Review", "itemReviewed": {"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024"}, "author": {"@type": "Person", "name": "Reviewer Person"}}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, {"type": "article", "headline": "Night Harbor", "authors": ["Reviewer Person"], "published": 1709251200000}, 1211],
    ["news-review-mainentity", "https://news.example.com/2024/review-night-harbor", `<title>Night Harbor | Example News</title><meta property="og:type" content="article"><meta property="og:url" content="https://news.example.com/2024/review-night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "NewsArticle", "headline": "Night Harbor", "author": {"@type": "Person", "name": "Reviewer Person"}, "datePublished": "2024-03-01", "mainEntityOfPage": "https://news.example.com/2024/review-night-harbor"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Review", "mainEntity": {"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024"}, "author": {"@type": "Person", "name": "Reviewer Person"}}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, {"type": "article", "headline": "Night Harbor", "authors": ["Reviewer Person"], "published": 1709251200000}, 1211],
    ["news-movie-mainentityofpage", "https://news.example.com/2024/review-night-harbor", `<title>Night Harbor | Example News</title><meta property="og:type" content="article"><meta property="og:url" content="https://news.example.com/2024/review-night-harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "NewsArticle", "headline": "Night Harbor", "author": {"@type": "Person", "name": "Reviewer Person"}, "datePublished": "2024-03-01", "mainEntityOfPage": "https://news.example.com/2024/review-night-harbor"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024", "mainEntityOfPage": "https://news.example.com/2024/review-night-harbor"}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "movie", undefined],
    ["blog-book-og", "https://blog.example.net/dune-review/", `<title>Dune by Writer Person – Review – Blog</title><meta property="og:type" content="book"><meta property="og:url" content="https://blog.example.net/dune-review/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "Article", "@id": "https://blog.example.net/dune-review/#article", "headline": "Dune by Writer Person \u2013 Review", "author": {"@type": "Person", "name": "Blogger"}, "datePublished": "2024-05-05", "mainEntityOfPage": {"@id": "https://blog.example.net/dune-review/"}}, {"@type": "WebPage", "@id": "https://blog.example.net/dune-review/", "url": "https://blog.example.net/dune-review/", "name": "Dune by Writer Person \u2013 Review \u2013 Blog"}, {"@type": "Book", "@id": "https://blog.example.net/dune-review/#book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "isbn": "9780441172719", "description": "A book description from the plugin."}]}</script></head><body><article><h1>Dune by Writer Person</h1><p>${LOREM}</p></article></body></html>`, {"type": "article", "headline": "Dune by Writer Person – Review", "authors": ["Blogger"], "published": 1714867200000}, 1211],
    ["blog-book-noog", "https://blog.example.net/dune-review/", `<title>Dune by Writer Person – Review – Blog</title><meta property="og:type" content="article"><meta property="og:url" content="https://blog.example.net/dune-review/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "Article", "@id": "https://blog.example.net/dune-review/#article", "headline": "Dune by Writer Person \u2013 Review", "author": {"@type": "Person", "name": "Blogger"}, "datePublished": "2024-05-05", "mainEntityOfPage": {"@id": "https://blog.example.net/dune-review/"}}, {"@type": "WebPage", "@id": "https://blog.example.net/dune-review/", "url": "https://blog.example.net/dune-review/", "name": "Dune by Writer Person \u2013 Review \u2013 Blog"}, {"@type": "Book", "@id": "https://blog.example.net/dune-review/#book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "isbn": "9780441172719", "description": "A book description from the plugin."}]}</script></head><body><article><h1>Dune by Writer Person</h1><p>${LOREM}</p></article></body></html>`, {"type": "article", "headline": "Dune by Writer Person – Review", "authors": ["Blogger"], "published": 1714867200000}, 1211],
    ["blog-book-og-about", "https://blog.example.net/dune-review/", `<title>Dune by Writer Person – Review – Blog</title><meta property="og:type" content="book"><meta property="og:url" content="https://blog.example.net/dune-review/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "Article", "@id": "https://blog.example.net/dune-review/#article", "headline": "Dune by Writer Person \u2013 Review", "author": {"@type": "Person", "name": "Blogger"}, "datePublished": "2024-05-05", "mainEntityOfPage": {"@id": "https://blog.example.net/dune-review/"}}, {"@type": "WebPage", "@id": "https://blog.example.net/dune-review/", "url": "https://blog.example.net/dune-review/", "name": "Dune by Writer Person \u2013 Review \u2013 Blog", "about": {"@id": "https://blog.example.net/dune-review/#book"}}, {"@type": "Book", "@id": "https://blog.example.net/dune-review/#book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "isbn": "9780441172719", "description": "A book description from the plugin."}]}</script></head><body><article><h1>Dune by Writer Person</h1><p>${LOREM}</p></article></body></html>`, {"type": "article", "headline": "Dune by Writer Person – Review", "authors": ["Blogger"], "published": 1714867200000}, 1211],
    ["blog-book-webpage-claims", "https://blog.example.net/dune-review/", `<title>Dune by Writer Person – Review – Blog</title><meta property="og:type" content="article"><meta property="og:url" content="https://blog.example.net/dune-review/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "Article", "@id": "https://blog.example.net/dune-review/#article", "headline": "Dune by Writer Person \u2013 Review", "author": {"@type": "Person", "name": "Blogger"}, "datePublished": "2024-05-05", "mainEntityOfPage": {"@id": "https://blog.example.net/dune-review/"}}, {"@type": "WebPage", "@id": "https://blog.example.net/dune-review/", "url": "https://blog.example.net/dune-review/", "name": "Dune by Writer Person \u2013 Review \u2013 Blog", "mainEntityOfPage": "https://blog.example.net/dune-review/#book"}, {"@type": "Book", "@id": "https://blog.example.net/dune-review/#book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "isbn": "9780441172719", "description": "A book description from the plugin."}]}</script></head><body><article><h1>Dune by Writer Person</h1><p>${LOREM}</p></article></body></html>`, "book", undefined],
    ["blog-book-haspart", "https://blog.example.net/dune-review/", `<title>Dune by Writer Person – Review – Blog</title><meta property="og:type" content="article"><meta property="og:url" content="https://blog.example.net/dune-review/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "Article", "@id": "https://blog.example.net/dune-review/#article", "headline": "Dune by Writer Person \u2013 Review", "author": {"@type": "Person", "name": "Blogger"}, "datePublished": "2024-05-05", "mainEntityOfPage": {"@id": "https://blog.example.net/dune-review/"}}, {"@type": "WebPage", "@id": "https://blog.example.net/dune-review/", "url": "https://blog.example.net/dune-review/", "name": "Dune by Writer Person \u2013 Review \u2013 Blog", "hasPart": {"@id": "https://blog.example.net/dune-review/#book"}}, {"@type": "Book", "@id": "https://blog.example.net/dune-review/#book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "isbn": "9780441172719", "description": "A book description from the plugin."}]}</script></head><body><article><h1>Dune by Writer Person</h1><p>${LOREM}</p></article></body></html>`, {"type": "article", "headline": "Dune by Writer Person – Review", "authors": ["Blogger"], "published": 1714867200000}, 1211],
    ["prod-ld-book-ld", "https://shop.example.com/p/dune-hardcover", `<title>Dune | Shop</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Product", "name": "Dune", "offers": {"@type": "Offer", "price": "19.99", "priceCurrency": "USD"}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "mainEntityOfPage": "https://shop.example.com/p/dune-hardcover"}</script></head><body><article><h1>Dune</h1><p>${LOREM}</p></article></body></html>`, {"type": "product", "name": "Dune", "price": {"text": "19.99", "amount": 19.99}, "currency": "USD"}, 1211],
    ["prod-ld-book-og", "https://shop.example.com/p/dune-hardcover", `<title>Dune | Shop</title><meta property="og:type" content="book"><meta property="og:url" content="https://shop.example.com/p/dune-hardcover"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Product", "name": "Dune", "offers": {"@type": "Offer", "price": "19.99", "priceCurrency": "USD"}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "mainEntityOfPage": null}</script></head><body><article><h1>Dune</h1><p>${LOREM}</p></article></body></html>`, {"type": "product", "name": "Dune", "price": {"text": "19.99", "amount": 19.99}, "currency": "USD"}, 1211],
    ["prod-micro-book-ld", "https://shop.example.com/p/dune-hardcover", `<title>Dune | Shop</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "mainEntityOfPage": "https://shop.example.com/p/dune-hardcover"}</script></head><body><article><h1>Dune</h1><div itemscope itemtype="https://schema.org/Product"><span itemprop="name">Dune</span><div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="price" content="19.99"><meta itemprop="priceCurrency" content="USD"></div></div><p>${LOREM}</p></article></body></html>`, {"type": "product", "name": "Dune", "price": {"text": "19.99", "amount": 19.99}, "currency": "USD"}, 1216],
    ["prod-micro-book-og", "https://shop.example.com/p/dune-hardcover", `<title>Dune | Shop</title><meta property="og:type" content="book"><meta property="og:url" content="https://shop.example.com/p/dune-hardcover"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}}</script></head><body><article><h1>Dune</h1><div itemscope itemtype="https://schema.org/Product"><span itemprop="name">Dune</span><div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="price" content="19.99"><meta itemprop="priceCurrency" content="USD"></div></div><p>${LOREM}</p></article></body></html>`, {"type": "product", "name": "Dune", "price": {"text": "19.99", "amount": 19.99}, "currency": "USD"}, 1216],
    ["prod-ogmeta-book-ld", "https://shop.example.com/p/dune-hardcover", `<title>Dune | Shop</title><meta property="og:type" content="product"><meta property="og:url" content="https://shop.example.com/p/dune-hardcover"><meta property="product:price:amount" content="19.99"><meta property="product:price:currency" content="USD"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Dune", "author": {"@type": "Person", "name": "Writer Person"}, "mainEntityOfPage": "https://shop.example.com/p/dune-hardcover"}</script></head><body><article><h1>Dune</h1><p>${LOREM}</p></article></body></html>`, {"type": "product", "price": {"text": "19.99", "amount": 19.99}, "currency": "USD"}, 1211],
    ["prod-ld-album-og", "https://shop.example.com/p/dune-hardcover", `<title>Dune | Shop</title><meta property="og:type" content="music.album"><meta property="og:url" content="https://shop.example.com/p/dune-hardcover"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Product", "name": "Dune", "offers": {"@type": "Offer", "price": "19.99", "priceCurrency": "USD"}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "MusicAlbum", "name": "Dune", "byArtist": {"@type": "MusicGroup", "name": "Lantern Moth"}}</script></head><body><article><h1>Dune</h1><p>${LOREM}</p></article></body></html>`, {"type": "product", "name": "Dune", "price": {"text": "19.99", "amount": 19.99}, "currency": "USD"}, 1211],
    ["prod-micro-album-ld", "https://shop.example.com/p/dune-hardcover", `<title>Dune | Shop</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "MusicAlbum", "name": "Dune", "byArtist": {"@type": "MusicGroup", "name": "Lantern Moth"}, "mainEntityOfPage": "https://shop.example.com/p/dune-hardcover"}</script></head><body><article><h1>Dune</h1><div itemscope itemtype="https://schema.org/Product"><span itemprop="name">Dune</span><div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="price" content="19.99"><meta itemprop="priceCurrency" content="USD"></div></div><p>${LOREM}</p></article></body></html>`, {"type": "product", "name": "Dune", "price": {"text": "19.99", "amount": 19.99}, "currency": "USD"}, 1216],
    ["prod-rdfa-movie-ld", "https://shop.example.com/p/dune-hardcover", `<title>Dune | Shop</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Dune", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024", "mainEntityOfPage": "https://shop.example.com/p/dune-hardcover"}</script></head><body><article><h1>Dune</h1><div vocab="https://schema.org/" typeof="Product"><span property="name">Dune</span><div property="offers" typeof="Offer"><meta property="price" content="19.99"><meta property="priceCurrency" content="USD"></div></div><p>${LOREM}</p></article></body></html>`, {"type": "product", "name": "Dune", "price": {"text": "19.99", "amount": 19.99}, "currency": "USD"}, 1216],
    ["paper-chapter-book-og", "https://link.example.com/chapter/10.1007/978-3-030-00000-0_3", `<title>Harbor Models | Coastal Studies</title><meta property="og:type" content="book"><meta property="og:url" content="https://link.example.com/chapter/10.1007/978-3-030-00000-0_3"><meta name="citation_title" content="Harbor Models"><meta name="citation_author" content="Ana Ferro"><meta name="citation_doi" content="10.1007/978-3-030-00000-0_3"><meta name="citation_inbook_title" content="Coastal Studies"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Coastal Studies", "isbn": "9783030000000"}</script></head><body><article><h1>Harbor Models</h1><p>${LOREM}</p></article></body></html>`, {"type": "paper", "title": "Harbor Models", "authors": ["Ana Ferro"], "doi": "10.1007/978-3-030-00000-0_3"}, 1211],
    ["paper-chapter-book-main", "https://link.example.com/chapter/10.1007/978-3-030-00000-0_3", `<title>Harbor Models | Coastal Studies</title><meta name="citation_title" content="Harbor Models"><meta name="citation_author" content="Ana Ferro"><meta name="citation_doi" content="10.1007/978-3-030-00000-0_3"><meta name="citation_inbook_title" content="Coastal Studies"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "WebPage", "mainEntity": {"@type": "Book", "name": "Coastal Studies"}}</script></head><body><article><h1>Harbor Models</h1><p>${LOREM}</p></article></body></html>`, {"type": "paper", "title": "Harbor Models", "authors": ["Ana Ferro"], "doi": "10.1007/978-3-030-00000-0_3"}, 1211],
    ["paper-chapter-noci", "https://link.example.com/chapter/10.1007/978-3-030-00000-0_3", `<title>Harbor Models | Coastal Studies</title><meta property="og:type" content="book"><meta property="og:url" content="https://link.example.com/chapter/10.1007/978-3-030-00000-0_3"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "ScholarlyArticle", "headline": "Harbor Models", "author": {"@type": "Person", "name": "Ana Ferro"}, "identifier": "https://doi.org/10.1007/978-3-030-00000-0_3", "mainEntityOfPage": "https://link.example.com/chapter/10.1007/978-3-030-00000-0_3", "isPartOf": {"@type": "Book", "name": "Coastal Studies"}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Book", "name": "Coastal Studies"}</script></head><body><article><h1>Harbor Models</h1><p>${LOREM}</p></article></body></html>`, {"type": "paper", "title": "Harbor Models", "authors": ["Ana Ferro"], "venue": "Coastal Studies", "doi": "10.1007/978-3-030-00000-0_3"}, 1211],
    ["question-movie-og", "https://movies.stackexchange.com/questions/123/why-does-night-harbor-end-this-way", `<title>Night Harbor - Movies Stack Exchange</title><meta property="og:type" content="video.movie"><meta property="og:url" content="https://movies.stackexchange.com/questions/123/why-does-night-harbor-end-this-way"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "QAPage", "mainEntity": {"@type": "Question", "name": "Night Harbor", "text": "Why does it end this way?", "answerCount": 1, "author": {"@type": "Person", "name": "Asker"}, "acceptedAnswer": {"@type": "Answer", "text": "Because.", "author": {"@type": "Person", "name": "Ans"}}}}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024"}</script></head><body><article><h1>Night Harbor - Movies Stack Exchange</h1><p>${LOREM}</p></article></body></html>`, {"type": "question", "body": [{"text": "Why does it end this way?"}], "author": "Asker", "answers": 1, "answer": {"body": [{"text": "Because."}], "author": "Ans", "accepted": true}}, 1246],
    ["discussion-movie-main", "https://forum.example.com/t/night-harbor/42", `<title>Night Harbor - Forum</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "DiscussionForumPosting", "headline": "Night Harbor", "url": "https://forum.example.com/t/night-harbor/42", "author": {"@type": "Person", "name": "Op"}, "datePublished": "2024-01-01", "text": "Thoughts?", "mainEntityOfPage": "https://forum.example.com/t/night-harbor/42"}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024", "mainEntityOfPage": "https://forum.example.com/t/night-harbor/42"}</script></head><body><article><h1>Night Harbor - Forum</h1><p>${LOREM}</p></article></body></html>`, "movie", undefined],
    ["podcast-article-claims", "https://pod.example.com/episodes/42-night-harbor/", `<title>42: Night Harbor – Pod Show</title><meta property="og:type" content="article"><meta property="og:url" content="https://pod.example.com/episodes/42-night-harbor/"><script type="application/ld+json">{"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "42: Night Harbor", "author": {"@type": "Person", "name": "Host Person"}, "datePublished": "2024-02-02", "mainEntityOfPage": {"@id": "https://pod.example.com/episodes/42-night-harbor/"}}, {"@type": "WebPage", "@id": "https://pod.example.com/episodes/42-night-harbor/", "url": "https://pod.example.com/episodes/42-night-harbor/", "mainEntityOfPage": "https://pod.example.com/episodes/42-night-harbor/#ep"}, {"@type": "PodcastEpisode", "@id": "https://pod.example.com/episodes/42-night-harbor/#ep", "name": "42: Night Harbor", "description": "Show notes.", "partOfSeries": {"@type": "PodcastSeries", "name": "Pod Show"}}]}</script></head><body><article><h1>42: Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "podcast", undefined],
    ["recipe-movie", "https://news.example.com/2024/review-night-harbor", `<title>Night Harbor | Example</title><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Recipe", "name": "Night Harbor", "recipeIngredient": ["1 egg"], "recipeInstructions": ["Cook."]}</script><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024", "mainEntityOfPage": "https://news.example.com/2024/review-night-harbor"}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, {"type": "recipe", "name": "Night Harbor", "ingredients": ["1 egg"], "steps": ["Cook."]}, 1211],
    ["rt-like", "https://www.example.org/m/night_harbor", `<title>Night Harbor | Example Tomatoes</title><meta property="og:type" content="video.movie"><meta property="og:url" content="https://www.example.org/m/night_harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024", "description": "Discover reviews, ratings, and trailers for Night Harbor on Example Tomatoes. Stay updated with critic and audience scores today!", "aggregateRating": {"@type": "AggregateRating", "ratingValue": "87", "bestRating": "100", "ratingCount": "120"}}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "movie", undefined],
    ["rating-10-nobest", "https://www.example.org/m/night_harbor", `<title>Night Harbor | Example</title><meta property="og:type" content="video.movie"><meta property="og:url" content="https://www.example.org/m/night_harbor"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "Movie", "name": "Night Harbor", "director": {"@type": "Person", "name": "Ana Ferro"}, "datePublished": "2024", "aggregateRating": {"@type": "AggregateRating", "ratingValue": "4.4", "worstRating": "1", "ratingCount": "120"}}</script></head><body><article><h1>Night Harbor</h1><p>${LOREM}</p></article></body></html>`, "movie", undefined],
    ["generic-home", "https://home.example.com/", `<title>Home | Example</title><meta property="og:type" content="music.album"><meta property="og:url" content="https://home.example.com/"><script type="application/ld+json">{"@context": "https://schema.org", "@type": "MusicAlbum", "name": "Home", "byArtist": {"@type": "MusicGroup", "name": "Band"}}</script></head><body><article><h1>Home</h1><p>${LOREM}</p></article></body></html>`, "music", undefined],
  ];

  test.each(PAGES)("%s", async (_name, address, markup, expected, length) => {
    const loaded = await load(`<!doctype html><html><head><meta charset=utf-8>${markup}`);
    const { text, article } = readPage(loaded);
    const found = readDetails(loaded, article, DETAILS_BUDGET_MS, () => performance.now(), address);
    if (typeof expected === "string") return expect(found?.type).toBe(expected);
    expect(found).toEqual(expected);
    expect(detailsPageText(prepareDetails(found, address), text, article).length).toBe(length);
  });
});

describe("a discussion never replaces a more specific reading", () => {
  const BLOG = "https://blog.example/2026/11/lantern-fish";
  const TITLE = "Why my lantern fish stopped glowing";
  const ana = { "@type": "Person", name: "Ana Ferro" };
  const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>`;
  const graph = (...nodes: unknown[]) => ({ "@context": "https://schema.org", "@graph": nodes });
  const thread = (fields: Record<string, unknown> = {}) => ({ "@type": "DiscussionForumPosting", headline: TITLE, url: BLOG, author: ana, datePublished: "2026-11-03T10:00:00Z", commentCount: 3, comment: [{ "@type": "Comment", text: "Great post, mine too.", author: { "@type": "Person", name: "Ben" } }], ...fields });
  const blogPosting = { "@type": "BlogPosting", "@id": `${BLOG}#article`, headline: TITLE, url: BLOG, author: ana, datePublished: "2026-11-03T10:00:00Z", publisher: { "@type": "Organization", name: "Fish Blog" }, description: "Tank lights and warm water.", mainEntityOfPage: BLOG };
  const body = `<article><h1>${TITLE}</h1><p class="byline">By Ana Ferro, Nov 3 2026</p>${Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i} about lantern fish and the tank lights that fail when the water warms in late summer evenings.</p>`).join("")}</article><section id="comments"><h2>3 comments</h2><div class="comment"><p>Great post, mine too.</p></div></section>`;
  const blog = (head: string, meta = "") => `<!doctype html><html><head><title>${TITLE} | Fish Blog</title>${meta}${head}</head><body>${body}</body></html>`;

  test("a blog's own article stays the article with all its fields beside its comments' thread, however the thread names the page", async () => {
    const plain = await read(blog(ld(graph(blogPosting))), BLOG);
    expect(plain).toMatchObject({ type: "article", headline: TITLE, description: "Tank lights and warm water.", authors: ["Ana Ferro"], publisher: "Fish Blog" });
    for (const [label, head] of [
      ["in one graph", ld(graph(blogPosting, thread()))],
      ["in separate scripts", ld(blogPosting) + ld(thread())],
      ["declared by mainEntityOfPage", ld(graph(blogPosting, thread({ url: undefined, mainEntityOfPage: BLOG })))],
      ["at the comments' fragment", ld(graph(blogPosting, thread({ url: `${BLOG}#comments` })))],
      ["without an address", ld(graph(blogPosting, thread({ url: undefined })))],
    ]) {
      expect(await read(blog(head as string), BLOG), label).toEqual(plain);
    }
    const news = (extra: unknown[]) => blog(ld(graph({ "@type": "WebPage", "@id": BLOG, url: BLOG, mainEntity: { "@type": "NewsArticle", headline: TITLE, author: ana, datePublished: "2026-11-03T10:00:00Z", publisher: { "@type": "Organization", name: "Daily Fish" } } }, ...extra)));
    const story = await read(news([]), BLOG);
    expect(story).toMatchObject({ type: "article", headline: TITLE, publisher: "Daily Fish" });
    expect(await read(news([thread()]), BLOG)).toEqual(story);
  });

  test("a recipe, a product, and a video stay what they are beside a thread", async () => {
    const recipe = { "@type": "Recipe", name: TITLE, url: BLOG, recipeIngredient: ["1 cup flour"], recipeInstructions: [{ "@type": "HowToStep", text: "Mix." }] };
    const product = { "@type": "Product", name: TITLE, url: BLOG, offers: { "@type": "Offer", price: "10", priceCurrency: "USD" } };
    const video = { "@type": "VideoObject", name: TITLE, url: BLOG, uploadDate: "2026-11-03", description: "d" };
    for (const node of [recipe, product, video]) {
      const alone = await read(blog(ld(graph(node))), BLOG);
      expect(alone?.type).toBe(node["@type"] === "VideoObject" ? "video" : node["@type"].toLowerCase());
      expect(await read(blog(ld(graph(node, thread({ mainEntityOfPage: BLOG })))), BLOG)).toEqual(alone);
    }
  });

  test("a page that declares the thread as its main entity, with no article it declares, reads as the discussion", async () => {
    const declared = ld({ "@context": "https://schema.org", "@type": "WebPage", url: BLOG, mainEntity: thread() });
    expect(await read(blog(declared), BLOG)).toEqual({ type: "discussion", author: "Ana Ferro", published: Date.UTC(2026, 10, 3, 10), comments: 3 });
    expect(await read(blog(declared + ld({ ...blogPosting, mainEntityOfPage: undefined })), BLOG)).toMatchObject({ type: "discussion" });
  });

  test("a thread that names itself only by its address counts over nothing or an article read from meta elements alone", async () => {
    const alone = ld(graph(thread()));
    expect(await read(blog(alone), BLOG)).toMatchObject({ type: "discussion" });
    expect(await read(blog(alone, `<meta property="og:type" content="article"><meta property="og:title" content="${TITLE}">`), BLOG)).toMatchObject({ type: "discussion" });
    expect(await read(blog(ld(graph({ ...blogPosting, mainEntityOfPage: undefined }, thread()))), BLOG)).toMatchObject({ type: "article", publisher: "Fish Blog" });
  });

  test("a social post's page that also describes a thread stays the post, with its text and every field", async () => {
    let threads = 0;
    for (const [site, name] of [
      ["x", "status"],
      ["mastodon", "v4-status"],
      ["mastodon", "v5-status"],
      ["bluesky", "post"],
      ["threads", "post"],
      ["reddit", "post"],
      ["reddit", "old-post"],
      ["hackernews", "item-story"],
      ["hackernews", "item-ask"],
    ] as const) {
      const address = expectations(site)[name]?.address as string;
      const html = post(site, name);
      const before = await captured(html, address);
      expect(before.details?.type, `${site}/${name}`).toBe("post");
      const title = (await load(html)).title;
      const posting = { "@type": "DiscussionForumPosting", headline: title, url: address, author: { "@type": "Person", name: "x" }, datePublished: "2026-11-01T00:00:00Z", articleBody: "opening" };
      for (const data of [{ "@context": "https://schema.org", ...posting }, { "@context": "https://schema.org", "@type": "WebPage", url: address, mainEntity: posting }]) {
        const injected = html.replace("</head>", `${ld(data)}</head>`);
        expect(injected, `${site}/${name}`).not.toBe(html);
        if ((await read(injected, address))?.type === "discussion") threads++;
        expect(await captured(injected, address), `${site}/${name}`).toEqual(before);
      }
    }
    // Most of these also read as discussions, which the posts their addresses name replace.
    expect(threads).toBeGreaterThan(9);
    // Reads dozens of pages.
  }, 60_000);
});
