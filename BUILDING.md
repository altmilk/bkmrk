# Building bkmrk from source

Requirements: Node.js 24.12.0 and pnpm 12.21.0
(`npm install --global pnpm@12.21.0`).

From the directory that holds this file:

```sh
pnpm install --frozen-lockfile
pnpm build
```

`pnpm build` writes the Firefox add-on to `apps/extension/.output/firefox-mv3/`
and the Chrome extension to `apps/extension/.output/chrome-mv3/`. The files in
`firefox-mv3/` match the submitted package byte for byte.

## Third-party files

These are copied into the repository, each beside its license file:

- The fonts in `apps/extension/assets/fonts/`, unchanged from the npm packages
  `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`, and
  `@fontsource-variable/newsreader`.
- The icon drawings in `packages/ui/src/icons/icons.ts`, from `lucide-static`.

`THIRD-PARTY-LICENSES.txt` in each build holds their versions and licenses,
along with those of the bundled npm packages and the search engine's Rust
crates.

## The search engine's WebAssembly

The search engine is the Rust crate in `packages/search-engine/crate/`, built on
Tantivy 0.27.0. `pnpm build` doesn't compile it: it uses the compiled files in
`packages/search-engine/pkg/`. To check that those files match the crate,
install Rust 1.99.1 with rustup (<https://rustup.rs>) and
wasm-bindgen-cli 0.2.130, then verify:

```sh
cargo install wasm-bindgen-cli --version 0.2.130 --locked
pnpm verify:engine
```

`crate/rust-toolchain.toml` selects the Rust version and the
`wasm32-unknown-unknown` target.

Install wasm-bindgen-cli with cargo. The prebuilt binaries on its release page
write their commit into the module, so the result doesn't match `pkg/`.

`pnpm verify:engine` rebuilds the crate in a temporary directory and fails
unless every file matches `pkg/` byte for byte. The result doesn't depend on
where you build. `pnpm build:engine` writes a new build into `pkg/`.
