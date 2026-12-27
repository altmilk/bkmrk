// Post patterns: what the user taught bkmrk about one site's posts by pointing
// at one. A pattern names a block by its structure, never by class names or
// ids, which sites generate, so it finds the same blocks on later visits.

/** One element of a pattern's path. An attribute value of `null` matches any value. */
export interface PatternStep {
  tag: string;
  role?: string;
  attributes?: [name: string, value: string | null][];
}

export interface PostPattern {
  /** The post's block first, then its parent, and so on outward. */
  path: PatternStep[];
}

export interface PatternRow {
  host: string;
  pattern: PostPattern;
  /** Milliseconds since the Unix epoch. */
  taught: number;
}

const TAG = /^[a-z][a-z0-9-]{0,63}$/;
const ATTRIBUTE = /^[a-z][a-z0-9_-]{0,63}$/;
export const PATTERN_STEPS = 6;
export const PATTERN_ATTRIBUTES = 4;
const VALUE_LENGTH = 100;

function step(value: unknown): PatternStep | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { tag, role, attributes } = value as Record<string, unknown>;
  if (typeof tag !== "string" || !TAG.test(tag)) return undefined;
  if (role !== undefined && (typeof role !== "string" || !TAG.test(role))) return undefined;
  if (attributes !== undefined && (!Array.isArray(attributes) || attributes.length > PATTERN_ATTRIBUTES)) return undefined;
  const pairs: [string, string | null][] = [];
  for (const pair of (attributes ?? []) as unknown[]) {
    if (!Array.isArray(pair) || pair.length !== 2) return undefined;
    const [name, shown] = pair as unknown[];
    if (typeof name !== "string" || !ATTRIBUTE.test(name) || name === "class" || name === "id" || name === "style") return undefined;
    if (shown !== null && (typeof shown !== "string" || shown.length > VALUE_LENGTH || /\p{Cc}/u.test(shown))) return undefined;
    pairs.push([name, shown as string | null]);
  }
  return { tag, ...(role !== undefined && { role }), ...(pairs.length > 0 && { attributes: pairs }) };
}

function path(value: unknown): PatternStep[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > PATTERN_STEPS) return undefined;
  const steps = value.map(step);
  return steps.every((each) => each !== undefined) ? (steps as PatternStep[]) : undefined;
}

export function checkPattern(value: unknown): PostPattern | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const steps = path((value as Record<string, unknown>)["path"]);
  return steps === undefined ? undefined : { path: steps };
}

export function checkPatternRow(value: unknown): PatternRow | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { host, pattern, taught } = value as Record<string, unknown>;
  const checked = checkPattern(pattern);
  if (typeof host !== "string" || !/^[a-z0-9.-]{1,253}$/.test(host) || checked === undefined || typeof taught !== "number" || !Number.isFinite(taught)) return undefined;
  return { host, pattern: checked, taught };
}

const quoted = (text: string) => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

function stepSelector({ tag, role, attributes }: PatternStep): string {
  return `${tag}${role === undefined ? "" : `[role=${quoted(role)}]`}${(attributes ?? []).map(([name, value]) => (value === null ? `[${name}]` : `[${name}=${quoted(value)}]`)).join("")}`;
}

export function pathSelector(steps: readonly PatternStep[]): string {
  return [...steps].reverse().map(stepSelector).join(" > ");
}
