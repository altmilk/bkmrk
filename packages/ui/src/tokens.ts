import type { QueryPiece } from "./source.ts";

/** A filter the search field shows as a token. `key` is as typed, with a leading minus; `value` has no quotes. */
export interface Token {
  start: number;
  end: number;
  key: string;
  value: string;
  text: string;
}

/**
 * The filters at a query's start that show as tokens, and `rest`, where the
 * input's text starts, past the whitespace after the last token. Tokens render
 * the query's text and never change it.
 */
export interface Segments {
  tokens: Token[];
  rest: number;
}

const isSpace = (char: string | undefined) => char !== undefined && /\s/u.test(char);

/**
 * Whether piece `i` can show as a token: a complete filter outside any group,
 * with no `OR` beside it. Such a filter reads the same apart from the text
 * around it.
 */
function tokenizable(text: string, pieces: readonly QueryPiece[], i: number): boolean {
  const piece = pieces[i];
  if (piece?.type !== "item" || piece.node.type !== "term" || piece.depth !== 0 || piece.node.value === "" || piece.unclosed) return false;
  if (pieces[i - 1]?.type === "or" || pieces[i + 1]?.type === "or") return false;
  return piece.end === text.length || isSpace(text[piece.end]);
}

/**
 * Where the run of tokens at the start of `text` ends. With `caret`, a filter
 * counts only when it ends at or before `keep`, which holds the tokens already
 * shown, or when whitespace follows it before the caret, so the filter being
 * typed stays text.
 */
export function tokenEnd(text: string, pieces: readonly QueryPiece[], caret?: number, keep = 0): number {
  let end = 0;
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i] as QueryPiece;
    if (!tokenizable(text, pieces, i)) break;
    if (caret !== undefined && piece.end > keep && !(piece.end < caret && isSpace(text[piece.end]))) break;
    end = piece.end;
  }
  return end;
}

export function segment(text: string, pieces: readonly QueryPiece[], end: number): Segments {
  const tokens: Token[] = [];
  for (const piece of pieces) {
    if (piece.end > end || piece.type !== "item" || piece.node.type !== "term") break;
    const raw = text.slice(piece.start, piece.end);
    const key = raw.slice(0, (piece.valueStart ?? piece.end) - piece.start);
    tokens.push({ start: piece.start, end: piece.end, key, value: piece.node.value, text: raw });
  }
  let rest = tokens.at(-1)?.end ?? 0;
  while (isSpace(text[rest])) rest++;
  return { tokens, rest };
}

export function joinText(prefix: string, typed: string): string {
  if (typed === "" || prefix === "" || isSpace(prefix.at(-1)) || isSpace(typed[0])) return prefix + typed;
  return `${prefix} ${typed}`;
}

export function removeToken(text: string, { tokens, rest }: Segments, index: number): string {
  const token = tokens[index];
  if (token === undefined) return text;
  const next = tokens[index + 1];
  if (next !== undefined) return text.slice(0, token.start) + text.slice(next.start);
  if (rest < text.length) return text.slice(0, token.start) + text.slice(rest);
  return text.slice(0, index > 0 ? (tokens[index - 1] as Token).end : 0);
}
