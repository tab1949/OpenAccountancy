import type Database from "better-sqlite3";
import {
  flowStatementTemplates, flowStatementInterestAccountNames, recalculateFlowStatement, parseEarningsPerShare,
  type FlowStatementInterestAccountId, type FlowStatementInterestAccountMappings,
  type FlowStatementColumn, type FlowStatementData, type FlowStatementKind, type FlowStatementReport, type FlowStatementTemplate
} from "../common/flowStatements";
import { formatBalanceSheetAmount, parseBalanceSheetAmount, type BalanceSheetStandard } from "../common/balanceSheet";
import type { PeriodKey, PeriodRange, TrialBalanceRow } from "../common/contracts";
import { listChartAccounts } from "./chartAccounts";
import { queryLedger } from "./ledgers";

type AmountSide = "debit" | "credit";
type DisplaySign = 1 | -1 | "natural";
type RuleTerm = readonly [names: readonly string[], side: AmountSide, sign: DisplaySign];
type Rule = readonly RuleTerm[];
const subject = (name: string, side: AmountSide, sign: DisplaySign = "natural"): RuleTerm => [[name], side, sign];
const subjectChoice = (names: readonly string[], side: AmountSide, sign: DisplaySign = "natural"): RuleTerm => [names, side, sign];
const incomeRules: Record<string, Rule> = {
  revenue: [subject("主营业务收入", "credit"), subject("其他业务收入", "credit")],
  cost: [subject("主营业务成本", "debit"), subject("其他业务成本", "debit")],
  taxes: [subjectChoice(["税金及附加", "营业税金及附加"], "debit")],
  selling: [subjectChoice(["销售费用", "业务及管理费"], "debit")],
  administration: [subject("管理费用", "debit")], research: [subject("研发费用", "debit")],
  finance: [subject("财务费用", "debit")],
  interestExpense: [subjectChoice(flowStatementInterestAccountNames.interestExpense, "debit")],
  interestIncome: [subjectChoice(flowStatementInterestAccountNames.interestIncome, "credit")],
  otherIncome: [subject("其他收益", "credit")], investment: [subject("投资收益", "credit")],
  hedge: [subject("净敞口套期损益", "credit")], fairValue: [subject("公允价值变动损益", "credit")],
  creditImpairment: [subject("信用减值损失", "debit", -1)], assetImpairment: [subject("资产减值损失", "debit", -1)],
  disposal: [subject("资产处置损益", "credit")], nonOperatingIncome: [subject("营业外收入", "credit")],
  nonOperatingExpense: [subject("营业外支出", "debit")], incomeTax: [subject("所得税费用", "debit")]
};
const manualIncomeIds = new Set([
  "definedBenefit", "equityMethodNonReclass", "otherEquityFairValue", "ownCredit", "equityMethodReclass",
  "bondFairValue", "reclassification", "bondCredit", "cashHedge", "translation", "basicEps", "dilutedEps"
]);
const derecognitionAccountName = "以摊余成本计量的金融资产终止确认收益";

interface PeriodRow { fiscal_year: number; period_no: number; start_date: string; end_date: string }
interface StoredRow { standard: BalanceSheetStandard; status: "draft" | "final"; revision: number; data_json: string; manual_json: string }

export function ensureFlowStatementSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS flow_statement_interest_account_mappings (
    item_id TEXT PRIMARY KEY CHECK(item_id IN ('interestExpense','interestIncome')),
    account_code TEXT NOT NULL
  )`);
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

export function getFlowStatementInterestAccountMappings(db: Database.Database): FlowStatementInterestAccountMappings {
  ensureFlowStatementSchema(db);
  const rows = db.prepare("SELECT item_id,account_code FROM flow_statement_interest_account_mappings")
    .all() as Array<{ item_id: string; account_code: string }>;
  const result: FlowStatementInterestAccountMappings = {};
  for (const row of rows) {
    if (row.item_id !== "interestExpense" && row.item_id !== "interestIncome") {
      throw new Error("利润表利息科目映射无效。");
    }
    result[row.item_id] = row.account_code;
  }
  return result;
}

export function saveFlowStatementInterestAccountMapping(db: Database.Database, itemId: FlowStatementInterestAccountId,
  accountCode: string): void {
  if (itemId !== "interestExpense" && itemId !== "interestIncome") throw new Error("利润表利息项目无效。");
  if (typeof accountCode !== "string" || !listChartAccounts(db).some((account) =>
    account.code === accountCode && account.category === "损益")) throw new Error("请选择有效的损益类科目。");
  ensureFlowStatementSchema(db);
  db.prepare(`INSERT INTO flow_statement_interest_account_mappings (item_id,account_code) VALUES (?,?)
    ON CONFLICT(item_id) DO UPDATE SET account_code=excluded.account_code`).run(itemId, accountCode);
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

function cumulativeStartPeriod(db: Database.Database, period: PeriodRow): PeriodRow {
  const row = db.prepare(`SELECT fiscal_year,period_no,start_date,end_date FROM fiscal_periods
    WHERE fiscal_year=? ORDER BY start_date LIMIT 1`).get(period.fiscal_year) as PeriodRow | undefined;
  if (!row) throw new Error("本年累计金额对应的会计年度不存在。");
  const enabledMeta = db.prepare("SELECT key,value FROM bookset_meta WHERE key IN ('enable_fiscal_year','enable_fiscal_period_no')")
    .all() as Array<{ key: string; value: string }>;
  const enabled = periodFor(db, {
    year: Number(enabledMeta.find((item) => item.key === "enable_fiscal_year")?.value),
    periodNo: Number(enabledMeta.find((item) => item.key === "enable_fiscal_period_no")?.value)
  });
  return enabled.start_date > row.start_date ? enabled : row;
}

function validateData(kind: FlowStatementKind, standard: BalanceSheetStandard, data: FlowStatementData, final: boolean,
  allowMissingManualIncome = false): void {
  if (!data || typeof data.number !== "string" || data.number.length > 100) throw new Error("报表编号无效。");
  const template = flowStatementTemplates[kind][standard];
  const entries = template.items.filter((item) => !item.heading);
  if (kind === "income" && (!data.cumulative || typeof data.cumulative !== "object" || Array.isArray(data.cumulative))) {
    throw new Error("利润表本年累计金额不完整。");
  }
  const columns = kind === "income" ? [data.cumulative, data.first, data.second] : [data.first, data.second];
  for (const [index, column] of columns.entries()) {
    if (!column || typeof column !== "object" || Array.isArray(column) || Object.keys(column).length !== entries.length) throw new Error("报表数据不完整。");
    for (const entry of entries) {
      const value = column[entry.id];
      if (typeof value !== "string" || value.length > 32) throw new Error("报表数据无效。");
      const amount = entry.id === "basicEps" || entry.id === "dilutedEps" ? parseEarningsPerShare(value) : parseBalanceSheetAmount(value);
      const requiredIncomeInput = kind === "income" && index < 2 && manualIncomeIds.has(entry.id);
      if (final && amount === null && (kind !== "income" || requiredIncomeInput) &&
        !(allowMissingManualIncome && requiredIncomeInput)) throw new Error(`请填写有效金额：${entry.label}。`);
    }
    if (final) recalculateFlowStatement(template, column);
  }
}

function normalizeIncomeData(standard: BalanceSheetStandard, data: FlowStatementData): { data: FlowStatementData; migrated: boolean } {
  const template = flowStatementTemplates.income[standard];
  const entries = template.items.filter((entry) => !entry.heading);
  const normalizeColumn = (source: Record<string, string>): Record<string, string> =>
    Object.fromEntries(entries.map((entry) => [entry.id, source?.[entry.id] ?? ""]));
  const cumulative = recalculateFlowStatement(template, normalizeColumn(data.cumulative ?? {}));
  const first = recalculateFlowStatement(template, normalizeColumn(data.first));
  const second = normalizeColumn(data.second);
  const number = standard === "SBE_2011" && data.number === "会小企 02 表" ? template.number : data.number;
  const migrated = !data.cumulative || Object.keys(data.cumulative).length !== entries.length ||
    !data.first || Object.keys(data.first).length !== entries.length ||
    !data.second || Object.keys(data.second).length !== entries.length || number !== data.number;
  return { data: { number, cumulative, first, second }, migrated };
}

function validateProfitAccountMovements(db: Database.Database, from: PeriodRow, to: PeriodRow): void {
  const periods = db.prepare(`SELECT fiscal_year,period_no,start_date,end_date FROM fiscal_periods
    WHERE start_date>=? AND start_date<=? ORDER BY start_date`)
    .all(from.start_date, to.start_date) as PeriodRow[];
  for (const period of periods) {
    const balances = queryLedger(db, { kind: "trial-balance", rootsOnly: true,
      from: { year: period.fiscal_year, periodNo: period.period_no },
      to: { year: period.fiscal_year, periodNo: period.period_no } }).balances;
    for (const account of balances) {
      if (account.category !== "损益") continue;
      const debit = Math.round(account.debit * 100), credit = Math.round(account.credit * 100);
      if (debit !== credit) {
        throw new Error(`损益类科目借贷发生额不一致：${period.fiscal_year}年${String(period.period_no).padStart(2, "0")}期，` +
          `${account.code} ${account.name} 借方${formatBalanceSheetAmount(debit)}，贷方${formatBalanceSheetAmount(credit)}。`);
      }
    }
  }
}

function profitNetsBeforeCarryForward(db: Database.Database, from: PeriodRow, to: PeriodRow,
  accounts: ReturnType<typeof listChartAccounts>): Map<string, number> {
  const profitCodes = new Set(accounts.filter((account) => account.level === 1 && account.category === "损益").map((account) => account.code));
  const equityCodes = new Set(accounts.filter((account) => account.level === 1 && account.category === "所有者权益").map((account) => account.code));
  const rows = db.prepare(`SELECT voucher_id,payload_json FROM voucher_records
    WHERE status='posted' AND voucher_date>=? AND voucher_date<=? ORDER BY voucher_date,voucher_id`)
    .all(from.start_date, to.end_date) as Array<{ voucher_id: number; payload_json: string }>;
  const vouchers = rows.map((row) => {
    const payload = JSON.parse(row.payload_json) as { lines: Array<{ accountCode: string; detailAccountCode?: string; debit: number; credit: number }> };
    if (!Array.isArray(payload.lines)) throw new Error(`凭证 ${row.voucher_id} 的分录数据无效。`);
    const lines = payload.lines;
    return { lines, isCarryForward: lines.some((line) => profitCodes.has(line.accountCode)) &&
      lines.some((line) => equityCodes.has(line.accountCode)) };
  });
  const nets = new Map<string, number>();
  for (const voucher of vouchers) {
    if (voucher.isCarryForward) continue;
    for (const line of voucher.lines) {
      if (!profitCodes.has(line.accountCode)) continue;
      const net = Math.round(line.debit * 100) - Math.round(line.credit * 100);
      for (const code of new Set([line.accountCode, line.detailAccountCode ?? line.accountCode])) {
        const total = (nets.get(code) ?? 0) + net;
        if (!Number.isSafeInteger(total)) throw new Error("报表金额超出计算范围。");
        nets.set(code, total);
      }
    }
  }
  return nets;
}

function naturalSign(side: AmountSide, net: number): 1 | -1 {
  if (net === 0) return 1;
  return (side === "debit" ? net > 0 : net < 0) ? 1 : -1;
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
  let data = JSON.parse(row.data_json) as FlowStatementData;
  const normalized = kind === "income" ? normalizeIncomeData(row.standard, data) : { data, migrated: false };
  data = normalized.data;
  validateData(kind, row.standard, data, row.status === "final", normalized.migrated);
  if (row.status === "draft" && kind !== "income") {
    const template = flowStatementTemplates[kind][row.standard];
    data.first = recalculateFlowStatement(template, data.first);
    data.second = recalculateFlowStatement(template, data.second);
  }
  const manual = JSON.parse(row.manual_json) as Partial<Record<FlowStatementColumn, string[]>>;
  if (!manual || !Array.isArray(manual.first) || !Array.isArray(manual.second) ||
      (manual.cumulative !== undefined && !Array.isArray(manual.cumulative)) ||
      [...manual.first, ...manual.second, ...(manual.cumulative ?? [])].some((id) => typeof id !== "string")) {
    throw new Error("报表人工标记无效。");
  }
  const normalizedManual: Record<FlowStatementColumn, string[]> = {
    first: manual.first, second: manual.second, cumulative: manual.cumulative ?? []
  };
  if (kind === "income") {
    normalizedManual.first = [...manualIncomeIds].filter((id) => flowStatementTemplates.income[row.standard].items.some((entry) => entry.id === id));
    normalizedManual.cumulative = [...normalizedManual.first];
    normalizedManual.second = [];
  }
  return { booksetId, kind, range, year: range.to.year, periodNo: range.to.periodNo,
    standard: row.standard, status: row.status, revision: row.revision, data, manual: normalizedManual };
}

function incomeColumn(db: Database.Database, standard: BalanceSheetStandard, from: PeriodRow, to: PeriodRow,
  interestMappings: FlowStatementInterestAccountMappings): {
  values: Record<string, string>; manual: string[];
} {
  validateProfitAccountMovements(db, from, to);
  const template = flowStatementTemplates.income[standard];
  const balances = queryLedger(db, { kind: "trial-balance", rootsOnly: true,
    from: { year: from.fiscal_year, periodNo: from.period_no }, to: { year: to.fiscal_year, periodNo: to.period_no } }).balances;
  const allAccounts = listChartAccounts(db);
  const preClosingNets = profitNetsBeforeCarryForward(db, from, to, allAccounts);
  const profitAccounts = allAccounts.filter((account) => account.level === 1 && account.category === "损益");
  const accountForNames = (names: readonly string[]) => names
    .map((name) => profitAccounts.find((account) => account.name === name))
    .find((account) => account !== undefined);
  const interestAccountFor = (id: FlowStatementInterestAccountId) => {
    const mappedCode = interestMappings[id];
    if (!mappedCode) return flowStatementInterestAccountNames[id].map((name) =>
      allAccounts.find((account) => account.category === "损益" && account.level > 1 && account.name === name) ??
      profitAccounts.find((account) => account.name === name))
        .find((account) => account !== undefined);
    const account = allAccounts.find((item) => item.code === mappedCode && item.category === "损益");
    if (!account) throw new Error(`利润表“${id === "interestExpense" ? "利息费用" : "利息收入"}”科目映射已失效，请重新选择。`);
    return account;
  };
  const interestAccounts = {
    interestExpense: interestAccountFor("interestExpense"),
    interestIncome: interestAccountFor("interestIncome")
  };
  const detailRoots = new Set(allAccounts.filter((root) => root.level === 1 &&
    Object.values(interestAccounts).some((account) => account && account.level > 1 && account.code.startsWith(root.code)))
    .map((account) => account.code));
  const byCode = new Map<string, TrialBalanceRow>(balances.map((row) => [row.code, row]));
  if (detailRoots.size) {
    const details = queryLedger(db, { kind: "trial-balance", rootsOnly: false,
      from: { year: from.fiscal_year, periodNo: from.period_no }, to: { year: to.fiscal_year, periodNo: to.period_no } },
      detailRoots).balances;
    for (const row of details) if (row.level > 1 && detailRoots.has([...detailRoots].find((root) => row.code.startsWith(root)) ?? "")) {
      byCode.set(row.code, row);
    }
  }
  const investmentCode = accountForNames(incomeRules.investment![0]![0])?.code;
  const matchingDerecognitionAccounts = investmentCode
    ? allAccounts.filter((account) => account.level > 1 && account.code.startsWith(investmentCode) &&
      account.category === "损益" && account.name.includes(derecognitionAccountName))
    : [];
  const derecognitionLeaves = matchingDerecognitionAccounts.filter((account) =>
    !matchingDerecognitionAccounts.some((candidate) => candidate.code !== account.code && candidate.code.startsWith(account.code)));
  const derecognitionByCode = derecognitionLeaves.length && investmentCode
    ? new Map(queryLedger(db, { kind: "trial-balance", rootsOnly: false,
      from: { year: from.fiscal_year, periodNo: from.period_no }, to: { year: to.fiscal_year, periodNo: to.period_no } },
      new Set([investmentCode])).balances.map((row) => [row.code, row]))
    : new Map<string, TrialBalanceRow>();
  let derecognitionAmount = 0, derecognitionMovement = 0;
  for (const account of derecognitionLeaves) {
    const balance = derecognitionByCode.get(account.code);
    if (!balance) continue;
    const net = preClosingNets.get(account.code) ?? 0;
    const sign = naturalSign("credit", net);
    derecognitionAmount += sign * Math.round(balance.credit * 100);
    derecognitionMovement += Math.round((balance.debit + balance.credit) * 100);
    if (!Number.isSafeInteger(derecognitionAmount) || !Number.isSafeInteger(derecognitionMovement)) {
      throw new Error("报表金额超出计算范围。");
    }
  }
  const values: Record<string, string> = {};
  const manual: string[] = [];
  for (const entry of template.items) {
    if (entry.heading || entry.formula) continue;
    if (manualIncomeIds.has(entry.id)) {
      values[entry.id] = "";
      manual.push(entry.id);
      continue;
    }
    if (entry.id === "derecognition") {
      values[entry.id] = derecognitionMovement === 0 ? "" : formatBalanceSheetAmount(derecognitionAmount);
      continue;
    }
    const terms = incomeRules[entry.id];
    if (!terms) {
      values[entry.id] = "";
      continue;
    }
    const interestId = entry.id === "interestExpense" || entry.id === "interestIncome" ? entry.id : undefined;
    const activeTerms = terms.flatMap(([names, side, sign]) => {
      const account = interestId ? interestAccounts[interestId] : accountForNames(names);
      return account && byCode.has(account.code) ? [[account.code, side, sign] as const] : [];
    });
    if (!activeTerms.length) {
      values[entry.id] = "";
      continue;
    }
    let amount = 0, movement = 0;
    for (const [code, side, sign] of activeTerms) {
      const balance = byCode.get(code)!;
      const net = preClosingNets.get(code) ?? 0;
      const displaySign = sign === "natural" ? naturalSign(side, net) : sign;
      amount += displaySign * Math.round(balance[side] * 100);
      movement += Math.round((balance.debit + balance.credit) * 100);
      if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(movement)) throw new Error("报表金额超出计算范围。");
    }
    if (entry.id === "investment") amount -= derecognitionAmount;
    values[entry.id] = movement === 0 ? "" : formatBalanceSheetAmount(amount);
  }
  return { values: recalculateFlowStatement(template, values), manual };
}

export function createFlowStatement(db: Database.Database, booksetId: number, kind: FlowStatementKind, range: PeriodRange,
  interestMappings: FlowStatementInterestAccountMappings = {}, previousRange?: PeriodRange): FlowStatementReport {
  validateKind(kind);
  if (!interestMappings || typeof interestMappings !== "object" || Array.isArray(interestMappings) ||
    Object.entries(interestMappings).some(([id, code]) =>
      (id !== "interestExpense" && id !== "interestIncome") || typeof code !== "string" || !code)) {
    throw new Error("利润表利息科目映射无效。");
  }
  if (previousRange && kind !== "income") throw new Error("仅利润表支持选择上期表格。");
  const { from: selectedFrom, to: selectedTo } = rangeFor(db, range);
  ensureFlowStatementSchema(db);
  return db.transaction((): FlowStatementReport => {
    if (getFlowStatement(db, booksetId, kind, range)) throw new Error("该期间报表已存在，请重新加载。");
    const standard = standardFor(db);
    const template = flowStatementTemplates[kind][standard];
    const entries = template.items.filter((item) => !item.heading);
    const blank = (): Record<string, string> => Object.fromEntries(entries.map((entry) => [entry.id, ""]));
    const manualIds = (): string[] => kind === "income"
      ? entries.filter((entry) => manualIncomeIds.has(entry.id)).map((entry) => entry.id)
      : entries.filter((entry) => !entry.formula).map((entry) => entry.id);
    const manual: Record<FlowStatementColumn, string[]> = { cumulative: [], first: manualIds(), second: manualIds() };
    let cumulative = blank(), first = blank(), second = blank();
    if (kind === "income") {
      const meta = db.prepare("SELECT key,value FROM bookset_meta WHERE key IN ('enable_fiscal_year','enable_fiscal_period_no')")
        .all() as Array<{ key: string; value: string }>;
      const enabled = periodFor(db, { year: Number(meta.find((row) => row.key === "enable_fiscal_year")?.value),
        periodNo: Number(meta.find((row) => row.key === "enable_fiscal_period_no")?.value) });
      if (selectedFrom.start_date < enabled.start_date) throw new Error("会计期间不能早于账套启用期间。");
      const current = incomeColumn(db, standard, selectedFrom, selectedTo, interestMappings);
      first = current.values; manual.first = current.manual;
      const yearToDate = incomeColumn(db, standard, cumulativeStartPeriod(db, selectedTo), selectedTo, interestMappings);
      cumulative = yearToDate.values; manual.cumulative = yearToDate.manual;
      if (previousRange) {
        const previous = getFlowStatement(db, booksetId, "income", previousRange);
        if (!previous) throw new Error("所选上期利润表不存在，请重新选择。");
        second = { ...previous.data.first };
      } else {
        second = blank();
      }
      manual.second = [];
    }
    const data = { number: template.number, ...(kind === "income" ? { cumulative } : {}), first, second };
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
    if (existing.kind === "income") {
      for (const entry of template.items) {
        if (!entry.heading && !entry.formula && !manualIncomeIds.has(entry.id) &&
          report.data.first[entry.id] !== existing.data.first[entry.id]) {
          throw new Error(`自动取数项目不能编辑：${entry.label}。`);
        }
        if (!entry.heading && !entry.formula && !manualIncomeIds.has(entry.id) &&
          report.data.cumulative?.[entry.id] !== existing.data.cumulative?.[entry.id]) {
          throw new Error(`自动取数项目不能编辑：${entry.label}。`);
        }
        if (!entry.heading && report.data.second[entry.id] !== existing.data.second[entry.id]) {
          throw new Error("上期金额来自所选利润表，不能编辑。");
        }
      }
    }
    const data = { ...report.data,
      ...(existing.kind === "income" ? { cumulative: recalculateFlowStatement(template, report.data.cumulative!) } : {}),
      first: recalculateFlowStatement(template, report.data.first),
      second: existing.kind === "income" ? { ...existing.data.second } : recalculateFlowStatement(template, report.data.second) };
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
      ...(existing.kind === "income" ? { cumulative: recalculateFlowStatement(template, existing.data.cumulative!) } : {}),
      first: recalculateFlowStatement(template, existing.data.first),
      second: existing.kind === "income" ? { ...existing.data.second } : recalculateFlowStatement(template, existing.data.second) };
    const revision = existing.revision + 1;
    db.prepare(`UPDATE flow_statement_reports SET status='draft',revision=?,saved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE kind=? AND from_year=? AND from_period_no=? AND fiscal_year=? AND period_no=?`)
      .run(revision, report.kind, report.range.from.year, report.range.from.periodNo, report.year, report.periodNo);
    return { ...existing, status: "draft", revision, data };
  })();
}
