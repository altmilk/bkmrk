// Runs the debug capture collector (`scripts/debug/collector.ts`):
//
//   pnpm debug:collect [--dir <path>] [--port 4830] [--host 127.0.0.1]
//
// The directory must be outside the repository.
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { startCollector } from "./debug/collector.ts";

const repository = path.resolve(import.meta.dirname, "..");

const { values } = parseArgs({
  options: {
    dir: { type: "string", default: path.join(os.homedir(), "code", "bkmrk-captures") },
    port: { type: "string", default: "4830" },
    host: { type: "string", default: "127.0.0.1" },
  },
});

const dir = path.resolve(values.dir);
if (dir === repository || dir.startsWith(repository + path.sep)) {
  console.error(`${dir} is inside the repository; give a --dir outside ${repository}`);
  process.exit(1);
}
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  console.error(`--port takes a port number, not ${values.port}`);
  process.exit(1);
}

const collector = await startCollector({ dir, host: values.host, port });
console.log(`collecting at ${collector.url} into ${dir}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void collector.close().then(() => process.exit(0)));
