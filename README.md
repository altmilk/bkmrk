# bkmrk

bkmrk is a bookmark manager for Chrome and Firefox. It saves pages with their
text, so you can search for any word you remember, and it runs rules you write
in JavaScript to tag, organize, and clean up your bookmarks.

Your library stays in your browser. There's no account and no server.

The docs are at <https://bkmrk.dev>.

## Build and load

You need the Node.js and pnpm versions in [BUILDING.md](BUILDING.md).

```sh
pnpm install --frozen-lockfile
pnpm build
```

- Chrome: open `chrome://extensions`, turn on Developer mode, choose Load
  unpacked, and pick `apps/extension/.output/chrome-mv3`.
- Firefox: run `pnpm firefox`. Or open
  `about:debugging#/runtime/this-firefox`, choose Load Temporary Add-on, and
  pick `apps/extension/.output/firefox-mv3/manifest.json`.

## Checks

```sh
pnpm check        # types, lint, tests, packages, and reproducible builds
pnpm check:sites  # both websites
```

The end-to-end tests need Playwright's Chromium
(`pnpm exec playwright install chromium`) and Firefox at `/usr/bin/firefox`, or
wherever `FIREFOX=` points. [Commands](docs/COMMANDS.md) describes each command.

## Reference

- [Architecture](docs/ARCHITECTURE.md)
- [Rule API](docs/RULE-API.md)
- [Recipes](docs/RECIPES.md)
- [Rule gallery](gallery/README.md), and how to submit a rule
- [Search syntax](docs/SEARCH-SYNTAX.md)
- [Import formats](docs/IMPORT-FORMATS.md)

## License

Copyright (C) 2026 Altmilk Labs LLC

bkmrk is free software under the GNU Affero General Public License, version 3
only (`AGPL-3.0-only`). See [LICENSE](LICENSE). Each build lists the licenses
of the third-party software it includes in `THIRD-PARTY-LICENSES.txt`.
