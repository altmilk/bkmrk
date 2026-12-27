import { describe, expect, test } from "vitest";
import { capPageText, countWords, leadText, MAX_BLANK_LINES, MAX_INDENT, MAX_TEXT_LENGTH, storedLength, MAX_TEXT_WORDS, normalizePageText, pageTextOf, preparePageText, truncatePageText, detailsPageText, snippetPageText, SNIPPET_CUT_LINE, PAPER_TEXT_WORDS, VIDEO_TEXT_WORDS, wellFormed } from "./page-text.ts";

describe("normalizePageText", () => {
  test("collapses whitespace within lines and keeps one line break between lines", () => {
    expect(normalizePageText("  Title \t here\r\n\r\n\n   First\u00a0 line \u2028Second\rThird  \n ")).toBe("Title here\nFirst line\nSecond\nThird");
  });

  test("keeps every character other than whitespace", () => {
    const text = "Ünïcödé — “quotes”, 数字 123, emoji 🦊, symbols <&>";
    expect(normalizePageText(text)).toBe(text);
  });
});

describe("wellFormed", () => {
  test("replaces unpaired surrogates and keeps pairs", () => {
    expect(wellFormed("a\uD83Db \uDC00c 🦊 \uD83D")).toBe("a\uFFFDb \uFFFDc 🦊 \uFFFD");
  });
});

describe("truncatePageText", () => {
  test("cuts at the end of the last word that fits the word cap", () => {
    expect(truncatePageText("one two\nthree four", 3)).toBe("one two\nthree");
    expect(truncatePageText("one two", 3)).toBe("one two");
  });

  test("cuts at the end of the last word that fits the length cap", () => {
    expect(truncatePageText("alpha beta gamma", 100, 12)).toBe("alpha beta");
    expect(truncatePageText("alpha beta gamma", 100, 10)).toBe("alpha beta");
  });

  test("cuts a first word longer than the length cap at the cap, outside a surrogate pair", () => {
    expect(truncatePageText("abcdefgh ij", 100, 4)).toBe("abcd");
    expect(truncatePageText("ab🦊cd", 100, 3)).toBe("ab");
  });

  test("keeps the defaults' caps on long text", () => {
    const words = Array.from({ length: MAX_TEXT_WORDS + 50 }, (_, i) => `w${i}`).join(" ");
    const kept = truncatePageText(words);
    expect(countWords(kept)).toBe(MAX_TEXT_WORDS);
    expect(kept.endsWith(` w${MAX_TEXT_WORDS - 1}`)).toBe(true);
    const long = Array.from({ length: 5_000 }, () => "abcdefghijklmnopqrstuvwxyz").join(" ");
    const cut = truncatePageText(long);
    expect(cut.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(cut.endsWith("xyz")).toBe(true);
  });
});

test("preparePageText makes text well-formed, normalizes it, and truncates it", () => {
  expect(preparePageText("  a\uD800  b \n\n c ")).toBe("a\uFFFD b\nc");
  expect(countWords(preparePageText(`${"word ".repeat(MAX_TEXT_WORDS + 1)}`))).toBe(MAX_TEXT_WORDS);
});

describe("pageTextOf", () => {
  test("keeps each block's lines, tabs, inner spacing, and blank lines, between blank lines, and normalizes the text around it", () => {
    const runs = ["  Install  the\tclient:\n", { pre: "\n\nimport kettle\n\n\ndef ring():\n\tif ok:   # two\n\t\tring()  \n\n" }, "  Then\n\n\n call  it. "];
    expect(pageTextOf(runs)).toBe("Install the client:\n\nimport kettle\n\n\ndef ring():\n\tif ok:   # two\n\t\tring()\n\nThen\ncall it.");
  });

  test("puts one blank line between two blocks and none at the text's start or end", () => {
    expect(pageTextOf([{ pre: "a()" }, { pre: "  b()" }])).toBe("a()\n\n  b()");
    expect(pageTextOf([{ pre: " \n \t\n" }, "Words."])).toBe("Words.");
  });

  test("turns whitespace other than spaces and tabs into a space each, and adds no marker", () => {
    expect(pageTextOf([{ pre: "\u00A0\u00A0x\u3000=\v1\r\ny\u2028z" }])).toBe("  x = 1\ny\nz");
    expect(pageTextOf(["a", { pre: "b" }, "c"])).toMatch(/^[a-c\n]+$/);
  });

  test("joins stored text as it is, after a blank line when it holds a block, and preparing the result with stored changes nothing", () => {
    const stored = pageTextOf(["Intro.", { pre: "x  = 1\n\n\ty = 2" }, "Outro."]);
    expect(pageTextOf(["Lead.", { stored }])).toBe(`Lead.\n\n${stored}`);
    expect(preparePageText(stored, true)).toBe(stored);
    expect(preparePageText(preparePageText(stored, true), true)).toBe(stored);
    expect(pageTextOf(["Lead.", { stored: "Plain words.\nMore words." }, "Tail."])).toBe("Lead.\nPlain words.\nMore words.\nTail.");
  });

  test("a description before stored text that starts with a block stays out of the block (leadText)", () => {
    const stored = pageTextOf([{ pre: "  code()" }, "After the code we explain things."]);
    expect(leadText("A short description of the event.", stored)).toBe("A short description of the event.\n\n  code()\n\nAfter the code we explain things.");
  });

  test("bounds a block's whitespace: runs of spaces and tabs, blank lines, and trailing whitespace", () => {
    expect(pageTextOf([{ pre: `${" ".repeat(60_000)}x\ny` }])).toBe(`${" ".repeat(MAX_INDENT)}x\ny`);
    expect(pageTextOf([{ pre: `${"\t".repeat(10_000)}x` }])).toBe(`${"\t".repeat(MAX_INDENT)}x`);
    expect(pageTextOf([{ pre: `a${" ".repeat(500)}b\t \t` }])).toBe(`a${" ".repeat(MAX_INDENT)}b`);
    expect(pageTextOf([{ pre: `a${"\n".repeat(60_000)}b` }])).toBe(`a${"\n".repeat(MAX_BLANK_LINES + 1)}b`);
    expect(pageTextOf([{ pre: "a\n \n\t\nb" }])).toBe("a\n\n\nb");
    expect(pageTextOf([{ pre: "a  \n  b\t\n" }])).toBe("a\n  b");
  });

  test("strips a line's trailing spaces in time linear in its length", () => {
    // Core's types hold no `performance`; the test runs in Node, which has it.
    const { performance } = globalThis as unknown as { performance: { now(): number } };
    const took = (size: number) => {
      const line = { pre: `${" ".repeat(size)}x${" ".repeat(size)}` };
      let best = Infinity;
      for (let run = 0; run < 3; run++) {
        const start = performance.now();
        pageTextOf([line]);
        best = Math.min(best, performance.now() - start);
      }
      return best;
    };
    took(1_000);
    // Ten times the line takes about ten times as long when the work is linear, and a hundred times when it's quadratic.
    expect(took(400_000) / Math.max(took(40_000), 0.5)).toBeLessThan(40);
  });

  test("counts each run of whitespace as one code unit against the length cap, so indentation costs no words", () => {
    const indented = Array.from({ length: 6_000 }, (_, i) => `${" ".repeat(2 * (i % 30))}"k${i}": ${i},`).join("\n");
    const collapsed = indented.replace(/\s+/g, " ").trim();
    expect(countWords(pageTextOf([{ pre: indented }]))).toBe(countWords(capPageText(collapsed)));
    expect(countWords(pageTextOf([{ pre: indented }]))).toBe(10_000);
    expect(storedLength("a  b\n\n\tc")).toBe(5);
    expect(capPageText("ab     cd ef", 100, 5)).toBe("ab     cd");
    expect(capPageText("   abcdef", 100, 4)).toBe("   abc");
  });

  test("makes the text well-formed and cuts it at the page text's caps, inside a block too", () => {
    expect(pageTextOf([{ pre: "a\uD800b" }])).toBe("a\uFFFDb");
    const block = Array.from({ length: MAX_TEXT_WORDS + 10 }, (_, i) => `    w${i}`).join("\n");
    const kept = pageTextOf(["Intro.", { pre: block }]);
    expect(countWords(kept)).toBe(MAX_TEXT_WORDS);
    expect(kept.startsWith("Intro.\n\n    w0\n    w1")).toBe(true);
  });
});

describe("snippetPageText", () => {
  test("joins each file's name and its text as pageTextOf does, and counts each file's lines", () => {
    const files = [
      { name: "a.py", runs: [{ pre: "def f():\n\treturn 1\n" }] },
      { name: "empty.txt", runs: [{ pre: "\n \n" }] },
      { name: "README.md", runs: ["Serve it:", { pre: "  npx serve" }, "Then open it."] },
      { name: "b.txt", runs: [{ pre: "  two  spaces" }] },
    ];
    const { text, lines } = snippetPageText(files);
    expect(text).toBe("a.py\n\ndef f():\n\treturn 1\n\nempty.txt\n\nREADME.md\n\nServe it:\n\n  npx serve\n\nThen open it.\n\nb.txt\n\n  two  spaces");
    expect(text).toBe(pageTextOf(files.flatMap((file) => [{ pre: file.name }, ...file.runs])));
    expect(lines).toEqual([2, 0, 5, 1]);
  });

  test("cuts files past the caps at a word end and says so on its own line", () => {
    const block = Array.from({ length: MAX_TEXT_WORDS + 10 }, (_, i) => `  w${i}`).join("\n");
    const kept = snippetPageText([{ name: "big.txt", runs: [{ pre: block }] }]);
    expect(kept.text.endsWith(`\n\n${SNIPPET_CUT_LINE}`)).toBe(true);
    expect(countWords(kept.text)).toBeLessThanOrEqual(MAX_TEXT_WORDS);
    expect(kept.text.startsWith("big.txt\n\n  w0\n  w1")).toBe(true);
    expect(kept.lines).toEqual([MAX_TEXT_WORDS + 10]);
    const wide = snippetPageText([{ name: "wide.txt", runs: [{ pre: "x".repeat(MAX_TEXT_LENGTH + 10) }] }]);
    expect(wide.text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(wide.text.endsWith(SNIPPET_CUT_LINE)).toBe(true);
  });

  test("detailsPageText keeps a snippet's text as it is", () => {
    expect(detailsPageText({ type: "snippet", owner: "a" }, "a.py\n\n  x = 1", false)).toBe("a.py\n\n  x = 1");
  });
});

describe("detailsPageText", () => {
  const transcript = Array.from({ length: VIDEO_TEXT_WORDS + 1 }, (_, i) => `word${i}`).join(" ");
  const video = (description: string | undefined) => ({ type: "video" as const, ...(description !== undefined && { description }) });
  const videoPageText = (description: string | undefined, text: string) => detailsPageText(video(description), text, false);

  test("keeps the description over a page's short text, prepared", () => {
    expect(videoPageText("  Live at the Annex.\n\n\nMixed by Ana.  ", "Play 0:00 / 3:57 Subscribe")).toBe("Live at the Annex.\nMixed by Ana.");
  });

  test("keeps the page's text when it runs over the word count and is longer than the description, as a transcript does", () => {
    expect(videoPageText("Watch our demo.", transcript)).toBe(transcript);
    const atLimit = transcript.split(" ").slice(0, VIDEO_TEXT_WORDS).join(" ");
    expect(videoPageText("Watch our demo.", atLimit)).toBe("Watch our demo.");
    const long = `${transcript} ${transcript}`;
    expect(videoPageText(long, transcript)).toBe(long);
  });

  test("keeps the page's text for a video without a description", () => {
    expect(videoPageText(undefined, "Clip transcript words")).toBe("Clip transcript words");
    expect(videoPageText(" \n ", "")).toBe("");
  });

  test("keeps a video page's article over its description", () => {
    expect(detailsPageText(video("Watch our demo."), "A short write-up.", true)).toBe("A short write-up.");
  });

  test("a paper on a page without an article gives its abstract, unless the page's text runs over 500 words and is longer", () => {
    const paper = { type: "paper" as const, title: "Tide Pools", authors: ["Ana Ferro"], abstract: "We count  snails.\n\n\nThey move." };
    const page = Array.from({ length: PAPER_TEXT_WORDS }, (_, i) => `word${i}`).join(" ");
    expect(detailsPageText(paper, page, false)).toBe("We count snails.\nThey move.");
    expect(detailsPageText(paper, `${page} more`, false)).toBe(`${page} more`);
    expect(detailsPageText({ type: "paper", title: "Tide Pools", authors: ["Ana Ferro"] }, "Short page.", false)).toBe("Short page.");
  });

  test("a paper on a page with an article keeps the article's text unless the abstract is longer", () => {
    const abstract = "Night surveys of lantern fish disagree about when the fish rise to feed.";
    const paper = { type: "paper" as const, title: "Lantern Fish", authors: ["Ana Ferro"], abstract };
    const communication = Array.from({ length: 459 }, (_, i) => `word${i}`).join(" ");
    expect(detailsPageText(paper, communication, true)).toBe(communication);
    expect(detailsPageText(paper, "Lantern Fish\nAna Ferro", true)).toBe(abstract);
    expect(detailsPageText({ type: "paper", title: "Lantern Fish", authors: ["Ana Ferro"] }, "Short page.", true)).toBe("Short page.");
  });

  test("keeps the reader's text for other types and for no details", () => {
    expect(detailsPageText({ type: "article", description: "A summary." }, "The article.", false)).toBe("The article.");
    expect(detailsPageText(undefined, "The page.", false)).toBe("The page.");
  });
});
