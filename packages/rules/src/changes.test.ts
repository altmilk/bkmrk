import { prepareDetails } from "@bkmrk/core";
import { describe, expect, test } from "vitest";
import { CHANGE_LIMITS, checkChanges } from "./changes.ts";
import { DEFAULT_LIMITS } from "./contract.ts";
import { testView } from "./test-helpers.ts";
import { parseRunRequest, parseRunResults } from "./wire.ts";

describe("checkChanges", () => {
  test("normalizes what it accepts into stored form and drops paths that repeat one ignoring case", () => {
    expect(
      checkChanges({
        addTags: ["  Code ", "code", "Ünïcode"],
        removeTags: ["old"],
        title: " A\ntitle ",
        notes: "line 1\nline 2",
        address: "HTTPS://Example.COM/path?b=2#x",
        archived: true,
        collection: "Repos",
        addCollections: [["Reading", "Later"], "repos", ["reading", "LATER"]],
        removeCollections: ["Inbox"],
      }),
    ).toEqual({
      ok: true,
      changes: {
        addTags: ["code", "ünïcode"],
        removeTags: ["old"],
        title: "A title",
        notes: "line 1\nline 2",
        address: "https://example.com/path?b=2#x",
        archived: true,
        addCollections: [["Repos"], ["Reading", "Later"]],
        removeCollections: [["Inbox"]],
      },
    });
  });

  test("treats undefined, null, and empty lists as no change", () => {
    expect(checkChanges(undefined)).toEqual({ ok: true, changes: {} });
    expect(checkChanges(null)).toEqual({ ok: true, changes: {} });
    expect(checkChanges({ addTags: [], removeCollections: [] })).toEqual({ ok: true, changes: {} });
  });

  test.each<[string, unknown, string]>([
    ["a non-object", 5, "the result must be an object of changes"],
    ["a list", [], "the result must be an object of changes"],
    ["an unknown field", { text: "x" }, "the result has an unknown field: text"],
    ["a __proto__ field", JSON.parse('{"__proto__": {"x": 1}}'), "the result has an unknown field: __proto__"],
    ["a tag that isn't a string", { addTags: ["a", 1] }, "addTags[1] must be a string"],
    ["an empty tag", { addTags: ["  "] }, "addTags[0]"],
    ["too many tags", { addTags: Array.from({ length: CHANGE_LIMITS.tags + 1 }, (_, i) => `t${i}`) }, `addTags must hold at most ${CHANGE_LIMITS.tags} tags`],
    ["a tag both added and removed", { addTags: ["A"], removeTags: ["a"] }, "addTags and removeTags both name the tag a"],
    ["a long title", { title: "x".repeat(CHANGE_LIMITS.titleLength + 1) }, `title must be at most ${CHANGE_LIMITS.titleLength} characters`],
    ["a non-web address", { address: "javascript:alert(1)" }, "address must be an http or https address"],
    ["an archived flag that isn't a boolean", { archived: "yes" }, "archived must be true or false"],
    ["an empty path", { addCollections: [[]] }, "addCollections[0] must hold at least one name"],
    ["a deep path", { collection: Array.from({ length: CHANGE_LIMITS.pathDepth + 1 }, () => "a") }, `collection must hold at most ${CHANGE_LIMITS.pathDepth} names`],
    ["an empty collection name", { addCollections: ["ok", ["a", " "]] }, "addCollections[1][1]"],
    ["a collection both added and removed", { collection: "A", removeCollections: [["A"]] }, 'the bookmark can\'t be added to and removed from ["A"]'],
    ["a collection added and removed in another case", { collection: ["Work", "Repos"], removeCollections: [["work", "repos"]] }, 'the bookmark can\'t be added to and removed from ["Work","Repos"]'],
    ["remove with other changes", { remove: true, addTags: ["a"] }, "remove can't be combined with other changes: addTags"],
  ])("rejects %s, naming the field", (_what, value, message) => {
    const checked = checkChanges(value);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.message).toContain(message);
  });

  test("counts collection and addCollections together", () => {
    const refs = Array.from({ length: CHANGE_LIMITS.collections }, (_, i) => `c${i}`);
    expect(checkChanges({ addCollections: refs }).ok).toBe(true);
    expect(checkChanges({ collection: "extra", addCollections: refs })).toEqual({
      ok: false,
      message: `collection and addCollections together must name at most ${CHANGE_LIMITS.collections} collections`,
    });
  });

  test("accepts remove alone, and remove: false as no change", () => {
    expect(checkChanges({ remove: true })).toEqual({ ok: true, changes: { remove: true } });
    expect(checkChanges({ remove: false, archived: false })).toEqual({ ok: true, changes: { archived: false } });
  });
});

describe("parseRunResults", () => {
  const output = { logs: [], logsTruncated: false, stats: { cpuMs: 1, wallMs: 1, memoryBytes: 1, fetches: 0 } };

  test("checks each result's changes again and returns them in stored form", () => {
    expect(parseRunResults([{ ok: true, changes: { addTags: ["Code"] }, ...output }], 1, DEFAULT_LIMITS)).toEqual([{ ok: true, changes: { addTags: ["code"] }, ...output }]);
  });

  test.each<[string, unknown, number]>([
    ["changes no rule may return", [{ ok: true, changes: { text: "page text" }, ...output }], 1],
    ["changes that don't validate", [{ ok: true, changes: { remove: true, title: "x" }, ...output }], 1],
    ["changes that aren't an object", [{ ok: true, changes: null, ...output }], 1],
    ["an unknown error kind", [{ ok: false, error: { kind: "other", message: "" }, ...output }], 1],
    ["an extra field", [{ ok: true, changes: {}, ...output, extra: 1 }], 1],
    ["fewer results than bookmarks", [{ ok: true, changes: {}, ...output }], 2],
    ["something that isn't a list", { 0: { ok: true, changes: {}, ...output } }, 1],
  ])("rejects %s", (_what, value, expected) => {
    expect(parseRunResults(value, expected, DEFAULT_LIMITS)).toBeUndefined();
  });

  test("rejects results over the session's limits that fit the largest limits", () => {
    const limits = { ...DEFAULT_LIMITS, logLines: 2, logLength: 10, fetchCount: 1, resultLength: 30 };
    const line = (text: string) => ({ level: "log", text });
    const fits = { ok: true, changes: { title: "a".repeat(10) }, logs: [line("12345"), line("12345")], logsTruncated: false, stats: { ...output.stats, fetches: 1 } };
    expect(parseRunResults([fits], 1, limits)).toHaveLength(1);
    for (const over of [
      { ...fits, logs: [line("1"), line("2"), line("3")] },
      { ...fits, logs: [line("123456"), line("12345")] },
      { ...fits, stats: { ...fits.stats, fetches: 2 } },
      { ...fits, changes: { title: "a".repeat(20) } },
      { ok: false, error: { kind: "runtime", message: "x" }, logs: [line("12345678901")], logsTruncated: false, stats: output.stats },
    ]) {
      expect(parseRunResults([over], 1, limits), JSON.stringify(over)).toBeUndefined();
    }
  });
});

describe("parseRunRequest", () => {
  const request = { source: "export default () => {}", views: [testView()], permissions: ["network"], limits: { cpuMs: 100 } };

  test("accepts a request", () => {
    expect(parseRunRequest(request)).toEqual(request);
  });

  test("accepts a view of a question an import fitted to the details' size cap", () => {
    const raw = {
      type: "question",
      body: [{ text: `${'"'.repeat(9_000)} end` }],
      answer: { body: [{ text: `${'"'.repeat(9_000)} a` }], author: "Ivo Marsh", score: 3, accepted: true },
      answers: 4,
      score: 2,
    };
    const imported = prepareDetails(raw, "https://ask.example/questions/1");
    expect(imported).toMatchObject({ type: "question", answer: { truncated: true } });
    const fitted = { ...request, views: [{ ...testView(), type: "question", details: imported }] };
    expect(parseRunRequest(JSON.parse(JSON.stringify(fitted)))).toEqual(fitted);
  });

  test.each<[string, unknown]>([
    ["an unknown field", { ...request, extra: 1 }],
    ["a view with an unknown field", { ...request, views: [{ ...testView(), extra: 1 }] }],
    ["a view without a field", { ...request, views: [{ ...testView(), title: undefined }] }],
    ["an unknown permission", { ...request, permissions: ["tabs"] }],
    ["an unknown limit", { ...request, limits: { other: 1 } }],
    ["a limit over its maximum", { ...request, limits: { cpuMs: 60_001 } }],
    ["a limit below 1", { ...request, limits: { memoryBytes: 0 } }],
    ["a source over the maximum length", { ...request, source: "x".repeat(1_000_001) }],
  ])("rejects %s", (_what, value) => {
    expect(parseRunRequest(value)).toBeUndefined();
  });
});
