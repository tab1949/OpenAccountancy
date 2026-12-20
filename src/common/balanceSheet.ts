export type BalanceSheetStandard = "ASBE_2006" | "SBE_2011";
export type BalanceSheetSide = "assets" | "liabilities";

export interface BalanceSheetItem {
  id: string;
  label: string;
  line?: number;
  heading?: true;
  formula?: ReadonlyArray<readonly [string, 1 | -1]>;
}

export interface BalanceSheetTemplate {
  title: string;
  priorLabel: string;
  assets: readonly BalanceSheetItem[];
  liabilities: readonly BalanceSheetItem[];
}

export interface BalanceSheetData {
  number: string;
  current: Record<string, string>;
  prior: Record<string, string>;
}

export interface BalanceSheetReport {
  booksetId: number;
  year: number;
  periodNo: number;
  standard: BalanceSheetStandard;
  status: "draft" | "final";
  revision: number;
  data: BalanceSheetData;
  manual: string[];
  priorManual: string[];
}

export function parseBalanceSheetAmount(value: string): number | null {
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? (negative ? -cents : cents) : null;
}

export function formatBalanceSheetAmount(value: number | null): string {
  if (value === null) return "";
  if (!Number.isSafeInteger(value)) throw new Error("资产负债表金额无效。");
  return `${value < 0 ? "-" : ""}${Math.floor(Math.abs(value) / 100)}.${String(Math.abs(value) % 100).padStart(2, "0")}`;
}

export function formatReportAmountInput(value: string): string | null {
  if (value === "") return "";
  const amount = parseBalanceSheetAmount(value.endsWith(".") ? value.slice(0, -1) : value);
  return amount === null ? null : formatBalanceSheetAmount(amount);
}

export function balanceSheetBalance(values: Readonly<Record<string, string>>): boolean | null {
  const assets = parseBalanceSheetAmount(values.assetsTotal ?? "");
  const liabilitiesAndEquity = parseBalanceSheetAmount(values.liabilitiesAndEquity ?? "");
  if (assets === null || liabilitiesAndEquity === null) return null;
  return assets === liabilitiesAndEquity;
}

export function balanceSheetImbalances(data: Pick<BalanceSheetData, "current" | "prior">, priorLabel = "年初余额"): string[] {
  const columns: Array<[string, "current" | "prior"]> = [
    ["期末余额", "current"], [priorLabel, "prior"]
  ];
  return columns.filter(([, key]) => balanceSheetBalance(data[key]) === false).map(([label]) => label);
}

export function recalculateBalanceSheet(
  standard: BalanceSheetStandard, values: Record<string, string>, overrides: ReadonlySet<string> = new Set()
): Record<string, string> {
  const parsed = Object.fromEntries(Object.entries(values).map(([id, value]) => [id, parseBalanceSheetAmount(value)]));
  const totals = calculateBalanceSheetTotals(balanceSheetTemplates[standard], parsed, overrides);
  const result = { ...values };
  for (const entry of [...balanceSheetTemplates[standard].assets, ...balanceSheetTemplates[standard].liabilities]) {
    if (entry.formula && !overrides.has(entry.id)) result[entry.id] = formatBalanceSheetAmount(totals[entry.id] ?? null);
  }
  return result;
}

export function balanceSheetFormulaOverrides(report: Pick<BalanceSheetReport, "standard" | "manual" | "priorManual">,
  column: "current" | "prior"): ReadonlySet<string> {
  const manual = column === "current" ? report.manual : report.priorManual;
  return new Set(report.standard === "SBE_2011" &&
    (manual.includes("inventory") || (column === "prior" && !manual.includes("workInProgress"))) ? ["inventory"] : []);
}

const item = (id: string, label: string, line?: number): BalanceSheetItem => ({ id, label, ...(line === undefined ? {} : { line }) });
const heading = (label: string): BalanceSheetItem => ({ id: `heading:${label}`, label, heading: true });
const total = (id: string, label: string, terms: ReadonlyArray<readonly [string, 1 | -1]>, line?: number): BalanceSheetItem =>
  ({ ...item(id, label, line), formula: terms });
const sum = (...ids: string[]): ReadonlyArray<readonly [string, 1]> => ids.map((id) => [id, 1] as const);

const smallAssets: BalanceSheetItem[] = [
  heading("流动资产："),
  item("cash", "货币资金", 1), item("shortInvestment", "短期投资", 2),
  item("notesReceivable", "应收票据", 3), item("accountsReceivable", "应收账款", 4),
  item("prepayments", "预付账款", 5), item("dividendsReceivable", "应收股利", 6),
  item("interestReceivable", "应收利息", 7), item("otherReceivables", "其他应收款", 8),
  total("inventory", "存货", sum("rawMaterials", "workInProgress", "finishedGoods", "turnoverMaterials"), 9), item("rawMaterials", "其中：原材料", 10),
  item("workInProgress", "在产品", 11), item("finishedGoods", "库存商品", 12),
  item("turnoverMaterials", "周转材料", 13), item("otherCurrentAssets", "其他流动资产", 14),
  total("currentAssets", "流动资产合计", sum("cash", "shortInvestment", "notesReceivable", "accountsReceivable",
    "prepayments", "dividendsReceivable", "interestReceivable", "otherReceivables", "inventory", "otherCurrentAssets"), 15),
  heading("非流动资产："),
  item("longBondInvestment", "长期债券投资", 16), item("longEquityInvestment", "长期股权投资", 17),
  item("fixedCost", "固定资产原价", 18), item("depreciation", "减：累计折旧", 19),
  total("fixedNet", "固定资产账面价值", [["fixedCost", 1], ["depreciation", -1]], 20),
  item("construction", "在建工程", 21), item("constructionMaterials", "工程物资", 22),
  item("fixedDisposal", "固定资产清理", 23), item("biologicalAssets", "生产性生物资产", 24),
  item("intangibles", "无形资产", 25), item("development", "开发支出", 26),
  item("longPrepaid", "长期待摊费用", 27), item("otherNoncurrentAssets", "其他非流动资产", 28),
  total("noncurrentAssets", "非流动资产合计", sum("longBondInvestment", "longEquityInvestment", "fixedNet",
    "construction", "constructionMaterials", "fixedDisposal", "biologicalAssets", "intangibles", "development", "longPrepaid", "otherNoncurrentAssets"), 29),
  total("assetsTotal", "资产总计", sum("currentAssets", "noncurrentAssets"), 30)
];

const smallLiabilities: BalanceSheetItem[] = [
  heading("流动负债："),
  item("shortBorrowing", "短期借款", 31), item("notesPayable", "应付票据", 32),
  item("accountsPayable", "应付账款", 33), item("advances", "预收账款", 34),
  item("payroll", "应付职工薪酬", 35), item("tax", "应交税费", 36),
  item("interestPayable", "应付利息", 37), item("profitsPayable", "应付利润", 38),
  item("otherPayables", "其他应付款", 39), item("otherCurrentLiabilities", "其他流动负债", 40),
  total("currentLiabilities", "流动负债合计", sum("shortBorrowing", "notesPayable", "accountsPayable",
    "advances", "payroll", "tax", "interestPayable", "profitsPayable", "otherPayables", "otherCurrentLiabilities"), 41),
  heading("非流动负债："),
  item("longBorrowing", "长期借款", 42), item("longPayables", "长期应付款", 43),
  item("deferredIncome", "递延收益", 44), item("otherNoncurrentLiabilities", "其他非流动负债", 45),
  total("noncurrentLiabilities", "非流动负债合计", sum("longBorrowing", "longPayables", "deferredIncome", "otherNoncurrentLiabilities"), 46),
  total("liabilitiesTotal", "负债合计", sum("currentLiabilities", "noncurrentLiabilities"), 47),
  heading("所有者权益（或股东权益）："),
  item("capital", "实收资本（或股本）", 48), item("capitalReserve", "资本公积", 49),
  item("surplusReserve", "盈余公积", 50), item("retainedEarnings", "未分配利润", 51),
  total("equityTotal", "所有者权益（或股东权益）合计", sum("capital", "capitalReserve", "surplusReserve", "retainedEarnings"), 52),
  total("liabilitiesAndEquity", "负债和所有者权益（或股东权益）总计", sum("liabilitiesTotal", "equityTotal"), 53)
];

const generalAssets: BalanceSheetItem[] = [
  heading("流动资产："),
  item("cash", "货币资金"), item("tradingAssets", "交易性金融资产"), item("derivativeAssets", "衍生金融资产"),
  item("notesReceivable", "应收票据"), item("accountsReceivable", "应收账款"),
  item("receivablesFinancing", "应收款项融资"), item("prepayments", "预付款项"),
  item("otherReceivables", "其他应收款"), item("inventory", "存货"), item("contractAssets", "合同资产"),
  item("heldForSaleAssets", "持有待售资产"), item("currentNoncurrentAssets", "一年内到期的非流动资产"),
  item("otherCurrentAssets", "其他流动资产"),
  total("currentAssets", "流动资产合计", sum("cash", "tradingAssets", "derivativeAssets", "notesReceivable", "accountsReceivable",
    "receivablesFinancing", "prepayments", "otherReceivables", "inventory", "contractAssets", "heldForSaleAssets",
    "currentNoncurrentAssets", "otherCurrentAssets")),
  heading("非流动资产："),
  item("bondInvestment", "债权投资"), item("otherBondInvestment", "其他债权投资"),
  item("longReceivables", "长期应收款"), item("longEquityInvestment", "长期股权投资"),
  item("otherEquityInvestment", "其他权益工具投资"), item("otherNoncurrentFinancialAssets", "其他非流动金融资产"),
  item("investmentProperty", "投资性房地产"), item("fixedNet", "固定资产"), item("construction", "在建工程"),
  item("biologicalAssets", "生产性生物资产"), item("oilAssets", "油气资产"), item("rightOfUseAssets", "使用权资产"),
  item("intangibles", "无形资产"), item("development", "开发支出"), item("goodwill", "商誉"),
  item("longPrepaid", "长期待摊费用"), item("deferredTaxAssets", "递延所得税资产"),
  item("otherNoncurrentAssets", "其他非流动资产"),
  total("noncurrentAssets", "非流动资产合计", sum("bondInvestment", "otherBondInvestment", "longReceivables",
    "longEquityInvestment", "otherEquityInvestment", "otherNoncurrentFinancialAssets", "investmentProperty", "fixedNet",
    "construction", "biologicalAssets", "oilAssets", "rightOfUseAssets", "intangibles", "development", "goodwill",
    "longPrepaid", "deferredTaxAssets", "otherNoncurrentAssets")),
  total("assetsTotal", "资产总计", sum("currentAssets", "noncurrentAssets"))
];

const generalLiabilities: BalanceSheetItem[] = [
  heading("流动负债："),
  item("shortBorrowing", "短期借款"), item("tradingLiabilities", "交易性金融负债"),
  item("derivativeLiabilities", "衍生金融负债"), item("notesPayable", "应付票据"),
  item("accountsPayable", "应付账款"), item("advances", "预收款项"), item("contractLiabilities", "合同负债"),
  item("payroll", "应付职工薪酬"), item("tax", "应交税费"), item("otherPayables", "其他应付款"),
  item("heldForSaleLiabilities", "持有待售负债"), item("currentNoncurrentLiabilities", "一年内到期的非流动负债"),
  item("otherCurrentLiabilities", "其他流动负债"),
  total("currentLiabilities", "流动负债合计", sum("shortBorrowing", "tradingLiabilities", "derivativeLiabilities",
    "notesPayable", "accountsPayable", "advances", "contractLiabilities", "payroll", "tax", "otherPayables",
    "heldForSaleLiabilities", "currentNoncurrentLiabilities", "otherCurrentLiabilities")),
  heading("非流动负债："),
  item("longBorrowing", "长期借款"), item("bondsPayable", "应付债券"),
  item("bondsPreferred", "其中：优先股"), item("bondsPerpetual", "永续债"), item("leaseLiabilities", "租赁负债"),
  item("longPayables", "长期应付款"), item("estimatedLiabilities", "预计负债"), item("deferredIncome", "递延收益"),
  item("deferredTaxLiabilities", "递延所得税负债"), item("otherNoncurrentLiabilities", "其他非流动负债"),
  total("noncurrentLiabilities", "非流动负债合计", sum("longBorrowing", "bondsPayable", "leaseLiabilities",
    "longPayables", "estimatedLiabilities", "deferredIncome", "deferredTaxLiabilities", "otherNoncurrentLiabilities")),
  total("liabilitiesTotal", "负债合计", sum("currentLiabilities", "noncurrentLiabilities")),
  heading("所有者权益（或股东权益）："),
  item("capital", "实收资本（或股本）"), item("otherEquity", "其他权益工具"),
  item("equityPreferred", "其中：优先股"), item("equityPerpetual", "永续债"), item("capitalReserve", "资本公积"),
  item("treasuryStock", "减：库存股"), item("otherComprehensiveIncome", "其他综合收益"), item("specialReserve", "专项储备"),
  item("surplusReserve", "盈余公积"), item("retainedEarnings", "未分配利润"),
  total("equityTotal", "所有者权益（或股东权益）合计", [
    ["capital", 1], ["otherEquity", 1], ["capitalReserve", 1], ["treasuryStock", -1],
    ["otherComprehensiveIncome", 1], ["specialReserve", 1], ["surplusReserve", 1], ["retainedEarnings", 1]
  ]),
  total("liabilitiesAndEquity", "负债和所有者权益（或股东权益）总计", sum("liabilitiesTotal", "equityTotal"))
];

export const balanceSheetTemplates: Record<BalanceSheetStandard, BalanceSheetTemplate> = {
  SBE_2011: { title: "会小企 01 表", priorLabel: "年初余额", assets: smallAssets, liabilities: smallLiabilities },
  ASBE_2006: {
    title: "会企 01 表", priorLabel: "上年年末余额",
    assets: numberItems(generalAssets, 1),
    liabilities: numberItems(generalLiabilities, generalAssets.filter((entry) => !entry.heading).length + 1)
  }
};

function numberItems(items: BalanceSheetItem[], start: number): BalanceSheetItem[] {
  let line = start;
  return items.map((entry) => entry.heading ? entry : { ...entry, line: line++ });
}

export function balanceSheetRows(standard: BalanceSheetStandard): Array<{
  asset?: BalanceSheetItem;
  liability?: BalanceSheetItem;
  assetIndented: boolean;
  liabilityIndented: boolean;
  assetIndent: number;
  liabilityIndent: number;
}> {
  const template = balanceSheetTemplates[standard];
  const assets: Array<BalanceSheetItem | undefined> = [...template.assets];
  const liabilities: Array<BalanceSheetItem | undefined> = [...template.liabilities];
  if (standard === "SBE_2011") {
    const assetIndex = assets.findIndex((entry) => entry?.id === "biologicalAssets");
    const equityIndex = liabilities.findIndex((entry) => entry?.label === "所有者权益（或股东权益）：");
    liabilities.splice(equityIndex, 0, ...Array<undefined>(assetIndex - equityIndex).fill(undefined));
  } else {
    const totalIndex = assets.findIndex((entry) => entry?.id === "assetsTotal");
    assets.splice(totalIndex, 0, ...Array<undefined>(liabilities.length - assets.length).fill(undefined));
  }
  let assetSection = false;
  let liabilitySection = false;
  return Array.from({ length: Math.max(assets.length, liabilities.length) }, (_, index) => {
    const asset = assets[index];
    const liability = liabilities[index];
    if (asset?.heading) assetSection = true;
    if (liability?.heading) liabilitySection = true;
    const assetIndent = balanceSheetIndent(standard, asset, assetSection);
    const liabilityIndent = balanceSheetIndent(standard, liability, liabilitySection);
    return {
      asset, liability,
      assetIndent, liabilityIndent,
      assetIndented: assetIndent > 0,
      liabilityIndented: liabilityIndent > 0
    };
  });
}

function balanceSheetIndent(standard: BalanceSheetStandard, entry: BalanceSheetItem | undefined, inSection: boolean): number {
  if (!entry || entry.heading || !inSection) return 0;
  if (standard !== "SBE_2011") return 1;
  if (entry.id === "assetsTotal" || entry.id === "liabilitiesTotal" || entry.id === "liabilitiesAndEquity") return 3;
  if (["currentAssets", "noncurrentAssets", "currentLiabilities", "noncurrentLiabilities", "equityTotal",
    "rawMaterials"].includes(entry.id)) return 2;
  if (["workInProgress", "finishedGoods", "turnoverMaterials"].includes(entry.id)) return 3;
  return 1;
}

/**
 * Amounts are integer cents. Incomplete inputs leave dependent totals incomplete.
 */
export function calculateBalanceSheetTotals(
  template: BalanceSheetTemplate,
  values: Readonly<Record<string, number | null>>,
  overrides: ReadonlySet<string> = new Set()
): Record<string, number | null> {
  const result: Record<string, number | null> = { ...values };
  const formulas = new Map([...template.assets, ...template.liabilities]
    .filter((entry) => entry.formula).map((entry) => [entry.id, entry]));
  const pending = new Set<string>();
  const computed = new Set<string>();
  const calculate = (id: string): number | null | undefined => {
    const entry = formulas.get(id);
    if (!entry?.formula || overrides.has(id) || computed.has(id)) return result[id];
    if (pending.has(id)) throw new Error("报表公式存在循环引用。");
    pending.add(id);
    let amount = 0;
    let complete = true;
    for (const [id, sign] of entry.formula) {
      const value = calculate(id);
      if (value === null || value === undefined) { complete = false; break; }
      if (!Number.isSafeInteger(value)) throw new Error("资产负债表金额无效或超出计算范围。");
      amount += sign * value;
      if (!Number.isSafeInteger(amount)) throw new Error("资产负债表金额超出计算范围。");
    }
    result[entry.id] = complete ? amount : null;
    pending.delete(id);
    computed.add(id);
    return result[id];
  };
  for (const id of formulas.keys()) calculate(id);
  return result;
}
