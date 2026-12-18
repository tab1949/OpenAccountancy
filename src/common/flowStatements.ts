import { calculateBalanceSheetTotals, formatBalanceSheetAmount, parseBalanceSheetAmount, type BalanceSheetItem, type BalanceSheetStandard } from "./balanceSheet";
import type { PeriodRange } from "./contracts";

export type FlowStatementKind = "income" | "cashflow";
export type FlowStatementColumn = "first" | "second";

export interface FlowStatementTemplate {
  title: string;
  number: string;
  columns: readonly [string, string];
  items: readonly BalanceSheetItem[];
}

export interface FlowStatementData {
  number: string;
  first: Record<string, string>;
  second: Record<string, string>;
}

export interface FlowStatementReport {
  booksetId: number;
  kind: FlowStatementKind;
  range: PeriodRange;
  year: number;
  periodNo: number;
  standard: BalanceSheetStandard;
  status: "draft" | "final";
  revision: number;
  data: FlowStatementData;
  manual: Record<FlowStatementColumn, string[]>;
}

export function parseEarningsPerShare(value: string): number | null {
  if (!/^-?\d+(?:\.\d{1,4})?$/.test(value)) return null;
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const units = Number(whole) * 10000 + Number(fraction.padEnd(4, "0"));
  return Number.isSafeInteger(units) ? (negative ? -units : units) / 10000 : null;
}

type Term = readonly [string, 1 | -1];
const item = (id: string, label: string, line?: number): BalanceSheetItem =>
  ({ id, label, ...(line === undefined ? {} : { line }) });
const total = (id: string, label: string, formula: readonly Term[], line?: number): BalanceSheetItem =>
  ({ ...item(id, label, line), formula });
const heading = (id: string, label: string): BalanceSheetItem => ({ id, label, heading: true });
const plus = (...ids: string[]): Term[] => ids.map((id) => [id, 1]);
const difference = (plusIds: string[], minusIds: string[]): Term[] =>
  [...plus(...plusIds), ...minusIds.map((id): Term => [id, -1])];
const numbered = (items: BalanceSheetItem[], skip: (entry: BalanceSheetItem) => boolean = (entry) => Boolean(entry.heading)): BalanceSheetItem[] => {
  let line = 1;
  return items.map((entry) => skip(entry) ? { ...entry, line: undefined } : { ...entry, line: line++ });
};
const numberedIncome = (items: BalanceSheetItem[]): BalanceSheetItem[] =>
  numbered(items, (entry) => Boolean(entry.heading) || /^[一二三四五六七八九十]+、/.test(entry.label));

const smallIncome = numberedIncome([
  item("revenue", "一、营业收入"), item("cost", "减：营业成本"),
  item("taxes", "营业税金及附加"), item("consumptionTax", "其中：消费税"),
  item("businessTax", "营业税"), item("cityTax", "城市维护建设税"), item("resourceTax", "资源税"),
  item("landTax", "土地增值税"), item("propertyTaxes", "城镇土地使用税、房产税、车船税、印花税"),
  item("otherTaxes", "教育费附加、矿产资源补偿费、排污费"),
  item("selling", "销售费用"), item("repair", "其中：商品维修费"), item("advertising", "广告费和业务宣传费"),
  item("administration", "管理费用"), item("startup", "其中：开办费"),
  item("entertainment", "业务招待费"), item("research", "研究费用"),
  item("finance", "财务费用"), item("interestExpense", "其中：利息费用（收入以“-”号填列）"),
  item("investment", "加：投资收益（损失以“-”号填列）"),
  total("operatingProfit", "二、营业利润（亏损以“-”号填列）", difference(["revenue", "investment"], ["cost", "taxes", "selling", "administration", "finance"])),
  item("nonOperatingIncome", "加：营业外收入"), item("government", "其中：政府补助"),
  item("nonOperatingExpense", "减：营业外支出"), item("badDebt", "其中：坏账损失"),
  item("bondLoss", "无法收回的长期债券投资损失"), item("equityLoss", "无法收回的长期股权投资损失"),
  item("disasterLoss", "自然灾害等不可抗力因素造成的损失"), item("taxPenalty", "税收滞纳金"),
  total("totalProfit", "三、利润总额（亏损总额以“-”号填列）", difference(["operatingProfit", "nonOperatingIncome"], ["nonOperatingExpense"])),
  item("incomeTax", "减：所得税费用"),
  total("netProfit", "四、净利润（净亏损以“-”号填列）", difference(["totalProfit"], ["incomeTax"]))
]);

const generalIncome = numberedIncome([
  item("revenue", "一、营业收入"), item("cost", "减：营业成本"), item("taxes", "税金及附加"),
  item("selling", "销售费用"), item("administration", "管理费用"), item("research", "研发费用"),
  item("finance", "财务费用"), item("interestExpense", "其中：利息费用"), item("interestIncome", "利息收入"),
  item("otherIncome", "加：其他收益"), item("investment", "投资收益（损失以“-”号填列）"),
  item("associates", "其中：对联营企业和合营企业的投资收益"),
  item("derecognition", "以摊余成本计量的金融资产终止确认收益（损失以“-”号填列）"),
  item("hedge", "净敞口套期收益（损失以“-”号填列）"),
  item("fairValue", "公允价值变动收益（损失以“-”号填列）"),
  item("creditImpairment", "信用减值损失（损失以“-”号填列）"),
  item("assetImpairment", "资产减值损失（损失以“-”号填列）"),
  item("disposal", "资产处置收益（损失以“-”号填列）"),
  total("operatingProfit", "二、营业利润（亏损以“-”号填列）",
    difference(["revenue", "otherIncome", "investment", "hedge", "fairValue", "creditImpairment", "assetImpairment", "disposal"],
      ["cost", "taxes", "selling", "administration", "research", "finance"])),
  item("nonOperatingIncome", "加：营业外收入"), item("nonOperatingExpense", "减：营业外支出"),
  total("totalProfit", "三、利润总额（亏损总额以“-”号填列）", difference(["operatingProfit", "nonOperatingIncome"], ["nonOperatingExpense"])),
  item("incomeTax", "减：所得税费用"),
  total("netProfit", "四、净利润（净亏损以“-”号填列）", difference(["totalProfit"], ["incomeTax"])),
  item("continuing", "（一）持续经营净利润（净亏损以“-”号填列）"),
  item("discontinued", "（二）终止经营净利润（净亏损以“-”号填列）"),
  total("otherComprehensive", "五、其他综合收益的税后净额", plus("nonReclassifiable", "reclassifiable")),
  total("nonReclassifiable", "（一）不能重分类进损益的其他综合收益",
    plus("definedBenefit", "equityMethodNonReclass", "otherEquityFairValue", "ownCredit")),
  item("definedBenefit", "1．重新计量设定受益计划变动额"),
  item("equityMethodNonReclass", "2．权益法下不能转损益的其他综合收益"),
  item("otherEquityFairValue", "3．其他权益工具投资公允价值变动"),
  item("ownCredit", "4．企业自身信用风险公允价值变动"),
  total("reclassifiable", "（二）将重分类进损益的其他综合收益",
    plus("equityMethodReclass", "bondFairValue", "reclassification", "bondCredit", "cashHedge", "translation")),
  item("equityMethodReclass", "1．权益法下可转损益的其他综合收益"),
  item("bondFairValue", "2．其他债权投资公允价值变动"),
  item("reclassification", "3．金融资产重分类计入其他综合收益的金额"),
  item("bondCredit", "4．其他债权投资信用减值准备"),
  item("cashHedge", "5．现金流量套期储备"), item("translation", "6．外币财务报表折算差额"),
  total("comprehensive", "六、综合收益总额", plus("netProfit", "otherComprehensive")),
  heading("epsHeading", "七、每股收益："), item("basicEps", "（一）基本每股收益"), item("dilutedEps", "（二）稀释每股收益")
]);

const smallCashflow: BalanceSheetItem[] = [
  heading("operatingHeading", "一、经营活动产生的现金流量："),
  item("salesCash", "销售产成品、商品、提供劳务收到的现金", 1), item("otherOperatingIn", "收到其他与经营活动有关的现金", 2),
  item("purchasesCash", "购买原材料、商品、接受劳务支付的现金", 3), item("payrollCash", "支付的职工薪酬", 4),
  item("taxCash", "支付的税费", 5), item("otherOperatingOut", "支付其他与经营活动有关的现金", 6),
  total("operatingNet", "经营活动产生的现金流量净额", difference(["salesCash", "otherOperatingIn"], ["purchasesCash", "payrollCash", "taxCash", "otherOperatingOut"]), 7),
  heading("investingHeading", "二、投资活动产生的现金流量："),
  item("investmentsRecovered", "收回短期投资、长期债券投资和长期股权投资收到的现金", 8),
  item("investmentReturn", "取得投资收益收到的现金", 9),
  item("assetDisposal", "处置固定资产、无形资产和其他非流动资产收回的现金净额", 10),
  item("investmentPaid", "短期投资、长期债券投资和长期股权投资支付的现金", 11),
  item("assetPurchase", "购建固定资产、无形资产和其他非流动资产支付的现金", 12),
  total("investingNet", "投资活动产生的现金流量净额", difference(["investmentsRecovered", "investmentReturn", "assetDisposal"], ["investmentPaid", "assetPurchase"]), 13),
  heading("financingHeading", "三、筹资活动产生的现金流量："),
  item("borrowings", "取得借款收到的现金", 14), item("capitalReceived", "吸收投资者投资收到的现金", 15),
  item("repayBorrowings", "偿还借款本金支付的现金", 16), item("interestPaid", "偿还借款利息支付的现金", 17),
  item("dividendsPaid", "分配利润支付的现金", 18),
  total("financingNet", "筹资活动产生的现金流量净额", difference(["borrowings", "capitalReceived"], ["repayBorrowings", "interestPaid", "dividendsPaid"]), 19),
  total("netChange", "四、现金净增加额", plus("operatingNet", "investingNet", "financingNet")),
  item("openingCash", "加：期初现金余额", 21),
  total("closingCash", "五、期末现金余额", plus("netChange", "openingCash"))
];

const generalCashflow = numbered([
  heading("operatingHeading", "一、经营活动产生的现金流量："),
  item("salesCash", "销售商品、提供劳务收到的现金"), item("taxRefund", "收到的税费返还"),
  item("otherOperatingIn", "收到其他与经营活动有关的现金"),
  total("operatingIn", "经营活动现金流入小计", plus("salesCash", "taxRefund", "otherOperatingIn")),
  item("purchasesCash", "购买商品、接受劳务支付的现金"), item("payrollCash", "支付给职工以及为职工支付的现金"),
  item("taxCash", "支付的各项税费"), item("otherOperatingOut", "支付其他与经营活动有关的现金"),
  total("operatingOut", "经营活动现金流出小计", plus("purchasesCash", "payrollCash", "taxCash", "otherOperatingOut")),
  total("operatingNet", "经营活动产生的现金流量净额", difference(["operatingIn"], ["operatingOut"])),
  heading("investingHeading", "二、投资活动产生的现金流量："),
  item("investmentsRecovered", "收回投资收到的现金"), item("investmentReturn", "取得投资收益收到的现金"),
  item("assetDisposal", "处置固定资产、无形资产和其他长期资产收回的现金净额"),
  item("subsidiaryDisposal", "处置子公司及其他营业单位收到的现金净额"),
  item("otherInvestingIn", "收到其他与投资活动有关的现金"),
  total("investingIn", "投资活动现金流入小计", plus("investmentsRecovered", "investmentReturn", "assetDisposal", "subsidiaryDisposal", "otherInvestingIn")),
  item("assetPurchase", "购建固定资产、无形资产和其他长期资产支付的现金"), item("investmentPaid", "投资支付的现金"),
  item("subsidiaryPurchase", "取得子公司及其他营业单位支付的现金净额"), item("otherInvestingOut", "支付其他与投资活动有关的现金"),
  total("investingOut", "投资活动现金流出小计", plus("assetPurchase", "investmentPaid", "subsidiaryPurchase", "otherInvestingOut")),
  total("investingNet", "投资活动产生的现金流量净额", difference(["investingIn"], ["investingOut"])),
  heading("financingHeading", "三、筹资活动产生的现金流量："),
  item("capitalReceived", "吸收投资收到的现金"), item("borrowings", "取得借款收到的现金"),
  item("otherFinancingIn", "收到其他与筹资活动有关的现金"),
  total("financingIn", "筹资活动现金流入小计", plus("capitalReceived", "borrowings", "otherFinancingIn")),
  item("repayBorrowings", "偿还债务支付的现金"), item("dividendsInterestPaid", "分配股利、利润或偿付利息支付的现金"),
  item("otherFinancingOut", "支付其他与筹资活动有关的现金"),
  total("financingOut", "筹资活动现金流出小计", plus("repayBorrowings", "dividendsInterestPaid", "otherFinancingOut")),
  total("financingNet", "筹资活动产生的现金流量净额", difference(["financingIn"], ["financingOut"])),
  item("exchange", "四、汇率变动对现金及现金等价物的影响"),
  total("netChange", "五、现金及现金等价物净增加额", plus("operatingNet", "investingNet", "financingNet", "exchange")),
  item("openingCash", "加：期初现金及现金等价物余额"),
  total("closingCash", "六、期末现金及现金等价物余额", plus("netChange", "openingCash"))
]);

export const flowStatementTemplates: Record<FlowStatementKind, Record<BalanceSheetStandard, FlowStatementTemplate>> = {
  income: {
    SBE_2011: { title: "利润表", number: "会小企 02 表", columns: ["本年累计金额", "本期金额"], items: smallIncome },
    ASBE_2006: { title: "利润表", number: "会企 02 表", columns: ["本期金额", "上期金额"], items: generalIncome }
  },
  cashflow: {
    SBE_2011: { title: "现金流量表", number: "会小企 03 表", columns: ["本年累计金额", "本期金额"], items: smallCashflow },
    ASBE_2006: { title: "现金流量表", number: "会企 03 表", columns: ["本期金额", "上期金额"], items: generalCashflow }
  }
};

export function incomeStatementIndentLevels(items: readonly Pick<BalanceSheetItem, "label">[]): number[] {
  let sectionLevel = -1;
  let detailLevel = 0;
  let adjustment = false;
  return items.map(({ label }) => {
    let headingLevel: number | undefined;
    if (/^[一二三四五六七八九十百]+、/.test(label)) headingLevel = 0;
    else if (/^[（(][一二三四五六七八九十百]+[）)]、?/.test(label)) headingLevel = 1;
    else if (/^\d+[.．、]/.test(label)) headingLevel = 2;
    if (headingLevel !== undefined) {
      sectionLevel = headingLevel;
      detailLevel = headingLevel + 1;
      adjustment = false;
      return headingLevel;
    }
    if (/^[加减][：:]/.test(label)) {
      const level = sectionLevel + 1;
      detailLevel = level + 1;
      adjustment = true;
      return level;
    }
    if (/^其中[：:]/.test(label)) {
      const level = sectionLevel + 1 + (adjustment ? 1 : 0);
      detailLevel = level + 1;
      return level;
    }
    return detailLevel;
  });
}

export function cashflowStatementIndentLevels(items: readonly Pick<BalanceSheetItem, "id" | "label" | "line">[]): number[] {
  let section = false;
  let detail = 1;
  return items.map(({ id, label, line }) => {
    let level: number;
    if (/^[一二三四五六七八九十百]+、/.test(label) && /：$/.test(label)) {
      section = true;
      detail = 2;
      level = 1;
    } else if (/^[加减][：:]/.test(label) || /^其中[：:]/.test(label)) {
      detail = 3;
      level = section ? 2 : 1;
    } else {
      level = section ? detail : 1;
    }
    if ((id === "operatingNet" && line === 7) ||
      (id === "investingNet" && line === 13) ||
      (id === "financingNet" && line === 19)) return 3;
    if ((id === "netChange" || id === "closingCash") && line === undefined) return 0;
    return level;
  });
}

export function recalculateFlowStatement(template: FlowStatementTemplate, values: Record<string, string>): Record<string, string> {
  const parsed = Object.fromEntries(Object.entries(values).map(([id, value]) => [id, parseBalanceSheetAmount(value)]));
  const totals = calculateBalanceSheetTotals({ title: "", priorLabel: "", assets: template.items, liabilities: [] }, parsed);
  const result = { ...values };
  for (const entry of template.items) if (entry.formula) result[entry.id] = formatBalanceSheetAmount(totals[entry.id] ?? null);
  return result;
}
