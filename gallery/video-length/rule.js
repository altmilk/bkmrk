// The tag for each length, shortest first: a video gets the first one it's shorter than, in minutes.
const LENGTHS = [
  [5, "under-5-min"],
  [20, "5-to-20-min"],
  [60, "20-to-60-min"],
  [Infinity, "over-1-hour"],
];

export default (bookmark) => {
  if (LENGTHS.some(([, tag]) => bookmark.tags.includes(tag))) return;
  const minutes = minutesOf(bookmark);
  // A live stream has no length, or a length of 0.
  if (!(minutes > 0)) return;
  const [, tag] = LENGTHS.find(([limit]) => minutes < limit);
  return { addTags: [tag] };
};

function minutesOf(bookmark) {
  if (bookmark.type === "video") return bookmark.details.duration / 60;
  if (bookmark.type === "movie") return bookmark.details.runtime;
}
