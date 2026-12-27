// Settings for bkmrk.app and bkmrk.dev. `apps/docs/astro.config.ts` reads this
// file too. A value left `undefined` hides everything that depends on it.

export const SITE_URL = "https://bkmrk.app";

// TODO: set to the Chrome Web Store listing's address once it is published.
export const CHROME_WEB_STORE: string | undefined = undefined;

// TODO: set to the Firefox Add-ons listing's address once it is published.
export const FIREFOX_ADD_ONS: string | undefined = undefined;

export { DOCS_URL, REPOSITORY } from "../../../packages/ui/src/sites.ts";

export { LICENSE } from "../../../packages/ui/src/sites.ts";

// TODO: set to the public issue that tracks sync, once the repository exists.
export const SYNC_ISSUE: string | undefined = undefined;

export const BRANCH = "main";
