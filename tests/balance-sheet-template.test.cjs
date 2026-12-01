const test = require("node:test");
const assert = require("node:assert/strict");
const { balanceSheetTemplates, balanceSheetRows, calculateBalanceSheetTotals } = require("../dist/electron/common/balanceSheet.js");

test("small enterprise template has the prescribed line numbers and excludes inventory details from totals", () => {
  const template = balanceSheetTemplates.SBE_2011;
  assert.deepEqual(template.assets.filter((item) => item.line).map((item) => item.line), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.deepEqual(template.liabilities.filter((item) => item.line).map((item) => item.line), Array.from({ length: 23 }, (_, i) => i + 31));
  const values = Object.fromEntries([...template.assets, ...template.liabilities]
    .filter((item) => !item.heading && !item.formula).map((item) => [item.id, 0]));
  Object.assign(values, { cash: 10000, inventory: 3000, rawMaterials: 2000, fixedCost: 5000, depreciation: 1200, capital: 13800 });
  const result = calculateBalanceSheetTotals(template, values);
  assert.equal(result.currentAssets, 13000);
  assert.equal(result.fixedNet, 3800);
  assert.equal(result.assetsTotal, 16800);
  assert.equal(result.liabilitiesAndEquity, 13800);
});

test("general enterprise subtotals exclude disclosed components and deduct treasury stock", () => {
  const template = balanceSheetTemplates.ASBE_2006;
  const values = Object.fromEntries([...template.assets, ...template.liabilities]
    .filter((item) => !item.heading && !item.formula).map((item) => [item.id, 0]));
  Object.assign(values, { bondsPayable: 10000, bondsPreferred: 3000, capital: 20000, otherEquity: 4000, equityPreferred: 2000, treasuryStock: 500 });
  const result = calculateBalanceSheetTotals(template, values);
  assert.equal(result.liabilitiesTotal, 10000);
  assert.equal(result.equityTotal, 23500);
  assert.equal(result.liabilitiesAndEquity, 33500);
});

test("the two-sided templates align their sections and final totals as in the source forms", () => {
  for (const standard of ["SBE_2011", "ASBE_2006"]) {
    const rows = balanceSheetRows(standard);
    assert.equal(rows.at(-1).asset.id, "assetsTotal");
    assert.equal(rows.at(-1).liability.id, "liabilitiesAndEquity");
    const items = rows.flatMap((row) => [row.asset, row.liability]).filter(Boolean);
    assert.equal(items.length, balanceSheetTemplates[standard].assets.length + balanceSheetTemplates[standard].liabilities.length);
  }
  const rows = balanceSheetRows("SBE_2011");
  assert.equal(rows.find((row) => row.asset?.id === "biologicalAssets").liability.label, "所有者权益（或股东权益）：");
  assert.equal(rows.find((row) => row.asset?.line === 25).liability.line, 48);
  const general = balanceSheetTemplates.ASBE_2006;
  const numbered = [...general.assets, ...general.liabilities].filter((entry) => !entry.heading).map((entry) => entry.line);
  assert.deepEqual(numbered, Array.from({ length: numbered.length }, (_, index) => index + 1));
});

test("missing amounts do not become zero and overflow is rejected", () => {
  const template = balanceSheetTemplates.SBE_2011;
  const values = Object.fromEntries([...template.assets, ...template.liabilities]
    .filter((item) => !item.heading && !item.formula).map((item) => [item.id, 0]));
  values.inventory = null;
  let result = calculateBalanceSheetTotals(template, values);
  assert.equal(result.currentAssets, null);
  assert.equal(result.assetsTotal, null);
  values.inventory = Number.MAX_SAFE_INTEGER;
  values.cash = 1;
  assert.throws(() => calculateBalanceSheetTotals(template, values), /超出计算范围/);
});
