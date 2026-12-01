import type Database from "better-sqlite3";
import {
  balanceSheetTemplates, calculateBalanceSheetTotals, formatBalanceSheetAmount, parseBalanceSheetAmount,
  type BalanceSheetData, type BalanceSheetReport, type BalanceSheetStandard
} from "../common/balanceSheet";
import type { PeriodKey } from "../common/contracts";
import { queryLedger } from "./ledgers";
import { balanceSheetFromLedger } from "./balanceSheetBalances";

interface StoredReport {
  standard: BalanceSheetStandard;
  status: "draft" | "final";
  revision: number;
  data_json: string;
  manual_json: string;
}

function ensureSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS balance_sheet_reports (
    fiscal_year INTEGER NOT NULL, period_no INTEGER NOT NULL,
    standard TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','final')),
    revision INTEGER NOT NULL, data_json TEXT NOT NULL, manual_json TEXT NOT NULL,
    PRIMARY KEY (fiscal_year, period_no)
  )`);
}

function periodExists(db: Database.Database, period: PeriodKey): void {
  if (!Number.isInteger(period.year) || !Number.isInteger(period.periodNo) ||
      !db.prepare("SELECT 1 FROM fiscal_periods WHERE fiscal_year = ? AND period_no = ?").get(period.year, period.periodNo)) {
    throw new Error("请选择有效的会计期间。");
  }
}

function standardFor(db: Database.Database): BalanceSheetStandard {
  const row = db.prepare("SELECT value FROM bookset_meta WHERE key = 'accounting_standard_code'").get() as { value: string } | undefined;
  if (row?.value !== "SBE_2011" && row?.value !== "ASBE_2006") throw new Error("账套会计准则无效。");
  return row.value;
}

function dataFor(standard: BalanceSheetStandard, data: BalanceSheetData, final: boolean): void {
  const entries = [...balanceSheetTemplates[standard].assets, ...balanceSheetTemplates[standard].liabilities].filter((entry) => !entry.heading);
  if (!data || typeof data !== "object") throw new Error("报表数据无效。");
  if (typeof data.number !== "string" || data.number.length > 100) throw new Error("表格编号无效。");
  for (const column of [data.current, data.prior]) {
    if (!column || typeof column !== "object" || Array.isArray(column) ||
        Object.keys(column).length !== entries.length) throw new Error("报表数据不完整。");
    for (const entry of entries) {
      const value = column[entry.id];
      if (typeof value !== "string" || value.length > 32) throw new Error("报表数据无效。");
      if (final && parseBalanceSheetAmount(value) === null) throw new Error(`请填写有效金额：${entry.label}。`);
    }
    if (final) {
      calculateBalanceSheetTotals(balanceSheetTemplates[standard],
        Object.fromEntries(entries.map((entry) => [entry.id, parseBalanceSheetAmount(column[entry.id]!)])));
    }
  }
}

function readData(standard: BalanceSheetStandard, json: string, final: boolean): BalanceSheetData {
  const data = JSON.parse(json) as BalanceSheetData;
  if (data && typeof data === "object" && data.number === undefined) data.number = balanceSheetTemplates[standard].title;
  dataFor(standard, data, final);
  return data;
}

export function getBalanceSheet(db: Database.Database, booksetId: number, period: PeriodKey): BalanceSheetReport | null {
  periodExists(db, period);
  ensureSchema(db);
  const row = db.prepare("SELECT standard, status, revision, data_json, manual_json FROM balance_sheet_reports WHERE fiscal_year = ? AND period_no = ?")
    .get(period.year, period.periodNo) as StoredReport | undefined;
  if (!row) return null;
  if (row.standard !== standardFor(db)) throw new Error("报表准则与账套不一致。");
  const data = readData(row.standard, row.data_json, row.status === "final");
  const manual = JSON.parse(row.manual_json) as string[];
  if (!Array.isArray(manual) || manual.some((id) => typeof id !== "string")) throw new Error("报表人工填列标记无效。");
  return { booksetId, year: period.year, periodNo: period.periodNo, standard: row.standard, status: row.status, revision: row.revision, data, manual };
}

export function createBalanceSheet(db: Database.Database, booksetId: number, period: PeriodKey): BalanceSheetReport {
  periodExists(db, period);
  ensureSchema(db);
  return db.transaction((): BalanceSheetReport => {
    if (getBalanceSheet(db, booksetId, period)) throw new Error("该期间报表已存在，请重新加载。");
    const standard = standardFor(db);
    const template = balanceSheetTemplates[standard];
    const balances = queryLedger(db, { kind: "trial-balance", from: period, to: period, rootsOnly: true }).balances;
    const { values, manual } = balanceSheetFromLedger(standard, balances);
    const currentValues = calculateBalanceSheetTotals(template, values);
    const entries = [...template.assets, ...template.liabilities].filter((item) => !item.heading);
    const current = Object.fromEntries(entries.map((entry) => [entry.id, formatBalanceSheetAmount(currentValues[entry.id] ?? null)]));
    const enable = db.prepare("SELECT value FROM bookset_meta WHERE key = 'enable_fiscal_year'").get() as { value: string } | undefined;
    if (!enable || !Number.isInteger(Number(enable.value))) throw new Error("账套启用年度无效。");
    const previous = db.prepare(`SELECT r.standard, r.status, r.revision, r.data_json, r.manual_json
      FROM balance_sheet_reports r WHERE r.fiscal_year = ? AND r.status='final' AND r.period_no = (
        SELECT period_no FROM fiscal_periods WHERE fiscal_year = ? ORDER BY end_date DESC LIMIT 1
      )`).get(period.year - 1, period.year - 1) as StoredReport | undefined;
    let prior: Record<string, string>;
    if (period.year <= Number(enable.value)) {
      prior = Object.fromEntries(entries.map((entry) => [entry.id, "0.00"]));
    } else if (previous && previous.standard === standard) {
      const old = readData(standard, previous.data_json, true);
      prior = { ...old.current };
    } else {
      prior = Object.fromEntries(entries.map((entry) => [entry.id, ""]));
    }
    const data = { number: template.title, current, prior };
    db.prepare("INSERT INTO balance_sheet_reports VALUES (?,?,?,'draft',1,?,?)")
      .run(period.year, period.periodNo, standard, JSON.stringify(data), JSON.stringify(manual));
    return { booksetId, year: period.year, periodNo: period.periodNo, standard, status: "draft", revision: 1, data, manual };
  })();
}

export function reopenBalanceSheet(db: Database.Database, report: BalanceSheetReport): BalanceSheetReport {
  periodExists(db, { year: report.year, periodNo: report.periodNo });
  ensureSchema(db);
  return db.transaction((): BalanceSheetReport => {
    const existing = getBalanceSheet(db, report.booksetId, { year: report.year, periodNo: report.periodNo });
    if (!existing) throw new Error("报表不存在，请重新加载。");
    if (report.revision !== existing.revision || report.standard !== existing.standard) throw new Error("报表已被修改，请重新加载。");
    if (existing.status !== "final") throw new Error("报表未入库，请重新加载。");
    const revision = existing.revision + 1;
    db.prepare("UPDATE balance_sheet_reports SET status='draft', revision=? WHERE fiscal_year=? AND period_no=?")
      .run(revision, report.year, report.periodNo);
    return { ...existing, status: "draft", revision };
  })();
}

export function saveBalanceSheet(db: Database.Database, report: BalanceSheetReport, final: boolean): BalanceSheetReport {
  periodExists(db, { year: report.year, periodNo: report.periodNo });
  ensureSchema(db);
  return db.transaction((): BalanceSheetReport => {
    const existing = getBalanceSheet(db, report.booksetId, { year: report.year, periodNo: report.periodNo });
    if (!existing) throw new Error("报表不存在，请重新加载。");
    if (existing.status === "final") throw new Error("报表已入库，不能修改。");
    if (report.revision !== existing.revision || report.standard !== existing.standard) throw new Error("报表已被修改，请重新加载。");
    dataFor(existing.standard, report.data, final);
    const revision = existing.revision + 1;
    const status = final ? "final" : "draft";
    db.prepare("UPDATE balance_sheet_reports SET status=?, revision=?, data_json=? WHERE fiscal_year=? AND period_no=?")
      .run(status, revision, JSON.stringify(report.data), report.year, report.periodNo);
    return { ...existing, status, revision, data: report.data };
  })();
}
