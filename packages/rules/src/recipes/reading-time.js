// Words a minute you read.
const WORDS_PER_MINUTE = 230;
// Characters a minute you read in scripts written without spaces between words: Chinese, Japanese, Thai, Lao, Khmer, and Burmese.
const CHARACTERS_PER_MINUTE = 300;
// Each tag and the most minutes of reading it covers, shortest first.
const BUCKETS = { "5-min": 5, "10-min": 10, "20-min": 20, "30-min": 30 };
// The tag for pages longer than the last bucket.
const LONG_TAG = "long-read";

export default (bookmark) => {
  const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;
  const characters = (bookmark.text.match(unspaced) ?? []).length;
  const words = bookmark.text
    .replace(unspaced, " ")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  if (words === 0 && characters === 0) return;
  const minutes = words / WORDS_PER_MINUTE + characters / CHARACTERS_PER_MINUTE;
  const tag = Object.keys(BUCKETS).find((name) => minutes <= BUCKETS[name]) ?? LONG_TAG;
  const stale = [...Object.keys(BUCKETS), LONG_TAG].filter((name) => name !== tag && bookmark.tags.includes(name));
  const changes = {};
  if (!bookmark.tags.includes(tag)) changes.addTags = [tag];
  if (stale.length > 0) changes.removeTags = stale;
  return changes;
};
