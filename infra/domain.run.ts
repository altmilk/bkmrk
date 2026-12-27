// One domain in the Cloudflare account: its zone, two zone settings, and its
// mail records. BKMRK_DOMAIN names it, and each domain has a stage of its own.
// A destroy leaves all of it in Cloudflare.
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { domainNamed } from "./domains.ts";

export default Alchemy.Stack(
  "bkmrk-domain",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const domain = yield* Config.String("BKMRK_DOMAIN");
    const records = domainNamed(domain);
    const zone = yield* Cloudflare.Zone.Zone("zone", { name: domain }).pipe(RemovalPolicy.retain());

    yield* Cloudflare.Zone.Setting("always-https", {
      zoneId: zone.zoneId,
      settingId: "always_use_https",
      value: "on",
    }).pipe(RemovalPolicy.retain());
    // Cloudflare's email obfuscation adds a script to pages that show an address.
    yield* Cloudflare.Zone.Setting("email-obfuscation", {
      zoneId: zone.zoneId,
      settingId: "email_obfuscation",
      value: "off",
    }).pipe(RemovalPolicy.retain());

    for (const { id, ...record } of records) {
      yield* Cloudflare.DNS.Record(id, {
        ...record,
        ...(record.type === "TXT" ? { content: `"${record.content}"` } : {}),
        zoneId: zone.zoneId,
        proxied: false,
      }).pipe(RemovalPolicy.retain());
    }

    return { domain, nameServers: zone.nameServers, status: zone.status };
  }),
);
