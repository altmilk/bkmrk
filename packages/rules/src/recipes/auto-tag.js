// The lowest score, from 0 to 1, a suggested tag needs. Raise it to get fewer, better tags.
const MIN_SCORE = 0.8;
// The most tags one run adds to a bookmark.
const MAX_TAGS = 1;

export default (bookmark) => {
  const tags = bookmark.suggestedTags
    .filter((suggestion) => suggestion.score >= MIN_SCORE && !bookmark.tags.includes(suggestion.tag))
    .slice(0, MAX_TAGS)
    .map((suggestion) => suggestion.tag);
  if (tags.length > 0) return { addTags: tags };
};
