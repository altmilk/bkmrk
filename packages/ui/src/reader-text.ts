import { SNIPPET_CUT_LINE } from "./details.ts";

export interface ReaderBlock {
  text: string;
  code: boolean;
}

const SENTENCE_END = /[.!?:]["'”’)\]]*$/u;

const CODE_LINE = 100;

/**
 * Splits stored page text into paragraphs and code blocks. The stored form has a
 * blank line before and after each code block and no other blank line, but marks
 * nothing, so this judges each run of lines between blank lines. A run with
 * indentation, a tab, or two spaces in a row is code, and so is a run of two or
 * more lines next to code that doesn't read as prose. A single line stays prose,
 * since it may be a heading or a caption between two code blocks.
 */
export function readerBlocks(text: string, headings: ReadonlySet<string> = new Set()): ReaderBlock[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (!lines.includes("")) return lines.map((line) => ({ text: line, code: false }));
  const runs: [number, number][] = [];
  for (let i = 0; i < lines.length; ) {
    if (lines[i] === "") {
      i++;
      continue;
    }
    let end = i;
    while (end < lines.length && lines[end] !== "") end++;
    runs.push([i, end]);
    i = end;
  }
  const runLines = ([start, end]: [number, number]) => lines.slice(start, end);
  const code = runs.map((run) => runLines(run).some((line) => /^[ \t]|\t| {2}/.test(line)));
  const middle = (index: number) => index > 0 && index < runs.length - 1;
  const quiet = runs.map((run, index) => middle(index) && run[1] - run[0] > 1 && runLines(run).every((line) => line.length <= CODE_LINE && !SENTENCE_END.test(line) && !headings.has(line)));
  for (let changed = true; changed; ) {
    changed = false;
    for (let index = 0; index < runs.length; index++) {
      if (code[index] || !quiet[index] || !(code[index - 1] === true || code[index + 1] === true)) continue;
      code[index] = true;
      changed = true;
    }
  }
  const blocks: ReaderBlock[] = [];
  for (let index = 0; index < runs.length; index++) {
    const [start, end] = runs[index] as [number, number];
    if (!code[index]) {
      for (const line of lines.slice(start, end)) blocks.push({ text: line, code: false });
      continue;
    }
    let last = end;
    while (code[index + 1] === true) last = (runs[++index] as [number, number])[1];
    blocks.push({ text: lines.slice(start, last).join("\n"), code: true });
  }
  return blocks;
}

/** A piece without a name is text the listed files don't hold; `cut` marks the line that says the text was cut. */
export interface SnippetPiece {
  name?: string;
  language?: string | undefined;
  text: string;
  cut?: true;
}

export interface SnippetPieceFile {
  name: string;
  language?: string | undefined;
  textLines?: number | undefined;
}

/**
 * Splits a snippet's page text into its files by `textLines`: each file's name,
 * a blank line, its text, and a blank line. When a name isn't where the counts
 * put it, or a file has no count, the whole text is one piece without a name.
 */
export function snippetPieces(text: string, files: readonly SnippetPieceFile[]): SnippetPiece[] {
  const undivided = text === "" ? [] : [{ text }];
  let whole = text.replace(/\s+$/, "");
  const cut = whole === SNIPPET_CUT_LINE || whole.endsWith(`\n\n${SNIPPET_CUT_LINE}`);
  if (cut) whole = whole.slice(0, -SNIPPET_CUT_LINE.length).replace(/\n+$/, "");
  const lines = whole === "" ? [] : whole.split("\n");
  const pieces: SnippetPiece[] = [];
  let at = 0;
  for (const file of files) {
    if (at >= lines.length) break;
    const line = lines[at] as string;
    if (line !== file.name) {
      if (at === lines.length - 1 && file.name.startsWith(line)) {
        at = lines.length;
        break;
      }
      return undivided;
    }
    if (file.textLines === undefined) return undivided;
    at++;
    let own: string[] = [];
    if (file.textLines > 0 && at < lines.length) {
      if (lines[at] !== "") return undivided;
      own = lines.slice(at + 1, at + 1 + file.textLines);
      at += 1 + own.length;
    }
    pieces.push({ name: file.name, language: file.language, text: own.join("\n") });
    if (at < lines.length) {
      if (lines[at] !== "") return undivided;
      at++;
    }
  }
  if (at < lines.length) pieces.push({ text: lines.slice(at).join("\n") });
  if (cut) pieces.push({ text: SNIPPET_CUT_LINE, cut: true });
  return pieces;
}

export function markdownFile(piece: { name?: string | undefined; language?: string | undefined }): boolean {
  return piece.language?.toLowerCase() === "markdown" || /\.(?:md|markdown|mdown|mkd)$/i.test(piece.name ?? "");
}

export function snippetReaderBlocks(text: string, files: readonly SnippetPieceFile[]): ReaderBlock[] {
  return snippetPieces(text, files).flatMap((piece): ReaderBlock[] => {
    if (piece.name === undefined || markdownFile(piece)) return [...(piece.name === undefined ? [] : [{ text: piece.name, code: false }]), ...readerBlocks(piece.text)];
    return [{ text: piece.name, code: false }, ...(piece.text === "" ? [] : [{ text: piece.text, code: true }])];
  });
}
