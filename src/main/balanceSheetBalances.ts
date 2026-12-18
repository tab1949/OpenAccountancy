import { balanceSheetTemplates, type BalanceSheetStandard } from "../common/balanceSheet";
import type { TrialBalanceRow } from "../common/contracts";

type AccountTerm = readonly [code: string, sign: 1 | -1];
type Rules = Readonly<Record<string, readonly AccountTerm[]>>;

const cash: readonly AccountTerm[] = [["1001", 1], ["1002", 1], ["1012", 1]];
const rules: Record<BalanceSheetStandard, Rules> = {
  SBE_2011: {
    cash, shortInvestment: [["1101", 1]], notesReceivable: [["1121", 1]], accountsReceivable: [["1122", 1]],
    rawMaterials: [["1403", 1]], finishedGoods: [["1405", 1]], turnoverMaterials: [["1411", 1]],
    dividendsReceivable: [["1131", 1]], interestReceivable: [["1132", 1]],
    otherReceivables: [["1221", 1]], longEquityInvestment: [["1511", 1]],
    fixedCost: [["1601", 1]], depreciation: [["1602", -1]], construction: [["1604", 1]],
    constructionMaterials: [["1605", 1]], fixedDisposal: [["1606", 1]],
    biologicalAssets: [["1621", 1], ["1622", 1]], intangibles: [["1701", 1], ["1702", 1]],
    shortBorrowing: [["2001", -1]], notesPayable: [["2201", -1]], payroll: [["2211", -1]],
    tax: [["2221", -1]], interestPayable: [["2231", -1]], profitsPayable: [["2232", -1]],
    otherPayables: [["2241", -1]], capital: [["3001", -1]], capitalReserve: [["3002", -1]], surplusReserve: [["3101", -1]],
    retainedEarnings: [["3103", -1]]
  },
  ASBE_2006: {
    cash, accountsReceivable: [["1122", 1]], otherEquityInvestment: [["1504", 1]],
    fixedNet: [["1601", 1], ["1602", 1], ["1603", 1], ["1606", 1]],
    construction: [["1604", 1], ["1605", 1], ["1607", 1], ["1608", 1]],
    rightOfUseAssets: [["1641", 1], ["1642", 1], ["1643", 1]],
    notesPayable: [["2201", -1]], heldForSaleLiabilities: [["2245", -1]],
    payroll: [["2211", -1]], tax: [["2221", -1]],
    capital: [["4001", -1]], capitalReserve: [["4002", -1]], treasuryStock: [["4201", 1]],
    otherComprehensiveIncome: [["4501", -1]], specialReserve: [["4301", -1]], surplusReserve: [["4101", -1]],
    retainedEarnings: [["4103", -1]]
  }
};

function cents(value: number): number {
  if (!Number.isFinite(value)) throw new Error("总账余额无效。");
  const result = Math.round(value * 100);
  if (!Number.isSafeInteger(result)) throw new Error("总账余额超出计算范围。");
  return result;
}

/**
 * Returns null for fields needing analysis, including rules whose accounts are absent.
 * The caller must obtain the comparative column separately from the prior-year statement.
 */
export function balanceSheetFromLedger(
  standard: BalanceSheetStandard,
  balances: readonly TrialBalanceRow[],
  detailBalances?: readonly TrialBalanceRow[]
): { values: Record<string, number | null>; manual: string[] } {
  const template = balanceSheetTemplates[standard];
  if (!template) throw new Error("不支持的会计准则。");
  const accounts = new Map(balances.filter((row) => row.level === 1).map((row) => [row.code, row]));
  const values: Record<string, number | null> = {};
  const manual: string[] = [];
  const reclassifiedRoots = ["1123", "2202"];
  let reclassified: { debit: number; credit: number } | undefined;
  if (detailBalances && reclassifiedRoots.every((code) => accounts.has(code))) {
    const details = detailBalances.filter((row) => reclassifiedRoots.some((root) => row.code.startsWith(root)));
    if (reclassifiedRoots.every((code) => details.some((row) => row.code === code))) {
      reclassified = { debit: 0, credit: 0 };
      const direct = new Map(details.map((row) => [row.code, cents(row.closingDebit) - cents(row.closingCredit)]));
      // Ledger rows include descendants; subtract each immediate child's balance to avoid double counting.
      for (const account of details) {
        const parent = details.filter((row) => row.code !== account.code && account.code.startsWith(row.code))
          .sort((a, b) => b.code.length - a.code.length)[0];
        if (parent) {
          const net = direct.get(parent.code)! - (cents(account.closingDebit) - cents(account.closingCredit));
          if (!Number.isSafeInteger(net)) throw new Error("资产负债表金额超出计算范围。");
          direct.set(parent.code, net);
        }
      }
      for (const net of direct.values()) {
        reclassified.debit += Math.max(net, 0);
        reclassified.credit += Math.max(-net, 0);
        if (!Number.isSafeInteger(reclassified.debit) || !Number.isSafeInteger(reclassified.credit)) {
          throw new Error("资产负债表金额超出计算范围。");
        }
      }
    }
  }
  for (const item of [...template.assets, ...template.liabilities]) {
    if (item.heading || item.formula) continue;
    if (item.id === "advances" && accounts.has("2203")) {
      values[item.id] = cents(accounts.get("2203")!.closingCredit);
      continue;
    }
    if (reclassified && (item.id === "prepayments" || item.id === "accountsPayable")) {
      values[item.id] = item.id === "prepayments" ? reclassified.debit : reclassified.credit;
      continue;
    }
    const terms = rules[standard][item.id];
    if (!terms || terms.some(([code]) => !accounts.has(code))) {
      values[item.id] = null;
      manual.push(item.id);
      continue;
    }
    let amount = 0;
    for (const [code, sign] of terms) {
      const account = accounts.get(code)!;
      amount += sign * (cents(account.closingDebit) - cents(account.closingCredit));
      if (!Number.isSafeInteger(amount)) throw new Error("资产负债表金额超出计算范围。");
    }
    values[item.id] = amount;
  }
  return { values, manual };
}
