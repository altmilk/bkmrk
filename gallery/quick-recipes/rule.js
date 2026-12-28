// The most minutes a quick recipe takes, preparation and cooking together.
const MINUTES = 30;
// The tag for quick recipes.
const TAG = "quick";

export default (bookmark) => {
  if (bookmark.type !== "recipe" || bookmark.tags.includes(TAG)) return;
  const { prep, cook, total } = bookmark.details;
  // Without a total, only both parts together say how long the recipe takes. A total in words has no minutes, and the rule can't tell.
  const minutes = total === undefined ? prep?.minutes + cook?.minutes : total.minutes;
  if (minutes > 0 && minutes <= MINUTES) return { addTags: [TAG] };
};
