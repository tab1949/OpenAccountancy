const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

test("voucher search uses only the selected filter group", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { VoucherQueryPage, buildVoucherSearchPayload } = await server.ssrLoadModule("/pages/workspace/VoucherQueryPage.tsx");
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

    const html = renderToStaticMarkup(React.createElement(VoucherQueryPage));
    assert.match(html, /<fieldset class="voucher-filter-group voucher-date-filter"><legend><label><input type="radio" name="voucher-filter-group" checked=""/);
    assert.equal((html.match(/<fieldset class="voucher-filter-group[^"]*" disabled=""/g) || []).length, 3);
  } finally { await server.close(); }
});
