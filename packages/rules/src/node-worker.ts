import { parentPort } from "node:worker_threads";
import { serveRuleWorker } from "./worker.ts";

const port = parentPort;
if (port === null) throw new Error("node-worker.ts runs only as a worker thread");
serveRuleWorker({ postMessage: (message) => port.postMessage(message), listen: (listener) => port.on("message", listener) });
