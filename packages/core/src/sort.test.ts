import { expect, test } from "vitest";
import type { Id } from "./id.ts";
import { compareCodePoints, compareListed, titleKey, TITLE_KEY_LENGTH, type SortFields } from "./sort.ts";

test("titleKey folds case, diacritics, compatibility forms, and whitespace, and cuts at a code point", () => {
  expect(titleKey("  Éclair\u00a0 Recipes ")).toBe("eclair recipes");
  expect(titleKey("ÉCLAIR")).toBe(titleKey("eclair"));
  expect(titleKey("Äpfel")).toBe("apfel");
  expect(titleKey("Ｆｕｌｌ ﬁle")).toBe("full file");
  expect(titleKey("İstanbul")).toBe("istanbul");
  expect(titleKey("Straße")).toBe("straße");
  expect(titleKey(" \u0301 ")).toBe("");
  const long = "😀".repeat(TITLE_KEY_LENGTH + 5);
  expect([...titleKey(long)]).toHaveLength(TITLE_KEY_LENGTH);
  expect(titleKey(long)).not.toMatch(/\p{Cs}/u);
});

test("compareCodePoints orders by code point, as UTF-8 bytes order, a supplementary character after the rest of the BMP", () => {
  const words = ["\u{1f600}", "\uffff", "a", "ab", "z", "\u00e9", "\ue000", ""];
  const points = (text: string) => [...text].map((point) => point.codePointAt(0) as number);
  const byPoints = [...words].sort((a, b) => {
    const [x, y] = [points(a), points(b)];
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
    return x.length - y.length;
  });
  expect([...words].sort(compareCodePoints)).toEqual(byPoints);
  expect(["\uffff", "\u{1f600}"].sort()).toEqual(["\u{1f600}", "\uffff"]);
});

test("each list order breaks ties by save time, newest first, then the greater id, and puts empty keys last", () => {
  const row = (id: string, created: number, changed: number, title: string, site: string): SortFields => ({ id: id as Id, created, changed, title, site });
  const rows = [row("a", 1, 5, "beta", "b.test"), row("b", 2, 5, "", "a.test"), row("c", 2, 9, "alpha", ""), row("d", 1, 1, "beta", "a.test")];
  const order = (sort: Parameters<typeof compareListed>[0]) => [...rows].sort(compareListed(sort)).map((item) => item.id);
  expect(order("newest")).toEqual(["c", "b", "d", "a"]);
  expect(order("best")).toEqual(order("newest"));
  expect(order("oldest")).toEqual(["a", "d", "b", "c"]);
  expect(order("changed")).toEqual(["c", "b", "a", "d"]);
  expect(order("title")).toEqual(["c", "d", "a", "b"]);
  expect(order("site")).toEqual(["b", "d", "a", "c"]);
});
