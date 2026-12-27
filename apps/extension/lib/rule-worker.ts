// The worker where QuickJS runs rules, bundled as one classic script because
// the sandboxed pages start it from a blob with `importScripts`.
import { serveRuleWorker } from "@bkmrk/rules";

/**
 * The worker's ways to reach the network, storage, other workers, and other
 * contexts, removed before QuickJS loads so that code that escapes QuickJS
 * finds none of them. The opaque origin and the content security policy
 * already block these; this is a second layer.
 */
const REMOVED = [
  "fetch",
  "fetchLater",
  "XMLHttpRequest",
  "WebSocket",
  "WebSocketStream",
  "WebTransport",
  "EventSource",
  "importScripts",
  "Worker",
  "SharedWorker",
  "BroadcastChannel",
  "indexedDB",
  "caches",
  "navigator",
  "fonts",
  "FontFace",
  "Notification",
  "webkitRequestFileSystem",
  "webkitRequestFileSystemSync",
  "webkitResolveLocalFileSystemURL",
  "webkitResolveLocalFileSystemSyncURL",
];

interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
for (const name of REMOVED) {
  for (let object: object | null = scope; object !== null; object = Object.getPrototypeOf(object)) {
    if (Object.hasOwn(object, name)) Reflect.deleteProperty(object, name);
  }
  if (name in scope) throw new Error(`the rule worker can't remove ${name}`);
}
serveRuleWorker({ postMessage: (message) => scope.postMessage(message), listen: (listener) => scope.addEventListener("message", (event) => listener(event.data)) });
