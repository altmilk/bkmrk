import type { Id, Trigger } from "@bkmrk/core";
import { browser, type Browser } from "wxt/browser";
import { RULE_EDIT_PORT, withoutFields, type RuleEdit, type RuleEditReply, type RuleEditRequest, type RuleEditResults, type RuleField, type RuleFields, type RuleVersions } from "./protocol.ts";
import { BackgroundError } from "./request.ts";

type Draft = Extract<RuleEdit, { type: "draft" }>;
type Base = Extract<RuleEdit, { type: "base" }>;

interface Pending {
  edit: RuleEditRequest;
  resolve(result: RuleEditResults[RuleEditRequest["type"]]): void;
  reject(error: Error): void;
}

/**
 * A page's end of a `RULE_EDIT_PORT` port. When the browser stops the
 * background, it reconnects and resends the latest base, the latest draft, and
 * every unanswered request, in order. After a commit, the written fields leave
 * the draft and their new versions become their base, as in the background.
 */
export class RuleEditPort {
  #port: Browser.runtime.Port | undefined;
  #seq = 0;
  #draft: Draft | undefined;
  #base: Base | undefined;
  #pending = new Map<number, Pending>();

  draft(id: Id, set: RuleFields): void {
    const earlier = this.#draft?.id === id ? this.#draft.set : {};
    this.#draft = { type: "draft", id, set: { ...earlier, ...set } };
    this.#connected().postMessage(this.#draft);
  }

  /** Names the stored versions that later drafts of these fields are typed over, and drops the fields' earlier drafts. */
  base(id: Id, versions: Partial<RuleVersions>): void {
    const earlier = this.#base?.id === id ? this.#base.versions : {};
    this.#base = { type: "base", id, versions: { ...earlier, ...versions } };
    if (this.#draft?.id === id) {
      const set = withoutFields(this.#draft.set, Object.keys(versions) as RuleField[]);
      this.#draft = Object.keys(set).length === 0 ? undefined : { type: "draft", id, set };
    }
    this.#connected().postMessage({ type: "base", id, versions } satisfies Base);
  }

  discard(id: Id, fields: RuleField[]): void {
    if (this.#draft?.id === id) {
      const set = withoutFields(this.#draft.set, fields);
      this.#draft = Object.keys(set).length === 0 ? undefined : { type: "draft", id, set };
    }
    this.#connected().postMessage({ type: "discard", id, fields } satisfies RuleEdit);
  }

  async commit(): Promise<RuleEditResults["commit"]> {
    const sent = this.#draft;
    const result = (await this.#send({ type: "commit", seq: ++this.#seq })) as RuleEditResults["commit"];
    if (sent !== undefined && result.status === "saved") {
      const kept = result.conflict ?? [];
      const written = (Object.keys(sent.set) as RuleField[]).filter((field) => !kept.includes(field) && !(field === "name" && result.problem === "name"));
      if (this.#base?.id === sent.id) for (const field of written) this.#base.versions[field] = result.rule.versions[field];
      if (this.#draft?.id === sent.id) {
        const current = this.#draft.set;
        const set = withoutFields(current, (Object.keys(sent.set) as RuleField[]).filter((field) => !kept.includes(field) && current[field] === sent.set[field]));
        this.#draft = Object.keys(set).length === 0 ? undefined : { type: "draft", id: sent.id, set };
      }
    } else if (this.#draft === sent) this.#draft = undefined;
    return result;
  }

  network(id: Id, granted: boolean): Promise<RuleEditResults["network"]> {
    return this.#send({ type: "network", seq: ++this.#seq, id, granted }) as Promise<RuleEditResults["network"]>;
  }

  trigger(id: Id, trigger: Trigger, enabled: boolean, resume: boolean): Promise<RuleEditResults["trigger"]> {
    return this.#send({ type: "trigger", seq: ++this.#seq, id, trigger, enabled, resume }) as Promise<RuleEditResults["trigger"]>;
  }

  remove(id: Id): Promise<RuleEditResults["remove"]> {
    return this.#send({ type: "remove", seq: ++this.#seq, id }) as Promise<RuleEditResults["remove"]>;
  }

  #send(edit: RuleEditRequest): Promise<RuleEditResults[RuleEditRequest["type"]]> {
    return new Promise((resolve, reject) => {
      this.#pending.set(edit.seq, { edit, resolve, reject });
      this.#connected().postMessage(edit);
    });
  }

  #connected(): Browser.runtime.Port {
    this.#port ??= this.#connect();
    return this.#port;
  }

  #connect(): Browser.runtime.Port {
    const port = browser.runtime.connect({ name: RULE_EDIT_PORT });
    port.onMessage.addListener((reply: RuleEditReply) => {
      const pending = this.#pending.get(reply.seq);
      this.#pending.delete(reply.seq);
      if (reply.ok) pending?.resolve(reply.result);
      else pending?.reject(new BackgroundError(reply.error));
    });
    port.onDisconnect.addListener(() => {
      this.#port = this.#connect();
      if (this.#base !== undefined) this.#port.postMessage(this.#base);
      if (this.#draft !== undefined) this.#port.postMessage(this.#draft);
      for (const { edit } of this.#pending.values()) this.#port.postMessage(edit);
    });
    return port;
  }
}
