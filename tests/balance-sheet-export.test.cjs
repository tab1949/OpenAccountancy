const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const ExcelJS = require("exceljs");
const { balanceSheetTemplates, balanceSheetRows } = require("../dist/electron/common/balanceSheet.js");

test("draft and final statements export numbered rows and amounts in XLSX and PDF", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "balance-sheet-export-"));
  const original = Module._load;
  let destination = "", html = "", destroyed = false, pdfOptions;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return {
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: destination }) },
      BrowserWindow: class {
        constructor() { this.webContents = { printToPDF: async (options) => { pdfOptions = options; return Buffer.from("%PDF-test"); } }; }
        async loadURL(url) { html = decodeURIComponent(url); }
        destroy() { destroyed = true; }
      }
    };
    return original.call(this, request, parent, isMain);
  };
  try {
    const { exportBalanceSheet } = require("../dist/electron/main/balanceSheetExport.js");
    for (const standard of ["SBE_2011", "ASBE_2006"]) for (const status of ["draft", "final"]) {
      const entries = [...balanceSheetTemplates[standard].assets, ...balanceSheetTemplates[standard].liabilities].filter((entry) => !entry.heading);
      const values = Object.fromEntries(entries.map((entry) => [entry.id, "0.00"]));
      values.cash = "12.34";
      values.shortBorrowing = "";
      const report = { standard, status, year: 2026, periodNo: 1, data: { number: "自定义 <01>", current: values, prior: { ...values } } };
      values.liabilitiesAndEquity = values.assetsTotal = "123.45";
      report.data.prior.liabilitiesAndEquity = report.data.prior.assetsTotal = "123.45";
      destination = path.join(directory, `${standard}-${status}.xlsx`);
      assert.equal((await exportBalanceSheet(report, "<公司>", "CNY", "2026年01期", "2026-01-31", "xlsx")).ok, true);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(destination);
      const sheet = workbook.getWorksheet("资产负债表");
      assert.match(sheet.getCell("A2").value, /^自定义 <01>/);
      assert.match(sheet.getCell("A2").value, /期间：2026年01期.*日期：2026-01-31/);
      assert.deepEqual(["A3", "B3", "E3", "F3"].map((cell) => sheet.getCell(cell).value),
        ["行次", "资产", "行次", "负债和所有者权益（或股东权益）"]);
      assert.equal(sheet.getCell("B4").value, "流动资产：");
      assert.equal(sheet.getCell("B4").alignment.indent, undefined);
      assert.equal(sheet.getCell("A5").value, 1);
      assert.equal(sheet.getCell("B5").value, "货币资金");
      assert.equal(sheet.getCell("F5").value, "短期借款");
      assert.equal(sheet.getCell("B5").alignment.indent, 1);
      assert.equal(sheet.getCell("F5").alignment.indent, 1);
      if (standard === "ASBE_2006") {
        const row = sheet.getColumn(6).values.findIndex((value) => value === "减：库存股");
        assert.ok(row > 0);
        assert.equal(sheet.getCell(row, 6).alignment.indent, 1);
        assert.equal(sheet.getCell(row, 2).alignment.indent, 1);
      }
      for (const [index, row] of balanceSheetRows(standard).entries()) {
        for (const [entry, column, indent] of [[row.asset, 2, row.assetIndent], [row.liability, 6, row.liabilityIndent]]) {
          assert.equal(indent > 0, Boolean(entry && !entry.heading));
          assert.equal(sheet.getCell(index + 4, column).alignment.indent, indent || undefined);
        }
      }
      assert.equal(sheet.getCell("E5").value, standard === "SBE_2011" ? 31 : entries.find((entry) => entry.id === "shortBorrowing").line);
      assert.equal(sheet.getCell("C5").value, 12.34);
      const totalRow = balanceSheetRows(standard).findIndex((row) => row.asset?.id === "assetsTotal") + 4;
      assert.equal(sheet.getCell(totalRow, 3).value, 123.45);
      assert.equal(sheet.getCell("G5").value, "");
      assert.equal(sheet.getCell("C5").numFmt, "0.00");
      destination = path.join(directory, `${standard}-${status}.pdf`);
      assert.equal((await exportBalanceSheet(report, "<公司>", "CNY", "2026年01期", "2026-01-31", "pdf")).ok, true);
      assert.equal(fs.readFileSync(destination, "utf8"), "%PDF-test");
      assert.deepEqual(pdfOptions, { printBackground: true, pageSize: "A4", landscape: false });
      assert.match(html, /&lt;公司&gt;/);
      assert.match(html, /自定义 &lt;01&gt;/);
      assert.match(html, /td:nth-child\(1\),td:nth-child\(3\),td:nth-child\(4\),td:nth-child\(5\),td:nth-child\(7\),td:nth-child\(8\)\{text-align:right\}/);
      assert.match(html, /<th>行次<\/th><th>资产<\/th><th>期末余额<\/th>.*?<th>行次<\/th><th>负债和所有者权益（或股东权益）<\/th>/);
      assert.match(html, /<td><\/td><td>流动资产：<\/td><td><\/td><td><\/td>/);
      if (standard === "ASBE_2006") assert.match(html, /<td style="padding-left:19px">减：库存股<\/td>/);
      assert.match(html, /<td>1<\/td><td style="padding-left:19px">货币资金<\/td><td>12.34<\/td><td>12.34<\/td><td>\d+<\/td><td style="padding-left:19px">短期借款<\/td>/);
      assert.ok(html.includes("<td>123.45</td>"));
      const pdfRows = [...html.match(/<tbody>(.*?)<\/tbody>/s)[1].matchAll(/<tr>(.*?)<\/tr>/gs)];
      const layout = balanceSheetRows(standard);
      assert.equal(pdfRows.length, layout.length);
      for (const [index, row] of pdfRows.entries()) {
        const cells = [...row[1].matchAll(/<td([^>]*)>/g)];
        const assetIndent = layout[index].assetIndent;
        const liabilityIndent = layout[index].liabilityIndent;
        assert.equal(cells[1][1], assetIndent ? ` style="padding-left:${3 + assetIndent * 16}px"` : "");
        assert.equal(cells[5][1], liabilityIndent ? ` style="padding-left:${3 + liabilityIndent * 16}px"` : "");
      }
      assert.equal(destroyed, true);
    }
  } finally {
    Module._load = original;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
