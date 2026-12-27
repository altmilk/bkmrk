// The tag for each site. A site covers its subdomains too: "youtube.com" covers "www.youtube.com".
const SITES = {
  "github.com": "code",
  "stackoverflow.com": "code",
  "news.ycombinator.com": "news",
  "youtube.com": "video",
  "vimeo.com": "video",
};

export default (bookmark) => {
  const host = bookmark.hostname;
  const tags = Object.keys(SITES)
    .filter((site) => host === site || host.endsWith("." + site))
    .map((site) => SITES[site].toLowerCase())
    .filter((tag) => !bookmark.tags.includes(tag));
  if (tags.length > 0) return { addTags: tags };
};
