import type { SeedBookmark, SeedCollection } from "../e2e/library.ts";

// The made-up library the store screenshots show. A real site appears only
// with its page's own title; the page text, details, and posts written for
// the screenshots sit on made-up sites, by made-up people.

const sourdough = [
  "A sourdough starter is flour and water that wild yeast and lactic acid bacteria have colonized.",
  "Feed it at the same time each day and keep it somewhere warm, and it doubles within six hours.",
  "Bake when the starter peaks: a spoonful dropped into water should float.",
  "Mix the levain the night before, autolyse the flour and water for an hour, then add the salt.",
  "Four sets of stretch and folds over two hours build strength without kneading.",
  "Shape the dough tight, proof it overnight in the fridge, and bake it in a preheated Dutch oven.",
  "Bake covered for twenty minutes so the steam lets the loaf spring, then uncover until the crust is deep brown.",
  "Let the loaf cool for at least an hour before slicing; the crumb is still setting.",
].join(" ");

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => Date.now() - days * DAY;

function post(handle: string, name: string, id: number, text: string, age: number, tags: string[], counts: { replies: number; reposts: number; likes: number }): SeedBookmark {
  const address = `https://murmuring.social/@${handle}/${id}`;
  return {
    address,
    title: text.slice(0, text.indexOf(".") + 1),
    tags,
    age,
    details: { type: "post", site: "other", author: { name, handle }, text, published: daysAgo(age), permalink: address, counts: { ...counts, readAt: daysAgo(age) } },
  };
}

const slowSoftware = [
  "Every few years a program arrives that seems to move at the speed of thought, and a few years later it is gone. The programs that last are rarely the fast ones. They do a small number of things the same way for a very long time.",
  "Ask someone about the tool they have used longest and they will not describe features. They will describe a habit: the key they press without looking, the place a thing always is. Slow software is not software that makes you wait. It changes at the pace its users can absorb.",
  "The clearest sign is how it treats mistakes. A program built to last assumes you will get things wrong and lets you take them back, all of them, in order. Undo is a promise about the future: nothing you do here is final until you say so.",
  "That promise costs something. Every change has to be recorded in a form that can run backward, and every feature has to answer what undo means for it. Teams that skip the question ship faster and lose their users' trust the first time a click destroys an afternoon of work.",
  "The second sign is where your data lives. Software that keeps your work on your own machine can be slow to change because nothing forces it to change. No server bill, no migration deadline, no quarterly redesign. The file you saved ten years ago still opens.",
  "None of this is nostalgia. The fastest way to make something people rely on is to stop surprising them, and the fastest way to stop surprising them is to let them undo anything.",
].join("\n");

export const collections: SeedCollection[] = [
  { name: "Cooking" },
  { name: "Baking", parent: "Cooking" },
  { name: "Work" },
  { name: "Research", parent: "Work" },
  { name: "Travel" },
  { name: "Reading list" },
];

export const bookmarks: SeedBookmark[] = [
  { address: "https://en.wikipedia.org/wiki/Sourdough", title: "Sourdough - Wikipedia", tags: ["baking", "bread"], collections: ["Baking"], notes: "Hydration notes are under Baking.", starred: true, age: 12 },
  { address: "https://levainnotes.com/beginners-sourdough/", title: "Beginner's sourdough, step by step", tags: ["baking", "bread", "recipe"], collections: ["Baking"], text: sourdough, age: 30 },
  {
    address: "https://levainnotes.com/rye-bread-basics/",
    title: "Rye bread basics: flour, starter, and a long proof",
    tags: ["baking", "bread"],
    collections: ["Baking"],
    text: "Rye flour holds water differently from wheat, so a rye dough feels sticky long after a wheat dough would firm up. Don't add flour to fix it. Wet your hands, shape the loaf in the tin, and let a long, cool proof do the work.",
    age: 44,
  },
  {
    address: "https://levainnotes.com/rosemary-focaccia/",
    title: "Rosemary focaccia",
    tags: ["baking", "recipe"],
    collections: ["Baking"],
    text: "Oil the tin well, dimple the dough to the bottom, and bake until deep golden.",
    age: 61,
    details: {
      type: "recipe",
      name: "Rosemary focaccia",
      yield: "8",
      prep: { minutes: 20 },
      cook: { minutes: 25 },
      total: { minutes: 200 },
      rating: { value: 4.9, count: 96 },
      ingredients: ["500 g bread flour", "400 g warm water", "10 g salt", "4 g instant yeast", "4 tbsp olive oil", "2 sprigs rosemary", "Flaky salt"],
      steps: ["Mix the flour, water, salt, and yeast into a wet dough and rest it 30 minutes.", "Fold the dough four times over two hours.", "Oil a tin, stretch the dough into it, and let it rise until puffy.", "Dimple it, add rosemary and flaky salt, and bake at 230 °C for 25 minutes."],
    },
  },
  {
    address: "https://weeknightpot.com/red-lentil-dal/",
    title: "Weeknight red lentil dal",
    tags: ["recipe", "vegetarian"],
    collections: ["Cooking"],
    text: "Red lentils cook down in 20 minutes, so this dal fits a weeknight. Bloom the spices in oil first; that step carries the flavor.",
    notes: "Double the ginger. Freezes well.",
    starred: true,
    age: 5,
    details: {
      type: "recipe",
      name: "Weeknight red lentil dal",
      yield: "4",
      prep: { minutes: 10 },
      cook: { minutes: 25 },
      total: { minutes: 35 },
      rating: { value: 4.8, count: 212 },
      ingredients: ["1½ cups red lentils", "1 onion, diced", "4 cloves garlic", "1 tbsp grated ginger", "1 can coconut milk", "2 tsp garam masala", "1 tsp ground turmeric", "Salt", "Cilantro, to serve"],
      steps: [
        "Rinse the lentils until the water runs clear.",
        "Soften the onion in oil over medium heat, about 6 minutes. Add the garlic, ginger, and spices and cook 1 minute.",
        "Add the lentils, coconut milk, and 2 cups of water. Simmer 20 minutes, stirring now and then.",
        "Season with salt and loosen with water if it thickens too much.",
        "Serve over rice with cilantro.",
      ],
    },
  },
  {
    address: "https://weeknightpot.com/sheet-pan-gnocchi/",
    title: "Sheet pan gnocchi with roasted vegetables",
    tags: ["recipe", "weeknight"],
    collections: ["Cooking"],
    text: "Shelf-stable gnocchi crisp on a hot sheet pan with no boiling.",
    age: 9,
    details: {
      type: "recipe",
      name: "Sheet pan gnocchi with roasted vegetables",
      yield: "4",
      total: { minutes: 30 },
      rating: { value: 4.6, count: 48 },
      ingredients: ["1 lb shelf-stable gnocchi", "1 pint cherry tomatoes", "1 zucchini", "1 red onion", "2 tbsp olive oil", "Parmesan"],
    },
  },
  { address: "https://github.com/quickwit-oss/tantivy", title: "quickwit-oss/tantivy: Tantivy is a full-text search engine library inspired by Apache Lucene and written in Rust", tags: ["rust", "search"], collections: ["Research"], age: 3 },
  { address: "https://github.com/sveltejs/svelte", title: "sveltejs/svelte: web development for the rest of us", tags: ["javascript"], collections: ["Work"], age: 18 },
  { address: "https://github.com/rust-lang/rust", title: "rust-lang/rust: Empowering everyone to build reliable and efficient software.", tags: ["rust"], age: 75 },
  { address: "https://stackoverflow.com/questions/1789945/how-to-check-whether-a-string-contains-a-substring-in-javascript", title: "How to check whether a string contains a substring in JavaScript?", tags: ["javascript"], age: 40 },
  { address: "https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API", title: "IndexedDB API - Web APIs | MDN", tags: ["javascript", "storage"], collections: ["Work"], age: 7 },
  { address: "https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_grid_layout", title: "CSS grid layout - CSS: Cascading Style Sheets | MDN", tags: ["css"], collections: ["Work"], age: 22 },
  { address: "https://web.dev/articles/rendering-performance", title: "Rendering performance | Articles | web.dev", tags: ["performance", "css"], collections: ["Work"], age: 26 },
  { address: "https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html", title: "What is Ownership? - The Rust Programming Language", tags: ["rust"], collections: ["Research"], age: 33 },
  { address: "https://arxiv.org/abs/1706.03762", title: "Attention Is All You Need", tags: ["ml", "paper"], collections: ["Research"], age: 90 },
  { address: "https://www.sqlite.org/wal.html", title: "Write-Ahead Logging", tags: ["storage", "databases"], collections: ["Research"], age: 52 },
  { address: "https://news.ycombinator.com/", title: "Hacker News", age: 2 },
  { address: "https://www.youtube.com/watch?v=8aGhZQkoFbQ", title: "What the heck is the event loop anyway? | JSConf EU", tags: ["javascript", "talks"], collections: ["Work"], age: 14 },
  { address: "https://slowreels.tv/v/shaping-a-boule", title: "Shaping a boule: three techniques compared", tags: ["baking"], age: 20 },
  { address: "https://slowreels.tv/v/oregon-coast-light", title: "A year of light on the Oregon coast", tags: ["photography"], age: 210 },
  { address: "https://www.nps.gov/yose/planyourvisit/halfdome.htm", title: "Half Dome - Yosemite National Park (U.S. National Park Service)", tags: ["hiking", "permits"], collections: ["Travel"], notes: "Lottery opens March 1.", starred: true, age: 64 },
  { address: "https://www.nps.gov/zion/planyourvisit/angels-landing-hiking-permits.htm", title: "Angels Landing Permits - Zion National Park (U.S. National Park Service)", tags: ["hiking", "permits"], collections: ["Travel"], age: 70 },
  {
    address: "https://slowwebjournal.com/essays/the-case-for-slow-software/",
    title: "The case for slow software",
    tags: ["longread"],
    collections: ["Reading list"],
    starred: true,
    notes: "The part on undo is the one to quote.",
    text: slowSoftware,
    age: 8,
    details: { type: "article", headline: "The case for slow software", authors: ["Ines Varga"], publisher: "The Slow Web Journal", published: daysAgo(12) },
  },
  { address: "https://longformquarterly.com/the-last-lighthouse-keepers/", title: "The last lighthouse keepers", tags: ["longread"], collections: ["Reading list"], age: 16 },
  { address: "https://commonplacejournal.net/why-we-keep-what-we-never-read/", title: "Why we keep what we never read", tags: ["longread"], collections: ["Reading list"], age: 35 },
  { address: "https://www.gutenberg.org/ebooks/2701", title: "Moby Dick; Or, The Whale by Herman Melville | Project Gutenberg", tags: ["books"], collections: ["Reading list"], age: 320 },
  { address: "https://fonts.google.com/specimen/Inter", title: "Inter - Google Fonts", tags: ["design", "fonts"], collections: ["Work"], age: 95 },
  {
    address: "https://scoreandcrumb.com/shop/bread-lame/",
    title: "Bread lame with replaceable blades",
    tags: ["baking", "gear"],
    collections: ["Baking"],
    text: "A curved blade on a hardwood handle scores loaves cleanly. Comes with five blades.",
    age: 4,
    details: {
      type: "product",
      name: "Bread lame with replaceable blades",
      brand: "Score & Crumb",
      price: { text: "$14.95", amount: 14.95 },
      currency: "USD",
      availability: "in-stock",
      rating: { value: 4.7, count: 318 },
      priceReadAt: daysAgo(4),
      previousPrice: { text: "$18.95", amount: 18.95, currency: "USD", readAt: daysAgo(40) },
    },
  },
  post("maraokafor", "Mara Okafor", 1862001, "Measured input latency on 40 keyboards. The fastest gaming board was slower than a 1983 home computer. Scan rate is the whole story.", 1, ["performance"], { replies: 48, reposts: 1200, likes: 9400 }),
  post("junedraws", "June Abara", 1861002, "New zine: how DNS works. It covers resolvers, TTLs, why your changes take forever to show up, and the dig commands I use every day.", 3, ["networking"], { replies: 31, reposts: 640, likes: 5100 }),
  post("teolindqvist", "Teo Lindqvist", 1860004, "p99 is a lie if your load generator waits for replies. Coordinated omission hides exactly the requests you care about.", 6, ["performance"], { replies: 22, reposts: 310, likes: 2700 }),
  { address: "https://www.rei.com/learn/expert-advice/backpacking-checklist.html", title: "Backpacking Checklist | REI Expert Advice", tags: ["hiking", "gear"], collections: ["Travel"], archived: true, age: 300 },
  { address: "https://weeknightpot.com/choosing-a-chefs-knife/", title: "Choosing a chef's knife", tags: ["kitchen"], collections: ["Cooking"], archived: true, age: 280 },
];

export const pictures: { address: string; scene: "plate" | "object" }[] = [
  { address: "https://weeknightpot.com/red-lentil-dal/", scene: "plate" },
  { address: "https://levainnotes.com/rosemary-focaccia/", scene: "plate" },
  { address: "https://weeknightpot.com/sheet-pan-gnocchi/", scene: "plate" },
  { address: "https://scoreandcrumb.com/shop/bread-lame/", scene: "object" },
];
