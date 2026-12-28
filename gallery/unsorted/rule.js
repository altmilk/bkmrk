// Days after saving that you have to sort a bookmark.
const DAYS = 14;
// The tag for bookmarks nobody has sorted. The rule takes it off once you sort or archive the bookmark.
const TAG = "unsorted";
// Set to false to count only collections, so that a bookmark with tags and no collection is unsorted too.
const TAGS_COUNT = true;

export default (bookmark) => {
  const tagged = bookmark.tags.includes(TAG);
  const otherTags = bookmark.tags.some((tag) => tag !== TAG);
  const sorted = bookmark.archived || bookmark.collections.length > 0 || (TAGS_COUNT && otherTags);
  if (sorted) return tagged ? { removeTags: [TAG] } : undefined;
  const age = Date.now() - bookmark.savedAt;
  if (!tagged && age > DAYS * 24 * 60 * 60 * 1000) return { addTags: [TAG] };
};
