import type Database from "better-sqlite3";
import { amountInCents } from "../common/amount";
import type { ChartAccount, ContactBalanceResult, LedgerQuery, LedgerResult, LedgerRow, PeriodKey, TrialBalanceRow, VoucherLineInput } from "../common/contracts";
import { cashierJournals } from "../common/cashierJournal";
import { listChartAccounts } from "./chartAccounts";

interface Period {
  fiscal_year: number;
  period_no: number;
  start_date: string;
  end_date: string;
}

interface Posting {
  date: string;
  voucherNo: number;
  voucherId: number;
  lineNo: number;
  rootCode: string;
  accountCode: string;
  summary: string;
  debit: number;
  credit: number;
  unposted: boolean;
  period: Period;
}

function cents(value: number): number {
  if (!Number.isFinite(value)) throw new Error("凭证金额无效，无法生成账簿。");
  const result = amountInCents(value);
  if (!Number.isSafeInteger(result)) throw new Error("凭证金额超出计算范围。");
  return result;
}

function add(a: number, b: number): number {
  const result = a + b;
  if (!Number.isSafeInteger(result)) throw new Error("账簿金额超出计算范围。");
  return result;
}

function money(value: number): number { return value / 100; }
function direction(value: number): "借" | "贷" | "平" { return value > 0 ? "借" : value < 0 ? "贷" : "平"; }
function periodLabel(period: Period): string { return `${String(period.fiscal_year).padStart(4, "0")}-${String(period.period_no).padStart(2, "0")}`; }

function loadLedgerData(db: Database.Database, query: LedgerQuery, detailRoots?: ReadonlySet<string>) {
  if (!["general", "subsidiary", "journal", "trial-balance"].includes(query.kind)) throw new Error("账簿类型无效。");
  if (query.includeUnposted !== undefined && typeof query.includeUnposted !== "boolean") throw new Error("未记账凭证查询选项无效。");
  if (query.closingReport !== undefined &&
    ((query.closingReport !== "trial-balance" && query.closingReport !== "account-balance" && query.closingReport !== "account-summary") ||
      query.kind !== "trial-balance" || query.from.year !== query.to.year || query.from.periodNo !== query.to.periodNo)) {
    throw new Error("期末报表查询无效，请选择一个会计期间。");
  }
  if (query.cashierJournal !== undefined &&
    (query.cashierJournal !== "cash" && query.cashierJournal !== "bank" ||
      query.kind !== "journal" || query.accountCode !== cashierJournals[query.cashierJournal].accountCode)) {
    throw new Error("出纳日记账查询无效。");
  }
  const accounts = listChartAccounts(db);
  const account = query.kind === "trial-balance" ? undefined : accounts.find((item) => item.code === query.accountCode);
  if (query.kind !== "trial-balance" && !account) {
    throw new Error(query.cashierJournal ? "出纳日记账对应的科目不存在，请检查科目表。" : "请选择有效科目。");
  }
  if ((query.kind === "general" || query.kind === "journal") && account?.level !== 1) throw new Error("请选择总账科目。");

  const periods = db.prepare("SELECT fiscal_year, period_no, start_date, end_date FROM fiscal_periods ORDER BY start_date, fiscal_year, period_no").all() as Period[];
  const fromIndex = periods.findIndex((period) => period.fiscal_year === query.from.year && period.period_no === query.from.periodNo);
  const toIndex = periods.findIndex((period) => period.fiscal_year === query.to.year && period.period_no === query.to.periodNo);
  if (fromIndex < 0 || toIndex < fromIndex) throw new Error("请选择有效的起止会计期间。");
  for (let index = 0; index < periods.length; index += 1) {
    const period = periods[index]!;
    if (period.start_date > period.end_date || (index > 0 && periods[index - 1]!.end_date >= period.start_date)) {
      throw new Error("会计期间日期无效或重叠，请先检查期间设置。");
    }
  }
  const from = periods[fromIndex]!;
  const to = periods[toIndex]!;
  const meta = db.prepare("SELECT key, value FROM bookset_meta WHERE key IN ('enable_fiscal_year', 'enable_fiscal_period_no')")
    .all() as Array<{ key: string; value: string }>;
  const enabled = periods.find((period) => period.fiscal_year === Number(meta.find((item) => item.key === "enable_fiscal_year")?.value) &&
    period.period_no === Number(meta.find((item) => item.key === "enable_fiscal_period_no")?.value));
  if (!enabled) throw new Error("账套启用期间不存在，无法计算期初余额。");
  if (from.start_date < enabled.start_date) throw new Error("查询起始期间不能早于账套启用期间。");

  const rootCodes = new Set(accounts.filter((item) => item.level === 1).map((item) => item.code));
  const validCodes = new Set(accounts.map((item) => item.code));
  const rows = db.prepare(`SELECT voucher_id, voucher_date, voucher_no, status, payload_json FROM voucher_records
    WHERE (status = 'posted' OR ? = 1) AND voucher_date <= ? ORDER BY voucher_date, voucher_no, voucher_id`)
    .all(query.includeUnposted ? 1 : 0, to.end_date) as Array<{ voucher_id: number; voucher_date: string; voucher_no: number; status: "draft" | "posted"; payload_json: string }>;
  const postings: Posting[] = [];
  for (const row of rows) {
    if (row.voucher_date < enabled.start_date) throw new Error(`凭证 ${row.voucher_id} 早于账套启用期间，无法计算期初余额。`);
    const matches = periods.filter((period) => period.start_date <= row.voucher_date && period.end_date >= row.voucher_date);
    if (matches.length !== 1) throw new Error(`凭证 ${row.voucher_id} 的日期不属于唯一的会计期间。`);
    const payload = JSON.parse(row.payload_json) as { lines: VoucherLineInput[] };
    if (!Array.isArray(payload.lines)) throw new Error(`凭证 ${row.voucher_id} 的分录数据无效。`);
    for (const line of payload.lines) {
      if (!line.accountCode && !line.debit && !line.credit) continue;
      if (!rootCodes.has(line.accountCode) || typeof line.detail !== "string" || typeof line.summary !== "string") {
        throw new Error(`凭证 ${row.voucher_id} 的科目或分录数据无效。`);
      }
      const needsDetail = query.kind === "trial-balance"
        ? !query.rootsOnly && (!detailRoots || detailRoots.has(line.accountCode))
        : account?.level !== 1 && account?.code.startsWith(line.accountCode);
      const detail = line.detail.trim();
      const code = line.detailAccountCode || (detail ? undefined : line.accountCode);
      if (code && (!validCodes.has(code) || !code.startsWith(line.accountCode))) {
        throw new Error(`凭证 ${row.voucher_id} 的科目编码无效。`);
      }
      if (needsDetail && (!code || !validCodes.has(code) || !code.startsWith(line.accountCode))) {
        throw new Error(`凭证 ${row.voucher_id} 的明细“${detail}”缺少有效科目编码，请先处理。`);
      }
      postings.push({ date: row.voucher_date, voucherNo: row.voucher_no, voucherId: row.voucher_id, lineNo: line.lineNo,
        rootCode: line.accountCode, accountCode: code ?? line.accountCode, summary: line.summary,
        debit: cents(line.debit), credit: cents(line.credit), unposted: row.status !== "posted", period: matches[0]! });
    }
  }
  postings.sort((a, b) => a.date.localeCompare(b.date) || a.voucherNo - b.voucherNo || a.voucherId - b.voucherId || a.lineNo - b.lineNo);

  return { accounts, account, periods, fromIndex, toIndex, from, postings };
}

function queryLedgerInternal(db: Database.Database, query: LedgerQuery, detailRoots?: ReadonlySet<string>): LedgerResult {
  const { accounts, account, periods, fromIndex, toIndex, from, postings } = loadLedgerData(db, query, detailRoots);
  const matchesAccount = (posting: Posting, target: ChartAccount): boolean =>
    target.level === 1 ? posting.rootCode === target.code : posting.accountCode.startsWith(target.code);
  const sum = (items: Posting[]): { debit: number; credit: number; net: number } => {
    let debit = 0, credit = 0;
    for (const item of items) { debit = add(debit, item.debit); credit = add(credit, item.credit); }
    return { debit, credit, net: add(debit, -credit) };
  };
  const unposted = (items: Posting[]): boolean => items.some((item) => item.unposted);
  const unpostedNumbers = (items: Posting[]): number[] => [...new Set(items.filter((item) => item.unposted).map((item) => item.voucherNo))];
  if (query.kind === "trial-balance") {
    const visible = query.rootsOnly ? accounts.filter((item) => item.level === 1) : accounts;
    const balances: TrialBalanceRow[] = visible.map((item) => {
      const selected = postings.filter((posting) => matchesAccount(posting, item));
      const opening = sum(selected.filter((posting) => posting.date < from.start_date)).net;
      const movement = sum(selected.filter((posting) => posting.date >= from.start_date));
      const closing = add(opening, movement.net);
      return { code: item.code, name: item.name, category: item.category, level: item.level, openingDebit: money(Math.max(opening, 0)),
        openingCredit: money(Math.max(-opening, 0)), debit: money(movement.debit), credit: money(movement.credit),
        closingDebit: money(Math.max(closing, 0)), closingCredit: money(Math.max(-closing, 0)),
        ...(unposted(selected) ? { unposted: true } : {}),
        ...(unposted(selected.filter((posting) => posting.date >= from.start_date)) ? { unpostedMovement: true } : {}) };
    });
    return { kind: query.kind, rows: [], balances };
  }

  const selected = postings.filter((posting) => matchesAccount(posting, account!));
  const openingItems = selected.filter((posting) => posting.date < from.start_date);
  let running = sum(openingItems).net;
  const ledgerRows: LedgerRow[] = [{ kind: "opening", date: "", voucherNo: "", summary: "期初余额", debit: 0, credit: 0, direction: direction(running), balance: money(Math.abs(running)),
    ...(unposted(openingItems) ? { unposted: true } : {}) }];
  for (const period of periods.slice(fromIndex, toIndex + 1)) {
    const items = selected.filter((item) => item.period.fiscal_year === period.fiscal_year && item.period.period_no === period.period_no);
    for (const item of items) {
      running = add(running, add(item.debit, -item.credit));
      if (query.kind !== "general") ledgerRows.push({ kind: "entry", date: item.date, voucherNo: String(item.voucherNo).padStart(4, "0"), voucherId: item.voucherId,
        summary: item.summary, debit: money(item.debit), credit: money(item.credit), direction: direction(running), balance: money(Math.abs(running)),
        ...(item.unposted ? { unposted: true } : {}) });
    }
    const month = sum(items);
    const yearItems = selected.filter((item) => item.period.fiscal_year === period.fiscal_year && item.date <= period.end_date);
    const year = sum(yearItems);
    ledgerRows.push({ kind: "period", date: periodLabel(period), voucherNo: "", summary: "本月合计",
      debit: money(month.debit), credit: money(month.credit), direction: direction(running), balance: money(Math.abs(running)),
      ...(unposted(items) ? { unposted: true, ...(query.kind === "general" ? { unpostedVoucherNos: unpostedNumbers(items) } : {}) } : {}) });
    ledgerRows.push({ kind: "year", date: periodLabel(period), voucherNo: "", summary: "本年累计",
      debit: money(year.debit), credit: money(year.credit), direction: direction(running), balance: money(Math.abs(running)),
      ...(unposted(yearItems) ? { unposted: true } : {}) });
  }
  return { kind: query.kind, account, rows: ledgerRows, balances: [] };
}

export function queryLedger(db: Database.Database, query: LedgerQuery, detailRoots?: ReadonlySet<string>): LedgerResult {
  return queryLedgerInternal(db, query, detailRoots);
}

export function queryBalanceSheetLedger(db: Database.Database, period: PeriodKey): LedgerResult {
  return queryLedgerInternal(db, { kind: "trial-balance", from: period, to: period },
    new Set(["1123", "2202"]));
}

function queryContactBalances(db: Database.Database, from: PeriodKey, to: PeriodKey, rootCode: "1123" | "2203", rootName: string): ContactBalanceResult {
  const data = loadLedgerData(db, { kind: "trial-balance", from, to });
  if (!data.accounts.some((account) => account.level === 1 && account.code === rootCode)) {
    throw new Error(`${rootName}科目不存在，请检查科目表。`);
  }
  const periods = data.periods.slice(data.fromIndex, data.toIndex + 1);
  const relevant = data.postings.filter((posting) => posting.rootCode === rootCode && posting.accountCode !== rootCode);
  const activeCodes = new Set(relevant.filter((posting) => posting.date >= data.from.start_date && (posting.debit !== 0 || posting.credit !== 0))
    .map((posting) => posting.accountCode));
  const rows = data.accounts.filter((account) => activeCodes.has(account.code)).map((account) => {
    const items = relevant.filter((posting) => posting.accountCode === account.code);
    let running = 0;
    for (const item of items) {
      if (item.date < data.from.start_date) running = add(running, add(item.debit, -item.credit));
    }
    const balances = periods.map((period) => {
      const opening = running;
      let debit = 0, credit = 0;
      for (const item of items) {
        if (item.period === period) {
          debit = add(debit, item.debit);
          credit = add(credit, item.credit);
        }
      }
      running = add(running, add(debit, -credit));
      return { openingBalance: money(Math.abs(opening)), openingDirection: direction(opening),
        debit: money(debit), credit: money(credit), closingBalance: money(Math.abs(running)), direction: direction(running) };
    });
    return { code: account.code, name: account.name, balances };
  });
  return { periods: periods.map((period) => ({ year: period.fiscal_year, periodNo: period.period_no })), rows };
}

export function queryPrepayments(db: Database.Database, from: PeriodKey, to: PeriodKey): ContactBalanceResult {
  return queryContactBalances(db, from, to, "1123", "预付账款");
}

export function queryAdvanceReceipts(db: Database.Database, from: PeriodKey, to: PeriodKey): ContactBalanceResult {
  return queryContactBalances(db, from, to, "2203", "预收账款");
}
