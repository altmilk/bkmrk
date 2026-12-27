import type { EngineReply, EngineRequest, FromWorker, HostOptions, ToWorker } from "./protocol.ts";

export interface WorkerLike {
  postMessage(message: ToWorker): void;
  addEventListener(type: "message", listener: (event: MessageEvent<FromWorker>) => void): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}

export class EngineError extends Error {
  constructor(
    message: string,
    readonly fatal: boolean,
  ) {
    super(message);
  }
}

/**
 * Sends requests to the engine's worker, which `start` starts on the first
 * request and again after the worker ends. The worker ends when its module
 * fails and when it asks to, once no request is in flight.
 */
export class EngineClient {
  readonly #start: () => WorkerLike;
  readonly #options: HostOptions;
  #worker: WorkerLike | undefined;
  #pending = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>();
  #nextId = 0;
  #restart = false;
  started = 0;

  constructor(start: () => WorkerLike, options: HostOptions) {
    this.#start = start;
    this.#options = options;
  }

  request<R extends EngineRequest>(request: R): Promise<EngineReply<R>> {
    const worker = this.#ensure();
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      worker.postMessage({ type: "request", id, request });
    });
  }

  #ensure(): WorkerLike {
    if (this.#worker !== undefined) return this.#worker;
    const worker = this.#start();
    this.started++;
    worker.addEventListener("message", (event) => this.#receive(worker, event.data));
    worker.addEventListener("error", (event) => {
      event.preventDefault();
      this.#end(worker, new EngineError(event.message || "the search worker failed", true));
    });
    worker.postMessage({ type: "init", options: this.#options });
    this.#worker = worker;
    return worker;
  }

  #receive(worker: WorkerLike, message: FromWorker): void {
    if (worker !== this.#worker) return;
    if (message.type === "restart") {
      this.#restart = true;
    } else {
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.ok) pending?.resolve(message.result);
      else pending?.reject(new EngineError(message.error, message.fatal));
      if (!message.ok && message.fatal) this.#end(worker, new EngineError(message.error, true));
    }
    if (this.#restart && this.#pending.size === 0) this.#end(worker);
  }

  #end(worker: WorkerLike, error = new EngineError("the search worker ended", true)): void {
    if (worker !== this.#worker) return;
    worker.terminate();
    this.#worker = undefined;
    this.#restart = false;
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
  }

  get running(): boolean {
    return this.#worker !== undefined;
  }

  terminate(): void {
    if (this.#worker !== undefined) this.#end(this.#worker);
  }
}
