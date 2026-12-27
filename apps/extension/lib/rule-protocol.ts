import { parseRuleFetchRequest, type RuleFetchReply, type RuleFetchRequest, type RunRequest, type SessionRun } from "@bkmrk/rules";
import type { EngineRequest } from "@bkmrk/search-engine";
import * as v from "valibot";

// Messages between the background, Chrome's offscreen document and sandboxed
// page, and Firefox's sandboxed frame. Every receiver checks what arrives,
// because the sandboxed pages and workers run rule code and aren't trusted.

export const OFFSCREEN_TARGET = "bkmrk-offscreen";

export const OFFSCREEN_PAGE = "/offscreen.html";

export const SANDBOX_PAGE = "/sandbox.html";

/**
 * Background to offscreen document. `run` names the run in `RuleFetch`
 * messages; `session` keeps one worker across its runs. Runs of different
 * sessions run at once.
 */
export interface OffscreenRun {
  target: typeof OFFSCREEN_TARGET;
  type: "run";
  run: string;
  session: string;
  streak: number;
  request: RunRequest;
}

export interface OffscreenEnd {
  target: typeof OFFSCREEN_TARGET;
  type: "end";
  session: string;
}

export type OffscreenReply = ({ ok: true } & SessionRun) | { ok: false; error: string };

export interface OffscreenEngine {
  target: typeof OFFSCREEN_TARGET;
  type: "engine";
  request: EngineRequest;
}

export type OffscreenEngineReply = { ok: true; result: unknown } | { ok: false; error: string };

/** Offscreen document to background: a request by the rule that `run` names. The background applies the run's own limits. */
export interface RuleFetch {
  type: "ruleFetch";
  run: string;
  request: RuleFetchRequest;
}

/** Offscreen document to sandboxed page. */
export type ToSandbox =
  | { type: "load"; wasm: ArrayBuffer }
  | { type: "run"; id: number; session: string; streak: number; request: RunRequest }
  | { type: "end"; session: string }
  | { type: "fetched"; id: number; reply: RuleFetchReply };

/** Sandboxed page to offscreen document. `run` in `fetch` is the `id` of the run that asks. */
export type FromSandbox =
  | { type: "ready" }
  | { type: "loaded" }
  | { type: "results"; id: number; run: unknown }
  | { type: "fetch"; id: number; run: number; request: unknown };

export const RULE_FRAME_PAGE = "/rule-frame.html";

/**
 * Background to `RULE_FRAME_PAGE`. Only `init` goes to the frame's window; its
 * transfer list holds the `MessagePort` that carries every later message. The
 * frame compiles the WebAssembly and adds it to each worker's `load` message.
 */
export type ToFrame =
  | { type: "init"; wasm: ArrayBuffer; worker: string }
  | { type: "spawn"; id: number }
  | { type: "post"; id: number; message: unknown }
  | { type: "terminate"; id: number };

/** `RULE_FRAME_PAGE` to background, on the port. */
export type FromFrame =
  | { type: "ready" }
  | { type: "failed"; error: string }
  | { type: "message"; id: number; data: unknown }
  | { type: "error"; id: number; error: string };

const anyRequest = v.custom<RuleFetchRequest>((value) => parseRuleFetchRequest(value) !== undefined);

/** Drops any other fields, so the background never reads limits from the sender. */
export function parseRuleFetch(value: unknown): RuleFetch | undefined {
  const parsed = v.safeParse(v.object({ type: v.literal("ruleFetch"), run: v.pipe(v.string(), v.maxLength(100)), request: anyRequest }), value);
  return parsed.success ? parsed.output : undefined;
}
