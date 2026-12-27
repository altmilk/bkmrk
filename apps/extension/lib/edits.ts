import type { Id } from "@bkmrk/core";
import { browser, type Browser } from "wxt/browser";
import { EDIT_PORT, withoutFields, type Edit, type EditField, type EditFields, type EditReply, type EditRequest, type EditResults, type EditVersions, type MemberEdit } from "./protocol.ts";
import { BackgroundError } from "./request.ts";

type Draft = Extract<Edit, { type: "draft" }>;

interface Pending {
  edit: EditRequest;
  resolve(result: EditResults[EditRequest["type"]]): void;
  reject(error: Error): void;
}

/**
 * An extension page's end of an `EDIT_PORT` port. The port disconnects when
 * the browser stops an idle background; this then connects again and resends
 * the latest bases, the latest draft, and every unanswered message, in order.
 * Resending what the stopped background had already written changes nothing,
 * unless another page wrote the same fields since: the resend then overwrites
 * that page's values.
 */
export class EditPort {
  #port: Browser.runtime.Port;
  #seq = 0;
  #draft: Draft | undefined;
  // Two bookmarks at most: the one the page shows and the one whose draft it holds, which differ while one pane replaces another.
  #bases = new Map<Id, Partial<EditVersions>>();
  #pending = new Map<number, Pending>();

  constructor() {
    this.#port = this.#connect();
  }

  /** The background writes the draft on `commit`, and on disconnect writes each field whose stored version is still its base. */
  draft(id: Id, set: EditFields): void {
    const earlier = this.#draft?.id === id ? this.#draft.set : {};
    this.#draft = { type: "draft", id, set: { ...earlier, ...set } };
    this.#port.postMessage(this.#draft);
  }

  base(id: Id, versions: Partial<EditVersions>): void {
    for (const known of this.#bases.keys()) if (known !== id && known !== this.#draft?.id) this.#bases.delete(known);
    this.#bases.set(id, { ...this.#bases.get(id), ...versions });
    if (this.#draft?.id === id) this.#draft = { ...this.#draft, set: withoutFields(this.#draft.set, Object.keys(versions) as EditField[]) };
    this.#port.postMessage({ type: "base", id, versions } satisfies Edit);
  }

  async commit(): Promise<EditResults["commit"]> {
    const sent = this.#draft;
    const result = (await this.#send({ type: "commit", seq: ++this.#seq })) as EditResults["commit"];
    const based = sent === undefined ? undefined : this.#bases.get(sent.id);
    if (sent !== undefined && based !== undefined && result.status === "saved") for (const field of Object.keys(sent.set) as EditField[]) based[field] = result.bookmark.versions[field];
    // A written draft isn't resent, so it can't overwrite a later edit from another page.
    if (this.#draft === sent) this.#draft = undefined;
    return result;
  }

  update(id: Id, change: { add?: MemberEdit; remove?: MemberEdit; archived?: boolean; starred?: boolean; removeText?: true }): Promise<EditResults["update"]> {
    return this.#send({ type: "update", seq: ++this.#seq, id, ...change }) as Promise<EditResults["update"]>;
  }

  remove(id: Id): Promise<EditResults["remove"]> {
    return this.#send({ type: "remove", seq: ++this.#seq, id }) as Promise<EditResults["remove"]>;
  }

  #send(edit: EditRequest): Promise<EditResults[EditRequest["type"]]> {
    return new Promise((resolve, reject) => {
      this.#pending.set(edit.seq, { edit, resolve, reject });
      this.#port.postMessage(edit);
    });
  }

  #connect(): Browser.runtime.Port {
    const port = browser.runtime.connect({ name: EDIT_PORT });
    port.onMessage.addListener((reply: EditReply) => {
      const pending = this.#pending.get(reply.seq);
      this.#pending.delete(reply.seq);
      if (reply.ok) pending?.resolve(reply.result);
      else pending?.reject(new BackgroundError(reply.error));
    });
    port.onDisconnect.addListener(() => {
      this.#port = this.#connect();
      for (const [id, versions] of this.#bases) this.#port.postMessage({ type: "base", id, versions } satisfies Edit);
      if (this.#draft !== undefined) this.#port.postMessage(this.#draft);
      for (const { edit } of this.#pending.values()) this.#port.postMessage(edit);
    });
    return port;
  }
}
