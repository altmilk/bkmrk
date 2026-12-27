import { SvelteMap } from "svelte/reactivity";
import type { BookmarkImages } from "./source.ts";

export interface ImageUrls {
  icon?: string;
  thumbnail?: string;
}

/** How long, in milliseconds, `want` waits for the rows to settle, so a fast scroll reads only where it stops. */
const SETTLE_MS = 40;
const RETRY_MS = [250, 1_000];

/**
 * Object URLs for the images of the bookmarks shown. It revokes the URLs of
 * every bookmark that `want` no longer names.
 */
export class ImageCache {
  readonly #read: (ids: string[]) => Promise<Map<string, BookmarkImages>>;
  readonly #report: (error: unknown) => void;
  /** An empty entry stands for a bookmark without images or whose read failed. */
  readonly urls = new SvelteMap<string, ImageUrls>();
  #wanted = new Set<string>();
  #thumbnails = false;
  #pending = new Set<string>();
  readonly #reads = new Map<string, number>();
  readonly #failures = new Map<string, number>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #seq = 0;

  constructor(read: (ids: string[]) => Promise<Map<string, BookmarkImages>>, report: (error: unknown) => void) {
    this.#read = read;
    this.#report = report;
  }

  want(ids: Iterable<string>, thumbnails: boolean): void {
    const next = new Set(ids);
    if (thumbnails !== this.#thumbnails) {
      this.#thumbnails = thumbnails;
      for (const id of [...this.#reads.keys()]) this.#drop(id);
    }
    for (const id of [...this.#reads.keys()]) if (!next.has(id)) this.#drop(id);
    this.#wanted = next;
    for (const id of next) if (!this.#reads.has(id)) this.#queue(id);
  }

  refresh(ids: Iterable<string>): void {
    for (const id of ids) {
      if (!this.#wanted.has(id)) continue;
      this.#drop(id, false);
      this.#queue(id);
    }
  }

  destroy(): void {
    clearTimeout(this.#timer);
    for (const id of [...this.#reads.keys()]) this.#drop(id);
    this.#wanted.clear();
    this.#pending.clear();
  }

  #queue(id: string): void {
    this.#reads.set(id, ++this.#seq);
    this.#pending.add(id);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#flush(), SETTLE_MS);
  }

  #drop(id: string, forget = true): void {
    const shown = this.urls.get(id);
    if (shown?.icon !== undefined) URL.revokeObjectURL(shown.icon);
    if (shown?.thumbnail !== undefined) URL.revokeObjectURL(shown.thumbnail);
    if (forget) this.urls.delete(id);
    this.#reads.delete(id);
    this.#pending.delete(id);
    this.#failures.delete(id);
  }

  async #flush(): Promise<void> {
    const ids = [...this.#pending];
    this.#pending.clear();
    if (ids.length === 0) return;
    const started = new Map(ids.map((id) => [id, this.#reads.get(id)]));
    let found: Map<string, BookmarkImages>;
    try {
      found = await this.#read(ids);
    } catch (error) {
      // A card waits for its images while a failed read retries, so it takes its height with its thumbnail. After the last
      // try the bookmark shows without images until a later `want` reads it again.
      const again: string[] = [];
      let gaveUp = false;
      for (const id of ids) {
        if (this.#reads.get(id) !== started.get(id)) continue;
        const failures = (this.#failures.get(id) ?? 0) + 1;
        if (failures <= RETRY_MS.length) {
          this.#failures.set(id, failures);
          again.push(id);
          continue;
        }
        this.#reads.delete(id);
        this.#failures.delete(id);
        gaveUp = true;
        if (!this.urls.has(id)) this.urls.set(id, {});
      }
      if (again.length > 0) {
        const wait = RETRY_MS[(this.#failures.get(again[0] as string) ?? 1) - 1] as number;
        setTimeout(() => {
          for (const id of again) if (this.#wanted.has(id) && this.#failures.has(id)) this.#queue(id);
        }, wait);
      }
      if (gaveUp) this.#report(error);
      return;
    }
    for (const id of ids) {
      if (this.#reads.get(id) !== started.get(id) || !this.#wanted.has(id)) continue;
      const shown = this.urls.get(id);
      if (shown?.icon !== undefined) URL.revokeObjectURL(shown.icon);
      if (shown?.thumbnail !== undefined) URL.revokeObjectURL(shown.thumbnail);
      this.#failures.delete(id);
      const images = found.get(id);
      const urls: ImageUrls = {};
      if (images?.icon !== undefined) urls.icon = URL.createObjectURL(images.icon);
      if (this.#thumbnails && images?.thumbnail !== undefined) urls.thumbnail = URL.createObjectURL(images.thumbnail);
      this.urls.set(id, urls);
    }
  }
}

export function siteLetter(site: string): string {
  const letter = /[\p{L}\p{N}]/u.exec(site.replace(/^www\./, ""))?.[0];
  return letter === undefined ? "#" : letter.toLocaleUpperCase();
}

/** Design tokens that hold contrast against `--bg` in both themes. */
const TONES = ["--site-1", "--site-2", "--site-3", "--site-4", "--site-5", "--site-6"];

export function siteTone(site: string): string {
  let hash = 0;
  for (const char of site) hash = (hash * 31 + (char.codePointAt(0) as number)) >>> 0;
  return `var(${TONES[hash % TONES.length] as string})`;
}
