import { ClockError } from "./errors.ts";

/**
 * A UUIDv7 in canonical lowercase form. The first 48 bits hold the creation
 * time in milliseconds, so ids sort by creation time as strings.
 */
export type Id = string & { readonly __brand: "Id" };

export type RandomSource = (bytes: Uint8Array<ArrayBuffer>) => unknown;

/** Milliseconds since the Unix epoch, as `Date.now` returns. */
export type WallClock = () => number;

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_MS = 2 ** 48 - 1;
const RANDOM_BITS = 74n;
const RANDOM_LIMIT = 1n << RANDOM_BITS;

export function isId(value: unknown): value is Id {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function idTime(id: Id): number {
  return Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
}

/**
 * Returns a function that makes ids, each greater than the one before. Within
 * one millisecond, or when the clock goes backward, it reuses the latest
 * timestamp and increments the random bits (RFC 9562, section 6.2, method 2).
 * Throws `ClockError` when the timestamp would no longer fit in 48 bits.
 */
export function createIdGenerator(now: WallClock, random: RandomSource): () => Id {
  let lastMs = -1;
  let lastBits = 0n;

  const freshBits = (): bigint => {
    const bytes = new Uint8Array(10);
    random(bytes);
    let bits = 0n;
    for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
    return bits & (RANDOM_LIMIT - 1n);
  };

  return () => {
    const ms = now();
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > MAX_MS) throw new RangeError(`clock returned ${ms}`);
    if (ms > lastMs) {
      lastMs = ms;
      lastBits = freshBits();
    } else if (lastBits + 1n < RANDOM_LIMIT) {
      lastBits += 1n;
    } else {
      if (lastMs === MAX_MS) throw new ClockError("the id generator has no ids left");
      lastMs += 1;
      lastBits = freshBits();
    }
    return formatId(lastMs, lastBits);
  };
}

function formatId(ms: number, bits: bigint): Id {
  const time = ms.toString(16).padStart(12, "0");
  const randA = (bits >> 62n).toString(16).padStart(3, "0");
  const randB = ((1n << 63n) | (bits & ((1n << 62n) - 1n))).toString(16).padStart(16, "0");
  return `${time.slice(0, 8)}-${time.slice(8)}-7${randA}-${randB.slice(0, 4)}-${randB.slice(4)}` as Id;
}
