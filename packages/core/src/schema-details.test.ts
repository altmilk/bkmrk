import { describe, expect, test } from "vitest";
import { addressLike } from "./paper.ts";
import { prepareDetails } from "./details.ts";
import { covers, DetailsTimeout, metaDetails, metaPaper, type PageMeta, paperTies, READ_NODES, ReadBudget, sameVideo, sameWork, schemaDetails, schemaRead, schemaReads, withMeta, withPaper, withVideo, youtubeId } from "./schema-details.ts";

const recipe = {
  "@context": "https://schema.org",
  "@type": "Recipe",
  name: "Weeknight Dal",
  author: { "@type": "Person", name: "Priya Rao" },
  recipeYield: ["4", "4 servings"],
  prepTime: "PT10M",
  cookTime: "PT35M",
  totalTime: "PT45M",
  recipeIngredient: ["1 cup red lentils", "2 cloves garlic"],
  recipeInstructions: [
    { "@type": "HowToSection", name: "Lentils", itemListElement: [{ "@type": "HowToStep", text: "Rinse the lentils." }, { "@type": "HowToStep", text: "Simmer 20 minutes." }] },
    { "@type": "HowToSection", name: "Tadka", itemListElement: [{ "@type": "HowToStep", text: "Fry the garlic." }] },
  ],
  recipeCuisine: "Indian",
  recipeCategory: ["Dinner", "Main"],
  keywords: "dal, lentils, vegan",
  nutrition: { "@type": "NutritionInformation", calories: "320 kcal" },
  aggregateRating: { "@type": "AggregateRating", ratingValue: "4.8", ratingCount: "212" },
};

describe("schemaDetails", () => {
  test("reads a recipe, flattening sections, splitting keyword text, and preferring a yield with words", () => {
    expect(schemaDetails([recipe])).toEqual({
      type: "recipe",
      name: "Weeknight Dal",
      authors: ["Priya Rao"],
      yield: "4 servings",
      prep: { minutes: 10 },
      cook: { minutes: 35 },
      total: { minutes: 45 },
      ingredients: ["1 cup red lentils", "2 cloves garlic"],
      steps: ["Rinse the lentils.", "Simmer 20 minutes.", "Fry the garlic."],
      sections: [
        { name: "Lentils", start: 0 },
        { name: "Tadka", start: 2 },
      ],
      cuisine: ["Indian"],
      category: ["Dinner", "Main"],
      keywords: ["dal", "lentils", "vegan"],
      calories: "320 kcal",
      rating: { value: 4.8, count: 212 },
    });
  });

  test("reads steps given as one text with line breaks, and keeps a duration that doesn't parse as text", () => {
    const found = schemaDetails([{ "@type": "Recipe", name: "Toast", recipeInstructions: "Toast the bread.<br>Butter it.\nEat.", totalTime: "about 5 minutes", author: "Sam" }]);
    expect(found).toMatchObject({ steps: ["Toast the bread.", "Butter it.", "Eat."], total: { text: "about 5 minutes" }, authors: ["Sam"] });
  });

  test("finds nodes in @graph, arrays, and mainEntity, resolves @id references, and reads @type arrays", () => {
    const graph = {
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", "@id": "#site", name: "Daily" },
        { "@type": "Organization", "@id": "#org", name: "Daily News Co" },
        { "@type": "Person", "@id": "#jane", name: "Jane Doe" },
        { "@type": ["NewsArticle", "Thing"], headline: "City votes", author: { "@id": "#jane" }, publisher: { "@id": "#org" }, datePublished: "2026-11-02T08:00:00-05:00" },
      ],
    };
    expect(schemaDetails([graph])).toEqual({ type: "article", headline: "City votes", authors: ["Jane Doe"], publisher: "Daily News Co", published: Date.UTC(2026, 10, 2, 13) });
    expect(schemaDetails([[{ "@type": "WebPage", mainEntity: { "@type": "BlogPosting", headline: "Inside" } }]])).toEqual({ type: "article", headline: "Inside" });
    expect(schemaDetails([{ "@type": "https://schema.org/Product", name: "Lamp" }])).toEqual({ type: "product", name: "Lamp" });
  });

  test("takes the main entity over every other type, else a recipe, then an article over a product unless og:type names a product", () => {
    const article = { "@type": "NewsArticle", headline: "Company launches phone", datePublished: "2026-11-01" };
    const phone = { "@type": "Product", name: "Phone X", offers: { price: "999", priceCurrency: "USD" } };
    expect(schemaDetails([article, phone, recipe])).toMatchObject({ type: "recipe" });
    expect(schemaDetails([{ "@type": "BlogPosting", headline: "My trip" }, recipe])).toMatchObject({ type: "recipe" });
    expect(schemaDetails([article, phone])).toMatchObject({ type: "article" });
    expect(schemaDetails([article, phone], { ogType: "product" })).toMatchObject({ type: "product" });
    const page = { "@type": "WebPage", mainEntity: { "@id": "#a" } };
    expect(schemaDetails([page, { ...article, "@id": "#a" }, phone, recipe])).toMatchObject({ type: "article" });
    expect(schemaDetails([{ ...phone, mainEntityOfPage: { "@type": "WebPage", "@id": "https://shop.example/phone" } }, article, recipe], { address: "https://shop.example/phone#reviews" })).toMatchObject({ type: "product" });
    expect(schemaDetails([{ ...phone, mainEntityOfPage: "https://shop.example/phone" }, article], { address: "https://news.example/story" })).toMatchObject({ type: "article" });
    const second = { "@type": "WebPage", mainEntity: { "@id": "#second" } };
    expect(schemaDetails([{ "@type": "Article", headline: "First" }, { "@type": "Article", "@id": "#second", headline: "Second" }, second])).toMatchObject({ headline: "Second" });
  });

  test("of several nodes of one type without a main entity, takes the one that names the page, and none when none does", () => {
    const products = Array.from({ length: 40 }, (_, i) => ({ "@type": "Product", name: `P${i}`, url: `https://shop.example/p/${i}`, offers: { price: String(i + 1), priceCurrency: "USD" } }));
    expect(schemaDetails([products])).toBeUndefined();
    expect(schemaDetails([{ "@graph": products }], { address: "https://shop.example/category" })).toBeUndefined();
    expect(schemaDetails([products], { address: "https://shop.example/p/7?ref=list" })).toBeUndefined();
    expect(schemaDetails([products], { address: "https://shop.example/p/7" })).toMatchObject({ name: "P7" });
    const recipes = [
      { "@type": "Recipe", name: "First", recipeIngredient: ["a"] },
      { "@type": "Recipe", "@id": "https://food.example/second#recipe", name: "Second", recipeIngredient: ["b"] },
    ];
    expect(schemaDetails(recipes)).toBeUndefined();
    expect(schemaDetails(recipes, { address: "https://food.example/second" })).toMatchObject({ name: "Second" });
    expect(schemaDetails([...products, { "@type": "Article", headline: "Gift guide" }])).toMatchObject({ type: "article" });
  });

  test("reads offers: the cheapest in the first currency, a range, availability, brand, and codes", () => {
    const product = {
      "@type": "Product",
      name: "Kettle",
      brand: { "@type": "Brand", name: "Acme" },
      sku: "K-100",
      gtin13: "0123456789012",
      offers: [
        { "@type": "Offer", price: "59.00", priceCurrency: "usd", availability: "https://schema.org/OutOfStock" },
        { "@type": "Offer", price: 49.5, priceCurrency: "USD", availability: "http://schema.org/InStock" },
        { "@type": "Offer", price: "10", priceCurrency: "EUR" },
      ],
      aggregateRating: { ratingValue: 9, bestRating: 10, reviewCount: 3 },
    };
    expect(schemaDetails([product])).toEqual({
      type: "product",
      name: "Kettle",
      brand: "Acme",
      price: { text: "49.5", amount: 49.5 },
      currency: "USD",
      lowPrice: 49.5,
      highPrice: 59,
      availability: "in-stock",
      rating: { value: 4.5, count: 3 },
      sku: "K-100",
      gtin: "0123456789012",
    });
    const aggregate = { "@type": "Product", name: "Shirt", offers: { "@type": "AggregateOffer", lowPrice: "12.00", highPrice: "30.00", priceCurrency: "GBP", availability: "PreOrder" } };
    expect(schemaDetails([aggregate])).toEqual({ type: "product", name: "Shirt", price: { text: "12.00", amount: 12 }, currency: "GBP", lowPrice: 12, highPrice: 30, availability: "preorder" });
  });

  test("a product's and a recipe's rating scale runs from 1 to 100, and the value from 0 to its top", () => {
    const rated = (type: string, aggregateRating: unknown) => {
      const found = schemaDetails([{ "@type": type, name: "Kettle", recipeIngredient: ["1 cup water"], offers: { "@type": "Offer", price: "5", priceCurrency: "USD" }, aggregateRating }]);
      return found?.type === "product" || found?.type === "recipe" ? found.rating : "no details";
    };
    for (const type of ["Product", "Recipe"]) {
      expect(rated(type, { ratingValue: 1e-300, bestRating: 1e-300 })).toBeUndefined();
      expect(rated(type, { ratingValue: "0.5", bestRating: "0.5" })).toBeUndefined();
      expect(rated(type, { ratingValue: 0, bestRating: 0 })).toBeUndefined();
      expect(rated(type, { ratingValue: 101, bestRating: 101 })).toBeUndefined();
      expect(rated(type, { ratingValue: 6 })).toBeUndefined();
      expect(rated(type, { ratingValue: -1, bestRating: 5 })).toBeUndefined();
      expect(rated(type, { ratingValue: 91, bestRating: 100, ratingCount: 40 })).toEqual({ value: 4.55, count: 40 });
      expect(rated(type, { ratingValue: 1, bestRating: 1 })).toEqual({ value: 5 });
      expect(rated(type, { ratingValue: "4.25", ratingCount: "12" })).toEqual({ value: 4.25, count: 12 });
    }
    for (const rating of [{ value: 0 }, { value: 4.25, count: 12 }, { value: 5, count: 0 }, { value: 4.55, count: 1e9 }]) {
      const stored = prepareDetails({ type: "product", name: "Kettle", rating });
      expect(stored).toEqual({ type: "product", name: "Kettle", rating });
      expect(prepareDetails(stored)).toEqual(stored);
      expect(prepareDetails({ type: "recipe", name: "Dal", rating })).toEqual({ type: "recipe", name: "Dal", rating });
    }
    for (const rating of [{ value: 5.01 }, { value: -0.1 }, { value: Number.NaN }, { value: "4" }, [4]]) expect(prepareDetails({ type: "product", name: "Kettle", rating })).toEqual({ type: "product", name: "Kettle" });
    expect(prepareDetails({ type: "recipe", name: "Dal", rating: { value: 4, count: 1.5 } })).toEqual({ type: "recipe", name: "Dal", rating: { value: 4 } });
  });

  test("takes a 0 price only when no offer has one above it, reads a range as its low end, and a dot before three digits by the currency", () => {
    const priced = (offers: unknown) => schemaDetails([{ "@type": "Product", name: "P", offers }]);
    expect(priced([{ price: "0", priceCurrency: "EUR" }, { price: "1.299,00", priceCurrency: "EUR" }, { price: "Call for price" }])).toEqual({
      type: "product",
      name: "P",
      price: { text: "1.299,00", amount: 1299 },
      currency: "EUR",
    });
    expect(priced({ price: 0, priceCurrency: "USD" })).toEqual({ type: "product", name: "P", price: { text: "0", amount: 0 }, currency: "USD" });
    expect(priced({ price: "$10 - $20", priceCurrency: "USD" })).toEqual({ type: "product", name: "P", price: { text: "$10 - $20", amount: 10 }, currency: "USD", lowPrice: 10, highPrice: 20 });
    expect(priced({ price: "1.500", priceCurrency: "JPY" })).toMatchObject({ price: { amount: 1500 } });
    expect(priced({ price: "1.500", priceCurrency: "EUR" })).toMatchObject({ price: { amount: 1.5 } });
  });

  test("takes a currency only when its whole text is three letters", () => {
    const priced = (priceCurrency: unknown) => schemaDetails([{ "@type": "Product", name: "P", offers: { price: "12", priceCurrency } }]);
    expect(priced("usd")).toMatchObject({ currency: "USD" });
    expect(priced(" eur ")).toMatchObject({ currency: "EUR" });
    for (const text of ["dollars", "US$", "$", "EURO", "12", ""]) expect(priced(text), text).not.toHaveProperty("currency");
    expect(metaDetails({ ogType: "product", title: "P", price: "12", currency: "dollars", article: false })).not.toHaveProperty("currency");
  });

  test("reads nothing from people, lists, and other types, nor the products an order or a list holds", () => {
    expect(schemaDetails([{ "@type": "Person", name: "Jane" }])).toBeUndefined();
    expect(schemaDetails([{ "@type": "Order", orderedItem: { "@type": "Product", name: "Secret purchase" } }])).toBeNull();
    expect(schemaDetails([{ "@type": "ItemList", itemListElement: [{ "@type": "Product", name: "A" }] }])).toBeUndefined();
    expect(schemaDetails([{ "@type": "Event", name: "Gig" }, "text", 5, null])).toBeUndefined();
  });

  test("reads nothing on an order page, and nothing personal through an @id reference", () => {
    const order = {
      "@graph": [
        { "@type": "Order", "@id": "#order", customer: { "@id": "#me" }, orderedItem: { "@id": "#prod" }, acceptedOffer: { "@id": "#paid" } },
        { "@type": "Person", "@id": "#me", name: "Jane Buyer", email: "jane@example.com" },
        { "@type": "Product", "@id": "#prod", name: "USB cable", offers: { "@id": "#paid" }, brand: { "@id": "#me" }, description: "Bought by jane@example.com" },
        { "@type": "Offer", "@id": "#paid", price: "17.42", priceCurrency: "USD" },
      ],
    };
    expect(schemaDetails([order])).toBeNull();
    expect(schemaDetails([{ "@type": "WebPage", mainEntity: { "@type": "Order", orderedItem: { "@type": "Product", name: "Cable" } } }])).toBeNull();
    expect(schemaDetails([{ "@type": "Invoice", referencesOrder: { "@type": "Order" } }])).toBeNull();
    const untyped = { "@graph": [{ "@type": "CheckoutPage", acceptedOffer: { "@id": "#paid" }, orderedItem: { "@id": "#prod" } }, ...order["@graph"].slice(1)] };
    expect(schemaDetails([untyped])).toBeUndefined();
    expect(schemaDetails([{ "@type": ["Person", "Product"], name: "Jane Buyer" }])).toBeUndefined();
    const product = {
      "@graph": [
        { "@type": "Product", name: "Lamp", brand: { "@id": "#me" }, offers: [{ "@id": "#me" }, { "@id": "#offer" }] },
        { "@type": "Person", "@id": "#me", name: "Jane Buyer", price: "1.00" },
        { "@type": "Offer", "@id": "#offer", price: "30.00", priceCurrency: "USD" },
      ],
    };
    expect(schemaDetails([product])).toEqual({ type: "product", name: "Lamp", price: { text: "30.00", amount: 30 }, currency: "USD" });
    const brand = { "@graph": [{ "@type": "Product", name: "Lamp", brand: { "@id": "#acme" } }, { "@type": "Brand", "@id": "#acme", name: "Acme" }] };
    expect(schemaDetails([brand])).toMatchObject({ brand: "Acme" });
    for (const address of ["mailto:jane@example.com", "https://example.com/jane", "tel:+15550100", "javascript:alert(1)"]) {
      for (const given of [address, { "@type": "Brand", name: address }]) expect(schemaDetails([{ "@type": "Product", name: "Lamp", brand: given }]), address).toEqual({ type: "product", name: "Lamp" });
    }
    expect(metaDetails({ article: false, ogType: "product", title: "Lamp", brand: "mailto:jane@example.com" })).toEqual({ type: "product", name: "Lamp" });
    expect(metaDetails({ article: false, ogType: "product", title: "Lamp", brand: "Acme" })).toEqual({ type: "product", name: "Lamp", brand: "Acme" });
    const article = {
      "@graph": [
        { "@type": "NewsArticle", headline: "H", author: [{ "@id": "#writer" }, { "@id": "#thing" }], publisher: { "@id": "#thing" } },
        { "@type": "Person", "@id": "#writer", name: "Rita Reporter" },
        { "@type": "Product", "@id": "#thing", name: "Not a person" },
        { "@type": "ProfilePage", mainEntity: { "@type": "Person", name: "Signed In Viewer" } },
      ],
    };
    expect(schemaDetails([article])).toEqual({ type: "article", headline: "H", authors: ["Rita Reporter"] });
  });

  test("names no author that is an address, and holds no address of any kind", () => {
    const found = schemaDetails([{ "@type": "Article", headline: "H", author: ["javascript:alert(1)", { name: "https://evil.example/" }, { name: "Ann" }], url: "javascript:alert(1)", image: "https://x/y.png" }]);
    expect(found).toEqual({ type: "article", headline: "H", authors: ["Ann"] });
  });

  test("stops at its depth and node limits", () => {
    let deep: unknown = { "@type": "Recipe", name: "Deep" };
    for (let i = 0; i < 1000; i++) deep = [deep];
    expect(schemaDetails([deep])).toBeUndefined();
    let nested: Record<string, unknown> = { "@type": "Recipe", name: "Deep" };
    for (let i = 0; i < 1000; i++) nested = { "@type": "WebPage", mainEntity: nested };
    expect(schemaDetails([nested])).toBeUndefined();
    const many = [...Array.from({ length: 5000 }, () => ({ "@type": "Thing" })), { "@type": "Recipe", name: "Late" }];
    expect(schemaDetails([many])).toBeUndefined();
    expect(schemaDetails([{ "@type": "Recipe", name: "Shallow" }])).toMatchObject({ name: "Shallow" });
  });

  test("ends a reference cycle, and spends at most READ_NODES nodes across every reference it follows", () => {
    const refs = (id: string, n: number) => Array.from({ length: n }, () => ({ "@id": id }));
    const cycle = { "@graph": [{ "@type": "Product", name: "Lamp", offers: refs("#o", 60) }, { "@id": "#o", "@type": "Offer", price: "12.00", priceCurrency: "USD", offers: refs("#o", 60) }] };
    expect(schemaDetails([cycle])).toEqual({ type: "product", name: "Lamp", price: { text: "12.00", amount: 12 }, currency: "USD" });
    const sections = ["#s1", "#s2", "#s3", "#s4"].map((id, i, all) => ({ "@id": id, "@type": "HowToSection", itemListElement: refs(all[(i + 1) % all.length] as string, 200) }));
    const fan = { "@graph": [{ "@type": "Recipe", name: "Fan", recipeInstructions: refs("#s1", 200) }, ...sections] };
    // The clock counts how often the read looks at it: once per node it spends, and once per reference still pending when the nodes run out.
    let looks = 0;
    expect(schemaDetails([fan], {}, new ReadBudget(() => looks++))).toEqual({ type: "recipe", name: "Fan" });
    expect(looks).toBeLessThan(READ_NODES + 1_000);
    expect(() => schemaDetails([fan], {}, new ReadBudget(() => looks++, looks + 100))).toThrow(DetailsTimeout);
  });

  test("reads no inherited property and stays inert to __proto__", () => {
    const parsed = JSON.parse('{"@type":"Recipe","name":"R","__proto__":{"recipeIngredient":["poison"]},"recipeInstructions":[{"__proto__":{"text":"poison"}}]}') as unknown;
    expect(schemaDetails([parsed])).toEqual({ type: "recipe", name: "R" });
    const inherited = Object.create({ name: "Inherited" }) as Record<string, unknown>;
    inherited["@type"] = "Product";
    inherited["brand"] = "B";
    expect(schemaDetails([inherited])).toEqual({ type: "product", brand: "B" });
  });
});

describe("a video", () => {
  const WATCH = "https://video.example/watch?v=abc123";
  const video = {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    "@id": WATCH,
    name: "Envenom - Live at the Annex",
    author: { "@type": "Person", name: "Envenom", url: "https://video.example/@envenom" },
    duration: "PT3M57S",
    uploadDate: "2026-11-04T09:30:00-08:00",
    datePublished: "2020-01-01",
    description: "Recorded live.<br>Mixed by <b>Ana</b>.\u202E\u200B\n\nTracklist below.",
    thumbnailUrl: "https://cdn.example/t.jpg",
    embedUrl: "https://video.example/embed/abc123",
    interactionStatistic: [
      { "@type": "InteractionCounter", interactionType: "https://schema.org/LikeAction", userInteractionCount: "212" },
      { "@type": "InteractionCounter", interactionType: { "@type": "WatchAction" }, userInteractionCount: 48_210 },
    ],
  };

  test("reads its channel, length in seconds, upload day, description with its line breaks, and views, and no image or address", () => {
    const read = schemaDetails([video], { address: WATCH });
    expect(read).toEqual({
      type: "video",
      channel: "Envenom",
      duration: 237,
      published: Date.parse("2026-11-04T09:30:00-08:00"),
      description: "Recorded live.\nMixed by Ana.\n\nTracklist below.",
      views: 48_210,
    });
    expect(JSON.stringify(read)).not.toMatch(/https?:|cdn|embed/);
    expect(schemaDetails([{ ...video, author: undefined, creator: { "@type": "Organization", name: "Annex Sessions" } }], { address: WATCH })).toMatchObject({ channel: "Annex Sessions" });
    expect(schemaDetails([{ ...video, author: { "@type": "Person", name: "https://video.example/@envenom" } }], { address: WATCH })).not.toHaveProperty("channel");
    expect(schemaDetails([{ ...video, uploadDate: undefined }], { address: WATCH })).toMatchObject({ published: Date.UTC(2020, 0, 1) });
  });

  test("drops an enormous, negative, or garbage duration and keeps the rest", () => {
    for (const duration of ["P400D", "PT99999999H", "PT-3M", "P1Y", "three minutes", "PT0S", 237, "237", { "@value": "-PT3M" }]) {
      const read = schemaDetails([{ ...video, duration }], { address: WATCH });
      expect(read, JSON.stringify(duration)).toMatchObject({ type: "video", channel: "Envenom" });
      expect(read, JSON.stringify(duration)).not.toHaveProperty("duration");
    }
  });

  test("is what a watch page is about: on its own, as the main entity, or as a page's one video", () => {
    expect(schemaDetails([video], { address: WATCH })).toMatchObject({ type: "video" });
    expect(schemaDetails([{ "@type": "WebPage", "@id": WATCH, video: { ...video } }], { address: WATCH })).toMatchObject({ type: "video", channel: "Envenom" });
    expect(schemaDetails([{ "@type": "ItemPage", video: [{ "@id": WATCH }] }, { "@graph": [video] }], { address: WATCH })).toMatchObject({ type: "video" });
    expect(schemaDetails([{ "@type": "WebPage", video: [{ ...video, "@id": undefined }, { ...video, "@id": undefined, name: "Other" }] }], { address: WATCH })).toBeUndefined();
    const article = { "@type": "NewsArticle", headline: "Band plays the Annex", datePublished: "2026-11-05", author: { "@type": "Person", name: "Jo Writer" } };
    expect(schemaDetails([{ "@type": "WebPage", mainEntity: { "@id": WATCH } }, article, video], { address: WATCH })).toMatchObject({ type: "video" });
  });

  test("gives way to an article or a product on the same page unless the page names it as its main entity", () => {
    const article = { "@type": "NewsArticle", headline: "Band plays the Annex", datePublished: "2026-11-05" };
    const product = { "@type": "Product", name: "Annex amp", offers: { "@type": "Offer", price: "499", priceCurrency: "USD" } };
    const embedded = { ...video, "@id": undefined, url: undefined };
    expect(schemaDetails([article, embedded], { address: "https://news.example/story" })).toMatchObject({ type: "article" });
    expect(schemaDetails([{ ...article, video: embedded }], { address: "https://news.example/story" })).toMatchObject({ type: "article" });
    expect(schemaDetails([{ ...embedded, mainEntityOfPage: true }, article], { address: "https://news.example/story" })).toMatchObject({ type: "article" });
    expect(schemaDetails([{ "@type": "WebPage", mainEntity: embedded }, article], { address: "https://news.example/story" })).toMatchObject({ type: "video" });
    expect(schemaDetails([product, embedded], { address: "https://shop.example/amp", ogType: "video.other" })).toMatchObject({ type: "product" });
    expect(schemaDetails([{ ...recipe, video: embedded }])).toMatchObject({ type: "recipe" });
    expect(schemaDetails([video, { "@type": "SocialMediaPosting", author: { "@type": "Person", alternateName: "fan" }, text: "Great set", datePublished: "2026-11-05" }], { address: WATCH })).toMatchObject({ type: "video" });
  });

  test("of a listing's videos, takes none, and of a single-page site's stale data, takes no other video's", () => {
    const channel = Array.from({ length: 30 }, (_, i) => ({ ...video, "@id": `https://video.example/watch?v=v${i}`, name: `Video ${i}` }));
    expect(schemaDetails(channel, { address: "https://video.example/@envenom/videos" })).toBeUndefined();
    expect(schemaDetails([{ "@type": "ItemList", itemListElement: channel }], { address: "https://video.example/results?q=envenom" })).toBeUndefined();
    expect(schemaDetails(channel, { address: "https://video.example/watch?v=v7&t=42s" })).toMatchObject({ type: "video" });
    expect(schemaDetails([video], { address: "https://video.example/watch?v=zzz999" })).toBeUndefined();
    expect(schemaDetails([{ ...video, "@id": undefined, url: "/watch?v=abc123" }], { address: `${WATCH}&list=PL1#t=5` })).toMatchObject({ type: "video" });
    expect(schemaDetails([{ ...video, "@id": "_:b0", url: undefined }], { address: "https://video.example/anything" })).toBeUndefined();
    expect(schemaDetails([{ "@type": "WebPage", mainEntity: { "@id": "_:b0" } }, { ...video, "@id": "_:b0", url: undefined }], { address: "https://video.example/anything" })).toMatchObject({ type: "video" });
  });

  test("without an address, counts only as the page's main entity or on a video.* page whose og:url covers it, since embed snippets carry only embedUrl", () => {
    const embedded = { ...video, "@id": undefined, url: undefined };
    const landing = "https://saas.example/";
    expect(schemaDetails([embedded], { address: landing })).toBeUndefined();
    expect(schemaDetails([embedded])).toBeUndefined();
    expect(schemaDetails([{ ...embedded, mainEntityOfPage: true }], { address: landing })).toBeUndefined();
    expect(schemaDetails([embedded], { address: landing, ogType: "article", ogUrl: landing })).toBeUndefined();
    expect(schemaDetails([embedded], { address: landing, ogType: "video.other" })).toBeUndefined();
    expect(schemaDetails([embedded], { address: landing, ogType: "video.other", ogUrl: "https://saas.example/other" })).toBeUndefined();
    expect(schemaDetails([embedded], { address: WATCH, ogType: "video.other", ogUrl: WATCH })).toMatchObject({ type: "video", channel: "Envenom" });
    expect(schemaDetails([{ "@type": "ItemPage", mainEntity: embedded }], { address: landing })).toMatchObject({ type: "video" });
    expect(schemaRead([{ "@type": "ItemPage", mainEntity: embedded }], { address: landing })).toMatchObject({ main: true, covers: undefined, name: "Envenom - Live at the Annex" });
    expect(schemaRead([video], { address: WATCH })).toMatchObject({ main: false, covers: true });
  });

  test("sameVideo joins two sources' videos only when both cover the page, or one has no address and the names match", () => {
    const details = { type: "video" as const };
    expect(sameVideo({ details, main: false, covers: true }, { details, main: false, covers: true })).toBe(true);
    expect(sameVideo({ details, main: false, covers: true, name: "A" }, { details, main: false, covers: undefined, name: "A" })).toBe(true);
    expect(sameVideo({ details, main: false, covers: undefined, name: "A" }, { details, main: false, covers: undefined, name: "A" })).toBe(true);
    expect(sameVideo({ details, main: false, covers: true, name: "A" }, { details, main: false, covers: undefined, name: "B" })).toBe(false);
    expect(sameVideo({ details, main: false, covers: true }, { details, main: false, covers: undefined })).toBe(false);
    expect(sameVideo({ details, main: false, covers: false, name: "A" }, { details, main: false, covers: undefined, name: "A" })).toBe(false);
  });

  test("youtubeId reads one video id from every form of a YouTube address, and covers compares them", () => {
    for (const address of [
      "https://www.youtube.com/watch?v=Xb7Qm2Lp9Ra",
      "https://youtube.com/watch?v=Xb7Qm2Lp9Ra&t=42s",
      "https://m.youtube.com/watch?v=Xb7Qm2Lp9Ra&list=PL1",
      "https://music.youtube.com/watch?v=Xb7Qm2Lp9Ra",
      "https://www.youtube.com/shorts/Xb7Qm2Lp9Ra",
      "https://www.youtube.com/live/Xb7Qm2Lp9Ra?si=abc",
      "https://youtu.be/Xb7Qm2Lp9Ra?t=5",
    ]) {
      expect(youtubeId(address), address).toBe("Xb7Qm2Lp9Ra");
      expect(covers("https://www.youtube.com/watch?v=Xb7Qm2Lp9Ra", address), address).toBe(true);
    }
    expect(youtubeId("https://www.youtube.com/watch?v=OTHERvideo1&v=Xb7Qm2Lp9Ra")).toBe("OTHERvideo1");
    expect(covers("https://www.youtube.com/watch?v=Xb7Qm2Lp9Ra", "https://www.youtube.com/watch?v=OTHERvideo1&v=Xb7Qm2Lp9Ra")).toBe(false);
    expect(covers("https://www.youtube.com/watch?v=Xb7Qm2Lp9Ra", "https://www.youtube.com/@envenom/videos")).toBe(false);
    for (const address of ["https://www.youtube.com/@envenom", "https://www.youtube.com/watch", "https://www.youtube.com/watch?v=a/b", "https://youtube.example/watch?v=Xb7Qm2Lp9Ra", "https://notyoutube.com/shorts/Xb7Qm2Lp9Ra", "ftp://youtu.be/Xb7Qm2Lp9Ra"]) {
      expect(youtubeId(address), address).toBeUndefined();
    }
  });

  test("covers compares host and path and requires each of the address's parameters in the page's", () => {
    expect(covers(WATCH, `${WATCH}&t=5s`)).toBe(true);
    expect(covers("https://video.example/v/1/", "https://video.example/v/1")).toBe(true);
    expect(covers(WATCH, "https://video.example/watch?v=other")).toBe(false);
    expect(covers(WATCH, "https://video.example/watch")).toBe(false);
    expect(covers(WATCH, "http://video.example:8443/watch?v=abc123")).toBe(true);
    expect(covers(WATCH, "https://evil.example/watch?v=abc123")).toBe(false);
    expect(covers("not a url", "also not")).toBe(false);
  });

  test("gives nothing on an order page, and nothing from 10,000 video nodes past the read's node budget", () => {
    expect(schemaDetails([video, { "@type": "Order", orderedItem: { "@type": "Product", name: "Download" } }], { address: WATCH })).toBeNull();
    expect(schemaDetails([{ "@type": "Order", orderedItem: video }], { address: WATCH })).toBeNull();
    const many = Array.from({ length: 10_000 }, (_, i) => ({ "@type": "VideoObject", name: `V${i}`, duration: "PT1M" }));
    expect(schemaDetails([many], { address: WATCH }, new ReadBudget())).toBeUndefined();
  });

  test("withVideo fills a video's gaps from a later source's read of it", () => {
    expect(withVideo({ type: "video", published: 1 }, { type: "video", channel: "Envenom", published: 2, duration: 19 })).toEqual({ type: "video", channel: "Envenom", published: 1, duration: 19 });
  });
});

describe("a repository", () => {
  const HOME = "https://code.example/ana/lantern";
  const code = (fields: Record<string, unknown> = {}) => ({
    "@context": "https://schema.org",
    "@type": "SoftwareSourceCode",
    codeRepository: HOME,
    name: "lantern",
    description: "A tiny static site server.",
    programmingLanguage: { "@type": "ComputerLanguage", name: "Go" },
    license: "https://spdx.org/licenses/MIT.html",
    keywords: "http, static-site,server",
    ...fields,
  });

  test("a SoftwareSourceCode whose codeRepository is the page and whose name is its path's last part: owner and name from the address, description, language, license, and keywords as topics", () => {
    expect(schemaDetails([code()], { address: HOME })).toEqual({ type: "repository", owner: "ana", name: "lantern", description: "A tiny static site server.", language: "Go", license: "MIT", topics: ["http", "static-site", "server"] });
    expect(schemaDetails([code({ codeRepository: "/ana/lantern/" })], { address: `${HOME}#readme` })).toMatchObject({ owner: "ana", name: "lantern" });
    expect(schemaDetails([code({ name: "Lantern", programmingLanguage: "Go", license: { "@type": "CreativeWork", name: "MIT License" } })], { address: HOME })).toMatchObject({ language: "Go", license: "MIT License" });
  });

  test("a project's site that describes code hosted elsewhere, or code without an address, gives nothing", () => {
    expect(schemaDetails([code()], { address: "https://lantern.example/" })).toBeUndefined();
    expect(schemaDetails([code({ codeRepository: "https://github.com/ana/lantern", mainEntityOfPage: true })], { address: "https://lantern.example/docs/intro" })).toBeUndefined();
    expect(schemaDetails([code({ codeRepository: undefined })], { address: HOME })).toBeUndefined();
    expect(schemaDetails([code({ codeRepository: undefined, url: "//evil.example/ana/lantern" })], { address: HOME })).toBeUndefined();
    expect(schemaDetails([code({ codeRepository: "https://code.example/lantern" })], { address: "https://code.example/lantern" })).toBeUndefined();
  });

  test("a page that names only itself with url or @id, or whose path doesn't end in the code's name, gives nothing: a package registry's page or a post", () => {
    expect(schemaDetails([code({ codeRepository: undefined, url: "/ana/lantern/" })], { address: HOME })).toBeUndefined();
    expect(schemaDetails([code({ codeRepository: undefined, "@id": HOME })], { address: HOME })).toBeUndefined();
    const npm = "https://www.npmjs.com/package/left-pad";
    expect(schemaDetails([code({ name: "left-pad", codeRepository: "https://github.com/stevemao/left-pad" })], { address: npm })).toBeUndefined();
    expect(schemaDetails([code({ name: "left-pad", codeRepository: undefined, url: npm })], { address: npm })).toBeUndefined();
    expect(schemaDetails([code({ name: "x", codeRepository: undefined, url: "/2024/05/post" })], { address: "https://blog.example/2024/05/post" })).toBeUndefined();
    expect(schemaDetails([code({ name: "x", codeRepository: "https://blog.example/2024/05/post" })], { address: "https://blog.example/2024/05/post" })).toBeUndefined();
    expect(schemaDetails([code({ name: undefined })], { address: HOME })).toBeUndefined();
    expect(schemaDetails([code({ name: "other" })], { address: HOME })).toBeUndefined();
  });

  test("takes no license address but the SPDX list's and the Open Source Initiative's", () => {
    expect(schemaDetails([code({ license: "https://opensource.org/licenses/Apache-2.0" })], { address: HOME })).toMatchObject({ license: "Apache-2.0" });
    expect(schemaDetails([code({ license: "https://evil.example/licenses/MIT" })], { address: HOME })).not.toHaveProperty("license");
    expect(schemaDetails([code({ license: "javascript:alert(1)" })], { address: HOME })).not.toHaveProperty("license");
  });

  test("gives way to a recipe, a product, or an article unless it is the page's main entity, and outranks a post", () => {
    const article = { "@context": "https://schema.org", "@type": "Article", headline: "Lantern 2.0 is out", url: HOME };
    expect(schemaDetails([article, code()], { address: HOME })?.type).toBe("article");
    expect(schemaDetails([{ "@context": "https://schema.org", "@type": "WebPage", mainEntity: code() }, article], { address: HOME })?.type).toBe("repository");
    const posting = { "@context": "https://schema.org", "@type": "DiscussionForumPosting", text: "First!", datePublished: "2026-01-01", author: { "@type": "Person", alternateName: "ana" }, url: HOME };
    expect(schemaDetails([posting, code()], { address: HOME })?.type).toBe("repository");
  });

  test("withMeta fills the description from meta elements only when they describe its page", () => {
    const bare = { type: "repository" as const, owner: "ana", name: "lantern" };
    expect(withMeta(bare, { article: false, description: "From the page.", url: HOME }, HOME)).toEqual({ ...bare, description: "From the page." });
    expect(withMeta(bare, { article: false, description: "Another page's.", url: "https://code.example/ana/other" }, HOME)).toEqual(bare);
    expect(withMeta(bare, { article: false, description: "No address." }, HOME)).toEqual(bare);
  });
});

describe("metaDetails and withMeta", () => {
  test("make a video of a video.* og:type that names a video, when og:url covers the page", () => {
    const unaddressed = {
      ogType: "video.other",
      title: "Envenom - Live",
      description: "Recorded live.",
      authors: ["https://video.example/@envenom", "Envenom"],
      videoDuration: "237",
      videoReleased: "2026-11-04",
      video: true,
      article: false,
    };
    const meta = { ...unaddressed, url: "https://video.example/watch?v=abc123" };
    const page = "https://video.example/watch?v=abc123&t=1";
    expect(metaDetails(meta, page)).toEqual({ type: "video", channel: "Envenom", duration: 237, published: Date.UTC(2026, 10, 4), description: "Recorded live." });
    expect(metaDetails(unaddressed, page)).toBeUndefined();
    expect(metaDetails(meta, "https://video.example/watch?v=other")).toBeUndefined();
    expect(metaDetails({ ...meta, video: false }, page)).toBeUndefined();
    expect(metaDetails({ ...meta, ogType: "website" }, page)).toBeUndefined();
    expect(withMeta({ type: "video", channel: "From data" }, meta, page)).toEqual({ type: "video", channel: "From data", duration: 237, published: Date.UTC(2026, 10, 4), description: "Recorded live." });
    expect(withMeta({ type: "video", channel: "From data" }, meta, "https://video.example/watch?v=other")).toEqual({ type: "video", channel: "From data" });
  });

  test("make an article of og:type article only when Readability found an article", () => {
    const meta = { ogType: "article", title: "Title", siteName: "Site", authors: ["Jane Doe", "https://facebook.com/jane"], published: "2026-01-02", article: true };
    expect(metaDetails(meta)).toEqual({ type: "article", headline: "Title", authors: ["Jane Doe"], publisher: "Site", published: Date.UTC(2026, 0, 2) });
    expect(metaDetails({ ...meta, article: false })).toBeUndefined();
    expect(metaDetails({ ogType: "website", title: "T", article: true })).toBeUndefined();
  });

  test("make a product of og:type product with its price tags", () => {
    expect(metaDetails({ ogType: "product", title: "Lamp", price: "1.299,00", currency: "eur", availability: "in stock", article: false })).toEqual({
      type: "product",
      name: "Lamp",
      price: { text: "1.299,00", amount: 1299 },
      currency: "EUR",
      availability: "in-stock",
    });
  });

  test("withMeta fills only what the structured data lacks", () => {
    const filled = withMeta({ type: "article", headline: "From JSON-LD" }, { title: "From og", description: "Summary", siteName: "Site", time: "2026-05-01", article: true });
    expect(filled).toEqual({ type: "article", headline: "From JSON-LD", description: "Summary", publisher: "Site", published: Date.UTC(2026, 4, 1) });
  });
});

describe("a paper", () => {
  const PAGE = "https://journal.example/articles/jx-2024-0117";
  const TITLE = "Lantern Fish Migrate by Moonlight";
  const at = { address: PAGE, titles: [`${TITLE} | Journal of Night Fish`] };
  const work = (fields: Record<string, unknown> = {}) => ({
    "@context": "https://schema.org",
    "@type": "ScholarlyArticle",
    headline: TITLE,
    author: [
      { "@type": "Person", name: "Ana Ferro" },
      { "@type": "Person", name: "Dmitri Okafor" },
    ],
    datePublished: "2024-03-07",
    description: "We tagged 400 lantern fish.\nThey rose with the moon.",
    sameAs: "https://doi.org/10.5555/jx.2024.0117",
    isPartOf: { "@type": "PublicationIssue", issueNumber: "3", isPartOf: { "@type": "PublicationVolume", volumeNumber: "12", isPartOf: { "@type": "Periodical", name: "Journal of Night Fish" } } },
    pageStart: "41",
    pageEnd: "58",
    ...fields,
  });

  test("a ScholarlyArticle: title, authors, journal, date, abstract with its line breaks, DOI, volume, issue, and pages", () => {
    expect(schemaDetails([work()], at)).toEqual({
      type: "paper",
      title: TITLE,
      authors: ["Ana Ferro", "Dmitri Okafor"],
      venue: "Journal of Night Fish",
      date: "2024-03-07",
      abstract: "We tagged 400 lantern fish.\nThey rose with the moon.",
      doi: "10.5555/jx.2024.0117",
      volume: "12",
      issue: "3",
      pages: "41–58",
    });
    expect(schemaDetails([work({ abstract: "The abstract.", identifier: { "@type": "PropertyValue", propertyID: "arXiv", value: "4903.01234v2" } })], at)).toMatchObject({ abstract: "The abstract.", arxiv: "4903.01234" });
    expect(schemaDetails([work({ datePublished: "2024" })], at)).toMatchObject({ date: "2024" });
  });

  test("a plain Article counts as a paper only when it names a DOI; a news story or blog post with one stays what it is", () => {
    const article = (fields: Record<string, unknown>) => ({ "@context": "https://schema.org", "@type": "Article", headline: TITLE, author: { "@type": "Person", name: "Ana Ferro" }, ...fields });
    expect(schemaDetails([article({ identifier: "doi:10.5555/jx.2024.0117" })], at)?.type).toBe("paper");
    expect(schemaDetails([article({ sameAs: ["https://doi.org/10.5555/jx.2024.0117"] })], at)?.type).toBe("paper");
    expect(schemaDetails([article({})], at)?.type).toBe("article");
    expect(schemaDetails([article({ "@type": "NewsArticle", identifier: "doi:10.5555/jx.2024.0117" })], at)?.type).toBe("article");
    expect(schemaDetails([article({ "@type": ["Article", "BlogPosting"], identifier: "doi:10.5555/jx.2024.0117" })], at)?.type).toBe("article");
  });

  test("a ScholarlyArticle without an author, a DOI, or an arXiv id reads as an article", () => {
    expect(schemaDetails([work({ author: undefined, sameAs: undefined })], at)).toMatchObject({ type: "article", headline: TITLE });
    expect(schemaDetails([work({ author: undefined })], at)).toMatchObject({ type: "paper", doi: "10.5555/jx.2024.0117" });
  });

  test("its title must be the page's title or a main heading; otherwise the page reads as it did without papers", () => {
    expect(schemaDetails([work()], { address: PAGE, titles: ["lantern  fish migrate by moonlight - arXiv"] })?.type).toBe("paper");
    expect(schemaDetails([work({ headline: "Lantern fish: <i>migrate</i> by moonlight" })], { address: PAGE, titles: ["Lantern Fish Migrate by Moonlight"] })?.type).toBe("paper");
    expect(schemaDetails([work({ url: "https://www.journal.example/articles/jx-2024-0117" })], { address: "https://journal-example.proxy.example/doi/full/10.5555/jx.2024.0117", titles: [TITLE] })?.type).toBe("paper");
    expect(schemaDetails([work()], { address: "https://news.example/press/1", titles: ["University study finds fish rise by the moon"] })).toMatchObject({ type: "article", headline: TITLE });
    expect(schemaDetails([work()], { address: PAGE })).toMatchObject({ type: "article", headline: TITLE });
    const post = { "@context": "https://schema.org", "@type": "BlogPosting", headline: "My take on the moon study", author: { "@type": "Person", name: "Ana Blogger" } };
    const blog = { address: "https://blog.example/post/1", titles: ["My take on the moon study"] };
    expect(schemaDetails([post, work({ url: "https://doi.org/10.5555/jx.2024.0117" })], blog)).toEqual(schemaRead([post, work({ url: "https://doi.org/10.5555/jx.2024.0117" })], blog)?.details);
    expect(schemaDetails([post, work({ url: "https://doi.org/10.5555/jx.2024.0117" })], blog)?.type).not.toBe("paper");
    expect(schemaDetails([work({ headline: "Lantern" })], { address: PAGE, titles: ["Lantern Festival Guide"] })?.type).toBe("paper");
  });

  test("on an arXiv abstract page, the id in the address ties the work whatever the titles say", () => {
    const arxiv = "https://arxiv.org/abs/4903.01234v3";
    const preprint = work({ headline: "Another Title", sameAs: undefined, identifier: "arXiv:4903.01234" });
    expect(schemaDetails([preprint], { address: arxiv })).toMatchObject({ type: "paper", arxiv: "4903.01234" });
    expect(schemaDetails([work({ headline: "Another Title", sameAs: undefined, identifier: "arXiv:4903.09999" })], { address: arxiv })?.type).toBe("article");
  });

  test("a listing of several works gives nothing; of several works whose title is the page's, the main entity or the one that names the page counts", () => {
    const other = work({ headline: "Squid Sleep Less in Summer", url: "https://journal.example/articles/jx-2024-0200", sameAs: "https://doi.org/10.5555/jx.2024.0200" });
    expect(schemaDetails([work({ url: "https://journal.example/articles/jx-2024-0117" }), other], { address: "https://journal.example/toc/12/3", titles: ["Volume 12, Issue 3"] })).toBeUndefined();
    expect(schemaDetails([work({ url: undefined }), work({ url: undefined, headline: "Another" })], { address: "https://journal.example/search?q=fish", titles: ["Search results"] })).toBeUndefined();
    expect(schemaDetails([work({ url: "" }), work({ url: "", headline: "Another" })], { address: "https://journal.example/search?q=fish", titles: ["Search results"] })).toBeUndefined();
    expect(schemaDetails([work({ url: PAGE }), other], at)).toMatchObject({ type: "paper", title: TITLE });
    expect(schemaDetails([other, work({ url: undefined })], at)).toMatchObject({ type: "paper", title: TITLE });
    const twin = work({ url: "https://journal.example/articles/jx-2024-0300", sameAs: "https://doi.org/10.5555/jx.2024.0300" });
    expect(schemaDetails([{ "@context": "https://schema.org", "@type": "WebPage", mainEntity: work() }, twin], at)).toMatchObject({ doi: "10.5555/jx.2024.0117" });
    expect(schemaDetails([twin, work({ url: PAGE })], at)).toMatchObject({ doi: "10.5555/jx.2024.0117" });
    expect(schemaDetails([twin, work({ url: undefined })], at)?.type).not.toBe("paper");
  });

  test("outranks only an article and a post: a recipe, a product, and a main video stand", () => {
    const article = { "@context": "https://schema.org", "@type": "BlogPosting", headline: "Our new paper", url: PAGE };
    expect(schemaDetails([article, work()], at)?.type).toBe("paper");
    expect(schemaDetails([recipe, work()], at)?.type).toBe("recipe");
    const product = { "@context": "https://schema.org", "@type": "Product", name: "Reprint", offers: { "@type": "Offer", price: "30", priceCurrency: "USD" } };
    expect(schemaDetails([product, work()], { ...at, ogType: "product" })?.type).toBe("product");
    expect(schemaDetails([{ ...product, mainEntityOfPage: PAGE }, work()], at)?.type).toBe("product");
    const video = { "@context": "https://schema.org", "@type": "VideoObject", name: "Talk", uploadDate: "2024-03-07", url: PAGE };
    expect(schemaDetails([{ "@context": "https://schema.org", "@type": "WebPage", mainEntity: video }, work()], at)?.type).toBe("video");
  });

  test("schemaRead reads a scholarly node as an article, and schemaReads gives the paper beside it", () => {
    expect(schemaRead([work()], at)?.details).toMatchObject({ type: "article", headline: TITLE });
    expect(schemaReads([work()], at)?.paper).toMatchObject({ type: "paper", title: TITLE });
    expect(schemaReads([work()], { address: PAGE })?.paper).toBeUndefined();
  });

  test("keeps no address or email as an author's name, and no tags, bidi, or invisible characters", () => {
    const read = schemaDetails([work({ author: ["mailto:ana@example.org", "https://orcid.org/0000-0001-0000-0000", { "@type": "Person", name: "Ana​ Fe‮rro" }, { "@type": "Person", name: "<b>Dmitri</b>" }, { "@type": "Person", name: "K.S.Rao" }] })], at);
    expect(read).toMatchObject({ authors: ["Ana Ferro", "Dmitri", "K.S.Rao"] });
  });
});

describe("metaPaper", () => {
  const meta = (entries: Record<string, string | string[]>, rest: Partial<PageMeta> = {}): PageMeta => {
    const scholarly = new Map(Object.entries(entries).map(([key, value]) => [key, [value].flat()]));
    return { article: false, scholarly, citationAuthors: scholarly.get("citation_author")?.filter((name) => !addressLike(name)).length ?? 0, ...rest };
  };
  const highwire = {
    citation_title: "Lantern Fish Migrate by Moonlight",
    citation_author: ["Ferro, Ana", "Okafor, Dmitri"],
    citation_publication_date: "2024/03/07",
    citation_journal_title: "Journal of Night Fish",
    citation_volume: "12",
    citation_issue: "3",
    citation_firstpage: "41",
    citation_lastpage: "58",
    citation_doi: "10.5555/jx.2024.0117",
    citation_abstract: "We tagged 400 lantern fish.",
  };
  const LONG = "We tagged four hundred lantern fish across three seasons and followed each one by its glow. ".repeat(3).trim();

  test("reads the Highwire set: authors as the page writes them, journal, date, pages, DOI, and abstract", () => {
    expect(metaPaper(meta(highwire))).toEqual({
      type: "paper",
      title: "Lantern Fish Migrate by Moonlight",
      authors: ["Ferro, Ana", "Okafor, Dmitri"],
      venue: "Journal of Night Fish",
      date: "2024-03-07",
      abstract: "We tagged 400 lantern fish.",
      doi: "10.5555/jx.2024.0117",
      volume: "12",
      issue: "3",
      pages: "41–58",
    });
  });

  test("an arXiv page: arXiv as the venue, the id without its version, citation_date", () => {
    expect(metaPaper(meta({ citation_title: "Attention Spans of Moths", citation_author: "Ferro, Ana", citation_date: "2017/06/12", citation_arxiv_id: "4906.01234v7", citation_pdf_url: "https://arxiv.org/pdf/4906.01234" }))).toMatchObject({ venue: "arXiv", arxiv: "4906.01234", date: "2017-06-12" });
    expect(metaPaper(meta({ citation_title: "x", citation_author: "Ferro, Ana", citation_conference_title: "Proceedings of the Moth Conference", citation_publication_date: "June 2019" }))).toMatchObject({ venue: "Proceedings of the Moth Conference", date: "2019-06" });
  });

  test("Dublin Core and PRISM fill what the Highwire set leaves out of a paper it describes", () => {
    const filled = { citation_title: "Lantern Fish", citation_doi: "10.5555/x.1", "dc.creator": ["Ana Ferro", "ana@example.org"], "prism.publicationname": "Night Fish", "prism.volume": "4", "dc.date": "2024-03-07", "dc.description": LONG };
    expect(metaPaper(meta(filled))).toEqual({ type: "paper", title: "Lantern Fish", authors: ["Ana Ferro"], venue: "Night Fish", date: "2024-03-07", abstract: LONG, doi: "10.5555/x.1", volume: "4" });
    const alone = { citation_title: "Lantern Fish", "dc.creator": "Ana Ferro", "prism.doi": "10.5555/x.1", "prism.publicationname": "Night Fish" };
    expect(metaPaper(meta(alone))).toBeUndefined();
    expect(metaPaper(meta(alone), true)).toMatchObject({ type: "paper", authors: ["Ana Ferro"], doi: "10.5555/x.1", venue: "Night Fish" });
  });

  test("a Dublin Core description shorter than 200 characters, as a site's tagline is, is no abstract", () => {
    const tagline = metaPaper(meta({ ...highwire, citation_abstract: [], "dc.description": "Welcome to the Faculty of Science news portal", "dc.date": "2009-01-01", citation_publication_date: [] }));
    expect(tagline).not.toHaveProperty("abstract");
    expect(tagline).toMatchObject({ date: "2009-01-01" });
    expect(metaPaper(meta({ ...highwire, citation_abstract: [], "dcterms.abstract": "Short abstract." }))).toMatchObject({ abstract: "Short abstract." });
    expect(metaPaper(meta({ ...highwire, citation_publication_date: [], "dc.date": "Spring 2009" }))).not.toHaveProperty("date");
  });

  test("a blog's citation tags, a title and its author with nothing a publication has, give nothing; a DOI or a venue is enough", () => {
    expect(metaPaper(meta({ citation_title: "My weekend project", citation_author: "Ana Ferro", citation_publication_date: "2024/03/07" }))).toBeUndefined();
    expect(metaPaper(meta({ citation_title: "My weekend project", citation_author: "Ana Ferro", citation_journal_title: "Night Fish" }))?.type).toBe("paper");
    expect(metaPaper(meta({ citation_title: "My weekend project", citation_doi: "10.5555/x.1" }))?.type).toBe("paper");
    expect(metaPaper(meta({ citation_title: "My weekend project", citation_doi: "not a doi", citation_author: "Ana Ferro" }))).toBeUndefined();
  });

  test("several titles, as on a table of contents, or none give nothing", () => {
    expect(metaPaper(meta({ ...highwire, citation_title: ["One", "Two"] }))).toBeUndefined();
    expect(metaPaper(meta({ citation_author: "Ana Ferro", citation_doi: "10.5555/x.1" }))).toBeUndefined();
    expect(metaPaper({ article: false })).toBeUndefined();
  });

  test("5,000 authors keep 50 and count every one; address-like authors and bad dates drop; initials with dots stay", () => {
    const many = Array.from({ length: 5_000 }, (_, i) => `Author ${i}`);
    const read = metaPaper({ ...meta({ ...highwire, citation_author: many.slice(0, 51) }), citationAuthors: 5_000 });
    expect(read?.authors).toHaveLength(50);
    expect(read?.authorCount).toBe(5_000);
    expect(metaPaper(meta({ ...highwire, citation_author: ["https://orcid.org/0000", "Ana Ferro", "ana@example.org"] }))).toMatchObject({ authors: ["Ana Ferro"] });
    expect(metaPaper(meta({ ...highwire, citation_author: ["https://orcid.org/0000", "Ana Ferro", "ana@example.org"] }))).not.toHaveProperty("authorCount");
    expect(metaPaper(meta({ ...highwire, citation_author: ["K.S.Rao", "A.B.Smith", "St.John, Mara"] }))?.authors).toEqual(["K.S.Rao", "A.B.Smith", "St.John, Mara"]);
    expect(metaPaper(meta({ ...highwire, citation_author: ["https://orcid.org/0000", "ana@example.org"] }))).toMatchObject({ type: "paper", doi: "10.5555/jx.2024.0117" });
    for (const date of ["9999", "Spring 2024", "2024/13/01"]) expect(metaPaper(meta({ ...highwire, citation_publication_date: date }))).not.toHaveProperty("date");
  });

  test("strips markup's characters of control, direction, and invisibility from every field", () => {
    const read = metaPaper(meta({ ...highwire, citation_title: "Lantern‮ Fish​", citation_abstract: "Line one\u0007.\nLine two." }));
    expect(read).toMatchObject({ title: "Lantern Fish", abstract: "Line one.\nLine two." });
  });
});

describe("paperTies, sameWork, and withPaper", () => {
  const paper = { type: "paper" as const, title: "Lantern Fish", authors: ["Ana Ferro"], doi: "10.5555/jx.2024.0117" };

  test("paperTies: the title is the page's, or the page is the arXiv abstract page of its id", () => {
    expect(paperTies(paper, { address: "https://a.example/x", titles: ["Lantern Fish | Night Journal"] })).toBe(true);
    expect(paperTies(paper, { address: "https://a.example/x", titles: ["Squid Sleep Less in Summer"] })).toBe(false);
    expect(paperTies(paper, { address: "https://a.example/x" })).toBe(false);
    expect(paperTies({ ...paper, arxiv: "4906.01234" }, { address: "https://arxiv.org/abs/4906.01234v7" })).toBe(true);
    expect(paperTies({ ...paper, arxiv: "4906.01234" }, { address: "https://arxiv.org/abs/4906.01235" })).toBe(false);
    expect(paperTies({ ...paper, arxiv: "4906.01234" }, { address: "https://example.org/abs/4906.01234" })).toBe(false);
  });

  test("sameWork matches DOIs, arXiv ids, or titles; withPaper fills only another source's read of the same work", () => {
    expect(sameWork(paper, { ...paper, doi: "10.5555/JX.2024.0117", title: "Other" })).toBe(true);
    expect(sameWork(paper, { ...paper, doi: "10.5555/x" })).toBe(false);
    expect(sameWork({ type: "paper", title: "Lantern  Fish!" }, { type: "paper", title: "lantern fish" })).toBe(true);
    const more = { type: "paper" as const, title: "Lantern Fish", authors: ["Ana Ferro", "Dmitri Okafor"], abstract: "From JSON-LD.", doi: "10.5555/jx.2024.0117" };
    expect(withPaper(paper, more)).toEqual({ ...paper, authorCount: 2, abstract: "From JSON-LD." });
    expect(withPaper(paper, { ...more, doi: "10.5555/other" })).toBe(paper);
    expect(withPaper(paper, undefined)).toBe(paper);
  });
});
