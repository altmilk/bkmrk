import { goneText } from "./describe.ts";
import type { BulkAction, ListedView, ManagerSource, SelectionSummary } from "./source.ts";

const SLOW_MS = 1000;
const BUILDING_RETRY_MS = 1000;

const number = new Intl.NumberFormat();

export function bookmarksText(count: number): string {
  return `${number.format(count)} ${count === 1 ? "bookmark" : "bookmarks"}`;
}

export interface SelectionOptions {
  source: Pick<ManagerSource, "summary" | "bulk" | "report">;
  ids(): string[];
  view(): ListedView;
  query(): string;
  /** Whether the list answers the view and search shown; until it does, writes do nothing. */
  current(): boolean;
  announce(text: string): void;
  progress(text: string | undefined): void;
  ondropped(ids: string[], view: ListedView): void;
}

/**
 * The ticked bookmarks as a whole: their summary, and the bulk writes that
 * change them. Each write acts on the ticks as they are when it starts and is
 * one undo.
 */
export class Selection {
  summary = $state.raw<SelectionSummary>();
  indexing = $state(false);
  note = $state("");
  #options: SelectionOptions;
  #reads = 0;
  #reading: Promise<void> | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SelectionOptions) {
    this.#options = options;
  }

  get total(): number {
    return this.summary?.bookmarks ?? this.#options.ids().length;
  }

  get unlisted(): number {
    const found = this.summary;
    return found === undefined ? 0 : found.bookmarks - (found.listed ?? found.bookmarks);
  }

  get allStarred(): boolean {
    const found = this.summary;
    return found !== undefined && found.bookmarks > 0 && found.starred === found.bookmarks;
  }

  get allArchived(): boolean {
    const found = this.summary;
    return found !== undefined && found.bookmarks > 0 && found.archived === found.bookmarks;
  }

  /** Reads the summary, and resolves once the newest read ends, since a read a newer one replaced changes nothing. */
  async read(): Promise<void> {
    let reading = (this.#reading = this.#load());
    await reading;
    while (this.#reading !== undefined && this.#reading !== reading) {
      reading = this.#reading;
      await reading;
    }
  }

  async #load(): Promise<void> {
    const seq = ++this.#reads;
    clearTimeout(this.#retry);
    const wanted = this.#options.ids();
    if (wanted.length === 0) return;
    // Firefox's messaging can't clone the state proxy.
    const view = $state.snapshot(this.#options.view());
    try {
      const found = await this.#options.source.summary(wanted, view, this.#options.query());
      if (seq !== this.#reads) return;
      // An index still building leaves out bookmarks it hasn't read: every tick stays, and the counts wait until it's whole.
      this.indexing = found.building === true;
      if (this.indexing) {
        this.summary = undefined;
        this.#retry = setTimeout(() => void this.read(), BUILDING_RETRY_MS);
        return;
      }
      this.summary = found;
      // A plain Set: nothing on the page shows it.
      // eslint-disable-next-line svelte/prefer-svelte-reactivity
      const kept = new Set(found.ids);
      const dropped = wanted.filter((id) => !kept.has(id));
      if (dropped.length > 0) this.#options.ondropped(dropped, view);
    } catch (error) {
      this.#options.source.report(error);
    }
  }

  /**
   * Applies `action` to every ticked bookmark; resolves with whether the write was
   * stored. `unchanged` is the toast when the write changes nothing.
   */
  async run(action: BulkAction, unchanged: string, failure: string): Promise<boolean> {
    const options = this.#options;
    if (!options.current()) {
      options.announce("Wait for the list to load, then try again.");
      return false;
    }
    const targets = [...options.ids()];
    if (targets.length === 0) return false;
    const slow = setTimeout(() => options.progress(`Updating ${bookmarksText(targets.length)}…`), SLOW_MS);
    try {
      const changed = await options.source.bulk(targets, action, $state.snapshot(options.view()));
      clearTimeout(slow);
      options.progress(undefined);
      await this.read();
      if (changed === 0) options.announce(this.summary?.bookmarks === 0 ? goneText(targets.length) : unchanged);
      return true;
    } catch (error) {
      clearTimeout(slow);
      options.progress(undefined);
      options.source.report(error);
      options.announce(failure);
      return false;
    }
  }

  destroy(): void {
    this.#reads++;
    clearTimeout(this.#retry);
  }
}
