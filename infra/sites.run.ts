// bkmrk.app and bkmrk.dev, each a Worker that serves the site's built files,
// and the redirects to them. A deploy puts both sites on their public addresses.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

const apps = path.resolve(import.meta.dirname, "../apps");

const SITES = [
  { id: "app", name: "bkmrk-app", domain: "bkmrk.app", directory: path.join(apps, "site/dist") },
  { id: "dev", name: "bkmrk-dev", domain: "bkmrk.dev", directory: path.join(apps, "docs/dist") },
];

const REDIRECTS = [
  { id: "app", zone: "bkmrk.app", from: ["www.bkmrk.app"], to: "bkmrk.app" },
  { id: "dev", zone: "bkmrk.dev", from: ["www.bkmrk.dev"], to: "bkmrk.dev" },
  { id: "pro", zone: "bkmrk.pro", from: ["bkmrk.pro", "www.bkmrk.pro"], to: "bkmrk.app" },
  { id: "email", zone: "bkmrk.email", from: ["bkmrk.email", "www.bkmrk.email"], to: "bkmrk.app" },
];

export default Alchemy.Stack(
  "bkmrk-sites",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const policy = path.join(apps, "site/dist/privacy/index.html");
    if (!existsSync(policy) || readFileSync(policy, "utf8").includes("[OWNER")) {
      return yield* Effect.die(new Error("Set the effective date in docs/store/privacy-policy.md first."));
    }

    for (const site of SITES) {
      for (const page of ["index.html", "404.html"]) {
        if (!existsSync(path.join(site.directory, page))) {
          return yield* Effect.die(new Error(`${site.directory} has no ${page}. Run pnpm build:sites first.`));
        }
      }
      yield* Cloudflare.Worker(`site-${site.id}`, {
        name: site.name,
        compatibility: { date: "2026-12-01" },
        assets: { directory: site.directory, notFoundHandling: "404-page" },
        workersDev: { enabled: false, previewsEnabled: false },
        // Off, so Cloudflare keeps no log line for each visitor's request.
        observability: { enabled: false },
        domain: site.domain,
      });
    }

    for (const { id, zone: name, from, to } of REDIRECTS) {
      const zone = Cloudflare.Zone.Zone.lookup({ name });
      // Off, because Cloudflare turns it on for a new domain: it asks browsers to
      // report failed requests to Cloudflare.
      yield* Cloudflare.Zone.Setting(`error-reports-${id}`, { zoneId: zone.zoneId, settingId: "nel", value: { enabled: false } });
      for (const host of from) {
        // A redirect runs only for a proxied name. The address is reserved for
        // documentation, and nothing answers there.
        yield* Cloudflare.DNS.Record(`redirect-${host}`, {
          zoneId: zone.zoneId,
          name: host,
          type: "A",
          content: "192.0.2.1",
          proxied: true,
        });
      }
      yield* Cloudflare.Ruleset.Ruleset(`redirect-${id}`, {
        zone,
        phase: "http_request_dynamic_redirect",
        rules: [
          {
            description: `Send ${from.join(" and ")} to ${to}`,
            expression: from.map((host) => `http.host eq "${host}"`).join(" or "),
            action: "redirect",
            actionParameters: {
              fromValue: {
                statusCode: 301,
                preserveQueryString: true,
                targetUrl: { expression: `concat("https://${to}", http.request.uri.path)` },
              },
            },
          },
        ],
      });
    }

    return { sites: SITES.map(({ domain }) => `https://${domain}`) };
  }),
);
