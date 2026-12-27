// Measures the importers and exporters in Node on generated libraries and
// prints one JSON object. Each step runs in its own process, so its peak
// memory (`maxRSS`) includes Node itself but no other step.
//
//   pnpm bench:import [--size 50000]
import { exportHtml, exportJson, parseImport, planImport, type Bookmark, type Collection, type FileFormat, type ParsedImport, type Rule } from "@bkmrk/core";
import { Replica } from "@bkmrk/core/test-helpers";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({ options: { size: { type: "string", default: "50000" }, step: { type: "string" } } });
const size = Number(args.size);

const STEPS = ["html", "raindrop-csv", "pinboard-json", "pocket-csv", "plan", "export-json", "export-html"] as const;
type Step = (typeof STEPS)[number];

function generated(i: number) {
  const words = ["river", "garden", "kernel", "recipe", "orbit", "ledger", "canvas", "harbor", "signal", "meadow"];
  const word = (n: number) => words[(i * 7 + n * 3) % words.length] as string;
  return {
    address: `https://site${i % 997}.example.com/page/${i}?ref=${(i * 31) % 101}`,
    title: `${word(1)} ${word(2)} & ${word(3)} #${i}`,
    tags: [word(4), `t${i % 300}`, ...(i % 2 === 0 ? [`group-${i % 17}`] : [])],
    folder: [`Area ${i % 10}`, `Topic ${i % 50}`, ...(i % 4 === 0 ? [`Detail ${i % 200}`] : [])],
    notes: i % 3 === 0 ? `Notes for ${i}, with "quotes" and a second line\nhere.` : "",
    seconds: 1_500_000_000 + i * 600,
  };
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const csvField = (text: string) => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

function file(format: FileFormat): string {
  const items = Array.from({ length: size }, (_, i) => generated(i));
  switch (format) {
    case "html": {
      const lines = ["<!DOCTYPE NETSCAPE-Bookmark-file-1>", "<TITLE>Bookmarks</TITLE>", "<H1>Bookmarks</H1>", "<DL><p>"];
      const byFolder = new Map<string, typeof items>();
      for (const item of items) byFolder.set(item.folder.join("\u0000"), [...(byFolder.get(item.folder.join("\u0000")) ?? []), item]);
      for (const [key, list] of byFolder) {
        const path = key.split("\u0000");
        for (const name of path) lines.push(`<DT><H3>${escape(name)}</H3>`, "<DL><p>");
        for (const item of list) {
          lines.push(`<DT><A HREF="${escape(item.address)}" ADD_DATE="${item.seconds}" TAGS="${escape(item.tags.join(","))}">${escape(item.title)}</A>`);
          if (item.notes !== "") lines.push(`<DD>${escape(item.notes)}`);
        }
        for (let depth = 0; depth < path.length; depth++) lines.push("</DL><p>");
      }
      lines.push("</DL><p>");
      return lines.join("\n");
    }
    case "raindrop-csv":
      return ["id,title,note,excerpt,url,folder,tags,created,cover,highlights,favorite"]
        .concat(items.map((item, i) => [i, item.title, item.notes, "", item.address, item.folder.join("/"), item.tags.join(", "), new Date(item.seconds * 1000).toISOString(), "", "", "false"].map((value) => csvField(String(value))).join(",")))
        .join("\n");
    case "pinboard-json":
      return JSON.stringify(
        items.map((item) => ({ href: item.address, description: item.title, extended: item.notes, meta: "", hash: "", time: new Date(item.seconds * 1000).toISOString(), shared: "no", toread: "no", tags: item.tags.join(" ") })),
      );
    case "pocket-csv":
      return ["title,url,time_added,tags,status"].concat(items.map((item, i) => [item.title, item.address, String(item.seconds), item.tags.join("|"), i % 5 === 0 ? "archive" : "unread"].map(csvField).join(","))).join("\n");
    default:
      throw new Error(`no generator for ${format}`);
  }
}

const gc = () => (globalThis as { gc?: () => void }).gc?.();
const heapMB = () => {
  gc();
  return Math.round(process.memoryUsage().heapUsed / 1e5) / 10;
};

async function imported(): Promise<{ replica: Replica; parsed: ParsedImport; planMs: number; applyMs: number }> {
  const parsed = parseImport(file("html"), "html");
  const replica = new Replica("aaaaaaaaaaaaaaaa" as never);
  let start = performance.now();
  const { changes } = await planImport(replica, parsed, { parent: null, newId: replica.newId, now: replica.time });
  const planMs = performance.now() - start;
  start = performance.now();
  await replica.apply(changes, { type: "user" }, undefined, "file");
  return { replica, parsed, planMs, applyMs: performance.now() - start };
}

const records = <T>(replica: Replica, kind: string) => [...replica.records.entries()].filter(([key]) => key.startsWith(`${kind}:`)).map(([, record]) => record as T);

async function run(step: Step): Promise<Record<string, number>> {
  if (step === "plan") {
    const before = heapMB();
    const { replica, parsed, planMs, applyMs } = await imported();
    return { bookmarks: records<Bookmark>(replica, "bookmark").length, items: parsed.items.length, planMs: Math.round(planMs), applyMs: Math.round(applyMs), retainedHeapMB: Math.round((heapMB() - before) * 10) / 10 };
  }
  if (step === "export-json" || step === "export-html") {
    const { replica } = await imported();
    const library = { bookmarks: records<Bookmark>(replica, "bookmark"), collections: records<Collection>(replica, "collection"), rules: records<Rule>(replica, "rule"), filters: [] };
    const start = performance.now();
    let length = 0;
    if (step === "export-json") for await (const chunk of exportJson(library, { now: Date.now() })) length += chunk.length;
    else for (const chunk of exportHtml(library)) length += chunk.length;
    return { ms: Math.round(performance.now() - start), lengthMB: Math.round(length / 1e5) / 10 };
  }
  const text = file(step);
  const before = heapMB();
  const start = performance.now();
  const parsed = parseImport(text, step);
  const ms = performance.now() - start;
  return { fileMB: Math.round(text.length / 1e5) / 10, items: parsed.items.length, ms: Math.round(ms), retainedHeapMB: Math.round((heapMB() - before) * 10) / 10 };
}

if (args.step !== undefined) {
  const result = await run(args.step as Step);
  console.log(JSON.stringify({ ...result, maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024) }));
} else {
  const results: Record<string, unknown> = { size, node: process.version };
  for (const step of STEPS) {
    const child = spawnSync(process.execPath, [...process.execArgv, process.argv[1] as string, "--size", String(size), "--step", step], { encoding: "utf8" });
    if (child.status !== 0) throw new Error(`${step} failed: ${child.stderr}`);
    results[step] = JSON.parse(child.stdout.trim().split("\n").at(-1) as string);
  }
  console.log(JSON.stringify(results, null, 2));
}
