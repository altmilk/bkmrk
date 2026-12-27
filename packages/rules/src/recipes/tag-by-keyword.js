// The tag for each list of words. A word also matches longer words it starts: "recipe" matches "recipes". A phrase matches across line breaks and extra spaces.
const KEYWORDS = {
  recipe: ["recipe", "ingredients", "tablespoon"],
  travel: ["itinerary", "flight", "hotel"],
  howto: ["how to", "step by step", "tutorial"],
};
// Set to false to look at titles only, not notes and page text.
const SEARCH_PAGE_TEXT = true;

export default (bookmark) => {
  const text = SEARCH_PAGE_TEXT ? [bookmark.title, bookmark.notes, bookmark.text].join("\n") : bookmark.title;
  const tags = Object.keys(KEYWORDS).filter((tag) => !bookmark.tags.includes(tag.toLowerCase()) && KEYWORDS[tag].some((word) => startsWord(text, word)));
  if (tags.length > 0) return { addTags: tags };
};

// Whether `text` holds `word` at the start of a word, ignoring case; the spaces in `word` match any run of white space, line breaks included.
function startsWord(text, word) {
  const parts = word.trim().split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp("(?<![\\p{L}\\p{N}])" + parts.join("\\s+"), "iu").test(text);
}
