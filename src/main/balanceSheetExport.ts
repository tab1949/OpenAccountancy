import fs from "node:fs/promises";
import { BrowserWindow, dialog } from "electron";
import ExcelJS from "exceljs";
import { balanceSheetRows, balanceSheetTemplates, parseBalanceSheetAmount, type BalanceSheetReport } from "../common/balanceSheet";
import type { OperationResult } from "../common/contracts";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

export async function exportBalanceSheet(
  report: BalanceSheetReport, company: string, currency: string, date: string,
  format: "pdf" | "xlsx", owner?: BrowserWindow
): Promise<OperationResult> {
  if (format !== "pdf" && format !== "xlsx") throw new Error("导出格式无效。");
  const options = { defaultPath: `资产负债表-${report.year}-${String(report.periodNo).padStart(2, "0")}.${format}`,
    filters: [{ name: format.toUpperCase(), extensions: [format] }] };
  const choice = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
  if (choice.canceled || !choice.filePath) return { ok: false, message: "已取消导出。" };
  const path = choice.filePath.toLowerCase().endsWith(`.${format}`) ? choice.filePath : `${choice.filePath}.${format}`;
  const template = balanceSheetTemplates[report.standard];
  const subtitle = `编制单位：${company}　日期：${date}　单位：${currency}`;
  const header = ["行次", "资产", "期末余额", template.priorLabel, "行次", "负债和所有者权益（或股东权益）", "期末余额", template.priorLabel];
  const rows = balanceSheetRows(report.standard).map(({ asset, liability }) => [asset, liability].flatMap((entry) => {
    if (!entry) return ["", "", "", ""];
    if (entry.heading) return ["", entry.label, "", ""];
    return [entry.line ?? "", entry.label, report.data.current[entry.id] ?? "", report.data.prior[entry.id] ?? ""];
  }));
  if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("资产负债表", { pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    sheet.addRow(["资产负债表"]);
    sheet.addRow([`${report.data.number}　${subtitle}`]);
    sheet.mergeCells(1, 1, 1, 8);
    sheet.mergeCells(2, 1, 2, 8);
    sheet.getCell("A1").font = { bold: true, size: 16 };
    sheet.getCell("A1").alignment = { horizontal: "center" };
    sheet.addRow(header);
    for (const row of rows) {
      sheet.addRow(row.map((value, index) => {
        if ([2, 3, 6, 7].includes(index) && typeof value === "string" && value !== "") {
          const amount = parseBalanceSheetAmount(value);
          if (amount === null) throw new Error("报表金额无效，无法导出。");
          return amount / 100;
        }
        return value;
      }));
    }
    sheet.columns.forEach((column, index) => { column.width = [7, 32, 17, 17, 7, 35, 17, 17][index]; });
    for (let r = 3; r <= sheet.rowCount; r++) {
      for (let c = 1; c <= 8; c++) {
        const cell = sheet.getCell(r, c);
        cell.border = { top: { style: "thin" }, left: { style: "thin" }, bottom: { style: "thin" }, right: { style: "thin" } };
        cell.alignment = { vertical: "middle", wrapText: true };
        if ([3, 4, 7, 8].includes(c) && r > 3) cell.numFmt = "0.00";
      }
    }
    await workbook.xlsx.writeFile(path);
  } else {
    const markup = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{font-family:"Microsoft YaHei",sans-serif;font-size:9px}h1{text-align:center;font-size:18px}
      table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{border:1px solid #444;padding:3px;overflow-wrap:anywhere}
      td:nth-child(1),td:nth-child(5){text-align:center}td:nth-child(3),td:nth-child(4),td:nth-child(7),td:nth-child(8){text-align:right}
      thead{display:table-header-group}tr{break-inside:avoid}
      </style></head><body><h1>资产负债表</h1><p>${escapeHtml(report.data.number)}　${escapeHtml(subtitle)}</p>
      <table><colgroup><col style="width:4%"><col style="width:22%"><col style="width:12%"><col style="width:12%"><col style="width:4%"><col style="width:22%"><col style="width:12%"><col style="width:12%"></colgroup>
      <thead><tr>${header.map((cell) => `<th>${escapeHtml(cell)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(String(cell))}</td>`).join("")}</tr>`).join("")}</tbody></table></body></html>`;
    const window = new BrowserWindow({ show: false, webPreferences: { javascript: false, contextIsolation: true, sandbox: true } });
    try {
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(markup)}`);
      await fs.writeFile(path, await window.webContents.printToPDF({ printBackground: true, landscape: true }));
    } finally { window.destroy(); }
  }
  return { ok: true, message: `已导出至 ${path}` };
}
