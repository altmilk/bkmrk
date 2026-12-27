// Runs Mozilla's web-ext linter on the Firefox build and fails on any error,
// warning, or notice, with four exceptions:
// - Svelte's runtime sets innerHTML in one helper (`set_inner_html`). ESLint
//   bans innerHTML and {@html} in our own source.
// - Mozilla Readability sets innerHTML twice (`_grabArticle` and
//   `_unwrapNoscriptImages`). Both run on a clone of the document without a
//   browsing context, so the HTML runs no script and loads nothing, and both
//   copy HTML the same document already held.
// - Firefox for Android 140 predates `data_collection_permissions`. The add-on
//   isn't listed for Android, but the linter checks Android's releases anyway.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

interface LintMessage {
  code: string;
  message: string;
  description?: string;
  file?: string;
  line?: number;
  column?: number;
}

interface LintReport {
  errors: LintMessage[];
  warnings: LintMessage[];
  notices: LintMessage[];
}

const sourceDir = path.resolve(import.meta.dirname, "../.output/firefox-mv3");
const svelteSetInnerHtml = /function [\w$]+\(([\w$]+),([\w$]+)\)\{\1\.innerHTML=\2\}$/;
// What follows the assigned element's name, from the column web-ext reports.
const readabilityInnerHtml = [/^\.innerHTML=[\w$]+,this\._attempts\.push\(/, /^\.innerHTML=[\w$]+\.innerHTML;/];

function flaggedLine(message: LintMessage): string | undefined {
  if (message.code !== "UNSAFE_VAR_ASSIGNMENT" || !message.file) return undefined;
  if (message.line === undefined || message.column === undefined) return undefined;
  return readFileSync(path.join(sourceDir, message.file), "utf8").split("\n")[message.line - 1] ?? "";
}

function isReadabilityInnerHtml(message: LintMessage): boolean {
  const line = flaggedLine(message);
  if (line === undefined || message.file !== "capture.js") return false;
  const rest = line.slice(message.column);
  return /[\w$]$/.test(line.slice(0, message.column)) && readabilityInnerHtml.some((pattern) => pattern.test(rest));
}

function isSvelteSetInnerHtml(message: LintMessage): boolean {
  const line = flaggedLine(message);
  if (line === undefined || message.column === undefined) return false;
  // web-ext reports the column where the assignment starts; the helper's
  // closing brace ends the statement.
  const end = line.indexOf("}", message.column);
  if (end === -1) return false;
  const start = line.lastIndexOf("function ", message.column);
  return svelteSetInnerHtml.test(line.slice(start, end + 1));
}

function isAndroidDataCollection(message: LintMessage): boolean {
  return (
    message.code === "KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION" &&
    message.file === "manifest.json" &&
    (message.description ?? "").includes('"browser_specific_settings.gecko.data_collection_permissions"')
  );
}

let output: string;
try {
  output = execFileSync("web-ext", ["lint", "--source-dir", sourceDir, "--output", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
} catch (error) {
  // web-ext exits non-zero when it finds errors but still prints the report.
  output = (error as { stdout?: string }).stdout ?? "";
  if (!output) throw error;
}

const report = JSON.parse(output) as LintReport;
const problems = [...report.errors, ...report.warnings, ...report.notices].filter(
  (message) => !isSvelteSetInnerHtml(message) && !isReadabilityInnerHtml(message) && !isAndroidDataCollection(message),
);

for (const message of problems) {
  const where = message.file ? ` ${message.file}:${message.line ?? "?"}:${message.column ?? "?"}` : "";
  console.error(`${message.code}${where}\n  ${message.message}`);
}

console.log(
  `web-ext lint: ${report.errors.length} errors, ${report.warnings.length} warnings, ` +
    `${report.notices.length} notices; ${problems.length} not allowed`,
);
process.exit(problems.length === 0 ? 0 : 1);
