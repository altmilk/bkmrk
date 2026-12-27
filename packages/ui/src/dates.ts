/** `time`, in milliseconds since the Unix epoch, as a `Date`, or `undefined` when it lies outside the range a `Date` holds. */
export function shownDate(time: number): Date | undefined {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

const thisYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const otherYear = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" });
const fullDay = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function rowDate(time: number, now = Date.now()): string {
  const date = shownDate(time);
  if (date === undefined) return "";
  return date.getFullYear() === new Date(now).getFullYear() ? thisYear.format(date) : otherYear.format(date);
}

export function rowDateTitle(time: number): string {
  const date = shownDate(time);
  return date === undefined ? "" : fullDay.format(date);
}

/** The day a week starts on in the page's locale, 1 for Monday through 7 for Sunday; Monday where the browser doesn't say. */
export function firstDayOfWeek(locale = navigator.language): number {
  try {
    const found = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const day = found.getWeekInfo?.().firstDay ?? found.weekInfo?.firstDay;
    return day !== undefined && day >= 1 && day <= 7 ? day : 1;
  } catch {
    return 1;
  }
}

export interface DateSpan {
  start: number;
  label: string;
}

export const SPANS_END = Number.MAX_VALUE;

const monthYear = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const monthOnly = new Intl.DateTimeFormat(undefined, { month: "long" });

/**
 * The spans of the list's date groups, oldest first: each month, the current month before this week as "Earlier in
 * {month}", and this week. The first span starts at 0 and also holds anything saved before 1970; the last also takes
 * every later time. A week that starts in the month before holds that month's last days, and the current month then
 * has no span of its own.
 */
export function dateSpans(now: number, firstDay = firstDayOfWeek()): DateSpan[] {
  const today = new Date(now);
  const back = (today.getDay() - (firstDay % 7) + 7) % 7;
  const week = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back).getTime();
  const month = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
  const spans: DateSpan[] = [];
  for (let index = 0; ; index++) {
    const start = new Date(1970, index, 1);
    if (start.getTime() >= Math.min(week, month)) break;
    spans.push({ start: index === 0 ? 0 : start.getTime(), label: monthYear.format(start) });
  }
  if (month < week) spans.push({ start: month, label: `Earlier in ${monthOnly.format(today)}` });
  spans.push({ start: week, label: "This week" });
  return spans;
}

/** `recent` marks Today and Yesterday, whose changes show only their time of day. A time after `now` counts as today. */
export function historyDays(now: number, firstDay = firstDayOfWeek()): (time: number) => { label: string; recent: boolean } {
  const today = new Date(now);
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const yesterdayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime();
  const spans = dateSpans(now, firstDay);
  const week = spans.at(-1)?.start ?? todayStart;
  return (time) => {
    if (time >= todayStart) return { label: "Today", recent: true };
    if (time >= yesterdayStart) return { label: "Yesterday", recent: true };
    if (time >= week) return { label: "Earlier this week", recent: false };
    return { label: spans.findLast((span) => span.start <= time)?.label ?? "", recent: false };
  };
}

export interface ListGroup {
  label: string;
  first: number;
  count: number;
}

/** `undefined` when `counts`, by span start, don't add up to `matches`, as when the index changed between the two reads. */
export function listGroups(spans: DateSpan[], counts: [start: number, count: number][], matches: number, newest: boolean): ListGroup[] | undefined {
  const counted = new Map(counts);
  const filled = spans.flatMap((span) => {
    const count = counted.get(span.start) ?? 0;
    return count > 0 ? [{ label: span.label, count }] : [];
  });
  if (filled.reduce((sum, span) => sum + span.count, 0) !== matches) return undefined;
  if (newest) filled.reverse();
  let first = 0;
  return filled.map((span) => {
    const group = { label: span.label, first, count: span.count };
    first += span.count;
    return group;
  });
}
