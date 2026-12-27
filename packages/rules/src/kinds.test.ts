import { DETAILS_TYPES, type DetailsType } from "@bkmrk/core";
import { expect, test } from "vitest";
import doc from "../../../docs/RULE-API.md?raw";
import { kindsOf, SHARED_KINDS, TYPE_KINDS, typesOf, type Kind } from "./kinds.ts";
import { RULE_REFERENCE } from "./reference.ts";

/** Published rules test these arrays, so each type's kinds must keep ending with them. */
const SHIPPED: Record<string, readonly string[]> = {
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

const generalKinds = () => [...new Set(Object.values(TYPE_KINDS).flat())].filter((kind) => !DETAILS_TYPES.includes(kind as DetailsType));

test("every type has kinds that start with the type, and no details have none", () => {
  expect(Object.keys(TYPE_KINDS).sort()).toEqual([...DETAILS_TYPES].sort());
  for (const type of DETAILS_TYPES) {
    const kinds = kindsOf(type);
    expect(kinds[0], type).toBe(type);
    expect(new Set(kinds).size, type).toBe(kinds.length);
  }
  expect(kindsOf(null)).toEqual([]);
  expect(kindsOf("movie")).not.toBe(TYPE_KINDS.movie);
});

test("kinds form one hierarchy: after the type, a type's kinds are the whole kinds of the next one", () => {
  for (const type of DETAILS_TYPES) {
    const [, parent, ...rest] = TYPE_KINDS[type] as readonly Kind[];
    if (parent === undefined || !DETAILS_TYPES.includes(parent as DetailsType)) {
      expect(rest, type).toEqual([]);
      continue;
    }
    expect(TYPE_KINDS[type].slice(1), type).toEqual(TYPE_KINDS[parent as DetailsType]);
  }
  for (const kind of generalKinds()) expect(DETAILS_TYPES, kind).not.toContain(kind);
});

test("a type's kinds only ever grow at the front: each ends with the kinds it shipped with", () => {
  for (const [type, shipped] of Object.entries(SHIPPED)) {
    const kinds = TYPE_KINDS[type as DetailsType] as readonly string[] | undefined;
    expect(kinds, type).toBeDefined();
    expect(kinds?.slice(-shipped.length), type).toEqual(shipped);
    expect(kinds, type).toEqual(shipped);
  }
});

test("the Kinds table lists every kind more than one type has, the types that have it, and every general kind's name is never a type's", () => {
  const shared = [...new Set(Object.values(TYPE_KINDS).flat())].filter((kind) => typesOf(kind).length > 1);
  expect(SHARED_KINDS.map((row) => row.kind).sort()).toEqual(shared.sort());
  expect(RULE_REFERENCE.kinds.map((row) => [row.name, row.types])).toEqual(SHARED_KINDS.map((row) => [row.kind, typesOf(row.kind).map((type) => `\`${type}\``).join(", ")]));
  expect(typesOf("article")).toEqual(["article", "paper"]);
  expect(typesOf("discussion")).toEqual(["question", "discussion"]);
  expect(typesOf("video")).toEqual(["video", "movie"]);
  expect(typesOf("media")).toEqual(["video", "movie", "podcast", "music"]);
  for (const kind of generalKinds()) {
    expect(RULE_REFERENCE.kindsFuture).toContain(`No type is ever named \`${kind}\``);
    expect(doc).toContain(`No type is ever named \`${kind}\``);
  }
});
