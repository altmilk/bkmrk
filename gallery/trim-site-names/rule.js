// Site names to take off a title besides the ones the rule works out from the address and the page's details. A site covers its subdomains too.
const SITE_NAMES = {
  "news.ycombinator.com": "Hacker News",
  "nytimes.com": "The New York Times",
  "developer.mozilla.org": "MDN",
};
// Titles that say too little without the site's name.
const KEEP_AFTER = ["home", "home page", "homepage", "welcome", "index", "about", "about us", "blog", "news", "docs", "documentation", "login", "log in", "sign in", "contact", "search", "untitled"];

export default (bookmark) => {
  // A site's front page is named after the site.
  if (bookmark.pathname === "/" && bookmark.search === "") return;
  const names = siteNames(bookmark);
  let title = bookmark.title;
  for (;;) {
    // The last part after a separator with a space on each side, as in "Dune - Wikipedia".
    const match = /^(.*\S)\s+[-|–—·•:»]\s+(\S.*)$/u.exec(title);
    if (match === null || !names.has(plain(match[2]))) break;
    title = match[1];
  }
  const rest = title.trim().toLowerCase();
  if (title === bookmark.title || KEEP_AFTER.includes(rest) || names.has(plain(rest))) return;
  return { title };
};

function siteNames(bookmark) {
  const host = bookmark.hostname.replace(/^www\./, "");
  const labels = host.split(".");
  const names = [host, ...labels.slice(0, -1).filter((label) => label.length >= 3)];
  for (const site of Object.keys(SITE_NAMES)) {
    if (host === site || host.endsWith("." + site)) names.push(SITE_NAMES[site]);
  }
  if (bookmark.type === "article" && bookmark.details.publisher) names.push(bookmark.details.publisher);
  return new Set(names.map(plain).filter((name) => name !== ""));
}

// The letters and digits of a name, without a leading "the": "The Guardian" and "theguardian" read the same.
function plain(name) {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").replace(/^the(?=.{3})/, "");
}
