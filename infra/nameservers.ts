// Compares a domain's mail records on its new nameservers with the ones in use,
// and with --switch then sets the new nameservers at Porkbun.
//
//   node nameservers.ts <domain> <nameserver> <nameserver> [--switch | --back]
//
// Any difference, or an answer that doesn't arrive, stops it before the switch.
// --back sets the nameservers without the comparison, to undo a switch. It works
// only while the old zone exists, which Cloudflare deletes 7 days after a move.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Resolver, resolve4, resolveNs } from "node:dns/promises";
import { homedir } from "node:os";
import path from "node:path";
import { domainNamed } from "./domains.ts";

const args = process.argv.slice(2);
const back = args.includes("--back");
const change = back || args.includes("--switch");
const [domain = "", ...next] = args.filter((arg) => arg !== "--switch" && arg !== "--back").map((arg) => arg.toLowerCase().replace(/\.$/, ""));
const records = domainNamed(domain);
if (back) {
  if (new Set(next).size < 2 || !next.every((host) => /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(host))) throw new Error("Name the nameservers the domain had before the switch");
} else if (next.length !== 2 || next[0] === next[1] || !next.every((host) => /^[a-z]+\.ns\.cloudflare\.com$/.test(host))) {
  throw new Error("Name the two nameservers that the domain's deploy printed");
}

const PROBES = [
  "@", "*", "www", "mail", "send", "autoconfig", "autodiscover", "_dmarc", "_mta-sts", "_smtp._tls",
  "fm1._domainkey", "fm2._domainkey", "fm3._domainkey", "mesmtp._domainkey", "resend._domainkey", "default._domainkey",
  "_imap._tcp", "_imaps._tcp", "_pop3._tcp", "_pop3s._tcp", "_submission._tcp", "_submissions._tcp", "_jmap._tcp",
  "_caldav._tcp", "_caldavs._tcp", "_carddav._tcp", "_carddavs._tcp",
];
const names = new Set([
  ...PROBES.map((name) => (name === "@" ? domain : `${name}.${domain}`)),
  ...records.map(({ name }) => name),
]);

/** Asks one nameserver; only "no such record" counts as an empty answer. */
async function read(server: string, zone: string[]): Promise<Map<string, string>> {
  const resolver = new Resolver({ timeout: 5000, tries: 3 });
  resolver.setServers(await resolve4(server));
  const ask = async <T>(question: () => Promise<T[]>, show: (answer: T) => string): Promise<string> => {
    try {
      return (await question()).map(show).sort().join(" | ");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENODATA" || code === "ENOTFOUND") return "";
      throw new Error(`${server} didn't answer: ${String(code)}`, { cause: error });
    }
  };
  // Cloudflare's nameservers answer for every zone it holds, so a nameserver
  // the new zone doesn't use would repeat the old zone's records.
  const own = await ask(() => resolver.resolveNs(domain), (host) => host.toLowerCase());
  if (own !== [...zone].sort().join(" | ")) throw new Error(`${server} serves ${domain} from a zone on ${own || "no nameservers"}, not on ${zone.join(" and ")}`);
  const found = new Map<string, string>();
  for (const name of names) {
    found.set(`${name} CNAME`, await ask(() => resolver.resolveCname(name), (host) => host.toLowerCase()));
    found.set(`${name} MX`, await ask(() => resolver.resolveMx(name), (mx) => `${mx.priority} ${mx.exchange.toLowerCase()}`));
    found.set(`${name} TXT`, await ask(() => resolver.resolveTxt(name), (parts) => parts.join("")));
    found.set(`${name} SRV`, await ask(() => resolver.resolveSrv(name), (srv) => `${srv.priority} ${srv.weight} ${srv.port} ${srv.name.toLowerCase()}`));
    found.set(`${name} CAA`, await ask(() => resolver.resolveCaa(name), (caa) => JSON.stringify(caa)));
  }
  return found;
}

const declared = new Map<string, string[]>();
for (const record of records) {
  const key = `${record.name} ${record.type}`;
  const value = record.type === "MX" ? `${record.priority} ${record.content}` : record.content;
  declared.set(key, [...(declared.get(key) ?? []), value].sort());
}

const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** Counts one problem when the registry has a DS record or the check for one fails. */
function dnssec(): number {
  const ds = execFileSync("dig", ["DS", domain, "@1.1.1.1"], { encoding: "utf8" });
  if (ds.includes("status: NOERROR") && !/\sIN\s+DS\s/.test(ds.replaceAll(/^;.*$/gm, ""))) return 0;
  console.error(`${domain} has a DS record, or the check for one failed. Turn DNSSEC off before the switch.`);
  return 1;
}

async function compare(): Promise<void> {
  const current = (await resolveNs(domain)).map((host) => host.toLowerCase());
  const live = await read(current[0] ?? "", current);
  let differences = 0;
  for (const server of next) {
    const answers = await read(server, next);
    for (const [key, value] of live) {
      const expected = declared.get(key)?.join(" | ") ?? "";
      const answer = answers.get(key) ?? "";
      if (value === answer && value === expected) continue;
      differences += 1;
      console.error(`${key}\n  in use:   ${value || "none"}\n  declared: ${expected || "none"}\n  ${server}: ${answer || "none"}`);
    }
  }

  differences += dnssec();

  if (differences > 0) {
    console.error(`${domain}: ${differences} differences. Nothing changed.`);
    process.exit(1);
  }
  console.log(`${domain}: ${records.length} mail records match on ${next.join(" and ")}. In use now: ${current.join(" and ")}.`);
}

if (!back) await compare();
else if (dnssec() > 0) process.exit(1);

if (change) {
  const keys = JSON.parse(readFileSync(path.join(homedir(), ".config/porkbun/credentials.json"), "utf8")) as { apikey: string; secretapikey: string };
  const porkbun = async (endpoint: string, body: object): Promise<{ ns?: string[] }> => {
    const response = await fetch(`https://api.porkbun.com/api/json/v3/domain/${endpoint}/${domain}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apikey: keys.apikey, secretapikey: keys.secretapikey, ...body }),
      signal: AbortSignal.timeout(30_000),
    });
    const reply = (await response.json()) as { status?: string; message?: string; ns?: string[] };
    if (!response.ok || reply.status !== "SUCCESS") throw new Error(`Porkbun refused ${endpoint}: ${reply.message ?? response.status}`);
    return reply;
  };
  const before = (await porkbun("getNs", {})).ns ?? [];
  console.log(`Porkbun has ${before.join(" and ")}. To go back, run this again with those two and --back.`);
  await porkbun("updateNs", { ns: next });
  const after = ((await porkbun("getNs", {})).ns ?? []).map((host) => host.toLowerCase());
  if (!sameSet(after, next)) throw new Error(`Porkbun now has ${after.join(" and ") || "no nameservers"}, not ${next.join(" and ")}`);
  console.log(`Porkbun now has ${after.join(" and ")}.`);
}
