// Days after an event ends before it's archived. An event whose page gives no end counts from its start.
const DAYS = 3;
// The tag that marks an archived event. An event with it stays as it is, so one you take out of the archive isn't archived again.
const TAG = "past-event";

export default (bookmark) => {
  if (bookmark.type !== "event" || bookmark.tags.includes(TAG)) return;
  const { start, end, status } = bookmark.details;
  // The dates of an event that moved may be the old ones.
  if (status === "postponed" || status === "rescheduled") return;
  const over = timeOf(end ?? start) + DAYS * 24 * 60 * 60 * 1000;
  if (Date.now() > over) return { archived: true, addTags: [TAG] };
};

// The latest moment a date can mean: a day runs to its end, and a time without a UTC offset may be in any time zone.
function timeOf(text) {
  const HOUR = 60 * 60 * 1000;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return Date.parse(text + "T00:00Z") + 36 * HOUR;
  if (/(Z|[+-]\d{2}:\d{2})$/.test(text)) return Date.parse(text);
  return Date.parse(text + "Z") + 12 * HOUR;
}
