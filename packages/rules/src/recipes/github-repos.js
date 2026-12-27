// The tag for every page of a GitHub repository.
const TAG = "github";
// Set to false to leave out the tag with the repository's name, such as "sveltejs/svelte".
const NAME_TAGS = true;
// Tags for parts of a repository, by the part of the address after the repository's name.
const PART_TAGS = { issues: "issue", pull: "pull-request", discussions: "discussion", releases: "release", wiki: "wiki" };
// GitHub's own top-level pages, whose addresses look like an account's.
const NOT_ACCOUNTS = [
  "about", "account", "accounts", "admin", "advisories", "api", "apps", "articles", "blog", "business", "careers",
  "codespaces", "collections", "community", "contact", "copilot", "customer-stories", "dashboard", "discussions",
  "downloads", "education", "enterprise", "enterprises", "events", "explore", "features", "git-guides", "github",
  "home", "issues", "join", "login", "logout", "marketplace", "mobile", "new", "notifications", "open-source", "orgs",
  "organizations", "partners", "premium-support", "pricing", "pulls", "readme", "repositories", "resources", "search",
  "security", "sessions", "settings", "signup", "site", "sitemap", "solutions", "sponsors", "stars", "status", "team",
  "teams", "topics", "trending", "trust", "users", "watching", "why-github",
];

export default (bookmark) => {
  if (bookmark.hostname !== "github.com" && bookmark.hostname !== "www.github.com") return;
  const [account, name, part] = bookmark.pathname.split("/").filter(Boolean);
  if (account === undefined || name === undefined || NOT_ACCOUNTS.includes(account.toLowerCase())) return;
  const repository = name.replace(/\.git$/i, "");
  // GitHub's naming rules: accounts of up to 39 letters, digits, and single inner hyphens; repositories of up to 100 letters, digits, ".", "-", and "_".
  if (!/^[a-z\d](?:-?[a-z\d]){0,38}$/i.test(account) || !/^[\w.-]{1,100}$/.test(repository) || repository === "." || repository === "..") return;
  const tags = [TAG];
  const named = (account + "/" + repository).toLowerCase();
  // A tag holds at most 100 characters.
  if (NAME_TAGS && named.length <= 100) tags.push(named);
  if (part !== undefined && Object.hasOwn(PART_TAGS, part)) tags.push(PART_TAGS[part]);
  const added = tags.filter((tag) => !bookmark.tags.includes(tag));
  if (added.length > 0) return { addTags: added };
};
