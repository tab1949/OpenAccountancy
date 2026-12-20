import fs from "node:fs/promises";
import { BrowserWindow, dialog } from "electron";
import ExcelJS from "exceljs";
import { parseBalanceSheetAmount } from "../common/balanceSheet";
import { cashflowStatementIndentLevels, flowStatementTemplates, incomeStatementIndentLevels, parseEarningsPerShare, type FlowStatementReport } from "../common/flowStatements";
import type { OperationResult } from "../common/contracts";

function html(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

export async function exportFlowStatement(report: FlowStatementReport, company: string, currency: string, period: string, date: string,
  format: "pdf" | "xlsx", owner?: BrowserWindow, outputPath?: string): Promise<OperationResult> {
  if (format !== "pdf" && format !== "xlsx") throw new Error("导出格式无效。");
  const template = flowStatementTemplates[report.kind][report.standard];
  const options = { defaultPath: `${template.title}-${period}.${format}`,
    filters: [{ name: format.toUpperCase(), extensions: [format] }] };
  const choice = outputPath ? null : owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
  if (!outputPath && (!choice || choice.canceled || !choice.filePath)) return { ok: false, message: "已取消导出。" };
  const selectedPath = outputPath ?? choice!.filePath!;
  const path = selectedPath.toLowerCase().endsWith(`.${format}`) ? selectedPath : `${selectedPath}.${format}`;
  const subtitle = `${report.data.number}　编制单位：${company}　期间：${period}　日期：${date}　单位：${currency}`;
  const headers = ["行次", "项目", ...template.columns];
  const dataColumns = report.kind === "income" ? ["cumulative", "first", "second"] as const : ["first", "second"] as const;
  const indentLevels = report.kind === "income" ? incomeStatementIndentLevels(template.items) :
    cashflowStatementIndentLevels(template.items);
  const rows = template.items.map((entry) => [entry.line ?? "", entry.label,
    ...dataColumns.map((column) => entry.heading ? "" : report.data[column]?.[entry.id] ?? "")]);
  if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(template.title, { pageSetup: { fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    sheet.addRow([template.title]); sheet.addRow([subtitle]);
    sheet.mergeCells(1, 1, 1, headers.length); sheet.mergeCells(2, 1, 2, headers.length);
    sheet.getCell("A1").font = { bold: true, size: 16 }; sheet.getCell("A1").alignment = { horizontal: "center" };
    sheet.addRow(headers);
    for (const [rowIndex, row] of rows.entries()) {
      const excelRow = sheet.addRow(row.map((value, index) => {
        if (index >= 2 && typeof value === "string" && value !== "") {
          const entry = template.items[rowIndex]!;
          if (entry.id === "basicEps" || entry.id === "dilutedEps") {
            const amount = parseEarningsPerShare(value);
            if (amount === null) throw new Error("每股收益无效，无法导出。");
            return amount;
          }
          const amount = parseBalanceSheetAmount(value);
          if (amount === null) throw new Error("报表金额无效，无法导出。");
          return amount / 100;
        }
        return value;
      }));
      if (report.kind === "income" && /^[一二三四五六七八九十百]+、/.test(template.items[rowIndex]!.label)) {
        excelRow.eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8E8E8" } }; });
      }
    }
    sheet.columns.forEach((column, index) => { column.width = [8, 64, ...Array(headers.length - 2).fill(20)][index]; });
    for (let r = 3; r <= sheet.rowCount; r++) for (let c = 1; c <= headers.length; c++) {
      const cell = sheet.getCell(r, c);
      cell.border = { top: { style: "thin" }, left: { style: "thin" }, bottom: { style: "thin" }, right: { style: "thin" } };
      const indent = c === 2 && r > 3 ? indentLevels[r - 4] : undefined;
      cell.alignment = { vertical: "middle", wrapText: true, ...(indent ? { indent } : {}) };
      if (c >= 3 && r > 3) {
        const item = template.items[r - 4]!;
        const value = rows[r - 4]![c - 1];
        cell.numFmt = (item.id === "basicEps" || item.id === "dilutedEps") &&
          typeof value === "string" && /\.\d{3,4}$/.test(value) ? "0.0000" : "0.00";
      }
    }
    await workbook.xlsx.writeFile(path);
  } else {
    const markup = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{font-family:"Microsoft YaHei",sans-serif;font-size:10px}h1{text-align:center;font-size:18px}
      table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{border:1px solid #444;padding:3px;overflow-wrap:anywhere}
      tr.flow-statement-section{background:#e8e8e8}
      td:nth-child(1),td:nth-child(n+3){text-align:right}
      thead{display:table-header-group}tr{break-inside:avoid}
      </style></head><body><h1>${html(template.title)}</h1><p>${html(subtitle)}</p>
      <table><colgroup><col style="width:7%"><col style="width:53%">${Array(headers.length - 2).fill(`<col style="width:${40 / (headers.length - 2)}%">`).join("")}</colgroup>
      <thead><tr>${headers.map((value) => `<th>${html(value)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((row, rowIndex) => `<tr${report.kind === "income" &&
        /^[一二三四五六七八九十百]+、/.test(template.items[rowIndex]!.label) ? ' class="flow-statement-section"' : ""}>${row.map((value, columnIndex) => {
        const indent = columnIndex === 1 ? indentLevels[rowIndex] : undefined;
        return `<td${indent ? ` style="padding-left:${3 + indent * 16}px"` : ""}>${html(String(value))}</td>`;
      }).join("")}</tr>`).join("")}</tbody></table></body></html>`;
    const window = new BrowserWindow({ show: false, webPreferences: { javascript: false, contextIsolation: true, sandbox: true } });
    try { await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(markup)}`);
      await fs.writeFile(path, await window.webContents.printToPDF({ printBackground: true, pageSize: "A4", landscape: false })); }
    finally { window.destroy(); }
  }
  return { ok: true, message: `已导出至 ${path}` };
}
