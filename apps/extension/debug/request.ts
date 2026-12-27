// `debug/build.ts` resolves every import of `lib/request.ts` here, so the
// debug popup can watch its own requests through `onReply`.
import { request as send } from "../lib/request.ts";
import type { Request, Result } from "../lib/protocol.ts";

export { BackgroundError, read, resend, type ReadRequest } from "../lib/request.ts";

type Listener = (message: Request, result: unknown) => void;

const listeners = new Set<Listener>();

export function onReply(listener: Listener): void {
  listeners.add(listener);
}

export async function request<R extends Request>(message: R): Promise<Result<R>> {
  const result = await send(message);
  for (const listener of listeners) {
    try {
      listener(message, result);
    } catch (error) {
      console.error("a debug reply listener failed:", error);
    }
  }
  return result;
}
