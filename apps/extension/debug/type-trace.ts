// What each source of structured data offered and, for every details type,
// whether the page reads as it and why not. `readDetails` takes no trace, so
// this calls the readers' exported functions again.
import { DETAILS_TYPES, type BookmarkDetails, type DetailsType } from "@bkmrk/core/details";
import { entityKind, metaEntity } from "@bkmrk/core/entity-schema";
import { mediaKind } from "@bkmrk/core/media-schema";
import { metaDetails, metaPaper, paperTies, ReadBudget, schemaReads, typesOf, type DataPage } from "@bkmrk/core/schema-details";
import { discussionHint } from "../lib/discussion-hints.ts";
import { items, jsonLd, MICRODATA, pageMeta, pageTitles, RDFA } from "../lib/page-details.ts";
import { paperHint } from "../lib/paper-hints.ts";
import { readNamedPost } from "../lib/posts/index.ts";
import { repositoryHint } from "../lib/repository-hints.ts";
import { snippetHint } from "../lib/snippet-hints.ts";
import { videoHint } from "../lib/video-hints.ts";
import type { TraceLine } from "./protocol.ts";

/** How long the trace's reads of the page's data may take; longer than the capture's, so a slow page still gets its lines. */
const TRACE_BUDGET_MS = 2_000;
const WALK_NODES = 2_000;

const ORDER = "recipe, product, repository; event, place, app, job; movie, podcast, music; video; paper; book; question; discussion; article, post; a snippet's page only where nothing else reads";

interface Offer {
  source: string;
  /** Why it may count for less than the type's rank: only `og:type` or its own address declares it, or it is a job posting without an address. */
  note?: string;
  details?: BookmarkDetails;
  og?: boolean;
  bare?: boolean;
}

function walk(roots: readonly unknown[]): Record<string, unknown>[] {
  const nodes: Record<string, unknown>[] = [];
  const pending: unknown[] = [...roots];
  const seen = new Set<unknown>();
  while (pending.length > 0 && nodes.length < WALK_NODES) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      pending.push(...value.slice(0, 200));
      continue;
    }
    const node = value as Record<string, unknown>;
    nodes.push(node);
    for (const key of Object.keys(node).slice(0, 100)) pending.push(node[key]);
  }
  return nodes;
}

export function traceTypes(document: Document, address: string, article: boolean, details: unknown): TraceLine[] {
  const lines: TraceLine[] = [];
  const line = (reader: string, verdict: TraceLine["verdict"], reason: string) => lines.push({ reader, verdict, reason });
  const budget = new ReadBudget(() => performance.now(), performance.now() + TRACE_BUDGET_MS);
  const offers = new Map<DetailsType, Offer[]>();
  const offer = (type: DetailsType, found: Offer) => offers.set(type, [...(offers.get(type) ?? []), found]);
  const nodes = new Map<DetailsType, Set<string>>();
  let faq = false;
  let order = false;
  let failed: string | undefined;
  try {
    const meta = pageMeta(document, article, budget);
    const titles = pageTitles(document);
    const title = document.title.trim() === "" ? document.title : (titles[0] ?? "");
    const page: DataPage = { address, ...(meta.ogType !== undefined && { ogType: meta.ogType }), ...(meta.url !== undefined && { ogUrl: meta.url }), titles, title };
    let described = false;
    for (const [source, read] of [
      ["JSON-LD", () => jsonLd(document, budget)],
      ["microdata", () => items(document, MICRODATA, budget)],
      ["RDFa", () => items(document, RDFA, budget)],
    ] as const) {
      const roots = read();
      for (const node of walk(roots)) {
        const kind = entityKind(node) ?? mediaKind(node);
        if (kind !== undefined) nodes.set(kind.type, new Set([...(nodes.get(kind.type) ?? []), ...typesOf(node)]));
      }
      const reads = schemaReads(roots, page, budget);
      if (reads === null) {
        order = true;
        line("schemaReads", "rejected", `${source}: describes an order, an invoice, or a delivery, so the page gives no details`);
        continue;
      }
      const said: string[] = [];
      if (reads.read !== undefined) {
        offer(reads.read.details.type, { source, details: reads.read.details, ...(reads.read.main && { note: "the page's main entity" }) });
        said.push(`${reads.read.details.type}${reads.read.main ? " (main entity)" : ""}`);
      }
      if (reads.paper !== undefined) {
        described = true;
        offer("paper", { source, details: reads.paper });
        said.push("paper");
      }
      if (reads.question !== undefined) {
        offer("question", { source, details: reads.question });
        said.push("question");
      }
      if (reads.discussion !== undefined) {
        offer("discussion", { source, details: reads.discussion.details, ...(!reads.discussion.declared && { note: "named only by its own address" }) });
        said.push(`discussion (${reads.discussion.declared ? "declared" : "by its address"})`);
      }
      for (const work of [reads.media, reads.entity]) {
        if (work === undefined) continue;
        const bare = "bare" in work && work.bare === true;
        offer(work.details.type, { source, details: work.details, og: work.og, bare, ...(work.og && { note: bare ? "a job posting that names no address" : "only og:type or its own address declares it" }) });
        said.push(`${work.details.type} (${bare ? "names no address" : work.og ? "og:type or its address" : "declared"})`);
      }
      if (reads.faq === true) {
        faq = true;
        said.push("FAQ page");
      }
      if (said.length > 0) line("schemaReads", "accepted", `${source}: ${said.join(", ")}`);
      else line("schemaReads", "rejected", `${source}: ${roots.length} items, none read as the page's own`);
    }
    const fromMeta = metaDetails(meta, address);
    if (fromMeta !== undefined) offer(fromMeta.type, { source: "meta elements" });
    const place = metaEntity(meta, address, page);
    if (place !== undefined) offer(place.type, { source: "Open Graph place properties", og: true, note: "only Open Graph declares it" });
    const tagged = metaPaper(meta, described);
    if (tagged !== undefined) {
      if (paperTies(tagged, page)) offer("paper", { source: "citation tags" });
      else line("metaPaper", "rejected", "citation tags describe a paper whose title isn't the page's title or a main heading");
    }
    const repository = repositoryHint(document, address, budget);
    if (repository !== undefined) offer("repository", { source: "repositoryHint", details: repository.details });
    const snippet = repository === undefined ? snippetHint(document, address, budget) : undefined;
    if (snippet !== undefined) offer("snippet", { source: "snippetHint", details: snippet.details, note: "counts only where the page reads as nothing else or as an article from meta elements alone" });
    const video = videoHint(document, address, budget);
    if (video !== undefined) offer("video", { source: "videoHint", details: video.details });
    if (paperHint(document, address, budget) !== undefined) offer("paper", { source: "paperHint" });
    const thread = discussionHint(document, address, budget);
    if (thread !== undefined) offer("discussion", { source: "discussionHint", details: thread });
    const named = readNamedPost(document, address);
    if (named !== undefined && named !== "none" && "post" in named) offer("post", { source: "readNamedPost" });
  } catch (error) {
    failed = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    line("typeTrace", "error", `the reads stopped: ${failed}`);
  }

  const chosen = (details as { type?: unknown } | undefined)?.type;
  const final = typeof chosen === "string" ? (chosen as DetailsType) : undefined;
  for (const type of DETAILS_TYPES) {
    const found = offers.get(type) ?? [];
    const sources = [...new Set(found.map((each) => each.source))].join(", ");
    const notes = [...new Set(found.flatMap((each) => (each.note === undefined ? [] : [each.note])))];
    if (type === final) {
      line(`type:${type}`, "accepted", `the page reads as ${type}${found.length > 0 ? `; from ${sources}` : ""}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`);
      continue;
    }
    if (found.length > 0) {
      const why: string[] = [];
      if (final === undefined) why.push(order ? "the data describes an order or an invoice" : "the read gave no details: over the element limit, out of time, or nothing counted");
      else {
        const work = found.find((each) => each.details !== undefined && (each.og !== undefined || each.bare !== undefined))?.details;
        if (found.every((each) => each.bare === true)) why.push("a job posting that names no address counts only where the page reads as nothing at all");
        else if (found.every((each) => each.og === true)) why.push(`only og:type, Open Graph, or its own address declares it, so it counts only where the page reads as nothing else or as an article from meta elements alone`);
        else if (work !== undefined && (work.type === "place" || work.type === "app") && final === "article" && found.some((each) => each.og === false)) why.push("a place or an app never replaces an article the data declares as the page's own");
        else if (type === "question" && faq) why.push("the data describes an FAQ page");
        else if (type === "snippet") why.push(`the page reads as ${final}, which a snippet's page never replaces`);
        else why.push(`the page reads as ${final}, which ranks above it or is more specific (${ORDER})`);
      }
      line(`type:${type}`, "rejected", `${sources} offered one${notes.length > 0 ? ` (${notes.join("; ")})` : ""}; ${why.join("; ")}`);
      continue;
    }
    const kinds = nodes.get(type);
    if (kinds !== undefined) {
      const rule =
        type === "place"
          ? "a place counts on the page it names as its own, declared or with its name the page's title"
          : type === "app"
            ? "an app counts declared, or by og:type or its own address, on the page it names, with its name the page's title or a main heading"
            : type === "event" || type === "job"
              ? `${type === "job" ? "a job posting" : "an event"} counts declared, or by og:type or its own address${type === "job" ? ", or naming no address" : ""}, with its ${type === "job" ? "title" : "name"} the page's title or a main heading`
              : "a work counts declared (mainEntity, mainEntityOfPage) or by og:type, never by its own address, with its name the page's title or a main heading, and not as a review's subject";
      line(`type:${type}`, "rejected", `the data has ${[...kinds].slice(0, 6).join(", ")} nodes, none the page's own: ${rule}`);
      continue;
    }
    line(`type:${type}`, "rejected", failed !== undefined ? "unknown: the reads stopped" : "nothing on the page describes one");
  }
  return lines;
}
