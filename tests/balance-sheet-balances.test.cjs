const test = require("node:test");
const assert = require("node:assert/strict");
const { balanceSheetFromLedger } = require("../dist/electron/main/balanceSheetBalances.js");

const row = (code, closingDebit = 0, closingCredit = 0, level = 1) =>
  ({ code, closingDebit, closingCredit, level });

test("small enterprise uses posted root balances and preserves debit/credit signs", () => {
  const balances = [
    row("1001", 10.01), row("1002", 30.02), row("1012", 2),
    row("100101", 500, 0, 2), row("1601", 100), row("1602", 0, 25.50),
    row("1621", 100), row("1622", 0, 20), row("2221", 5)
  ];
  const { values, manual } = balanceSheetFromLedger("SBE_2011", balances);
  assert.equal(values.cash, 4203);
  assert.equal(values.fixedCost, 10000);
  assert.equal(values.depreciation, 2550);
  assert.equal(values.biologicalAssets, 8000);
  assert.equal(values.tax, -500);
  assert.equal(values.accountsReceivable, null);
  assert.ok(manual.includes("accountsReceivable"));
  assert.ok(manual.includes("shortInvestment"));
  assert.ok(!manual.includes("cash"));
});

test("standards use different equity accounts and missing accounts remain manual", () => {
  const balances = [row("4001", 0, 100), row("3002", 0, 20), row("4002", 0, 30)];
  const small = balanceSheetFromLedger("SBE_2011", balances);
  const general = balanceSheetFromLedger("ASBE_2006", balances);
  assert.equal(small.values.capitalReserve, 2000);
  assert.equal(general.values.capitalReserve, 3000);
  assert.equal(general.values.capital, 10000);
  assert.equal(general.values.cash, null);
  assert.ok(general.manual.includes("cash"));
});

test("retained earnings use the current year profit closing balance with its direction", () => {
  for (const [standard, profit, distribution] of [["SBE_2011", "3103", "3104"], ["ASBE_2006", "4103", "4104"]]) {
    for (const [debit, credit, expected] of [[0, 12.34, 1234], [5.67, 0, -567], [0, 0, 0]]) {
      const { values, manual } = balanceSheetFromLedger(standard, [row(profit, debit, credit), row(distribution, 0, 100)]);
      assert.equal(values.retainedEarnings, expected);
      assert.ok(!manual.includes("retainedEarnings"));
    }
    const missing = balanceSheetFromLedger(standard, [row(distribution, 0, 100)]);
    assert.equal(missing.values.retainedEarnings, null);
    assert.ok(missing.manual.includes("retainedEarnings"));
  }
});

test("general enterprise fixed asset and construction values include disposal and impairment balances", () => {
  const balances = [
    row("1601", 100), row("1602", 0, 20), row("1603", 0, 5), row("1606", 3),
    row("1604", 40), row("1605", 10), row("1607", 0, 4), row("1608", 0, 2)
  ];
  const { values } = balanceSheetFromLedger("ASBE_2006", balances);
  assert.equal(values.fixedNet, 7800);
  assert.equal(values.construction, 4400);
});

test("receivables, advances and capital follow each standard's root balances and directions", () => {
  for (const [standard, capital] of [["SBE_2011", "3001"], ["ASBE_2006", "4001"]]) {
    const balances = [row("1122", 12.34), row("2203", 0, 5.67), row(capital, 0, 200),
      row("1403", 10), row("1405", 20), row("1411", 3)];
    const { values, manual } = balanceSheetFromLedger(standard, balances);
    assert.equal(values.accountsReceivable, 1234);
    assert.equal(values.advances, 567);
    assert.equal(values.capital, 20000);
    assert.ok(!manual.includes("accountsReceivable"));
    if (standard === "SBE_2011") {
      assert.equal(values.rawMaterials, 1000);
      assert.equal(values.finishedGoods, 2000);
      assert.equal(values.turnoverMaterials, 300);
      assert.ok(manual.includes("workInProgress"));
    } else assert.ok(manual.includes("inventory"));
    assert.equal(balanceSheetFromLedger(standard, [row("2203", 9)]).values.advances, 0);
  }
});
