const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const ExcelJS = require("exceljs");

test("exports selected vouchers as a list, A5 worksheets and A5 PDF pages", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "voucher-export-"));
  const original = Module._load;
  let destination = "";
  let markup = "";
  let pdfOptions;
  let destroyed = false;
  let canceled = false;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return {
      dialog: { showSaveDialog: async () => ({ canceled, filePath: destination }) },
      BrowserWindow: class {
        constructor() { this.webContents = { printToPDF: async (options) => { pdfOptions = options; return Buffer.from("%PDF-test"); } }; }
        async loadURL(url) { markup = decodeURIComponent(url); }
        destroy() { destroyed = true; }
      }
    };
    return original.call(this, request, parent, isMain);
  };
  try {
    const { exportVouchers: exportWithOptions } = require("../dist/electron/main/voucherExport.js");
    const exportVouchers = (records, options) => exportWithOptions(records, {
      showAttachmentCount: true, blankAttachmentCount: false, ...options
    });
    const line = (lineNo, summary, debit, credit) => ({ lineNo, summary, accountCode: "1001", accountName: "库存现金", detail: "备用金", debit, credit });
    const record = (voucherId, voucherNo, lines) => ({ voucherId, voucherNo, voucherDate: "2026-03-01", amount: 12.34, lines,
      attachments: [{ fileName: "a", filePath: "a" }], attachmentCount: 3, status: "posted", periodClosed: false, isCurrentPeriod: true, isPastPeriod: false });
    const records = [
      record(2, 8, [line(3, "<script>", 0, 12.34), line(1, "=text", 12.34, 0),
        { lineNo: 4, summary: "", accountCode: "", accountName: "", detail: "", debit: 0, credit: 0 }]),
      record(1, 7, [line(1, "第二张", 1.01, 0), line(2, "贷方", 0, 1.01)])
    ];

    destination = path.join(directory, "list");
    assert.equal((await exportVouchers(records, { format: "xlsx", layout: "list", showAttachmentCount: false })).ok, true);
    const list = new ExcelJS.Workbook();
    await list.xlsx.readFile(`${destination}.xlsx`);
    const table = list.getWorksheet("凭证列表");
    assert.deepEqual(table.getRow(1).values.slice(1), ["行号", "凭证号", "日期", "摘要", "总账科目", "明细科目", "借方发生额", "贷方发生额"]);
    assert.deepEqual(table.getRow(2).values.slice(1), [1, 8, "2026-03-01", "=text", "1001 库存现金", "备用金", 12.34]);
    assert.equal(table.getCell("A3").value, 3);
    assert.deepEqual(table.getRow(4).values.slice(1, 5), [4, 8, "2026-03-01", "（以下空白）"]);
    assert.equal(table.getCell("B5").value, 7);
    assert.equal(table.getCell("D7").value, "（以下空白）");
    assert.equal(table.getCell("H3").value, 12.34);
    assert.equal(table.getCell("G2").numFmt, "0.00");

    destination = path.join(directory, "vouchers.xlsx");
    await exportVouchers(records, { format: "xlsx", layout: "voucher" });
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(destination);
    assert.deepEqual(book.worksheets.map((sheet) => sheet.name), ["凭证1", "凭证2"]);
    const sheet = book.worksheets[0];
    assert.equal(sheet.pageSetup.paperSize, 11);
    assert.equal(sheet.pageSetup.orientation, "landscape");
    assert.equal(sheet.pageSetup.fitToWidth, 1);
    assert.equal(sheet.pageSetup.fitToHeight, 1);
    assert.equal(sheet.getCell("A1").value, "记账凭证");
    assert.equal(sheet.getCell("D2").value.richText[1].text, "3");
    assert.equal(sheet.getCell("A1").font.color.argb, "FF185D3B");
    assert.equal(sheet.getCell("A3").font.color.argb, "FF185D3B");
    assert.equal(sheet.getCell("A4").font.color.argb, "FF000000");
    assert.equal(sheet.getCell("A4").border.bottom.color.argb, "FF185D3B");
    assert.equal(sheet.getCell("A4").value, "=text");
    assert.equal(sheet.getCell("A5").value, null);
    assert.equal(sheet.getCell("A6").value, "<script>");
    assert.equal(sheet.getCell("A7").value, "（以下空白）");
    assert.equal(records[0].lines[2].summary, "");
    assert.equal(sheet.getCell("A14").value, null);
    assert.equal(sheet.getCell("D15").value, 12.34);
    assert.equal(sheet.getCell("E15").value, 12.34);
    assert.match(sheet.getCell("A15").value.richText[1].text, /人民币/);

    destination = path.join(directory, "vouchers.pdf");
    await exportVouchers(records, { format: "pdf" });
    assert.equal(fs.readFileSync(destination, "utf8"), "%PDF-test");
    assert.equal(pdfOptions.pageSize, "A5");
    assert.equal(pdfOptions.landscape, true);
    assert.equal(pdfOptions.preferCSSPageSize, true);
    assert.equal(destroyed, true);
    assert.equal((markup.match(/<section class="voucher">/g) || []).length, 2);
    assert.equal((markup.match(/<tbody>/g) || []).length, 2);
    assert.equal((markup.match(/<tbody>[\s\S]*?<\/tbody>/g)[0].match(/<tr>/g) || []).length, 11);
    assert.match(markup, /&lt;script&gt;/);
    assert.match(markup, /附件：共<b>3<\/b>张/);
    assert.doesNotMatch(markup, /<script>/);
    assert.ok(markup.indexOf("=text") < markup.indexOf("第二张"));
    const bodies = markup.match(/<tbody>[\s\S]*?<\/tbody>/g);
    assert.match(bodies[0].match(/<tr>[\s\S]*?<\/tr>/g)[3], /（以下空白）/);
    assert.match(bodies[1].match(/<tr>[\s\S]*?<\/tr>/g)[2], /（以下空白）/);
    assert.match(markup, /@page \{ size: A5 landscape/);
    assert.match(markup, /break-after: page/);
    assert.match(markup, /\.number \{ text-align: right; \}/);
    assert.match(markup, /<td class="number">12\.34<\/td>/);
    assert.match(markup, /<tfoot><tr>.*?<td class="number">12\.34<\/td><td class="number">12\.34<\/td>/);

    for (const [showAttachmentCount, blankAttachmentCount, expected] of [
      [false, false, null], [false, true, null], [true, false, "3"], [true, true, "   "]
    ]) {
      const attachmentOptions = { showAttachmentCount, blankAttachmentCount };
      destination = path.join(directory, "attachment-list.xlsx");
      await exportVouchers(records, { format: "xlsx", layout: "list", ...attachmentOptions });
      const attachmentList = new ExcelJS.Workbook();
      await attachmentList.xlsx.readFile(destination);
      assert.equal(attachmentList.worksheets[0].getCell("I1").value, expected === null ? null : "附件数");
      assert.equal(attachmentList.worksheets[0].getCell("I2").value, expected === null ? null : `附件：共${expected}张`);

      destination = path.join(directory, "attachment-voucher.xlsx");
      await exportVouchers(records, { format: "xlsx", layout: "voucher", ...attachmentOptions });
      const attachmentBook = new ExcelJS.Workbook();
      await attachmentBook.xlsx.readFile(destination);
      const attachmentCell = attachmentBook.worksheets[0].getCell("D2").value;
      if (expected === null) assert.equal(attachmentCell, null);
      else assert.equal(attachmentCell.richText.map((part) => part.text).join(""), `附件：共${expected}张`);

      destination = path.join(directory, "attachment.pdf");
      await exportVouchers(records, { format: "pdf", ...attachmentOptions });
      if (expected === null) assert.doesNotMatch(markup, /附件：共/);
      else assert.ok(markup.includes(`附件：共<b>${expected === "   " ? "&nbsp;&nbsp;&nbsp;" : expected}</b>张`));
    }

    const negative = record(3, 9, [line(1, "冲销", -10.125, 0), line(2, "冲销", 0, -10.125)]);
    destination = path.join(directory, "negative.xlsx");
    await exportVouchers([negative], { format: "xlsx", layout: "voucher" });
    const negativeBook = new ExcelJS.Workbook();
    await negativeBook.xlsx.readFile(destination);
    assert.equal(negativeBook.worksheets[0].getCell("D4").value, -10.125);
    assert.equal(negativeBook.worksheets[0].getCell("D15").value, -10.13);
    assert.match(negativeBook.worksheets[0].getCell("A15").value.richText[1].text, /^人民币负/);
    destination = path.join(directory, "negative.pdf");
    await exportVouchers([negative], { format: "pdf" });
    assert.match(markup, /人民币负/);
    assert.match(markup, /<td class="number">-10\.13<\/td>/);

    const longRecord = record(3, 9, [line(1, "摘要".repeat(80), 12.34, 0), line(2, "贷方", 0, 12.34)]);
    destination = path.join(directory, "long.xlsx");
    await exportVouchers([longRecord], { format: "xlsx", layout: "voucher" });
    const longBook = new ExcelJS.Workbook();
    await longBook.xlsx.readFile(destination);
    assert.equal(longBook.worksheets[0].getCell("A4").value, longRecord.lines[0].summary);
    assert.ok(longBook.worksheets[0].getCell("A4").font.size < 8);
    destination = path.join(directory, "long.pdf");
    await exportVouchers([longRecord], { format: "pdf" });
    assert.match(markup, /<td style="font-size:[0-7](?:\.\d+)?pt">摘要/);

    const boundaryRecords = [
      record(4, 10, [line(10, "第十行", 12.34, 0)]),
      record(5, 11, [line(1, "第一行", 12.34, 0), line(11, "第十一行", 0, 12.34)]),
      record(6, 12, Array.from({ length: 11 }, (_, i) => line(i + 1, `第${i + 1}行`, 0, 0)))
    ];
    destination = path.join(directory, "boundary.xlsx");
    await exportVouchers(boundaryRecords, { format: "xlsx", layout: "voucher" });
    const boundaryBook = new ExcelJS.Workbook();
    await boundaryBook.xlsx.readFile(destination);
    assert.equal(boundaryBook.worksheets[0].getCell("A13").value, "第十行");
    assert.equal(boundaryBook.worksheets[0].getCell("A14").value, "（以下空白）");
    assert.equal(boundaryBook.worksheets[1].getCell("A5").value, null);
    assert.equal(boundaryBook.worksheets[1].getCell("A14").value, "第十一行");
    assert.equal(boundaryBook.worksheets[2].getCell("A14").value, "第11行");
    destination = path.join(directory, "boundary.pdf");
    await exportVouchers(boundaryRecords, { format: "pdf" });
    const boundaryBodies = markup.match(/<tbody>[\s\S]*?<\/tbody>/g);
    assert.match(boundaryBodies[0].match(/<tr>[\s\S]*?<\/tr>/g)[10], /（以下空白）/);
    assert.doesNotMatch(boundaryBodies[1], /（以下空白）/);
    assert.doesNotMatch(boundaryBodies[2], /（以下空白）/);

    canceled = true;
    assert.match((await exportVouchers(records, { format: "pdf" })).message, /取消/);
    await assert.rejects(() => exportVouchers([record(1, 7, [line(12, "invalid", 1, 0)])], { format: "pdf" }), /行号无效/);
  } finally {
    Module._load = original;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
