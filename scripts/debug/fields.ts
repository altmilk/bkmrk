export const KEY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  article: ["headline", "authors", "published", "publisher", "description"],
  product: ["name", "price", "currency", "availability", "brand"],
  recipe: ["name", "ingredients", "steps", "total", "yield"],
  post: ["author", "text", "published", "permalink"],
  video: ["channel", "duration", "published", "description", "views"],
  repository: ["owner", "name", "description", "language", "stars"],
  paper: ["title", "authors", "abstract", "date"],
  question: ["body", "answer", "tags", "answers", "score"],
  discussion: ["body", "author", "comments", "forum", "published"],
  book: ["authors", "publisher", "date", "isbn", "pages"],
  movie: ["kind", "directors", "cast", "date", "runtime"],
  podcast: ["kind", "show", "date", "duration", "hosts"],
  music: ["kind", "artists", "date", "tracks", "duration"],
};

export interface TraceLine {
  reader: string;
  verdict: string;
  reason: string;
}

/** The fields of a capture document the tools read; the extension's `debug/service.ts` writes it. */
export interface Capture {
  format: string;
  trigger: string;
  outcome: string;
  capturedAt: string;
  address: string;
  title: string;
  browser: { name: string; version: string };
  build: { commit: string };
  html: { content?: string; bytes: number; length: number; truncated: boolean; shadowRoots: number; file?: string };
  stored: { detailsType: string | null; details: Record<string, unknown> | null; text: string | null; textLength: number; settled: string; waitedMs: number };
  read: { article: boolean; detailsType: string | null; posts: number; repeated: boolean; banner: string };
  trace: TraceLine[];
}

export function isCapture(value: unknown): value is Capture {
  const capture = value as Partial<Capture> | null;
  return (
    typeof capture === "object" &&
    capture !== null &&
    capture.format === "bkmrk-debug-capture" &&
    typeof capture.address === "string" &&
    typeof capture.stored === "object" &&
    capture.stored !== null &&
    typeof capture.read === "object" &&
    capture.read !== null &&
    typeof capture.html === "object" &&
    capture.html !== null &&
    Array.isArray(capture.trace)
  );
}

export function keyFields(capture: Capture): { present: string[]; missing: string[] } {
  const details = capture.stored.details;
  const type = capture.stored.detailsType;
  if (details === null || type === null) return { present: [], missing: [] };
  const wanted = KEY_FIELDS[type] ?? Object.keys(details).filter((key) => key !== "type");
  const present = wanted.filter((key) => details[key] !== undefined && details[key] !== "" && !(Array.isArray(details[key]) && details[key].length === 0));
  return { present, missing: wanted.filter((key) => !present.includes(key)) };
}

export function accepted(capture: Capture): string[] {
  return [...new Set(capture.trace.filter((line) => line.verdict === "accepted").map((line) => line.reader))];
}

export function hostOf(address: string): string {
  try {
    return new URL(address).hostname;
  } catch {
    return address;
  }
}
