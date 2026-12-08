const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

test("voucher line drag ordering preserves values and renumbers rows", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const { reorderVoucherLines, VoucherEditor } = await server.ssrLoadModule("/pages/workspace/VoucherEditor.tsx");
    const { CurrentAccountingPeriodContext } = await server.ssrLoadModule("/CurrentAccountingPeriodContext.ts");
    const line = (lineNo, summary = "", debit = 0, credit = 0) => ({
      lineNo, summary, accountCode: summary ? "1001" : "", accountName: summary ? "现金" : "",
      detail: summary ? `明细${lineNo}` : "", debit, credit
    });
    const lines = [line(1, "甲", 1), line(2), line(3, "乙", 0, 1), line(4, "丙")];
    const amounts = {
      1: { debit: "1.00", credit: "" }, 2: { debit: "", credit: "" },
      3: { debit: "", credit: "1." }, 4: { debit: "-", credit: "" }
    };
    const result = reorderVoucherLines(lines, amounts, 1, 3, true);
    assert.deepEqual(result.lines.map((item) => item.summary), ["", "乙", "甲", "丙"]);
    assert.deepEqual(result.lines.map((item) => item.lineNo), [1, 2, 3, 4]);
    assert.equal(result.lines[2].detail, "明细1");
    assert.deepEqual(Object.values(result.amounts).map((item) => item.debit + "/" + item.credit), ["/", "/1.", "1.00/", "-/"]);
    assert.deepEqual(lines.map((item) => item.lineNo), [1, 2, 3, 4]);
    const upwards = reorderVoucherLines(lines, amounts, 4, 1, false);
    assert.deepEqual(upwards.lines.map((item) => item.summary), ["丙", "甲", "", "乙"]);
    assert.equal(upwards.amounts[1].debit, "-");
    assert.strictEqual(reorderVoucherLines(lines, amounts, 1, 2, true).lines, lines);
    assert.strictEqual(reorderVoucherLines(lines, amounts, 2, 1, false).lines, lines);
    assert.strictEqual(reorderVoucherLines(lines, amounts, 1, 1, false).lines, lines);
    assert.strictEqual(reorderVoucherLines(lines, amounts, 99, 1, false).lines, lines);

    const voucher = { lines: [...lines, ...Array.from({ length: 7 }, (_, i) => line(i + 5))], attachments: [], voucherDate: "2026-01-01", voucherNo: 1 };
    const html = renderToStaticMarkup(React.createElement(CurrentAccountingPeriodContext.Provider,
      { value: { currentAccountingPeriod: null, selectAccountingDate: async () => ({ ok: true }) } },
      React.createElement(VoucherEditor, { voucher, onSaved: () => {} })));
    assert.match(html, /class="table-number voucher-line-drag-handle" draggable="true"[^>]*>1<\/td>/);
    assert.match(html, /class="table-number" draggable="false">2<\/td>/);
  } finally { await server.close(); }
});
