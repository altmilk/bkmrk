// Builds the benchmark's Chrome extension, the production build, into
// .output/chrome-mv3-bench, so a benchmark never replaces the build the
// end-to-end tests and packages use. `bench.ts` runs it.
import path from "node:path";
import { build } from "wxt";

await build({ root: path.resolve(import.meta.dirname, ".."), browser: "chrome", outDirTemplate: "chrome-mv3-bench" });
