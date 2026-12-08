const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

test("voucher search uses only the selected filter group", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { VoucherQueryPage, buildVoucherSearchPayload } = await server.ssrLoadModule("/pages/workspace/VoucherQueryPage.tsx");
    const { CurrentAccountingPeriodContext } = await server.ssrLoadModule("/CurrentAccountingPeriodContext.ts");
    const values = {
      dateFrom: "2026-01-01", dateTo: "2026-01-31", month: "2026-02",
      voucherNoFrom: "2", voucherNoTo: "9", keyword: "  付款  "
    };
    assert.deepEqual(buildVoucherSearchPayload("date", values), { dateFrom: "2026-01-01", dateTo: "2026-01-31" });
    assert.deepEqual(buildVoucherSearchPayload("month", values), { month: "2026-02" });
    assert.deepEqual(buildVoucherSearchPayload("number", values), { voucherNoFrom: 2, voucherNoTo: 9 });
    assert.deepEqual(buildVoucherSearchPayload("keyword", values), { keyword: "付款" });
    assert.deepEqual(buildVoucherSearchPayload("keyword", { ...values, keyword: "  " }), { keyword: undefined });
    assert.deepEqual(buildVoucherSearchPayload("number", { ...values, voucherNoFrom: "", voucherNoTo: "" }),
      { voucherNoFrom: undefined, voucherNoTo: undefined });

    const render = (currentAccountingPeriod) => renderToStaticMarkup(React.createElement(CurrentAccountingPeriodContext.Provider, {
      value: { currentAccountingPeriod, selectAccountingDate: async () => ({ ok: true, message: "" }) }
    }, React.createElement(VoucherQueryPage)));
    const html = render({ date: "2025-02-14" });
    assert.match(html, /<fieldset class="voucher-filter-group"><legend><label><input type="radio" name="voucher-filter-group" checked=""\/>按凭证月份查询/);
    assert.match(html, /凭证月份<input type="month" value="2025-02"/);
    assert.match(html, /凭证号 ↓<\/button>/);
    assert.match(html, /凭证号 ↓<\/button><\/th><th>摘要\.\.\.<\/th><th class="voucher-result-amount"><button[^>]*>金额<\/button><\/th>/);
    assert.equal((html.match(/<fieldset class="voucher-filter-group[^"]*" disabled=""/g) || []).length, 3);
    const today = new Date();
    const localMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
    assert.ok(render(null).includes(`凭证月份<input type="month" value="${localMonth}"`));
  } finally { await server.close(); }
});
