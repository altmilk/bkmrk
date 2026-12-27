// Runs Alchemy with its state outside the repository.
//
//   node run.ts domain plan|deploy|status <domain>
//   node run.ts sites plan|deploy
//
// The sites build first. A deploy shows its plan and asks first; --yes answers for it.
// ALCHEMY_PROFILE names the saved Cloudflare sign-in, or CLOUDFLARE_API_TOKEN
// and CLOUDFLARE_ACCOUNT_ID give a token. BKMRK_INFRA_STATE
// overrides the state's directory, ~/.config/bkmrk/infra.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { domainNamed } from "./domains.ts";

const args = process.argv.slice(2);
const yes = args.includes("--yes");
const [program, action, domain, ...rest] = args.filter((arg) => arg !== "--yes");
if ((program !== "domain" && program !== "sites") || (action !== "plan" && action !== "deploy" && (action !== "status" || program !== "domain")) || rest.length > 0) {
  throw new Error("usage: node run.ts domain plan|deploy|status <domain>, or node run.ts sites plan|deploy");
}
if (program === "domain") domainNamed(domain ?? "");
else if (domain !== undefined) throw new Error("sites takes no domain");
// Alchemy picks between a profile and a token by itself, so with both, or half
// of a token's pair, it could sign in to another account.
const profile = Boolean(process.env.ALCHEMY_PROFILE);
const variables = Object.keys(process.env).filter((name) => /^(CLOUDFLARE|CF)_/.test(name));
const pair = Boolean(process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID);
if (profile ? variables.length > 0 : !pair) {
  throw new Error("Set either ALCHEMY_PROFILE and no CLOUDFLARE_ variable, or CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID");
}

// The sites deploy publishes the files of a build, so it makes a fresh one.
if (program === "sites") {
  const root = path.resolve(import.meta.dirname, "..");
  if (spawnSync("pnpm", ["build:sites"], { cwd: root, stdio: "inherit" }).status !== 0) throw new Error("pnpm build:sites failed");
}

const state = process.env.BKMRK_INFRA_STATE ?? path.join(homedir(), ".config/bkmrk/infra");
mkdirSync(state, { recursive: true, mode: 0o700 });
const { status } = spawnSync(
  path.join(import.meta.dirname, "node_modules/.bin/alchemy"),
  [action === "plan" ? "plan" : "deploy", path.join(import.meta.dirname, `${action === "status" ? "status" : program}.run.ts`), "--stage", domain?.replaceAll(".", "-") ?? "production", ...(action === "status" || (yes && action === "deploy") ? ["--yes"] : [])],
  {
    cwd: state,
    stdio: "inherit",
    env: { ...process.env, ...(profile ? {} : { CI: "true" }), ALCHEMY_TELEMETRY_DISABLED: "1", ...(domain === undefined ? {} : { BKMRK_DOMAIN: domain }) },
  },
);
process.exitCode = status ?? 1;
