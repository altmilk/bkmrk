import { describe, expect, test } from "vitest";
import { ClockError } from "./errors.ts";
import { createClock, isStamp, stampDevice, stampTime, type Stamp } from "./stamp.ts";
import { deviceA, deviceB, must, strictlyIncreasing } from "./test-helpers.ts";

describe("createClock", () => {
  test("stamps follow the wall clock forward and keep increasing when it stalls or goes backward", () => {
    const times = [1000, 1000, 1000, 900, 500, 1000, 2000, 1500];
    let call = 0;
    const clock = createClock(deviceA, () => must(times[call++]));
    const stamps = times.map(() => clock.tick());
    expect(strictlyIncreasing(stamps)).toBe(true);
    expect(stamps.map(stampTime)).toEqual([1000, 1000, 1000, 1000, 1000, 1000, 2000, 2000]);
    expect(stamps.every((stamp) => stampDevice(stamp) === deviceA)).toBe(true);
  });

  test("a clock started after a stamp from a device whose clock runs ahead stamps above it", () => {
    const ahead = createClock(deviceB, () => 50_000).tick();
    const behind = createClock(deviceA, () => 10_000, ahead);
    const stamps = [behind.tick(), behind.tick()];
    expect(must(stamps[0]) > ahead).toBe(true);
    expect(strictlyIncreasing(stamps)).toBe(true);
  });

  test("equal wall time and counter order by device id", () => {
    const a = createClock(deviceA, () => 7000).tick();
    const b = createClock(deviceB, () => 7000).tick();
    expect(a < b).toBe(true);
  });

  test("when the counter runs out within one millisecond, the wall time moves forward", () => {
    const clock = createClock(deviceA, () => 3000);
    const stamps: Stamp[] = [];
    for (let i = 0; i < 0x10002; i++) stamps.push(clock.tick());
    expect(strictlyIncreasing(stamps)).toBe(true);
    expect(stampTime(must(stamps.at(-3)))).toBe(3000);
    expect(stamps.slice(-2).map(stampTime)).toEqual([3001, 3001]);
  });

  test("at the largest wall time, the clock spends the counter and then throws instead of returning a smaller stamp", () => {
    const max = 2 ** 48 - 1;
    const clock = createClock(deviceA, () => max, `ffffffffffff-fffe-${deviceB}` as Stamp);
    const last = clock.tick();
    expect(isStamp(last)).toBe(true);
    expect(last > `ffffffffffff-fffe-${deviceB}`).toBe(true);
    expect(() => clock.tick()).toThrow(ClockError);
    expect(() => clock.tick()).toThrow(ClockError);
  });
});
