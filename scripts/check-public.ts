// Fails when a file of the public copy names a file `.gitattributes` leaves
// out of it (`export-ignore`) or a folder in someone's home directory.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
if (!existsSync(path.join(root, ".git"))) {
  console.log("No Git repository here, so no list of its files to check.");
  process.exit(0);
}

const left = readFileSync(path.join(root, ".gitattributes"), "utf8")
  .split("\n")
  .filter((line) => !line.startsWith("#") && line.includes("export-ignore"))
  .map((line) => {
    const file = /^\/(\S+) export-ignore$/.exec(line)?.[1];
    if (file === undefined) throw new Error(`.gitattributes: write "${line}" as "/<file> export-ignore"`);
    return file;
  });
if (left.length === 0) throw new Error(".gitattributes leaves no file out of the public copy");

// Scripts that check the left-out files only where they exist.
const HANDLES_ABSENCE = ["apps/extension/scripts/check-store.ts"];

const names = left.map((file) => path.basename(file).replaceAll(".", "\\."));
const patterns = [new RegExp(String.raw`(?<![\w.-])(?:${names.join("|")})(?!\w)`), /\/(?:home|Users)\/(?!user\b)[\w.-]+/];
const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0");

const problems: string[] = [];
for (const file of files) {
  if (file === "" || file === ".gitattributes" || left.includes(file) || HANDLES_ABSENCE.includes(file) || !existsSync(path.join(root, file))) continue;
  const text = readFileSync(path.join(root, file), "utf8");
  // A NUL marks a binary file.
  if (text.includes("\0")) continue;
  text.split("\n").forEach((line, index) => {
    for (const pattern of patterns) {
      const match = pattern.exec(line);
      if (match !== null) problems.push(`${file}:${index + 1} names ${match[0]}, which the public copy doesn't have`);
    }
  });
}

for (const problem of problems) console.error(problem);
process.exit(problems.length === 0 ? 0 : 1);
