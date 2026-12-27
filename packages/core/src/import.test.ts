import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { parseCsv, readCsvRecords } from "./csv.ts";
import { decodeEntities } from "./html-tokens.ts";
import { readBrowserBookmarks } from "./import-browser.ts";
import { readBookmarkHtml, UNREAD_TAG } from "./import-html.ts";
import { ImportError, type FileFormat, type ImportItem, type ParsedImport } from "./import-model.ts";
import { readPinboardJson, readPocketCsv, readRaindropCsv } from "./import-services.ts";
import { readTime } from "./import-values.ts";
import { detectFormat, parseImport } from "./import.ts";
import { folderPath, folderPaths } from "./test-helpers.ts";

// The fixtures in `packages/core/fixtures/import/` copy the structure of real
// exports with invented bookmarks; docs/IMPORT-FORMATS.md names the export
// each one follows.
const fixture = (name: string) => readFile(new URL(`../fixtures/import/${name}`, import.meta.url), "utf8");

const seconds = (value: number) => value * 1000;

const brief = (parsed: ParsedImport) =>
  parsed.items.map((item: ImportItem) => ({
    address: item.address,
    title: item.title,
    tags: item.tags,
    folders: item.folders.map((index) => folderPath(parsed.folders, index)),
    savedAt: item.savedAt,
    archived: item.archived,
    ...(item.notes !== "" && { notes: item.notes }),
    ...(item.starred === true && { starred: true }),
  }));

describe("bookmark files", () => {
  test("Chrome: the bookmarks bar's contents at the top level, nested folders, entities, and CRLF lines", async () => {
    const text = await fixture("chrome.html");
    expect(text).toContain("\r\n");
    expect(detectFormat(text, "bookmarks_11_27_26.html")).toBe("html");
    const parsed = parseImport(text, "html");
    expect(parsed.source).toBe("file");
    expect(parsed.unreadable).toBe(0);
    expect(folderPaths(parsed)).toEqual([["Recipes"], ["Recipes", "Desserts"], ["Recipes", "Empty"], ["Work"]]);
    expect(brief(parsed)).toEqual([
      { address: "https://news.example.com/", title: "Example News", tags: [], folders: [[]], savedAt: seconds(1700000100), archived: false },
      { address: "https://food.example.org/soup?a=1&b=2", title: "Soup & Bread – Weeknight", tags: [], folders: [["Recipes"]], savedAt: seconds(1700000210), archived: false },
      { address: "https://food.example.org/cr%C3%A8me-br%C3%BBl%C3%A9e", title: "Crème brûlée", tags: [], folders: [["Recipes", "Desserts"]], savedAt: seconds(1700000240), archived: false },
      { address: "javascript:alert(document.title)", title: "Show title", tags: [], folders: [[]], savedAt: seconds(1700000260), archived: false },
      { address: "https://docs.example.net/guide", title: "Guide <draft>", tags: [], folders: [[]], savedAt: seconds(1700000400), archived: false },
      { address: "https://tracker.example.com/board", title: "Board", tags: [], folders: [["Work"]], savedAt: seconds(1700000430), archived: false },
      { address: "chrome://settings/", title: "Settings", tags: [], folders: [[]], savedAt: seconds(1700000440), archived: false },
    ]);
  });

  test("Firefox: tags, descriptions, separators, empty titles, and the toolbar and Other Bookmarks roots", async () => {
    const parsed = parseImport(await fixture("firefox.html"), "html");
    expect(folderPaths(parsed)).toEqual([["Reading"], ["Reading"]]);
    expect(brief(parsed)).toEqual([
      { address: "https://essays.example.com/long-read", title: "A Long Read", tags: ["essays", "longform"], folders: [["Reading"]], savedAt: seconds(1690000100), archived: false, notes: "Saved for the weekend." },
      { address: "https://search.example.com/?q=%s", title: "Search 🐫", tags: ["search", "🐫"], folders: [["Reading"]], savedAt: seconds(1690000200), archived: false },
      { address: "https://www.example.org/", title: "", tags: [], folders: [[]], savedAt: seconds(1690000300), archived: false },
      { address: "place:sort=8&maxResults=10", title: "Recent Tags", tags: [], folders: [[]], savedAt: seconds(1690000310), archived: false },
      { address: "https://mail.example.com/", title: "Mail", tags: [], folders: [[]], savedAt: seconds(1690000400), archived: false },
      { address: "https://essays.example.com/long-read#:~:text=weekend", title: "A Long Read (again)", tags: ["weekend"], folders: [[]], savedAt: seconds(1690000500), archived: false },
      { address: "https://blog.example.net/post", title: "Post", tags: [], folders: [["Reading"]], savedAt: seconds(1690000530), archived: false },
    ]);
  });

  test("Safari: roots outside any list, Reading List as to-read, and no dates", async () => {
    const parsed = parseImport(await fixture("safari.html"), "html");
    expect(folderPaths(parsed)).toEqual([["Travel"], ["Projects"], ["Projects", "Garden"]]);
    expect(brief(parsed)).toEqual([
      { address: "https://www.example.com/", title: "Example", tags: [], folders: [[]], savedAt: undefined, archived: false },
      { address: "https://maps.example.com/trip", title: "Trip map", tags: [], folders: [["Travel"]], savedAt: undefined, archived: false },
      { address: "https://magazine.example.com/feature", title: "A Feature – Example Magazine", tags: [UNREAD_TAG], folders: [[]], savedAt: undefined, archived: false },
      { address: "https://seeds.example.org/tomatoes", title: "Tomatoes", tags: [], folders: [["Projects", "Garden"]], savedAt: undefined, archived: false },
    ]);
  });

  test("Pinboard's HTML: to-read, descriptions, and [no title]", async () => {
    const parsed = parseImport(await fixture("pinboard.html"), "html");
    expect(parsed.source).toBe("pinboard");
    expect(brief(parsed)).toEqual([
      { address: "https://libraries.example.org/funding", title: "Library Funding | Example", tags: ["libraries"], folders: [[]], savedAt: seconds(1502898788), archived: false },
      { address: "https://tools.example.com/scraper", title: "Scraper notes", tags: ["python", "scraping", UNREAD_TAG], folders: [[]], savedAt: seconds(1490230081), archived: false, notes: "Selenium & requests, step by step" },
      { address: "https://untitled.example.net/", title: "", tags: [], folders: [[]], savedAt: seconds(1489185526), archived: false },
    ]);
  });

  test("Raindrop's HTML: favorites, notes, and Unsorted as no folder", async () => {
    const parsed = parseImport(await fixture("raindrop.html"), "html");
    expect(parsed.source).toBe("raindrop");
    expect(folderPaths(parsed)).toEqual([["Software"]]);
    expect(brief(parsed)).toEqual([
      { address: "https://wiki.example.org/", title: "Example Wiki", tags: ["wiki", "software"], folders: [["Software"]], savedAt: seconds(1713171600), archived: false, notes: "A wiki engine." },
      { address: "https://forge.example.com/", title: "Example Forge", tags: ["forge", "git"], folders: [["Software"]], savedAt: seconds(1708432200), archived: false, notes: "The software platform you've been waiting for.", starred: true },
      { address: "https://forms.example.com/r/123", title: "Example Forms", tags: [], folders: [[]], savedAt: seconds(1601191239), archived: false },
    ]);
  });

  test("Pocket's HTML: the Read Archive heading archives what follows, and a title that repeats the address reads as none", async () => {
    const text = await fixture("pocket.html");
    expect(detectFormat(text, "ril_export.html")).toBe("pocket-html");
    const parsed = parseImport(text, "pocket-html");
    expect(parsed.source).toBe("pocket");
    expect(brief(parsed)).toEqual([
      { address: "https://news.example.fr/sport/rabbits", title: "Des lapins ravagent le terrain", tags: ["ifttt", "sport"], folders: [[]], savedAt: seconds(1688628695), archived: false },
      { address: "https://news.example.fr/paris/run", title: "", tags: [], folders: [[]], savedAt: seconds(1688627412), archived: false },
      { address: "https://archive.example.com/old", title: "An Old Story", tags: ["history"], folders: [[]], savedAt: seconds(1500000000), archived: true },
    ]);
  });

  test("unclosed tags, attributes in any case and quoting, comments, and text outside elements", () => {
    const parsed = readBookmarkHtml(`<dl><p>
      <!-- <DT><A HREF="https://commented.example.com/">no</A> -->
      <dt><h3>Folder <b>one</b>
      <dl><p>
        <dt><a href=https://bare.example.com/ add_date=1700000000 TaGs='a,b'>Bare &amp co
        <dt><A HREF="https://two.example.com/">Two</a>
        <dd>First line<br>second line
        <dd>Another note
      </dl>
      <dt><a href="https://after.example.com/">After</A>
      <dt><a href="  ">No address</a>
      <dt><a name="anchor">Not a link</a>`);
    expect(parsed.unreadable).toBe(1);
    expect(folderPaths(parsed)).toEqual([["Folder one"]]);
    expect(brief(parsed)).toEqual([
      { address: "https://bare.example.com/", title: "Bare & co", tags: ["a", "b"], folders: [["Folder one"]], savedAt: seconds(1700000000), archived: false },
      { address: "https://two.example.com/", title: "Two", tags: [], folders: [["Folder one"]], savedAt: undefined, archived: false, notes: "First line\nsecond line\n\nAnother note" },
      { address: "https://after.example.com/", title: "After", tags: [], folders: [[]], savedAt: undefined, archived: false },
    ]);
  });

  test("a folder heading with no list after it is an empty folder", () => {
    const parsed = readBookmarkHtml(`<DL><p><DT><H3>Empty</H3><DT><A HREF="https://a.example.com/">A</A></DL>`);
    expect(folderPaths(parsed)).toEqual([["Empty"]]);
    expect(brief(parsed)[0]?.folders).toEqual([[]]);
  });

  test("a file with no bookmarks or folders is an error", () => {
    expect(() => parseImport("<html><body><p>Hello</p></body></html>", "html")).toThrow(ImportError);
  });

  test("entities: numeric, named, and legacy forms without a semicolon; invalid code points become U+FFFD", () => {
    expect(decodeEntities("&#x1F42B; &#8211; &hellip; &amp &lt;b&gt; &copy 2026 &#0; &#xD800; &unknown;")).toBe("🐫 – … & <b> © 2026 � � &unknown;");
    expect(decodeEntities("https://a.example.com/?x=1&copy=2&amp;y=3")).toBe("https://a.example.com/?x=1&copy=2&y=3");
  });
});

describe("CSV", () => {
  test("quoted fields hold commas, quotes, and line breaks; CRLF and LF lines; a byte order mark; blank lines", () => {
    expect(parseCsv('﻿a,b,c\r\n"1,2","say ""hi""","line\nbreak"\n\nx,,"z"\r\n')).toEqual([
      ["a", "b", "c"],
      ["1,2", 'say "hi"', "line\nbreak"],
      ["x", "", "z"],
    ]);
  });

  test("records by header name; missing columns read as absent and extra ones are ignored", () => {
    const { columns, records } = readCsvRecords(" URL ,Title\nhttps://a.example.com/\nhttps://b.example.com/,B,extra\n");
    expect(columns).toEqual(["url", "title"]);
    expect(records.map((record) => [record.get("url"), record.get("title")])).toEqual([
      ["https://a.example.com/", undefined],
      ["https://b.example.com/", "B"],
    ]);
  });
});

describe("Raindrop CSV", () => {
  test("folders as paths, Unsorted as none, tags, favorites, notes with highlights, and ISO dates", async () => {
    const text = await fixture("raindrop.csv");
    expect(detectFormat(text, "export.csv")).toBe("raindrop-csv");
    const parsed = readRaindropCsv(text);
    expect(folderPaths(parsed)).toEqual([["Work"], ["Work", "Programs"], ["Reading"]]);
    expect(brief(parsed)).toEqual([
      { address: "https://fund.example.org/", title: "Home - Example Fund", tags: [], folders: [[]], savedAt: Date.parse("2026-07-21T18:53:28.616Z"), archived: false },
      {
        address: "https://forms.example.com/t/abc",
        title: "Forms, Surveys, and Quizzes",
        tags: ["forms", "admin"],
        folders: [["Work"]],
        savedAt: Date.parse("2026-07-21T18:53:18.118Z"),
        archived: false,
        notes: "Ask about the deadline.\nSecond line.",
        starred: true,
      },
      {
        address: "https://studio.example.com/residency",
        title: "Venture Studio",
        tags: ["founders"],
        folders: [["Work", "Programs"]],
        savedAt: Date.parse("2026-07-21T18:53:10.890Z"),
        archived: false,
        notes: "Highlight: apply by March",
      },
      { address: "https://quotes.example.net/", title: 'Quote "Unquote"', tags: [], folders: [["Reading"]], savedAt: Date.parse("2026-07-20T09:00:00.000Z"), archived: false },
    ]);
  });

  test("a file without a url column isn't a Raindrop export; a row without an address is unreadable", () => {
    expect(() => readRaindropCsv("title,link\nA,https://a.example.com/\n")).toThrow(ImportError);
    expect(readRaindropCsv("url,title\n,A\nhttps://b.example.com/,B\n").unreadable).toBe(1);
  });
});

describe("Pocket CSV", () => {
  test("pipe-separated tags, archive status, seconds, and a title that repeats the address", async () => {
    const text = await fixture("pocket.csv");
    expect(detectFormat(text, "part_000000.csv")).toBe("pocket-csv");
    expect(brief(readPocketCsv(text))).toEqual([
      { address: "http://essays.example.com/wish", title: "What You Wish You Knew", tags: [], folders: [[]], savedAt: seconds(1671148530), archived: false },
      { address: "https://library.example.org/politics", title: "Politics, Language", tags: ["essays", "language"], folders: [[]], savedAt: seconds(1549810532), archived: true },
      { address: "https://lisp.example.com/book/", title: "", tags: ["lisp"], folders: [[]], savedAt: seconds(1532957633), archived: false },
    ]);
  });

  test("an export with the cursor column reads the same", () => {
    const parsed = readPocketCsv("title,url,time_added,cursor,tags,status\nA,https://a.example.com/,1700000000,abc123,x|y,archive\n");
    expect(brief(parsed)).toEqual([{ address: "https://a.example.com/", title: "A", tags: ["x", "y"], folders: [[]], savedAt: seconds(1700000000), archived: true }]);
  });
});

describe("Pinboard JSON", () => {
  test("description as title, extended as notes, space-separated tags, and toread", async () => {
    const text = await fixture("pinboard.json");
    expect(detectFormat(text, "pinboard_export.2026.11.27.json")).toBe("pinboard-json");
    expect(brief(readPinboardJson(text))).toEqual([
      { address: "https://libraries.example.org/funding", title: "Library Funding | Example", tags: ["libraries"], folders: [[]], savedAt: Date.parse("2017-08-16T15:53:08Z"), archived: false },
      {
        address: "https://tools.example.com/scraper",
        title: "Scraper notes",
        tags: ["python", "scraping", UNREAD_TAG],
        folders: [[]],
        savedAt: Date.parse("2017-03-23T00:48:01Z"),
        archived: false,
        notes: "Selenium & requests,\nstep by step",
      },
      { address: "https://untitled.example.net/", title: "", tags: [], folders: [[]], savedAt: Date.parse("2017-03-10T22:38:46Z"), archived: false },
      { address: "javascript:void(0)", title: "Bookmarklet", tags: [], folders: [[]], savedAt: Date.parse("2017-03-10T22:38:46Z"), archived: false },
    ]);
  });

  test("invalid JSON and JSON that isn't a list are errors; entries that aren't posts are unreadable", () => {
    expect(() => readPinboardJson("[{")).toThrow(ImportError);
    expect(() => readPinboardJson('{"posts":[]}')).toThrow(ImportError);
    expect(readPinboardJson('[1, null, {"href":""}, {"href":"https://a.example.com/"}]').unreadable).toBe(3);
  });
});

describe("browser bookmarks", () => {
  test("roots import at the top level, folders nest, and separators are skipped", () => {
    const parsed = readBrowserBookmarks([
      {
        id: "root________",
        title: "",
        children: [
          {
            id: "toolbar_____",
            title: "Bookmarks Toolbar",
            children: [
              { id: "1", title: "Mail", url: "https://mail.example.com/", dateAdded: 1700000000000 },
              { id: "2", title: "", type: "separator", url: "data:" },
              { id: "3", title: "News", children: [{ id: "4", title: "Daily", url: "https://daily.example.com/" }] },
            ],
          },
          { id: "unfiled_____", title: "Other Bookmarks", children: [{ id: "5", title: "Empty", children: [] }] },
        ],
      },
    ]);
    expect(parsed.format).toBe("browser");
    expect(folderPaths(parsed)).toEqual([["News"], ["Empty"]]);
    expect(brief(parsed)).toEqual([
      { address: "https://mail.example.com/", title: "Mail", tags: [], folders: [[]], savedAt: 1700000000000, archived: false },
      { address: "https://daily.example.com/", title: "Daily", tags: [], folders: [["News"]], savedAt: undefined, archived: false },
    ]);
  });
});

describe("detectFormat", () => {
  test("reads the content first and the file name only when the content shows nothing", () => {
    const cases: [string, string, FileFormat | undefined][] = [
      ['{"format":"bkmrk","version":1}', "x.txt", "bkmrk-json"],
      ["  [] ", "x.txt", "pinboard-json"],
      ["<!DOCTYPE NETSCAPE-Bookmark-file-1>", "x.txt", "html"],
      ["url,folder\n", "x.txt", "raindrop-csv"],
      ["title,url,time_added,tags,status\n", "x.txt", "pocket-csv"],
      ["hello", "notes.txt", undefined],
    ];
    for (const [text, name, format] of cases) expect([text, detectFormat(text, name)]).toEqual([text, format]);
  });
});

describe("readTime", () => {
  test("numbers in seconds, milliseconds, and microseconds; ISO strings; nothing for zero, negative, or unreadable values", () => {
    expect(readTime("1700000000")).toBe(1700000000000);
    expect(readTime(1700000000123)).toBe(1700000000123);
    expect(readTime("1700000000123456")).toBe(1700000000123);
    expect(readTime("9".repeat(400))).toBeUndefined();
    expect(readTime("2026-07-21T18:53:28.616Z")).toBe(Date.parse("2026-07-21T18:53:28.616Z"));
    expect(readTime("0")).toBeUndefined();
    expect(readTime("0000000000")).toBeUndefined();
    expect(readTime("-5")).toBeUndefined();
    expect(readTime("soon")).toBeUndefined();
    expect(readTime(undefined)).toBeUndefined();
  });
});
