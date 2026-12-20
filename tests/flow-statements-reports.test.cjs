const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { ensureBooksetSettingsSchema, getBooksetSettings, updateFiscalPeriod } = require("../dist/electron/main/booksetSettings.js");
const { ensureVoucherSchema } = require("../dist/electron/main/vouchers.js");
const { ensureChartSchema, listChartAccounts } = require("../dist/electron/main/chartAccounts.js");
const { loadStandardSubjects } = require("../dist/electron/main/accountingSubjects.js");
const {
  createFlowStatement, getFlowStatement, getFlowStatementInterestAccountMappings,
  saveFlowStatementInterestAccountMapping, saveFlowStatement, reopenFlowStatement
} = require("../dist/electron/main/flowStatementReports.js");
const { queryReports, finalizeReport } = require("../dist/electron/main/reportQuery.js");

function setup(standard) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  db.prepare("INSERT INTO bookset_meta VALUES ('accounting_standard_code', ?), ('enable_fiscal_year','2026'), ('enable_fiscal_period_no','1')").run(standard);
  ensureBooksetSettingsSchema(db);
  ensureVoucherSchema(db, loadStandardSubjects(standard));
  db.prepare(`INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date) VALUES
    (2026,1,'2026-01-01','2026-01-31'), (2026,2,'2026-02-01','2026-02-28'),
    (2026,3,'2026-03-01','2026-03-31'), (2026,4,'2026-04-01','2026-04-30')`).run();
  return db;
}

function voucher(db, date, status, lines) {
  const voucherNo = db.prepare("SELECT COALESCE(MAX(voucher_no),0)+1 AS next FROM voucher_records WHERE voucher_date=?").get(date).next;
  db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,0,?,'','')")
    .run(date, voucherNo, status, JSON.stringify({ lines: lines.map(([accountCode, debit, credit, detailAccountCode], index) =>
      ({ lineNo: index + 1, accountCode, debit, credit, detail: detailAccountCode ? "以摊余成本计量的金融资产终止确认收益" : "",
        ...(detailAccountCode ? { detailAccountCode } : {}), summary: "测试" })) }));
}

function incomeVoucher(db, date, status, lines) {
  const accounts = listChartAccounts(db);
  const profitCodes = new Set(accounts.filter((account) => account.level === 1 && account.category === "损益").map((account) => account.code));
  const profitLines = lines.filter(([code]) => profitCodes.has(code));
  voucher(db, date, status, lines);
  if (!profitLines.length) return;
  const closingLines = profitLines.map(([code, debit, credit, detailCode]) => [code, credit, debit, detailCode]);
  const debit = closingLines.reduce((total, [, amount]) => total + amount, 0);
  const credit = closingLines.reduce((total, [, , amount]) => total + amount, 0);
  const profitEquity = accounts.find((account) => account.level === 1 && account.category === "所有者权益" && account.name === "本年利润");
  assert.ok(profitEquity);
  if (debit > credit) closingLines.push([profitEquity.code, 0, debit - credit]);
  else if (credit > debit) closingLines.push([profitEquity.code, credit - debit, 0]);
  voucher(db, date, status, closingLines);
}

test("query finalization uses normal validation and rejects stale reports", () => {
  const db = setup("ASBE_2006");
  try {
    const period = { year: 2026, periodNo: 1 };
    const range = { from: period, to: period };
    const draft = createFlowStatement(db, 1, "cashflow", range);
    let row = queryReports(db, 1, range)[0];
    assert.throws(() => finalizeReport(db, row), /有效金额/);
    assert.equal(queryReports(db, 1, range)[0].revision, row.revision);
    for (const column of [draft.data.first, draft.data.second]) {
      for (const id of Object.keys(column)) if (!column[id]) column[id] = "0.00";
    }
    saveFlowStatement(db, draft, false);
    assert.throws(() => finalizeReport(db, row), /已被修改/);
    row = queryReports(db, 1, range)[0];
    const final = finalizeReport(db, row);
    assert.equal(final.status, "final");
    assert.equal(final.revision, row.revision + 1);
    assert.throws(() => finalizeReport(db, final), /已入库/);
  } finally { db.close(); }
});

for (const kind of ["income", "cashflow"]) test(`${kind} recompile commits atomically and rejects stale or invalid edits`, () => {
  const db = setup("ASBE_2006");
  try {
    const period = { year: 2026, periodNo: 1 };
    const range = { from: period, to: period };
    const draft = createFlowStatement(db, 1, kind, range);
    if (kind === "income") {
      const editedAutomatic = { ...draft, data: { ...draft.data, first: { ...draft.data.first, revenue: "1.00" } } };
      assert.throws(() => saveFlowStatement(db, editedAutomatic, false), /自动取数项目不能编辑/);
    }
    if (kind === "income") {
      for (const id of draft.manual.first) draft.data.first[id] = "0.00";
      for (const id of draft.manual.cumulative) draft.data.cumulative[id] = "0.00";
    } else {
      for (const column of [draft.data.first, draft.data.second]) {
        for (const id of Object.keys(column)) if (!column[id]) column[id] = "0.00";
      }
    }
    const final = saveFlowStatement(db, draft, true);
    const edited = { ...final, status: "draft", data: { ...final.data, number: "修改" } };
    assert.throws(() => saveFlowStatement(db, { ...edited, revision: final.revision - 1 }, false, true), /已被修改/);
    assert.throws(() => saveFlowStatement(db, { ...edited, data: { ...edited.data, number: "x".repeat(101) } }, true, true), /编号/);
    assert.deepEqual(getFlowStatement(db, 1, kind, range), final);
    const saved = saveFlowStatement(db, edited, false, true);
    assert.equal(saved.status, "draft");
    assert.equal(saved.data.number, "修改");
    assert.throws(() => saveFlowStatement(db, edited, false, true), /状态已改变/);
    const finalized = saveFlowStatement(db, saved, true);
    const refinalized = saveFlowStatement(db, { ...finalized, data: { ...finalized.data, number: "重新入库" } }, true, true);
    assert.equal(refinalized.status, "final");
    assert.equal(getFlowStatement(db, 1, kind, range).data.number, "重新入库");
  } finally { db.close(); }
});

test("flow report creation and save record the latest save time", () => {
  const db = setup("ASBE_2006");
  try {
    const period = { year: 2026, periodNo: 1 };
    const range = { from: period, to: period };
    const report = createFlowStatement(db, 1, "cashflow", range);
    assert.ok(!Number.isNaN(Date.parse(queryReports(db, 1, range)[0].savedAt)));
    db.prepare("UPDATE flow_statement_reports SET saved_at='2000-01-01T00:00:00.000Z'").run();
    saveFlowStatement(db, report, false);
    assert.ok(Date.parse(queryReports(db, 1, range)[0].savedAt) > Date.parse("2000-01-01T00:00:00.000Z"));
  } finally { db.close(); }
});

test("small enterprise income uses the enterprise format and selected-period movements", () => {
  const db = setup("SBE_2011");
  try {
    incomeVoucher(db, "2026-01-01", "posted", [["5001", 0, 100], ["1001", 100, 0]]);
    incomeVoucher(db, "2026-02-01", "posted", [["5001", 0, 40], ["1001", 40, 0]]);
    voucher(db, "2026-02-02", "draft", [["5001", 0, 500], ["1001", 500, 0]]);
    const report = createFlowStatement(db, 1, "income", { from: { year: 2026, periodNo: 2 }, to: { year: 2026, periodNo: 2 } });
    assert.equal(report.data.first.revenue, "40.00");
    assert.equal(report.data.cumulative.revenue, "140.00");
    assert.equal(report.data.second.revenue, "");
    assert.deepEqual(report.manual.second, []);
    assert.ok(!report.manual.first.includes("revenue"));
  } finally { db.close(); }
});

test("income year-to-date starts no earlier than the bookset enabled period", () => {
  const db = setup("ASBE_2006");
  try {
    db.prepare("UPDATE bookset_meta SET value='2' WHERE key='enable_fiscal_period_no'").run();
    incomeVoucher(db, "2026-02-01", "posted", [["6001", 0, 40], ["1001", 40, 0]]);
    const report = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 2 }, to: { year: 2026, periodNo: 2 }
    });
    assert.equal(report.data.first.revenue, "40.00");
    assert.equal(report.data.cumulative.revenue, "40.00");
  } finally { db.close(); }
});

test("income prior-period amounts copy a saved statement and remain read-only", () => {
  const db = setup("ASBE_2006");
  try {
    const previousRange = { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 } };
    const currentRange = { from: { year: 2026, periodNo: 2 }, to: { year: 2026, periodNo: 2 } };
    incomeVoucher(db, "2026-01-01", "posted", [["6001", 0, 100], ["1001", 100, 0]]);
    incomeVoucher(db, "2026-02-01", "posted", [["6001", 0, 40], ["1001", 40, 0]]);
    saveFlowStatement(db, createFlowStatement(db, 1, "income", previousRange), false);

    const current = createFlowStatement(db, 1, "income", currentRange, {}, previousRange);
    assert.equal(current.data.first.revenue, "40.00");
    assert.equal(current.data.cumulative.revenue, "140.00");
    assert.equal(current.data.second.revenue, "100.00");
    assert.deepEqual(current.manual.second, []);
    const editedPriorAmount = { ...current, data: { ...current.data,
      second: { ...current.data.second, revenue: "1.00" } } };
    assert.throws(() => saveFlowStatement(db, editedPriorAmount, false), /上期金额来自所选利润表，不能编辑/);
    const editedCumulativeAmount = { ...current, data: { ...current.data,
      cumulative: { ...current.data.cumulative, revenue: "1.00" } } };
    assert.throws(() => saveFlowStatement(db, editedCumulativeAmount, false), /自动取数项目不能编辑/);

    for (const id of current.manual.first) current.data.first[id] = "0.00";
    for (const id of current.manual.cumulative) current.data.cumulative[id] = "0.00";
    const saved = saveFlowStatement(db, current, true);
    assert.equal(saved.data.second.revenue, "100.00");
    assert.equal(getFlowStatement(db, 1, "income", currentRange).data.second.revenue, "100.00");
    assert.equal(reopenFlowStatement(db, saved).data.second.revenue, "100.00");
    assert.throws(() => createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 3 }, to: { year: 2026, periodNo: 3 }
    }, {}, { from: { year: 2026, periodNo: 4 }, to: { year: 2026, periodNo: 4 } }), /所选上期利润表不存在/);
  } finally { db.close(); }
});

test("small enterprise maps common profit-and-loss accounts by chart subject name", () => {
  const db = setup("SBE_2011");
  try {
    incomeVoucher(db, "2026-01-01", "posted", [
      ["5001", 0, 100], ["5051", 0, 20], ["5401", 30, 0], ["5402", 10, 0],
      ["5403", 4, 0], ["5601", 5, 0], ["5602", 6, 0], ["5603", 2, 0],
      ["5111", 0, 7], ["5301", 0, 3], ["5711", 1, 0], ["5801", 6, 0]
    ]);
    const report = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
    });
    assert.deepEqual({
      revenue: report.data.first.revenue, cost: report.data.first.cost, taxes: report.data.first.taxes,
      selling: report.data.first.selling, administration: report.data.first.administration,
      finance: report.data.first.finance, investment: report.data.first.investment,
      operatingProfit: report.data.first.operatingProfit, totalProfit: report.data.first.totalProfit,
      netProfit: report.data.first.netProfit
    }, {
      revenue: "120.00", cost: "40.00", taxes: "4.00", selling: "5.00", administration: "6.00",
      finance: "2.00", investment: "7.00", operatingProfit: "70.00", totalProfit: "72.00", netProfit: "66.00"
    });
  } finally { db.close(); }
});

test("small enterprise custom ranges aggregate the selected periods and persist independently", () => {
  const db = setup("SBE_2011");
  try {
    incomeVoucher(db, "2026-01-01", "posted", [["5001", 0, 100], ["1001", 100, 0]]);
    incomeVoucher(db, "2026-02-01", "posted", [["5001", 0, 40], ["1001", 40, 0]]);
    const range = { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 2 } };
    const report = createFlowStatement(db, 1, "income", range);
    assert.equal(report.data.first.revenue, "140.00");
    assert.equal(report.data.second.revenue, "");
    assert.deepEqual(getFlowStatement(db, 1, "income", range).range, range);
    const february = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 2 }, to: { year: 2026, periodNo: 2 }
    });
    assert.equal(february.data.second.revenue, "");
  } finally { db.close(); }
});

test("income amounts use one configured ledger side and stay automatic", () => {
  const db = setup("SBE_2011");
  try {
    incomeVoucher(db, "2026-01-01", "posted", [["5001", 0, 100], ["1001", 100, 0]]);
    const report = createFlowStatement(db, 1, "income", { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 } });
    assert.equal(report.data.first.revenue, "100.00");
    assert.ok(!report.manual.first.includes("revenue"));
  } finally { db.close(); }
});

test("interest disclosure rows auto-match chart accounts and read their designated sides", () => {
  const db = setup("ASBE_2006");
  try {
    ensureChartSchema(db);
    db.prepare(`INSERT INTO chart_detail_accounts (code,name,category,direction,parent_code,level) VALUES
      ('6603001','利息费用','损益','借','6603',2), ('6603002','利息收入','损益','贷','6603',2)`).run();
    incomeVoucher(db, "2026-01-01", "posted", [
      ["6603", 8, 0, "6603001"], ["6603", 0, 3, "6603002"], ["6001", 0, 100]
    ]);
    const report = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
    });
    assert.equal(report.data.first.interestExpense, "8.00");
    assert.equal(report.data.first.interestIncome, "3.00");
    assert.ok(!report.manual.first.includes("interestExpense"));
    assert.ok(!report.manual.first.includes("interestIncome"));
  } finally { db.close(); }
});

test("interest account mappings are saved per bookset and used for report creation", () => {
  const db = setup("ASBE_2006");
  try {
    ensureChartSchema(db);
    db.prepare(`INSERT INTO chart_detail_accounts (code,name,category,direction,parent_code,level)
      VALUES ('6603003','借款利息支出','损益','借','6603',2)`).run();
    saveFlowStatementInterestAccountMapping(db, "interestExpense", "6603003");
    assert.deepEqual(getFlowStatementInterestAccountMappings(db), { interestExpense: "6603003" });
    incomeVoucher(db, "2026-01-01", "posted", [["6603", 8, 0, "6603003"], ["6001", 0, 100]]);
    const report = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
    }, { interestExpense: "6603003" });
    assert.equal(report.data.first.interestExpense, "8.00");
  } finally { db.close(); }
});

test("income creation rejects unbalanced profit accounts without inserting a report", () => {
  const db = setup("ASBE_2006");
  try {
    voucher(db, "2026-01-01", "posted", [["6001", 0, 100], ["1001", 100, 0]]);
    assert.throws(() => createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
    }), /损益类科目借贷发生额不一致：2026年01期，6001 主营业务收入/);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM flow_statement_reports").get().count, 0);
  } finally { db.close(); }
});

test("income validates each period separately even when range totals cancel", () => {
  const db = setup("ASBE_2006");
  try {
    voucher(db, "2026-01-01", "posted", [["6001", 0, 10]]);
    voucher(db, "2026-02-01", "posted", [["6001", 10, 0]]);
    assert.throws(() => createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 2 }
    }), /损益类科目借贷发生额不一致：2026年01期，6001 主营业务收入/);
  } finally { db.close(); }
});

test("income uses pre-carry-forward direction to show mixed-account losses as negative", () => {
  const db = setup("SBE_2011");
  try {
    incomeVoucher(db, "2026-01-01", "posted", [["5111", 5, 0], ["1001", 0, 5]]);
    const report = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
    });
    assert.equal(report.data.first.investment, "-5.00");
  } finally { db.close(); }
});

test("enterprise income reads revenue, expense, and gain/loss accounts and leaves inactive rows blank", () => {
  const db = setup("ASBE_2006");
  try {
    incomeVoucher(db, "2026-01-01", "posted", [
      ["6001", 0, 100], ["6051", 0, 20], ["6401", 30, 0], ["6402", 10, 0],
      ["6403", 4, 0], ["6601", 5, 0], ["6602", 6, 0], ["6603", 2, 0],
      ["6605", 3, 0], ["6117", 0, 7], ["6103", 2, 0], ["6301", 0, 3],
      ["6711", 1, 0], ["6801", 6, 0], ["1001", 0, 0]
    ]);
    const report = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
    });
    const values = report.data.first;
    assert.deepEqual({
      revenue: values.revenue, cost: values.cost, taxes: values.taxes, selling: values.selling,
      administration: values.administration, research: values.research, finance: values.finance,
      otherIncome: values.otherIncome, hedge: values.hedge, operatingProfit: values.operatingProfit,
      totalProfit: values.totalProfit, netProfit: values.netProfit
    }, {
      revenue: "120.00", cost: "40.00", taxes: "4.00", selling: "5.00", administration: "6.00",
      research: "3.00", finance: "2.00", otherIncome: "7.00", hedge: "-2.00",
      operatingProfit: "65.00", totalProfit: "67.00", netProfit: "61.00"
    });
    assert.equal(values.interestExpense, "");
    assert.equal(values.interestIncome, "");
    assert.ok(!report.manual.first.includes("revenue"));
    assert.ok(!report.manual.first.includes("interestExpense"));
    assert.equal(report.data.second.revenue, "");
    assert.deepEqual(report.manual.second, []);
  } finally { db.close(); }
});

test("derecognition income is split from investment income and counted once", () => {
  const db = setup("ASBE_2006");
  try {
    ensureChartSchema(db);
    db.prepare(`INSERT INTO chart_detail_accounts (code,name,category,direction,parent_code,level)
      VALUES ('6111001','以摊余成本计量的金融资产终止确认收益','损益','贷','6111',2)`).run();
    incomeVoucher(db, "2026-01-01", "posted", [
      ["6001", 0, 100], ["6111", 0, 10], ["6111", 0, 5, "6111001"]
    ]);
    const report = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
    });
    assert.equal(report.data.first.investment, "10.00");
    assert.equal(report.data.first.derecognition, "5.00");
    assert.equal(report.data.first.operatingProfit, "115.00");
  } finally { db.close(); }
});

test("general enterprise income compares the preceding accounting period", () => {
  const db = setup("ASBE_2006");
  try {
    incomeVoucher(db, "2026-01-01", "posted", [["6001", 0, 100], ["1001", 100, 0]]);
    incomeVoucher(db, "2026-02-01", "posted", [["6001", 0, 40], ["1001", 40, 0]]);
    const report = createFlowStatement(db, 1, "income", { from: { year: 2026, periodNo: 2 }, to: { year: 2026, periodNo: 2 } });
    assert.equal(report.data.first.revenue, "40.00");
    assert.equal(report.data.second.revenue, "");
  } finally { db.close(); }
});

test("general enterprise ranges compare an equal-length preceding range", () => {
  const db = setup("ASBE_2006");
  try {
    for (const [date, amount] of [["2026-01-01", 100], ["2026-02-01", 40], ["2026-03-01", 60], ["2026-04-01", 80]]) {
      incomeVoucher(db, date, "posted", [["6001", 0, amount], ["1001", amount, 0]]);
    }
    const report = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 3 }, to: { year: 2026, periodNo: 4 }
    });
    assert.equal(report.data.first.revenue, "140.00");
    assert.equal(report.data.second.revenue, "");
  } finally { db.close(); }
});

test("legacy single-period statements migrate and remain available as one-period ranges", () => {
  const db = setup("ASBE_2006");
  try {
    const entries = require("../dist/electron/common/flowStatements.js").flowStatementTemplates.income.ASBE_2006.items
      .filter((entry) => !entry.heading);
    const blank = Object.fromEntries(entries.map((entry) => [entry.id, ""]));
    db.exec(`CREATE TABLE flow_statement_reports (
      kind TEXT NOT NULL, fiscal_year INTEGER NOT NULL, period_no INTEGER NOT NULL,
      standard TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL,
      data_json TEXT NOT NULL, manual_json TEXT NOT NULL, PRIMARY KEY(kind, fiscal_year, period_no))`);
    db.prepare("INSERT INTO flow_statement_reports VALUES ('income',2026,1,'ASBE_2006','draft',3,?,?)")
      .run(JSON.stringify({ number: "旧报表", first: blank, second: blank }), JSON.stringify({ first: [], second: [] }));
    const report = getFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
    });
    assert.equal(report.data.number, "旧报表");
    assert.equal(report.revision, 3);
    assert.deepEqual(report.range, {
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }
    });
  } finally { db.close(); }
});

test("period settings treat either report type as a use of the period", () => {
  for (const kind of ["income", "cashflow"]) {
    const db = setup("SBE_2011");
    try {
      db.prepare("INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date) VALUES (2099,1,'2099-01-01','2099-01-31')").run();
      createFlowStatement(db, 1, kind, { from: { year: 2099, periodNo: 1 }, to: { year: 2099, periodNo: 1 } });
      assert.equal(getBooksetSettings(db).periods.items.find((item) => item.year === 2099).used, true);
      assert.match(updateFiscalPeriod(db, { year: 2099, periodNo: 1, startDate: "2099-01-02", endDate: "2099-01-31" }).message, /已有报表/);
    } finally { db.close(); }
  }
});

for (const standard of ["SBE_2011", "ASBE_2006"]) for (const kind of ["income", "cashflow"]) {
  test(`${standard} ${kind}: saved drafts, final lock, and reopening`, () => {
    const db = setup(standard);
    try {
      const period = { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 } };
      const draft = createFlowStatement(db, 3, kind, period);
      if (kind === "cashflow") assert.ok(draft.manual.first.includes("salesCash"));
      assert.throws(() => saveFlowStatement(db, draft, true), /请填写有效金额/);
      if (kind === "income") {
        for (const id of draft.manual.first) draft.data.first[id] = "0.00";
        for (const id of draft.manual.cumulative) draft.data.cumulative[id] = "0.00";
      } else {
        for (const col of [draft.data.first, draft.data.second]) {
          for (const id of Object.keys(col)) if (!col[id]) col[id] = "0.00";
        }
      }
      draft.data.number = "自定义";
      const final = saveFlowStatement(db, draft, true);
      assert.equal(getFlowStatement(db, 3, kind, period).data.number, "自定义");
      assert.throws(() => saveFlowStatement(db, final, false), /已入库/);
      const reopened = reopenFlowStatement(db, final);
      assert.equal(reopened.status, "draft");
      assert.deepEqual(reopened.data, final.data);
      assert.throws(() => saveFlowStatement(db, draft, false), /已被修改/);
    } finally { db.close(); }
  });
}

for (const kind of ["income", "cashflow"]) {
  test(`${kind} recalculates statement columns and persists calculated totals`, () => {
    const db = setup("SBE_2011");
    try {
      const period = { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 } };
      if (kind === "income") incomeVoucher(db, "2026-01-01", "posted", [["5001", 0, 100], ["5401", 20, 0]]);
      const report = createFlowStatement(db, 1, kind, period);
      if (kind === "income") {
        for (const id of report.manual.first) report.data.first[id] = "0.00";
        for (const id of report.manual.cumulative) report.data.cumulative[id] = "0.00";
      } else {
        for (const column of [report.data.first, report.data.second]) {
          for (const id of Object.keys(column)) column[id] = "0.00";
        }
      }
      if (kind === "income") {
        Object.assign(report.data.first, { netProfit: "999.00" });
      } else {
        Object.assign(report.data.first, { salesCash: "100.00", purchasesCash: "20.00", closingCash: "999.00" });
        Object.assign(report.data.second, { salesCash: "50.00", purchasesCash: "10.00", closingCash: "999.00" });
      }
      const total = kind === "income" ? "netProfit" : "closingCash";
      const saved = saveFlowStatement(db, report, true);
      assert.equal(saved.data.first[total], "80.00");
      if (kind === "income") assert.equal(saved.data.cumulative[total], "80.00");
      assert.equal(saved.data.second[total], kind === "income" ? "" : "40.00");
      assert.equal(getFlowStatement(db, 1, kind, period).data.first[total], "80.00");
    } finally { db.close(); }
  });
}
