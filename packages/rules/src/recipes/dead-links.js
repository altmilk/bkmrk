// The tag for pages that are gone. The rule takes it off again when the page answers.
const TAG = "dead-link";
// Statuses that mean the page is gone, for the rule's own requests.
const GONE = [404, 410];
// Sites that answer 404 to a visitor who isn't signed in, as they do for private pages. A site covers its subdomains too.
const SKIP_SITES = ["github.com", "githubusercontent.com", "gitlab.com", "bitbucket.org", "codeberg.org", "gitea.com"];

export default async (bookmark) => {
  const tagged = bookmark.tags.includes(TAG);
  // With Check links on, the checks' findings decide, and the rule sends nothing.
  if (bookmark.link !== null) {
    if (bookmark.link.status === "broken") return tagged ? undefined : { addTags: [TAG] };
    if ((bookmark.link.status === "ok" || bookmark.link.status === "moved") && tagged) return { removeTags: [TAG] };
    return;
  }
  const host = bookmark.hostname;
  if (SKIP_SITES.some((site) => host === site || host.endsWith("." + site))) return;
  let response;
  try {
    response = await fetch(bookmark.address, { method: "HEAD" });
    // A GET confirms a page that seems gone, and answers servers that refuse HEAD.
    if (!response.ok) response = await fetch(bookmark.address);
  } catch (error) {
    // Without Network access the rule has no fetch: show that error.
    if (error instanceof ReferenceError) throw error;
    // A redirect, a site that doesn't share its responses, or a failed connection: the rule can't tell which, so it changes nothing.
    console.log(error.message);
    return;
  }
  if (GONE.includes(response.status)) return tagged ? undefined : { addTags: [TAG] };
  if (response.ok && tagged) return { removeTags: [TAG] };
};
