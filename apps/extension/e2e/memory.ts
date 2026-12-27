import type { Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";

const commandLine = (pid: string) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8");
  } catch {
    return "";
  }
};

/** In Chrome, one renderer process holds the service worker, the offscreen document, the extension's pages, and their workers. */
function extensionProcesses(userDataDir: string): number[] {
  return readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .filter((pid) => {
      // Chrome rewrites a renderer's command line as one string with spaces between the arguments.
      const args = new Set(commandLine(pid).split(/[\0 ]/));
      return args.has(`--user-data-dir=${userDataDir}`) && args.has("--extension-process");
    })
    .map(Number);
}

function privateMemory(pid: number): number {
  let total = 0;
  try {
    for (const line of readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").split("\n")) {
      const match = /^(Private_Clean|Private_Dirty|Swap):\s+(\d+) kB/.exec(line);
      if (match) total += Number(match[2]) * 1024;
    }
  } catch {
    // The process exited.
  }
  return total;
}

export interface MemoryPeaks {
  extension: number;
  /** The highest JavaScript heap `page` used, in bytes; Chrome reports one heap for the page and the extension's other documents on its thread. */
  page?: number;
  samples: number;
}

export async function sampleMemory(userDataDir: string, page?: Page): Promise<{ stop(): Promise<MemoryPeaks> }> {
  const cdp = page === undefined ? undefined : await page.context().newCDPSession(page);
  const peaks: MemoryPeaks = { extension: 0, samples: 0, ...(page !== undefined && { page: 0 }) };
  let pending = Promise.resolve();
  const sample = async () => {
    const extension = extensionProcesses(userDataDir).reduce((sum, pid) => sum + privateMemory(pid), 0);
    peaks.extension = Math.max(peaks.extension, extension);
    if (cdp !== undefined) {
      const usage = (await cdp.send("Runtime.getHeapUsage").catch(() => undefined)) as { usedSize: number } | undefined;
      if (usage !== undefined) peaks.page = Math.max(peaks.page ?? 0, usage.usedSize);
    }
    peaks.samples++;
  };
  const timer = setInterval(() => {
    pending = pending.then(sample);
  }, 200);
  await sample();
  return {
    async stop() {
      clearInterval(timer);
      await pending;
      await sample();
      await cdp?.detach().catch(() => {});
      return peaks;
    },
  };
}
