// The part of Node's modules that tests use to read fixtures. The package
// doesn't load Node's types, so the rest of it can't use Node's globals.

declare module "node:fs/promises" {
  export function readFile(path: URL, encoding: "utf8"): Promise<string>;
}

interface ImportMeta {
  readonly url: string;
}
