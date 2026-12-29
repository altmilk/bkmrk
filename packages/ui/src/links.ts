import { rowDate } from "./dates.ts";
import type { IconName } from "./icons/icons.ts";
import type { DataConsent } from "./source.ts";

export type LinkOutcomeInfo =
  | { type: "ok"; final?: string; variant?: string }
  | { type: "gone"; status: number; final?: string }
  | { type: "moved"; final: string }
  | { type: "replaced"; why: "home" | "site" | "parked"; final?: string }
  | { type: "soft404"; final?: string }
  | { type: "signin"; status?: number; final?: string }
  | { type: "blocked"; status: number }
  | { type: "error"; status: number }
  | { type: "unreachable"; timeout?: true; https?: true; barred?: true }
  | { type: "redirect" }
  | { type: "redirects" }
  | { type: "skipped"; why: "local" | "number" };

/** Why link checks that are on don't run. */
export function pausedChecks(consent: "missing" | "unavailable"): string {
  return consent === "missing"
    ? "Link checks are paused. They send your bookmarks' addresses to their sites, so Firefox needs your consent first."
    : "Link checks can't run. They send your bookmarks' addresses, and this version of Firefox can't ask for your consent.";
}

export type LinkStatus = "unchecked" | "ok" | "pending" | "broken" | "moved" | "unknown" | "redirects" | "skipped";

export interface LinkInfo {
  status: LinkStatus;
  checkedAt?: number;
  since?: number;
  outcome?: LinkOutcomeInfo;
  finalAddress?: string;
  variant?: string;
}

/**
 * `consent` is the consent to what a check sends. `aside` counts results the newest run set aside. `offline`: they looked like
 * this device lost its connection. `alike`: several sites answered alike.
 * `lone`: no unrelated site answered.
 */
export interface LinkSummary {
  consent: DataConsent;
  checked: number;
  total: number;
  broken: number;
  unknown: number;
  redirects: number;
  next?: number;
  last?: number;
  aside?: { at: number; why: "offline" | "alike" | "lone"; count: number };
  /** Sites whose checks take longer than 30 days a round, with the days a round takes. */
  slow?: { site: string; bookmarks: number; days: number }[];
  running: boolean;
}

export const REDIRECTS_FINDING = "Redirects to another address. bkmrk doesn't follow redirects.";

export function shortAddress(address: string): string {
  try {
    const url = new URL(address);
    const path = `${url.pathname}${url.search}`.replace(/\/$/, "");
    return `${url.host.replace(/^www\./, "")}${path}`;
  } catch {
    return address;
  }
}

export function linkMarked(link: LinkInfo | undefined): link is LinkInfo & { status: "broken" | "moved" } {
  return link?.status === "broken" || link?.status === "moved";
}

export function linkIcon(link: LinkInfo): IconName {
  return link.status === "moved" ? "corner-up-right" : "unlink";
}

export function linkFinding(link: LinkInfo, now = Date.now()): string {
  const since = link.since === undefined ? "" : ` since ${rowDate(link.since, now)}`;
  const outcome = link.outcome;
  switch (link.status) {
    case "unchecked":
      return "Not checked yet";
    case "skipped":
      return outcome?.type === "skipped" && outcome.why === "number" ? "Not checked: numeric address" : "Not checked: local address";
    case "ok":
      return link.variant === undefined ? "Works" : `Works at ${shortAddress(link.variant)}`;
    case "moved":
      return `Moved to ${shortAddress(link.finalAddress ?? "")}`;
    case "redirects":
      return REDIRECTS_FINDING;
    case "pending":
      return `${outcomeWords(outcome)} on ${rowDate(link.checkedAt ?? now, now)} · bkmrk will check again on another day`;
    case "broken":
      if (outcome?.type === "replaced") return outcome.why === "home" ? "Now redirects to the home page" : outcome.why === "site" ? `Now redirects to ${shortAddress(link.finalAddress ?? "")}` : `Domain parked or for sale${since}`;
      if (outcome?.type === "unreachable") return `Not responding${since}`;
      if (outcome?.type === "soft404") return `Shows a “not found” page${since}`;
      return `Gone${since}`;
    case "unknown":
      return outcomeWords(outcome);
  }
}

function outcomeWords(outcome: LinkOutcomeInfo | undefined): string {
  switch (outcome?.type) {
    case undefined:
    case "ok":
      return "Works";
    case "gone":
      return outcome.status === 410 ? "Gone" : "Not found";
    case "moved":
      return "Moved";
    case "replaced":
      return outcome.why === "parked" ? "Domain parked or for sale" : outcome.why === "home" ? "Redirects to the home page" : "Redirects to another site";
    case "soft404":
      return "Shows a “not found” page";
    case "signin":
      return outcome.status === 404 ? "Not found, or private" : "Needs sign-in";
    case "blocked":
      return "The site blocked the check";
    case "error":
      return outcome.status >= 500 ? `Server error ${outcome.status}` : `Unexpected response ${outcome.status}`;
    case "unreachable":
      if (outcome.barred === true) return "Your browser may not let bkmrk check this site";
      return outcome.timeout === true ? "The site took too long to respond" : outcome.https === true ? "No response over https" : "No response";
    case "redirect":
      return "Redirects to an address bkmrk won't follow";
    case "redirects":
      return REDIRECTS_FINDING;
    case "skipped":
      return outcome.why === "number" ? "Not checked: numeric address" : "Not checked: local address";
  }
}

export function addressChange(from: string, to: string): string {
  const downgrade = from.startsWith("https:") && to.startsWith("http:") ? " The new address uses http, not https." : "";
  return `${from} → ${to}.${downgrade}`;
}

/** A check never sends a fragment, so `to` takes the fragment of `from` when it has none. */
export function withFragment(from: string, to: string): string {
  if (!URL.canParse(from) || !URL.canParse(to)) return to;
  const hash = new URL(from).hash;
  const url = new URL(to);
  if (hash === "" || url.hash !== "") return to;
  url.hash = hash;
  return url.href;
}

export function linkLabel(link: LinkInfo, now = Date.now()): string {
  return link.status === "moved" ? linkFinding(link, now) : `Broken link: ${linkFinding(link, now)}`;
}

export function archivedCopy(address: string): string {
  return `https://web.archive.org/web/${address}`;
}
