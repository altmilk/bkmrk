// Collections by kind; a collection inside another is a list of names, the top one first. Delete an entry to leave that kind alone.
const COLLECTIONS = { recipe: "Recipes", product: "Wishlist" };
// Tags by kind: "article" covers articles and papers, "video" covers videos and movies. A bookmark gets the tag of its most specific kind listed, so an entry for "paper" tags papers apart.
const TAGS = { article: "to-read", video: "to-watch" };

function pathOf(collection) {
  return Array.isArray(collection) ? collection : [collection];
}

function forKinds(table, kinds) {
  const kind = kinds.find((name) => Object.hasOwn(table, name));
  return kind === undefined ? null : table[kind];
}

export default (bookmark) => {
  const collection = forKinds(COLLECTIONS, bookmark.kinds);
  if (collection !== null) {
    const path = pathOf(collection);
    const filed = bookmark.collections.some((names) => names.length === path.length && names.every((name, i) => name.toLowerCase() === path[i].toLowerCase()));
    if (!filed) return { addCollections: [path] };
  }
  const tag = forKinds(TAGS, bookmark.kinds);
  if (tag !== null && !bookmark.tags.includes(tag)) return { addTags: [tag] };
};
