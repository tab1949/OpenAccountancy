const test = require("node:test");
const assert = require("node:assert/strict");
const { balanceSheetBalance, balanceSheetImbalances, balanceSheetTemplates, balanceSheetRows, calculateBalanceSheetTotals } = require("../dist/electron/common/balanceSheet.js");
const { statementIndentLevels } = require("../dist/electron/common/statementIndent.js");

test("statement indents reset at numbered headings and nest keyword items below them", () => {
  const labels = ["货币资金", "其中：原材料", "一、营业收入", "销售费用", "减：营业成本",
    "二、现金流量：", "收到现金", "加：期初余额", "三、利润", "营业费用", "现金净增加额"];
  assert.deepEqual(statementIndentLevels(labels.map((label) => ({ label }))), [0, 1, 0, 1, 2, 1, 2, 3, 0, 1, 2]);
});

test("small enterprise template sums inventory details once in asset totals", () => {
  const template = balanceSheetTemplates.SBE_2011;
  assert.deepEqual(template.assets.filter((item) => item.line).map((item) => item.line), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.deepEqual(template.liabilities.filter((item) => item.line).map((item) => item.line), Array.from({ length: 23 }, (_, i) => i + 31));
  const values = Object.fromEntries([...template.assets, ...template.liabilities]
    .filter((item) => !item.heading && !item.formula).map((item) => [item.id, 0]));
  Object.assign(values, { cash: 10000, inventory: 9999, rawMaterials: 2000, workInProgress: 500,
    finishedGoods: 300, turnoverMaterials: 200, fixedCost: 5000, depreciation: 1200, capital: 13800 });
  const result = calculateBalanceSheetTotals(template, values);
  assert.equal(result.inventory, 3000);
  assert.equal(result.currentAssets, 13000);
  assert.equal(result.fixedNet, 3800);
  assert.equal(result.assetsTotal, 16800);
  assert.equal(result.liabilitiesAndEquity, 13800);
});

test("balance status requires valid matching totals", () => {
  assert.equal(balanceSheetBalance({ assetsTotal: "100.00", liabilitiesAndEquity: "100.00" }), true);
  assert.equal(balanceSheetBalance({ assetsTotal: "100.00", liabilitiesAndEquity: "99.99" }), false);
  assert.equal(balanceSheetBalance({ assetsTotal: "", liabilitiesAndEquity: "99.99" }), null);
  assert.deepEqual(balanceSheetImbalances({
    current: { assetsTotal: "10.00", liabilitiesAndEquity: "9.00" },
    prior: { assetsTotal: "", liabilitiesAndEquity: "" }
  }), ["期末余额"]);
});

test("small enterprise template follows the official item hierarchy and indentation", () => {
  const template = balanceSheetTemplates.SBE_2011;
  assert.deepEqual(template.assets.map((entry) => entry.label), [
    "流动资产：", "货币资金", "短期投资", "应收票据", "应收账款", "预付账款", "应收股利", "应收利息",
    "其他应收款", "存货", "其中：原材料", "在产品", "库存商品", "周转材料", "其他流动资产", "流动资产合计",
    "非流动资产：", "长期债券投资", "长期股权投资", "固定资产原价", "减：累计折旧", "固定资产账面价值",
    "在建工程", "工程物资", "固定资产清理", "生产性生物资产", "无形资产", "开发支出", "长期待摊费用",
    "其他非流动资产", "非流动资产合计", "资产总计"
  ]);
  assert.deepEqual(template.liabilities.map((entry) => entry.label), [
    "流动负债：", "短期借款", "应付票据", "应付账款", "预收账款", "应付职工薪酬", "应交税费", "应付利息",
    "应付利润", "其他应付款", "其他流动负债", "流动负债合计", "非流动负债：", "长期借款", "长期应付款",
    "递延收益", "其他非流动负债", "非流动负债合计", "负债合计", "所有者权益（或股东权益）：",
    "实收资本（或股本）", "资本公积", "盈余公积", "未分配利润", "所有者权益（或股东权益）合计",
    "负债和所有者权益（或股东权益）总计"
  ]);
  const indentById = Object.fromEntries(balanceSheetRows("SBE_2011").flatMap((row) => [
    ...(row.asset ? [[row.asset.id, row.assetIndent]] : []), ...(row.liability ? [[row.liability.id, row.liabilityIndent]] : [])
  ]));
  for (const id of ["cash", "shortBorrowing", "fixedCost", "capital"]) assert.equal(indentById[id], 1);
  for (const id of ["rawMaterials", "currentAssets", "currentLiabilities", "noncurrentAssets",
    "noncurrentLiabilities", "equityTotal"]) assert.equal(indentById[id], 2);
  for (const id of ["workInProgress", "finishedGoods", "turnoverMaterials", "assetsTotal",
    "liabilitiesTotal", "liabilitiesAndEquity"]) assert.equal(indentById[id], 3);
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
  values.workInProgress = null;
  let result = calculateBalanceSheetTotals(template, values);
  assert.equal(result.currentAssets, null);
  assert.equal(result.assetsTotal, null);
  values.workInProgress = 0;
  values.rawMaterials = Number.MAX_SAFE_INTEGER;
  values.cash = 1;
  assert.throws(() => calculateBalanceSheetTotals(template, values), /超出计算范围/);
});
