import { foldName, normalizeAddress, normalizeField, normalizeName, normalizeTag, OpError } from "@bkmrk/core";
import * as v from "valibot";
import type { ProposedChanges } from "./contract.ts";

export const CHANGE_LIMITS = Object.freeze({
  tags: 100,
  titleLength: 2_000,
  notesLength: 100_000,
  addressLength: 8_192,
  collections: 20,
  pathDepth: 10,
});

const text = (max: number) => v.pipe(v.string("must be a string"), v.maxLength(max, `must be at most ${max} characters`));

const tagList = v.pipe(
  v.array(v.string("must be a string"), "must be a list of strings"),
  v.maxLength(CHANGE_LIMITS.tags, `must hold at most ${CHANGE_LIMITS.tags} tags`),
);

const collectionRef = v.union(
  [
    v.string(),
    v.pipe(
      v.array(v.string()),
      v.minLength(1, "must hold at least one name"),
      v.maxLength(CHANGE_LIMITS.pathDepth, `must hold at most ${CHANGE_LIMITS.pathDepth} names`),
    ),
  ],
  "must be a collection name or a list of names",
);

const refList = v.pipe(
  v.array(collectionRef, "must be a list of collections"),
  v.maxLength(CHANGE_LIMITS.collections, `must hold at most ${CHANGE_LIMITS.collections} collections`),
);

const changesSchema = v.strictObject(
  {
    addTags: v.optional(tagList),
    removeTags: v.optional(tagList),
    title: v.optional(text(CHANGE_LIMITS.titleLength)),
    notes: v.optional(text(CHANGE_LIMITS.notesLength)),
    address: v.optional(text(CHANGE_LIMITS.addressLength)),
    archived: v.optional(v.boolean("must be true or false")),
    starred: v.optional(v.boolean("must be true or false")),
    collection: v.optional(collectionRef),
    addCollections: v.optional(refList),
    removeCollections: v.optional(refList),
    remove: v.optional(v.boolean("must be true or false")),
  },
  "must be an object of changes",
);

export type ChangesCheck = { ok: true; changes: ProposedChanges } | { ok: false; message: string };

/**
 * Checks what a rule returned and puts it into stored form. Normalizes values
 * as `applyChanges` does, so every change it accepts applies. The message names
 * the first bad field, as in `addTags[2] must be a string`.
 */
export function checkChanges(value: unknown): ChangesCheck {
  if (value === undefined || value === null) return { ok: true, changes: {} };
  // Valibot's object schemas accept arrays.
  if (Array.isArray(value)) return { ok: false, message: "the result must be an object of changes" };
  const parsed = v.safeParse(changesSchema, value, { abortEarly: true });
  if (!parsed.success) return { ok: false, message: issueMessage(parsed.issues[0]) };
  try {
    return { ok: true, changes: normalize(parsed.output) };
  } catch (error) {
    if (error instanceof OpError) return { ok: false, message: error.message };
    throw error;
  }
}

function issueMessage(issue: v.BaseIssue<unknown>): string {
  const path = (issue.path ?? []).map((item) => item.key as string | number);
  if (issue.type === "strict_object" && path.length > 0) {
    return `${pathLabel(path.slice(0, -1))} has an unknown field: ${String(path.at(-1))}`;
  }
  return `${pathLabel(path)} ${issue.message}`;
}

function pathLabel(path: readonly (string | number)[]): string {
  let label = path.length === 0 ? "the result" : "";
  for (const key of path) label += typeof key === "number" ? `[${key}]` : label === "" ? key : `.${key}`;
  return label;
}

type Parsed = v.InferOutput<typeof changesSchema>;

function normalize(input: Parsed): ProposedChanges {
  const changes: ProposedChanges = {};
  if (input.remove === true) {
    const others = Object.keys(input).filter((key) => key !== "remove");
    if (others.length > 0) throw new OpError("invalid", `remove can't be combined with other changes: ${others.join(", ")}`);
    return { remove: true };
  }

  const addTags = tags(input.addTags, "addTags");
  const removeTags = tags(input.removeTags, "removeTags");
  const both = addTags.find((tag) => removeTags.includes(tag));
  if (both !== undefined) throw new OpError("invalid", `addTags and removeTags both name the tag ${both}`);
  if (addTags.length > 0) changes.addTags = addTags;
  if (removeTags.length > 0) changes.removeTags = removeTags;

  if (input.title !== undefined) changes.title = normalizeField("bookmark", "title", input.title);
  if (input.notes !== undefined) changes.notes = normalizeField("bookmark", "notes", input.notes);
  if (input.address !== undefined) {
    const address = normalizeAddress(input.address);
    if (address === undefined) throw new OpError("invalid", "address must be an http or https address");
    changes.address = address;
  }
  if (input.archived !== undefined) changes.archived = input.archived;
  if (input.starred !== undefined) changes.starred = input.starred;

  const added = paths([...(input.collection === undefined ? [] : [input.collection]), ...(input.addCollections ?? [])], input.collection === undefined ? "addCollections" : "collection");
  const removed = paths(input.removeCollections ?? [], "removeCollections");
  if (added.length > CHANGE_LIMITS.collections) {
    throw new OpError("invalid", `collection and addCollections together must name at most ${CHANGE_LIMITS.collections} collections`);
  }
  const overlap = added.find((path) => removed.some((other) => samePath(path, other)));
  if (overlap !== undefined) throw new OpError("invalid", `the bookmark can't be added to and removed from ${JSON.stringify(overlap)}`);
  if (added.length > 0) changes.addCollections = added;
  if (removed.length > 0) changes.removeCollections = removed;
  return changes;
}

function tags(list: readonly string[] | undefined, field: string): string[] {
  const normalized = (list ?? []).map((tag, i) => normalizeTag(tag, `${field}[${i}]`));
  return [...new Set(normalized)].sort();
}

function paths(refs: readonly (string | string[])[], field: string): string[][] {
  const result: string[][] = [];
  refs.forEach((ref, i) => {
    const label = field === "collection" ? (i === 0 ? "collection" : `addCollections[${i - 1}]`) : `${field}[${i}]`;
    const names = typeof ref === "string" ? [normalizeName(ref, label)] : ref.map((name, j) => normalizeName(name, `${label}[${j}]`));
    if (!result.some((path) => samePath(path, names))) result.push(names);
  });
  return result;
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((name, i) => foldName(name) === foldName(b[i] as string));
}
