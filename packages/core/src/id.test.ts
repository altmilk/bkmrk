import { describe, expect, test } from "vitest";
import { ClockError } from "./errors.ts";
import { createIdGenerator, idTime, isId, type Id } from "./id.ts";
import { must, seededRandom, strictlyIncreasing } from "./test-helpers.ts";

describe("createIdGenerator", () => {
  test("ids carry the clock time and sort in creation order", () => {
    let time = 1_700_000_000_000;
    const next = createIdGenerator(() => time, seededRandom(1).bytes);
    const ids: Id[] = [];
    for (let i = 0; i < 50; i++) {
      ids.push(next());
      time += 7;
    }
    expect(ids.every(isId)).toBe(true);
    expect(ids.map(idTime)).toEqual(ids.map((_, i) => 1_700_000_000_000 + 7 * i));
    expect(strictlyIncreasing(ids)).toBe(true);
  });

  test("ids keep increasing within one millisecond and when the clock goes backward", () => {
    const times = [5000, 5000, 5000, 4000, 3000, 5000, 5001, 2000];
    let call = 0;
    const next = createIdGenerator(() => must(times[call++]), seededRandom(2).bytes);
    const ids = times.map(() => next());
    expect(strictlyIncreasing(ids)).toBe(true);
    expect(ids.map(idTime)).toEqual([5000, 5000, 5000, 5000, 5000, 5000, 5001, 5001]);
  });

  test("when the random bits run out within a millisecond, the time moves forward", () => {
    const next = createIdGenerator(() => 9000, (bytes) => bytes.fill(0xff));
    const ids = [next(), next(), next()];
    expect(ids.every(isId)).toBe(true);
    expect(strictlyIncreasing(ids)).toBe(true);
    expect(ids.map(idTime)).toEqual([9000, 9001, 9002]);
  });

  test("devices creating ids in the same millisecond don't collide", () => {
    const a = createIdGenerator(() => 1000, seededRandom(10).bytes);
    const b = createIdGenerator(() => 1000, seededRandom(11).bytes);
    const ids = new Set<Id>();
    for (let i = 0; i < 1000; i++) ids.add(a()).add(b());
    expect(ids.size).toBe(2000);
  });

  test("when the random bits run out in the largest millisecond, the generator throws instead of returning an invalid id", () => {
    const next = createIdGenerator(() => 2 ** 48 - 1, (bytes) => bytes.fill(0xff));
    expect(isId(next())).toBe(true);
    expect(() => next()).toThrow(ClockError);
    expect(() => next()).toThrow(ClockError);
  });
});
