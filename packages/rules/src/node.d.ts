// The parts of Node's modules this package uses. It doesn't load Node's types, so the rest of it can't use Node's globals.

declare module "node:worker_threads" {
  export class Worker {
    constructor(url: URL, options?: { execArgv?: string[] });
    postMessage(message: unknown, transfer?: readonly Transferable[]): void;
    on(event: "message", listener: (data: unknown) => void): this;
    on(event: "error", listener: (error: Error) => void): this;
    on(event: "exit", listener: (code: number) => void): this;
    terminate(): Promise<number>;
  }
  export const parentPort: { postMessage(message: unknown): void; on(event: "message", listener: (data: unknown) => void): void } | null;
}

declare module "node:fs/promises" {
  export function readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  export function writeFile(path: URL, text: string): Promise<void>;
}

declare module "node:process" {
  export const env: Record<string, string | undefined>;
  export const argv: string[];
}

declare module "node:module" {
  export function createRequire(url: string): { resolve(id: string): string };
}
