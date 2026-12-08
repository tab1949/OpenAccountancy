const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, Outlet, Route, Routes } = require("react-router-dom");
const { ensureVoucherSchema } = require("../dist/electron/main/vouchers.js");
const { loadStandardSubjects } = require("../dist/electron/main/accountingSubjects.js");
const { ensureBooksetSettingsSchema } = require("../dist/electron/main/booksetSettings.js");
const { saveChartAccount } = require("../dist/electron/main/chartAccounts.js");
const { queryAdvanceReceipts, queryLedger, queryPrepayments } = require("../dist/electron/main/ledgers.js");

for (const standard of ["ASBE_2006", "SBE_2011"]) {
  test(`prepayments use posted detail movements and period balances (${standard})`, () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      db.prepare("INSERT INTO bookset_meta VALUES ('accounting_standard_code', ?), ('enable_fiscal_year', '2026'), ('enable_fiscal_period_no', '1')").run(standard);
      ensureBooksetSettingsSchema(db);
      db.prepare("INSERT INTO bookset_settings VALUES (?, ?)").run("accountStructure", JSON.stringify({ levels: 3, codeLengths: [4, 2, 2] }));
      ensureVoucherSchema(db, loadStandardSubjects(standard));
      db.exec("INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date) VALUES (2026,1,'2026-01-01','2026-01-31'),(2026,2,'2026-02-01','2026-02-28'),(2026,3,'2026-03-01','2026-03-31'),(2027,1,'2027-01-01','2027-01-31')");
      for (const [parentCode, code, name] of [
        ["1123", "112301", "供应商组"], ["112301", "11230101", "甲单位"],
        ["1123", "112302", "乙单位"], ["1123", "112303", "无本期发生"]
      ]) assert.equal(saveChartAccount(db, { parentCode, code, name, category: "资产", direction: "借" }).ok, true);
      for (const [parentCode, code, name] of [
        ["2203", "220301", "客户组"], ["220301", "22030101", "甲客户"],
        ["2203", "220302", "乙客户"], ["2203", "220303", "无本期发生客户"]
      ]) assert.equal(saveChartAccount(db, { parentCode, code, name, category: "负债", direction: "贷" }).ok, true);
      const insert = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,'','')");
      const add = (date, no, code, debit, credit, status = "posted", root = "1123") => insert.run(date, no, status, debit || credit,
        JSON.stringify({ lines: [{ lineNo: 1, summary: "测试", accountCode: root, detail: "单位", detailAccountCode: code, debit, credit }] }));
      add("2026-01-01", 1, "11230101", 0, 10);
      add("2026-01-02", 2, "112303", 50, 0);
      add("2026-02-01", 1, "11230101", 15, 0);
      add("2026-02-02", 2, "112302", 1.01, 0);
      add("2026-02-03", 3, "11230101", 100, 0, "draft");
      add("2026-03-01", 1, "11230101", 0, 5);
      add("2027-01-01", 1, "112302", 0, 2);
      add("2026-01-03", 3, "22030101", 0, 10, "posted", "2203");
      add("2026-01-04", 4, "220303", 0, 50, "posted", "2203");
      add("2026-02-04", 4, "22030101", 15, 0, "posted", "2203");
      add("2026-02-05", 5, "220302", 0, 1.01, "posted", "2203");
      add("2026-02-06", 6, "22030101", 0, 100, "draft", "2203");
      add("2026-03-02", 2, "22030101", 0, 5, "posted", "2203");
      add("2027-01-02", 2, "220302", 2, 0, "posted", "2203");
      const from = { year: 2026, periodNo: 2 }, to = { year: 2027, periodNo: 1 };
      const result = queryPrepayments(db, from, to);
      assert.deepEqual(result.periods, [from, { year: 2026, periodNo: 3 }, to]);
      assert.deepEqual(result.rows.map((row) => [row.code, row.name]), [["11230101", "甲单位"], ["112302", "乙单位"]]);
      assert.deepEqual(result.rows[0].balances, [
        { openingBalance: 10, openingDirection: "贷", debit: 15, credit: 0, closingBalance: 5, direction: "借" },
        { openingBalance: 5, openingDirection: "借", debit: 0, credit: 5, closingBalance: 0, direction: "平" },
        { openingBalance: 0, openingDirection: "平", debit: 0, credit: 0, closingBalance: 0, direction: "平" }
      ]);
      assert.deepEqual(result.rows[1].balances[2], { openingBalance: 1.01, openingDirection: "借", debit: 0, credit: 2, closingBalance: 0.99, direction: "贷" });
      const ledger = queryLedger(db, { kind: "subsidiary", accountCode: result.rows[0].code, from, to });
      assert.deepEqual(ledger.rows.filter((row) => row.kind === "entry").map((row) => [row.date, row.debit, row.credit]),
        [["2026-02-01", 15, 0], ["2026-03-01", 0, 5]]);
      assert.deepEqual([ledger.rows[0].direction, ledger.rows[0].balance], ["贷", 10]);
      const advances = queryAdvanceReceipts(db, from, to);
      assert.deepEqual(advances.periods, result.periods);
      assert.deepEqual(advances.rows.map((row) => [row.code, row.name]), [["22030101", "甲客户"], ["220302", "乙客户"]]);
      assert.deepEqual(advances.rows[0].balances, [
        { openingBalance: 10, openingDirection: "贷", debit: 15, credit: 0, closingBalance: 5, direction: "借" },
        { openingBalance: 5, openingDirection: "借", debit: 0, credit: 5, closingBalance: 0, direction: "平" },
        { openingBalance: 0, openingDirection: "平", debit: 0, credit: 0, closingBalance: 0, direction: "平" }
      ]);
      assert.deepEqual(advances.rows[1].balances[2], { openingBalance: 1.01, openingDirection: "贷", debit: 2, credit: 0, closingBalance: 0.99, direction: "借" });
      const advanceLedger = queryLedger(db, { kind: "subsidiary", accountCode: advances.rows[0].code, from, to });
      assert.deepEqual(advanceLedger.rows.filter((row) => row.kind === "entry").map((row) => [row.date, row.debit, row.credit]),
        [["2026-02-04", 15, 0], ["2026-03-02", 0, 5]]);
      assert.deepEqual(queryPrepayments(db, { year: 2026, periodNo: 3 }, { year: 2026, periodNo: 3 }).rows.map((row) => row.code), ["11230101"]);
      db.exec("INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date) VALUES (2025,12,'2025-12-01','2025-12-31'),(2027,2,'2027-02-01','2027-02-28')");
      assert.deepEqual(queryPrepayments(db, { year: 2027, periodNo: 2 }, { year: 2027, periodNo: 2 }).rows, []);
      assert.deepEqual(queryAdvanceReceipts(db, { year: 2027, periodNo: 2 }, { year: 2027, periodNo: 2 }).rows, []);
      assert.throws(() => queryAdvanceReceipts(db, { year: 2025, periodNo: 12 }, to), /不能早于账套启用期间/);
      assert.throws(() => queryAdvanceReceipts(db, to, from), /有效的起止会计期间/);
      assert.throws(() => queryPrepayments(db, { year: 2025, periodNo: 12 }, to), /不能早于账套启用期间/);
      assert.throws(() => queryPrepayments(db, to, from), /有效的起止会计期间/);
      assert.throws(() => queryPrepayments(db, from, { year: 2028, periodNo: 1 }), /有效的起止会计期间/);
    } finally { db.close(); }
  });
}

test("contact balance pages offer period selection and detail ledgers", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });
  try {
    const { ContactBalanceTable, ContactBalanceLedgerDialog } = await server.ssrLoadModule("/pages/workspace/PrepaymentPage.tsx");
    await server.ssrLoadModule("/i18n/index.ts");
    const { RoutedModulePage } = await server.ssrLoadModule("/pages/workspace/RoutedModulePage.tsx");
    const { CurrentAccountingPeriodContext } = await server.ssrLoadModule("/CurrentAccountingPeriodContext.ts");
    for (const [path, title] of [["/app/contacts/prepayment", "预付管理"], ["/app/contacts/advance-receipt", "预收管理"]]) {
      const page = renderToStaticMarkup(React.createElement(CurrentAccountingPeriodContext.Provider, { value: { currentAccountingPeriod: null } },
        React.createElement(MemoryRouter, { initialEntries: [path] },
          React.createElement(Routes, null,
            React.createElement(Route, { element: React.createElement(Outlet, { context: { shellState: {} } }) },
              React.createElement(Route, { path, element: React.createElement(RoutedModulePage, { authSession: { role: "admin", permissions: [] } }) }))))));
      assert.match(page, new RegExp(`<h2>${title}</h2>`));
      assert.match(page, /起始期间/);
      assert.match(page, /结束期间/);
      assert.match(page, />查询<\/button>/);
      assert.doesNotMatch(page, /placeholder-block/);
    }
    const balance = { openingBalance: 10, openingDirection: "贷", debit: 15, credit: 0, closingBalance: 5, direction: "借" };
    const result = { periods: [{ year: 2026, periodNo: 2 }, { year: 2027, periodNo: 1 }],
      rows: [{ code: "112301", name: "甲单位", balances: [balance, { ...balance, debit: 0, direction: "平", closingBalance: 0 }] }] };
    let selected;
    const onSelect = (row) => { selected = row; };
    const kind = "prepayment";
    const html = renderToStaticMarkup(React.createElement(ContactBalanceTable, { result, kind, onSelect }));
    assert.match(html, /<th rowSpan="2">序号<\/th><th rowSpan="2">单位名称<\/th><th rowSpan="2">期初余额<\/th><th rowSpan="2">方向<\/th>/);
    assert.match(html, /<th colSpan="4">2026年02期<\/th><th colSpan="4">2027年01期<\/th>/);
    assert.equal((html.match(/<th>借方<\/th><th>贷方<\/th><th>期末余额<\/th><th>方向<\/th>/g) || []).length, 2);
    assert.match(html, /<button type="button" class="link-button" title="112301">甲单位<\/button><\/td><td class="table-number">10\.00<\/td><td>贷<\/td><td class="table-number">15\.00<\/td><td class="table-number">0\.00<\/td><td class="table-number">5\.00<\/td><td>借<\/td>/);
    const tableElement = ContactBalanceTable({ result, kind, onSelect });
    const tableBody = tableElement.props.children.props.children[1];
    const unitButton = tableBody.props.children[0][0].props.children[1].props.children;
    unitButton.props.onClick();
    assert.equal(selected, result.rows[0]);
    for (const [direction, amount] of [["借", 5], ["平", 0]]) {
      const row = { ...result.rows[0], balances: [{ ...balance, openingDirection: direction, openingBalance: amount }, result.rows[0].balances[1]] };
      const markup = renderToStaticMarkup(React.createElement(ContactBalanceTable, { result: { ...result, rows: [row] }, kind, onSelect }));
      assert.match(markup, new RegExp(`甲单位<\\/button><\\/td><td class="table-number">${amount}\\.00<\\/td><td>${direction}<\\/td>`));
    }
    const empty = renderToStaticMarkup(React.createElement(ContactBalanceTable, { result: { ...result, rows: [] }, kind, onSelect }));
    assert.match(empty, /colSpan="12">所选期间内没有预付账款明细发生额/);
    const advanceTable = renderToStaticMarkup(React.createElement(ContactBalanceTable, { result, kind: "advance-receipt", onSelect }));
    assert.match(advanceTable, /<button type="button" class="link-button" title="112301">甲单位<\/button>/);
    const advanceEmpty = renderToStaticMarkup(React.createElement(ContactBalanceTable, { result: { ...result, rows: [] }, kind: "advance-receipt", onSelect }));
    assert.match(advanceEmpty, /所选期间内没有预收账款明细发生额/);
    const dialog = renderToStaticMarkup(React.createElement(ContactBalanceLedgerDialog, { account: selected, periods: result.periods, onClose() {} }));
    assert.match(dialog, /role="dialog" aria-modal="true"/);
    assert.match(dialog, /112301 甲单位　2026年02期 - 2027年01期/);
    assert.match(dialog, /正在查询明细账/);
  } finally { await server.close(); }
});
