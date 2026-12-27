import { describe, expect, test } from "vitest";
import { DETAILS_LIMITS, DETAILS_MAX_LENGTH, detailsAuthors, detailsText, nextDetails, prepareDetails, type QuestionDetails } from "./details.ts";
import { detailsPageText, MAX_INDENT, normalizePageText, preparePageText, questionPageText } from "./page-text.ts";
import { schemaReads, textBlocks, type DataPage } from "./schema-details.ts";

const PAGE = "https://ask.example/questions/48151623/why-does-my-kettle-whistle-twice";
const TITLE = "Why does my kettle whistle twice?";
const page = (address = PAGE, titles = [`${TITLE} - Ask Example`]): DataPage => ({ address, titles, title: titles[0] ?? "" });

const question = (fields: Record<string, unknown> = {}) => ({
  "@type": "Question",
  name: TITLE,
  text: "<p>It whistles, stops, then whistles again.</p><pre><code>kettle.boil()\n    .whistle()\n</code></pre>",
  dateCreated: "2024-03-02T10:00:00Z",
  author: { "@type": "Person", name: "Wren Holloway", url: "https://ask.example/users/7" },
  answerCount: 3,
  upvoteCount: 12,
  ...fields,
});

const answer = (id: number, votes: number, fields: Record<string, unknown> = {}) => ({
  "@type": "Answer",
  text: `<p>Answer ${id}.</p>`,
  upvoteCount: votes,
  dateCreated: "2024-03-02T11:00:00Z",
  url: `https://ask.example/a/${id}`,
  author: { "@type": "Person", name: `Answerer ${id}` },
  ...fields,
});

const qaPage = (main: Record<string, unknown>) => [{ "@context": "https://schema.org", "@type": "QAPage", mainEntity: main }];

const read = (roots: unknown[], at: DataPage = page()) => schemaReads(roots, at)?.question;

describe("fitting a question to DETAILS_MAX_LENGTH", () => {
  const random = (seed: number) => () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };

  test("prepares a generated question near the cap once: a second pass deep-equals and JSON-equals the first", () => {
    const next = random(7);
    const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T;
    const text = (length: number) => Array.from({ length: Math.max(1, Math.round(length / 10)) }, () => pick(['"""""""""', '"""""""""', '"""""""""', "\\\\\\\\\\", "plain word", "line\nbreak"])).join(" ");
    const blocks = (total: number) => {
      const count = 1 + Math.floor(next() * 4);
      return Array.from({ length: count }, () => ({ text: text(total / count), ...(next() < 0.3 && { code: true }) }));
    };
    let fitted = 0;
    for (let i = 0; i < 400; i++) {
      const raw = {
        type: "question",
        body: blocks(6_000 + next() * 4_500),
        ...(next() < 0.5 && { author: "Wren Holloway" }),
        ...(next() < 0.5 && { tags: ["kettles", "acoustics", "timers"] }),
        ...(next() < 0.7 && { answers: Math.floor(next() * 40) }),
        ...(next() < 0.5 && { score: Math.floor(next() * 100) - 20 }),
        ...(next() < 0.9 && { answer: { body: blocks(6_000 + next() * 4_500), ...(next() < 0.5 && { author: "Ivo Marsh" }), ...(next() < 0.5 && { score: 3 }), ...(next() < 0.5 && { accepted: true }), ...(next() < 0.2 && { linked: true }) } }),
        ...(next() < 0.5 && { countsReadAt: Date.UTC(2026, 10, 27) }),
      };
      const once = prepareDetails(raw);
      if (once === undefined) continue;
      if (once.type === "question" && (once.truncated === true || once.answer?.truncated === true)) fitted++;
      const twice = prepareDetails(once);
      expect(twice, `case ${i}`).toEqual(once);
      expect(JSON.stringify(twice), `case ${i}`).toBe(JSON.stringify(once));
      expect(JSON.stringify(once).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    }
    expect(fitted).toBeGreaterThan(20);
  });

  test("keeps the stored key order for a question the fit cut", () => {
    const once = prepareDetails({ type: "question", body: [{ text: '"'.repeat(9_000) + " end" }], answer: { body: [{ text: '"'.repeat(9_000) + " a" }], author: "Ann", score: 3, accepted: true }, answers: 4, score: 2 }) as QuestionDetails;
    expect(Object.keys(once)).toEqual(["type", "body", "answers", "score", "answer"]);
    expect(Object.keys(once.answer ?? {})).toEqual(["body", "truncated", "author", "score", "accepted"]);
  });
});

describe("prepareDetails for a question", () => {
  const raw = {
    type: "question",
    body: [{ text: "It whistles twice." }, { text: "\n\nkettle.boil()\n    .whistle()   \n\n", code: true }],
    author: "Wren Holloway",
    published: Date.UTC(2024, 2, 2),
    tags: ["kettles", "acoustics"],
    answers: 3,
    score: -2,
    answer: { body: [{ text: "The lid rattles first." }], author: "Ivo Marsh", published: Date.UTC(2024, 2, 3), score: 41, accepted: true, linked: true },
    countsReadAt: Date.UTC(2024, 2, 4),
  };

  test("keeps the known fields in their order, code lines with their indentation, and returns its own result unchanged", () => {
    const prepared = prepareDetails({ ...raw, title: "dropped", avatar: "https://ask.example/a.png", comments: ["dropped"], answer: { ...raw.answer, comments: ["x"], url: "https://ask.example/a/1" } });
    expect(prepared).toEqual({
      type: "question",
      body: [{ text: "It whistles twice." }, { text: "kettle.boil()\n    .whistle()", code: true }],
      author: "Wren Holloway",
      published: Date.UTC(2024, 2, 2),
      tags: ["kettles", "acoustics"],
      answers: 3,
      score: -2,
      answer: { body: [{ text: "The lid rattles first." }], author: "Ivo Marsh", published: Date.UTC(2024, 2, 3), score: 41, accepted: true, linked: true },
      countsReadAt: Date.UTC(2024, 2, 4),
    });
    expect(Object.keys(prepared ?? {})).toEqual(["type", "body", "author", "published", "tags", "answers", "score", "answer", "countsReadAt"]);
    expect(prepareDetails(prepared)).toEqual(prepared);
    expect(JSON.stringify(prepareDetails(JSON.parse(JSON.stringify(prepared))))).toBe(JSON.stringify(prepared));
  });

  test("needs the question's text or an answer with text, and drops an answer without text", () => {
    expect(prepareDetails({ type: "question", author: "Wren Holloway", answers: 3 })).toBeUndefined();
    expect(prepareDetails({ type: "question", answer: { author: "Ivo Marsh", accepted: true } })).toBeUndefined();
    expect(prepareDetails({ type: "question", body: [{ text: "Q" }], answer: { author: "Ivo Marsh", score: 3 } })).toEqual({ type: "question", body: [{ text: "Q" }] });
    expect(prepareDetails({ type: "question", answer: { body: [{ text: "A" }] } })).toEqual({ type: "question", answer: { body: [{ text: "A" }] } });
  });

  test("keeps scores that are whole numbers in range, negative ones too, and counts that are whole and not negative", () => {
    for (const score of [-1e16, 1e16, 1.5, Number.NaN, Infinity, "12", null]) {
      const prepared = prepareDetails({ type: "question", body: [{ text: "Q" }], score, answers: -1, answer: { body: [{ text: "A" }], score } });
      expect(prepared, String(score)).toEqual({ type: "question", body: [{ text: "Q" }], answer: { body: [{ text: "A" }] } });
    }
    expect(prepareDetails({ type: "question", body: [{ text: "Q" }], score: -1e15, answers: 0 })).toMatchObject({ score: -1e15, answers: 0 });
  });

  test("strips markup characters of no meaning, direction and invisible characters, and keeps code's fences and tags as text", () => {
    const tags = [..."hidden"].map((letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("");
    const code = "```js\n<script>alert(1)</script>\n```\n~~~";
    const prepared = prepareDetails({
      type: "question",
      body: [{ text: `Why\u202E does\u200B it${tags} <b>whistle</b>?` }, { text: code, code: true }],
      author: "Wren\u2066 Holloway",
      answer: { body: [{ text: "Lid\u0000 rattle" }], author: "https://evil.example/x" },
    });
    expect(prepared).toEqual({
      type: "question",
      body: [{ text: "Why does it <b>whistle</b>?" }, { text: code, code: true }],
      author: "Wren Holloway",
      answer: { body: [{ text: "Lid rattle" }] },
    });
  });

  test("caps each text, the blocks, and the tags, marks a cut text, and fits the stored size", () => {
    const huge = "word ".repeat(2_000_000);
    const prepared = prepareDetails({
      type: "question",
      body: Array.from({ length: 1_000 }, (_, i) => (i % 2 === 0 ? { text: `Block ${i}.` } : { text: `line ${i}\n    indented`, code: true })),
      tags: Array.from({ length: 50 }, (_, i) => `tag-${i}-${"x".repeat(200)}`),
      answer: { body: [{ text: huge }] },
    }) as QuestionDetails;
    expect(prepared.body?.length).toBeLessThanOrEqual(DETAILS_LIMITS.blocks);
    expect(prepared.truncated).toBe(true);
    expect(prepared.tags?.length).toBeLessThanOrEqual(DETAILS_LIMITS.terms);
    for (const tag of prepared.tags ?? []) expect(tag.length).toBeLessThanOrEqual(DETAILS_LIMITS.term);
    expect(prepared.answer?.truncated).toBe(true);
    expect(prepared.answer?.body?.[0]?.text.length).toBeLessThanOrEqual(DETAILS_LIMITS.answerText);
    expect(prepared.answer?.body?.[0]?.text.endsWith("word")).toBe(true);
    expect(JSON.stringify(prepared).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("fits text that JSON escapes heavily by cutting the answer, then the question, the same way every time", () => {
    const quotes = '"\\'.repeat(5_000);
    const raw = { type: "question", body: [{ text: quotes, code: true }], answer: { body: [{ text: quotes, code: true }] } };
    const prepared = prepareDetails(raw) as QuestionDetails;
    expect(JSON.stringify(prepared).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(prepareDetails(raw)).toEqual(prepared);
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("searches the asker, tags, question text, and answerer; by: matches the asker; counts carry their read time", () => {
    const prepared = prepareDetails(raw) as QuestionDetails;
    expect(detailsText(prepared)).toBe("Wren Holloway\nkettles\nacoustics\nIt whistles twice.\n\nkettle.boil()\n    .whistle()\nIvo Marsh");
    expect(detailsAuthors(prepared)).toEqual(["wren holloway"]);
    const unread: QuestionDetails = { ...prepared };
    delete unread.countsReadAt;
    expect(nextDetails(unread, undefined, 99)).toMatchObject({ countsReadAt: 99 });
    expect(Object.keys(nextDetails(unread, undefined, 99)).at(-1)).toBe("countsReadAt");
    const bare = prepareDetails({ type: "question", body: [{ text: "Q" }] }) as QuestionDetails;
    expect(nextDetails(bare, undefined, 99)).toEqual(bare);
  });
});

describe("textBlocks", () => {
  test("reads code blocks with their lines as written, prose as a browser shows it, and plain text with its line breaks", () => {
    expect(textBlocks("<p>First   line<br>second</p>\n<pre class='x'><code>if (a &lt; b) {\n    go();\n}</code></pre><p>After.</p>", 1_000)).toEqual([
      { text: "First line\nsecond" },
      { text: "if (a < b) {\n    go();\n}", code: true },
      { text: "After." },
    ]);
    expect(textBlocks("One line\nnext line\n\nNew paragraph", 1_000)).toEqual([{ text: "One line\nnext line" }, { text: "New paragraph" }]);
    expect(textBlocks("<ul><li>a</li><li>b</li></ul>", 1_000)).toEqual([{ text: "a" }, { text: "b" }]);
    expect(textBlocks(5, 100)).toBeUndefined();
  });

  test("decodes entities in text without markup", () => {
    expect(textBlocks("Is a &lt; b &amp;&amp; c valid?", 1_000)).toEqual([{ text: "Is a < b && c valid?" }]);
    expect(textBlocks("Salt & pepper &#x2014; &copy;", 1_000)).toEqual([{ text: "Salt & pepper \u2014 &copy;" }]);
  });

  test("leaves out form fields, controls, editable regions, and hidden elements, as the page reader does", () => {
    const markup = [
      "<p>Kept before.</p>",
      "<textarea>TEXTAREA-SECRET</textarea>",
      "<select><option>OPTION-SECRET</option></select>",
      "<input value='INPUT-SECRET'>",
      "<button type=button>Copy</button>",
      "<div contenteditable='true'>EDITABLE-SECRET <div>nested</div> still editable</div>",
      "<div contenteditable=false>Kept, not editable.</div>",
      '<div role="textbox">TEXTBOX-SECRET</div>',
      "<p hidden>HIDDEN-SECRET</p>",
      '<span style="color: red; display: none">STYLE-SECRET</span>',
      "<span style='visibility:hidden'>INVISIBLE-SECRET</span>",
      "<div data-hidden='x' data-role='textbox'>Kept, data attributes.</div>",
      "<pre><code>keep()<button>Copy</button>\n    indented()</code></pre>",
      "<p>Kept after.</p>",
    ].join("");
    const blocks = textBlocks(markup, 10_000) ?? [];
    expect(blocks).toEqual([
      { text: "Kept before." },
      { text: "Kept, not editable." },
      { text: "Kept, data attributes." },
      { text: "keep()\n    indented()", code: true },
      { text: "Kept after." },
    ]);
    expect(textBlocks("<p>Kept.</p><div contenteditable>SECRET<p>more", 1_000)).toEqual([{ text: "Kept." }]);
  });

  test("reads at most four times its limit", () => {
    const blocks = textBlocks(`<p>${"a ".repeat(1_000_000)}</p>`, 100) ?? [];
    expect(blocks.reduce((sum, block) => sum + block.text.length, 0)).toBeLessThanOrEqual(400);
  });
});

describe("a question from structured data", () => {
  test("reads a QAPage's question with its accepted answer, its asker, day, votes, answer count, and keywords as tags", () => {
    const found = read(qaPage(question({ keywords: "kettles, acoustics", acceptedAnswer: answer(2, 5), suggestedAnswer: [answer(3, 40), answer(4, 1)] })));
    expect(found).toEqual({
      type: "question",
      body: [{ text: "It whistles, stops, then whistles again." }, { text: "kettle.boil()\n    .whistle()", code: true }],
      author: "Wren Holloway",
      published: Date.parse("2024-03-02T10:00:00Z"),
      tags: ["kettles", "acoustics"],
      answers: 3,
      score: 12,
      answer: { body: [{ text: "Answer 2." }], author: "Answerer 2", published: Date.parse("2024-03-02T11:00:00Z"), score: 5, accepted: true },
    });
  });

  test("takes the suggested answer with the most votes when none is accepted, the first of equals, and votes less downvotes", () => {
    expect(read(qaPage(question({ suggestedAnswer: [answer(3, 4), answer(4, 9), answer(5, 9)] })))?.answer).toMatchObject({ author: "Answerer 4", score: 9 });
    expect(read(qaPage(question({ suggestedAnswer: [answer(3, 4), answer(4, 9, { downvoteCount: 8 })] })))?.answer).toMatchObject({ author: "Answerer 3", score: 4 });
    expect(read(qaPage(question({ suggestedAnswer: [answer(3, -4), answer(4, -2)] })))?.answer).toMatchObject({ author: "Answerer 4", score: -2 });
    expect(read(qaPage(question({ answerCount: 0 })))).toMatchObject({ answers: 0 });
    expect(read(qaPage(question({ answerCount: 0 })))?.answer).toBeUndefined();
  });

  test("stores the answer the address names, by fragment or by path, with linked set", () => {
    const main = question({ acceptedAnswer: answer(2, 5), suggestedAnswer: [answer(3, 40), answer(4, 1)] });
    expect(read(qaPage(main), page(`${PAGE}#answer-4`))?.answer).toEqual({ body: [{ text: "Answer 4." }], author: "Answerer 4", published: Date.parse("2024-03-02T11:00:00Z"), score: 1, linked: true });
    expect(read(qaPage(main), page("https://ask.example/a/3"))?.answer).toMatchObject({ author: "Answerer 3", linked: true });
    expect(read(qaPage(main), page("https://ask.example/a/3/77"))?.answer).toMatchObject({ author: "Answerer 3", linked: true });
    expect(read(qaPage(main), page(`${PAGE}/2#2`))?.answer).toMatchObject({ author: "Answerer 2", accepted: true, linked: true });
    expect(read(qaPage(main), page(`${PAGE}#answer-99`))?.answer).toMatchObject({ author: "Answerer 2", accepted: true });
    expect(read(qaPage(main), page(`${PAGE}#answer-99`))?.answer?.linked).toBeUndefined();
  });

  test("skips an accepted answer whose parentItem names another question", () => {
    const other = answer(2, 5, { parentItem: { "@type": "Question", name: "Another question", url: "https://ask.example/questions/9" } });
    expect(read(qaPage(question({ acceptedAnswer: other, suggestedAnswer: [answer(3, 1)] })))?.answer).toMatchObject({ author: "Answerer 3" });
    const own = answer(2, 5, { parentItem: { "@id": PAGE } });
    expect(read(qaPage(question({ "@id": PAGE, acceptedAnswer: own })))?.answer).toMatchObject({ author: "Answerer 2", accepted: true });
  });

  test("reads 10,000 answers within its limits, and a 10 MB answer cut to the answer's limit", () => {
    const many = Array.from({ length: 10_000 }, (_, i) => answer(i + 10, i % 97));
    const found = read(qaPage(question({ suggestedAnswer: many })));
    expect(found?.answer?.score).toBe(96);
    const long = read(qaPage(question({ acceptedAnswer: answer(2, 1, { text: `<p>${"tea ".repeat(2_500_000)}</p>` }) })));
    expect(long?.answer?.truncated).toBe(true);
    expect(long?.answer?.body?.[0]?.text.length).toBeLessThanOrEqual(DETAILS_LIMITS.answerText);
    expect(JSON.stringify(long).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
  });

  test("counts only a question whose name is the page's title or main heading, or one a hint tied", () => {
    const main = question({ acceptedAnswer: answer(2, 5) });
    expect(read(qaPage(main), page(PAGE, ["Kettles - Ask Example"]))).toBeUndefined();
    expect(read(qaPage(main), { address: PAGE })).toBeUndefined();
    expect(read(qaPage(main), { ...page(PAGE, ["Something else"]), tied: new Set([main]) })).toMatchObject({ type: "question" });
  });

  test("ties a question by its title equal to the document's title without a site's name, a section, or a tag, or to a main heading, never by containment", () => {
    const main = question({ acceptedAnswer: answer(2, 5) });
    for (const title of [TITLE, `${TITLE} - Ask Example`, `kettles - ${TITLE} - Ask Example`, `Ask Example | ${TITLE}`, `${TITLE} - Kettles - Ask Example`, `${TITLE} – Ask Example`]) {
      expect(read(qaPage(main), page(PAGE, [title])), title).toMatchObject({ type: "question" });
    }
    expect(read(qaPage(main), { address: PAGE, title: "Ask Example", titles: ["Ask Example", TITLE] })).toMatchObject({ type: "question" });
    const short = question({ name: "Why" });
    expect(read(qaPage(short), page(PAGE, ["Why I stopped using oil lanterns"]))).toBeUndefined();
    expect(read(qaPage(question({ name: "Oil" })), page(PAGE, ["Oil lanterns: a history"]))).toBeUndefined();
    expect(read(qaPage(main), page(PAGE, [`${TITLE} And Why It Matters - Ask Example`]))).toBeUndefined();
  });

  test("counts only a question the page declares: a QAPage's main entity, the page's main entity, or one naming the page as its own", () => {
    expect(read([question()])).toBeUndefined();
    expect(read([{ "@type": "BlogPosting", headline: TITLE }, question()])).toBeUndefined();
    expect(read([{ "@type": "WebPage", mainEntity: question() }])).toMatchObject({ type: "question" });
    expect(read([question({ mainEntityOfPage: PAGE })])).toMatchObject({ type: "question" });
    expect(read([question({ mainEntityOfPage: "https://ask.example/questions/1/another" })])).toBeUndefined();
    expect(read([{ "@type": "Recipe", name: TITLE, recipeIngredient: ["tea"] }, question({ name: TITLE })])).toBeUndefined();
    const bare = question();
    expect(read([bare], { ...page(), tied: new Set([bare]) })).toMatchObject({ type: "question" });
  });

  test("gives none for an FAQ page, a page of several questions, or a question a transaction names", () => {
    const faq = [{ "@type": "FAQPage", mainEntity: [question(), question({ name: "Is it safe?" })] }];
    expect(schemaReads(faq, page())).toMatchObject({ faq: true });
    expect(read(faq)).toBeUndefined();
    expect(read([{ "@type": "FAQPage" }, ...qaPage(question())])).toBeUndefined();
    expect(read([question(), question({ name: "Is it safe?" })])).toBeUndefined();
    expect(read([...qaPage(question()), question({ name: "A related question" })])).toMatchObject({ type: "question" });
    expect(read([{ "@type": "Order", orderedItem: question() }])).toBeUndefined();
  });

  test("leaves the page's other reads as they are", () => {
    const article = { "@type": "Article", headline: TITLE, author: { "@type": "Person", name: "Wren Holloway" } };
    const reads = schemaReads([article, ...qaPage(question())], page());
    expect(reads?.read?.details.type).toBe("article");
    expect(reads?.question?.type).toBe("question");
    expect(schemaReads([article], page())?.question).toBeUndefined();
  });
});

describe("a question's page text", () => {
  const details = prepareDetails({
    type: "question",
    body: [{ text: "Why does it whistle twice?" }, { text: "kettle.boil()\n    .whistle()\n\tdone()", code: true }],
    answer: { body: [{ text: "The lid rattles first." }] },
  }) as QuestionDetails;

  const QUESTION = "Why does it whistle twice?\n\nkettle.boil()\n    .whistle()\n\tdone()";
  const ANSWER = "The lid rattles first.";

  test("is the question's text, then the answer's, with each code block's lines as they are between blank lines", () => {
    expect(questionPageText(details)).toBe(`${QUESTION}\n\n${ANSWER}`);
    expect(questionPageText(details)).not.toContain("\u00A0");
  });

  test("is the question's and the answer's text alone only when the reader found none", () => {
    expect(detailsPageText(details, "", false)).toBe(questionPageText(details));
    expect(detailsPageText(details, "", true)).toBe(questionPageText(details));
  });

  test("puts what the reader's text lacks of the question and the answer before it, and keeps the reader's text whole", () => {
    expect(detailsPageText(details, "Short.", true)).toBe(`${QUESTION}\n\n${ANSWER}\nShort.`);
    const other = `${QUESTION}\nAnother answer, which the reader chose.\n${"More words here. ".repeat(40).trim()}`;
    expect(detailsPageText(details, other, true)).toBe(`${ANSWER}\n\n${other}`);
    const both = `Kettles\n${QUESTION}\nAnother answer.\n${ANSWER}\nShare`;
    expect(detailsPageText(details, both, false)).toBe(both);
    expect(detailsPageText(details, "Short.", true)).not.toContain("\u00A0");
  });

  test("finds the question and the answer in the reader's text whatever its whitespace", () => {
    const spaced = "Why  does it\nwhistle twice?\u00A0kettle.boil()\n.whistle() done()\nThe lid\nrattles first.";
    expect(detailsPageText(details, spaced, true)).toBe(preparePageText(spaced, true));
  });

  test("counts a long text as held when the reader's text holds its start, so the reader's whole answer stays past the answer's cap", () => {
    const words = (word: string, count: number) => Array.from({ length: count }, (_, i) => `${word}${i}`).join(" ");
    const long = prepareDetails({
      type: "question",
      body: [{ text: words("ask", 3_000) }],
      answer: { body: [{ text: words("reply", 3_000) }], accepted: true },
    }) as QuestionDetails;
    expect(long.answer?.truncated).toBe(true);
    const reader = `${words("ask", 3_000)}\n${words("reply", 3_000)}`;
    expect(detailsPageText(long, reader, true)).toBe(reader);
  });

  test("keeps each line's spacing and the blank lines between lines with stored, and drops every whitespace that starts a line without it", () => {
    expect(normalizePageText("    indented  line \n\n next")).toBe("indented line\nnext");
    expect(normalizePageText("    indented  line \n\nnext ", true)).toBe("    indented  line\n\nnext");
    expect(normalizePageText("\u00A0\u00A0indented\n\tnext\n \u00A0last", true)).toBe("  indented\n\tnext\n  last");
    expect(normalizePageText("   \n  a\n b\n \n", true)).toBe("  a\n b");
    expect(normalizePageText(`${" ".repeat(200)}deep`, true)).toBe(`${" ".repeat(MAX_INDENT)}deep`);
    expect(preparePageText(preparePageText("  x  y\n\n\n    z", true), true)).toBe("  x  y\n\n\n    z");
    expect(detailsPageText(undefined, "  a", false)).toBe("  a");
  });
});
