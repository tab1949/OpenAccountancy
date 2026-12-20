const test = require("node:test");
const assert = require("node:assert/strict");
const { flowStatementTemplates, incomeStatementIndentLevels, cashflowStatementIndentLevels, recalculateFlowStatement, parseEarningsPerShare } = require("../dist/electron/common/flowStatements.js");
const { formatPeriodRange } = require("../dist/electron/common/accountingPeriod.js");
const { formatReportAmountInput } = require("../dist/electron/common/balanceSheet.js");

function emptyInputs(template) {
  return Object.fromEntries(template.items.filter((entry) => !entry.heading && !entry.formula).map((entry) => [entry.id, "0.00"]));
}

test("report input formatting pads decimals without rounding or changing blank inputs", () => {
  for (const [input, expected] of [["", ""], ["12", "12.00"], ["12.", "12.00"], ["12.3", "12.30"],
    ["-12.34", "-12.34"], ["0", "0.00"], ["12.345", null], ["-", null], ["abc", null],
    ["90071992547410", null]]) {
    assert.equal(formatReportAmountInput(input), expected, input);
  }
});

test("income indentation follows numbered sections and nested adjustment details", () => {
  const labels = ["初始项目", "一、营业收入", "减：营业成本", "税金及附加", "其中：消费税", "营业税",
    "其中：其他税", "其他税", "加：投资收益", "其他收益", "二、营业利润", "（一）、分类",
    "1.项目", "明细", "2．项目", "明细", "（二）分类", "明细", "三、利润", "明细"];
  assert.deepEqual(incomeStatementIndentLevels(labels.map((label) => ({ label }))),
    [0, 0, 2, 4, 4, 4, 4, 4, 2, 4, 0, 1, 2, 3, 2, 3, 1, 2, 0, 1]);
  assert.deepEqual(incomeStatementIndentLevels(["其中：项目", "明细", "加:收益", "其中:明细", "明细"]
    .map((label) => ({ label }))), [1, 3, 2, 4, 4]);
  for (const standard of ["SBE_2011", "ASBE_2006"]) {
    const items = flowStatementTemplates.income[standard].items;
    const levels = incomeStatementIndentLevels(items);
    for (const [id, level] of [["revenue", 0], ["cost", 2], ["taxes", 4], ["selling", 4],
      ["finance", 4], ["interestExpense", 4], ["interestIncome", 6], ["investment", 4], ["associates", 4], ["derecognition", 6],
      ["operatingProfit", 0], ["nonOperatingIncome", 2], ["nonOperatingExpense", 2], ["totalProfit", 0]]) {
      assert.equal(levels[items.findIndex((entry) => entry.id === id)], level, `${standard}: ${id}`);
    }
  }
});

test("small enterprise cash flow subtotals are indented and selected rows omit line numbers", () => {
  const template = flowStatementTemplates.cashflow.SBE_2011;
  const items = template.items;
  const levels = cashflowStatementIndentLevels(items);
  for (const [id, level] of [["operatingNet", 3], ["investingNet", 3], ["financingNet", 3],
    ["netChange", 0], ["closingCash", 0]]) {
    assert.equal(levels[items.findIndex((entry) => entry.id === id)], level, id);
  }
  assert.deepEqual(items.filter((entry) => !entry.heading && entry.line !== undefined).map((entry) => entry.line),
    [...Array.from({ length: 19 }, (_, index) => index + 1), 21]);
  for (const id of ["netChange", "closingCash"]) {
    assert.equal(items.find((entry) => entry.id === id).line, undefined, id);
  }
  assert.deepEqual(template.columns, ["本年累计金额", "本期金额"]);
});

test("period labels omit the range separator when both ends are the same period", () => {
  assert.equal(formatPeriodRange({
    from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
  }), "2026年01期");
  assert.equal(formatPeriodRange({
    from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 3 }
  }), "2026年01期至2026年03期");
});

test("all income statements use the enterprise template with numbered sections omitted", () => {
  for (const standard of ["SBE_2011", "ASBE_2006"]) {
    const items = flowStatementTemplates.income[standard].items;
    for (const id of ["revenue", "operatingProfit", "totalProfit", "netProfit", "otherComprehensive", "comprehensive"]) {
      assert.equal(items.find((entry) => entry.id === id).line, undefined, `${standard}: ${id}`);
    }
    assert.equal(items.find((entry) => entry.id === "cost").line, 1);
    assert.deepEqual(items.map((entry) => entry.id), flowStatementTemplates.income.ASBE_2006.items.map((entry) => entry.id));
    assert.deepEqual(flowStatementTemplates.income[standard].columns, ["本年累计金额", "本期金额", "上期金额"]);
    assert.deepEqual(items.filter((entry) => entry.line !== undefined).map((entry) => entry.line),
      Array.from({ length: 36 }, (_, index) => index + 1));
  }
});

test("income statements calculate blank automatic rows as zero and preserve signed losses", () => {
  const template = flowStatementTemplates.income.ASBE_2006;
  const values = emptyInputs(template);
  Object.assign(values, { revenue: "100.00", cost: "30.00", taxes: "5.00", selling: "10.00",
    administration: "8.00", finance: "2.00", investment: "4.00", creditImpairment: "-3.00",
    nonOperatingIncome: "5.00", nonOperatingExpense: "3.00", incomeTax: "6.00" });
  const result = recalculateFlowStatement(template, values);
  assert.equal(result.operatingProfit, "46.00");
  assert.equal(result.totalProfit, "48.00");
  assert.equal(result.netProfit, "42.00");
  assert.equal(result.continuing, "42.00");
  assert.equal(result.comprehensive, "42.00");
});

test("cash flow subtotals preserve signs and propagate incomplete inputs", () => {
  const template = flowStatementTemplates.cashflow.ASBE_2006;
  const values = emptyInputs(template);
  Object.assign(values, { salesCash: "100.00", purchasesCash: "40.00", borrowings: "10.00", exchange: "-2.00", openingCash: "5.00" });
  let result = recalculateFlowStatement(template, values);
  assert.equal(result.operatingNet, "60.00");
  assert.equal(result.netChange, "68.00");
  assert.equal(result.closingCash, "73.00");
  values.taxCash = "";
  result = recalculateFlowStatement(template, values);
  assert.equal(result.operatingNet, "");
  assert.equal(result.closingCash, "");
});

test("general enterprise comprehensive income sums its component categories and signed impairment losses", () => {
  const template = flowStatementTemplates.income.ASBE_2006;
  const values = emptyInputs(template);
  Object.assign(values, { revenue: "100.00", cost: "40.00", creditImpairment: "-5.00", incomeTax: "10.00",
    definedBenefit: "3.00", cashHedge: "-1.00" });
  let result = recalculateFlowStatement(template, values);
  assert.equal(result.operatingProfit, "55.00");
  assert.equal(result.netProfit, "45.00");
  assert.equal(result.nonReclassifiable, "3.00");
  assert.equal(result.reclassifiable, "-1.00");
  assert.equal(result.otherComprehensive, "2.00");
  assert.equal(result.comprehensive, "47.00");
  values.cashHedge = "";
  result = recalculateFlowStatement(template, values);
  assert.equal(result.reclassifiable, "0.00");
  assert.equal(result.otherComprehensive, "3.00");
  assert.equal(result.comprehensive, "48.00");
});

test("earnings per share accepts four decimal places without rounding", () => {
  assert.equal(parseEarningsPerShare("-0.1234"), -0.1234);
  assert.equal(parseEarningsPerShare("0.12345"), null);
});
