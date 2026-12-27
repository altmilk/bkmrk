// Runs a command in a network namespace with only a loopback interface, where
// Linux lets an unprivileged user make one, and as is elsewhere. Chromium fails
// waiting requests with ERR_NETWORK_CHANGED when an address on the machine
// changes, as when a Docker container starts; the namespace's never change.
import { spawnSync } from "node:child_process";

const command = process.argv.slice(2);
const isolate = process.platform === "linux" && spawnSync("unshare", ["-rn", "ip", "link", "set", "lo", "up"], { stdio: "ignore" }).status === 0;
const [file, ...args] = isolate ? ["unshare", "-rn", "sh", "-c", 'ip link set lo up && exec "$@"', "sh", ...command] : command;
const result = spawnSync(file as string, args, { stdio: "inherit" });
if (result.error) throw result.error;
if (result.signal) process.kill(process.pid, result.signal);
process.exit(result.status ?? 1);
