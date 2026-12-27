// The collection for each site. A collection inside another is a list of names, the top one first. A site covers its subdomains too.
const COLLECTIONS = {
  "docs.python.org": ["Reference", "Python"],
  "developer.mozilla.org": ["Reference", "Web"],
  "youtube.com": "Watch later",
};
// Set to false to also file bookmarks that are already in a collection.
const ONLY_UNFILED = true;

export default (bookmark) => {
  if (ONLY_UNFILED && bookmark.collections.length > 0) return;
  const host = bookmark.hostname;
  const site = Object.keys(COLLECTIONS).find((site) => host === site || host.endsWith("." + site));
  if (site === undefined) return;
  const path = Array.isArray(COLLECTIONS[site]) ? COLLECTIONS[site] : [COLLECTIONS[site]];
  const filed = bookmark.collections.some((names) => names.length === path.length && names.every((name, i) => name.toLowerCase() === path[i].toLowerCase()));
  if (!filed) return { collection: path };
};
