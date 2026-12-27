import { browser } from "wxt/browser";

export const BADGE_MS = 4_000;

export type BadgeKind = "saved" | "existing" | "unsaveable" | "failed";

const BADGES: Record<BadgeKind, { text: string; color: string; title: string }> = {
  saved: { text: "✓", color: "#1a7f37", title: "Saved to bkmrk" },
  existing: { text: "✓", color: "#59636e", title: "Already saved in bkmrk" },
  unsaveable: { text: "✕", color: "#cf222e", title: "bkmrk can't save this address" },
  failed: { text: "!", color: "#cf222e", title: "bkmrk couldn't save" },
};

// The badge each tab shows, so an older badge's timer doesn't clear a newer one.
const shown = new Map<number | undefined, symbol>();
const cleared = new Set<(tab: number | undefined) => void>();
const sessions = new Map<number, { text: string; title: string }>();

export function showsOutcome(tab: number): boolean {
  return shown.has(tab) || shown.has(undefined) || sessions.has(tab);
}

const SESSION_COLOR = "#0969da";

function setSession(tab: number, badge: { text: string; title: string }): Promise<unknown> {
  return Promise.all([
    browser.action.setBadgeText({ tabId: tab, text: badge.text }),
    browser.action.setBadgeBackgroundColor({ tabId: tab, color: SESSION_COLOR }),
    browser.action.setTitle({ tabId: tab, title: badge.title }),
  ]);
}

export async function showSessionBadge(tab: number, text: string, title: string): Promise<void> {
  sessions.set(tab, { text, title });
  if (!shown.has(tab)) await setSession(tab, { text, title }).catch(() => {});
}

export async function endSessionBadge(tab: number): Promise<void> {
  if (!sessions.delete(tab) || shown.has(tab)) return;
  const title = browser.runtime.getManifest().action?.default_title ?? "bkmrk";
  await Promise.all([browser.action.setBadgeText({ tabId: tab, text: "" }), browser.action.setTitle({ tabId: tab, title })]).catch(() => {});
  for (const listener of cleared) listener(tab);
}

/** The listener gets `undefined` when the badge of every tab clears. */
export function onOutcomeCleared(listener: (tab: number | undefined) => void): void {
  cleared.add(listener);
}

/** A background that stops before the badge clears leaves it until the tab's next save. */
export async function showBadge(kind: BadgeKind, tab?: number, title?: string): Promise<void> {
  const badge = { ...BADGES[kind], ...(title !== undefined && { title }) };
  const token = Symbol(kind);
  shown.set(tab, token);
  const target = tab === undefined ? {} : { tabId: tab };
  await Promise.all([
    browser.action.setBadgeText({ ...target, text: badge.text }),
    browser.action.setBadgeBackgroundColor({ ...target, color: badge.color }),
    browser.action.setTitle({ ...target, title: badge.title }),
  ]);
  setTimeout(() => {
    if (shown.get(tab) !== token) return;
    shown.delete(tab);
    const session = tab === undefined ? undefined : sessions.get(tab);
    if (tab !== undefined && session !== undefined) {
      void setSession(tab, session).catch(() => {});
      return;
    }
    const title = browser.runtime.getManifest().action?.default_title ?? "bkmrk";
    Promise.all([browser.action.setBadgeText({ ...target, text: "" }), browser.action.setTitle({ ...target, title })])
      .catch(() => {})
      .then(() => {
        for (const listener of cleared) listener(tab);
      });
  }, BADGE_MS);
}
