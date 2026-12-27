// Types only: the rules package's `reference.ts` reads this file, and the docs scripts run that under Node's type stripping.
import type { DetailsType } from "./details.ts";

/** A kind that only groups types. No type is ever named after one. */
export type GeneralKind = "media";

export type Kind = DetailsType | GeneralKind;

/**
 * Each type's kinds, from the type itself to the most general. A type's array
 * never loses or reorders a kind. A type that narrows another starts with
 * itself and ends with the other's whole array, as a paper's ends with an
 * article's.
 */
export const TYPE_KINDS: { readonly [T in DetailsType]: readonly [T, ...Kind[]] } = {
  article: ["article"],
  product: ["product"],
  recipe: ["recipe"],
  post: ["post"],
  video: ["video", "media"],
  repository: ["repository"],
  snippet: ["snippet"],
  paper: ["paper", "article"],
  question: ["question", "discussion"],
  discussion: ["discussion"],
  book: ["book"],
  movie: ["movie", "video", "media"],
  podcast: ["podcast", "media"],
  music: ["music", "media"],
  event: ["event"],
  place: ["place"],
  app: ["app"],
  job: ["job"],
};

export const SHARED_KINDS: readonly { kind: Kind; is: string }[] = [
  { kind: "article", is: "Something written to read: an article or a paper" },
  { kind: "discussion", is: "A thread of replies: a forum thread, a story's comments, or a question and its answers" },
  { kind: "video", is: "Something to watch: a video, or a movie, show, or episode" },
  { kind: "media", is: "Something to watch or listen to" },
];

export function kindsOf(type: DetailsType | null): Kind[] {
  return type === null ? [] : [...TYPE_KINDS[type]];
}

export function typesOf(kind: Kind): DetailsType[] {
  return (Object.keys(TYPE_KINDS) as DetailsType[]).filter((type) => (TYPE_KINDS[type] as readonly Kind[]).includes(kind));
}
