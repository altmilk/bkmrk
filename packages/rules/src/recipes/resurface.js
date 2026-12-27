// The tag that marks this week's picks; choose it in the sidebar to see them.
const TAG = "resurface";
// Only bookmarks saved at least this many days ago come back.
const MIN_AGE_DAYS = 180;
// About one in this many old bookmarks comes back each week.
const ONE_IN = 50;

export default (bookmark) => {
  const DAY = 24 * 60 * 60 * 1000;
  const old = Date.now() - bookmark.savedAt >= MIN_AGE_DAYS * DAY;
  // The same bookmarks come back all week, and others the next week.
  const week = Math.floor(Date.now() / (7 * DAY));
  const picked = old && hash(bookmark.id + ":" + week) % ONE_IN === 0;
  const tagged = bookmark.tags.includes(TAG);
  if (picked && !tagged) return { addTags: [TAG] };
  if (!picked && tagged) return { removeTags: [TAG] };
};

// A number from the text that changes when any character does (FNV-1a).
function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619) >>> 0;
  }
  return value;
}
