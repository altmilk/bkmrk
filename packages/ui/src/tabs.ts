import { shortDay } from "./posts.ts";
import type { TabsRead, TabsSaved, TabsUnsaved } from "./source.ts";

const number = new Intl.NumberFormat();
export function tabsCollection(date: Date): string {
  return `Tabs · ${shortDay(date)}`;
}

function tabs(count: number): string {
  return `${number.format(count)} ${count === 1 ? "tab" : "tabs"}`;
}

export function tabsQuestion(count: number): string {
  return count === 1 ? "Save the tab in this window?" : `Save the ${number.format(count)} tabs in this window?`;
}

export const TABS_TEXT_LABEL = "With page text";
export const TABS_TEXT_NOTE = "Saves the text of each tab, including pages you're signed in to. Your browser will ask to give bkmrk access to all sites for this save.";

export function tabsReadText({ read, unread }: TabsRead): string {
  if (unread === 0) return `Text from ${tabs(read)}`;
  if (read === 0) return `No page text from ${tabs(unread)}`;
  return `Text from ${number.format(read)} · ${number.format(unread)} not read`;
}

export const TABS_READING = "Reading page text…";

export const TABS_TEXT_REFUSED = "Page text wasn't saved, because bkmrk didn't get access to all sites.";

export function tabsSkippedText(result: TabsSaved): string {
  return [
    ...(result.existing > 0 ? [`${number.format(result.existing)} already saved`] : []),
    ...(result.repeated > 0 ? [`${number.format(result.repeated)} ${result.repeated === 1 ? "duplicate" : "duplicates"}`] : []),
    ...(result.unsaveable > 0 ? [`${number.format(result.unsaveable)} can't be saved`] : []),
  ].join(", ");
}

/** `read` is `null` for a read whose counts never came, and `undefined` while it runs. */
export function tabsText(result: TabsSaved, read?: TabsRead | null): string {
  const into = result.collection === undefined ? "" : ` to ${result.collection}`;
  const saved = result.saved === 0 ? "No new tabs to save." : `Saved ${tabs(result.saved)}${into}${result.textRefused === true ? " without page text" : ""}.`;
  const text = read === null ? undefined : read !== undefined ? `${tabsReadText(read)}.` : result.read !== undefined ? TABS_READING : undefined;
  const skipped = tabsSkippedText(result);
  return [saved, ...(skipped === "" ? [] : [`${skipped}.`]), ...(text === undefined ? [] : [text])].join(" ");
}

export function tabsUnsavedText(reason: TabsUnsaved): string {
  switch (reason) {
    case "denied":
      return "bkmrk needs access to your tabs to save them.";
    case "replaced":
      return "You started another Save all tabs, so this one stopped.";
    case "timeout":
      return "Save all tabs timed out. Try again.";
    case "interrupted":
      return "Save all tabs stopped before it finished. Try again.";
  }
}
