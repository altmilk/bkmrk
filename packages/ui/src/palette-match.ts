import { fuzzyScore } from "./fuzzy.ts";
import type { IconName } from "./icons/icons.ts";

export interface PaletteItem {
  key: string;
  label: string;
  detail?: string | undefined;
  icon?: IconName | undefined;
  count?: string | undefined;
  keys?: string[][] | undefined;
  words?: string | undefined;
  mode?: string | undefined;
  /** Removes bookmarks, runs a rule, or opens many tabs: never the first highlight unless the typed text names it, and ranked below an equal match. */
  danger?: boolean | undefined;
  /** Changes bookmarks: never the first highlight unless the typed text names it, and ranked below an equal match. */
  writes?: boolean | undefined;
  /** Leaves a view whose work leaving drops, such as a held import: never the first highlight before anything is typed. */
  leaves?: boolean | undefined;
  run?: (() => void) | undefined;
}

export interface PaletteSection {
  key: string;
  heading: string;
  label?: string | undefined;
  aside?: string | undefined;
  words?: string | undefined;
  shown: PaletteItem[];
  typed: PaletteItem[];
}

export const LIST_ROWS = 50;
export const GROUP_ROWS = 8;

/** What a command that changes bookmarks gives up against one that matches as well, once the typed text names it. */
export const CAUTION = 0.5;
const WORDS_COST = 1;
const GROUP_COST = 2;
/** What typed text that is the label's first words gains, as "remove" is of "Remove 2 bookmarks…" and not of "Removed". */
const WORDS = 1;
const EXACT = 100;
const UNNAMED = 1000;

const fold = (text: string) => text.toLocaleLowerCase().replace(/\s+/gu, " ").trim();

export function changes(item: PaletteItem): boolean {
  return item.danger === true || item.writes === true;
}

export function namesLabel(query: string, label: string): boolean {
  const typed = fold(query);
  const name = fold(label);
  return typed === name || (typed.length >= 3 && name.startsWith(typed));
}

export interface Ranked {
  item: PaletteItem;
  score: number;
  exact: boolean;
}

/**
 * The items `query` matches, best first; items of equal score keep their order.
 * A command that changes bookmarks ranks below every command that doesn't until
 * the typed text names it, and then just below an equal match.
 */
export function rankItems(items: readonly PaletteItem[], query: string, words?: string): Ranked[] {
  const typed = fold(query);
  return items
    .map((item, index) => {
      const own = item.words === undefined ? undefined : fuzzyScore(query, item.words);
      // The group's words lead the label or the hidden words, never both, so "sort" doesn't find "Go to Repositories type:repository".
      const grouped = words === undefined ? [] : [item.label, item.words].map((text) => (text === undefined ? undefined : fuzzyScore(query, `${words} ${text}`)));
      const scores = [fuzzyScore(query, item.label), own === undefined ? undefined : own - WORDS_COST, ...grouped.map((score) => (score === undefined ? undefined : score - GROUP_COST))].filter((score) => score !== undefined);
      if (scores.length === 0) return undefined;
      const name = fold(item.label);
      const exact = name === typed;
      const leading = name.startsWith(typed) && /^(?:$|[^\p{L}\p{N}])/u.test(name.slice(typed.length));
      const caution = !changes(item) ? 0 : namesLabel(query, item.label) ? CAUTION : UNNAMED;
      return { item, index, exact, score: Math.max(...scores) + (leading ? WORDS : 0) + (exact ? EXACT : 0) - caution };
    })
    .filter((entry) => entry !== undefined)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ item, score, exact }) => ({ item, score, exact }));
}

export interface MatchSection {
  key: string;
  heading: string;
  words?: string | undefined;
  items: readonly PaletteItem[];
}

/**
 * The commands `query` matches, by group; `hidden` counts the exact matches past
 * `LIST_ROWS`. `highlight` is the best match, unless it changes bookmarks and
 * the typed text doesn't name it.
 */
export function matchCommands(sections: readonly MatchSection[], query: string): { groups: { key: string; items: Ranked[] }[]; hidden: number; highlight: string | undefined } {
  let hidden = 0;
  const groups = sections.flatMap((section) => {
    const ranked = rankItems(section.items, query, section.words);
    const exact = ranked.filter((found) => found.exact);
    hidden += Math.max(0, exact.length - LIST_ROWS);
    const items = [...exact.slice(0, LIST_ROWS), ...ranked.filter((found) => !found.exact).slice(0, GROUP_ROWS)];
    return items.length === 0 ? [] : [{ section, items }];
  });

  const sectionsOf = new Map<string, Set<string>>();
  for (const { section, items } of groups) for (const { item } of items) sectionsOf.set(fold(item.label), (sectionsOf.get(fold(item.label)) ?? new Set()).add(section.key));
  const named = groups.map(({ section, items }) => ({
    key: section.key,
    items: items.map((found) => ((sectionsOf.get(fold(found.item.label))?.size ?? 0) > 1 && found.item.detail === undefined ? { ...found, item: { ...found.item, detail: section.heading } } : found)),
  }));

  let best: Ranked | undefined;
  for (const group of named) for (const found of group.items) if (best === undefined || found.score > best.score) best = found;
  const highlight = best === undefined || (changes(best.item) && !namesLabel(query, best.item.label)) ? undefined : best.item.key;
  return { groups: named, hidden, highlight };
}
