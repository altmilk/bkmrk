# Deploying bkmrk.app and bkmrk.dev

bkmrk.app (`apps/site`) and bkmrk.dev (`apps/docs`) are static sites, each
served by a Cloudflare Worker that holds only the site's files. bkmrk.pro,
bkmrk.email, and the `www` names redirect. `infra/` sets all of it up with
[Alchemy](https://alchemy.run); nothing is set in Cloudflare's dashboard.

## Settings

Both sites read `apps/site/src/config.ts`. `REPOSITORY` and `LICENSE` are set
in `packages/ui/src/sites.ts`, because the extension uses them too. A value
left `undefined` hides what depends on it.

| Value | Set it to | Turns on |
|---|---|---|
| `CHROME_WEB_STORE` | The Chrome Web Store listing's address | The Add to Chrome buttons |
| `FIREFOX_ADD_ONS` | The Firefox Add-ons listing's address | The Add to Firefox buttons |
| `REPOSITORY` | The public repository's web address, `https://github.com/altmilk/bkmrk` | Source links and the docs' Edit this page links |
| `LICENSE` | The license's name (`AGPL-3.0`) | The footer's license line |
| `SYNC_ISSUE` | The public issue that tracks sync | The link after the landing page's line about sync |
| `BRANCH` | The repository's default branch (`main`) | The branch that source and edit links open |

Rebuild and deploy both sites after changing a value.

## Setup

The domains are registered at Porkbun, and Cloudflare serves their DNS.

```sh
cd infra
npm ci
export ALCHEMY_PROFILE=<saved sign-in for the Cloudflare account>
```

`npx alchemy profile --help` shows how to save a sign-in. To use an API token
instead, leave `ALCHEMY_PROFILE` unset, set `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`, and give the token these permissions:

| Scope | Permission | For |
|---|---|---|
| The account | Workers Scripts: Edit | The two sites |
| All zones in the account | Zone: Edit, Zone Settings: Edit, DNS: Edit | The domains and their records |
| All zones in the account | Workers Routes: Edit, Single Redirect: Edit | The sites' addresses and the redirects |

Alchemy's state is in `~/.config/bkmrk/infra` (`BKMRK_INFRA_STATE` overrides
it). Keep it: it ties the code to what exists in Cloudflare.

## Domains

`infra/domains.ts` lists the domains and their mail records, and
`infra/domain.run.ts` creates one domain's zone, settings, and records. To add a
domain to the account or move it from another Cloudflare account:

1. Add the domain. The deploy prints its two nameservers.

   ```sh
   npm run domain -- plan bkmrk.pro
   npm run domain -- deploy bkmrk.pro
   ```

2. Compare the new zone's mail records with the ones in use. The check fails when
   a mail record differs, a nameserver doesn't serve the new zone, or the domain
   has DNSSEC on. It asks for the names mail commonly uses, since DNS can't list
   a zone's records, so add any other record the domain needs to
   `infra/domains.ts` first.

   ```sh
   npm run nameservers -- bkmrk.pro <nameserver> <nameserver>
   ```

3. Run the same command with `--switch`. When the check passes, it sets the
   nameservers at Porkbun, with the API key in
   `~/.config/porkbun/credentials.json`, and prints the ones it replaced.
   Porkbun answers only for a domain with API access on. To go back, run the
   command with the earlier nameservers and `--back`, which skips the comparison.
   Do that only within 7 days of the switch: Cloudflare then deletes the old
   zone, and the domain and its mail would stop.
4. Leave the domain in the other Cloudflare account until the new zone is
   active, which `npm run domain -- status bkmrk.pro` shows.

Both zones answer with the same mail records during a switch, so mail keeps
arriving. Send a test message each way after a switch of bkmrk.app.

## Sites

`infra/sites.run.ts` publishes both sites and sets up the redirects. It needs
all four domains active in the account. A deploy is public at once.
The privacy policy (`docs/store/privacy-policy.md`, served at
`https://bkmrk.app/privacy/`) needs its effective date first.

Both commands build the sites first.

```sh
cd infra
npm run sites -- plan
npm run sites -- deploy
```

Then check that `https://bkmrk.pro/anything` and `http://www.bkmrk.email/`
redirect to the same path on `https://bkmrk.app`.

The Workers keep no request logs. Email obfuscation is off in each zone, since it
adds a script to pages, and so is the setting that asks browsers to report failed
requests to Cloudflare. Leave Web Analytics, Zaraz, and Rocket Loader off too: the
sites load nothing from other servers.

Cloudflare adds its Web Analytics script to the pages of a new domain by itself,
and only for browsers. `public/_headers` stops it on every page a site serves.
Check after a deploy that this prints a 0 for each address, and no error:

```sh
for url in https://bkmrk.app/ https://bkmrk.app/_astro/missing.js https://bkmrk.dev/ https://bkmrk.dev/_astro/missing.js; do
  curl -sS -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36" -H "Accept: text/html" "$url" | grep -c cloudflareinsights
done
```
