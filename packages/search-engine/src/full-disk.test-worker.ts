// The search engine's worker with a disk that is full for one write: the
// worker's name is how many writes succeed first. It posts on the
// `BroadcastChannel` `full-disk` when the write fails.
import "./worker.ts";

const handle = FileSystemSyncAccessHandle.prototype;
const write = handle.write;
let left = Number(self.name);
handle.write = function (this: FileSystemSyncAccessHandle, ...args: Parameters<typeof write>) {
  if (left-- !== 0) return write.apply(this, args);
  new BroadcastChannel("full-disk").postMessage("failed");
  throw new DOMException("the disk is full", "QuotaExceededError");
};
