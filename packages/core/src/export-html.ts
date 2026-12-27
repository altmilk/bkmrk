import { collectionParents } from "./collections.ts";
import { treeOrder, type ExportLibrary } from "./export-json.ts";
import type { Id } from "./id.ts";
import { ARCHIVED_FOLDER_ATTRIBUTE, ARCHIVED_FOLDER_VALUE, EXACT_ATTRIBUTES, readNotes, readTitle, STARRED_ATTRIBUTE } from "./import-html.ts";
import { splitTags } from "./import-values.ts";
import { isLive, isStarred, type Bookmark, type Collection } from "./records.ts";
import { stampTime } from "./stamp.ts";

export const ARCHIVED_FOLDER = "Archived";

const CHUNK_LINES = 1000;

/**
 * Writes the library as a Netscape bookmark file, which browsers import. The
 * chunks join into one document. A bookmark in several collections appears in
 * each folder. Where bkmrk's importer would read the title, tags, or notes
 * differently from the stored values, the link also carries them exactly in the
 * attributes `EXACT_ATTRIBUTES` names.
 */
export function* exportHtml(library: ExportLibrary): Generator<string> {
  const parents = collectionParents(library.collections);
  const ordered = treeOrder(library.collections, parents);
  const children = new Map<Id | null, Collection[]>();
  for (const collection of ordered) {
    const parent = parents.get(collection.id) ?? null;
    const list = children.get(parent) ?? [];
    list.push(collection);
    children.set(parent, list);
  }
  const live = library.bookmarks.filter(isLive).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  const index = (bookmarks: readonly Bookmark[]) => {
    const inCollection = new Map<Id | null, Bookmark[]>();
    for (const bookmark of bookmarks) {
      const held = bookmark.collections.filter((id) => parents.has(id));
      for (const id of held.length === 0 ? [null] : held) {
        const list = inCollection.get(id) ?? [];
        list.push(bookmark);
        inCollection.set(id, list);
      }
    }
    return inCollection;
  };
  const holding = (held: Map<Id | null, Bookmark[]>) => {
    const found = new Set<Id>();
    for (let i = ordered.length - 1; i >= 0; i--) {
      const { id } = ordered[i] as Collection;
      if ((held.get(id)?.length ?? 0) > 0 || (children.get(id) ?? []).some((child) => found.has(child.id))) found.add(id);
    }
    return found;
  };

  let lines: string[] = [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    "<!-- This is an automatically generated file.",
    "     It will be read and overwritten.",
    "     DO NOT EDIT! -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    "<TITLE>Bookmarks</TITLE>",
    "<H1>Bookmarks</H1>",
    "<DL><p>",
  ];
  function* flush(force = false): Generator<string> {
    if (lines.length >= CHUNK_LINES || (force && lines.length > 0)) {
      yield `${lines.join("\n")}\n`;
      lines = [];
    }
  }

  function* tree(held: Map<Id | null, Bookmark[]>, depth: number, shown: ((id: Id) => boolean) | undefined): Generator<string> {
    const stack: { parent: Id | null; depth: number; next: number }[] = [{ parent: null, depth, next: 0 }];
    for (let frame = stack.at(-1); frame !== undefined; frame = stack.at(-1)) {
      const inside = children.get(frame.parent) ?? [];
      const collection = inside[frame.next++];
      if (collection !== undefined) {
        if (shown !== undefined && !shown(collection.id)) continue;
        const indent = "    ".repeat(frame.depth);
        lines.push(`${indent}<DT><H3 ADD_DATE="${seconds(collection.createdAt)}" LAST_MODIFIED="${seconds(stampTime(collection.changed))}">${escape(collection.name)}</H3>`);
        lines.push(`${indent}<DL><p>`);
        stack.push({ parent: collection.id, depth: frame.depth + 1, next: 0 });
        continue;
      }
      const indent = "    ".repeat(frame.depth);
      for (const bookmark of held.get(frame.parent) ?? []) {
        lines.push(`${indent}${link(bookmark)}`);
        if (bookmark.notes !== "") lines.push(`${indent}<DD>${escape(bookmark.notes)}`);
        yield* flush();
      }
      stack.pop();
      if (stack.length > 0) {
        lines.push(`${"    ".repeat(frame.depth - 1)}</DL><p>`);
        yield* flush();
      }
    }
  }

  yield* tree(index(live.filter((bookmark) => !bookmark.archived)), 1, undefined);
  const archived = live.filter((bookmark) => bookmark.archived);
  if (archived.length > 0) {
    const held = index(archived);
    const holds = holding(held);
    lines.push(`    <DT><H3 ${ARCHIVED_FOLDER_ATTRIBUTE.toUpperCase()}="${ARCHIVED_FOLDER_VALUE}">${ARCHIVED_FOLDER}</H3>`);
    lines.push("    <DL><p>");
    yield* tree(held, 2, (id) => holds.has(id));
    lines.push("    </DL><p>");
  }
  lines.push("</DL>");
  yield* flush(true);
}

function link(bookmark: Bookmark): string {
  const tags = bookmark.tags.length > 0 ? ` TAGS="${escape(bookmark.tags.join(","))}"` : "";
  const read = splitTags(bookmark.tags.join(","), ",");
  const exactTags = read.length !== bookmark.tags.length || read.some((tag, i) => tag !== bookmark.tags[i]) ? ` ${EXACT_ATTRIBUTES.tags.toUpperCase()}="${attribute(JSON.stringify(bookmark.tags))}"` : "";
  const exactTitle = readTitle(bookmark.title, bookmark.address) !== bookmark.title ? ` ${EXACT_ATTRIBUTES.title.toUpperCase()}="${attribute(bookmark.title)}"` : "";
  const exactNotes = readNotes(bookmark.notes) !== bookmark.notes ? ` ${EXACT_ATTRIBUTES.notes.toUpperCase()}="${attribute(bookmark.notes)}"` : "";
  const starred = isStarred(bookmark) ? ` ${STARRED_ATTRIBUTE.toUpperCase()}="true"` : "";
  return `<DT><A HREF="${escape(bookmark.address)}" ADD_DATE="${seconds(bookmark.createdAt)}" LAST_MODIFIED="${seconds(stampTime(bookmark.changed))}"${tags}${exactTags}${exactTitle}${exactNotes}${starred}>${escape(bookmark.title)}</A>`;
}

function seconds(milliseconds: number): number {
  return Math.floor(milliseconds / 1000);
}

function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function attribute(text: string): string {
  return escape(text).replaceAll("\r", "&#13;").replaceAll("\n", "&#10;");
}
