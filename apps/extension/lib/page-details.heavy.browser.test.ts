// These hostile pages take over 600 MB in the browser, so they run in a
// browser page of their own (`*.heavy.browser.test.ts`).
import { DETAILS_LIMITS, DETAILS_MAX_LENGTH } from "@bkmrk/core";
import { normalizeAddress } from "@bkmrk/core/address";
import { MAX_TEXT_LENGTH, SNIPPET_CUT_LINE, storedLength } from "@bkmrk/core/page-text";
import { SNIPPET_CUT_LINE as READER_CUT_LINE } from "@bkmrk/ui";
import { afterEach, describe, expect, test } from "vitest";
import { captureReader } from "./capture-read.ts";
import { load, read, unload } from "./page-details-testing.ts";
import type { PageCapture } from "./protocol.ts";

afterEach(unload);

describe("questions, from markup reduced from real pages", () => {
  test("hostile questions: 10,000 answers, a 10 MB answer, markup and invisible characters, code with fences and tags, huge scores, and an answer of another question", async () => {
    const ld = (data: unknown) => `<!DOCTYPE html><html><head><title>Kettle?</title><script type="application/ld+json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script></head><body><h1>Kettle?</h1></body></html>`;
    const answers = Array.from({ length: 10_000 }, (_, i) => ({ "@type": "Answer", text: `A${i}`, upvoteCount: i % 101 }));
    const many = await read(ld({ "@type": "QAPage", mainEntity: { "@type": "Question", name: "Kettle?", text: "Q", suggestedAnswer: answers } }), "https://ask.example/q/1");
    expect(many).toMatchObject({ type: "question", answer: { score: 100 } });
    // A JSON-LD script stops at 512 KB, so the 10 MB answer is microdata.
    const answer = `<div itemprop="acceptedAnswer" itemscope itemtype="https://schema.org/Answer"><div itemprop="text"><p>${"tea ".repeat(2_500_000)}</p></div></div>`;
    const huge = await read(`<!DOCTYPE html><html><head><title>Kettle?</title></head><body itemscope itemtype="https://schema.org/QAPage"><div itemprop="mainEntity" itemscope itemtype="https://schema.org/Question"><h1 itemprop="name">Kettle?</h1><div itemprop="text"><p>Q</p></div>${answer}</div></body></html>`, "https://ask.example/q/1");
    expect(huge?.type === "question" && huge.answer?.truncated).toBe(true);
    expect(JSON.stringify(huge).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    const hostile = await read(
      ld({
        "@type": "QAPage",
        mainEntity: {
          "@type": "Question",
          name: "Kettle?",
          text: "<p>Why‮ does​ it <b>ring</b>?</p><pre>```html\n&lt;script&gt;alert(1)&lt;/script&gt;\n```</pre>",
          author: { "@type": "Person", name: "https://evil.example/u/1" },
          upvoteCount: "99999999999999999",
          answerCount: -4,
          acceptedAnswer: { "@type": "Answer", text: "Other", parentItem: { "@type": "Question", name: "Another?", url: "https://ask.example/q/2" } },
          suggestedAnswer: { "@type": "Answer", text: "Mine", upvoteCount: -3 },
        },
      }),
      "https://ask.example/q/1",
    );
    expect(hostile).toEqual({ type: "question", body: [{ text: "Why does it ring?" }, { text: "```html\n<script>alert(1)</script>\n```", code: true }], answer: { body: [{ text: "Mine" }], score: -3 } });
  });
});

describe("discussions, from markup reduced from real pages", () => {
  test("hostile threads: 10,000 replies, a 10 MB opening post, markup and invisible characters, huge and negative counts, another thread's posting, and several main entities", async () => {
    const ld = (data: unknown, title = "Bench?") => `<!DOCTYPE html><html><head><title>${title}</title><script type="application/ld+json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script></head><body><h1>${title}</h1></body></html>`;
    const thread = (fields: Record<string, unknown> = {}) => ({ "@type": "DiscussionForumPosting", headline: "Bench?", url: "https://forum.example/t/1", text: "Which bench?", author: { "@type": "Person", name: "Tamsin Reed" }, ...fields });
    // Short replies, so the script stays under the 512 KB a JSON-LD script may hold.
    const replies = Array.from({ length: 10_000 }, (_, i) => ({ "@type": "Comment", text: `R${i}` }));
    expect(await read(ld({ "@graph": [thread({ comment: replies, commentCount: 10_000 })] }), "https://forum.example/t/1")).toMatchObject({ type: "discussion", comments: 10_000 });
    const huge = await read(`<!DOCTYPE html><html><head><title>Bench?</title></head><body><div itemscope itemtype="https://schema.org/DiscussionForumPosting"><link itemprop="url" href="https://forum.example/t/1"><h1 itemprop="headline">Bench?</h1><div itemprop="text"><p>${"sawdust ".repeat(1_300_000)}</p></div></div></body></html>`, "https://forum.example/t/1");
    expect(huge?.type === "discussion" && huge.truncated).toBe(true);
    expect(huge?.type === "discussion" && huge.body?.[0]?.text.length).toBeLessThanOrEqual(DETAILS_LIMITS.discussionText);
    expect(JSON.stringify(huge).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    const hostile = await read(
      ld({ "@graph": [thread({ text: "<p>Which\u202E bench\u200B <b>is</b> best?</p><script>alert(1)</script>", author: { "@type": "Person", name: "https://evil.example/u/1" }, commentCount: -4, upvoteCount: "99999999999999999", sharedContent: "https://forum.example/t/2" })] }),
      "https://forum.example/t/1",
    );
    expect(hostile).toEqual({ type: "discussion", body: [{ text: "Which bench is best?" }] });
    expect(await read(ld({ "@graph": [thread({ url: "https://forum.example/t/2" })] }), "https://forum.example/t/1")).toBeUndefined();
    expect(await read(ld({ "@type": "WebPage", mainEntity: [thread(), thread({ headline: "Bench?", text: "Other" })] }), "https://forum.example/t/1")).toBeUndefined();
  });
});

describe("snippets, from markup reduced from real pages", () => {
  const GIST = "https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f";
  const file = (i: number, code: string) =>
    `<div class="file"><div class="file-header"><div class="file-actions"><a href="/ana-ferro/3f9c2a7e1b4d5c6a8e0f/raw/0f1e/f${i}.txt">Raw</a></div><strong class="gist-blob-name">f${i}.txt</strong></div><div itemprop="text" class="blob-wrapper data type-text"><table class="highlight"><tr><td class="blob-code">${code}</td></tr></table></div></div>`;
  const gist = (files: string) =>
    `<!DOCTYPE html><html><head><title>f0.txt</title><meta name="route-pattern" content="/:user_id/:gist_id(.:format)"><meta name="route-action" content="show"></head><body><div class="gisthead"><div><h1><span class="author"><a href="/ana-ferro">ana-ferro</a></span><strong itemprop="name"><a href="/ana-ferro/3f9c2a7e1b4d5c6a8e0f">f0.txt</a></strong></h1></div></div><div class="gist-content"><div class="js-gist-file-update-container">${files}</div></div></body></html>`;
  const text = async (html: string) => (captureReader(await load(html), () => GIST)(normalizeAddress(GIST) as string, "text", undefined) as PageCapture | null)?.text;

  test("a gist of 1,500 files keeps its first 20 and counts the rest, one of 10,000 files or of a 10 MB file is past the reader's limits", async () => {
    // Ten elements a file, so 1,500 files stay under the reader's limit of 20,000 elements.
    const many = await read(gist(Array.from({ length: 1_500 }, (_, i) => file(i, `line ${i}`)).join("")), GIST);
    expect(many?.type === "snippet" && many.files?.map((entry) => entry.name)).toEqual(Array.from({ length: DETAILS_LIMITS.files }, (_, i) => `f${i}.txt`));
    expect(many?.type === "snippet" && many.moreFiles).toBe(1_500 - DETAILS_LIMITS.files);
    expect(JSON.stringify(many).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    unload();
    const tenThousand = gist(Array.from({ length: 10_000 }, (_, i) => file(i, `line ${i}`)).join(""));
    expect(await read(tenThousand, GIST)).toBeUndefined();
    expect(await text(tenThousand)).toBe("");
    unload();
    const huge = gist(file(0, "x = 1\n".repeat(1_700_000)));
    expect(await read(huge, GIST)).toEqual({ type: "snippet", owner: "ana-ferro", files: [{ name: "f0.txt", lines: 1 }] });
    expect(await text(huge)).toBe("");
  });

  test("a gist's files past the page text's limits are cut at a word end, with a line that says so", async () => {
    const code = Array.from({ length: 20_000 }, (_, i) => `  call(${i});`).join("\n");
    const kept = (await text(gist(file(0, code) + file(1, "after()")))) ?? "";
    expect(kept.startsWith("f0.txt\n\n  call(0);\n  call(1);")).toBe(true);
    expect(kept.endsWith(`\n\n${SNIPPET_CUT_LINE}`)).toBe(true);
    expect(storedLength(kept)).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(kept).not.toContain("after()");
  });

  test("the reader knows the cut line the page text ends with", () => {
    expect(READER_CUT_LINE).toBe(SNIPPET_CUT_LINE);
  });
});
