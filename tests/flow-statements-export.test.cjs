const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const ExcelJS = require("exceljs");
const { flowStatementTemplates } = require("../dist/electron/common/flowStatements.js");

test("draft and final statements export correct headers, numbers, and amounts", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "flow-report-"));
  const original = Module._load;
  let destination = "", html = "", pdfOptions;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return {
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: destination }) },
      BrowserWindow: class {
        constructor() { this.webContents = { printToPDF: async (options) => { pdfOptions = options; return Buffer.from("%PDF-test"); } }; }
        async loadURL(url) { html = decodeURIComponent(url); }
        destroy() {}
      }
    };
    return original.call(this, request, parent, isMain);
  };
  try {
    const { exportFlowStatement } = require("../dist/electron/main/flowStatementExport.js");
    for (const kind of ["income", "cashflow"]) for (const standard of ["SBE_2011", "ASBE_2006"]) for (const status of ["draft", "final"]) {
      const template = flowStatementTemplates[kind][standard];
      const values = Object.fromEntries(template.items.filter((item) => !item.heading).map((item) => [item.id, "1.25"]));
      values[kind === "income" ? "cost" : "salesCash"] = "";
      if (kind === "income" && standard === "ASBE_2006") values.basicEps = "0.1234";
      const report = { kind, standard, range: { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 } },
        year: 2026, periodNo: 1, status,
        data: { number: "<自定义>", first: values, second: values } };
      destination = path.join(directory, `${kind}-${standard}-${status}.xlsx`);
      await exportFlowStatement(report, "<公司>", "CNY", "2026年01期", "2026-01-31", "xlsx");
      const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile(destination);
      const sheet = workbook.getWorksheet(template.title);
      assert.deepEqual(["A3", "B3", "C3", "D3"].map((cell) => sheet.getCell(cell).value), ["行次", "项目", ...template.columns]);
      assert.match(sheet.getCell("A2").value, /<自定义>/);
      assert.match(sheet.getCell("A2").value, /期间：2026年01期.*日期：2026-01-31/);
      if (kind === "income") {
        assert.equal(sheet.getCell("A4").value, "");
        assert.equal(sheet.getCell("C4").value, 1.25);
        assert.equal(sheet.getCell("A5").value, 1);
        assert.equal(sheet.getCell("C5").value, "");
      } else {
        assert.equal(sheet.getCell("C5").value, "");
      }
      if (kind === "income" && standard === "ASBE_2006") {
        const index = template.items.findIndex((item) => item.id === "basicEps") + 4;
        assert.equal(sheet.getCell(`C${index}`).value, 0.1234);
        assert.equal(sheet.getCell(`C${index}`).numFmt, "0.0000");
      }
      destination = path.join(directory, `${kind}-${standard}-${status}.pdf`);
      await exportFlowStatement(report, "<公司>", "CNY", "2026年01期", "2026-01-31", "pdf");
      assert.equal(fs.readFileSync(destination, "utf8"), "%PDF-test");
      assert.deepEqual(pdfOptions, { printBackground: true, pageSize: "A4", landscape: false });
      assert.ok(html.includes(`&lt;自定义&gt;`));
      assert.ok(html.includes(`<th>${template.columns[0]}</th>`));
      assert.match(html, /td:nth-child\(1\),td:nth-child\(3\),td:nth-child\(4\)\{text-align:right\}/);
      if (kind === "income") {
        assert.ok(html.includes("<tr><td></td><td>一、营业收入</td><td>1.25</td><td>1.25</td></tr>"));
        assert.ok(html.includes("<tr><td>1</td><td>减：营业成本</td>"));
      }
    }
  } finally { Module._load = original; fs.rmSync(directory, { recursive: true, force: true }); }
});
