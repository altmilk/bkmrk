const number = new Intl.NumberFormat();
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

export function numberText(value: number): string {
  return number.format(value);
}

export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${number.format(bytes)} bytes`;
  if (bytes < 1_000_000) return `${number.format(Math.round(bytes / 1000))} KB`;
  if (bytes < 1_000_000_000) return `${decimal.format(bytes / 1_000_000)} MB`;
  return `${decimal.format(bytes / 1_000_000_000)} GB`;
}

export function dayText(time: number): string {
  return day.format(time);
}

export function momentText(time: number): string {
  return moment.format(time);
}

export function recentText(time: number, now = Date.now()): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const before = new Date(start);
  before.setDate(before.getDate() - 1);
  const after = new Date(start);
  after.setDate(after.getDate() + 1);
  if (time >= start.getTime() && time < after.getTime()) return `Today, ${clock.format(time)}`;
  if (time >= before.getTime() && time < start.getTime()) return `Yesterday, ${clock.format(time)}`;
  return momentText(time);
}

export function siteOf(address: string): string {
  try {
    return new URL(address).host.replace(/^www\./, "");
  } catch {
    return address;
  }
}
