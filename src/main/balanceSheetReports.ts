import type Database from "better-sqlite3";
import {
  balanceSheetFormulaOverrides, balanceSheetImbalances, balanceSheetTemplates, calculateBalanceSheetTotals, formatBalanceSheetAmount,
  parseBalanceSheetAmount, recalculateBalanceSheet,
  type BalanceSheetData, type BalanceSheetReport, type BalanceSheetStandard
} from "../common/balanceSheet";
import type { PeriodKey } from "../common/contracts";
import { queryBalanceSheetLedger, queryLedger } from "./ledgers";
import { balanceSheetFromLedger } from "./balanceSheetBalances";

interface StoredReport {
  standard: BalanceSheetStandard;
  status: "draft" | "final";
  revision: number;
  data_json: string;
  manual_json: string;
}

export function ensureBalanceSheetSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS balance_sheet_reports (
    fiscal_year INTEGER NOT NULL, period_no INTEGER NOT NULL,
    standard TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','final')),
    revision INTEGER NOT NULL, data_json TEXT NOT NULL, manual_json TEXT NOT NULL, saved_at TEXT,
    PRIMARY KEY (fiscal_year, period_no)
  )`);
  const columns = db.pragma("table_info(balance_sheet_reports)") as Array<{ name: string }>;
  if (!columns.some((column) => column.name === "saved_at")) db.exec("ALTER TABLE balance_sheet_reports ADD COLUMN saved_at TEXT");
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

function dataFor(standard: BalanceSheetStandard, data: BalanceSheetData, final: boolean,
  provenance?: Pick<BalanceSheetReport, "standard" | "manual" | "priorManual">): void {
  const entries = [...balanceSheetTemplates[standard].assets, ...balanceSheetTemplates[standard].liabilities].filter((entry) => !entry.heading);
  if (!data || typeof data !== "object") throw new Error("报表数据无效。");
  if (typeof data.number !== "string" || data.number.length > 100) throw new Error("表格编号无效。");
  for (const key of ["current", "prior"] as const) {
    const column = data[key];
    if (!column || typeof column !== "object" || Array.isArray(column) ||
        Object.keys(column).length !== entries.length) throw new Error("报表数据不完整。");
    for (const entry of entries) {
      const value = column[entry.id];
      if (typeof value !== "string" || value.length > 32) throw new Error("报表数据无效。");
      if (final && parseBalanceSheetAmount(value) === null) throw new Error(`请填写有效金额：${entry.label}。`);
    }
    if (final) {
      calculateBalanceSheetTotals(balanceSheetTemplates[standard],
        Object.fromEntries(entries.map((entry) => [entry.id, parseBalanceSheetAmount(column[entry.id]!)])),
        provenance ? balanceSheetFormulaOverrides(provenance, key) : new Set(["inventory"]));
    }
  }
}

function readData(standard: BalanceSheetStandard, json: string, final: boolean): BalanceSheetData {
  const data = JSON.parse(json) as BalanceSheetData;
  if (data && typeof data === "object" && data.number === undefined) data.number = balanceSheetTemplates[standard].title;
  dataFor(standard, data, final);
  return data;
}

function priorSource(db: Database.Database, standard: BalanceSheetStandard, year: number): Record<string, string> | null {
  const enable = db.prepare("SELECT value FROM bookset_meta WHERE key = 'enable_fiscal_year'").get() as { value: string } | undefined;
  if (!enable || !Number.isInteger(Number(enable.value))) throw new Error("账套启用年度无效。");
  if (year <= Number(enable.value)) {
    const template = balanceSheetTemplates[standard];
    return Object.fromEntries([...template.assets, ...template.liabilities]
      .filter((entry) => !entry.heading).map((entry) => [entry.id, "0.00"]));
  }
  const previous = db.prepare(`SELECT r.standard, r.status, r.revision, r.data_json, r.manual_json
    FROM balance_sheet_reports r WHERE r.fiscal_year = ? AND r.status='final' AND r.period_no = (
      SELECT period_no FROM fiscal_periods WHERE fiscal_year = ? ORDER BY end_date DESC LIMIT 1
    )`).get(year - 1, year - 1) as StoredReport | undefined;
  return previous && previous.standard === standard ? readData(standard, previous.data_json, true).current : null;
}

export function getBalanceSheet(db: Database.Database, booksetId: number, period: PeriodKey): BalanceSheetReport | null {
  periodExists(db, period);
  ensureBalanceSheetSchema(db);
  const row = db.prepare("SELECT standard, status, revision, data_json, manual_json FROM balance_sheet_reports WHERE fiscal_year = ? AND period_no = ?")
    .get(period.year, period.periodNo) as StoredReport | undefined;
  if (!row) return null;
  if (row.standard !== standardFor(db)) throw new Error("报表准则与账套不一致。");
  const data = readData(row.standard, row.data_json, row.status === "final");
  const stored: unknown = JSON.parse(row.manual_json);
  let manual: unknown;
  let priorManual: unknown;
  if (Array.isArray(stored)) {
    manual = stored;
    const source = priorSource(db, row.standard, period.year);
    const template = balanceSheetTemplates[row.standard];
    priorManual = [...template.assets, ...template.liabilities].filter((entry) => {
      if (entry.heading || (entry.formula && entry.id !== "inventory")) return false;
      const saved = parseBalanceSheetAmount(data.prior[entry.id] ?? "");
      const original = parseBalanceSheetAmount(source?.[entry.id] ?? "");
      return saved === null || original === null || saved !== original;
    }).map((entry) => entry.id);
  } else if (stored && typeof stored === "object" && "current" in stored && "prior" in stored) {
    manual = stored.current;
    priorManual = stored.prior;
  }
  if (!Array.isArray(manual) || !Array.isArray(priorManual) ||
      [...manual, ...priorManual].some((id) => typeof id !== "string")) throw new Error("报表人工填列标记无效。");
  let manualIds: string[] = manual;
  let priorManualIds: string[] = priorManual;
  let revision = row.revision;
  const pending = row.status === "draft"
    ? ["prepayments", "accountsPayable", "accountsReceivable", "advances", "capital", "retainedEarnings",
      "rawMaterials", "finishedGoods", "turnoverMaterials"]
      .filter((id) => manualIds.includes(id) && data.current[id]?.trim() === "")
    : [];
  let filled: string[] = [];
  if (pending.length) {
    const needsDetails = pending.some((id) => id === "prepayments" || id === "accountsPayable");
    const balances = (needsDetails ? queryBalanceSheetLedger(db, period)
      : queryLedger(db, { kind: "trial-balance", from: period, to: period, rootsOnly: true })).balances;
    const calculated = balanceSheetFromLedger(row.standard, balances, needsDetails ? balances : undefined);
    filled = pending.filter((id) => calculated.values[id] !== null && calculated.values[id] !== undefined);
    for (const id of filled) data.current[id] = formatBalanceSheetAmount(calculated.values[id]!);
    manualIds = manualIds.filter((id) => !filled.includes(id));
  }
  const currentInventory = row.status === "draft" && row.standard === "SBE_2011" &&
    manualIds.includes("inventory") && data.current.inventory?.trim() === "";
  const priorInventory = row.status === "draft" && row.standard === "SBE_2011" &&
    priorManualIds.includes("inventory") && priorManualIds.includes("workInProgress") && data.prior.inventory?.trim() === "";
  if (currentInventory) manualIds = manualIds.filter((id) => id !== "inventory");
  if (priorInventory) priorManualIds = priorManualIds.filter((id) => id !== "inventory");
  if (row.status === "draft") {
    const provenance = { standard: row.standard, manual: manualIds, priorManual: priorManualIds };
    data.current = recalculateBalanceSheet(row.standard, data.current, balanceSheetFormulaOverrides(provenance, "current"));
    data.prior = recalculateBalanceSheet(row.standard, data.prior, balanceSheetFormulaOverrides(provenance, "prior"));
    if (filled.length || currentInventory || priorInventory) {
      const result = db.prepare(`UPDATE balance_sheet_reports SET revision = revision + 1, data_json = ?, manual_json = ?,
        saved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE fiscal_year = ? AND period_no = ? AND status = 'draft' AND revision = ?`)
        .run(JSON.stringify(data), JSON.stringify({ current: manualIds, prior: priorManualIds }), period.year, period.periodNo, revision);
      if (result.changes !== 1) throw new Error("报表已被修改，请重新加载。");
      revision += 1;
    }
  }
  return { booksetId, year: period.year, periodNo: period.periodNo, standard: row.standard, status: row.status,
    revision, data, manual: manualIds, priorManual: priorManualIds };
}

export function createBalanceSheet(db: Database.Database, booksetId: number, period: PeriodKey): BalanceSheetReport {
  periodExists(db, period);
  ensureBalanceSheetSchema(db);
  return db.transaction((): BalanceSheetReport => {
    if (getBalanceSheet(db, booksetId, period)) throw new Error("该期间报表已存在，请重新加载。");
    const standard = standardFor(db);
    const template = balanceSheetTemplates[standard];
    const balances = queryBalanceSheetLedger(db, period).balances;
    const { values, manual } = balanceSheetFromLedger(standard, balances, balances);
    const currentValues = calculateBalanceSheetTotals(template, values);
    const entries = [...template.assets, ...template.liabilities].filter((item) => !item.heading);
    const current = Object.fromEntries(entries.map((entry) => [entry.id, formatBalanceSheetAmount(currentValues[entry.id] ?? null)]));
    const source = priorSource(db, standard, period.year);
    const prior = source ? { ...source } : Object.fromEntries(entries.map((entry) => [entry.id, ""]));
    const priorManual = source ? [] : entries.filter((entry) => !entry.formula).map((entry) => entry.id);
    const data = { number: template.title, current, prior };
    db.prepare(`INSERT INTO balance_sheet_reports
      (fiscal_year,period_no,standard,status,revision,data_json,manual_json,saved_at)
      VALUES (?,?,?,'draft',1,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
      .run(period.year, period.periodNo, standard, JSON.stringify(data), JSON.stringify({ current: manual, prior: priorManual }));
    return { booksetId, year: period.year, periodNo: period.periodNo, standard, status: "draft", revision: 1, data, manual, priorManual };
  })();
}

export function reopenBalanceSheet(db: Database.Database, report: BalanceSheetReport): BalanceSheetReport {
  periodExists(db, { year: report.year, periodNo: report.periodNo });
  ensureBalanceSheetSchema(db);
  return db.transaction((): BalanceSheetReport => {
    const existing = getBalanceSheet(db, report.booksetId, { year: report.year, periodNo: report.periodNo });
    if (!existing) throw new Error("报表不存在，请重新加载。");
    if (report.revision !== existing.revision || report.standard !== existing.standard) throw new Error("报表已被修改，请重新加载。");
    if (existing.status !== "final") throw new Error("报表未入库，请重新加载。");
    const data = { ...existing.data,
      current: recalculateBalanceSheet(existing.standard, existing.data.current, balanceSheetFormulaOverrides(existing, "current")),
      prior: recalculateBalanceSheet(existing.standard, existing.data.prior, balanceSheetFormulaOverrides(existing, "prior")) };
    const revision = existing.revision + 1;
    db.prepare("UPDATE balance_sheet_reports SET status='draft', revision=?, saved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE fiscal_year=? AND period_no=?")
      .run(revision, report.year, report.periodNo);
    return { ...existing, status: "draft", revision, data };
  })();
}

export function saveBalanceSheet(db: Database.Database, report: BalanceSheetReport, final: boolean, reopen = false): BalanceSheetReport {
  periodExists(db, { year: report.year, periodNo: report.periodNo });
  ensureBalanceSheetSchema(db);
  return db.transaction((): BalanceSheetReport => {
    const existing = getBalanceSheet(db, report.booksetId, { year: report.year, periodNo: report.periodNo });
    if (!existing) throw new Error("报表不存在，请重新加载。");
    if (existing.status === "final" && !reopen) throw new Error("报表已入库，不能修改。");
    if (existing.status !== "final" && reopen) throw new Error("报表状态已改变，请重新加载。");
    if (report.revision !== existing.revision || report.standard !== existing.standard) throw new Error("报表已被修改，请重新加载。");
    dataFor(existing.standard, report.data, false);
    const data = { ...report.data,
      current: recalculateBalanceSheet(existing.standard, report.data.current, balanceSheetFormulaOverrides(existing, "current")),
      prior: recalculateBalanceSheet(existing.standard, report.data.prior, balanceSheetFormulaOverrides(existing, "prior")) };
    const imbalances = balanceSheetImbalances(data, balanceSheetTemplates[existing.standard].priorLabel);
    if (imbalances.length) throw new Error(`资产负债表不平衡，${imbalances.join("、")}的资产总计与负债和所有者权益（或股东权益）总计不相等。`);
    dataFor(existing.standard, data, final, existing);
    const revision = existing.revision + 1;
    const status = final ? "final" : "draft";
    db.prepare("UPDATE balance_sheet_reports SET status=?, revision=?, data_json=?, manual_json=?, saved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE fiscal_year=? AND period_no=?")
      .run(status, revision, JSON.stringify(data), JSON.stringify({ current: existing.manual, prior: existing.priorManual }), report.year, report.periodNo);
    return { ...existing, status, revision, data };
  })();
}
