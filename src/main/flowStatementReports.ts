import type Database from "better-sqlite3";
import {
  flowStatementTemplates, recalculateFlowStatement, parseEarningsPerShare,
  type FlowStatementColumn, type FlowStatementData, type FlowStatementKind, type FlowStatementReport
} from "../common/flowStatements";
import { formatBalanceSheetAmount, parseBalanceSheetAmount, type BalanceSheetStandard } from "../common/balanceSheet";
import type { PeriodKey, PeriodRange, TrialBalanceRow, VoucherLineInput } from "../common/contracts";
import { listChartAccounts } from "./chartAccounts";
import { queryLedger } from "./ledgers";

type Rule = readonly [code: string, sign: 1 | -1][];
const incomeRules: Record<BalanceSheetStandard, Record<string, Rule>> = {
  SBE_2011: {
    revenue: [["5001", -1], ["5051", -1]], cost: [["5401", 1], ["5402", 1]],
    taxes: [["5403", 1]], selling: [["5601", 1]], administration: [["5602", 1]], finance: [["5603", 1]],
    investment: [["5111", -1]], nonOperatingIncome: [["5301", -1]], nonOperatingExpense: [["5711", 1]], incomeTax: [["5801", 1]]
  },
  ASBE_2006: {
    revenue: [["6001", -1], ["6051", -1]], cost: [["6401", 1], ["6402", 1]], taxes: [["6403", 1]],
    finance: [["6603", 1]], otherIncome: [["6117", -1]], investment: [["6111", -1]], hedge: [["6103", -1]], fairValue: [["6101", -1]],
    creditImpairment: [["6702", -1]], assetImpairment: [["6701", -1]], disposal: [["6115", -1]],
    nonOperatingIncome: [["6301", -1]], nonOperatingExpense: [["6711", 1]], incomeTax: [["6801", 1]]
  }
};

interface PeriodRow { fiscal_year: number; period_no: number; start_date: string; end_date: string }
interface StoredRow { standard: BalanceSheetStandard; status: "draft" | "final"; revision: number; data_json: string; manual_json: string }

export function ensureFlowStatementSchema(db: Database.Database): void {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='flow_statement_reports'").get();
  if (!table) {
    db.exec(`CREATE TABLE flow_statement_reports (
      kind TEXT NOT NULL CHECK(kind IN ('income','cashflow')),
      from_year INTEGER NOT NULL, from_period_no INTEGER NOT NULL,
      fiscal_year INTEGER NOT NULL, period_no INTEGER NOT NULL,
      standard TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','final')), revision INTEGER NOT NULL,
      data_json TEXT NOT NULL, manual_json TEXT NOT NULL, saved_at TEXT,
      PRIMARY KEY(kind, from_year, from_period_no, fiscal_year, period_no))`);
    return;
  }
  const columns = db.pragma("table_info(flow_statement_reports)") as Array<{ name: string }>;
  if (columns.some((column) => column.name === "from_year")) {
    if (!columns.some((column) => column.name === "saved_at")) db.exec("ALTER TABLE flow_statement_reports ADD COLUMN saved_at TEXT");
    return;
  }
  db.transaction(() => {
    db.exec(`ALTER TABLE flow_statement_reports RENAME TO flow_statement_reports_legacy;
      CREATE TABLE flow_statement_reports (
        kind TEXT NOT NULL CHECK(kind IN ('income','cashflow')),
        from_year INTEGER NOT NULL, from_period_no INTEGER NOT NULL,
        fiscal_year INTEGER NOT NULL, period_no INTEGER NOT NULL,
        standard TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','final')), revision INTEGER NOT NULL,
        data_json TEXT NOT NULL, manual_json TEXT NOT NULL, saved_at TEXT,
        PRIMARY KEY(kind, from_year, from_period_no, fiscal_year, period_no));
      INSERT INTO flow_statement_reports
        SELECT kind, fiscal_year, period_no, fiscal_year, period_no, standard, status, revision, data_json, manual_json,
          ${columns.some((column) => column.name === "saved_at") ? "saved_at" : "NULL"}
        FROM flow_statement_reports_legacy;
      DROP TABLE flow_statement_reports_legacy;`);
  })();
}

function standardFor(db: Database.Database): BalanceSheetStandard {
  const row = db.prepare("SELECT value FROM bookset_meta WHERE key='accounting_standard_code'").get() as { value: string } | undefined;
  if (row?.value !== "SBE_2011" && row?.value !== "ASBE_2006") throw new Error("账套会计准则无效。");
  return row.value;
}

function validateKind(kind: FlowStatementKind): void {
  if (kind !== "income" && kind !== "cashflow") throw new Error("报表类型无效。");
}

function periodFor(db: Database.Database, period: PeriodKey): PeriodRow {
  if (!period || !Number.isInteger(period.year) || !Number.isInteger(period.periodNo)) throw new Error("会计期间无效。");
  const row = db.prepare("SELECT fiscal_year,period_no,start_date,end_date FROM fiscal_periods WHERE fiscal_year=? AND period_no=?")
    .get(period.year, period.periodNo) as PeriodRow | undefined;
  if (!row) throw new Error("会计期间不存在。");
  return row;
}

function rangeFor(db: Database.Database, range: PeriodRange): { from: PeriodRow; to: PeriodRow } {
  if (!range || !range.from || !range.to) throw new Error("起止会计期间无效。");
  const from = periodFor(db, range.from);
  const to = periodFor(db, range.to);
  if (from.start_date > to.start_date) throw new Error("请选择有效的起止会计期间。");
  return { from, to };
}

function validateData(kind: FlowStatementKind, standard: BalanceSheetStandard, data: FlowStatementData, final: boolean): void {
  if (!data || typeof data.number !== "string" || data.number.length > 100) throw new Error("报表编号无效。");
  const template = flowStatementTemplates[kind][standard];
  const entries = template.items.filter((item) => !item.heading);
  for (const column of [data.first, data.second]) {
    if (!column || typeof column !== "object" || Array.isArray(column) || Object.keys(column).length !== entries.length) throw new Error("报表数据不完整。");
    for (const entry of entries) {
      const value = column[entry.id];
      if (typeof value !== "string" || value.length > 32) throw new Error("报表数据无效。");
      const amount = entry.id === "basicEps" || entry.id === "dilutedEps" ? parseEarningsPerShare(value) : parseBalanceSheetAmount(value);
      if (final && amount === null) throw new Error(`请填写有效金额：${entry.label}。`);
    }
    if (final) recalculateFlowStatement(template, column);
  }
}

export function getFlowStatement(db: Database.Database, booksetId: number, kind: FlowStatementKind, range: PeriodRange): FlowStatementReport | null {
  validateKind(kind);
  rangeFor(db, range);
  ensureFlowStatementSchema(db);
  const row = db.prepare(`SELECT standard,status,revision,data_json,manual_json FROM flow_statement_reports
    WHERE kind=? AND from_year=? AND from_period_no=? AND fiscal_year=? AND period_no=?`)
    .get(kind, range.from.year, range.from.periodNo, range.to.year, range.to.periodNo) as StoredRow | undefined;
  if (!row) return null;
  if (row.standard !== standardFor(db)) throw new Error("报表准则与账套不一致。");
  const data = JSON.parse(row.data_json) as FlowStatementData;
  validateData(kind, row.standard, data, row.status === "final");
  if (row.status === "draft") {
    const template = flowStatementTemplates[kind][row.standard];
    data.first = recalculateFlowStatement(template, data.first);
    data.second = recalculateFlowStatement(template, data.second);
  }
  const manual = JSON.parse(row.manual_json) as Record<FlowStatementColumn, string[]>;
  if (!manual || !Array.isArray(manual.first) || !Array.isArray(manual.second) ||
      [...manual.first, ...manual.second].some((id) => typeof id !== "string")) throw new Error("报表人工标记无效。");
  return { booksetId, kind, range, year: range.to.year, periodNo: range.to.periodNo,
    standard: row.standard, status: row.status, revision: row.revision, data, manual };
}

function incomeColumn(db: Database.Database, standard: BalanceSheetStandard, from: PeriodRow, to: PeriodRow): {
  values: Record<string, string>; manual: string[];
} {
  const template = flowStatementTemplates.income[standard];
  const balances = queryLedger(db, { kind: "trial-balance", rootsOnly: true,
    from: { year: from.fiscal_year, periodNo: from.period_no }, to: { year: to.fiscal_year, periodNo: to.period_no } }).balances;
  const accounts = listChartAccounts(db).filter((account) => account.level === 1);
  const category = new Map(accounts.map((account) => [account.code, account.category]));
  const ambiguous = new Set<string>();
  const vouchers = db.prepare("SELECT payload_json FROM voucher_records WHERE status='posted' AND voucher_date BETWEEN ? AND ?")
    .all(from.start_date, to.end_date) as Array<{ payload_json: string }>;
  for (const voucher of vouchers) {
    const data = JSON.parse(voucher.payload_json) as { lines: VoucherLineInput[] };
    if (!Array.isArray(data.lines)) throw new Error("凭证分录无效，无法编制利润表。");
    const codes = [...new Set(data.lines.filter((line) => line.debit || line.credit).map((line) => line.accountCode))];
    const profitCodes = codes.filter((code) => category.get(code) === "损益");
    if (profitCodes.length > 1 || codes.some((code) => category.get(code) === "所有者权益")) {
      profitCodes.forEach((code) => ambiguous.add(code));
    }
  }
  const byCode = new Map<string, TrialBalanceRow>(balances.map((row) => [row.code, row]));
  const values: Record<string, string> = {};
  const manual: string[] = [];
  for (const entry of template.items) {
    if (entry.heading || entry.formula) continue;
    const terms = incomeRules[standard][entry.id];
    if (!terms || terms.some(([code]) => !byCode.has(code) || ambiguous.has(code))) {
      values[entry.id] = "";
      manual.push(entry.id);
      continue;
    }
    let amount = 0;
    for (const [code, sign] of terms) {
      const balance = byCode.get(code)!;
      amount += sign * (Math.round(balance.debit * 100) - Math.round(balance.credit * 100));
      if (!Number.isSafeInteger(amount)) throw new Error("报表金额超出计算范围。");
    }
    values[entry.id] = formatBalanceSheetAmount(amount);
  }
  return { values: recalculateFlowStatement(template, values), manual };
}

export function createFlowStatement(db: Database.Database, booksetId: number, kind: FlowStatementKind, range: PeriodRange): FlowStatementReport {
  validateKind(kind);
  const { from: selectedFrom, to: selectedTo } = rangeFor(db, range);
  ensureFlowStatementSchema(db);
  return db.transaction((): FlowStatementReport => {
    if (getFlowStatement(db, booksetId, kind, range)) throw new Error("该期间报表已存在，请重新加载。");
    const standard = standardFor(db);
    const template = flowStatementTemplates[kind][standard];
    const entries = template.items.filter((item) => !item.heading);
    const blank = (): Record<string, string> => Object.fromEntries(entries.map((entry) => [entry.id, ""]));
    const manualIds = (): string[] => entries.filter((entry) => !entry.formula).map((entry) => entry.id);
    const manual: Record<FlowStatementColumn, string[]> = { first: manualIds(), second: manualIds() };
    let first = blank(), second = blank();
    if (kind === "income") {
      const meta = db.prepare("SELECT key,value FROM bookset_meta WHERE key IN ('enable_fiscal_year','enable_fiscal_period_no')")
        .all() as Array<{ key: string; value: string }>;
      const enabled = periodFor(db, { year: Number(meta.find((row) => row.key === "enable_fiscal_year")?.value),
        periodNo: Number(meta.find((row) => row.key === "enable_fiscal_period_no")?.value) });
      if (selectedFrom.start_date < enabled.start_date) throw new Error("会计期间不能早于账套启用期间。");
      const current = incomeColumn(db, standard, selectedFrom, selectedTo);
      if (standard === "SBE_2011") {
        const start = db.prepare(`SELECT fiscal_year,period_no,start_date,end_date FROM fiscal_periods
          WHERE fiscal_year=? AND start_date>=? AND start_date<=? ORDER BY start_date LIMIT 1`)
          .get(selectedTo.fiscal_year, enabled.start_date, selectedTo.start_date) as PeriodRow | undefined;
        if (!start) throw new Error("无法确定本年起始期间。");
        const year = incomeColumn(db, standard, start, selectedTo);
        first = year.values; manual.first = year.manual;
        second = current.values; manual.second = current.manual;
      } else {
        first = current.values; manual.first = current.manual;
        const periods = db.prepare(`SELECT fiscal_year,period_no,start_date,end_date FROM fiscal_periods ORDER BY start_date`)
          .all() as PeriodRow[];
        const fromIndex = periods.findIndex((period) => period.fiscal_year === selectedFrom.fiscal_year && period.period_no === selectedFrom.period_no);
        const toIndex = periods.findIndex((period) => period.fiscal_year === selectedTo.fiscal_year && period.period_no === selectedTo.period_no);
        const previousFrom = periods[fromIndex - (toIndex - fromIndex + 1)];
        const previousTo = periods[fromIndex - 1];
        if (previousFrom && previousTo && previousFrom.start_date >= enabled.start_date) {
          const result = incomeColumn(db, standard, previousFrom, previousTo);
          second = result.values; manual.second = result.manual;
        }
      }
    }
    const data = { number: template.number, first, second };
    db.prepare(`INSERT INTO flow_statement_reports
      (kind,from_year,from_period_no,fiscal_year,period_no,standard,status,revision,data_json,manual_json,saved_at)
      VALUES (?,?,?,?,?,?,'draft',1,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
      .run(kind, range.from.year, range.from.periodNo, range.to.year, range.to.periodNo, standard, JSON.stringify(data), JSON.stringify(manual));
    return { booksetId, kind, range, year: range.to.year, periodNo: range.to.periodNo,
      standard, status: "draft", revision: 1, data, manual };
  })();
}

export function saveFlowStatement(db: Database.Database, report: FlowStatementReport, final: boolean, reopen = false): FlowStatementReport {
  return db.transaction((): FlowStatementReport => {
    const existing = getFlowStatement(db, report.booksetId, report.kind, report.range);
    if (!existing) throw new Error("报表不存在，请重新加载。");
    if (existing.status === "final" && !reopen) throw new Error("报表已入库，不能修改。");
    if (existing.status !== "final" && reopen) throw new Error("报表状态已改变，请重新加载。");
    if (report.revision !== existing.revision || report.standard !== existing.standard) throw new Error("报表已被修改，请重新加载。");
    validateData(existing.kind, existing.standard, report.data, false);
    const template = flowStatementTemplates[existing.kind][existing.standard];
    const data = { ...report.data,
      first: recalculateFlowStatement(template, report.data.first),
      second: recalculateFlowStatement(template, report.data.second) };
    validateData(existing.kind, existing.standard, data, final);
    const revision = existing.revision + 1, status = final ? "final" : "draft";
    db.prepare(`UPDATE flow_statement_reports SET status=?,revision=?,data_json=?,saved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE kind=? AND from_year=? AND from_period_no=? AND fiscal_year=? AND period_no=?`)
      .run(status, revision, JSON.stringify(data), report.kind, report.range.from.year, report.range.from.periodNo, report.year, report.periodNo);
    return { ...existing, status, revision, data };
  })();
}

export function reopenFlowStatement(db: Database.Database, report: FlowStatementReport): FlowStatementReport {
  return db.transaction((): FlowStatementReport => {
    const existing = getFlowStatement(db, report.booksetId, report.kind, report.range);
    if (!existing) throw new Error("报表不存在，请重新加载。");
    if (report.revision !== existing.revision || report.standard !== existing.standard) throw new Error("报表已被修改，请重新加载。");
    if (existing.status !== "final") throw new Error("报表未入库，请重新加载。");
    const template = flowStatementTemplates[existing.kind][existing.standard];
    const data = { ...existing.data,
      first: recalculateFlowStatement(template, existing.data.first),
      second: recalculateFlowStatement(template, existing.data.second) };
    const revision = existing.revision + 1;
    db.prepare(`UPDATE flow_statement_reports SET status='draft',revision=?,saved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE kind=? AND from_year=? AND from_period_no=? AND fiscal_year=? AND period_no=?`)
      .run(revision, report.kind, report.range.from.year, report.range.from.periodNo, report.year, report.periodNo);
    return { ...existing, status: "draft", revision, data };
  })();
}
