import { isLive, type Id, type Rule, type Stored } from "@bkmrk/core";
import type { Browser } from "wxt/browser";
import { KEEP_ALIVE_MS } from "./links.ts";
import type { RuleStop } from "./protocol.ts";
import { permissionsKey } from "./rule-records.ts";

const EARLY_CANCELS = 1000;

const CANCELED: RuleStop = { reason: "canceled", message: "The run was canceled" };
export const PERMISSIONS_CHANGED: RuleStop = { reason: "permissions", message: "The rule's network access changed, so bkmrk stopped it" };
export const RULE_REMOVED: RuleStop = { reason: "removed", message: "The rule was deleted, so bkmrk stopped it" };

export interface RuleOwner {
  rule: Id;
  permissions: readonly string[];
}

/**
 * The dry runs and applies in progress, by job. A page can close before its
 * request arrives, so the registry remembers jobs canceled before they started
 * and aborts their signal from the start. A write that deletes a run's rule or
 * changes its permissions also aborts the run. While any run is in progress, it
 * calls `keepAlive`, so the browser doesn't stop the background partway.
 */
export class RuleJobs {
  readonly #running = new Map<string, AbortController>();
  readonly #canceledEarly = new Set<string>();
  readonly #owned = new Map<AbortController, { rule: Id; permissions: string }>();
  readonly #active = new Set<AbortController>();
  readonly #keepAlive: () => void;
  #timer: ReturnType<typeof setInterval> | undefined;

  /** `keepAlive` calls a cheap extension API. */
  constructor(keepAlive: () => void = () => {}) {
    this.#keepAlive = keepAlive;
  }

  /** Without `job`, only writes to the owner's rule can abort the run. Throws when `job` is already running. */
  start(job: string | undefined, owner?: RuleOwner): AbortController {
    const controller = new AbortController();
    if (owner !== undefined) this.#owned.set(controller, { rule: owner.rule, permissions: permissionsKey(owner.permissions) });
    if (job === undefined) return this.#hold(controller);
    if (this.#running.has(job)) {
      this.#owned.delete(controller);
      throw new Error(`a rule run with job ${job} is already in progress`);
    }
    if (this.#canceledEarly.delete(job)) controller.abort(CANCELED);
    this.#running.set(job, controller);
    return this.#hold(controller);
  }

  #hold(controller: AbortController): AbortController {
    this.#active.add(controller);
    this.#keepAlive();
    this.#timer ??= setInterval(this.#keepAlive, KEEP_ALIVE_MS);
    return controller;
  }

  end(job: string | undefined, controller: AbortController): void {
    this.#owned.delete(controller);
    if (this.#active.delete(controller) && this.#active.size === 0) {
      clearInterval(this.#timer);
      this.#timer = undefined;
      // Gives what follows the run, such as writing its record, the whole idle limit.
      this.#keepAlive();
    }
    if (job !== undefined && this.#running.get(job) === controller) this.#running.delete(job);
  }

  cancel(job: string): boolean {
    const controller = this.#running.get(job);
    controller?.abort(CANCELED);
    return controller !== undefined;
  }

  written(stored: Stored): void {
    for (const item of stored.records) {
      if (item.kind !== "rule") continue;
      for (const controller of this.#owned.keys()) this.check(controller, item.record);
    }
  }

  /** Stops a run whose rule is gone or has other permissions. Called again after the run starts, to catch a write that landed before the start. */
  check(controller: AbortController, rule: Rule | undefined): void {
    const owner = this.#owned.get(controller);
    if (owner === undefined || (rule !== undefined && rule.id !== owner.rule)) return;
    if (rule === undefined || !isLive(rule)) controller.abort(RULE_REMOVED);
    else if (permissionsKey(rule.permissions) !== owner.permissions) controller.abort(PERMISSIONS_CHANGED);
  }

  ids(): string[] {
    return [...this.#running.keys()];
  }

  serve(port: Browser.runtime.Port): void {
    const held = new Set<string>();
    port.onMessage.addListener((message: unknown) => {
      const job = (message as { job?: unknown } | null)?.job;
      if (typeof job === "string" && job.length > 0 && job.length <= 100) held.add(job);
    });
    port.onDisconnect.addListener(() => {
      for (const job of held) {
        if (this.cancel(job)) continue;
        this.#canceledEarly.add(job);
        if (this.#canceledEarly.size > EARLY_CANCELS) this.#canceledEarly.delete(this.#canceledEarly.values().next().value as string);
      }
    });
  }
}
