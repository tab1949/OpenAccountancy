const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { accountSummaryTable, ledgerTable } = require("../dist/electron/common/ledgerTable.js");

test("trial balance renders two grouped header rows and no uppercase total", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { LedgerTableHeader } = await server.ssrLoadModule("/components/LedgerTableHeader.tsx");
    const { LedgerTableBody } = await server.ssrLoadModule("/components/LedgerTableBody.tsx");
    const table = ledgerTable({ kind: "trial-balance", rows: [], balances: [
      { code: "1001", name: "库存现金", level: 1, openingDebit: 1, openingCredit: 0, debit: 3, credit: 4, closingDebit: 5, closingCredit: 0 }
    ] });
    const markup = renderToStaticMarkup(React.createElement(LedgerTableHeader, { rows: table.headerRows }));
    assert.match(markup, /<th rowSpan="2" scope="col">序号<\/th>/);
    for (const label of ["期初余额", "本期发生额", "期末余额"]) assert.ok(markup.includes(`<th colSpan="2" scope="colgroup">${label}</th>`));
    assert.equal((markup.match(/<tr>/g) || []).length, 2);
    assert.deepEqual(table.headerRows[1].map((cell) => cell.label), ["借方", "贷方", "借方", "贷方", "借方", "贷方"]);
    assert.deepEqual(table.rows.at(-1).cells, ["合计", "", "", 1, 0, 3, 4, 5, 0]);
    assert.equal(table.rows.length, 2);
    assert.deepEqual(table.headerRows[0].slice(3).map((cell) => cell.label), ["期初余额", "本期发生额", "期末余额"]);
    assert.deepEqual(table.headers.slice(3), ["期初余额借方", "期初余额贷方", "本期发生额借方", "本期发生额贷方", "期末余额借方", "期末余额贷方"]);
    const body = renderToStaticMarkup(React.createElement(LedgerTableBody, { table, kind: "trial-balance" }));
    assert.match(body, /<td>库存现金<\/td><td class="table-number">1\.00<\/td><td class="table-number"><\/td><td class="table-number">3\.00<\/td><td class="table-number">4\.00<\/td><td class="table-number">5\.00<\/td><td class="table-number"><\/td>/);
    assert.match(body, /<td>合计<\/td><td><\/td><td><\/td><td class="table-number">1\.00<\/td><td class="table-number"><\/td><td class="table-number">3\.00<\/td><td class="table-number">4\.00<\/td><td class="table-number">5\.00<\/td><td class="table-number"><\/td>/);
    const balances = [
      { code: "1001", name: "库存现金", level: 1, openingDebit: 1, openingCredit: 0, debit: 3, credit: 4, closingDebit: 5, closingCredit: 0 },
      { code: "100101", name: "备用金", level: 2, openingDebit: 1, openingCredit: 0, debit: 3, credit: 4, closingDebit: 5, closingCredit: 0, unposted: true },
      { code: "10010101", name: "明细", level: 3, openingDebit: 0, openingCredit: 0, debit: 0, credit: 0, closingDebit: 0, closingCredit: 0 }
    ];
    for (const closingReport of [false, true]) {
      const detailed = ledgerTable({ kind: "trial-balance", rows: [], balances }, undefined, closingReport);
      assert.equal(detailed.rows[0].detailCells, undefined);
      assert.deepEqual(detailed.rows[1].detailCells, [1, 2, 3, 4, 5, 6, 7, 8]);
      assert.deepEqual(detailed.rows[2].detailCells, [1, 2, 3, 4, 5, 6, 7, 8]);
      assert.equal(detailed.rows.at(-1).detailCells, undefined);
      const rows = renderToStaticMarkup(React.createElement(LedgerTableBody, { table: detailed, kind: "trial-balance" })).match(/<tr.*?<\/tr>/g);
      assert.doesNotMatch(rows[0], /ledger-detail/);
      assert.match(rows[1], /^<tr[^>]*><td class="table-number">2 未记账<\/td>/);
      assert.equal((rows[1].match(/ledger-detail/g) || []).length, 8);
      assert.match(rows[1], /class="table-number ledger-detail">3\.00<\/td>/);
      if (closingReport) assert.match(rows[1], /class="ledger-unposted ledger-detail">  备用金（含未记账凭证）<\/td>/);
      assert.doesNotMatch(rows.at(-1), /ledger-detail/);
    }
    const other = ledgerTable({ kind: "general", rows: [{ kind: "opening", date: "", summary: "期初余额", debit: 0, credit: 0, direction: "平", balance: 0 }], balances: [] });
    const otherBody = renderToStaticMarkup(React.createElement(LedgerTableBody, { table: other, kind: "general" }));
    assert.match(otherBody, /<td>期初余额<\/td><td class="table-number">0\.00<\/td><td class="table-number">0\.00<\/td><td>平<\/td><td class="table-number">0\.00<\/td>/);
    const journal = ledgerTable({ kind: "journal", rows: [{ kind: "entry", date: "2024-01-01", voucherNo: "0001", summary: "摘要", debit: 12, credit: 0, direction: "借", balance: 12 }], balances: [] });
    const journalBody = renderToStaticMarkup(React.createElement(LedgerTableBody, { table: journal, kind: "journal" }));
    assert.match(journalBody, /<td>2024-01-01<\/td><td class="table-number">0001<\/td><td>摘要<\/td><td class="table-number">12\.00<\/td>/);
    const summary = accountSummaryTable({ kind: "trial-balance", rows: [], balances: [
      { code: "1001", name: "库存现金", category: "资产", level: 1, debit: 1, credit: 0 },
      { code: "100101", name: "备用金", category: "资产", level: 2, debit: 1, credit: 0, unpostedMovement: true },
      { code: "2202", name: "应付账款", category: "负债", level: 1, debit: 0, credit: 1 }
    ] });
    const summaryBody = renderToStaticMarkup(React.createElement(LedgerTableBody, { table: summary, kind: "trial-balance" }));
    assert.match(summaryBody, /<td>1\.资产类<\/td><td><\/td><td><\/td><td>2\.负债类<\/td>/);
    assert.match(summaryBody, /<td>1001 库存现金<\/td><td class="table-number">1\.00<\/td><td class="table-number"><\/td><td>2202 应付账款<\/td>/);
    assert.match(summaryBody, /<td class="ledger-unposted ledger-detail">  100101   备用金（含未记账凭证）<\/td><td class="table-number ledger-detail">1\.00<\/td><td class="table-number ledger-detail"><\/td><td><\/td>/);
    assert.match(summaryBody, /<td>合计<\/td><td colSpan="5" class="table-number">借：1\.00　贷：1\.00<\/td>/);
  } finally {
    await server.close();
  }
});

test("voucher entry rows select their exact voucher and other ledger rows remain plain", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });
  try {
    const { LedgerTableBody } = await server.ssrLoadModule("/components/LedgerTableBody.tsx");
    const { VoucherDetailContent } = await server.ssrLoadModule("/components/VoucherDetailContent.tsx");
    const { LedgerVoucherPreview } = await server.ssrLoadModule("/components/LedgerVoucherPreview.tsx");
    const entry = (date, voucherId) => ({ kind: "entry", date, voucherId, voucherNo: "0001", summary: "摘要", debit: 12, credit: 0, direction: "借", balance: 12 });
    const table = ledgerTable({ kind: "subsidiary", rows: [
      { ...entry("", 99), kind: "opening", voucherNo: "" },
      entry("2026-01-01", 21), entry("2026-02-01", 37),
      { ...entry("", 99), kind: "period", voucherNo: "" }
    ], balances: [] });
    let selected;
    const props = { table, kind: "subsidiary", onVoucherSelect: (id) => { selected = id; } };
    const markup = renderToStaticMarkup(React.createElement(LedgerTableBody, props));
    assert.equal((markup.match(/ledger-selectable/g) || []).length, 2);
    assert.match(markup, /aria-label="预览 2026-01-01 第 0001 号凭证"/);
    assert.doesNotMatch(markup, /<button/);
    const rows = LedgerTableBody(props).props.children;
    rows[1].props.onClick({ currentTarget: { focus() {} } });
    assert.equal(selected, 21);
    rows[2].props.onKeyDown({ key: "Enter", preventDefault() {} });
    assert.equal(selected, 37);
    assert.equal(rows[0].props.onClick, undefined);
    assert.equal(rows[3].props.onClick, undefined);
    const noHandler = renderToStaticMarkup(React.createElement(LedgerTableBody, { table, kind: "subsidiary" }));
    assert.doesNotMatch(noHandler, /<button/);
    const voucher = { voucherDate: "2026-02-01", voucherNo: 1, attachmentCount: 1, status: "draft", amount: 12,
      lines: [{ lineNo: 1, summary: "摘要", accountCode: "1001", accountName: "现金", detail: "", debit: 12, credit: 0 }],
      attachments: [{ filePath: "a", fileName: "附件.pdf" }] };
    const detail = renderToStaticMarkup(React.createElement(VoucherDetailContent, { voucher }));
    for (const text of ["2026-02-01", "未记账", "摘要", "1001 现金", "12.00", "附件.pdf"]) assert.ok(detail.includes(text));
    const preview = renderToStaticMarkup(React.createElement(LedgerVoucherPreview, { voucherId: 37, onClose() {} }));
    assert.match(preview, /aria-label="凭证预览"/);
    assert.match(preview, /正在读取凭证/);
    assert.doesNotMatch(preview, />编辑<\/button>|>删除<\/button>/);
  } finally { await server.close(); }
});

test("balance rows and each summary half select their own account", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });
  try {
    const { LedgerTableBody } = await server.ssrLoadModule("/components/LedgerTableBody.tsx");
    const row = (code, name, category, level = 1) => ({ code, name, category, level, openingDebit: 0, openingCredit: 0, debit: 1, credit: 0, closingDebit: 1, closingCredit: 0 });
    const result = { kind: "trial-balance", rows: [], balances: [
      row("1001", "现金", "资产"), row("100101", "明细", "资产", 2),
      row("2202", "应付", "负债"), row("4001", "资本", "所有者权益")
    ] };
    let selected;
    const onAccountSelect = (code) => { selected = code; };
    const balance = ledgerTable(result, "-", true);
    const balanceRows = LedgerTableBody({ table: balance, kind: "trial-balance", onAccountSelect }).props.children;
    balanceRows[1].props.onClick({ currentTarget: { focus() {} } });
    assert.equal(selected, "100101");
    assert.equal(balanceRows.at(-1).props.onClick, undefined);
    const summary = accountSummaryTable(result, "-");
    const rows = LedgerTableBody({ table: summary, kind: "trial-balance", onAccountSelect }).props.children;
    assert.equal(rows[0].props.children[0].props.onClick, undefined);
    assert.equal(rows[0].props.children[3].props.onClick, undefined);
    const click = { currentTarget: { parentElement: { querySelector: () => ({ focus() {} }) } } };
    rows[1].props.children[1].props.onClick(click);
    assert.equal(selected, "1001");
    rows[1].props.children[5].props.onClick(click);
    assert.equal(selected, "2202");
    rows[2].props.children[0].props.onKeyDown({ key: " ", preventDefault() {} });
    assert.equal(selected, "100101");
    assert.equal(rows.at(-1).props.children[0].props.onClick, undefined);
    const single = accountSummaryTable({ ...result, balances: [result.balances[0]] });
    const singleRows = LedgerTableBody({ table: single, kind: "trial-balance", onAccountSelect }).props.children;
    assert.equal(singleRows[1].props.children[3].props.onClick, undefined);
  } finally { await server.close(); }
});
