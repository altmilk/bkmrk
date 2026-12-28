# bkmrk

Local-first bookmark manager browser extension with programmable rules, for
Chrome and Firefox.

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the packages and how each part
  behaves. Read the section for the part you change, and update it with the change.
- [docs/COMMANDS.md](docs/COMMANDS.md): every command and what it checks.
- [docs/RULE-API.md](docs/RULE-API.md): the contract rules are written against.
- [docs/PERMISSIONS.md](docs/PERMISSIONS.md): each browser permission and why.
- [BUILDING.md](BUILDING.md): the versions of Node.js, pnpm, and Rust.

## Commands

| Command | What it does |
|---|---|
| `pnpm install --frozen-lockfile` | Installs the packages |
| `pnpm build` | Builds the extension for Chrome and Firefox |
| `pnpm check` | Everything below except `check:sites`, and the package and build checks |
| `pnpm typecheck` | Types in every package except the two sites |
| `pnpm lint` | ESLint, stated versions, the public copy, and Mozilla's `web-ext lint` |
| `pnpm test` | Vitest in Node and in Chromium; `--project node` runs the fast part |
| `pnpm e2e` | Playwright with the built extension in Chromium, then `firefox:smoke` |
| `pnpm firefox:smoke` | The built extension in headless Firefox |
| `pnpm check:sites` | bkmrk.app and bkmrk.dev |

## Layout

| Path | What it holds |
|---|---|
| `packages/core` | Data model, operations, import and export; no browser APIs |
| `packages/rules` | Rule contract, QuickJS sandbox and its host, recipes; no extension APIs |
| `packages/storage` | Core's `Store` on IndexedDB |
| `packages/search-engine` | Search index: a Rust crate on Tantivy, built to WebAssembly |
| `packages/ui` | Manager interface, Svelte 5 |
| `apps/extension` | The WXT extension, its end-to-end tests, and benchmarks |
| `apps/site`, `apps/docs` | bkmrk.app and bkmrk.dev, static Astro sites |
| `gallery` | The rules bkmrk.dev's gallery adds to the recipes, one folder each (`gallery/README.md`) |
| `infra` | The domains and the sites in Cloudflare, set up with Alchemy; its own npm package |

## Conventions

- TypeScript everywhere, strict. Svelte 5 with runes.
- `packages/core` doesn't touch browser globals, and background code uses no DOM
  globals. The type checks enforce both.
- Every change to records goes through `applyChanges` or `mergeEntries`
  (`packages/core/src/apply.ts`), so it is logged; undo reads that log.
  The background makes every write, and pages send it messages.
- Losing data, or calling a working link broken, is worse than a late or missing
  result. When a check is unsure, change nothing and say so.
- Rule code runs only in the QuickJS sandbox, in a worker, with limits. The rule
  API is public: a change to it keeps existing rules working.
- No `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `{@html}`.
- Request the fewest permissions, and ask for an optional one when the user turns
  on the feature that needs it.
- Messages to the background hold plain values: send `$state.snapshot(...)`, since
  Firefox rejects Svelte's state proxies.
- Records hold no objects keyed by text a user or page wrote.
- `console.error` is for unexpected failures, and an end-to-end test fails on one.
- No id or class contains "share": ad blockers hide those elements.
- `apps/docs/pins.json` ties each hand-written page of bkmrk.dev to the text it
  restates. When a docs test names a page, check the page, then run
  `pnpm --filter @bkmrk/docs pin <page>`.

## Verification rule

Prove every behavior with something rerunnable against the real thing: the
built extension in a real browser, real IndexedDB, real files. Don't mock what
can run for real. Load the built extension and exercise each change before
calling it done. Anything that can't be verified is reported as unverified,
never as working.

## Test rule

Only checks that catch real breakage; no tests that assert trivia. Storage
tests run against real IndexedDB in a real browser (Vitest browser mode,
`*.browser.test.ts`, or the Playwright suite), never `fake-indexeddb` or mocks.

`pnpm check` stays within 3 GB of memory.
A Vitest browser test that takes more than about 500 MB in the browser goes in
a `*.heavy.browser.test.ts` file beside the file it belongs with, with a
comment at the top that says how much it takes. Chromium keeps the memory a
test file's pages took after the file ends, so the `browser` project's one
page grows with each large file it runs; each heavy file gets a fresh page
that closes when the file ends. An end-to-end test that takes more than about
600 MB more than others carries `{ tag: "@heavy" }`, so it runs alone. Heavy
tests still run in `pnpm test`, `pnpm e2e`, and CI. Free what a test holds
when it ends: remove the frames it loaded, unmount what it mounted, and revoke
its object addresses.

Tests don't assert wall-clock ceilings. Code that stops at a deadline takes a
clock, and its test drives it with `TestClock` (`packages/core/src/test-helpers.ts`)
and checks what the code did; a scale check compares times at four times the
size (`growth`, `preparedGrowth`); an end-to-end bound on how long a thread was
busy is stated at the unloaded speed and scaled by `slowdown`
(`apps/extension/e2e/yardstick.ts`); a wait on heavy work waits for the state
that ends it, with its own timeout and a comment.

## Git

Work on a branch and open a pull request; don't push to `main`. Before you open
one, run `pnpm check` and, when a site or a doc changed, `pnpm check:sites`.

## Writing rule

Applies to code comments, documentation, this file, commit messages, pull
request descriptions, and interface text.

- Write only the exact information a reader needs. A comment that restates the code gets deleted.
- Code, comments, and documentation describe the code as it is, never its
  history: no milestones, slices, checkpoints, or plans, and nothing described
  as temporary, recent, or changed. Commit messages and pull request
  descriptions are exempt from this point; they say what changed and why.
- Direct, active sentences with a clear subject: "doesn't name a token", not "no token was named".
- No filler, hedging, praise, marketing tone, or closing summary that repeats what was just said.
- US spelling and US phrasing.
