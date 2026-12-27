import { ClockError } from "./errors.ts";
import type { RandomSource, WallClock } from "./id.ts";

/**
 * A hybrid logical clock reading: `wall-counter-device`, with the wall time in
 * milliseconds as 12 hex digits, a counter as 4 hex digits, and the device id.
 * Every part has a fixed width, so comparing two stamps as strings orders them
 * by wall time, then counter, then device, the same way on every device.
 */
export type Stamp = string & { readonly __brand: "Stamp" };

/** 16 lowercase hex digits naming one installation. */
export type DeviceId = string & { readonly __brand: "DeviceId" };

const STAMP_PATTERN = /^[0-9a-f]{12}-[0-9a-f]{4}-[0-9a-f]{16}$/;
const DEVICE_PATTERN = /^[0-9a-f]{16}$/;
const MAX_WALL = 2 ** 48 - 1;
const MAX_COUNTER = 0xffff;

export function isStamp(value: unknown): value is Stamp {
  return typeof value === "string" && STAMP_PATTERN.test(value);
}

export function isDeviceId(value: unknown): value is DeviceId {
  return typeof value === "string" && DEVICE_PATTERN.test(value);
}

export function newDeviceId(random: RandomSource): DeviceId {
  const bytes = new Uint8Array(8);
  random(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("") as DeviceId;
}

export function stampTime(stamp: Stamp): number {
  return Number.parseInt(stamp.slice(0, 12), 16);
}

/** The least stamp with wall time `time`, in milliseconds: every stamp of an earlier time is less. */
export function firstStamp(time: number): Stamp {
  if (!Number.isSafeInteger(time) || time < 0 || time > MAX_WALL) throw new RangeError(`no stamp has wall time ${time}`);
  return `${time.toString(16).padStart(12, "0")}-0000-${"0".repeat(16)}` as Stamp;
}

export function stampDevice(stamp: Stamp): DeviceId {
  return stamp.slice(18) as DeviceId;
}

export function compareStamps(a: Stamp, b: Stamp): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface Clock {
  /** Returns a stamp greater than `last` and every stamp this clock returned. Throws `ClockError` when the wall time doesn't fit in 12 hex digits. */
  tick(): Stamp;
}

/**
 * Creates a hybrid logical clock for one device. `last` is the greatest stamp
 * recorded, from any device; ticks stay above it even when the wall clock
 * reads earlier. When the counter runs out, the wall time moves forward by 1 ms.
 */
export function createClock(device: DeviceId, now: WallClock, last?: Stamp): Clock {
  if (!isDeviceId(device)) throw new TypeError(`invalid device id: ${String(device)}`);
  let wall = last === undefined ? 0 : stampTime(last);
  let counter = last === undefined ? -1 : Number.parseInt(last.slice(13, 17), 16);

  return {
    tick() {
      const physical = now();
      if (!Number.isSafeInteger(physical) || physical < 0 || physical > MAX_WALL) {
        throw new RangeError(`clock returned ${physical}`);
      }
      if (physical > wall) {
        wall = physical;
        counter = 0;
      } else if (counter < MAX_COUNTER) {
        counter += 1;
      } else {
        if (wall === MAX_WALL) throw new ClockError("the clock has no stamps left");
        wall += 1;
        counter = 0;
      }
      return `${wall.toString(16).padStart(12, "0")}-${counter.toString(16).padStart(4, "0")}-${device}` as Stamp;
    },
  };
}
