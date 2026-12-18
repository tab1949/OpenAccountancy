import type Database from "better-sqlite3";
import type { PeriodKey, PeriodRange, ReportQueryRow } from "../common/contracts";
import { balanceSheetTemplates, type BalanceSheetStandard } from "../common/balanceSheet";
import { flowStatementTemplates } from "../common/flowStatements";
import { ensureFlowStatementSchema, getFlowStatement, saveFlowStatement } from "./flowStatementReports";
import { ensureBalanceSheetSchema, getBalanceSheet, saveBalanceSheet } from "./balanceSheetReports";

interface StoredRow {
  kind: ReportQueryRow["kind"];
  from_year: number;
  from_period_no: number;
  fiscal_year: number;
  period_no: number;
  standard: BalanceSheetStandard;
  status: ReportQueryRow["status"];
  revision: number;
  data_json: string;
  saved_at: string | null;
}

function periodDate(db: Database.Database, period: PeriodKey): string {
  if (!period || !Number.isInteger(period.year) || !Number.isInteger(period.periodNo)) throw new Error("会计期间无效。");
  const row = db.prepare("SELECT start_date FROM fiscal_periods WHERE fiscal_year=? AND period_no=?")
    .get(period.year, period.periodNo) as { start_date: string } | undefined;
  if (!row) throw new Error("会计期间不存在。");
  return row.start_date;
}

function validateRange(db: Database.Database, range: PeriodRange): [string, string] {
  if (!range || !range.from || !range.to) throw new Error("请选择起止会计期间。");
  const from = periodDate(db, range.from);
  const to = periodDate(db, range.to);
  if (from > to) throw new Error("请选择有效的起止会计期间。");
  return [from, to];
}

function hasTable(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

export function queryReports(db: Database.Database, booksetId: number, range: PeriodRange): ReportQueryRow[] {
  const [from, to] = validateRange(db, range);
  const rows: StoredRow[] = [];
  if (hasTable(db, "balance_sheet_reports")) {
    ensureBalanceSheetSchema(db);
    rows.push(...db.prepare(`SELECT 'balance-sheet' AS kind, r.fiscal_year AS from_year, r.period_no AS from_period_no,
      r.fiscal_year, r.period_no, r.standard, r.status, r.revision, r.data_json, r.saved_at
      FROM balance_sheet_reports r JOIN fiscal_periods p ON p.fiscal_year=r.fiscal_year AND p.period_no=r.period_no
      WHERE p.start_date BETWEEN ? AND ?`).all(from, to) as StoredRow[]);
  }
  if (hasTable(db, "flow_statement_reports")) {
    ensureFlowStatementSchema(db);
    rows.push(...db.prepare(`SELECT r.kind, r.from_year, r.from_period_no, r.fiscal_year, r.period_no,
      r.standard, r.status, r.revision, r.data_json, r.saved_at
      FROM flow_statement_reports r
      JOIN fiscal_periods f ON f.fiscal_year=r.from_year AND f.period_no=r.from_period_no
      JOIN fiscal_periods t ON t.fiscal_year=r.fiscal_year AND t.period_no=r.period_no
      WHERE f.start_date <= ? AND t.start_date >= ?`).all(to, from) as StoredRow[]);
  }
  return rows.map((row) => {
    const data: unknown = JSON.parse(row.data_json);
    if (!data || typeof data !== "object" || !("number" in data) && row.kind !== "balance-sheet") throw new Error("报表数据无效。");
    const number = "number" in data ? data.number : balanceSheetTemplates[row.standard]?.title;
    if (typeof number !== "string") throw new Error("报表编号无效。");
    if (row.kind !== "balance-sheet" && !flowStatementTemplates[row.kind]?.[row.standard]) throw new Error("报表类型或准则无效。");
    return { booksetId, kind: row.kind, range: { from: { year: row.from_year, periodNo: row.from_period_no },
      to: { year: row.fiscal_year, periodNo: row.period_no } }, number, savedAt: row.saved_at, status: row.status, revision: row.revision };
  }).sort((a, b) => b.range.to.year - a.range.to.year || b.range.to.periodNo - a.range.to.periodNo ||
    a.kind.localeCompare(b.kind) || a.range.from.year - b.range.from.year || a.range.from.periodNo - b.range.from.periodNo);
}

export function deleteReport(db: Database.Database, report: ReportQueryRow): void {
  if (!report || !["balance-sheet", "income", "cashflow"].includes(report.kind) ||
      !["draft", "final"].includes(report.status) || !Number.isInteger(report.revision) || report.revision < 1) {
    throw new Error("报表信息无效，请重新查询。");
  }
  validateRange(db, report.range);
  const { from, to } = report.range;
  let result: Database.RunResult;
  if (report.kind === "balance-sheet") {
    if (from.year !== to.year || from.periodNo !== to.periodNo) throw new Error("资产负债表期间无效。");
    if (!hasTable(db, "balance_sheet_reports")) throw new Error("报表不存在，请重新查询。");
    result = db.prepare("DELETE FROM balance_sheet_reports WHERE fiscal_year=? AND period_no=? AND status=? AND revision=?")
      .run(to.year, to.periodNo, report.status, report.revision);
  } else {
    if (!hasTable(db, "flow_statement_reports")) throw new Error("报表不存在，请重新查询。");
    ensureFlowStatementSchema(db);
    result = db.prepare(`DELETE FROM flow_statement_reports WHERE kind=? AND from_year=? AND from_period_no=?
      AND fiscal_year=? AND period_no=? AND status=? AND revision=?`)
      .run(report.kind, from.year, from.periodNo, to.year, to.periodNo, report.status, report.revision);
  }
  if (result.changes !== 1) throw new Error("报表不存在或已被修改，请重新查询。");
}

export function currentReportRow(db: Database.Database, report: ReportQueryRow): ReportQueryRow {
  const rows = queryReports(db, report.booksetId, report.range);
  const found = rows.find((row) => row.kind === report.kind &&
    row.range.from.year === report.range.from.year && row.range.from.periodNo === report.range.from.periodNo &&
    row.range.to.year === report.range.to.year && row.range.to.periodNo === report.range.to.periodNo);
  if (!found || found.status !== report.status || found.revision !== report.revision) {
    throw new Error("报表不存在或已被修改，请重新查询。");
  }
  return found;
}

export function renameReport(db: Database.Database, report: ReportQueryRow, number: string): ReportQueryRow {
  if (typeof number !== "string" || number.length > 100) throw new Error("报表编号无效。");
  return db.transaction(() => {
    const current = currentReportRow(db, report);
    const { from, to } = current.range;
    const table = current.kind === "balance-sheet" ? "balance_sheet_reports" : "flow_statement_reports";
    const where = current.kind === "balance-sheet" ? "fiscal_year=? AND period_no=?" :
      "kind=? AND from_year=? AND from_period_no=? AND fiscal_year=? AND period_no=?";
    const args = current.kind === "balance-sheet" ? [to.year, to.periodNo] :
      [current.kind, from.year, from.periodNo, to.year, to.periodNo];
    const stored = db.prepare(`SELECT data_json FROM ${table} WHERE ${where}`).get(...args) as { data_json: string };
    const data: unknown = JSON.parse(stored.data_json);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("报表数据无效。");
    const result = db.prepare(`UPDATE ${table} SET data_json=?,revision=revision+1,
      saved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE ${where} AND status=? AND revision=?`)
      .run(JSON.stringify({ ...data, number }), ...args, current.status, current.revision);
    if (result.changes !== 1) throw new Error("报表不存在或已被修改，请重新查询。");
    return currentReportRow(db, { ...current, revision: current.revision + 1 });
  })();
}

export function finalizeReport(db: Database.Database, report: ReportQueryRow): ReportQueryRow {
  return db.transaction(() => {
    const current = currentReportRow(db, report);
    if (current.status !== "draft") throw new Error("报表已入库。");
    if (current.kind === "balance-sheet") {
      const loaded = getBalanceSheet(db, current.booksetId, current.range.to);
      if (!loaded || loaded.revision !== current.revision) throw new Error("报表需要更新，请先打开报表后重新查询。");
      saveBalanceSheet(db, loaded, true);
    } else {
      const loaded = getFlowStatement(db, current.booksetId, current.kind, current.range);
      if (!loaded || loaded.revision !== current.revision) throw new Error("报表已被修改，请重新查询。");
      saveFlowStatement(db, loaded, true);
    }
    return currentReportRow(db, { ...current, status: "final", revision: current.revision + 1 });
  })();
}
