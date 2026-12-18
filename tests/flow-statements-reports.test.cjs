const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { ensureBooksetSettingsSchema, getBooksetSettings, updateFiscalPeriod } = require("../dist/electron/main/booksetSettings.js");
const { ensureVoucherSchema } = require("../dist/electron/main/vouchers.js");
const { loadStandardSubjects } = require("../dist/electron/main/accountingSubjects.js");
const { createFlowStatement, getFlowStatement, saveFlowStatement, reopenFlowStatement } = require("../dist/electron/main/flowStatementReports.js");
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
  db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,1,?,0,?,'','')")
    .run(date, status, JSON.stringify({ lines: lines.map(([accountCode, debit, credit], index) =>
      ({ lineNo: index + 1, accountCode, debit, credit, detail: "", summary: "测试" })) }));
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
    for (const column of [draft.data.first, draft.data.second]) {
      for (const id of Object.keys(column)) if (!column[id]) column[id] = "0.00";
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

test("small enterprise income uses posted period and fiscal-year movements", () => {
  const db = setup("SBE_2011");
  try {
    voucher(db, "2026-01-01", "posted", [["5001", 0, 100], ["1001", 100, 0]]);
    voucher(db, "2026-02-01", "posted", [["5001", 0, 40], ["1001", 40, 0]]);
    voucher(db, "2026-02-02", "draft", [["5001", 0, 500], ["1001", 500, 0]]);
    const report = createFlowStatement(db, 1, "income", { from: { year: 2026, periodNo: 2 }, to: { year: 2026, periodNo: 2 } });
    assert.equal(report.data.first.revenue, "140.00");
    assert.equal(report.data.second.revenue, "40.00");
    assert.ok(report.manual.first.includes("consumptionTax"));
    assert.ok(!report.manual.first.includes("revenue"));
  } finally { db.close(); }
});

test("small enterprise custom ranges aggregate the selected periods and persist independently", () => {
  const db = setup("SBE_2011");
  try {
    voucher(db, "2026-01-01", "posted", [["5001", 0, 100], ["1001", 100, 0]]);
    voucher(db, "2026-02-01", "posted", [["5001", 0, 40], ["1001", 40, 0]]);
    const range = { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 2 } };
    const report = createFlowStatement(db, 1, "income", range);
    assert.equal(report.data.first.revenue, "140.00");
    assert.equal(report.data.second.revenue, "140.00");
    assert.deepEqual(getFlowStatement(db, 1, "income", range).range, range);
    const february = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 2 }, to: { year: 2026, periodNo: 2 }
    });
    assert.equal(february.data.second.revenue, "40.00");
  } finally { db.close(); }
});

test("ambiguous profit transfers remain manual instead of being mistaken for zero income", () => {
  const db = setup("SBE_2011");
  try {
    voucher(db, "2026-01-01", "posted", [["5001", 0, 100], ["1001", 100, 0]]);
    voucher(db, "2026-01-02", "posted", [["5001", 100, 0], ["3103", 0, 100]]);
    const report = createFlowStatement(db, 1, "income", { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 } });
    assert.equal(report.data.first.revenue, "");
    assert.ok(report.manual.first.includes("revenue"));
  } finally { db.close(); }
});

test("general enterprise income compares the preceding accounting period", () => {
  const db = setup("ASBE_2006");
  try {
    voucher(db, "2026-01-01", "posted", [["6001", 0, 100], ["1001", 100, 0]]);
    voucher(db, "2026-02-01", "posted", [["6001", 0, 40], ["1001", 40, 0]]);
    const report = createFlowStatement(db, 1, "income", { from: { year: 2026, periodNo: 2 }, to: { year: 2026, periodNo: 2 } });
    assert.equal(report.data.first.revenue, "40.00");
    assert.equal(report.data.second.revenue, "100.00");
  } finally { db.close(); }
});

test("general enterprise ranges compare an equal-length preceding range", () => {
  const db = setup("ASBE_2006");
  try {
    for (const [date, amount] of [["2026-01-01", 100], ["2026-02-01", 40], ["2026-03-01", 60], ["2026-04-01", 80]]) {
      voucher(db, date, "posted", [["6001", 0, amount], ["1001", amount, 0]]);
    }
    const report = createFlowStatement(db, 1, "income", {
      from: { year: 2026, periodNo: 3 }, to: { year: 2026, periodNo: 4 }
    });
    assert.equal(report.data.first.revenue, "140.00");
    assert.equal(report.data.second.revenue, "140.00");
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
      for (const col of [draft.data.first, draft.data.second]) for (const id of Object.keys(col)) if (!col[id]) col[id] = "0.00";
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
  test(`${kind} recalculates both columns and persists calculated totals`, () => {
    const db = setup("SBE_2011");
    try {
      const period = { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 } };
      const report = createFlowStatement(db, 1, kind, period);
      for (const column of [report.data.first, report.data.second]) {
        for (const id of Object.keys(column)) column[id] = "0.00";
      }
      if (kind === "income") {
        Object.assign(report.data.first, { revenue: "100.00", cost: "20.00", netProfit: "999.00" });
        Object.assign(report.data.second, { revenue: "50.00", cost: "10.00", netProfit: "999.00" });
      } else {
        Object.assign(report.data.first, { salesCash: "100.00", purchasesCash: "20.00", closingCash: "999.00" });
        Object.assign(report.data.second, { salesCash: "50.00", purchasesCash: "10.00", closingCash: "999.00" });
      }
      const total = kind === "income" ? "netProfit" : "closingCash";
      const saved = saveFlowStatement(db, report, true);
      assert.equal(saved.data.first[total], "80.00");
      assert.equal(saved.data.second[total], "40.00");
      assert.equal(getFlowStatement(db, 1, kind, period).data.first[total], "80.00");
    } finally { db.close(); }
  });
}
