import { importLeftText, type ImportMark } from "./import-left.ts";
import type { ImportFormat, ImportJob, ImportReport, ImportStart, TransferSource } from "./source.ts";

export type ImportStage =
  | { type: "idle"; note?: string }
  | { type: "reading"; name: string; line: string }
  | { type: "error"; name: string; message: string; file?: File; format?: ImportFormat | undefined }
  | { type: "preview"; name: string; job: ImportJob; file?: File; report?: ImportReport | undefined; missing?: boolean }
  | { type: "importing"; name: string; job: ImportJob; file?: File; sent: number; total: number; writing: boolean }
  | { type: "done"; name: string; report: ImportReport; group: string | undefined };

export interface ImporterOptions {
  transfer: Pick<TransferSource, "read">;
  shown(): boolean;
  announce(text: string): void;
  report(error: unknown): void;
}

const TOO_LARGE = "The file has more than bkmrk can import at once.";

/**
 * The page's one import, from reading a file or the browser's bookmarks to the
 * write. Leaving Settings drops an import that isn't being written; one that is
 * goes on wherever the page is.
 */
export class Importer {
  stage = $state.raw<ImportStage>({ type: "idle" });
  /** The collection the import goes into; "" is the top level. */
  parent = $state("");
  #options: ImporterOptions;
  #seq = 0;
  #reading: AbortController | undefined;

  constructor(options: ImporterOptions) {
    this.#options = options;
  }

  get writing(): boolean {
    return this.stage.type === "importing" && this.stage.writing;
  }

  get mark(): ImportMark | undefined {
    const { type } = this.stage;
    if (this.writing) return "writing";
    return type === "reading" || type === "preview" || type === "importing" ? "held" : undefined;
  }

  start(start: ImportStart): void {
    if ("file" in start) void this.read(start.file);
    else this.readBrowser(start.browser);
  }

  async read(file: File, format?: ImportFormat): Promise<void> {
    if (this.writing) return;
    this.#close();
    const current = ++this.#seq;
    this.stage = { type: "reading", name: file.name, line: `Reading ${file.name}…` };
    const controller = new AbortController();
    this.#reading = controller;
    try {
      const result = await this.#options.transfer.read(file, format, controller.signal);
      if (this.#reading === controller) this.#reading = undefined;
      if (current !== this.#seq || result.status === "canceled") {
        if (result.status === "read") result.job.close();
        return;
      }
      if (result.status === "error") {
        this.stage = { type: "error", name: file.name, message: result.message, file, format };
        return;
      }
      this.stage = { type: "preview", name: file.name, job: result.job, file };
      await this.preview();
    } catch (error) {
      if (current !== this.#seq) return;
      this.#options.report(error);
      this.stage = { type: "error", name: file.name, message: "Couldn't read the file.", file, format };
    }
  }

  /** The click starts `pending`, since the browser asks for its permission only during a click. */
  readBrowser(pending: ReturnType<TransferSource["readBrowser"]>): void {
    if (this.writing) {
      pending.then((result) => result.status === "read" && result.job.close(), this.#options.report);
      return;
    }
    this.#close();
    const current = ++this.#seq;
    const name = "This browser's bookmarks";
    this.stage = { type: "reading", name, line: "Reading this browser's bookmarks…" };
    pending.then(
      async (result) => {
        if (current !== this.#seq) {
          if (result.status === "read") result.job.close();
          return;
        }
        if (result.status === "denied") this.stage = { type: "idle", note: "The browser didn't allow reading its bookmarks." };
        else if (result.status === "error") this.stage = { type: "error", name, message: result.message };
        else {
          this.stage = { type: "preview", name, job: result.job };
          await this.preview();
        }
      },
      (error: unknown) => {
        if (current !== this.#seq) return;
        this.#options.report(error);
        this.stage = { type: "error", name, message: "Couldn't read the browser's bookmarks." };
      },
    );
  }

  async preview(): Promise<void> {
    if (this.stage.type !== "preview") return;
    const current = ++this.#seq;
    const shown = this.stage;
    this.stage = { ...shown, report: undefined, missing: false };
    try {
      const result = await shown.job.preview(this.parent || null);
      if (current !== this.#seq) return;
      if (result.status === "too-large") {
        shown.job.close();
        this.stage = { type: "error", name: shown.name, message: TOO_LARGE };
        return;
      }
      this.stage = result.status === "planned" ? { ...shown, report: result.report, missing: false } : { ...shown, report: undefined, missing: true };
    } catch (error) {
      if (current !== this.#seq) return;
      this.#options.report(error);
      this.stage = { type: "error", name: shown.name, message: "Couldn't prepare the import.", ...(shown.file && { file: shown.file }), format: shown.job.format === "browser" ? undefined : shown.job.format };
      shown.job.close();
    }
  }

  async run(): Promise<void> {
    if (this.stage.type !== "preview") return;
    const { job, name, file } = this.stage;
    const current = ++this.#seq;
    this.stage = { type: "importing", name, job, ...(file && { file }), sent: 0, total: 0, writing: false };
    let ended: ImportStage;
    try {
      const outcome = await job.run(this.parent || null, (sent, total, writing) => {
        if (current === this.#seq && this.stage.type === "importing") this.stage = { ...this.stage, sent, total, writing };
      });
      if (current !== this.#seq) return;
      job.close();
      if (outcome.status === "imported") ended = { type: "done", name, report: outcome.report, group: outcome.group };
      else if (outcome.status === "missing") ended = { type: "idle", note: "The collection to import into no longer exists. Nothing was imported." };
      else if (outcome.status === "too-large") ended = { type: "idle", note: `${TOO_LARGE} Nothing was imported.` };
      else ended = { type: "idle", note: "The import was interrupted. Check History to see if it finished." };
    } catch (error) {
      if (current !== this.#seq) return;
      job.close();
      this.#options.report(error);
      ended = { type: "idle", note: "Couldn't import. Nothing was imported." };
    }
    if (this.#options.shown()) {
      this.stage = ended;
      return;
    }
    this.stage = { type: "idle" };
    if (ended.type === "idle" && ended.note !== undefined) this.#options.announce(ended.note.replace(/\.$/, ""));
  }

  cancel(): void {
    if (this.writing) return;
    const said = this.stage.type === "importing" || this.stage.type === "reading";
    this.#close();
    this.#seq++;
    this.stage = { type: "idle", ...(said && { note: "Import canceled. Nothing was imported." }) };
  }

  reset(): void {
    if (this.stage.type === "done" || this.stage.type === "idle" || this.stage.type === "error") this.stage = { type: "idle" };
  }

  leave(): void {
    if (this.writing) return;
    const held = this.mark === "held";
    this.#close();
    this.#seq++;
    this.stage = { type: "idle" };
    this.parent = "";
    if (held) this.#options.announce(importLeftText("held"));
  }

  #close() {
    if (this.stage.type === "preview" || this.stage.type === "importing") this.stage.job.close();
    this.#reading?.abort();
    this.#reading = undefined;
  }
}
