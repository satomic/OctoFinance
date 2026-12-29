/** An inclusive window of `YYYY-MM-DD` days. */
export interface DateRange {
  from: string;
  to: string;
}

/** The period as query parameters of the `/api/me` endpoints. */
export type PeriodQuery = { period: "all" | "current_month" } | { period: "all"; date_from: string; date_to: string };

const pad = (n: number) => String(n).padStart(2, "0");

/** The current month and the ones before it as `YYYY-MM`, newest first. */
export function recentMonths(count: number): string[] {
  const now = new Date();
  return Array.from({ length: count }, (_, index) => {
    const month = new Date(now.getFullYear(), now.getMonth() - index, 1);
    return `${month.getFullYear()}-${pad(month.getMonth() + 1)}`;
  });
}

/** First and last day of a `YYYY-MM` month. */
export function monthRange(month: string): DateRange {
  const [year, number] = month.split("-").map(Number);
  return { from: `${month}-01`, to: `${month}-${pad(new Date(year, number, 0).getDate())}` };
}

/** The `YYYY-MM` month a range covers exactly, or "". */
export function fullMonthOf(range: DateRange): string {
  const month = range.from.slice(0, 7);
  return monthRange(month).from === range.from && monthRange(month).to === range.to ? month : "";
}

/** First and last day of the current month as `YYYY-MM-DD`. */
export function currentMonthRange(): { start: string; end: string } {
  const { from, to } = monthRange(recentMonths(1)[0]);
  return { start: from, end: to };
}

/**
 * Resolve the effective date window for a dashboard.
 * `current_month` overrides any manually picked range so the toggle is always
 * authoritative — budgets and quotas reset with the billing cycle.
 */
export function resolveRange(
  periodMode: "all" | "current_month" | undefined,
  dateFrom: string,
  dateTo: string,
): { from: string; to: string; locked: boolean } {
  if (periodMode === "current_month") {
    const { start, end } = currentMonthRange();
    return { from: start, to: end, locked: true };
  }
  return { from: dateFrom, to: dateTo, locked: false };
}
