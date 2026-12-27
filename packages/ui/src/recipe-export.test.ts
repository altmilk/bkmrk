import { describe, expect, test } from "vitest";
import type { RecipeDetails } from "./details.ts";
import { cookFileName, cooklangText, parseIngredient, recipeCooklang, recipeMarkdown, type Ingredient } from "./recipe-export.ts";

describe("parseIngredient", () => {
  const LINES: [string, Ingredient | undefined][] = [
    ["2 cups flour", { name: "flour", quantity: "2", unit: "cups" }],
    ["1 cup red lentils", { name: "red lentils", quantity: "1", unit: "cup" }],
    ["½ tsp turmeric", { name: "turmeric", quantity: "1/2", unit: "tsp" }],
    ["1½ cups milk", { name: "milk", quantity: "1.5", unit: "cups" }],
    ["2 ½ cups flour", { name: "flour", quantity: "2.5", unit: "cups" }],
    ["1 1/2 cups flour", { name: "flour", quantity: "1.5", unit: "cups" }],
    ["1 1/3 cups sugar", { name: "sugar", quantity: "4/3", unit: "cups" }],
    ["⅓ cup sugar", { name: "sugar", quantity: "1/3", unit: "cup" }],
    ["¾ cup butter, softened", { name: "butter", quantity: "3/4", unit: "cup", note: "softened" }],
    ["2/3 cup lemon juice", { name: "lemon juice", quantity: "2/3", unit: "cup" }],
    ["1–2 tbsp maple syrup", { name: "maple syrup", quantity: "1-2", unit: "tbsp" }],
    ["2-3 cloves garlic", { name: "garlic", quantity: "2-3", unit: "cloves" }],
    ["1 to 2 cups stock", { name: "stock", quantity: "1-2", unit: "cups" }],
    ["1 (14 oz) can tomatoes", { name: "tomatoes", quantity: "1", unit: "can", note: "14 oz" }],
    ["2 (15 oz) cans black beans, drained and rinsed", { name: "black beans", quantity: "2", unit: "cans", note: "15 oz, drained and rinsed" }],
    ["3 cups (720 ml) water", { name: "water", quantity: "3", unit: "cups", note: "720 ml" }],
    ["3/4 cup (1.5 sticks) butter", { name: "butter", quantity: "3/4", unit: "cup", note: "1.5 sticks" }],
    ["salt to taste", { name: "salt", note: "to taste" }],
    ["Salt and pepper, to taste", { name: "Salt and pepper", note: "to taste" }],
    ["Fresh parsley, for garnish", { name: "Fresh parsley", note: "for garnish" }],
    ["salt", { name: "salt" }],
    ["a pinch of salt", { name: "salt", quantity: "1", unit: "pinch" }],
    ["a lemon", { name: "a lemon" }],
    ["Juice of half a lemon", { name: "Juice of half a lemon" }],
    ["4 eggs", { name: "eggs", quantity: "4" }],
    ["2 large eggs, beaten", { name: "large eggs", quantity: "2", note: "beaten" }],
    ["1 small onion, diced", { name: "small onion", quantity: "1", note: "diced" }],
    ["500 g bread flour", { name: "bread flour", quantity: "500", unit: "g" }],
    ["100ml milk", { name: "milk", quantity: "100", unit: "ml" }],
    ["1.5 kg chicken thighs", { name: "chicken thighs", quantity: "1.5", unit: "kg" }],
    ["1,5 kg potatoes", { name: "potatoes", quantity: "1.5", unit: "kg" }],
    ["8 oz. cream cheese, softened", { name: "cream cheese", quantity: "8", unit: "oz", note: "softened" }],
    ["2 tablespoons olive oil", { name: "olive oil", quantity: "2", unit: "tablespoons" }],
    ["1 tbsp. soy sauce", { name: "soy sauce", quantity: "1", unit: "tbsp" }],
    ["1 lb ground beef", { name: "ground beef", quantity: "1", unit: "lb" }],
    ["2 cups all-purpose flour (spooned and leveled)", { name: "all-purpose flour", quantity: "2", unit: "cups", note: "spooned and leveled" }],
    ["3 ripe avocados", { name: "ripe avocados", quantity: "3" }],
    ["1 lime, juiced", { name: "lime", quantity: "1", note: "juiced" }],
    ["1/4 cup chopped cilantro", { name: "chopped cilantro", quantity: "1/4", unit: "cup" }],
    ["10 g salt", { name: "salt", quantity: "10", unit: "g" }],
    ["2 cloves garlic - minced", { name: "garlic", quantity: "2", unit: "cloves", note: "minced" }],
    ["1 x 400g tin tomatoes", { name: "400g tin tomatoes", quantity: "1" }],
    ["12", { name: "12" }],
    ["1 can", { name: "can", quantity: "1" }],
    ["For the sauce:", undefined],
    ["", undefined],
  ];

  test.each(LINES)("%s", (line, expected) => {
    expect(parseIngredient(line)).toEqual(expected);
  });
});

describe("cooklangText", () => {
  test("turns every character that starts Cooklang markup into a lookalike", () => {
    expect(cooklangText("Mix @flour with #bowl for ~{5%min}")).toBe("Mix ＠flour with ＃bowl for ～｛5％min｝");
    expect(cooklangText("Stir -- then rest [- covered -]")).toBe("Stir -‐ then rest [‐ covered -]");
    expect(cooklangText("---")).toBe("-‐-");
    expect(cooklangText(">> servings: 4")).toBe("＞> servings: 4");
    expect(cooklangText("> a note")).toBe("＞ a note");
    expect(cooklangText("= Dough")).toBe("＝ Dough");
    expect(cooklangText("ends with \\")).toBe("ends with ＼");
    expect(cooklangText("Bake at 200 °C, 50% humidity.")).toBe("Bake at 200 °C, 50％ humidity.");
    expect(cooklangText("Plain text stays")).toBe("Plain text stays");
  });
});

const dal: RecipeDetails = {
  type: "recipe",
  name: "Weeknight Dal",
  description: "Red lentils with turmeric.",
  authors: ["Priya Rao"],
  yield: "4 servings",
  prep: { minutes: 10 },
  cook: { minutes: 35 },
  total: { minutes: 45 },
  ingredients: ["1 cup red lentils", "½ tsp turmeric", "salt to taste", "For the tadka:", "2 cloves garlic, sliced"],
  steps: ["Rinse the lentils.", "Simmer 25 minutes with the turmeric.", "Fry the garlic @ 180 °C -- watch it.", "Pour it over."],
  sections: [
    { name: "Dal", start: 0 },
    { name: "Tadka", start: 2 },
  ],
  cuisine: ["Indian"],
  category: ["Dinner"],
  keywords: ["dal", "lentils"],
};
const source = { title: "Dal | Example Kitchen", address: "https://example.com/dal?x=1" };

test("recipeCooklang writes the metadata in front matter, each ingredient line with the line in a comment, and the steps under their sections", () => {
  expect(recipeCooklang(dal, source)).toBe(`---
title: "Weeknight Dal"
source: "https://example.com/dal?x=1"
author: "Priya Rao"
servings: 4
prep time: 10m
cook time: 35m
time required: 45m
cuisine: ["Indian"]
course: ["Dinner"]
tags: ["dal","lentils"]
description: "Red lentils with turmeric."
---

= Ingredients

-- 1 cup red lentils
@red lentils{1%cup}

-- ½ tsp turmeric
@turmeric{1/2%tsp}

-- salt to taste
@salt{}(to taste)

-- For the tadka:
> For the tadka:

-- 2 cloves garlic, sliced
@garlic{2%cloves}(sliced)

= Dal

Rinse the lentils.

Simmer 25 minutes with the turmeric.

= Tadka

-- Fry the garlic @ 180 °C -- watch it.
Fry the garlic ＠ 180 °C -‐ watch it.

Pour it over.
`);
});

test("recipeCooklang keeps a yield and times that aren't numbers as the page wrote them, and escapes names and notes", () => {
  const cook = recipeCooklang(
    { type: "recipe", yield: "16 bars", total: { minutes: 90 }, cook: { text: "about an hour" }, ingredients: ["2 cups flour {sifted} (or more)", "1 @home egg"], steps: ["Bake."] },
    { title: "Bars: the best", address: "https://example.com/" },
  );
  expect(cook).toContain('title: "Bars: the best"\n');
  expect(cook).toContain('yield: "16%bars"\n');
  expect(cook).toContain('cook time: "about an hour"\n');
  expect(cook).toContain("time required: 1h30m\n");
  expect(cook).toContain("-- 2 cups flour {sifted} (or more)\n@flour ｛sifted｝{2%cups}(or more)");
  expect(cook).toContain("-- 1 @home egg\n@＠home egg{1}");
  expect(cook).toContain("= Steps\n\nBake.\n");
  expect(recipeCooklang({ type: "recipe", yield: "1 loaf" }, source)).toContain('yield: "1%loaf"');
  expect(recipeCooklang({ type: "recipe", yield: "Serves 4–6" }, source)).toContain('yield: "Serves 4–6"');
});

test("recipeCooklang writes no ingredient name that starts a modifier or a recipe's path or holds an alias, and keeps each line in its comment", () => {
  const lines = ["./../../secret/Other recipe", "2 cups ./x", "-salt", "?pepper", "&onion", "+garlic", "flour|sugar", "1 cup milk|poison"];
  const cook = recipeCooklang({ type: "recipe", ingredients: lines }, source);
  for (const line of lines) expect(cook).toContain(`-- ${line}\n@`);
  expect(cook).toContain("\n@．/../../secret/Other recipe{}\n");
  expect(cook).toContain("\n@．/x{2%cups}\n");
  expect(cook).toContain("\n@‐salt{}\n");
  expect(cook).toContain("\n@？pepper{}\n");
  expect(cook).toContain("\n@＆onion{}\n");
  expect(cook).toContain("\n@＋garlic{}\n");
  expect(cook).toContain("\n@flour｜sugar{}\n");
  expect(cook).toContain("\n@milk｜poison{1%cup}\n");
  for (const ingredient of cook.split("\n").filter((line) => line.startsWith("@"))) expect(ingredient).toMatch(/^@[^./\-?&+@][^|]*$/);
});

test("recipeMarkdown writes the title, the source, the facts, the ingredients as a list, and the steps numbered through their sections", () => {
  expect(recipeMarkdown(dal, source)).toBe(`# Weeknight Dal

<https://example.com/dal?x=1>

By Priya Rao

Yield: 4 servings · Prep: 10 min · Cook: 35 min · Total: 45 min

Red lentils with turmeric.

## Ingredients

- 1 cup red lentils
- ½ tsp turmeric
- salt to taste
- For the tadka:
- 2 cloves garlic, sliced

## Steps

### Dal

1. Rinse the lentils.
2. Simmer 25 minutes with the turmeric.

### Tadka

3. Fry the garlic \\@ 180 °C -- watch it.
4. Pour it over.
`);
  expect(recipeMarkdown({ type: "recipe", ingredients: ["*bold* [link](x) <b>", "- dash"], steps: ["1. first"] }, { title: "# Hash", address: "https://e.com/a>b" })).toBe(`# \\# Hash

<https://e.com/a%3Eb>

## Ingredients

- \\*bold\\* \\[link\\]\\(x\\) \\<b\\>
- \\- dash

## Steps

1. 1\\. first
`);
});

test("recipeMarkdown escapes fences, strikethrough, and entities, and keeps hostile text on its line", () => {
  const hostile: RecipeDetails = {
    type: "recipe",
    name: "~~~",
    authors: ["A ~~~"],
    ingredients: ["&#x202E;evil &amp; co", "1 tbsp ~timer{5%min}", "```js"],
    steps: ["Mix ~~struck~~ here", "~~~", "line\n# heading", "    indented"],
  };
  const markdown = recipeMarkdown(hostile, { title: "T", address: "https://x.example/" });
  expect(markdown).toContain("# \\~\\~\\~\n");
  expect(markdown).toContain("By A \\~\\~\\~\n");
  expect(markdown).toContain("- \\&\\#x202E;evil \\&amp; co\n- 1 tbsp \\~timer{5%min}\n- \\`\\`\\`js\n");
  expect(markdown).toContain("1. Mix \\~\\~struck\\~\\~ here\n2. \\~\\~\\~\n3. line \\# heading\n4. indented\n");
});

test("recipeMarkdown leaves no markup character of the page's text unescaped and starts no block inside a line, whatever the text", () => {
  const pieces = ["`", "~", "#", "=", "-", "+", "*", "_", "&", "&#x202E;", "1.", "2)", ">", "<", "\\", "|", "[", "]", "!", " ", "  ", "\n", "\t", "a", "b"];
  let seed = 7;
  const random = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
  const text = () => Array.from({ length: 1 + Math.floor(random() * 12) }, () => pieces[Math.floor(random() * pieces.length)]).join("");
  const markup = new Set(["\\", "`", "*", "_", "[", "]", "<", ">", "|", "~", "&"]);
  for (let run = 0; run < 2_000; run++) {
    const values = [text(), text(), text(), text()];
    const markdown = recipeMarkdown({ type: "recipe", name: values[0] as string, authors: [values[1] as string], ingredients: [values[2] as string], steps: [values[3] as string] }, { title: "T", address: "https://x.example/" });
    const lines = markdown.split("\n").filter((line) => line !== "" && !line.startsWith("<https:") && line !== "## Ingredients" && line !== "## Steps");
    expect(lines, markdown).toHaveLength(1 + values.slice(1).filter((value) => value.trim() !== "").length);
    for (const line of lines) {
      const content = line.replace(/^(?:# |By |- |1\. )/, "");
      expect(content, line).not.toMatch(/^\s/);
      if (/^(?:- |1\. )/.test(line)) expect(content, line).not.toMatch(/^(?:[#=+-]|\d+[.)](?: |$))/);
      for (let i = 0; i < content.length; i++) {
        if (content[i] === "\\") i++;
        else expect(markup.has(content[i] as string), line).toBe(false);
      }
    }
  }
});

test("cookFileName keeps the title without the characters file systems refuse", () => {
  expect(cookFileName("Weeknight Dal")).toBe("Weeknight Dal.cook");
  expect(cookFileName('Mom\'s "Best" Pie: 2/3 <done>?')).toBe("Mom's Best Pie 2 3 done.cook");
  expect(cookFileName("..\\..\\etc")).toBe("etc.cook");
  expect(cookFileName(" \u0000 ")).toBe("Recipe.cook");
  expect(cookFileName("x".repeat(300))).toBe(`${"x".repeat(100)}.cook`);
});

test("cookFileName puts _ before a name Windows reserves for a device", () => {
  for (const title of ["CON", "con", "Nul", "PRN", "aux", "COM1", "lpt9", "COM\u00B9", "CONIN$", "CON.v2", "nul .old", "CON?"]) {
    expect(cookFileName(title), title).toBe(`_${title.replace("?", "").trim()}.cook`);
  }
  for (const title of ["Console", "Nullabor Pie", "COM10", "Auxiliary Soup", "Bacon"]) expect(cookFileName(title), title).toBe(`${title}.cook`);
});

test("cookFileName cuts a long title without splitting a surrogate pair and removes direction controls", () => {
  expect(cookFileName(`${"x".repeat(99)}😀 soup`)).toBe(`${"x".repeat(99)}.cook`);
  expect(cookFileName(`${"x".repeat(98)}😀 soup`)).toBe(`${"x".repeat(98)}😀.cook`);
  expect(cookFileName(`${"x".repeat(98)}. soup`)).toBe(`${"x".repeat(98)}.cook`);
  for (let length = 90; length < 110; length++) {
    const name = cookFileName("😀".repeat(length));
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(name), String(length)).toBe(false);
    expect(name.length, String(length)).toBeLessThanOrEqual(100 + ".cook".length);
  }
  expect(cookFileName("Soup\u202Ekooc.exe")).toBe("Soup kooc.exe.cook");
});
