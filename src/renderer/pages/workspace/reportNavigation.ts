import type { PeriodKey, PeriodRange, ReportQueryRow } from "../../../common/contracts";

export function reportPath(report: ReportQueryRow): string {
  const params = new URLSearchParams({
    from: `${report.range.from.year}:${report.range.from.periodNo}`,
    to: `${report.range.to.year}:${report.range.to.periodNo}`
  });
  return `/app/reports/${report.kind}?${params.toString()}`;
}

export function reportRangeFromSearch(search: string, periods: readonly PeriodKey[]): PeriodRange | null {
  const params = new URLSearchParams(search);
  const find = (value: string | null): PeriodKey | undefined =>
    periods.find((period) => `${period.year}:${period.periodNo}` === value);
  const from = find(params.get("from"));
  const to = find(params.get("to"));
  if (!from || !to || from.year > to.year || (from.year === to.year && from.periodNo > to.periodNo)) return null;
  return { from, to };
}
