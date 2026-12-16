import type { PeriodRange } from "./contracts";

function label(period: PeriodRange["from"]): string {
  return `${period.year}年${String(period.periodNo).padStart(2, "0")}期`;
}

export function formatPeriodRange(range: PeriodRange): string {
  const from = label(range.from);
  return range.from.year === range.to.year && range.from.periodNo === range.to.periodNo
    ? from
    : `${from}至${label(range.to)}`;
}
