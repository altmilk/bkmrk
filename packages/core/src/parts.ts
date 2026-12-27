import type { Id } from "./id.ts";
import type { Op, PartStamp } from "./ops.ts";
import { SPECS, type Kind } from "./records.ts";
import type { Stamp } from "./stamp.ts";

export const DELETED = "deleted";

export type Part = [field: string, element: string | null];

type Loose = { kind: Kind; type: Op["type"]; id: Id; set?: Record<string, unknown>; add?: Record<string, string[]>; remove?: Record<string, string[]> };

export function compareParts(a: Part | PartStamp, b: Part | PartStamp): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] === b[1]) return 0;
  if (a[1] === null) return -1;
  if (b[1] === null) return 1;
  return a[1] < b[1] ? -1 : 1;
}

export function partKey(kind: Kind, id: Id, field: string, element: string | null): string {
  return JSON.stringify([kind, id, field, element]);
}

/** The parts an op writes that undo can revert, sorted. Leaves out page text. */
export function writtenParts(op: Op): Part[] {
  const loose = op as Loose;
  const values = SPECS[op.kind].values as Record<string, { inLog?: true }>;
  const parts: Part[] = [];
  if (loose.type === "delete" || loose.type === "restore") return [[DELETED, null]];
  for (const field of Object.keys(loose.set ?? {})) if (values[field]?.inLog !== true) parts.push([field, null]);
  if (loose.type === "create") parts.push([DELETED, null]);
  for (const patch of [loose.add, loose.remove]) {
    for (const [field, elements] of Object.entries(patch ?? {})) for (const element of elements) parts.push([field, element]);
  }
  return parts.sort(compareParts);
}

export function isPart(kind: Kind, field: string, element: string | null): boolean {
  if (field === DELETED) return element === null;
  const values = SPECS[kind].values as Record<string, { inLog?: true }>;
  if (Object.hasOwn(values, field)) return element === null && values[field]?.inLog !== true;
  return Object.hasOwn(SPECS[kind].members, field) && typeof element === "string";
}

/** The value an op gives a part, or `undefined` when the op doesn't write it. A member's value is whether the element is present. */
export function writtenValue(op: Op, field: string, element: string | null): { value: unknown } | undefined {
  const loose = op as Loose;
  if (field === DELETED && element === null) {
    if (loose.type === "update") return undefined;
    return { value: loose.type === "delete" };
  }
  if (element !== null) {
    if (loose.add?.[field]?.includes(element) === true) return { value: true };
    if (loose.type === "update" && loose.remove?.[field]?.includes(element) === true) return { value: false };
    return undefined;
  }
  if (loose.type === "create" || loose.type === "update") {
    if (loose.set !== undefined && Object.hasOwn(loose.set, field)) return { value: loose.set[field] };
  }
  return undefined;
}

/** The value a part has when no change has written it: `true` for `deleted`, since the record doesn't exist. */
export function unwrittenValue(kind: Kind, field: string, element: string | null): unknown {
  if (field === DELETED) return true;
  if (element !== null) return false;
  return (SPECS[kind].values as Record<string, { initial: unknown }>)[field]?.initial;
}

/** `undefined` means the list doesn't have the part; `null` is a stamp the list holds. */
export function stampOf(list: readonly PartStamp[] | undefined, field: string, element: string | null): Stamp | null | undefined {
  return list?.find((item) => item[0] === field && item[1] === element)?.[2];
}
