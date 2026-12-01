const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { ensureBooksetSettingsSchema, getBooksetSettings, updateFiscalPeriod } = require("../dist/electron/main/booksetSettings.js");
const { ensureVoucherSchema } = require("../dist/electron/main/vouchers.js");
const { loadStandardSubjects } = require("../dist/electron/main/accountingSubjects.js");
const { createFlowStatement, getFlowStatement, saveFlowStatement, reopenFlowStatement } = require("../dist/electron/main/flowStatementReports.js");

function setup(standard) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  db.prepare("INSERT INTO bookset_meta VALUES ('accounting_standard_code', ?), ('enable_fiscal_year','2026'), ('enable_fiscal_period_no','1')").run(standard);
  ensureBooksetSettingsSchema(db);
  ensureVoucherSchema(db, loadStandardSubjects(standard));
  db.prepare(`INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date) VALUES
    (2026,1,'2026-01-01','2026-01-31'), (2026,2,'2026-02-01','2026-02-28')`).run();
  return db;
}

function voucher(db, date, status, lines) {
  db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,1,?,0,?,'','')")
    .run(date, status, JSON.stringify({ lines: lines.map(([accountCode, debit, credit], index) =>
      ({ lineNo: index + 1, accountCode, debit, credit, detail: "", summary: "测试" })) }));
}

test("small enterprise income uses posted period and fiscal-year movements", () => {
  const db = setup("SBE_2011");
  try {
    voucher(db, "2026-01-01", "posted", [["5001", 0, 100], ["1001", 100, 0]]);
    voucher(db, "2026-02-01", "posted", [["5001", 0, 40], ["1001", 40, 0]]);
    voucher(db, "2026-02-02", "draft", [["5001", 0, 500], ["1001", 500, 0]]);
    const report = createFlowStatement(db, 1, "income", { year: 2026, periodNo: 2 });
    assert.equal(report.data.first.revenue, "140.00");
    assert.equal(report.data.second.revenue, "40.00");
    assert.ok(report.manual.first.includes("consumptionTax"));
    assert.ok(!report.manual.first.includes("revenue"));
  } finally { db.close(); }
});

test("ambiguous profit transfers remain manual instead of being mistaken for zero income", () => {
  const db = setup("SBE_2011");
  try {
    voucher(db, "2026-01-01", "posted", [["5001", 0, 100], ["1001", 100, 0]]);
    voucher(db, "2026-01-02", "posted", [["5001", 100, 0], ["3103", 0, 100]]);
    const report = createFlowStatement(db, 1, "income", { year: 2026, periodNo: 1 });
    assert.equal(report.data.first.revenue, "");
    assert.ok(report.manual.first.includes("revenue"));
  } finally { db.close(); }
});

test("general enterprise income compares the preceding accounting period", () => {
  const db = setup("ASBE_2006");
  try {
    voucher(db, "2026-01-01", "posted", [["6001", 0, 100], ["1001", 100, 0]]);
    voucher(db, "2026-02-01", "posted", [["6001", 0, 40], ["1001", 40, 0]]);
    const report = createFlowStatement(db, 1, "income", { year: 2026, periodNo: 2 });
    assert.equal(report.data.first.revenue, "40.00");
    assert.equal(report.data.second.revenue, "100.00");
  } finally { db.close(); }
});

test("period settings treat either report type as a use of the period", () => {
  for (const kind of ["income", "cashflow"]) {
    const db = setup("SBE_2011");
    try {
      db.prepare("INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date) VALUES (2099,1,'2099-01-01','2099-01-31')").run();
      createFlowStatement(db, 1, kind, { year: 2099, periodNo: 1 });
      assert.equal(getBooksetSettings(db).periods.items.find((item) => item.year === 2099).used, true);
      assert.match(updateFiscalPeriod(db, { year: 2099, periodNo: 1, startDate: "2099-01-02", endDate: "2099-01-31" }).message, /已有报表/);
    } finally { db.close(); }
  }
});

for (const standard of ["SBE_2011", "ASBE_2006"]) for (const kind of ["income", "cashflow"]) {
  test(`${standard} ${kind}: saved drafts, final lock, and reopening`, () => {
    const db = setup(standard);
    try {
      const period = { year: 2026, periodNo: 1 };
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
