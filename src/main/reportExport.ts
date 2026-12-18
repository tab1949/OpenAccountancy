import fs from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { BrowserWindow, dialog } from "electron";
import JSZip from "jszip";
import { formatPeriodRange } from "../common/accountingPeriod";
import type { ReportBatchExportOptions, ReportQueryRow, OperationResult } from "../common/contracts";
import { getBooksetSettings } from "./booksetSettings";
import { getBalanceSheet } from "./balanceSheetReports";
import { getFlowStatement } from "./flowStatementReports";
import { exportBalanceSheet } from "./balanceSheetExport";
import { exportFlowStatement } from "./flowStatementExport";
import { currentReportRow } from "./reportQuery";

export async function exportReports(db: Database.Database, reports: ReportQueryRow[], options: ReportBatchExportOptions,
  owner?: BrowserWindow): Promise<OperationResult> {
  if (!Array.isArray(reports) || reports.length === 0 || !options || !Array.isArray(options.formats) ||
      options.formats.length === 0 || options.formats.some((format) => format !== "pdf" && format !== "xlsx") ||
      new Set(options.formats).size !== options.formats.length ||
      !["single", "directory", "zip"].includes(options.destination) ||
      (options.destination === "single" && (reports.length !== 1 || options.formats.length !== 1))) {
    throw new Error("导出选项无效。");
  }
  const data = db.transaction(() => {
    const settings = getBooksetSettings(db);
    const names = new Set<string>();
    return reports.map((row) => {
      const current = currentReportRow(db, row);
      const name = `${current.kind}-${current.range.from.year}-${current.range.from.periodNo}-${current.range.to.year}-${current.range.to.periodNo}`;
      if (names.has(name)) throw new Error("不能重复导出同一报表。");
      names.add(name);
      const end = settings.periods.items.find((period) => period.year === current.range.to.year && period.periodNo === current.range.to.periodNo);
      if (!end) throw new Error("会计期间不存在。");
      const report = current.kind === "balance-sheet"
        ? getBalanceSheet(db, current.booksetId, current.range.to)
        : getFlowStatement(db, current.booksetId, current.kind, current.range);
      if (!report || report.revision !== current.revision || report.status !== current.status) {
        throw new Error("报表需要更新，请先打开报表后重新查询。");
      }
      return { name, report, period: formatPeriodRange(current.range), date: end.endDate,
        company: settings.identity.companyName, currency: settings.identity.baseCurrency };
    });
  })();

  const generate = async (item: typeof data[number], format: "pdf" | "xlsx", outputPath?: string): Promise<OperationResult> => {
    if ("kind" in item.report) {
      return exportFlowStatement(item.report, item.company, item.currency, item.period, item.date, format, owner, outputPath);
    }
    return exportBalanceSheet(item.report, item.company, item.currency, item.period, item.date, format, owner, outputPath);
  };
  if (options.destination === "single") return generate(data[0]!, options.formats[0]!);

  let destination: string;
  let zipNeedsExclusiveWrite = false;
  if (options.destination === "directory") {
    const settings = { properties: ["openDirectory"] as Array<"openDirectory"> };
    const choice = owner ? await dialog.showOpenDialog(owner, settings) : await dialog.showOpenDialog(settings);
    if (choice.canceled || !choice.filePaths[0]) return { ok: false, message: "已取消导出。" };
    destination = choice.filePaths[0];
  } else {
    const settings = { defaultPath: "报表.zip", filters: [{ name: "ZIP", extensions: ["zip"] }] };
    const choice = owner ? await dialog.showSaveDialog(owner, settings) : await dialog.showSaveDialog(settings);
    if (choice.canceled || !choice.filePath) return { ok: false, message: "已取消导出。" };
    zipNeedsExclusiveWrite = !choice.filePath.toLowerCase().endsWith(".zip");
    destination = zipNeedsExclusiveWrite ? `${choice.filePath}.zip` : choice.filePath;
  }
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "openaccountancy-reports-"));
  let copied = 0;
  try {
    const zip = new JSZip();
    for (const item of data) {
      for (const format of options.formats) {
        const fileName = `${item.name}.${format}`;
        const file = path.join(temp, fileName);
        await generate(item, format, file);
        if (options.destination === "zip") zip.file(fileName, await fs.readFile(file));
        else {
          await fs.copyFile(file, path.join(destination, fileName), constants.COPYFILE_EXCL);
          copied++;
        }
      }
    }
    if (options.destination === "zip") await fs.writeFile(destination, await zip.generateAsync({ type: "nodebuffer" }),
      zipNeedsExclusiveWrite ? { flag: "wx" } : undefined);
    return { ok: true, message: `已导出至 ${destination}` };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`导出失败${copied ? `，已有 ${copied} 个文件导出至 ${destination}` : ""}：${detail}`);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
