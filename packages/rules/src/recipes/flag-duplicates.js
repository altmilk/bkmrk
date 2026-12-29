// The tag for addresses that are often another copy of a page.
const TAG = "duplicate?";
// Host prefixes of mobile and AMP copies of a site, such as "m.wikipedia.org". A prefix counts only before a name of two labels or more, so "mobile.de" isn't a copy.
const COPY_HOSTS = ["m.", "mobile.", "amp."];
// Query parameters that come from ads and shared links, and don't change the page.
const TRACKING = ["fbclid", "gclid", "msclkid", "igshid", "mc_eid"];
// Parameters whose names start with one of these count too.
const PREFIXES = ["utm_"];

export default (bookmark) => {
  if (bookmark.tags.includes(TAG)) return;
  const copyHost = COPY_HOSTS.some((prefix) => bookmark.hostname.startsWith(prefix) && bookmark.hostname.slice(prefix.length).split(".").length >= 2);
  const ampPath = /(^|\/)amp\/?$/.test(bookmark.pathname) || bookmark.params.some(([name]) => name === "amp");
  const indexPage = /\/index\.(html?|php)$/.test(bookmark.pathname);
  const tracked = bookmark.params.some(([name]) => TRACKING.includes(name.toLowerCase()) || PREFIXES.some((prefix) => name.toLowerCase().startsWith(prefix)));
  if (copyHost || ampPath || indexPage || tracked) return { addTags: [TAG] };
};
