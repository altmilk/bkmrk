import { TestClock } from "@bkmrk/core/test-helpers";
import { afterEach, describe, expect, test } from "vitest";
import { ARTICLE, CODE_CASES, SHOWN } from "./code-cases-testing.ts";
import { LIMITS, readableText, readPage } from "./page-reader.ts";

const FIXTURES = import.meta.glob<string>("../e2e/pages/fallback/*.html", { query: "?raw", import: "default", eager: true });
const frames: HTMLIFrameElement[] = [];

function fixture(name: string): string {
  const html = FIXTURES[`../e2e/pages/fallback/${name}.html`];
  if (html === undefined) throw new Error(`no fixture ${name}`);
  return html;
}

afterEach(() => {
  for (const frame of frames.splice(0)) frame.remove();
});

async function page(html: string): Promise<Document> {
  const frame = document.createElement("iframe");
  frame.style.width = "1000px";
  frame.style.height = "800px";
  frames.push(frame);
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  frame.srcdoc = html;
  document.body.append(frame);
  await loaded;
  return frame.contentDocument as Document;
}

function nested(doc: Document, levels: number, per: number, size: number): void {
  const filler = "lorem ipsum dolor sit amet ".repeat(Math.ceil(size / 27)).slice(0, size);
  const intro = doc.createElement("p");
  intro.textContent = `nestedword ${"lorem ipsum dolor sit amet ".repeat(25)}`;
  doc.body.append(intro);
  let parent: HTMLElement = doc.body;
  for (let level = 0; level < levels; level++) {
    const div = doc.createElement("div");
    for (let i = 0; i < per; i++) {
      const paragraph = doc.createElement("p");
      paragraph.textContent = filler;
      div.append(paragraph);
    }
    parent.append(div);
    parent = div;
  }
}

/** The most clock reads a fallback read of `doc` makes: the deadline, and one per 256 elements in each of three passes. */
const fallbackReads = (doc: Document) => 1 + 3 * Math.ceil(doc.getElementsByTagName("*").length / 256);


describe("readableText", () => {
  test("stops Readability at the time budget on a page it would take seconds on, and doesn't start it on that page within the limits", async () => {
    const doc = await page("<!doctype html><title>Nested</title><body></body>");
    nested(doc, 390, 40, 4);
    const unbounded = { ...LIMITS, depthSum: Infinity, depthText: Infinity };
    // The time runs out past the 10,000 style checks, inside Readability.
    const late = new TestClock({ expiresAfter: 20_000 });
    expect(readableText(doc, unbounded, late.now)).toBe("");
    expect(late.reads).toBeLessThanOrEqual(20_001);

    // Within the limits, neither the style checks nor Readability run: only the fallback reads the clock.
    const clock = new TestClock();
    expect(readableText(doc, LIMITS, clock.now)).toMatch(/^nestedword lorem/);
    expect(clock.reads).toBeLessThanOrEqual(fallbackReads(doc));
  });

  test.each([
    ["1,000 nested levels with 1,000,000 characters", 1000, 1, 1000],
    ["400 nested levels with 400,000 characters", 400, 1, 1000],
    ["60 nested levels of 30 paragraphs of 1,000 characters", 60, 30, 1000],
    ["100 nested levels of 100 paragraphs of 10 characters", 100, 100, 10],
  ])("reads the visible text of %s without Readability", async (_what, levels, per, size) => {
    const doc = await page("<!doctype html><title>Nested</title><body></body>");
    nested(doc, levels, per, size);
    const clock = new TestClock();
    expect(readableText(doc, LIMITS, clock.now)).toMatch(/^nestedword lorem/);
    expect(clock.reads).toBeLessThanOrEqual(fallbackReads(doc));
  });

  test("looks for line numbers beside many code blocks by reading each element's text a fixed number of times", async () => {
    const block = `<pre>${"let a = 1;\n".repeat(20)}</pre><p>Some words about the code above.</p>`;
    const doc = await page(`<!doctype html><title>Blocks</title><body><main>${block.repeat(400)}</main></body>`);
    const length = doc.body.textContent?.length ?? 0;
    let characters = 0;
    const node = (doc.defaultView as unknown as typeof globalThis).Node.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(node, "textContent") as PropertyDescriptor;
    const get = descriptor.get as (this: Node) => string | null;
    Object.defineProperty(node, "textContent", {
      ...descriptor,
      get(this: Node) {
        const value = get.call(this);
        characters += value?.length ?? 0;
        return value;
      },
    });
    expect(readableText(doc, LIMITS, new TestClock().now)).toContain("let a = 1;");
    expect(characters).toBeLessThan(length * 40);
  });

  test("reads a page whose form names a field after the DOM's own properties", async () => {
    const doc = await page(SHOWN('<form><input name="nextElementSibling"><input name="firstElementChild"><input name="parentElement"><pre>let a = 1;</pre></form><p>Words after the form.</p>'));
    expect(readableText(doc)).toContain("Words after the form.");
  });

  test("leaves out article text the page's styles hide, keeps visible and collapsed text, and changes nothing in the page", async () => {
    const doc = await page(
      ARTICLE(
        `<p>Visiblealpha words in a paragraph of the article that a reader sees on the page, long enough to count as content.</p>
<p class="gone">Sheethiddenword in a paragraph that the stylesheet hides from every reader of the page.</p>
<p class="ghost">Ghostword in a paragraph whose visibility is hidden <span class="back">Returnedword</span> with a visible span.</p>
<p aria-hidden="true">Ariahiddenword in a paragraph that assistive technology skips.</p>
<div class="folded"><p>Foldedword inside an element whose content-visibility is hidden.</p></div>
<div class="flat"><p>Flatword inside a box of zero height that clips its overflow.</p></div>
<details><summary>Summaryword</summary><p>Collapsedword inside a closed details element the reader can open.</p></details>
<p>Visiblebeta words close the extra paragraphs of the article that a reader sees on the page.</p>`,
        `.gone { display: none } .ghost { visibility: hidden } .back { visibility: visible }
.folded { content-visibility: hidden } .flat { height: 0; overflow: hidden }`,
      ),
    );
    const before = new XMLSerializer().serializeToString(doc);
    const text = readableText(doc);
    expect(text).toContain("The quokka is a small macropod");
    for (const word of ["Visiblealpha", "Visiblebeta", "Returnedword", "Summaryword", "Collapsedword"]) expect(text).toContain(word);
    for (const word of ["Sheethiddenword", "Ghostword", "Ariahiddenword", "Foldedword", "Flatword"]) expect(text).not.toContain(word);
    expect(new XMLSerializer().serializeToString(doc)).toBe(before);
  });

  describe("on a page without an article", () => {
    // A `depthSum` of 0 skips Readability, so each page reads through the fallback.
    const fallback = { ...LIMITS, depthSum: 0 };
    const read = async (name: string) => readPage(await page(fixture(name)), fallback);

    test("keeps a dashboard's main region without its navigation, menus, toolbar, controls, and dialog", async () => {
      const { text, article } = await read("dashboard");
      expect(article).toBe(false);
      for (const kept of ["Overview", "Revenue", "$48,210, up 12% from last month.", "3 of them overdue", "Recent invoices", "#1041 Omar Haddad Overdue $1,120.00"]) expect(text).toContain(kept);
      for (const chrome of ["Ledgerly", "Customers\n", "Free plan", "Upgrade", "Search invoices", "Signed in", "Sign out", "Last 7 days", "Export", "USD", "Ctrl+K"]) expect(text).not.toContain(chrome);
    });

    test("keeps the items of a page of links without its masthead and footer", async () => {
      const { text } = await read("feed");
      for (const kept of ["1.\nStory number 1 about building small tools that last (site1.example)\n7 points by writer1 1 hours ago | 3 comments", "Story number 20 about building small tools that last"]) expect(text).toContain(kept);
      for (const chrome of ["Linkpile", "submit", "log in", "Guidelines", "FAQ"]) expect(text).not.toContain(chrome);
    });

    test("keeps a docs page's content without its sidebar of links, its banner, and its list of sections", async () => {
      const { text } = await read("docs");
      for (const kept of ["Configuration\nBrook reads its settings from brook.config.js", 'export default { outDir: "public" };', "Base path", "See Routing for how pages map to addresses."]) expect(text).toContain(kept);
      for (const chrome of ["Getting started", "Quick start", "Glossary", "4.2 is out", "release notes", "On this page", "Back to top"]) expect(text).not.toContain(chrome);
    });

    test("keeps a one-paragraph page's paragraph without its header and footer", async () => {
      expect((await read("paragraph")).text).toBe("We open at seven every morning except Monday, and close once the bread runs out, usually around two.");
    });

    test("stores nothing when what is left is a few words, and keeps a page that is only links", async () => {
      const crumbs = await page(fixture("player"));
      expect(readPage(crumbs, fallback).text).toBe("");
      const links = await page(`<!doctype html><title>Links</title><body><main><a href="/a">First place</a> <a href="/b">Second place</a> <a href="/c">Third place</a> and more</main></body>`);
      expect(readPage(links, fallback).text).toBe("First place Second place Third place and more");
    });

    test.each([
      ["wiki", ["Springfield is the capital city of Illinois, in Sangamon County.", "The city was home to Abraham Lincoln", "See also\nList of cities in Illinois\nSpringfield metropolitan area\nLincoln Home National Historic Site"], ["About Blog"]],
      ["link-list", ["A curated list of Rust code and resources.", "alacritty - A cross-platform terminal", "nushell shell - A shell"], ["Contact"]],
      ["pricing", ["Plan Price Seats", "Team plan details $29 10", "Enterprise plan details Call ∞"], ["About"]],
      ["timetable", ["Line 4 timetable", "Central Station 07:00", "Riverside Park 07:20"], ["Blog"]],
      ["forum", ["bob_the_plumber #1 Posts: 4,312\nCheck the foot valve first.", "alice_waters #2 Posts: 12\nTried that, still no luck.", "cyrus #3 Posts: 88\nFill the casing with water."], ["About Blog"]],
      ["thread-replies", ["How do you keep the bookmarks", "Bob @bob 4h\n@carol yes!", "Erin @erin 3h\n@carol here's mine"], ["About Blog"]],
      ["aside-heavy", ["Three herons on the same canal", "Grey herons. The second one is a juvenile.", "A community for photos of birds"], ["About Blog"]],
      ["post-time", ["reread every few months?", "Nov 28, 2026, 03:00 PM · Public · Ivory for iOS · 70 boosts · 145 favorites"], ["About Blog"]],
      ["hero-main", ["Welcome to Acme", "Acme started in a garage", "We make every hammer in Ohio."], ["About Blog"]],
      ["empty-main", ["Our story\nAcme started in a garage in 1998"], ["About Blog"]],
      ["post-modal", ["The post title\nThis is the post the address points at, opened over the feed."], ["Feed item", "About Blog"]],
      ["main-in-dialog", ["The post\nThis is the post the address points at, opened in a modal shell."], ["About Blog"]],
      ["cookie-dialog", ["Article\nThe real article text is here for you."], ["cookies", "Accept"]],
      ["post-header", ["My trip to Lisbon\nBy Jane Doe, March 3\nWe walked a lot.\nFiled under travel and food."], ["About Blog"]],
      ["aside-facts", ["A volcano in Oregon.", "Elevation\n3,429 m", "Caution: the summit route crosses a glacier."], ["About Blog"]],
      ["api-docs", ["fs.readFile(path, options, callback)", 'const data = await fs.promises.readFile("a.txt", "utf8");'], ["About Blog"]],
      ["japanese", ["お知らせ\n本日は臨時休業とさせていただきます。"], ["About Blog"]],
      ["chinese", ["由于天气原因，今天的活动取消了"], ["About Blog"]],
      ["thai", ["วันนี้ร้านปิดทำการชั่วคราว"], ["About Blog"]],
      ["arabic", ["هذه صفحة قصيرة باللغة العربية"], ["About Blog"]],
      ["log-output", ["line 0 of log output 12345 abc\nline 1 of log output", "line 199 of log output"], []],
      ["directory-listing", ["Index of /pub\n\n../\na.tar.gz   2026-01-01 10:00  1.2M", "c.tar.gz   2026-01-03 10:00  5.6M"], []],
      ["div-nav", ["The real content of this page is this sentence about bread baking.\nUse a hot oven and steam."], ["Category number"]],
      ["shadow-post", ["Shadow title\nShadow paragraph text that a person would want stored here."], ["About Blog"]],
      ["shadow-slots", ["Shadow article\nShadow paragraph text that a person would want stored in bkmrk.\nSlotted paragraph from the page itself"], ["One link"]],
      ["contact-form", ["Send us a note and we answer within a day.", "Fixedlabel words stay"], ["Secrettextarea", "Secretinput", "Secretoption", "Editabledraft", "Textboxdraft"]],
      ["hidden-main", ["Shown main region of the page"], ["Hidden main region"]],
      ["card-link", ["Post title\nThe whole post body is wrapped in a link"], ["About Blog"]],
    ])("keeps the content of the %s page without its interface", async (name, kept, dropped) => {
      // Scripts run in these pages, so the shadow roots exist before the read.
      const { text, article } = await read(name);
      expect(article).toBe(false);
      for (const words of kept) expect(text).toContain(words);
      for (const words of dropped) expect(text).not.toContain(words);
    });

    test("reads deep and wide pages without recursion, within the time budget", async () => {
      // Chromium crashes laying out a chain of a few thousand shown elements, so the deep chain is hidden: the reader still walks it.
      const doc = await page("<!doctype html><title>Deep</title><body><p>Shown words of the page stay here.</p><div hidden></div></body>");
      let at = doc.body.lastElementChild as Element;
      for (let i = 0; i < 15_000; i++) {
        const div = doc.createElement("div");
        div.append(`w${i} `);
        at.append(div);
        at = div;
      }
      at.append(doc.createElement("nav"));
      expect(readPage(doc, fallback).text).toBe("Shown words of the page stay here.");

      doc.body.replaceChildren();
      at = doc.body;
      for (let i = 0; i < 1_500; i++) {
        const header = doc.createElement("header");
        header.textContent = `heading${i}`;
        const div = doc.createElement("div");
        at.append(header, div);
        at = div;
      }
      at.textContent = "the end of a very deep page with some words";
      const headers = readPage(doc, fallback).text;
      expect(headers).not.toContain("heading0\n");
      expect(headers.split("\n").length).toBeGreaterThan(1_450);
      expect(headers).toContain("heading1499\nthe end of a very deep page");

      doc.body.replaceChildren(doc.createElement("h1"), doc.createElement("ul"));
      (doc.body.firstElementChild as Element).textContent = "Links";
      for (let i = 0; i < 9_900; i++) {
        const item = doc.createElement("li");
        const link = doc.createElement("a");
        link.href = `/l${i}`;
        link.textContent = `Link number ${i}`;
        item.append(link);
        doc.body.lastElementChild?.append(item);
      }
      const links = readPage(doc, fallback).text;
      expect(links).toContain("Link number 0\nLink number 1\n");

      const late = new TestClock({ expiresAfter: 10, expiredAt: LIMITS.budgetMs + 1 });
      expect(readPage(doc, fallback, late.now).text).toBe("");
      expect(late.reads).toBeLessThanOrEqual(11);
    });

    test("prefers the page's main region, and reads text the page hides in it as hidden", async () => {
      const doc = await page(`<!doctype html><title>Main</title><body>
<div class="promo">Outsidemainword promotion text beside the main region of the page.</div>
<div role="main"><h1>Inside</h1><p>Insidemainword words of the page's main region that a reader sees.</p><p hidden>Hiddenmainword</p><p style="display: none">Nonemainword</p><div style="display: contents"><p>Contentsword inside a box shown only through its children.</p></div></div>
</body>`);
      const { text } = readPage(doc, fallback);
      expect(text).toContain("Insidemainword");
      expect(text).toContain("Contentsword");
      for (const word of ["Outsidemainword", "Hiddenmainword", "Nonemainword"]) expect(text).not.toContain(word);
    });
  });

  test("checks the styles of only the first styleChecks elements", async () => {
    const doc = await page(ARTICLE(`<p class="gone">Sheethiddenword in a paragraph that the stylesheet hides from every reader of the page.</p>`, ".gone { display: none }"));
    expect(readableText(doc, { ...LIMITS, styleChecks: 3 })).toContain("Sheethiddenword");
    expect(readableText(doc)).not.toContain("Sheethiddenword");
  });
});

describe("a content element a site's hint names", () => {
  const HTML = `<nav><a href="/a">One</a> <a href="/b">Two</a> <a href="/c">Three</a></nav><table><tr><td>file.txt</td><td>Fix the build</td></tr></table>
    <div id="readme"><h1>Kiln</h1><p>kiln keeps a log of every firing in a small studio, with the schedule and the cone of each one.</p><p hidden>Hidden words.</p><span style="display:none">Unshown words.</span></div>`;

  test("reads that element alone, without the text the page hides", async () => {
    const doc = await page(HTML);
    const readme = doc.getElementById("readme") as HTMLElement;
    expect(readPage(doc, LIMITS, undefined, readme)).toEqual({
      text: "Kiln\nkiln keeps a log of every firing in a small studio, with the schedule and the cone of each one.",
      article: false,
    });
  });

  test("an element of another document, or one outside the body, reads the whole page", async () => {
    const doc = await page(HTML);
    const other = await page(HTML);
    const whole = readPage(doc);
    expect(whole.text).toContain("Fix the build");
    expect(readPage(doc, LIMITS, undefined, other.getElementById("readme") as HTMLElement)).toEqual(whole);
    const detached = doc.createElement("div");
    detached.textContent = "Detached words that no one reads in this page.";
    expect(readPage(doc, LIMITS, undefined, detached)).toEqual(whole);
  });

  test("a page over the element limit gives no text", async () => {
    const doc = await page(HTML);
    expect(readPage(doc, { ...LIMITS, elements: 3 }, undefined, doc.getElementById("readme") as HTMLElement)).toEqual({ text: "", article: false });
  });

  test("an element that reads as no text gives the whole page's text: hidden, badges only, or a greeting", async () => {
    for (const readme of [
      `<div id="readme" style="display:none"><h1>Kiln</h1><p>kiln keeps a log of every firing in a small studio.</p></div>`,
      `<div id="readme"><a href="/ci"><img alt="build passing" src="data:,"></a> <a href="/cov"><img alt="coverage" src="data:,"></a></div>`,
      `<div id="readme"><p>Hi</p></div>`,
    ]) {
      const doc = await page(`<main><h1>kiln</h1><p>A pottery firing log for small studios, with every firing's schedule, cone, and temperatures.</p></main>${readme}`);
      const whole = readPage(doc);
      expect(whole.text).toContain("A pottery firing log for small studios");
      expect(readPage(doc, LIMITS, undefined, doc.getElementById("readme") as HTMLElement)).toEqual(whole);
    }
  });

  test("an element that is or sits in an interface gives the whole page's text: a field the user types in, a form control, a toolbar", async () => {
    for (const readme of [
      `<div id="readme" contenteditable="true"><p>Typed words that sit in an editor the page shows, long enough to read.</p></div>`,
      `<div contenteditable=""><div id="readme"><p>Typed words that sit in an editor the page shows, long enough to read.</p></div></div>`,
      `<textarea id="readme">Typed words that sit in an editor the page shows, long enough to read.</textarea>`,
      `<div role="toolbar"><div id="readme"><p>Words that sit in a toolbar the page shows, long enough to read.</p></div></div>`,
    ]) {
      const doc = await page(`<main><h1>kiln</h1><p>A pottery firing log for small studios, with every firing's schedule, cone, and temperatures.</p></main>${readme}`);
      const whole = readPage(doc);
      expect(readPage(doc, LIMITS, undefined, doc.getElementById("readme") as HTMLElement)).toEqual(whole);
      expect(whole.text).not.toContain("Typed words");
    }
  });
});

describe("code in page text", () => {
  const CODE = "def ring():\n    if ready:\n\tprint('tea')\n";
  // A highlighted block as Stack Overflow renders one: buttons inside the `pre`, a span per token, and each line's indentation in the text node after the previous line's last span.
  const HIGHLIGHTED =
    '<pre class="lang-css s-code-block"><div class="d-flex"><button type="button">Use with AI</button><button type="button">Copy</button></div>' +
    '<code class="hljs language-css"><span class="hljs-selector-class">.kettle</span> {\n  -webkit-user-select: none; <span class="hljs-comment">/* Safari */</span>\n' +
    '     -moz-user-select: none; <span class="hljs-comment">/* Firefox */</span>\n\t-ms-user-select: none; <span class="hljs-comment">/* Edge */</span>\n            user-select: none;\n}</code></pre>';
  const SHOWN_CSS = ".kettle {\n  -webkit-user-select: none; /* Safari */\n     -moz-user-select: none; /* Firefox */\n\t-ms-user-select: none; /* Edge */\n            user-select: none;\n}";

  test("an article's code keeps each line as the page shows it, tabs as tabs, between blank lines", async () => {
    const read = readPage(await page(ARTICLE(`<pre><code>${CODE}</code></pre>`)));
    expect(read.article).toBe(true);
    expect(read.text).toContain("dusk.\n\ndef ring():\n    if ready:\n\tprint('tea')\n\nLike other");
    expect(read.text).not.toContain("\u00A0");
  });

  test("the fallback's shown text keeps a pre's lines and none of the spaces that start other lines", async () => {
    const doc = await page(`<!doctype html><title>Kettle</title><body><main><p>   Why does the kettle ring twice, four minutes apart?</p><pre>${CODE}</pre><p>Each call starts a timer.</p></main></body></html>`);
    const read = readPage(doc);
    expect(read.article).toBe(false);
    expect(read.text).toBe("Why does the kettle ring twice, four minutes apart?\n\ndef ring():\n    if ready:\n\tprint('tea')\n\nEach call starts a timer.");
  });

  test("highlighted code keeps every line after a token's span, without its buttons, in an article and in the fallback", async () => {
    const article = readPage(await page(ARTICLE(HIGHLIGHTED)));
    expect(article.article).toBe(true);
    expect(article.text).toContain(`dusk.\n\n${SHOWN_CSS}\n\nLike other`);
    const shown = readPage(await page(`<!doctype html><title>Kettle</title><body><main><p>Why does the kettle's text stay selectable?</p>${HIGHLIGHTED}<p>Each rule needs its prefix.</p></main></body></html>`));
    expect(shown.article).toBe(false);
    expect(shown.text).toBe(`Why does the kettle's text stay selectable?\n\n${SHOWN_CSS}\n\nEach rule needs its prefix.`);
  });

  test("text outside pre starts no line with a space and holds no blank line, whatever the markup's whitespace", async () => {
    const markup = "<p>\n      Why does the kettle ring twice, four minutes apart, when the timer was set once?</p><p><b>  Bold</b>  start of a line, and more words after it.</p>";
    const read = readPage(await page(ARTICLE(markup)));
    expect(read.text).not.toMatch(/^\s/m);
    const shown = readPage(await page(`<!doctype html><title>Kettle</title><body><main>${markup}<p>\n   <span>\n  Spaced</span> words in a paragraph of its own.</p></main></body></html>`));
    expect(shown.text).toBe("Why does the kettle ring twice, four minutes apart, when the timer was set once?\nBold start of a line, and more words after it.\nSpaced words in a paragraph of its own.");
  });

  test("a table's layout starts no line with a space, and a pre in a cell keeps its lines", async () => {
    const doc = await page(
      `<!doctype html><title>Kettle</title><body><table><tr><td>Kettle forum</td><td>new | past | comments</td></tr><tr><td></td><td><table><tr><td>\u25B2</td><td>Why does the kettle ring twice, four minutes apart, when the timer was set once?</td></tr><tr><td></td><td>12 points by tealeaf 3 hours ago | 4 comments</td></tr></table></td></tr><tr><td></td><td><p>Each call starts a new timer and nothing cancels the old one.</p><pre>${CODE}</pre><p>Keep a reference and cancel it first.</p></td></tr></table></body></html>`,
    );
    const read = readPage(doc);
    expect(read.article).toBe(false);
    expect(read.text).toContain("Each call starts a new timer and nothing cancels the old one.\n\ndef ring():\n    if ready:\n\tprint('tea')\n\nKeep a reference and cancel it first.");
    const spaced = read.text.split("\n").filter((line) => /^\s/.test(line));
    expect(spaced).toEqual(["    if ready:", "\tprint('tea')"]);
  });

  describe.each([
    ["an article", ARTICLE, true, "dusk.", "Like other marsupials"],
    ["the fallback", SHOWN, false, "Why does the kettle ring twice?", "Each call starts a timer."],
  ] as const)("in %s", (_name, wrap, article, before, after) => {
    test.each(Object.entries(CODE_CASES))("%s", async (_case, { markup, style, code }) => {
      const read = readPage(await page(wrap(markup, style)));
      expect(read.article).toBe(article);
      for (const block of code) expect(read.text).toContain(`\n\n${block}\n\n`);
      const prose = read.text.slice(read.text.indexOf(before), read.text.indexOf(after) + after.length);
      const outside = code.reduce((text, block) => text.replace(`\n\n${block}\n\n`, "\n"), prose);
      expect(outside).not.toMatch(/^\s|\n\n/m);
      expect(outside).not.toMatch(/\d+steep|Copy/);
    });
  });

  test("each case's exact text in an article and in the fallback", async () => {
    const intro = "The quokka is a small macropod about the size of a domestic cat. It lives on Rottnest Island and a few scattered patches of the mainland, where it shelters in dense scrub during the heat of the day and comes out to feed at dusk.";
    const outro = "Like other marsupials it raises a single joey in a pouch. Researchers now count the population every few years and track how fires and drought change it, which has made the island a long study site.";
    const cases: [string, string][] = [
      ["a pre and code block with blank lines and indentation", "\nInstall the kettle client, then start it:\n\nimport kettle\n\ndef ring(times):\n    for _ in range(times):\n        kettle.ring()\n\nCall ring(2) to ring twice.\n"],
      ["inline code, one styled to keep spaces", "\nCall ring(2) or ring( 3 ) to ring.\n"],
      ["tabs and spaces", "\n\nfunc main() {\n\tif ok {\n\t\tbrew()  // two\n\t}\n    tea := 1\n}\n\n"],
      ["blank lines inside a block", "\n\na = 1\n\n\nb = 2\n\nc = 3\n\n"],
      ["blocks inside a list and a block quote", "\nFill the kettle:\n\nfill(1.5)\n  .boil()\n\nPour.\nThe docs say:\n\n  steep(4)\n\n"],
      ["a table of rows, each a line number and a line of code", "\n\nsteep = 4\nif steep:\n    pour()\n\ndone()\n\n"],
    ];
    for (const [name, text] of cases) {
      const { markup, style } = CODE_CASES[name] as { markup: string; style?: string };
      expect(readPage(await page(ARTICLE(markup, style))).text, name).toBe(`${intro}${text}${outro}`);
      expect(readPage(await page(SHOWN(markup, style))).text, name).toBe(`Why does the kettle ring twice?${text}Each call starts a timer.`);
    }
  });
});

describe("what a code block keeps: numbers without a line number's mark, content that names copying, and bounded whitespace", () => {
  const bothPaths = [
    ["an article", ARTICLE, "dusk.", "Like other marsupials"],
    ["the fallback", SHOWN, "Why does the kettle ring twice?", "Each call starts a timer."],
  ] as const;
  const rows = (cell: (i: number) => string) => Array.from({ length: 5 }, (_, i) => `<tr>${cell(i + 1)}<td style="white-space:pre">  step(${i + 1})</td></tr>`).join("");
  const STEPS = "  step(1)\n  step(2)\n  step(3)\n  step(4)\n  step(5)";

  describe.each(bothPaths)("in %s", (_name, wrap) => {
    test("a table of code beside cells the page marks as line numbers, by a class or aria-hidden, keeps its code without them", async () => {
      for (const gutter of [(i: number) => `<td class="line-number">${i}</td>`, (i: number) => `<td aria-hidden="true">${i}</td>`]) {
        const text = readPage(await page(wrap(`<table>${rows(gutter)}</table>`))).text;
        expect(text).toContain(`\n\n${STEPS}\n\n`);
        expect(text).not.toMatch(/^\d$/m);
      }
      const blob = '<table><tr><td class="blob-num" data-line-number="1">1</td><td class="blob-code" style="white-space:pre">a = 1</td></tr><tr><td class="blob-num">2</td><td class="blob-code" style="white-space:pre">  b = 2</td></tr></table>';
      expect(readPage(await page(wrap(blob))).text).toContain("\n\na = 1\n  b = 2\n\n");
    });

    test("a table of code beside numbers the page doesn't mark keeps the numbers", async () => {
      const text = readPage(await page(wrap(`<table>${rows((i) => `<td>${i}</td>`)}</table>`))).text;
      expect(text).toContain("\n\n1\t  step(1)\n2\t  step(2)\n3\t  step(3)\n4\t  step(4)\n5\t  step(5)\n\n");
    });

    test("numbers beside or inside a block without a line number's mark stay: an output block, a year heading, exit codes, years, and numbered or numeric lines", async () => {
      const kept: [string, string][] = [
        ["<pre>print(6*7)</pre><pre>42</pre>", "\n\nprint(6*7)\n\n42\n\n"],
        ["<section><h2>2019</h2><pre>git tag v1</pre><p>We tagged the first release that year with a single command.</p></section>", "2019\n\ngit tag v1\n\nWe tagged"],
        ["<div><p>2023 2024</p><div><pre>a\nb</pre></div></div>", "2023 2024\n\na\nb\n\n"],
        ["<pre>id,name,score\n1,Ana,90\n2,Ines,85\n3,Bo,70</pre>", "\n\nid,name,score\n1,Ana,90\n2,Ines,85\n3,Bo,70\n\n"],
        ["<pre>1. Open the valve\n2. Wait\n3. Close it</pre>", "\n\n1. Open the valve\n2. Wait\n3. Close it\n\n"],
        ["<pre>     1\tline one\n     2\tline two\n     3\tline three</pre>", "\n\n     1\tline one\n     2\tline two\n     3\tline three\n\n"],
        ["<pre>1\n2\n3\n4</pre>", "\n\n1\n2\n3\n4\n\n"],
        ["<pre>1  2  3\n4  5  6\n7  8  9</pre>", "\n\n1  2  3\n4  5  6\n7  8  9\n\n"],
      ];
      for (const [markup, shown] of kept) expect(readPage(await page(wrap(markup))).text, markup).toContain(shown);
      const exits = readPage(await page(wrap("<table><tr><th>Code</th><th>Command</th></tr><tr><td>0</td><td><pre>true</pre></td></tr><tr><td>1</td><td><pre>false</pre></td></tr></table>"))).text;
      expect(exits.replace(/\s+/g, " ")).toContain("0 true 1 false");
    });

    test("line numbers the page marks go: a highlighter's gutter table, a number kept out of reading, and a marked column beside the block", async () => {
      const rouge = '<table class="rouge-table"><tbody><tr><td class="rouge-gutter gl"><pre class="lineno">1\n2\n3</pre></td><td class="rouge-code"><pre>a = 1\n  b = 2\nc = 3</pre></td></tr></tbody></table>';
      const text = readPage(await page(wrap(rouge))).text;
      expect(text).toContain("\n\na = 1\n  b = 2\nc = 3\n\n");
      expect(text).not.toContain("1\n2\n3");
      expect(readPage(await page(wrap('<pre>total = <span aria-hidden="true">7</span>\nprint(total)</pre>'))).text).toContain("\n\ntotal =\nprint(total)\n\n");
    });

    test("text whose class names copying stays; a copy control goes when it is a button or says it copies", async () => {
      expect(readPage(await page(wrap('<pre><span class="no-copy">Hello, world!</span>\n$ run</pre>'))).text).toContain("\n\nHello, world!\n$ run\n\n");
      expect(readPage(await page(wrap('<pre><span class="copyright">Copyright 2024 Lantern</span>\nint x;</pre>'))).text).toContain("\n\nCopyright 2024 Lantern\nint x;\n\n");
      for (const control of ['<span role="button">Copy</span>', '<span title="Copy to clipboard">⧉</span>', '<span aria-label="Copy code">⧉</span>', '<span data-clipboard-text="x">Copy</span>', "<button>Copy</button>"]) {
        expect(readPage(await page(wrap(`<pre>${control}<code>brew()\n  --hot</code></pre>`))).text, control).toContain("\n\nbrew()\n  --hot\n\n");
      }
    });

    test("a block's whitespace is bounded and the words after it stay: 60,000 blank lines, a 60,000-space indent, 10,000 tabs, and 99,000 spaces before a word", async () => {
      expect(readPage(await page(wrap(`<pre>a${"\n".repeat(60_000)}b</pre>`))).text).toContain("\n\na\n\n\nb\n\n");
      expect(readPage(await page(wrap(`<pre>${" ".repeat(60_000)}x\ny</pre>`))).text).toContain(`\n\n${" ".repeat(64)}x\ny\n\n`);
      expect(readPage(await page(wrap(`<pre>${"\t".repeat(10_000)}x</pre>`))).text).toContain(`\n\n${"\t".repeat(64)}x\n\n`);
      const after = readPage(await page(wrap(`<pre>${" ".repeat(99_000)}x</pre>`)));
      expect(after.text).toContain(`\n\n${" ".repeat(64)}x\n\n`);
      expect(after.text.endsWith(wrap === ARTICLE ? "a long study site." : "Each call starts a timer.")).toBe(true);
    });
  });

  test("a code-heavy page keeps as many words as with its whitespace collapsed: indented JSON, 60,000 blank lines, and a wide ASCII banner", async () => {
    const prose = `<p>${"Harbor lanterns glow softly over the quiet water tonight. ".repeat(14)}</p>`;
    const article = (block: string) => `<!doctype html><html><head><title>Notes on lanterns</title></head><body><article><h1>Notes on lanterns</h1>${prose}${block}${prose}</article></body></html>`;
    // The number of words the reader must keep for each page.
    const cases: [string, number][] = [
      [`<pre>${Array.from({ length: 6_000 }, (_, i) => `${" ".repeat(2 * (i % 30))}"k${i}": ${i},`).join("\n")}</pre>`, 10_000],
      [`<pre>a${"\n".repeat(60_000)}b</pre>`, 254],
      [`<pre>${`#${" ".repeat(300)}#\n`.repeat(200)}</pre>`, 652],
    ];
    for (const [block, words] of cases) {
      const text = readPage(await page(article(block))).text;
      expect(text.match(/\S+/g)?.length ?? 0).toBeGreaterThanOrEqual(words);
    }
  });
});
