/**
 * Where `query`'s characters fall in `text`, in order, ignoring case and the
 * query's spaces, or `undefined` when they aren't all there. Positions count
 * code points.
 */
export function fuzzyMatch(query: string, text: string): number[] | undefined {
  const wanted = [...query.toLocaleLowerCase().replace(/\s+/g, "")];
  const chars = [...text.toLocaleLowerCase()];
  const found: number[] = [];
  let at = 0;
  for (const char of wanted) {
    const index = chars.indexOf(char, at);
    if (index < 0) return undefined;
    found.push(index);
    at = index + 1;
  }
  return found;
}

export function fuzzyScore(query: string, text: string): number | undefined {
  const found = fuzzyMatch(query, text);
  if (found === undefined) return undefined;
  const chars = [...text.toLocaleLowerCase()];
  let score = 0;
  let at = 0;
  let previous = -2;
  for (const index of found) {
    const start = index === 0 || /[\s/·.:,–-]/.test(chars[index - 1] as string);
    score += 1 + (index === previous + 1 ? 3 : 0) + (start ? 2 : 0) - Math.min(3, (index - at) * 0.1);
    previous = index;
    at = index + 1;
  }
  return score - chars.length * 0.01;
}
