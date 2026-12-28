// What the tag starts with, before the year: "from-" makes "from-2017".
const PREFIX = "";

export default (bookmark) => {
  const year = yearOf(bookmark);
  if (year === undefined || year < 1600 || year > new Date().getFullYear() + 1) return;
  // A paper with a year keeps the one it has.
  const dated = bookmark.tags.some((tag) => tag.startsWith(PREFIX.toLowerCase()) && /^\d{4}$/.test(tag.slice(PREFIX.length)));
  if (!dated) return { addTags: [PREFIX + year] };
};

function yearOf(bookmark) {
  if (bookmark.type === "paper" && bookmark.details.date) return Number(bookmark.details.date.slice(0, 4));
  if (!/^(www\.|export\.)?arxiv\.org$/.test(bookmark.hostname)) return;
  // An arXiv id starts with the year and month the paper was sent in: 1706.03762, or hep-th/9711200 before April 2007.
  const id = /^\/(?:abs|pdf|html)\/(?:[a-z-]+(?:\.[A-Z]{2})?\/)?(\d{2})(0[1-9]|1[0-2])(?:\.\d{4,5}|\d{3})(?:v\d+)?(?:\.pdf)?$/.exec(bookmark.pathname);
  if (id === null) return;
  const year = Number(id[1]);
  return year >= 91 ? 1900 + year : 2000 + year;
}
