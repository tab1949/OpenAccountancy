const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const Database = require("better-sqlite3");
const JSZip = require("jszip");
const ExcelJS = require("exceljs");

test("batch export produces PDF and XLSX in a ZIP or directory without overwriting", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "report-query-test-"));
  const original = Module._load;
  let destination = directory;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return {
      dialog: {
        showOpenDialog: async () => ({ canceled: false, filePaths: [destination] }),
        showSaveDialog: async () => ({ canceled: false, filePath: destination })
      },
      BrowserWindow: class {
        constructor() { this.webContents = { printToPDF: async () => Buffer.from("%PDF-test") }; }
        async loadURL() {}
        destroy() {}
      }
    };
    return original.call(this, request, parent, isMain);
  };
  const db = new Database(":memory:");
  try {
    const { ensureBooksetSettingsSchema } = require("../dist/electron/main/booksetSettings.js");
    const { ensureVoucherSchema } = require("../dist/electron/main/vouchers.js");
    const { createFlowStatement } = require("../dist/electron/main/flowStatementReports.js");
    const { queryReports } = require("../dist/electron/main/reportQuery.js");
    const { exportReports } = require("../dist/electron/main/reportExport.js");
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.exec("INSERT INTO bookset_meta VALUES ('accounting_standard_code','ASBE_2006'), ('enable_fiscal_year','2026'), ('enable_fiscal_period_no','1')");
    ensureBooksetSettingsSchema(db); ensureVoucherSchema(db);
    db.exec("INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date) VALUES (2026,1,'2026-01-01','2026-01-31')");
    const period = { year: 2026, periodNo: 1 }, range = { from: period, to: period };
    createFlowStatement(db, 1, "cashflow", range);
    createFlowStatement(db, 1, "income", range);
    const rows = queryReports(db, 1, range);
    const options = { formats: ["pdf", "xlsx"], destination: "zip" };
    destination = path.join(directory, "reports.zip");
    assert.equal((await exportReports(db, rows, options)).ok, true);
    const zip = await JSZip.loadAsync(fs.readFileSync(destination));
    assert.deepEqual(Object.keys(zip.files).sort(), [
      "cashflow-2026-1-2026-1.pdf", "cashflow-2026-1-2026-1.xlsx",
      "income-2026-1-2026-1.pdf", "income-2026-1-2026-1.xlsx"
    ]);
    assert.equal(await zip.file("cashflow-2026-1-2026-1.pdf").async("string"), "%PDF-test");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await zip.file("income-2026-1-2026-1.xlsx").async("nodebuffer"));
    assert.ok(workbook.getWorksheet("利润表"));
    destination = directory;
    await exportReports(db, [rows[0]], { formats: ["xlsx"], destination: "directory" });
    await assert.rejects(exportReports(db, [rows[0]], { formats: ["xlsx"], destination: "directory" }), /导出失败/);
    await assert.rejects(exportReports(db, [{ ...rows[0], revision: 99 }], options), /已被修改/);
    await assert.rejects(exportReports(db, rows, { formats: [], destination: "zip" }), /导出选项无效/);
  } finally {
    db.close();
    Module._load = original;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
