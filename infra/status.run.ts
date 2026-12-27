// Prints the status of BKMRK_DOMAIN's zone. It creates nothing.
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "bkmrk-status",
  { providers: Cloudflare.providers(), state: Alchemy.inMemoryState() },
  Effect.gen(function* () {
    const zone = Cloudflare.Zone.Zone.lookup({ name: yield* Config.String("BKMRK_DOMAIN") });
    return { domain: zone.name, account: zone.accountName, status: zone.status, nameServers: zone.nameServers };
  }),
);
