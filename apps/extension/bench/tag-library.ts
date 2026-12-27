// A made-up bookmark library for developing tag suggestions, as a bkmrk JSON
// export. Its numbers say nothing about a real library.
import { EXPORT_FORMAT, EXPORT_VERSION } from "@bkmrk/core";

export interface TagLibraryOptions {
  size: number;
  seed: number;
}

interface Topic {
  tag: string;
  synonyms: string[];
  subtags: string[];
  words: string[];
  details?: "recipe" | "repository" | "question" | "book";
}

const TOPICS: Topic[] = [
  { tag: "cooking", synonyms: ["recipes", "food"], subtags: ["baking", "vegetarian", "weeknight", "bread"], words: ["recipe", "oven", "flour", "braise", "skillet", "garlic", "simmer", "dough"], details: "recipe" },
  { tag: "javascript", synonyms: ["js"], subtags: ["react", "node", "typescript", "bundlers"], words: ["javascript", "promise", "closure", "npm", "async", "react", "browser", "component"], details: "repository" },
  { tag: "rust", synonyms: ["rustlang"], subtags: ["async", "embedded", "wasm"], words: ["rust", "borrow", "lifetime", "cargo", "trait", "crate", "ownership", "tokio"], details: "repository" },
  { tag: "python", synonyms: ["py"], subtags: ["django", "pandas", "packaging"], words: ["python", "pip", "virtualenv", "django", "pandas", "decorator", "asyncio", "notebook"], details: "question" },
  { tag: "databases", synonyms: ["db"], subtags: ["postgres", "sqlite", "indexing"], words: ["query", "index", "postgres", "transaction", "schema", "sqlite", "replication", "vacuum"], details: "question" },
  { tag: "devops", synonyms: ["ops"], subtags: ["kubernetes", "docker", "terraform"], words: ["deploy", "container", "kubernetes", "pipeline", "docker", "terraform", "helm", "cluster"], details: "repository" },
  { tag: "security", synonyms: ["infosec"], subtags: ["cryptography", "auth", "vulnerabilities"], words: ["exploit", "cipher", "vulnerability", "password", "phishing", "token", "encryption", "audit"] },
  { tag: "machine-learning", synonyms: ["ml", "ai"], subtags: ["llm", "vision", "training"], words: ["model", "training", "gradient", "neural", "dataset", "embedding", "transformer", "inference"] },
  { tag: "design", synonyms: ["ux"], subtags: ["typography", "color", "accessibility"], words: ["layout", "typography", "palette", "grid", "contrast", "kerning", "prototype", "usability"] },
  { tag: "photography", synonyms: ["photo"], subtags: ["lenses", "editing", "film"], words: ["aperture", "lens", "shutter", "exposure", "camera", "raw", "bokeh", "tripod"] },
  { tag: "gardening", synonyms: ["garden"], subtags: ["vegetables", "compost", "houseplants"], words: ["soil", "seedling", "compost", "prune", "perennial", "mulch", "tomato", "harvest"] },
  { tag: "woodworking", synonyms: ["woodwork"], subtags: ["joinery", "finishing", "tools"], words: ["chisel", "dovetail", "plane", "lumber", "sanding", "router", "jig", "oak"] },
  { tag: "running", synonyms: ["run"], subtags: ["marathon", "trail", "training"], words: ["marathon", "pace", "stride", "tempo", "mileage", "trail", "shoes", "interval"] },
  { tag: "cycling", synonyms: ["bikes"], subtags: ["gravel", "maintenance", "touring"], words: ["bike", "derailleur", "cadence", "gravel", "saddle", "chain", "tubeless", "climb"] },
  { tag: "travel", synonyms: ["trips"], subtags: ["japan", "packing", "hiking"], words: ["itinerary", "flight", "hostel", "passport", "train", "luggage", "visa", "ferry"] },
  { tag: "finance", synonyms: ["money"], subtags: ["investing", "taxes", "budgeting"], words: ["index", "portfolio", "dividend", "tax", "budget", "inflation", "retirement", "bond"] },
  { tag: "history", synonyms: [], subtags: ["rome", "medieval", "wwii"], words: ["empire", "century", "dynasty", "archive", "war", "treaty", "medieval", "ancient"], details: "book" },
  { tag: "science", synonyms: ["sci"], subtags: ["physics", "biology", "space"], words: ["experiment", "particle", "molecule", "orbit", "cell", "quantum", "telescope", "genome"] },
  { tag: "music", synonyms: [], subtags: ["guitar", "synths", "theory"], words: ["chord", "guitar", "synth", "melody", "tempo", "album", "mixing", "scale"] },
  { tag: "games", synonyms: ["gaming"], subtags: ["gamedev", "boardgames", "retro"], words: ["level", "sprite", "player", "engine", "shader", "roguelike", "console", "speedrun"] },
  { tag: "writing", synonyms: [], subtags: ["fiction", "editing", "blogging"], words: ["draft", "prose", "chapter", "editor", "narrative", "outline", "sentence", "voice"], details: "book" },
  { tag: "productivity", synonyms: ["gtd"], subtags: ["notes", "habits", "calendar"], words: ["habit", "workflow", "inbox", "notes", "focus", "calendar", "routine", "todo"] },
  { tag: "linux", synonyms: [], subtags: ["shell", "kernel", "systemd"], words: ["kernel", "shell", "systemd", "distro", "terminal", "package", "bash", "filesystem"], details: "question" },
  { tag: "networking", synonyms: ["network"], subtags: ["dns", "tcp", "vpn"], words: ["packet", "router", "dns", "latency", "tcp", "firewall", "subnet", "bandwidth"] },
  { tag: "parenting", synonyms: ["kids"], subtags: ["toddlers", "school", "activities"], words: ["toddler", "bedtime", "school", "tantrum", "nap", "crafts", "daycare", "reading"] },
  { tag: "health", synonyms: [], subtags: ["sleep", "nutrition", "fitness"], words: ["sleep", "protein", "doctor", "symptom", "vitamin", "stretch", "posture", "recovery"] },
  { tag: "architecture", synonyms: ["buildings"], subtags: ["urbanism", "housing", "modernism"], words: ["facade", "concrete", "zoning", "housing", "brutalist", "street", "density", "transit"] },
  { tag: "film", synonyms: ["movies"], subtags: ["directors", "reviews", "documentary"], words: ["director", "screenplay", "cinema", "scene", "festival", "camera", "trailer", "documentary"] },
  { tag: "electronics", synonyms: ["hardware"], subtags: ["arduino", "soldering", "pcb"], words: ["resistor", "solder", "circuit", "voltage", "arduino", "pcb", "microcontroller", "sensor"] },
  { tag: "coffee", synonyms: [], subtags: ["espresso", "brewing", "roasting"], words: ["espresso", "grinder", "roast", "pourover", "crema", "beans", "burr", "extraction"] },
];

const GENERIC_TAGS = ["toread", "work", "reference", "later"];
const GENERIC_SITES = ["github.com", "medium.com", "youtube.com", "news.ycombinator.com", "reddit.com", "en.wikipedia.org", "substack.com"];

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function zipfPicker(count: number, s: number, random: () => number): () => number {
  const weights = Array.from({ length: count }, (_, i) => 1 / (i + 1) ** s);
  const total = weights.reduce((a, b) => a + b, 0);
  return () => {
    let left = random() * total;
    for (let i = 0; i < count; i++) {
      left -= weights[i] as number;
      if (left <= 0) return i;
    }
    return count - 1;
  };
}

const SYLLABLES = ["ka", "lo", "mi", "ren", "tu", "sa", "vel", "dor", "pi", "an", "esh", "ro", "nu", "gal", "ti", "ber", "co", "lun", "yo", "mar"];

function word(n: number): string {
  let out = "";
  let rest = n;
  do {
    out += SYLLABLES[rest % SYLLABLES.length];
    rest = Math.floor(rest / SYLLABLES.length);
  } while (rest > 0);
  return out;
}

export interface TagLibrary {
  json: string;
  bookmarks: number;
  tagged: number;
  withText: number;
}

export function tagLibrary(options: TagLibraryOptions): TagLibrary {
  const random = rng(options.seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const filler = Array.from({ length: 3000 }, (_, i) => word(i + 400));
  const fillerPick = zipfPicker(filler.length, 1.05, random);
  const topicWords = TOPICS.map((topic, t) => [...topic.words, ...Array.from({ length: 60 }, (_, i) => word(4000 + t * 97 + i))]);
  const subtagWords = TOPICS.map((topic, t) => topic.subtags.map((_, s) => Array.from({ length: 12 }, (_, i) => word(9000 + t * 211 + s * 17 + i))));
  const neighbors = TOPICS.map((_, t) => [(t + 1) % TOPICS.length, (t + 2) % TOPICS.length]);
  const topicSites = TOPICS.map((topic) => [`${topic.tag.replace(/-/g, "")}weekly.com`, `the${topic.tag.replace(/-/g, "")}blog.net`, `${topic.tag.slice(0, 4)}hub.org`]);
  const start = Date.UTC(2023, 0, 1);
  const span = 3 * 365 * 24 * 3600 * 1000;
  const peaks = TOPICS.map(() => random());
  const basePick = zipfPicker(TOPICS.length, 0.9, random);

  const bookmarks: unknown[] = [];
  let tagged = 0;
  let withText = 0;
  for (let i = 0; i < options.size; i++) {
    const when = (i + random()) / options.size;
    let t = basePick();
    for (let tries = 0; tries < 3 && Math.abs((peaks[t] as number) - when) > 0.45 && random() < 0.6; tries++) t = basePick();
    const topic = TOPICS[t] as Topic;
    const sub = random() < 0.7 ? Math.floor(random() ** 1.6 * topic.subtags.length) : -1;
    const neighbor = random() < 0.2 ? (neighbors[t] as number[])[random() < 0.5 ? 0 : 1] : undefined;
    const own = topicWords[t] as string[];
    const topicWord = () => (sub >= 0 && random() < 0.35 ? pick((subtagWords[t] as string[][])[sub] as string[]) : neighbor !== undefined && random() < 0.25 ? pick(topicWords[neighbor] as string[]) : random() < 0.5 ? pick(topic.words) : pick(own));
    const fill = () => filler[fillerPick()] as string;

    const titleWords: string[] = [];
    const titleLength = 3 + Math.floor(random() * 6);
    for (let w = 0; w < titleLength; w++) titleWords.push(random() < 0.45 ? topicWord() : fill());
    const title = titleWords.join(" ").replace(/^./, (c) => c.toUpperCase());

    let text = "";
    if (random() >= 0.2) {
      const length = Math.round(Math.exp(Math.log(300) + 0.8 * (random() + random() + random() - 1.5)));
      const words: string[] = [];
      for (let w = 0; w < Math.max(20, length); w++) words.push(random() < 0.22 ? topicWord() : fill());
      text = words.join(" ");
      withText++;
    }

    const dedicated = random() < 0.55;
    const host = dedicated ? pick(topicSites[t] as string[]) : pick(GENERIC_SITES);
    const address = `https://${host}/${word(i * 7 + 13)}/${i}`;

    const tags = new Set<string>();
    if (random() >= 0.3) {
      const roll = random();
      if (roll < 0.8) tags.add(topic.tag);
      else if (roll < 0.9 && topic.synonyms.length > 0) tags.add(pick(topic.synonyms));
      if (sub >= 0 && random() < 0.5) tags.add(topic.subtags[sub] as string);
      if (neighbor !== undefined && random() < 0.4) tags.add((TOPICS[neighbor] as Topic).tag);
      if (random() < 0.15) tags.add(pick(GENERIC_TAGS));
      if (random() < 0.03) tags.add(pick(TOPICS).tag);
      if (tags.size === 0) tags.add(topic.tag);
      tagged++;
    }

    let details: Record<string, unknown> | undefined;
    if (topic.details !== undefined && random() < 0.25) {
      const keywords = [topic.tag, ...(sub >= 0 ? [topic.subtags[sub] as string] : []), fill()];
      if (topic.details === "recipe") details = { type: "recipe", keywords, ingredients: [topicWord(), topicWord()] };
      else if (topic.details === "repository") details = { type: "repository", host: "github.com", owner: word(i), name: topicWord(), topics: keywords };
      else if (topic.details === "question") details = { type: "question", site: "stackoverflow.com", tags: keywords, question: { text: titleWords.join(" ") } };
      else details = { type: "book", genres: keywords.slice(1), authors: [word(i + 50)] };
    }

    const savedAt = new Date(start + when * span).toISOString();
    bookmarks.push({ address, title, notes: "", tags: [...tags], collections: [], archived: random() < 0.1, starred: false, savedAt, changedAt: savedAt, ...(text !== "" && { text }), ...(details && { details }) });
  }
  const head = { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: new Date(start + span).toISOString(), pageText: true, collections: [], bookmarks, searches: [], rules: [] };
  return { json: JSON.stringify(head), bookmarks: options.size, tagged, withText };
}
