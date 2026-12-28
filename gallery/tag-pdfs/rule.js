// The tag for PDF files.
const TAG = "pdf";
// Sites whose PDF addresses don't end in ".pdf", with how the path starts. A site covers its subdomains too.
const PDF_PATHS = { "arxiv.org": "/pdf/", "openreview.net": "/pdf" };

export default (bookmark) => {
  if (bookmark.tags.includes(TAG)) return;
  const host = bookmark.hostname;
  const site = Object.keys(PDF_PATHS).find((name) => host === name || host.endsWith("." + name));
  const byPath = site !== undefined && bookmark.pathname.startsWith(PDF_PATHS[site]);
  // A wiki's page about a file has an address that ends as the file's does.
  const byName = /\.pdf$/i.test(bookmark.pathname) && !bookmark.pathname.startsWith("/wiki/");
  if (byPath || byName) return { addTags: [TAG] };
};
