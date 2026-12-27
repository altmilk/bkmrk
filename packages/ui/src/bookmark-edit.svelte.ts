import { tick, untrack } from "svelte";
import type { AddressProblem, BookmarkRow, CollectionProblem, Edits, MemberChange } from "./source.ts";
import { COLLECTION_PROBLEMS } from "./tree.ts";

export type EditField = "title" | "address" | "notes";

const SUGGEST_DELAY_MS = 300;
const FIELDS = ["title", "address", "notes"] as const;

export type EditFailure = "remove" | "archive" | "star" | "text" | "thumbnail" | "details" | "tags" | "collections";

export interface BookmarkEditOptions {
  /** `undefined` until the bookmark is read, `null` once it is gone. */
  bookmark(): BookmarkRow | null | undefined;
  edits: Edits;
  createCollection(name: string, parent: string | null): Promise<{ id: string } | CollectionProblem>;
  report(error: unknown): void;
  suggestTags(id: string): Promise<string[]>;
  onupdated(bookmark: BookmarkRow): void;
  onremoved(id: string): void;
}

/**
 * The editing of one bookmark in place, shared by the detail pane and the reader. Construct it while a component
 * initializes, one per bookmark: it runs an effect and commits held typing when that component is destroyed.
 */
export class BookmarkEdit {
  values = $state({ title: "", address: "", notes: "" });
  unwritten = $state({ title: false, address: false, notes: false });
  failed = $state<EditFailure>();
  removingTags = $state<string[]>([]);
  picker = $state.raw<{ anchor: HTMLElement; first: "tags" | "collections"; focusBack?: HTMLElement }>();
  suggested = $state.raw<string[]>([]);
  fileButton = $state<HTMLButtonElement>();
  addTagButton = $state<HTMLButtonElement>();
  addCollectionButton = $state<HTMLButtonElement>();

  readonly #options: BookmarkEditOptions;
  // The stored values the fields last showed. A field that still holds its
  // stored value follows later changes from other pages; one with typing in it keeps the typing.
  readonly #shown = { title: "", address: "", notes: "" };
  readonly #drafted = { title: false, address: false, notes: false };
  // The stored versions the fields show, which the background holds as the drafts' bases.
  readonly #known: Partial<Record<EditField, string>> = {};
  // The section of the element that opened the picker. Its add button takes focus when that element leaves the page, as an
  // unchecked tag's chip does.
  #anchorSection: string | undefined;

  constructor(options: BookmarkEditOptions) {
    this.#options = options;
    $effect.pre(() => {
      const bookmark = options.bookmark();
      if (!bookmark) return;
      const stored = { title: bookmark.title, address: bookmark.address, notes: bookmark.notes };
      const versions = { ...bookmark.versions };
      untrack(() => this.#follow(bookmark.id, stored, versions));
    });
    // The delay means moving through the list reads no suggestions, while the picker still opens with them.
    const shownId = $derived(options.bookmark()?.id);
    $effect(() => {
      const id = shownId;
      untrack(() => (this.suggested = []));
      if (id === undefined) return;
      const timer = setTimeout(() => untrack(() => this.#readSuggested()), SUGGEST_DELAY_MS);
      return () => clearTimeout(timer);
    });
    $effect(() => () => {
      if (this.#drafted.title || this.#drafted.address || this.#drafted.notes) options.edits.commit().catch(options.report);
    });
  }

  get #bookmark(): BookmarkRow {
    const bookmark = this.#options.bookmark();
    if (!bookmark) throw new Error("no bookmark to edit");
    return bookmark;
  }

  get #id(): string {
    return this.#bookmark.id;
  }

  shown(field: EditField): string {
    return this.#shown[field];
  }

  #follow(id: string, stored: Record<EditField, string>, versions: BookmarkRow["versions"]) {
    const based: Partial<Record<EditField, string>> = {};
    const kept: Partial<Record<EditField, string>> = {};
    for (const field of FIELDS) {
      const typing = this.values[field] !== this.#shown[field] && this.values[field] !== stored[field];
      if (!typing) this.values[field] = stored[field];
      this.#shown[field] = stored[field];
      if (this.#known[field] === versions[field]) continue;
      this.#known[field] = based[field] = versions[field];
      // A new base drops the text typed over the old one, so typing that stays is sent again over the new one.
      if (typing && this.#drafted[field]) kept[field] = this.values[field];
      else this.#drafted[field] = false;
    }
    if (Object.keys(based).length > 0) this.#options.edits.base(id, based);
    if (Object.keys(kept).length > 0) this.#options.edits.draft(id, kept);
  }

  draft(field: EditField, value: string) {
    // Text typed back to the stored value is no edit, so the background drops the field's draft.
    this.#drafted[field] = value !== this.#shown[field];
    if (this.#drafted[field]) this.#options.edits.draft(this.#id, { [field]: value });
    else {
      this.#options.edits.base(this.#id, { [field]: this.#known[field] });
      this.unwritten[field] = false;
    }
  }

  async commit(): Promise<AddressProblem | undefined> {
    const sent = { ...this.values };
    const sentFields = { ...this.#drafted };
    this.#drafted.title = this.#drafted.address = this.#drafted.notes = false;
    try {
      const result = await this.#options.edits.commit();
      this.failed = undefined;
      for (const sentField of FIELDS) if (sentFields[sentField]) this.unwritten[sentField] = false;
      // The write's change notice updates the bookmark; a deleted bookmark's notice replaces the view with a not-found note.
      if (result.status !== "saved") return undefined;
      // The background tidies what it stores, such as the title's whitespace and the address. Typing since the commit stays.
      if (sentFields.title && this.values.title === sent.title) this.values.title = result.bookmark.title;
      if (sentFields.notes && this.values.notes === sent.notes) this.values.notes = result.bookmark.notes;
      if (sentFields.address && this.values.address === sent.address && result.problem === undefined) this.values.address = result.bookmark.address;
      return sentFields.address ? result.problem : undefined;
    } catch (error) {
      this.#options.report(error);
      this.#drafted.title ||= sentFields.title;
      this.#drafted.address ||= sentFields.address;
      this.#drafted.notes ||= sentFields.notes;
      for (const sentField of FIELDS) if (sentFields[sentField]) this.unwritten[sentField] = true;
      return undefined;
    }
  }

  dropTitle(): string | undefined {
    if (this.values.title === this.#shown.title) return undefined;
    const typed = this.values.title;
    this.values.title = this.#shown.title;
    this.draft("title", this.#shown.title);
    return typed;
  }

  async update(change: { add?: MemberChange; remove?: MemberChange; archived?: boolean; starred?: boolean; removeText?: true }): Promise<boolean> {
    try {
      const result = await this.#options.edits.update(this.#id, change);
      if (result.status === "saved") this.#options.onupdated(result.bookmark);
      return result.status === "saved" || result.status === "removed";
    } catch (error) {
      this.#options.report(error);
      return false;
    }
  }

  async toggleArchived() {
    this.failed = (await this.update({ archived: !this.#bookmark.archived })) ? undefined : "archive";
  }

  async toggleStarred() {
    this.failed = (await this.update({ starred: !this.#bookmark.starred })) ? undefined : "star";
  }

  async remove() {
    const id = this.#id;
    try {
      await this.#options.edits.remove(id);
      this.#options.onremoved(id);
    } catch (error) {
      this.#options.report(error);
      this.failed = "remove";
    }
  }

  openPicker(anchor: HTMLElement | undefined, first: "tags" | "collections", focusBack?: HTMLElement) {
    if (anchor === undefined) return;
    if (this.picker?.anchor === anchor) {
      this.picker = undefined;
      return;
    }
    this.picker = { anchor, first, ...(focusBack !== undefined && { focusBack }) };
    this.#readSuggested();
    this.#anchorSection = anchor.closest("[data-section]")?.getAttribute("data-section") ?? first;
  }

  file(first: "tags" | "collections") {
    const from = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined;
    this.picker = undefined;
    void tick().then(() => this.openPicker(this.fileButton, first, from));
  }

  #suggestedReads = 0;

  #readSuggested() {
    const seq = ++this.#suggestedReads;
    const id = this.#id;
    this.#options
      .suggestTags(id)
      .then((tags) => {
        if (seq === this.#suggestedReads && this.#options.bookmark()?.id === id) this.suggested = tags;
      })
      .catch(this.#options.report);
  }

  pickerFallback(): HTMLElement | undefined {
    return this.#anchorSection === "collections" ? this.addCollectionButton : this.addTagButton;
  }

  setTag = async (tag: string, on: boolean): Promise<boolean> => {
    const stored = await this.update(on ? { add: { tags: [tag] } } : { remove: { tags: [tag] } });
    this.failed = stored ? (this.failed === "tags" ? undefined : this.failed) : "tags";
    return stored;
  };

  setCollection = async (id: string, on: boolean): Promise<boolean> => {
    const stored = await this.update(on ? { add: { collections: [id] } } : { remove: { collections: [id] } });
    this.failed = stored ? (this.failed === "collections" ? undefined : this.failed) : "collections";
    return stored;
  };

  createCollection = async (name: string): Promise<{ id: string } | { problem: string }> => {
    try {
      const result = await this.#options.createCollection(name, null);
      return typeof result === "string" ? { problem: COLLECTION_PROBLEMS[result] } : result;
    } catch (error) {
      this.#options.report(error);
      return { problem: "Couldn't save the change." };
    }
  };

  async removeTag(tag: string) {
    this.removingTags = [...this.removingTags, tag];
    this.addTagButton?.focus();
    await this.setTag(tag, false);
    this.removingTags = this.removingTags.filter((pending) => pending !== tag);
  }

  chipKey(event: KeyboardEvent, tag: string) {
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    event.preventDefault();
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    void this.removeTag(tag);
  }
}

export function verbFailure(failed: EditFailure | undefined, bookmark: BookmarkRow): string | undefined {
  if (failed === "remove") return "Couldn't remove the bookmark.";
  if (failed === "archive") return `Couldn't ${bookmark.archived ? "unarchive" : "archive"} the bookmark.`;
  if (failed === "star") return `Couldn't ${bookmark.starred ? "unstar" : "star"} the bookmark.`;
  return undefined;
}

export function filingFailure(failed: EditFailure | undefined): string | undefined {
  if (failed === "tags") return "Couldn't save the tags.";
  if (failed === "collections") return "Couldn't save the collections.";
  return undefined;
}
