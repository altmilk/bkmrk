import type { Query } from "./corpus.ts";

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] as number;
}

export function summarize(values: readonly number[]) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  return { n: sorted.length, p50: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), max: sorted.at(-1) ?? NaN };
}

export const round = (value: number | null | undefined, digits = 1) => (value === null || value === undefined || !Number.isFinite(value) ? null : Number(value.toFixed(digits)));

export function queryClasses(list: readonly Query[]): [string, number[]][] {
  const groups = new Map<string, number[]>();
  const add = (key: string, i: number) => groups.set(key, [...(groups.get(key) ?? []), i]);
  list.forEach((query, i) => {
    add(query.kind, i);
    add(`${query.kind}/${query.band}`, i);
    if (query.form) add(`${query.kind}/${query.form}`, i);
    if (query.kind.startsWith("prefix")) add("prefix", i);
  });
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}
