/**
 * The types of data in Mozilla's taxonomy that bkmrk sends, which the Firefox
 * manifest declares as optional.
 * https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/#taxonomy
 */
export type DataType = "bookmarksInfo" | "browsingActivity" | "personalCommunications" | "websiteContent";

/**
 * Check links sends a bookmark's address to that address's own site: an
 * address in the user's bookmarks, and often a page they visited.
 */
export const LINK_DATA: readonly DataType[] = ["bookmarksInfo", "browsingActivity"];

/**
 * A rule with network access can send all it reads of a bookmark: its address,
 * title, notes, tags, collections, and when it was saved, the page's text and
 * details, and saved social posts, which Mozilla counts as personal
 * communications.
 */
export const RULE_DATA: readonly DataType[] = ["bookmarksInfo", "browsingActivity", "personalCommunications", "websiteContent"];
