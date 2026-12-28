// The normal host for each mobile or AMP one. Add a site only when the same path works on both.
const HOSTS = {
  "m.youtube.com": "www.youtube.com",
  "m.imdb.com": "www.imdb.com",
  "m.twitch.tv": "www.twitch.tv",
  "m.soundcloud.com": "soundcloud.com",
  "m.xkcd.com": "xkcd.com",
  "mobile.twitter.com": "twitter.com",
};

export default (bookmark) => {
  const address = ampOriginal(bookmark) ?? normalAddress(bookmark);
  if (address !== undefined && address !== bookmark.address) return { address };
};

function normalAddress(bookmark) {
  // Wikimedia's mobile sites put an "m" after the language: en.m.wikipedia.org.
  const wiki = /^([a-z-]+)\.m\.(wikipedia|wiktionary|wikiquote|wikibooks|wikisource|wikinews|wikiversity|wikivoyage)\.org$/.exec(bookmark.hostname);
  const host = wiki !== null ? wiki[1] + "." + wiki[2] + ".org" : HOSTS[bookmark.hostname];
  if (host === undefined || bookmark.port !== "") return;
  return "https://" + host + bookmark.pathname + bookmark.search + bookmark.hash;
}

// The page behind Google's AMP viewer (google.com/amp/s/example.com/page) and AMP cache (example-com.cdn.ampproject.org/c/s/example.com/page).
function ampOriginal(bookmark) {
  const viewer = /^(www\.)?google\.[a-z.]+$/.test(bookmark.hostname) ? /^\/amp\/(s\/)?([^/]+)(\/.*)?$/ : undefined;
  const cache = bookmark.hostname.endsWith(".cdn.ampproject.org") ? /^\/[cv]\/(s\/)?([^/]+)(\/.*)?$/ : undefined;
  const match = (viewer ?? cache)?.exec(bookmark.pathname);
  if (!match || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(match[2])) return;
  // An encoded "?" is part of the page's query that Google wrote into the path, so the path isn't the page's own.
  if (/%3f/i.test(match[3] ?? "")) return;
  // The query may be the page's or Google's own. Only Google's can go.
  if (bookmark.params.some(([name]) => !/^(amp.*|usqp|aoh|csi|referrer|gsa)$/.test(name))) return;
  return (match[1] ? "https://" : "http://") + match[2] + (match[3] ?? "/");
}
