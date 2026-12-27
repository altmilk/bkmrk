import type { RulePermission, Trigger } from "@bkmrk/core";
import archiveUnread from "./recipes/archive-unread.js?raw";
import autoTag from "./recipes/auto-tag.js?raw";
import deadLinks from "./recipes/dead-links.js?raw";
import fileByType from "./recipes/file-by-type.js?raw";
import fileIntoCollection from "./recipes/file-into-collection.js?raw";
import flagDuplicates from "./recipes/flag-duplicates.js?raw";
import githubRepos from "./recipes/github-repos.js?raw";
import readingTime from "./recipes/reading-time.js?raw";
import resurface from "./recipes/resurface.js?raw";
import stripTracking from "./recipes/strip-tracking.js?raw";
import tagByKeyword from "./recipes/tag-by-keyword.js?raw";
import tagBySite from "./recipes/tag-by-site.js?raw";

/** A rule that ships with the extension. Picking one stores an ordinary rule, disabled and without permissions, with no link back to the recipe. */
export interface Recipe {
  id: string;
  name: string;
  description: string;
  details?: string;
  trigger: Trigger;
  permissions: readonly RulePermission[];
  code: string;
}

const DAILY = 24 * 60;
const WEEKLY = 7 * DAILY;

export const RECIPES: readonly Recipe[] = [
  { id: "tag-by-site", name: "Tag by site", description: "Tags bookmarks by the site they're on.", trigger: { type: "save" }, permissions: [], code: tagBySite },
  {
    id: "tag-by-keyword",
    name: "Tag by keyword",
    description: "Tags bookmarks whose title, notes, or page text mention chosen words.",
    trigger: { type: "save" },
    permissions: [],
    code: tagByKeyword,
  },
  {
    id: "auto-tag",
    name: "Auto-tag from your library",
    description: "Adds the tags bkmrk suggests for a page from your own bookmarks, when it's sure of them.",
    details:
      "Suggestions are tags you already use: on bookmarks whose text is like the page's, on the same site, or named by the page itself. You need at least 5 tagged bookmarks before bkmrk suggests any. Tags the rule adds shape later suggestions, so check them now and then. If you take one off, Update from page doesn't add it back. Test, Apply, and Run rule read suggestions for up to 200 bookmarks. Over more, the rule changes nothing, and the run says why.",
    trigger: { type: "save" },
    permissions: [],
    code: autoTag,
  },
  {
    id: "file-into-collection",
    name: "File into a collection",
    description: "Files bookmarks from chosen sites into collections.",
    trigger: { type: "save" },
    permissions: [],
    code: fileIntoCollection,
  },
  {
    id: "file-by-type",
    name: "File by type",
    description: "Files recipes into Recipes and products into Wishlist, tags articles and papers “to-read”, and videos and movies “to-watch”.",
    details:
      "It matches a bookmark's `kinds`, so a paper counts as an article and a movie as a video. The type comes from the page's details, which bkmrk reads when you save the page from its tab or click Update from page. A link saved without its page open has no type, so the rule leaves it alone.",
    trigger: { type: "save" },
    permissions: [],
    code: fileByType,
  },
  {
    id: "strip-tracking",
    name: "Strip tracking parameters",
    description: "Removes tracking parameters such as utm_source from addresses.",
    details:
      "When another bookmark already has the cleaned address, bkmrk leaves this one as it is, and Test lists it as skipped.",
    trigger: { type: "save" },
    permissions: [],
    code: stripTracking,
  },
  {
    id: "flag-duplicates",
    name: "Flag likely duplicates",
    description: "Tags mobile, AMP, index-page, and tracking-link addresses “duplicate?”: they often repeat a page saved under its plain address.",
    details:
      "A rule sees one bookmark at a time, so it can't tell whether the plain address is saved too.",
    trigger: { type: "save" },
    permissions: [],
    code: flagDuplicates,
  },
  {
    id: "dead-links",
    name: "Flag dead links",
    description: "Tags pages that are gone “dead-link”: from Check links' findings when it's on, else by asking each page's server.",
    details:
      "With Check links on in Settings, the rule uses what the checks found and sends nothing. It tags broken links, takes the tag off links that answer or moved, and leaves the rest as they are. For a bookmark not checked yet, or with Check links off, the rule needs Network access and asks the page's server itself. A page counts as gone only when it answers 404 or 410. Requests carry no cookies, so a page that answers 404 to visitors who aren't signed in reads as gone; `SKIP_SITES` leaves out code hosts that do that. The rule can't tell a redirect, a site that is gone entirely, and a site that doesn't share its responses apart, so it logs the error and changes nothing. Each bookmark takes one or two requests of up to 10 s each, so test it on a collection before a whole library.",
    trigger: { type: "manual" },
    permissions: ["network"],
    code: deadLinks,
  },
  {
    id: "archive-unread",
    name: "Archive unread after 30 days",
    description: "Archives bookmarks saved over 30 days ago unless they're tagged “read”.",
    details:
      "bkmrk doesn't know which pages you opened, so tag the ones you've read “read”. The first run archives every other bookmark older than 30 days, in one change that Undo reverts. Archived bookmarks stay in the Archive view and in search.",
    trigger: { type: "schedule", everyMinutes: DAILY, view: { type: "all" } },
    permissions: [],
    code: archiveUnread,
  },
  {
    id: "reading-time",
    name: "Reading time",
    description: "Tags each page with its reading time from its saved text, from “5-min” to “long-read”.",
    details:
      "bkmrk saves up to 10,000 words of a page, so a longer page counts as 10,000. A bookmark without saved text gets no tag.",
    trigger: { type: "save" },
    permissions: [],
    code: readingTime,
  },
  {
    id: "github-repos",
    name: "Tag GitHub repositories",
    description: "Tags GitHub repository pages “github”, with the repository's name, and with the part, such as “issue”.",
    trigger: { type: "save" },
    permissions: [],
    code: githubRepos,
  },
  {
    id: "resurface",
    name: "Resurface something old",
    description: "Each week, tags a few bookmarks saved over 6 months ago “resurface”.",
    details:
      "The number of picks grows with your library: about one in 50 of the bookmarks old enough, or 20 a week from 1,000. Each week's run tags the new picks and takes the tag off the last ones.",
    trigger: { type: "schedule", everyMinutes: WEEKLY, view: { type: "all" } },
    permissions: [],
    code: resurface,
  },
];
