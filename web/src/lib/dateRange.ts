// Calendar-day helpers for the date range filter (IXN-177). Days are local
// "YYYY-MM-DD" keys, the same shape as the Matches page's ?from=&to= params,
// so they compare correctly as plain strings.

export interface DayRange {
  from: string;
  to: string;
}

export interface DateRangePreset extends DayRange {
  id: string;
  label: string;
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** The local calendar day of a Date, as YYYY-MM-DD. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local midnight of a YYYY-MM-DD key. */
export function dayDate(key: string): Date {
  return new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
}

export function shiftDays(key: string, days: number): string {
  const date = dayDate(key);
  date.setDate(date.getDate() + days);
  return dayKey(date);
}

/** The same day `months` later, pinned to the last day of a shorter month. */
export function shiftMonths(key: string, months: number): string {
  const date = dayDate(key);
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(date.getDate(), lastDay));
  return dayKey(target);
}

export function monthStart(key: string): string {
  return `${key.slice(0, 7)}-01`;
}

export function monthEnd(key: string): string {
  const date = dayDate(key);
  return dayKey(new Date(date.getFullYear(), date.getMonth() + 1, 0));
}

/**
 * One month's days as calendar weeks starting on Sunday. Days outside the
 * month are null, so each week has seven slots.
 */
export function monthWeeks(month: string): (string | null)[][] {
  const first = dayDate(monthStart(month));
  const total = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const slots: (string | null)[] = Array.from({ length: first.getDay() }, () => null);
  for (let day = 1; day <= total; day += 1) slots.push(`${month.slice(0, 7)}-${pad(day)}`);
  while (slots.length % 7 !== 0) slots.push(null);
  const weeks: (string | null)[][] = [];
  for (let index = 0; index < slots.length; index += 7) weeks.push(slots.slice(index, index + 7));
  return weeks;
}

export function dateRangePresets(today: string): DateRangePreset[] {
  const lastMonth = shiftMonths(monthStart(today), -1);
  return [
    { id: "any", label: "Any date", from: "", to: "" },
    { id: "today", label: "Today", from: today, to: today },
    { id: "yesterday", label: "Yesterday", from: shiftDays(today, -1), to: shiftDays(today, -1) },
    { id: "7d", label: "Last 7 days", from: shiftDays(today, -6), to: today },
    { id: "30d", label: "Last 30 days", from: shiftDays(today, -29), to: today },
    { id: "month", label: "This month", from: monthStart(today), to: today },
    { id: "last-month", label: "Last month", from: lastMonth, to: monthEnd(lastMonth) },
  ];
}

export function matchingPreset(range: DayRange, presets: DateRangePreset[]): DateRangePreset | undefined {
  return presets.find((preset) => preset.from === range.from && preset.to === range.to);
}

/** "Nov 14", with the year when it isn't `currentYear`'s. */
export function formatDay(key: string, currentYear: string): string {
  const label = `${MONTH_SHORT[Number(key.slice(5, 7)) - 1]} ${Number(key.slice(8, 10))}`;
  return key.slice(0, 4) === currentYear ? label : `${label}, ${key.slice(0, 4)}`;
}

/** The range in words: "Nov 14 – Dec 19", "Since Nov 14", "Until Dec 19". */
export function formatDayRange(range: DayRange, today: string): string {
  const year = today.slice(0, 4);
  const { from, to } = range;
  if (from && to) return from === to ? formatDay(from, year) : `${formatDay(from, year)} – ${formatDay(to, year)}`;
  if (from) return `Since ${formatDay(from, year)}`;
  if (to) return `Until ${formatDay(to, year)}`;
  return "Any date";
}

/** Sum of `counts` over the days in the range; an open end is unbounded. */
export function countInRange(counts: ReadonlyMap<string, number>, range: DayRange): number {
  let total = 0;
  for (const [key, count] of counts) {
    if (range.from && key < range.from) continue;
    if (range.to && key > range.to) continue;
    total += count;
  }
  return total;
}

/** Matches per local day, keyed like the filter. */
export function countByDay(startedAts: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const startedAt of startedAts) {
    const time = Date.parse(startedAt);
    if (!Number.isFinite(time)) continue;
    const key = dayKey(new Date(time));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
