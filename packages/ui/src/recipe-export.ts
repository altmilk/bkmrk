// A recipe's details as Markdown and as Cooklang (https://cooklang.org/docs/spec/).
import { stepGroups, type Duration, type RecipeDetails } from "./details.ts";
import { safeFileName } from "./file-name.ts";
import { inline, linkTarget, recipeBlocks } from "./markdown.ts";

export interface RecipeSource {
  title: string;
  address: string;
}

export interface Ingredient {
  name: string;
  quantity?: string;
  unit?: string;
  note?: string;
}

const FRACTIONS: Record<string, string> = {
  "½": "1/2",
  "⅓": "1/3",
  "⅔": "2/3",
  "¼": "1/4",
  "¾": "3/4",
  "⅕": "1/5",
  "⅖": "2/5",
  "⅗": "3/5",
  "⅘": "4/5",
  "⅙": "1/6",
  "⅚": "5/6",
  "⅛": "1/8",
  "⅜": "3/8",
  "⅝": "5/8",
  "⅞": "7/8",
};

const UNITS = [
  "cups?",
  "c\\.?",
  "tablespoons?",
  "tbsps?\\.?",
  "tbs\\.?",
  "tbl\\.?",
  "teaspoons?",
  "tsps?\\.?",
  "fl\\.? oz\\.?",
  "fluid ounces?",
  "ounces?",
  "oz\\.?",
  "pounds?",
  "lbs?\\.?",
  "grams?",
  "g",
  "kilograms?",
  "kgs?",
  "milligrams?",
  "mg",
  "millilit(?:er|re)s?",
  "ml",
  "centilit(?:er|re)s?",
  "cl",
  "decilit(?:er|re)s?",
  "dl",
  "lit(?:er|re)s?",
  "l",
  "pints?",
  "pt\\.?",
  "quarts?",
  "qt\\.?",
  "gallons?",
  "gal\\.?",
  "pinch(?:es)?",
  "dash(?:es)?",
  "cloves?",
  "cans?",
  "tins?",
  "jars?",
  "bottles?",
  "sticks?",
  "slices?",
  "pieces?",
  "bunch(?:es)?",
  "sprigs?",
  "handfuls?",
  "packages?",
  "pkgs?\\.?",
  "packets?",
  "bags?",
  "heads?",
  "stalks?",
  "drops?",
  "cm",
  "mm",
  "inch(?:es)?",
  "sheets?",
  "envelopes?",
  "scoops?",
];
const UNIT = `(?:${UNITS.join("|")})`;
const NUMBER = String.raw`\d+\s+\d+/\d+|\d+/\d+|\d+(?:[.,]\d+)?`;
const AMOUNT = new RegExp(String.raw`^(?<amount>(?:${NUMBER})(?:\s*(?:-|–|—|to)\s*(?:${NUMBER}))?|an?\b|one\b)\s*(?:x\s+)?`, "i");
const SIZE = /^\((?<size>[^()]{1,40})\)\s*/;
const UNIT_START = new RegExp(String.raw`^(?<unit>${UNIT})(?=$|[\s,.(])\.?\s*(?:of\s+)?`, "i");
const TRAILING = /\s*,?\s*\b(?<note>to taste|as needed|as required|for (?:garnish|serving|frying|greasing|dusting)|optional)\.?$/i;

function asciiFractions(text: string): string {
  return text.replace(/(\d?)\s*([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/g, (_, whole: string, fraction: string) => `${whole === "" ? "" : `${whole} `}${FRACTIONS[fraction] as string}`).replace(/(\d)⁄(\d)/g, "$1/$2");
}

/** A quantity as Cooklang reads one: a mixed number becomes a decimal when it has one with up to three places, else a fraction. */
function quantityText(text: string): string {
  const range = text.split(/\s*(?:-|–|—|\bto\b)\s*/i);
  if (range.length === 2) return range.map(quantityText).join("-");
  const value = text.trim().replace(",", ".");
  if (/^(?:an?|one)$/i.test(value)) return "1";
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(value);
  if (mixed !== null) {
    const [whole, top, bottom] = [Number(mixed[1]), Number(mixed[2]), Number(mixed[3])];
    if (bottom === 0) return value;
    const exact = whole + top / bottom;
    return Number.isInteger(exact * 1000) ? String(exact) : `${whole * bottom + top}/${bottom}`;
  }
  return value;
}

/**
 * Reads an ingredient line: a quantity, a size in parentheses, a unit, the name
 * up to a comma or a parenthesis, and the rest as the note. Returns `undefined`
 * for a heading, such as "For the sauce:".
 */
export function parseIngredient(line: string): Ingredient | undefined {
  let rest = asciiFractions(line.trim());
  if (rest === "" || (/:$/.test(rest) && !/\d/.test(rest))) return undefined;
  const notes: string[] = [];
  let quantity: string | undefined;
  let unit: string | undefined;
  const amount = AMOUNT.exec(rest);
  const afterAmount = amount === null ? "" : rest.slice(amount[0].length);
  const sized = SIZE.exec(afterAmount);
  const afterSize = sized === null ? afterAmount : afterAmount.slice(sized[0].length);
  const unitMatch = UNIT_START.exec(afterSize);
  // "a" and "one" count as a quantity only before a unit: "a pinch of salt", not "a lemon".
  const numeric = amount !== null && /^\d/.test(amount.groups?.["amount"] ?? "");
  if (amount !== null && (numeric || unitMatch !== null) && (afterSize.length > 0 || numeric)) {
    quantity = quantityText(amount.groups?.["amount"] as string);
    if (sized !== null) notes.push(sized.groups?.["size"] as string);
    rest = afterSize;
    if (unitMatch !== null && afterSize.slice(unitMatch[0].length).trim() !== "") {
      unit = (unitMatch.groups?.["unit"] as string).replace(/\.$/, "");
      rest = afterSize.slice(unitMatch[0].length);
      const after = SIZE.exec(rest);
      if (after !== null && rest.slice(after[0].length).trim() !== "") {
        notes.push(after.groups?.["size"] as string);
        rest = rest.slice(after[0].length);
      }
    }
  } else {
    const trailing = TRAILING.exec(rest);
    if (trailing !== null && trailing.index > 0) {
      notes.push(trailing.groups?.["note"] as string);
      rest = rest.slice(0, trailing.index);
    }
  }
  const split = /\s*(?:,|\(|\s-\s|;)/.exec(rest);
  let name = rest;
  if (split !== null && split.index > 0) {
    name = rest.slice(0, split.index);
    const tail = rest
      .slice(split.index)
      .replace(/^\s*[,;-]\s*/, "")
      .trim()
      .replace(/^\(([^()]*)\)$/, "$1");
    if (tail !== "") notes.push(tail);
  }
  name = name.trim();
  if (name === "") return { name: line.trim() };
  const note = notes.join(", ");
  return { name, ...(quantity !== undefined && { quantity }), ...(unit !== undefined && { unit }), ...(note !== "" && { note }) };
}

/**
 * Page text as text Cooklang reads as itself. The spec has no escape in step
 * text, so each character that starts markup or a comment becomes a lookalike.
 */
export function cooklangText(text: string): string {
  return text
    .replace(/[@#~{}%]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0xfee0))
    .replace(/--/g, "-‐")
    .replace(/\[-/g, "[‐")
    .replace(/^\s*([>=])/, (_, char: string) => String.fromCharCode(char.charCodeAt(0) + 0xfee0))
    .replace(/\\$/, "＼");
}

/** Lookalikes for the characters Cooklang reads in an ingredient: `|` separates aliases anywhere, and the others start a modifier or a recipe's path. */
const LOOKALIKES: Record<string, string> = { "|": "｜", ".": "．", "/": "／", "-": "‐", "?": "？", "&": "＆", "+": "＋", "(": "（", ")": "）" };
const lookalike = (char: string) => LOOKALIKES[char] ?? char;

const cooklangPart = (text: string) => cooklangText(text).replace(/[()|]/g, lookalike);

const cooklangName = (text: string) => cooklangPart(text).replace(/^[./\-?&+]/, lookalike);

function cooklangTime(duration: Duration): string {
  if ("text" in duration) return JSON.stringify(duration.text);
  const hours = Math.floor(duration.minutes / 60);
  const minutes = duration.minutes % 60;
  return `${hours > 0 ? `${hours}h` : ""}${minutes > 0 || hours === 0 ? `${minutes}m` : ""}`;
}

function cooklangYield(text: string): string {
  const servings = /^(\d+)(?:\s*(?:servings?|people|persons?|portions?))?$/i.exec(text);
  if (servings !== null) return `servings: ${servings[1] as string}`;
  const made = /^(\d+(?:[.,]\d+)?)\s+([^\d%]+)$/.exec(text);
  if (made !== null) return `yield: ${JSON.stringify(`${(made[1] as string).replace(",", ".")}%${(made[2] as string).trim()}`)}`;
  return `yield: ${JSON.stringify(text)}`;
}

function cooklangIngredient(line: string): string {
  const parsed = parseIngredient(line);
  const original = `-- ${line}`;
  if (parsed === undefined) return `${original}\n> ${cooklangText(line)}`;
  const amount = parsed.quantity === undefined ? "" : `${parsed.quantity}${parsed.unit === undefined ? "" : `%${cooklangPart(parsed.unit)}`}`;
  const note = parsed.note === undefined ? "" : `(${cooklangPart(parsed.note)})`;
  return `${original}\n@${cooklangName(parsed.name)}{${amount}}${note}`;
}

function cooklangStep(step: string): string {
  const text = cooklangText(step);
  return text === step ? text : `-- ${step}\n${text}`;
}

export function recipeCooklang(details: RecipeDetails, source: RecipeSource): string {
  const title = details.name ?? source.title;
  const meta: string[] = [`title: ${JSON.stringify(title)}`, `source: ${JSON.stringify(source.address)}`];
  if (details.authors !== undefined) meta.push(`author: ${JSON.stringify(details.authors.join(", "))}`);
  if (details.yield !== undefined) meta.push(cooklangYield(details.yield));
  if (details.prep !== undefined) meta.push(`prep time: ${cooklangTime(details.prep)}`);
  if (details.cook !== undefined) meta.push(`cook time: ${cooklangTime(details.cook)}`);
  if (details.total !== undefined) meta.push(`time required: ${cooklangTime(details.total)}`);
  if (details.cuisine !== undefined) meta.push(`cuisine: ${JSON.stringify(details.cuisine)}`);
  if (details.category !== undefined) meta.push(`course: ${JSON.stringify(details.category)}`);
  if (details.keywords !== undefined) meta.push(`tags: ${JSON.stringify(details.keywords)}`);
  if (details.calories !== undefined) meta.push(`calories: ${JSON.stringify(details.calories)}`);
  if (details.description !== undefined) meta.push(`description: ${JSON.stringify(details.description)}`);
  const parts = [`---\n${meta.join("\n")}\n---`];
  if (details.ingredients !== undefined) parts.push("= Ingredients", ...details.ingredients.map(cooklangIngredient));
  stepGroups(details).forEach((group, i) => {
    if (group.name !== undefined) parts.push(`= ${cooklangText(group.name)}`);
    else if (details.ingredients !== undefined || i > 0) parts.push("= Steps");
    parts.push(...group.steps.map(cooklangStep));
  });
  return `${parts.join("\n\n")}\n`;
}

export function recipeMarkdown(details: RecipeDetails, source: RecipeSource): string {
  const parts = [`# ${inline(details.name ?? source.title) || inline(source.address)}`, `<${linkTarget(source.address, "autolink")}>`, ...recipeBlocks(details, 2)];
  return `${parts.join("\n\n")}\n`;
}

export function cookFileName(title: string): string {
  return safeFileName(title, "Recipe", ".cook");
}
