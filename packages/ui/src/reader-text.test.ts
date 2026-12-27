import { describe, expect, test } from "vitest";
import { readerBlocks, snippetPieces, snippetReaderBlocks } from "./reader-text.ts";

const prose = (...lines: string[]) => lines.map((text) => ({ text, code: false }));
const code = (text: string) => ({ text, code: true });

describe("readerBlocks", () => {
  test("shows a text without blank lines as a paragraph per line, indented lines included", () => {
    expect(readerBlocks("Ask\n    old_indented()\nAnswer")).toEqual(prose("Ask", "    old_indented()", "Answer"));
    expect(readerBlocks("")).toEqual([]);
  });

  test("shows an indented run between blank lines as one code block, with the runs beside it that read as code", () => {
    const text = "Intro paragraph.\nInstall the kettle client, then start it:\n\nimport kettle\n\ndef ring(times):\n    kettle.ring()\n\nCall ring(2) to ring twice.\nOutro.";
    expect(readerBlocks(text)).toEqual([
      ...prose("Intro paragraph.", "Install the kettle client, then start it:", "import kettle"),
      code("def ring(times):\n    kettle.ring()"),
      ...prose("Call ring(2) to ring twice.", "Outro."),
    ]);
    const two = "Intro paragraph.\n\nimport kettle\nimport os\n\ndef ring(times):\n    kettle.ring()\n\nOutro.";
    expect(readerBlocks(two)).toEqual([...prose("Intro paragraph."), code("import kettle\nimport os\n\ndef ring(times):\n    kettle.ring()"), ...prose("Outro.")]);
  });

  test("keeps a heading or a caption between two code blocks as prose", () => {
    expect(readerBlocks("Run it:\n\n  print(6*7)\n\nOutput\n\n  42\n\nDone.")).toEqual([...prose("Run it:"), code("  print(6*7)"), ...prose("Output"), code("  42"), ...prose("Done.")]);
    expect(readerBlocks("Setup\n\n\tgo()\n\nRelease steps\n\n\tship()\n\nEnd.")).toEqual([...prose("Setup"), code("\tgo()"), ...prose("Release steps"), code("\tship()"), ...prose("End.")]);
  });

  test("reads tabs and aligned columns as code, and keeps prose between two blocks as prose", () => {
    const text = "Columns:\n\na.tar.gz   2026-01-01\n\nThen run:\n\n\tgo()\n\nDone.";
    expect(readerBlocks(text)).toEqual([...prose("Columns:"), code("a.tar.gz   2026-01-01"), ...prose("Then run:"), code("\tgo()"), ...prose("Done.")]);
  });

  test("keeps an indented quote or poem without blank lines as paragraphs, and a heading beside code out of it", () => {
    expect(readerBlocks("She wrote:\n  the tide comes in\n  the tide goes out\nAnd left.")).toEqual(prose("She wrote:", "  the tide comes in", "  the tide goes out", "And left."));
    const snippet = "kettle.py\n\nimport os\n    ring()\n\nbrew.sh\n\n  boil --hot";
    expect(readerBlocks(snippet, new Set(["kettle.py", "brew.sh"]))).toEqual([...prose("kettle.py"), code("import os\n    ring()"), ...prose("brew.sh"), code("  boil --hot")]);
  });

  test("leaves runs at the text's start and end, and long or sentence-ending lines, as prose", () => {
    expect(readerBlocks("Index of /pub\n\n  ../\n\nlast words")).toEqual([...prose("Index of /pub"), code("  ../"), ...prose("last words")]);
    const long = "x".repeat(101);
    expect(readerBlocks(`A:\n\n  a()\n\n${long}\n\n  b()\n\nEnd.`)).toEqual([...prose("A:"), code("  a()"), ...prose(long), code("  b()"), ...prose("End.")]);
  });
});

describe("snippetReaderBlocks", () => {
  const files = [
    { name: "tides.py", language: "Python", textLines: 4 },
    { name: "README.md", textLines: 5 },
    { name: "notes.txt", textLines: 3 },
  ];

  test("shows each file's name, then its whole code as one block with its blank lines, and a Markdown file as prose with its code", () => {
    const text = "tides.py\n\nimport csv\n\n\nrows = []\n\nREADME.md\n\nServe the folder:\n\n  npx serve .\n\nThen open it.\n\nnotes.txt\n\nDecks to rebuild:\n\n- harbor";
    expect(snippetReaderBlocks(text, files)).toEqual([...prose("tides.py"), code("import csv\n\n\nrows = []"), ...prose("README.md", "Serve the folder:"), code("  npx serve ."), ...prose("Then open it.", "notes.txt"), code("Decks to rebuild:\n\n- harbor")]);
  });

  test("snippetPieces splits by each file's line count, keeps a file whose code holds the next file's name between blank lines whole, and keeps files past the listed ones apart", () => {
    const listed = [
      { name: "a.sh", language: "Shell", textLines: 5 },
      { name: "b.txt", textLines: 1 },
    ];
    expect(snippetPieces("a.sh\n\necho start\n\nb.txt\n\necho end\n\nb.txt\n\nhello\n\nc.txt\n\nmore", listed)).toEqual([
      { name: "a.sh", language: "Shell", text: "echo start\n\nb.txt\n\necho end" },
      { name: "b.txt", language: undefined, text: "hello" },
      { text: "c.txt\n\nmore" },
    ]);
    expect(snippetPieces("a.sh\n\nb.txt\n\nhello", [{ name: "a.sh", textLines: 0 }, { name: "b.txt", textLines: 1 }])).toEqual([
      { name: "a.sh", language: undefined, text: "" },
      { name: "b.txt", language: undefined, text: "hello" },
    ]);
  });

  test("snippetPieces gives one piece without a name when the counts and the names disagree or a count is missing", () => {
    const text = "a.sh\n\necho start\n\nb.txt\n\nhello";
    expect(snippetPieces(text, [{ name: "a.sh", textLines: 2 }, { name: "b.txt", textLines: 1 }])).toEqual([{ text }]);
    expect(snippetPieces(text, [{ name: "a.sh", textLines: 1 }, { name: "c.txt", textLines: 1 }])).toEqual([{ text }]);
    expect(snippetPieces(text, [{ name: "a.sh" }, { name: "b.txt" }])).toEqual([{ text }]);
    expect(snippetPieces("lead\n\na.sh\n\nx", [{ name: "a.sh", textLines: 1 }])).toEqual([{ text: "lead\n\na.sh\n\nx" }]);
    expect(snippetPieces("", [{ name: "a.sh", textLines: 1 }])).toEqual([]);
  });

  test("snippetPieces keeps the line that says the text was cut apart, and gives a text that stops inside a file what it holds", () => {
    const listed = [{ name: "big.txt", textLines: 100 }];
    expect(snippetPieces("big.txt\n\nw0\nw1\n\nbkmrk cut the rest of the files here.", listed)).toEqual([
      { name: "big.txt", language: undefined, text: "w0\nw1" },
      { text: "bkmrk cut the rest of the files here.", cut: true },
    ]);
    expect(snippetPieces("big.txt\n\nw0\nw1", listed)).toEqual([{ name: "big.txt", language: undefined, text: "w0\nw1" }]);
    expect(snippetPieces("a.sh\n\nx\n\nb.t", [{ name: "a.sh", textLines: 1 }, { name: "b.txt", textLines: 1 }])).toEqual([{ name: "a.sh", language: undefined, text: "x" }]);
  });
});
