// "yesterday", "3 months ago": how long ago a blueprint was posted, the way
// a reader thinks of it. Cards and the details byline showed `2026-12-25`,
// which made every visitor do the subtraction; the exact date stays one
// hover away (exactDate, for a `title`).
//
// The words come from Intl.RelativeTimeFormat in the page's own locale, so
// they need no entry in the xlf files. Coarse on purpose: a blueprint's age
// matters to the day for a week, then to the week, month and year.

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Whole calendar days from `value` to `now`, in the reader's time zone; never negative. */
export function daysAgo(
  value: Date | string | number | null | undefined,
  now: Date = new Date(),
): number | null {
  const date = toDate(value);
  if (date == null) return null;
  // Calendar days, not 24-hour spans: something posted at 23:00 is
  // "yesterday" at 01:00. A date in the future (a clock that is off) is today.
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS));
}

export function relativeDate(
  value: Date | string | number | null | undefined,
  locale: string,
  now: Date = new Date(),
): string {
  const days = daysAgo(value, now);
  if (days == null) return "";
  let format: Intl.RelativeTimeFormat;
  try {
    format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  } catch {
    format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  }
  if (days < 7) return format.format(-days, "day");
  if (days < 30) return format.format(-Math.floor(days / 7), "week");
  // At least one of the unit it has just switched to: 30 days is "last
  // month", not the "this month" that zero months ago would be.
  if (days < 365)
    return format.format(-Math.max(1, Math.floor(days / 30.44)), "month");
  return format.format(-Math.max(1, Math.floor(days / 365.25)), "year");
}

/** The date itself, `2026-12-25` in the reader's time zone: what the relative words stand for. */
export function exactDate(
  value: Date | string | number | null | undefined,
): string {
  const date = toDate(value);
  if (date == null) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
