const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

test("date button renders the current period closing status", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { AccountingPeriodPicker } = await server.ssrLoadModule("/components/AccountingPeriodPicker.tsx");
    const { CurrentAccountingPeriodContext } = await server.ssrLoadModule("/CurrentAccountingPeriodContext.ts");
    const render = (currentAccountingPeriod) => renderToStaticMarkup(
      React.createElement(CurrentAccountingPeriodContext.Provider, {
        value: { currentAccountingPeriod, selectAccountingDate: async () => ({ ok: true, message: "" }) }
      }, React.createElement(AccountingPeriodPicker))
    );
    const period = { date: "2026-02-01", year: 2026, periodNo: 1, startDate: "2026-01-20", endDate: "2026-02-19" };
    assert.match(render({ ...period, status: "open" }), />2026\/02\/01-2026年01期\(未结账\)<\/button>/);
    assert.match(render({ ...period, status: "closed" }), />2026\/02\/01-2026年01期\(已结账\)<\/button>/);
    assert.match(render(null), />选择会计日期<\/button>/);
  } finally {
    await server.close();
  }
});

test("new voucher defaults to the toolbar date while editing retains the voucher date", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { VoucherEditor } = await server.ssrLoadModule("/pages/workspace/VoucherEditor.tsx");
    const { CurrentAccountingPeriodContext } = await server.ssrLoadModule("/CurrentAccountingPeriodContext.ts");
    const render = (voucher) => renderToStaticMarkup(React.createElement(CurrentAccountingPeriodContext.Provider, {
      value: { currentAccountingPeriod: { date: "2026-02-01" }, selectAccountingDate: async () => ({ ok: true, message: "" }) }
    }, React.createElement(VoucherEditor, { voucher, onSaved: () => {} })));
    const fresh = render();
    assert.match(fresh, /type="date" value="2026-02-01"/);
    assert.match(fresh, /placeholder="保存时自动生成"/);
    assert.match(fresh, /附件（张）<input[^>]*value="0"/);
    const edited = render({ voucherDate: "2026-01-02", voucherNo: 7, attachmentCount: 3, lines: [], attachments: [] });
    assert.match(edited, /type="date" value="2026-01-02"/);
    assert.match(edited, /placeholder="留空保持原凭证号" value="7"/);
    assert.match(edited, /附件（张）<input[^>]*value="3"/);
    const makeLines = (values) => Array.from({ length: 11 }, (_, i) => ({
      lineNo: i + 1, summary: values[i] ? "冲销" : "", accountCode: values[i] ? "1001" : "", accountName: "",
      detail: "", debit: values[i]?.[0] ?? 0, credit: values[i]?.[1] ?? 0
    }));
    const voucher = { voucherDate: "2026-01-02", voucherNo: 7, attachmentCount: 0, attachments: [] };
    const negative = render({ ...voucher, lines: makeLines([[-10.25, 0], [0, -10.25]]) });
    assert.match(negative, /aria-label="第1行借方发生额"[^>]*value="-10\.25"/);
    assert.match(negative, /aria-label="第1行贷方发生额"[^>]*disabled=""/);
    assert.match(negative, /人民币负壹拾元贰角伍分/);
    assert.match(negative, />保存凭证<\/button>/);
    const zero = render({ ...voucher, lines: makeLines([[10, 0], [0, 5], [-10, 0], [0, -5]]) });
    assert.match(zero, /人民币零元整/);
    assert.match(zero, />保存凭证<\/button>/);
  } finally {
    await server.close();
  }
});
