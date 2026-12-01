const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { ensureBooksetSettingsSchema, getBooksetSettings, updateFiscalPeriod } = require("../dist/electron/main/booksetSettings.js");
const { ensureVoucherSchema } = require("../dist/electron/main/vouchers.js");
const { loadStandardSubjects } = require("../dist/electron/main/accountingSubjects.js");
const { createBalanceSheet, getBalanceSheet, reopenBalanceSheet, saveBalanceSheet } = require("../dist/electron/main/balanceSheetReports.js");
const { balanceSheetTemplates } = require("../dist/electron/common/balanceSheet.js");

function setup(standard) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  db.prepare("INSERT INTO bookset_meta VALUES ('accounting_standard_code', ?), ('enable_fiscal_year', '2026'), ('enable_fiscal_period_no', '1')").run(standard);
  ensureBooksetSettingsSchema(db);
  ensureVoucherSchema(db, loadStandardSubjects(standard));
  db.prepare(`INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date) VALUES
    (2026,1,'2026-01-01','2026-01-31'), (2026,2,'2026-02-01','2026-12-31'),
    (2027,1,'2027-01-01','2027-01-31')`).run();
  const insert = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,'','')");
  for (const [status, amount, no] of [["posted", 20.25, 1], ["draft", 100, 2]]) {
    insert.run("2026-01-03", no, status, amount, JSON.stringify({
      lines: [{ lineNo: 1, summary: "测试", accountCode: "1001", detail: "", debit: amount, credit: 0 }]
    }));
  }
  return db;
}

function complete(report) {
  for (const column of [report.data.current, report.data.prior]) {
    for (const id of Object.keys(column)) if (!column[id]) column[id] = "0.00";
  }
  return report;
}

for (const standard of ["SBE_2011", "ASBE_2006"]) {
  test(`${standard}: custom number persists through finalization and confirmed reopening`, () => {
    const db = setup(standard);
    try {
      const period = { year: 2026, periodNo: 1 };
      assert.equal(getBalanceSheet(db, 9, period), null);
      const draft = createBalanceSheet(db, 9, period);
      assert.equal(draft.data.number, balanceSheetTemplates[standard].title);
      assert.equal(draft.data.current.cash, "20.25");
      assert.equal(draft.data.prior.cash, "0.00");
      assert.ok(draft.manual.includes("accountsReceivable"));
      assert.throws(() => saveBalanceSheet(db, draft, true), /请填写有效金额/);
      const updated = saveBalanceSheet(db, { ...draft, data: { ...draft.data, number: "自定义 001", current: { ...draft.data.current, cash: "25.50" } } }, false);
      assert.equal(getBalanceSheet(db, 9, period).data.current.cash, "25.50");
      assert.equal(getBalanceSheet(db, 9, period).data.number, "自定义 001");
      assert.throws(() => saveBalanceSheet(db, draft, false), /已被修改/);
      const final = saveBalanceSheet(db, complete(updated), true);
      assert.equal(final.status, "final");
      assert.throws(() => saveBalanceSheet(db, final, false), /已入库/);
      assert.throws(() => createBalanceSheet(db, 9, period), /已存在/);
      assert.throws(() => reopenBalanceSheet(db, updated), /已被修改/);
      const reopened = reopenBalanceSheet(db, final);
      assert.equal(reopened.status, "draft");
      assert.equal(reopened.revision, final.revision + 1);
      assert.deepEqual(reopened.data, final.data);
      assert.equal(getBalanceSheet(db, 9, period).status, "draft");
      assert.throws(() => saveBalanceSheet(db, updated, false), /已被修改/);
      assert.throws(() => reopenBalanceSheet(db, reopened), /未入库/);
      const edited = saveBalanceSheet(db, { ...reopened, data: { ...reopened.data, number: "重新编制" } }, true);
      assert.equal(getBalanceSheet(db, 9, period).data.number, "重新编制");
      assert.equal(edited.status, "final");
    } finally { db.close(); }
  });
}

test("legacy statements without a number retain their standard's default and accept edits", () => {
  for (const standard of ["SBE_2011", "ASBE_2006"]) {
    const db = setup(standard);
    try {
      const period = { year: 2026, periodNo: 1 };
      const final = saveBalanceSheet(db, complete(createBalanceSheet(db, 1, period)), true);
      const legacy = { ...final.data };
      delete legacy.number;
      db.prepare("UPDATE balance_sheet_reports SET data_json=? WHERE fiscal_year=? AND period_no=?")
        .run(JSON.stringify(legacy), period.year, period.periodNo);
      const loaded = getBalanceSheet(db, 1, period);
      assert.equal(loaded.data.number, balanceSheetTemplates[standard].title);
      const reopened = reopenBalanceSheet(db, loaded);
      const saved = saveBalanceSheet(db, { ...reopened, data: { ...reopened.data, number: "" } }, false);
      assert.equal(getBalanceSheet(db, 1, period).data.number, "");
      assert.equal(saved.data.current.cash, final.data.current.cash);
    } finally { db.close(); }
  }
});

test("comparative amount requires the last prior-year period's final statement", () => {
  const db = setup("SBE_2011");
  try {
    const first = complete(createBalanceSheet(db, 1, { year: 2026, periodNo: 1 }));
    saveBalanceSheet(db, first, true);
    const next = createBalanceSheet(db, 1, { year: 2027, periodNo: 1 });
    assert.equal(next.data.prior.cash, "");
    const last = complete(createBalanceSheet(db, 1, { year: 2026, periodNo: 2 }));
    last.data.current.cash = "35.25";
    saveBalanceSheet(db, last, true);
    db.prepare("DELETE FROM balance_sheet_reports WHERE fiscal_year = 2027").run();
    const comparison = createBalanceSheet(db, 1, { year: 2027, periodNo: 1 });
    assert.equal(comparison.data.prior.cash, "35.25");
    assert.equal(comparison.data.current.cash, "20.25");
  } finally { db.close(); }
});

test("a report prevents its period from being modified or treated as unused", () => {
  const db = setup("SBE_2011");
  try {
    db.prepare("INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date) VALUES (2099,1,'2099-01-01','2099-01-31')").run();
    createBalanceSheet(db, 1, { year: 2099, periodNo: 1 });
    const period = getBooksetSettings(db).periods.items.find((item) => item.year === 2099 && item.periodNo === 1);
    assert.equal(period.used, true);
    assert.match(updateFiscalPeriod(db, { year: 2099, periodNo: 1, startDate: "2099-01-02", endDate: "2099-01-31" }).message, /已有资产负债表/);
  } finally { db.close(); }
});

test("finalization rejects totals that exceed the safe amount range", () => {
  const db = setup("SBE_2011");
  try {
    const report = complete(createBalanceSheet(db, 1, { year: 2026, periodNo: 1 }));
    report.data.current.cash = "90071992547409.91";
    report.data.current.shortInvestment = "0.01";
    assert.throws(() => saveBalanceSheet(db, report, true), /超出计算范围/);
    assert.equal(getBalanceSheet(db, 1, { year: 2026, periodNo: 1 }).status, "draft");
  } finally { db.close(); }
});
