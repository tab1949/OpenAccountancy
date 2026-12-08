import fs from "node:fs/promises";
import { BrowserWindow, dialog } from "electron";
import ExcelJS from "exceljs";
import { amountInCents, amountToUpper } from "../common/amount";
import type { OperationResult, VoucherExportOptions, VoucherLineInput, VoucherRecord } from "../common/contracts";

const green = "FF185D3B";
const black = "FF000000";
const headings = ["摘要", "总账科目", "明细科目", "借方发生额", "贷方发生额"];

function orderedLines(record: VoucherRecord): (VoucherLineInput | undefined)[] {
  const lines: (VoucherLineInput | undefined)[] = Array.from({ length: 11 });
  for (const line of record.lines) {
    if (!Number.isInteger(line.lineNo) || line.lineNo < 1 || line.lineNo > 11 || lines[line.lineNo - 1]) {
      throw new Error(`凭证 ${record.voucherNo} 的分录行号无效，请检查凭证。`);
    }
    lines[line.lineNo - 1] = line;
  }
  let lastPopulated = -1;
  lines.forEach((line, index) => {
    if (line && populated(line)) lastPopulated = index;
  });
  if (lastPopulated >= 0 && lastPopulated < lines.length - 1) {
    const index = lastPopulated + 1;
    const blank = lines[index] ?? { lineNo: index + 1, summary: "", accountCode: "", accountName: "", detail: "", debit: 0, credit: 0 };
    lines[index] = { ...blank, summary: "（以下空白）" };
  }
  return lines;
}

function populated(line: VoucherLineInput): boolean {
  return Boolean(line.summary || line.accountCode || line.accountName || line.detail || line.debit || line.credit);
}

function account(line: VoucherLineInput): string {
  return [line.accountCode, line.accountName].filter(Boolean).join(" ");
}

function total(lines: (VoucherLineInput | undefined)[], side: "debit" | "credit"): number {
  return lines.reduce((sum, line) => sum + amountInCents(line?.[side] ?? 0), 0) / 100;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

function rich(label: string, value: string, suffix = ""): ExcelJS.CellRichTextValue {
  return { richText: [
    { font: { color: { argb: green } }, text: label },
    { font: { color: { argb: black } }, text: value },
    { font: { color: { argb: green } }, text: suffix }
  ] };
}

function entryFontSize(value: string, column: number): number {
  // Conservatively fit wrapped text into a 9 mm A5 entry row.
  const widthPoints = (134 * [0.24, 0.21, 0.21][column]! - 3) * 72 / 25.4;
  const heightPoints = 6.5 * 72 / 25.4;
  const paragraphs = value.split(/\r\n|\r|\n/).map((part) => Array.from(part).length);
  const fits = (size: number): boolean => {
    const charactersPerLine = Math.max(1, Math.floor(widthPoints / size));
    const rows = paragraphs.reduce((sum, length) => sum + Math.max(1, Math.ceil(length / charactersPerLine)), 0);
    return rows * size * 1.3 <= heightPoints;
  };
  if (fits(8)) return 8;
  if (!fits(1)) throw new Error("凭证内容过长，无法完整排入 A5 页面。");
  let low = 1;
  let high = 8;
  for (let i = 0; i < 16; i += 1) {
    const mid = (low + high) / 2;
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return Math.floor(low * 100) / 100;
}

function voucherSheet(workbook: ExcelJS.Workbook, record: VoucherRecord, index: number, lines: (VoucherLineInput | undefined)[], options: VoucherExportOptions): void {
  const sheet = workbook.addWorksheet(`凭证${index + 1}`, {
    pageSetup: { paperSize: 11, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 1,
      margins: { left: 0.2, right: 0.2, top: 0.2, bottom: 0.2, header: 0, footer: 0 } }
  });
  [24, 20, 20, 16, 16].forEach((width, column) => { sheet.getColumn(column + 1).width = width; });
  sheet.mergeCells("A1:E1");
  sheet.getCell("A1").value = "记账凭证";
  sheet.getCell("A1").font = { name: "Microsoft YaHei", size: 20, bold: true, color: { argb: green } };
  sheet.getCell("A1").alignment = { horizontal: "center", vertical: "middle" };
  sheet.getRow(1).height = 30;
  sheet.mergeCells("A2:B2");
  sheet.mergeCells("D2:E2");
  sheet.getCell("A2").value = rich("日期：", record.voucherDate);
  sheet.getCell("C2").value = rich("编号：", String(record.voucherNo));
  if (options.showAttachmentCount) {
    sheet.getCell("D2").value = rich("附件：共", options.blankAttachmentCount ? "   " : String(record.attachmentCount), "张");
  }
  sheet.getRow(2).height = 22;
  headings.forEach((heading, i) => { sheet.getCell(3, i + 1).value = heading; });
  for (let row = 3; row <= 15; row += 1) {
    sheet.getRow(row).height = row === 3 || row === 15 ? 24 : 28;
    for (let col = 1; col <= 5; col += 1) {
      const cell = sheet.getCell(row, col);
      cell.border = {
        top: { style: "thin", color: { argb: green } }, bottom: { style: "thin", color: { argb: green } },
        left: { style: "thin", color: { argb: green } }, right: { style: "thin", color: { argb: green } }
      };
      cell.font = { name: "Microsoft YaHei", size: 9, color: { argb: row === 3 ? green : black } };
      cell.alignment = { vertical: "middle", horizontal: row === 3 ? "center" : col >= 4 ? "right" : "left", wrapText: true };
    }
  }
  lines.forEach((line, i) => {
    if (!line) return;
    const cells = [line.summary, account(line), line.detail, line.debit || null, line.credit || null];
    cells.forEach((value, col) => {
      const cell = sheet.getCell(i + 4, col + 1);
      cell.value = value;
      if (col < 3 && typeof value === "string") {
        cell.font = { name: "Microsoft YaHei", size: entryFontSize(value, col), color: { argb: black } };
      }
    });
    for (const col of [4, 5]) sheet.getCell(i + 4, col).numFmt = "0.00";
  });
  sheet.mergeCells("A15:C15");
  sheet.getCell("A15").value = rich("合计（大写）：", amountToUpper(total(lines, "debit")));
  sheet.getCell("D15").value = total(lines, "debit");
  sheet.getCell("E15").value = total(lines, "credit");
  sheet.getCell("D15").numFmt = sheet.getCell("E15").numFmt = "0.00";
  sheet.pageSetup.printArea = "A1:E15";
}

function listSheet(workbook: ExcelJS.Workbook, records: VoucherRecord[], allLines: (VoucherLineInput | undefined)[][], options: VoucherExportOptions): void {
  const sheet = workbook.addWorksheet("凭证列表");
  sheet.addRow(["行号", "凭证号", "日期", ...headings, ...(options.showAttachmentCount ? ["附件数"] : [])]);
  records.forEach((record, index) => {
    for (const line of allLines[index]!) {
      if (!line || !populated(line)) continue;
      const row = sheet.addRow([line.lineNo, record.voucherNo, record.voucherDate, line.summary, account(line), line.detail,
        line.debit || null, line.credit || null,
        ...(options.showAttachmentCount ? [`附件：共${options.blankAttachmentCount ? "   " : record.attachmentCount}张`] : [])]);
      row.getCell(7).numFmt = row.getCell(8).numFmt = "0.00";
    }
  });
  [8, 10, 14, 30, 24, 24, 16, 16].forEach((width, column) => { sheet.getColumn(column + 1).width = width; });
  if (options.showAttachmentCount) sheet.getColumn(9).width = 18;
}

function pdfMarkup(records: VoucherRecord[], allLines: (VoucherLineInput | undefined)[][], options: VoucherExportOptions): string {
  const text = (value: string): string => escapeHtml(value);
  const money = (value: number): string => value ? value.toFixed(2) : "";
  const entry = (value: string, column: number): string => `<td style="font-size:${entryFontSize(value, column)}pt">${text(value)}</td>`;
  const pages = records.map((record, index) => {
    const lines = allLines[index]!;
    return `<section class="voucher"><h1>记账凭证</h1>
      <div class="meta"><span>日期：<b>${text(record.voucherDate)}</b></span><span>编号：<b>${record.voucherNo}</b></span>${options.showAttachmentCount ? `<span>附件：共<b>${options.blankAttachmentCount ? "&nbsp;&nbsp;&nbsp;" : record.attachmentCount}</b>张</span>` : "<span></span>"}</div>
      <table><colgroup><col style="width:24%"><col style="width:21%"><col style="width:21%"><col style="width:17%"><col style="width:17%"></colgroup>
      <thead><tr>${headings.map((heading) => `<th>${heading}</th>`).join("")}</tr></thead><tbody>
      ${lines.map((line) => `<tr>${entry(line?.summary ?? "", 0)}${entry(line ? account(line) : "", 1)}${entry(line?.detail ?? "", 2)}<td class="number">${money(line?.debit ?? 0)}</td><td class="number">${money(line?.credit ?? 0)}</td></tr>`).join("")}
      </tbody><tfoot><tr><th colspan="3">合计（大写）：<b>${text(amountToUpper(total(lines, "debit")))}</b></th><td class="number">${total(lines, "debit").toFixed(2)}</td><td class="number">${total(lines, "credit").toFixed(2)}</td></tr></tfoot></table></section>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: A5 landscape; margin: 7mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Microsoft YaHei", sans-serif; font-size: 8pt; }
    .voucher { break-after: page; } .voucher:last-child { break-after: auto; }
    h1 { color: #185d3b; text-align: center; font-size: 20pt; margin: 0 0 3mm; }
    .meta { color: #185d3b; display: flex; justify-content: space-between; margin-bottom: 3mm; }
    b { color: #000; font-weight: normal; }
    table { border-collapse: collapse; width: 100%; table-layout: fixed; }
    th, td { border: 0.35mm solid #185d3b; padding: 1mm; overflow-wrap: anywhere; white-space: pre-wrap; }
    th { color: #185d3b; } td { color: #000; } tbody tr { height: 9mm; } tr { break-inside: avoid; }
    tfoot th { text-align: left; } .number { text-align: right; }
    </style></head><body>${pages.join("")}</body></html>`;
}

export async function exportVouchers(records: VoucherRecord[], options: VoucherExportOptions, owner?: BrowserWindow): Promise<OperationResult> {
  const allLines = records.map(orderedLines);
  const format = options.format;
  const saveOptions = { defaultPath: `记账凭证.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] };
  const choice = owner ? await dialog.showSaveDialog(owner, saveOptions) : await dialog.showSaveDialog(saveOptions);
  if (choice.canceled || !choice.filePath) return { ok: false, message: "已取消导出。" };
  const destination = choice.filePath.toLowerCase().endsWith(`.${format}`) ? choice.filePath : `${choice.filePath}.${format}`;
  if (options.format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    if (options.layout === "list") listSheet(workbook, records, allLines, options);
    else records.forEach((record, index) => voucherSheet(workbook, record, index, allLines[index]!, options));
    await workbook.xlsx.writeFile(destination);
  } else {
    const markup = pdfMarkup(records, allLines, options);
    const window = new BrowserWindow({ show: false, webPreferences: { javascript: false, contextIsolation: true, sandbox: true } });
    try {
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(markup)}`);
      const pdf = await window.webContents.printToPDF({ printBackground: true, pageSize: "A5", landscape: true, preferCSSPageSize: true });
      await fs.writeFile(destination, pdf);
    } finally {
      window.destroy();
    }
  }
  return { ok: true, message: `已导出至 ${destination}` };
}
