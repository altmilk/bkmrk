// Settings for bkmrk.app and bkmrk.dev. `apps/docs/astro.config.ts` reads this
// file too. A value left `undefined` hides everything that depends on it.

export const SITE_URL = "https://bkmrk.app";

// TODO: set to the Chrome Web Store listing's address once it is published.
export const CHROME_WEB_STORE: string | undefined = undefined;

// TODO: set to the Firefox Add-ons listing's address once it is published.
export const FIREFOX_ADD_ONS: string | undefined = undefined;

export { DOCS_URL, REPOSITORY } from "../../../packages/ui/src/sites.ts";

export { LICENSE } from "../../../packages/ui/src/sites.ts";

export const SYNC_ISSUE = "https://github.com/altmilk/bkmrk/issues/1";

export const BRANCH = "main";
