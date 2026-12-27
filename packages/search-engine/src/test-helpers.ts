/**
 * Waits until no worker holds a handle on the files in the OPFS directory
 * `name`: a terminated worker holds its handles for a moment, and a file with
 * an open handle refuses a writable.
 */
export async function released(name: string): Promise<void> {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
  const started = performance.now();
  for await (const [, entry] of dir.entries()) {
    if (entry.kind !== "file") continue;
    for (;;) {
      try {
        await (await (entry as FileSystemFileHandle).createWritable()).abort();
        break;
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "NoModificationAllowedError") || performance.now() - started > 10_000) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  }
}
