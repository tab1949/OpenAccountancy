const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { ensureBooksetSettingsSchema, getBooksetSettings, updateFiscalPeriod } = require("../dist/electron/main/booksetSettings.js");
const { ensureVoucherSchema } = require("../dist/electron/main/vouchers.js");
const { loadStandardSubjects } = require("../dist/electron/main/accountingSubjects.js");
const { saveChartAccount } = require("../dist/electron/main/chartAccounts.js");
const { createBalanceSheet, getBalanceSheet, reopenBalanceSheet, saveBalanceSheet } = require("../dist/electron/main/balanceSheetReports.js");
const { balanceSheetFormulaOverrides, balanceSheetTemplates, formatBalanceSheetAmount, parseBalanceSheetAmount,
  recalculateBalanceSheet } = require("../dist/electron/common/balanceSheet.js");
const { queryReports, finalizeReport } = require("../dist/electron/main/reportQuery.js");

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

function complete(report, preserveRetainedEarnings = false) {
  for (const key of ["current", "prior"]) {
    const column = report.data[key];
    for (const id of Object.keys(column)) if (!column[id]) column[id] = "0.00";
    const recalculated = recalculateBalanceSheet(report.standard, column, balanceSheetFormulaOverrides(report, key));
    Object.assign(column, recalculated);
    const assets = parseBalanceSheetAmount(column.assetsTotal);
    const liabilities = parseBalanceSheetAmount(column.liabilitiesAndEquity);
    const difference = assets - liabilities;
    const balancingId = preserveRetainedEarnings ? "cash" : "retainedEarnings";
    const sign = preserveRetainedEarnings ? -1 : 1;
    column[balancingId] = formatBalanceSheetAmount(parseBalanceSheetAmount(column[balancingId]) + sign * difference);
    Object.assign(column, recalculateBalanceSheet(report.standard, column, balanceSheetFormulaOverrides(report, key)));
  }

  return report;
}

test("query finalization validates and finalizes a saved balance sheet", () => {
  const db = setup("ASBE_2006");
  try {
    const period = { year: 2026, periodNo: 1 };
    const range = { from: period, to: period };
    const draft = createBalanceSheet(db, 1, period);
    const row = queryReports(db, 1, range)[0];
    assert.throws(() => finalizeReport(db, row), /有效金额|不平衡/);
    saveBalanceSheet(db, complete(draft), false);
    assert.throws(() => finalizeReport(db, row), /已被修改/);
    const final = finalizeReport(db, queryReports(db, 1, range)[0]);
    assert.equal(final.status, "final");
    assert.equal(getBalanceSheet(db, 1, period).status, "final");
  } finally { db.close(); }
});

test("recompiled balance sheet commits atomically and rejects stale or invalid edits", () => {
  const db = setup("ASBE_2006");
  try {
    const period = { year: 2026, periodNo: 1 };
    const final = saveBalanceSheet(db, complete(createBalanceSheet(db, 1, period)), true);
    const edited = { ...final, status: "draft", data: { ...final.data, number: "修改" } };
    assert.throws(() => saveBalanceSheet(db, { ...edited, revision: final.revision - 1 }, false, true), /已被修改/);
    assert.throws(() => saveBalanceSheet(db, { ...edited, data: { ...edited.data, number: "x".repeat(101) } }, true, true), /编号/);
    assert.deepEqual(getBalanceSheet(db, 1, period), final);
    const saved = saveBalanceSheet(db, edited, false, true);
    assert.equal(saved.status, "draft");
    assert.equal(saved.data.number, "修改");
    assert.throws(() => saveBalanceSheet(db, edited, false, true), /状态已改变/);
    const finalized = saveBalanceSheet(db, saved, true);
    const refinalized = saveBalanceSheet(db, { ...finalized, data: { ...finalized.data, number: "重新入库" } }, true, true);
    assert.equal(refinalized.status, "final");
    assert.equal(getBalanceSheet(db, 1, period).data.number, "重新入库");
  } finally { db.close(); }
});

test("unbalanced balance sheets cannot be saved as draft or final", () => {
  const db = setup("ASBE_2006");
  try {
    const period = { year: 2026, periodNo: 1 };
    const draft = complete(createBalanceSheet(db, 1, period));
    draft.data.current.cash = "123.45";
    assert.throws(() => saveBalanceSheet(db, draft, false), /不平衡.*资产总计/);
    assert.throws(() => saveBalanceSheet(db, draft, true), /不平衡.*资产总计/);
    assert.equal(getBalanceSheet(db, 1, period).revision, draft.revision);
  } finally { db.close(); }
});

for (const standard of ["SBE_2011", "ASBE_2006"]) {
  test(`${standard}: retained earnings use posted current year profit and preserve existing reports`, () => {
    const db = setup(standard);
    try {
      const [profit, distribution] = standard === "SBE_2011" ? ["3103", "3104"] : ["4103", "4104"];
      const add = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,'','')");
      for (const [date, no, status, code, debit, credit] of [
        ["2026-01-05", 3, "posted", profit, 0, 50],
        ["2026-01-06", 4, "posted", profit, 12.75, 0],
        ["2026-01-07", 5, "posted", distribution, 0, 100],
        ["2026-01-08", 6, "draft", profit, 0, 20],
        ["2026-02-01", 7, "posted", profit, 0, 30]
      ]) add.run(date, no, status, debit || credit, JSON.stringify({
        lines: [{ lineNo: 1, summary: "测试", accountCode: code, detail: "", debit, credit }]
      }));
      const period = { year: 2026, periodNo: 1 };
      const draft = createBalanceSheet(db, 1, period);
      assert.equal(draft.data.current.retainedEarnings, "37.25");
      assert.ok(!draft.manual.includes("retainedEarnings"));

      draft.data.current.retainedEarnings = "";
      db.prepare("UPDATE balance_sheet_reports SET data_json=?, manual_json=? WHERE fiscal_year=2026 AND period_no=1")
        .run(JSON.stringify(draft.data), JSON.stringify({ current: [...draft.manual, "retainedEarnings"], prior: draft.priorManual }));
      const filled = getBalanceSheet(db, 1, period);
      assert.equal(filled.data.current.retainedEarnings, "37.25");
      assert.ok(!filled.manual.includes("retainedEarnings"));
      assert.equal(filled.revision, draft.revision + 1);
      assert.equal(getBalanceSheet(db, 1, period).revision, filled.revision);

      filled.data.current.retainedEarnings = "19.00";
      db.prepare("UPDATE balance_sheet_reports SET data_json=?, manual_json=? WHERE fiscal_year=2026 AND period_no=1")
        .run(JSON.stringify(filled.data), JSON.stringify({ current: [...filled.manual, "retainedEarnings"], prior: filled.priorManual }));
      const preserved = getBalanceSheet(db, 1, period);
      assert.equal(preserved.data.current.retainedEarnings, "19.00");
      assert.ok(preserved.manual.includes("retainedEarnings"));
      const final = saveBalanceSheet(db, complete(preserved, true), true);
      assert.equal(final.data.current.retainedEarnings, "19.00");
      assert.equal(getBalanceSheet(db, 1, period).data.current.retainedEarnings, "19.00");
      const next = createBalanceSheet(db, 1, { year: 2026, periodNo: 2 });
      assert.equal(next.data.current.retainedEarnings, "67.25");
    } finally { db.close(); }
  });

  test(`${standard}: fills the requested accounts and keeps work in progress manual`, () => {
    const db = setup(standard);
    try {
      const add = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,'','')");
      const capital = standard === "SBE_2011" ? "3001" : "4001";
      for (const [no, code, debit, credit] of [[3, "1122", 50, 0], [4, "2203", 0, 60], [5, capital, 0, 70],
        [6, "1403", 10, 0], [7, "1405", 20, 0], [8, "1411", 3, 0]]) {
        add.run("2026-01-05", no, "posted", debit || credit, JSON.stringify({
          lines: [{ lineNo: 1, summary: "测试", accountCode: code, detail: "", debit, credit }]
        }));
      }
      const period = { year: 2026, periodNo: 1 };
      const report = createBalanceSheet(db, 1, period);
      assert.equal(report.data.current.accountsReceivable, "50.00");
      assert.equal(report.data.current.advances, "60.00");
      assert.equal(report.data.current.capital, "70.00");
      for (const id of ["accountsReceivable", "advances", "capital"]) assert.ok(!report.manual.includes(id));
      if (standard === "SBE_2011") {
        assert.ok(report.manual.includes("workInProgress"));
        assert.equal(report.data.current.inventory, "");
        report.data.current.workInProgress = "5.25";
        const saved = saveBalanceSheet(db, report, false);
        assert.equal(saved.data.current.inventory, "38.25");
        assert.equal(getBalanceSheet(db, 1, period).data.current.inventory, "38.25");
      } else {
        assert.ok(report.manual.includes("inventory"));
        assert.equal(report.data.current.inventory, "");
      }
    } finally { db.close(); }
  });

  test(`${standard}: balance sheet creation and save record the latest save time`, () => {
    const db = setup(standard);
    try {
      const period = { year: 2026, periodNo: 1 };
      const report = createBalanceSheet(db, 1, period);
      let row = queryReports(db, 1, { from: period, to: period })[0];
      assert.ok(!Number.isNaN(Date.parse(row.savedAt)));
      db.prepare("UPDATE balance_sheet_reports SET saved_at='2000-01-01T00:00:00.000Z'").run();
      saveBalanceSheet(db, report, false);
      row = queryReports(db, 1, { from: period, to: period })[0];
      assert.ok(Date.parse(row.savedAt) > Date.parse("2000-01-01T00:00:00.000Z"));
    } finally { db.close(); }
  });

  test(`${standard}: old drafts fill blank payable and prepayment values without replacing manual entries`, () => {
    const db = setup(standard);
    try {
      const insert = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,'','')");
      for (const [no, code, debit, credit] of [[3, "1123", 25, 0], [4, "2202", 0, 70]]) {
        insert.run("2026-01-05", no, "posted", debit || credit, JSON.stringify({
          lines: [{ lineNo: 1, summary: "测试", accountCode: code, detail: "", debit, credit }]
        }));
      }
      const period = { year: 2026, periodNo: 1 };
      const draft = createBalanceSheet(db, 1, period);
      draft.data.current.prepayments = "";
      draft.data.current.accountsPayable = "";
      draft.data.current.accountsReceivable = "19.00";
      db.prepare("UPDATE balance_sheet_reports SET data_json=?, manual_json=? WHERE fiscal_year=2026 AND period_no=1")
        .run(JSON.stringify(draft.data), JSON.stringify([...draft.manual, "prepayments", "accountsPayable"]));
      const loaded = getBalanceSheet(db, 1, period);
      assert.equal(loaded.data.current.prepayments, "25.00");
      assert.equal(loaded.data.current.accountsPayable, "70.00");
      assert.equal(loaded.data.current.accountsReceivable, "19.00");
      assert.ok(!loaded.manual.includes("prepayments"));
      assert.ok(!loaded.manual.includes("accountsPayable"));
      assert.equal(loaded.revision, draft.revision + 1);
      assert.throws(() => saveBalanceSheet(db, draft, false), /已被修改/);
      assert.deepEqual(getBalanceSheet(db, 1, period), loaded);
      const stored = JSON.parse(db.prepare("SELECT data_json FROM balance_sheet_reports WHERE fiscal_year=2026 AND period_no=1").get().data_json);
      assert.equal(stored.current.accountsPayable, "70.00");

      const next = createBalanceSheet(db, 1, { year: 2026, periodNo: 2 });
      next.data.current.prepayments = "123.00";
      next.data.current.accountsPayable = "";
      db.prepare("UPDATE balance_sheet_reports SET data_json=?, manual_json=? WHERE fiscal_year=2026 AND period_no=2")
        .run(JSON.stringify(next.data), JSON.stringify({ current: [...next.manual, "prepayments", "accountsPayable"], prior: next.priorManual }));
      const preserved = getBalanceSheet(db, 1, { year: 2026, periodNo: 2 });
      assert.equal(preserved.data.current.prepayments, "123.00");
      assert.equal(preserved.data.current.accountsPayable, "70.00");
      assert.ok(preserved.manual.includes("prepayments"));
      assert.ok(!preserved.manual.includes("accountsPayable"));
    } finally { db.close(); }
  });

  test(`${standard}: payable and prepayment use separate closing directions of detailed accounts`, () => {
    const db = setup(standard);
    try {
      db.prepare("INSERT INTO bookset_settings VALUES (?, ?)").run("accountStructure", JSON.stringify({ levels: 3, codeLengths: [4, 2, 2] }));
      for (const [parentCode, code, category, direction] of [
        ["1123", "112301", "资产", "借"], ["112301", "11230101", "资产", "借"],
        ["1123", "112302", "资产", "借"], ["2202", "220201", "负债", "贷"],
        ["2202", "220202", "负债", "贷"]
      ]) assert.equal(saveChartAccount(db, { parentCode, code, name: code, category, direction }).ok, true);
      const insert = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,'','')");
      const add = (date, no, root, code, debit, credit, status = "posted", detail = "供应商") =>
        insert.run(date, no, status, debit || credit, JSON.stringify({ lines: [{
          lineNo: 1, summary: "测试", accountCode: root, detail, detailAccountCode: code, debit, credit
        }] }));
      add("2026-01-03", 3, "1123", "11230101", 40, 0);
      add("2026-01-04", 4, "1123", "112302", 0, 25);
      add("2026-01-05", 5, "2202", "220201", 20, 0);
      add("2026-01-06", 6, "2202", "220202", 0, 30);
      add("2026-01-07", 7, "2202", "2202", 0, 7, "posted", "");
      add("2026-01-08", 8, "1123", "11230101", 900, 0, "draft");
      add("2026-01-09", 9, "1001", undefined, 1, 0, "posted", "历史明细");
      add("2026-02-01", 1, "1123", "11230101", 0, 50);
      const first = createBalanceSheet(db, 1, { year: 2026, periodNo: 1 });
      assert.equal(first.data.current.prepayments, "60.00");
      assert.equal(first.data.current.accountsPayable, "62.00");
      assert.ok(!first.manual.includes("prepayments"));
      assert.ok(!first.manual.includes("accountsPayable"));
      const second = createBalanceSheet(db, 1, { year: 2026, periodNo: 2 });
      assert.equal(second.data.current.prepayments, "20.00");
      assert.equal(second.data.current.accountsPayable, "72.00");
      const saved = saveBalanceSheet(db, complete(second), false);
      assert.equal(saved.data.current.currentLiabilities, "72.00");
      assert.equal(getBalanceSheet(db, 1, { year: 2026, periodNo: 2 }).data.current.accountsPayable, "72.00");
    } finally { db.close(); }
  });

  test(`${standard}: custom number persists through finalization and confirmed reopening`, () => {
    const db = setup(standard);
    try {
      const period = { year: 2026, periodNo: 1 };
      assert.equal(getBalanceSheet(db, 9, period), null);
      const draft = createBalanceSheet(db, 9, period);
      assert.equal(draft.data.number, balanceSheetTemplates[standard].title);
      assert.equal(draft.data.current.cash, "20.25");
      assert.equal(draft.data.current.prepayments, "0.00");
      assert.equal(draft.data.current.accountsPayable, "0.00");
      assert.equal(draft.data.prior.cash, "0.00");
      assert.ok(draft.manual.includes("otherCurrentAssets"));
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

test("legacy manually entered inventory remains editable and is not overwritten in either column", () => {
  const db = setup("SBE_2011");
  try {
    const period = { year: 2026, periodNo: 1 };
    const draft = complete(createBalanceSheet(db, 1, period));
    draft.data.current.inventory = "123.00";
    draft.data.prior.inventory = "88.00";
    db.prepare("UPDATE balance_sheet_reports SET data_json=?, manual_json=? WHERE fiscal_year=2026 AND period_no=1")
      .run(JSON.stringify(draft.data), JSON.stringify({ current: [...draft.manual, "inventory"], prior: ["inventory", "workInProgress"] }));
    const loaded = getBalanceSheet(db, 1, period);
    assert.equal(loaded.data.current.inventory, "123.00");
    assert.equal(loaded.data.prior.inventory, "88.00");
    assert.ok(loaded.manual.includes("inventory"));
    const final = saveBalanceSheet(db, complete(loaded), true);
    assert.equal(final.data.current.inventory, "123.00");
    assert.equal(final.data.prior.inventory, "88.00");
    assert.equal(final.data.current.currentAssets, "143.25");
    assert.equal(final.data.prior.currentAssets, "88.00");
    const reopened = reopenBalanceSheet(db, final);
    assert.equal(reopened.data.current.inventory, "123.00");
    assert.equal(reopened.data.prior.inventory, "88.00");
  } finally { db.close(); }
});

test("legacy blank draft fields are filled while existing amounts and manual work in progress are retained", () => {
  const db = setup("SBE_2011");
  try {
    const add = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,'','')");
    for (const [no, code, debit, credit] of [[3, "1122", 30, 0], [4, "2203", 0, 7], [5, "3001", 0, 9],
      [6, "1403", 10, 0], [7, "1405", 20, 0], [8, "1411", 3, 0]]) {
      add.run("2026-01-05", no, "posted", debit || credit, JSON.stringify({
        lines: [{ lineNo: 1, summary: "测试", accountCode: code, detail: "", debit, credit }]
      }));
    }
    const period = { year: 2026, periodNo: 1 };
    const draft = createBalanceSheet(db, 1, period);
    Object.assign(draft.data.current, { accountsReceivable: "99.00", advances: "", capital: "",
      rawMaterials: "", finishedGoods: "", turnoverMaterials: "", workInProgress: "5.00", inventory: "" });
    const manual = [...draft.manual, "accountsReceivable", "advances", "capital",
      "rawMaterials", "finishedGoods", "turnoverMaterials", "inventory"];
    db.prepare("UPDATE balance_sheet_reports SET data_json=?, manual_json=? WHERE fiscal_year=2026 AND period_no=1")
      .run(JSON.stringify(draft.data), JSON.stringify({ current: manual, prior: draft.priorManual }));
    const loaded = getBalanceSheet(db, 1, period);
    assert.equal(loaded.data.current.accountsReceivable, "99.00");
    assert.ok(loaded.manual.includes("accountsReceivable"));
    assert.equal(loaded.data.current.advances, "7.00");
    assert.equal(loaded.data.current.capital, "9.00");
    assert.equal(loaded.data.current.inventory, "38.00");
    assert.ok(!loaded.manual.includes("inventory"));
    assert.ok(loaded.manual.includes("workInProgress"));
    assert.equal(getBalanceSheet(db, 1, period).data.current.inventory, "38.00");
  } finally { db.close(); }
});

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

test("unmapped legacy payable details must be resolved rather than silently classified as a total", () => {
  const db = setup("ASBE_2006");
  try {
    db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,'','')")
      .run("2026-01-05", 3, "posted", 8, JSON.stringify({
        lines: [{ lineNo: 1, summary: "测试", accountCode: "2202", detail: "未映射供应商", debit: 0, credit: 8 }]
      }));
    assert.throws(() => createBalanceSheet(db, 1, { year: 2026, periodNo: 1 }), /缺少有效科目编码/);
    assert.equal(getBalanceSheet(db, 1, { year: 2026, periodNo: 1 }), null);
  } finally { db.close(); }
});

test("filling root-only fields in an old draft does not require unrelated payable detail mappings", () => {
  const db = setup("ASBE_2006");
  try {
    const period = { year: 2026, periodNo: 1 };
    const draft = createBalanceSheet(db, 1, period);
    draft.data.current.accountsReceivable = "";
    db.prepare("UPDATE balance_sheet_reports SET data_json=?, manual_json=? WHERE fiscal_year=2026 AND period_no=1")
      .run(JSON.stringify(draft.data), JSON.stringify({ current: [...draft.manual, "accountsReceivable"], prior: draft.priorManual }));
    db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,'','')")
      .run("2026-01-05", 3, "posted", 8, JSON.stringify({
        lines: [{ lineNo: 1, summary: "测试", accountCode: "2202", detail: "未映射供应商", debit: 0, credit: 8 }]
      }));
    const loaded = getBalanceSheet(db, 1, period);
    assert.equal(loaded.data.current.accountsReceivable, "0.00");
    assert.ok(!loaded.manual.includes("accountsReceivable"));
  } finally { db.close(); }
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
    saveBalanceSheet(db, complete(last), true);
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

test("both balance sheet columns recalculate and persist totals instead of accepting overrides", () => {
  const db = setup("SBE_2011");
  try {
    const period = { year: 2026, periodNo: 1 };
    const report = complete(createBalanceSheet(db, 1, period));
    Object.assign(report.data.current, { cash: "10.00", fixedCost: "20.00", depreciation: "5.00",
      fixedNet: "999.00", assetsTotal: "999.00" });
    Object.assign(report.data.prior, { cash: "3.00", fixedCost: "8.00", depreciation: "2.00",
      fixedNet: "999.00", assetsTotal: "999.00" });
    const saved = saveBalanceSheet(db, complete(report), true);
    assert.equal(saved.data.current.fixedNet, "15.00");
    assert.equal(saved.data.current.assetsTotal, "25.00");
    assert.equal(saved.data.prior.assetsTotal, "9.00");
    assert.equal(getBalanceSheet(db, 1, period).data.current.assetsTotal, "25.00");
  } finally { db.close(); }
});

test("legacy draft totals are recalculated without changing previously finalized statements", () => {
  const db = setup("SBE_2011");
  try {
    const period = { year: 2026, periodNo: 1 };
    const report = complete(createBalanceSheet(db, 1, period));
    report.data.current.assetsTotal = "999.00";
    db.prepare("UPDATE balance_sheet_reports SET data_json=? WHERE fiscal_year=2026 AND period_no=1")
      .run(JSON.stringify(report.data));
    assert.equal(getBalanceSheet(db, 1, period).data.current.assetsTotal, "20.25");
    db.prepare("UPDATE balance_sheet_reports SET status='final' WHERE fiscal_year=2026 AND period_no=1").run();
    const legacy = getBalanceSheet(db, 1, period);
    assert.equal(legacy.data.current.assetsTotal, "999.00");
    assert.equal(reopenBalanceSheet(db, legacy).data.current.assetsTotal, "20.25");
  } finally { db.close(); }
});

test("manual prior-year amounts remain editable after saving, while sourced prior amounts are marked automatic", () => {
  const db = setup("SBE_2011");
  try {
    const period = { year: 2027, periodNo: 1 };
    const report = createBalanceSheet(db, 1, period);
    assert.ok(report.priorManual.includes("cash"));
    report.data.prior.cash = "15.00";
    saveBalanceSheet(db, complete(report), false);
    const reloaded = getBalanceSheet(db, 1, period);
    assert.equal(reloaded.data.prior.cash, "15.00");
    assert.ok(reloaded.priorManual.includes("cash"));

    const priorPeriod = { year: 2026, periodNo: 2 };
    const previous = complete(createBalanceSheet(db, 1, priorPeriod));
    saveBalanceSheet(db, previous, true);
    assert.ok(getBalanceSheet(db, 1, period).priorManual.includes("cash"));
    assert.deepEqual(getBalanceSheet(db, 1, priorPeriod).priorManual, []);
  } finally { db.close(); }
});

test("legacy prior-year provenance preserves values that differ from the available automatic source", () => {
  const db = setup("SBE_2011");
  try {
    const period = { year: 2026, periodNo: 1 };
    const report = createBalanceSheet(db, 1, period);
    report.data.prior.cash = "5.00";
    db.prepare("UPDATE balance_sheet_reports SET data_json=?, manual_json=? WHERE fiscal_year=2026 AND period_no=1")
      .run(JSON.stringify(report.data), JSON.stringify(report.manual));
    const loaded = getBalanceSheet(db, 1, period);
    assert.ok(loaded.priorManual.includes("cash"));
    assert.ok(!loaded.priorManual.includes("shortInvestment"));
    saveBalanceSheet(db, complete(loaded), false);
    assert.ok(getBalanceSheet(db, 1, period).priorManual.includes("cash"));
  } finally { db.close(); }
});
