import type { CollectionRow, DataConsent, ListedView, RuleFileContent, RuleRunInfo, RuleTrigger, SavedSearch, SuggestNote } from "./source.ts";
import { treeOrder } from "./tree.ts";

export const INTERVALS: readonly { minutes: number; label: string; every: string }[] = [
  { minutes: 60, label: "Hourly", every: "hourly" },
  { minutes: 6 * 60, label: "Every 6 hours", every: "every 6 hours" },
  { minutes: 24 * 60, label: "Daily", every: "daily" },
  { minutes: 7 * 24 * 60, label: "Weekly", every: "weekly" },
];

const number = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const HOURLY = INTERVALS[0] as (typeof INTERVALS)[number];

/** An interval's name; one shorter than hourly, which another device can store, runs hourly and says so. */
export function intervalLabel(minutes: number): string {
  if (minutes < HOURLY.minutes) return `Hourly (set to every ${number.format(minutes)} min)`;
  return INTERVALS.find((interval) => interval.minutes === minutes)?.label ?? `Every ${number.format(minutes)} min`;
}

function intervalWords(minutes: number): string {
  if (minutes < HOURLY.minutes) return HOURLY.every;
  return INTERVALS.find((interval) => interval.minutes === minutes)?.every ?? `every ${number.format(minutes)} min`;
}

export function viewKey(view: ListedView): string {
  switch (view.type) {
    case "collection":
      return `c:${view.id}`;
    case "tag":
      return `t:${view.tag}`;
    case "saved":
      return `s:${view.id}`;
    default:
      return view.type;
  }
}

export function keyView(key: string): ListedView {
  if (key === "unfiled" || key === "archived" || key === "starred") return { type: key };
  if (key.startsWith("c:")) return { type: "collection", id: key.slice(2) };
  if (key.startsWith("t:")) return { type: "tag", tag: key.slice(2) };
  if (key.startsWith("s:")) return { type: "saved", id: key.slice(2) };
  return { type: "all" };
}

export interface ViewNames {
  collections: readonly CollectionRow[];
  saved: readonly SavedSearch[];
}

export function viewName(view: ListedView, { collections, saved }: ViewNames): string {
  switch (view.type) {
    case "saved":
      return saved.find((search) => search.id === view.id)?.name ?? "a deleted saved search";
    case "all":
      return "All";
    case "unfiled":
      return "Unfiled";
    case "archived":
      return "Archive";
    case "starred":
      return "Starred";
    case "broken":
      return "Broken links";
    case "tag":
      return `“${view.tag}”`;
    case "collection": {
      const entry = treeOrder(collections).find((item) => item.collection.id === view.id);
      return entry === undefined ? "a deleted collection" : entry.path.join(" / ");
    }
  }
}

export function runsText(trigger: RuleTrigger, names: ViewNames): string {
  if (trigger.type === "manual") return "On demand";
  if (trigger.type === "save") return "On save";
  return `${intervalLabel(trigger.everyMinutes)} · ${viewName(trigger.view, names)}`;
}

export function triggerNote(trigger: RuleTrigger, names: ViewNames): string | undefined {
  if (trigger.type === "save") return "Runs when you save a page or update it from the page.";
  if (trigger.type === "schedule") return `Runs ${intervalWords(trigger.everyMinutes)} on ${viewName(trigger.view, names)}.`;
  return undefined;
}

function ownView(trigger: RuleTrigger): boolean {
  return trigger.type === "schedule" && (trigger.view.type === "tag" || trigger.view.type === "collection" || trigger.view.type === "saved");
}

export function exportFacts(rule: { trigger: RuleTrigger; permissions: readonly string[] }, names: ViewNames): string[] {
  const facts = ["The file includes the rule’s name, its code, and when it runs. It doesn’t include your bookmarks or History."];
  if (rule.trigger.type === "schedule" && ownView(rule.trigger)) facts.push(`It doesn’t say that the rule runs on ${viewName(rule.trigger.view, names)}.`);
  if (rule.permissions.includes("network")) facts.push("It says the rule needs network access.");
  facts.push("Check the code for anything private, such as an API key.");
  return facts;
}

export function fileFacts(file: RuleFileContent): string[] {
  const facts: string[] = [];
  const { trigger } = file;
  if (trigger.type === "save") facts.push("Once you turn it on, it runs when you save a page.");
  else if (trigger.type === "schedule") {
    const every = intervalWords(trigger.everyMinutes);
    facts.push(
      trigger.view === undefined
        ? `Once you turn it on, it runs ${every} on All. The file doesn’t say which bookmarks it’s for, so choose them first.`
        : `Once you turn it on, it runs ${every} on ${viewName(trigger.view, { collections: [], saved: [] })}.`,
    );
  } else facts.push("It runs only when you run it.");
  if (file.permissions.includes("network")) facts.push("It asks for network access, which would let it send anything it reads to any public address. That stays off until you turn it on.");
  if (file.newer) facts.push("It comes from a newer version of bkmrk and may not work until you update.");
  return facts;
}

export function ago(time: number, now: number): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export function whenText(time: number, now: number): string {
  if (now - time < 24 * 60 * 60_000) return ago(time, now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return new Date(time).toDateString() === yesterday.toDateString() ? "Yesterday" : day.format(time);
}

export function until(time: number, now: number): string {
  const minutes = Math.ceil((time - now) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours} h`;
  return `in ${Math.round(hours / 24)} d`;
}

export function pausedText(run: RuleRunInfo): string | undefined {
  if (run.paused === undefined) return undefined;
  const failures = /\d+/.exec(run.paused)?.[0] ?? "3";
  const reason = run.last !== undefined && run.last.outcome !== "applied" && run.last.message !== undefined ? run.last.message : run.paused;
  return `Paused after ${failures} failures: ${reason}`;
}

export function suggestNoteText(note: SuggestNote, limit: number): string {
  const why = note === "limit" ? `the run covers more than ${number.format(limit)} bookmarks` : note === "building" ? "bkmrk is still indexing your bookmarks" : "bkmrk couldn't read them";
  return `No suggested tags: ${why}`;
}

export function lastRunText(run: RuleRunInfo, now: number, suggestLimit: number): string | undefined {
  const { last } = run;
  if (last === undefined) return undefined;
  const when = whenText(last.time, now);
  switch (last.outcome) {
    case "applied": {
      const failed = last.failed === 0 ? "" : ` · ${number.format(last.failed)} failed`;
      const offSite = last.offSite === undefined ? "" : ` · ${number.format(last.offSite)} skipped: automatic runs can't move a bookmark to another site`;
      const suggest = last.suggestNote === undefined ? "" : ` · ${suggestNoteText(last.suggestNote, suggestLimit)}`;
      return `${when} · ${number.format(last.changed)} changed${last.undone ? " · Undone" : ""}${failed}${offSite}${suggest}`;
    }
    case "failed":
      return `${when} · failed: ${last.message ?? "the rule failed"}`;
    case "refused":
      return `${when} · changed nothing: ${last.message ?? "the run stopped"}`;
  }
}

export function undoableRun(run: RuleRunInfo): string | undefined {
  const { last } = run;
  return last?.group !== undefined && !last.undone ? last.group : undefined;
}

export function weighty(run: RuleRunInfo): boolean {
  const type = run.last?.undone ? undefined : run.last?.action?.type;
  return type === "remove" || type === "archive";
}

export function unsuggested(run: RuleRunInfo): boolean {
  return run.last?.outcome === "applied" && run.last.suggestNote !== undefined;
}

export interface RuleState {
  trigger: RuleTrigger;
  enabled: boolean;
  permissions: readonly string[];
  run: RuleRunInfo;
  applied?: { time: number; action: { count: number }; undone: boolean } | undefined;
}

function accessHolder(access: "links" | "other"): string {
  return access === "links" ? "Check links" : "Saving tabs with page text";
}

export function heldAccessDialog(access: "links" | "other"): { title: string; message: string; confirm: string } {
  return { title: "Let rules read responses from all sites?", message: `${accessHolder(access)} already has access to all sites. This lets rules with Network on use it too.`, confirm: "Allow" };
}

export function siteAccessLine(access: "links" | "other" | "none"): string {
  return access === "none" ? "Without access to all sites, requests to some sites will fail." : `${accessHolder(access)} has access to all sites, but your rules don't use it yet. Without it, requests to some sites will fail.`;
}

export function consentLine(consent: "missing" | "unavailable"): string {
  return consent === "missing" ? "This rule can send data from your bookmarks, so it won't run until you consent in Firefox." : "This rule can't run. It can send data from your bookmarks, and this version of Firefox can't ask for your consent.";
}

export function networkRefusedText(consent: "missing" | "unavailable"): string {
  return consent === "missing" ? "Couldn't turn Network on. Firefox needs your consent before a rule can send data." : "Couldn't turn Network on. This version of Firefox can't ask for your consent to send data.";
}

/** `known` says whether the history read holds every apply, so that `Never run` is true. */
export function lastText(item: RuleState, now: number, siteAccess: boolean | undefined, known: boolean, suggestLimit: number, consent: DataConsent = "given"): { text: string; warn: boolean } {
  const paused = pausedText(item.run);
  if (paused !== undefined) return { text: paused, warn: true };
  const last = lastRunText(item.run, now, suggestLimit);
  const applied = item.applied === undefined ? undefined : `${whenText(item.applied.time, now)} · ${number.format(item.applied.action.count)} changed${item.applied.undone ? " · Undone" : ""}`;
  const ran = last ?? applied;
  const needs = !item.permissions.includes("network") ? undefined : consent !== "given" ? "needs your consent to send data" : siteAccess === false ? "needs access to all sites" : undefined;
  if (item.trigger.type !== "manual" && !item.enabled) return { text: ["Off", needs, ran].filter((part) => part !== undefined).join(" · "), warn: false };
  if (needs !== undefined) return { text: ran === undefined ? needs.replace(/^n/, "N") : `${ran} · ${needs}`, warn: true };
  if (ran !== undefined) return { text: ran, warn: item.run.last?.outcome === "failed" || weighty(item.run) || unsuggested(item.run) };
  return { text: known ? "Never run" : "", warn: false };
}

export function shortStatus(item: RuleState, now: number): string {
  const runs = item.trigger.type === "manual" ? "On demand" : item.trigger.type === "save" ? "On save" : intervalLabel(item.trigger.everyMinutes);
  if (item.run.paused !== undefined) return `${runs} · paused`;
  if (item.trigger.type !== "manual" && !item.enabled) return `${runs} · off`;
  const { last } = item.run;
  if (last !== undefined) return `${runs} · ${whenText(last.time, now)} · ${last.outcome === "applied" ? `${number.format(last.changed)} changed` : last.outcome}`;
  if (item.applied !== undefined) return `${runs} · ${whenText(item.applied.time, now)} · ${number.format(item.applied.action.count)} changed`;
  if (item.trigger.type === "schedule" && item.run.next !== undefined) return `${runs} · next run ${until(item.run.next, now)}`;
  return `${runs} · never run`;
}
