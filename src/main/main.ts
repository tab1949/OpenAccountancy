import fs from "node:fs";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import type { OpenDialogOptions, SaveDialogOptions } from "electron";
import Database from "better-sqlite3";
import { DatabaseService } from "./database";
import { loadStandardSubjects } from "./accountingSubjects";
import { assignVoucherDetailAccount, createAccountForVoucherDetail, createFlatAccountForVoucherDetail, deleteChartAccount, listChartAccounts, listUnmappedDetails, migrateVoucherAccountCodes, saveChartAccount } from "./chartAccounts";
import { queryAdvanceReceipts, queryLedger, queryPrepayments } from "./ledgers";
import { generateCarryForwardVouchers, getCarryForwardAccounts } from "./carryForward";
import { exportLedger } from "./ledgerExport";
import { exportVouchers } from "./voucherExport";
import { createBalanceSheet, getBalanceSheet, reopenBalanceSheet, saveBalanceSheet } from "./balanceSheetReports";
import { exportBalanceSheet } from "./balanceSheetExport";
import type { BalanceSheetReport } from "../common/balanceSheet";
import type {
  FlowStatementInterestAccountId, FlowStatementInterestAccountMappings, FlowStatementKind, FlowStatementReport
} from "../common/flowStatements";
import { formatPeriodRange } from "../common/accountingPeriod";
import {
  getFlowStatement, getFlowStatementInterestAccountMappings, createFlowStatement, saveFlowStatement,
  saveFlowStatementInterestAccountMapping, reopenFlowStatement
} from "./flowStatementReports";
import { exportFlowStatement } from "./flowStatementExport";
import { deleteReport, finalizeReport, queryReports, renameReport } from "./reportQuery";
import { exportReports } from "./reportExport";
import {
  addFiscalYear,
  closeFiscalPeriod,
  ensureBooksetSettingsSchema,
  getBooksetSettings,
  getCurrentAccountingPeriod,
  initializeBooksetSettings,
  saveBooksetSettings,
  selectAccountingDate,
  updateFiscalPeriod
} from "./booksetSettings";
import {
  deleteVoucher,
  deleteVouchers,
  ensureVoucherSchema,
  getVoucher,
  getVoucherDetailSuggestions,
  listVoucherAccounts,
  postVouchers,
  reorderVouchers,
  unpostVouchers,
  saveVoucher,
  searchVouchers
} from "./vouchers";
import type {
  AppShellState,
  AuthSession,
  BackupBooksetPayload,
  BookkeepingPayload,
  BooksetSettings,
  BooksetOperationResult,
  BooksetSummary,
  ChangeOwnPasswordPayload,
  ChartAccountInput,
  CreateBooksetPayload,
  CreateUserPayload,
  DeleteUserPayload,
  ExportBooksetPackagePayload,
  InitSystemPayload,
  ImportBooksetPackagePayload,
  LoginPayload,
  LedgerExportFormat,
  LedgerQuery,
  PeriodKey,
  PeriodRange,
  ReportQueryRow,
  ReportBatchExportOptions,
  GenerateCarryForwardPayload,
  OpenBooksetByIdPayload,
  RecoverAccountPayload,
  RestoreBooksetBackupPayload,
  SaveBooksetSettingsPayload,
  SystemEntryState,
  TodoItem,
  UpdateUserPayload,
  UpdateFiscalPeriodPayload,
  VoucherBatchDeletePayload,
  VoucherExportOptions,
  VoucherInput,
  VoucherReorderPayload,
  VoucherSearchPayload
} from "../common/contracts";

let mainWindow: BrowserWindow | null = null;
let openedBookset: BooksetSummary | null = null;
let dbService: DatabaseService;
let hasDatabaseBeforeBootstrap = false;
let systemDbFilePath = "";
let backupTimer: NodeJS.Timeout | null = null;
let currentAuthSession: AuthSession = {
  isAuthenticated: false,
  userId: null,
  userName: "",
  displayName: "",
  role: null,
  permissions: []
};

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    backgroundColor: "#f1f3f5",
    title: "OpenAccountancy",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    window.loadURL(devServerUrl);
    window.webContents.openDevTools({ mode: "detach" });
  } else {
    window.loadFile(path.join(__dirname, "..", "..", "renderer", "index.html"));
  }

  return window;
}

function sanitizeSegment(input: string): string {
  const normalized = input.trim().toLowerCase().replace(/\s+/g, "_");
  const sanitized = normalized.replace(/[^a-z0-9_-]/g, "_");
  return sanitized.replace(/_+/g, "_").replace(/^_+|_+$/g, "") || "bookset";
}

function buildBooksetDbFileName(name: string, fiscalPeriod: string): string {
  return `${sanitizeSegment(name)}_${sanitizeSegment(fiscalPeriod)}.sqlite`;
}

function ensureUniqueFilePath(filePath: string): string {
  if (!fs.existsSync(filePath)) {
    return filePath;
  }

  const parsed = path.parse(filePath);
  return path.join(parsed.dir, `${parsed.name}_${Date.now()}${parsed.ext}`);
}

function ensureBooksetSchema(dbFilePath: string, booksetName: string, fiscalPeriod: string): void {
  const db = new Database(dbFilePath);
  const now = new Date().toISOString();
  db.exec(`
    CREATE TABLE IF NOT EXISTS bookset_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ledgers (
      ledger_id INTEGER PRIMARY KEY AUTOINCREMENT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reports (
      report_id INTEGER PRIMARY KEY AUTOINCREMENT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.prepare("INSERT OR REPLACE INTO bookset_meta (key, value) VALUES (?, ?)").run("bookset_name", booksetName);
  db.prepare("INSERT OR REPLACE INTO bookset_meta (key, value) VALUES (?, ?)").run("fiscal_period", fiscalPeriod);
  db.prepare("INSERT OR REPLACE INTO bookset_meta (key, value) VALUES (?, ?)").run("schema_version", "1");
  db.prepare("INSERT OR IGNORE INTO bookset_meta (key, value) VALUES (?, ?)").run("created_at", now);
  db.prepare("INSERT OR REPLACE INTO bookset_meta (key, value) VALUES (?, ?)").run("updated_at", now);
  ensureVoucherSchema(db);
  ensureBooksetSettingsSchema(db);
  db.close();
}

function readBooksetMeta(dbFilePath: string): { name: string; fiscalPeriod: string; bookCode?: string } {
  const fallback = { name: path.parse(dbFilePath).name, fiscalPeriod: "未设置期间" };

  try {
    const db = new Database(dbFilePath, { readonly: true, fileMustExist: true });
    const rows = db
      .prepare("SELECT key, value FROM bookset_meta WHERE key IN ('bookset_name', 'fiscal_period', 'book_code')")
      .all() as Array<{ key: string; value: string }>;
    db.close();

    const name = rows.find((item) => item.key === "bookset_name")?.value ?? fallback.name;
    const fiscalPeriod = rows.find((item) => item.key === "fiscal_period")?.value ?? fallback.fiscalPeriod;
    const bookCode = rows.find((item) => item.key === "book_code")?.value;
    return { name, fiscalPeriod, bookCode };
  } catch {
    return fallback;
  }
}

interface BooksetPackageV1 {
  version: 1;
  name: string;
  fiscalPeriod: string;
  sqliteFileName: string;
  exportedAt: string;
  sqliteBase64: string;
}

function writeBooksetPackage(bookset: BooksetSummary, destinationPath: string): void {
  if (!fs.existsSync(bookset.filePath)) {
    throw new Error("账套数据库文件不存在，无法打包。");
  }

  const raw = fs.readFileSync(bookset.filePath);
  const payload: BooksetPackageV1 = {
    version: 1,
    name: bookset.name,
    fiscalPeriod: bookset.fiscalPeriod,
    sqliteFileName: path.basename(bookset.filePath),
    exportedAt: new Date().toISOString(),
    sqliteBase64: raw.toString("base64")
  };

  const packed = gzipSync(Buffer.from(JSON.stringify(payload), "utf-8"));
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.writeFileSync(destinationPath, packed);
}

function markBackupCompleted(bookset: BooksetSummary): void {
  if (fs.existsSync(bookset.filePath)) {
    const db = new Database(bookset.filePath);
    try {
      const row = db.prepare("SELECT setting_value FROM bookset_settings WHERE setting_key = 'backup'").get() as { setting_value: string } | undefined;
      if (row) {
        const backup = JSON.parse(row.setting_value) as Record<string, unknown>;
        backup.lastBackupAt = new Date().toISOString();
        db.prepare("UPDATE bookset_settings SET setting_value = ? WHERE setting_key = 'backup'").run(JSON.stringify(backup));
      }
    } finally {
      db.close();
    }
  }
}

function createSafetySnapshot(bookset: BooksetSummary, reason: string): string {
  const backupDirectory = path.join(app.getPath("userData"), "backups");
  fs.mkdirSync(backupDirectory, { recursive: true });
  const safeName = sanitizeSegment(bookset.name);
  const destination = path.join(backupDirectory, `${safeName}-${reason}-${Date.now()}.oabk`);
  writeBooksetPackage(bookset, destination);
  markBackupCompleted(bookset);
  return destination;
}

function runScheduledBackups(): void {
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  for (const bookset of dbService.listBooksets()) {
    if (!fs.existsSync(bookset.filePath)) continue;
    const db = new Database(bookset.filePath);
    try {
      const row = db.prepare("SELECT setting_value FROM bookset_settings WHERE setting_key = 'backup'").get() as { setting_value: string } | undefined;
      if (!row) continue;
      const backup = JSON.parse(row.setting_value) as { path?: string; frequencyDays?: number; time?: string; lastBackupAt?: string };
      if (!backup.path?.trim() || backup.time !== time || !Number.isInteger(backup.frequencyDays) || (backup.frequencyDays ?? 0) < 1) continue;
      const lastAt = backup.lastBackupAt ? Date.parse(backup.lastBackupAt) : 0;
      if (lastAt && now.getTime() - lastAt < (backup.frequencyDays! * 86_400_000)) continue;

      fs.mkdirSync(backup.path, { recursive: true });
      const fileName = `${sanitizeSegment(bookset.name)}-${now.toISOString().replace(/[:.]/g, "-")}.oabk`;
      writeBooksetPackage(bookset, path.join(backup.path, fileName));
      backup.lastBackupAt = now.toISOString();
      db.prepare("UPDATE bookset_settings SET setting_value = ? WHERE setting_key = 'backup'").run(JSON.stringify(backup));
    } catch (error) {
      console.error(`自动备份账套失败（${bookset.name}）：`, error);
    } finally {
      db.close();
    }
  }
}

function readBooksetPackage(packagePath: string): BooksetPackageV1 {
  if (!fs.existsSync(packagePath)) {
    throw new Error("压缩包文件不存在。");
  }

  const packed = fs.readFileSync(packagePath);
  const json = gunzipSync(packed).toString("utf-8");
  const payload = JSON.parse(json) as BooksetPackageV1;

  if (payload.version !== 1 || !payload.sqliteBase64) {
    throw new Error("不支持的账套压缩包格式。");
  }

  return payload;
}

function ensurePackageExtension(filePath: string): string {
  return filePath.endsWith(".oabk") ? filePath : `${filePath}.oabk`;
}

function resolveBooksetDirectory(): string {
  if (!systemDbFilePath.trim()) {
    throw new Error("系统数据库路径未就绪，请重启后重试。");
  }

  return path.dirname(systemDbFilePath);
}

function composeTodoItems(): TodoItem[] {
  if (!openedBookset) {
    return [];
  }

  return [
    { id: "pending-voucher-review", title: "待审核凭证", priority: "high" },
    { id: "pending-posting", title: "待过账凭证", priority: "medium" },
    { id: "pending-period-close", title: "待期末结账", priority: "high" }
  ];
}

function toEntryState(): SystemEntryState {
  const initialized = dbService.isInitialized();
  return {
    hasDatabase: hasDatabaseBeforeBootstrap,
    mode: initialized ? "login" : "init",
    initialized
  };
}

function ensureAuthenticated(): { ok: true } | { ok: false; message: string } {
  if (!currentAuthSession.isAuthenticated || currentAuthSession.userId === null) {
    return { ok: false, message: "请先登录。" };
  }
  return { ok: true };
}

function ensureAdministrator(): { ok: true } | { ok: false; message: string } {
  if (!currentAuthSession.isAuthenticated || currentAuthSession.role !== "admin") {
    return { ok: false, message: "此操作仅限管理员执行。" };
  }
  return { ok: true };
}

function withActiveBookset<T>(operation: (db: Database.Database) => T): T | null {
  if (!openedBookset || !fs.existsSync(openedBookset.filePath)) {
    return null;
  }

  const db = new Database(openedBookset.filePath);
  db.pragma("foreign_keys = ON");
  try {
    const standard = db.prepare("SELECT value FROM bookset_meta WHERE key = 'accounting_standard_code'").get() as { value: string } | undefined;
    ensureVoucherSchema(db, loadStandardSubjects(standard?.value ?? "ASBE_2006"));
    migrateVoucherAccountCodes(db);
    return operation(db);
  } finally {
    db.close();
  }
}

function createShellState(): AppShellState {
  const bookCode = openedBookset ? dbService.getBookCode(openedBookset.id) : null;
  const activeBooksetLabel = openedBookset
    ? `${openedBookset.name}${bookCode ? `(${bookCode})` : ""}`
    : "未打开账套";

  return {
    appName: "OpenAccountancy",
    version: app.getVersion(),
    hasOpenedBookset: openedBookset !== null,
    activeBooksetId: openedBookset?.id ?? null,
    activeBooksetLabel,
    currentAccountingPeriod: openedBookset ? withActiveBookset((db) => getCurrentAccountingPeriod(db)) : null,
    todoItems: composeTodoItems()
  };
}

function registerIpcHandlers(): void {
  ipcMain.handle("app:ping", () => "pong");
  ipcMain.handle("app:entry-state", () => toEntryState());
  ipcMain.handle("app:shell-state", () => createShellState());

  ipcMain.handle("auth:init-system", (_event, payload: InitSystemPayload) => {
    return dbService.initSystem(payload);
  });

  ipcMain.handle("auth:login", (_event, payload: LoginPayload) => {
    const result = dbService.login(payload.userName, payload.password);
    if (result.ok && result.user) {
      currentAuthSession = {
        isAuthenticated: true,
        userId: result.user.userId,
        userName: result.user.userName,
        displayName: result.user.displayName,
        role: result.user.role,
        permissions: result.user.permissions
      };
    }

    return {
      ok: result.ok,
      message: result.message,
      remainingAttempts: result.remainingAttempts
    };
  });

  ipcMain.handle("auth:logout", () => {
    if (openedBookset) {
      dbService.closeBooksetById(openedBookset.id);
    }
    openedBookset = null;
    currentAuthSession = {
      isAuthenticated: false,
      userId: null,
      userName: "",
      displayName: "",
      role: null,
      permissions: []
    };
  });

  ipcMain.handle("auth:session", () => currentAuthSession);
  ipcMain.handle("auth:recover-questions", () => dbService.getRecoverSecurityQuestions());
  ipcMain.handle("auth:recover", (_event, payload: RecoverAccountPayload) => dbService.recoverAccount(payload));
  ipcMain.handle("auth:change-own-password", (_event, payload: ChangeOwnPasswordPayload) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }

    return dbService.changeOwnPassword(currentAuthSession.userId!, payload.oldPassword, payload.newPassword);
  });

  ipcMain.handle("user:permission-defs", () => dbService.listPermissionDefinitions());

  ipcMain.handle("user:list", () => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return [];
    }
    return dbService.listUsers();
  });

  ipcMain.handle("user:create", (_event, payload: CreateUserPayload) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }
    return dbService.createUser(
      {
        userId: currentAuthSession.userId!,
        userName: currentAuthSession.userName,
        displayName: currentAuthSession.displayName,
        role: currentAuthSession.role!,
        permissions: currentAuthSession.permissions
      },
      payload
    );
  });

  ipcMain.handle("user:update", (_event, payload: UpdateUserPayload) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }
    return dbService.updateUser(
      {
        userId: currentAuthSession.userId!,
        userName: currentAuthSession.userName,
        displayName: currentAuthSession.displayName,
        role: currentAuthSession.role!,
        permissions: currentAuthSession.permissions
      },
      payload
    );
  });

  ipcMain.handle("user:delete", (_event, payload: DeleteUserPayload) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }
    return dbService.deleteUser(
      {
        userId: currentAuthSession.userId!,
        userName: currentAuthSession.userName,
        displayName: currentAuthSession.displayName,
        role: currentAuthSession.role!,
        permissions: currentAuthSession.permissions
      },
      payload.userId
    );
  });

  ipcMain.handle("bookset:list", () => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return [];
    }

    return dbService.listBooksets();
  });

  ipcMain.handle("bookset:create", (_event, payload: CreateBooksetPayload): BooksetOperationResult => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }

    if (!payload.name.trim()) {
      return { ok: false, message: "账套名称不能为空。" };
    }
    if (!/^[A-Za-z0-9]{10}$/.test(payload.bookCode)) {
      return { ok: false, message: "账套号必须为 10 位字母或数字。" };
    }
    if (dbService.isBookCodeInUse(payload.bookCode)) {
      return { ok: false, message: "该账套号已存在。" };
    }
    if (!Number.isInteger(payload.fiscalYear) || payload.fiscalYear < 0 || payload.fiscalYear > 9999 ||
      !Number.isInteger(payload.fiscalPeriodNo) || payload.fiscalPeriodNo < 1 || payload.fiscalPeriodNo > 12) {
      return { ok: false, message: "启用期间必须为 0000 至 9999 年、01 至 12 月。" };
    }
    if (!["CNY", "HKD", "USD", "AUD", "EUR", "JPY", "SGD", "GBP", "CAD", "CHF"].includes(payload.baseCurrency)) {
      return { ok: false, message: "请选择有效的记账本位币。" };
    }
    if (!["ASBE_2006", "SBE_2011"].includes(payload.accountingStandard)) {
      return { ok: false, message: "请选择有效的会计准则。" };
    }

    try {
      const booksetDirectory = resolveBooksetDirectory();
      fs.mkdirSync(booksetDirectory, { recursive: true });

      const fiscalPeriod = `${String(payload.fiscalYear).padStart(4, "0")}年${String(payload.fiscalPeriodNo).padStart(2, "0")}期`;
      const baseName = `${payload.bookCode}.sqlite`;
      const dbFilePath = ensureUniqueFilePath(path.join(booksetDirectory, baseName));
      ensureBooksetSchema(dbFilePath, payload.name.trim(), fiscalPeriod);
      const booksetDb = new Database(dbFilePath);
      try {
        initializeBooksetSettings(booksetDb, payload);
        ensureVoucherSchema(booksetDb, loadStandardSubjects(payload.accountingStandard));
      } finally {
        booksetDb.close();
      }

      const registered = dbService.registerBookset(payload.name.trim(), fiscalPeriod, dbFilePath, payload.bookCode);
      const opened = dbService.openBooksetById(registered.id);
      if (!opened) {
        return { ok: false, message: "账套创建成功，但打开失败。" };
      }

      openedBookset = opened;
      return { ok: true, message: "账套创建并打开成功。", bookset: opened };
    } catch (error) {
      return { ok: false, message: (error as Error).message || "创建账套失败。" };
    }
  });

  ipcMain.handle("bookset:open", (_event, payload: OpenBooksetByIdPayload): BooksetOperationResult => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }

    try {
      const target = dbService.getBooksetById(payload.booksetId);
      if (!target) {
        return { ok: false, message: "未找到指定账套。" };
      }

      if (!fs.existsSync(target.filePath)) {
        return { ok: false, message: "账套数据库文件不存在，请先导入或修复路径。" };
      }

      const meta = readBooksetMeta(target.filePath);
      ensureBooksetSchema(target.filePath, meta.name, meta.fiscalPeriod);
      dbService.registerBookset(meta.name, meta.fiscalPeriod, target.filePath, meta.bookCode);

      const opened = dbService.openBooksetById(payload.booksetId);
      if (!opened) {
        return { ok: false, message: "打开账套失败。" };
      }

      openedBookset = opened;
      return { ok: true, message: "账套已打开。", bookset: opened };
    } catch (error) {
      return { ok: false, message: (error as Error).message || "打开账套失败。" };
    }
  });

  ipcMain.handle("bookset:close", (): BooksetOperationResult => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }

    if (!openedBookset) {
      return { ok: false, message: "当前没有已打开的账套。" };
    }

    dbService.closeBooksetById(openedBookset.id);
    openedBookset = null;
    return { ok: true, message: "账套已关闭。" };
  });

  ipcMain.handle("bookset:import-package", (_event, payload: ImportBooksetPackagePayload): BooksetOperationResult => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }

    if (!payload.packagePath.trim() || !payload.targetDirectory.trim()) {
      return { ok: false, message: "请选择压缩包和导入目录。" };
    }

    try {
      const pkg = readBooksetPackage(payload.packagePath.trim());
      fs.mkdirSync(payload.targetDirectory.trim(), { recursive: true });

      const fileName = pkg.sqliteFileName.endsWith(".sqlite") ? pkg.sqliteFileName : `${pkg.sqliteFileName}.sqlite`;
      const sqlitePath = ensureUniqueFilePath(path.join(payload.targetDirectory.trim(), fileName));
      fs.writeFileSync(sqlitePath, Buffer.from(pkg.sqliteBase64, "base64"));

      ensureBooksetSchema(sqlitePath, pkg.name, pkg.fiscalPeriod);
      const meta = readBooksetMeta(sqlitePath);
      const registered = dbService.registerBookset(pkg.name, pkg.fiscalPeriod, sqlitePath, meta.bookCode);
      return { ok: true, message: "账套导入成功。", bookset: registered };
    } catch (error) {
      return { ok: false, message: (error as Error).message || "导入失败。" };
    }
  });

  ipcMain.handle("bookset:export-package", (_event, payload: ExportBooksetPackagePayload): BooksetOperationResult => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }

    if (!payload.destinationPath.trim()) {
      return { ok: false, message: "请选择导出文件路径。" };
    }

    const target = dbService.getBooksetById(payload.booksetId);
    if (!target) {
      return { ok: false, message: "未找到目标账套。" };
    }

    try {
      writeBooksetPackage(target, ensurePackageExtension(payload.destinationPath.trim()));
      return { ok: true, message: "账套导出成功。", bookset: target };
    } catch (error) {
      return { ok: false, message: (error as Error).message || "导出失败。" };
    }
  });

  ipcMain.handle("bookset:backup", (_event, payload: BackupBooksetPayload): BooksetOperationResult => {
    const auth = ensureAdministrator();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }

    if (!openedBookset) {
      return { ok: false, message: "请先打开账套。" };
    }

    if (!payload.destinationPath.trim()) {
      return { ok: false, message: "请选择备份文件路径。" };
    }

    try {
      writeBooksetPackage(openedBookset, ensurePackageExtension(payload.destinationPath.trim()));
      markBackupCompleted(openedBookset);
      return { ok: true, message: "账套备份成功。", bookset: openedBookset };
    } catch (error) {
      return { ok: false, message: (error as Error).message || "备份失败。" };
    }
  });

  ipcMain.handle("bookset:restore-backup", (_event, payload: RestoreBooksetBackupPayload): BooksetOperationResult => {
    const auth = ensureAdministrator();
    if (!auth.ok) {
      return { ok: false, message: auth.message };
    }

    if (!payload.packagePath.trim()) {
      return { ok: false, message: "请选择备份压缩包。" };
    }

    const target = dbService.getBooksetById(payload.booksetId);
    if (!target) {
      return { ok: false, message: "未找到目标账套。" };
    }

    try {
      const pkg = readBooksetPackage(payload.packagePath.trim());
      createSafetySnapshot(target, "before-restore");
      fs.writeFileSync(target.filePath, Buffer.from(pkg.sqliteBase64, "base64"));
      ensureBooksetSchema(target.filePath, pkg.name, pkg.fiscalPeriod);
      const registered = dbService.registerBookset(pkg.name, pkg.fiscalPeriod, target.filePath);

      if (openedBookset && openedBookset.id === registered.id) {
        openedBookset = registered;
      }

      return { ok: true, message: "账套备份恢复成功。", bookset: registered };
    } catch (error) {
      return { ok: false, message: (error as Error).message || "恢复失败。" };
    }
  });

  ipcMain.handle("bookset:reinitialize", (): { ok: boolean; message: string } => {
    const auth = ensureAdministrator();
    if (!auth.ok) return auth;
    if (!openedBookset) return { ok: false, message: "当前没有打开的账套。" };

    const target = openedBookset;
    try {
      const backupPath = createSafetySnapshot(target, "before-reinitialize");
      dbService.closeBooksetById(target.id);
      for (const suffix of ["", "-wal", "-shm"]) {
        const filePath = `${target.filePath}${suffix}`;
        if (fs.existsSync(filePath)) fs.rmSync(filePath);
      }
      dbService.deleteBooksetRecord(target.id);
      openedBookset = null;
      return { ok: true, message: `账套已清空。安全备份：${backupPath}` };
    } catch (error) {
      return { ok: false, message: (error as Error).message || "重新初始化失败。" };
    }
  });

  ipcMain.handle("dialog:pick-directory", async (): Promise<string | null> => {
    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined;

    const options: OpenDialogOptions = {
      properties: ["openDirectory", "createDirectory"]
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle("dialog:pick-package-file", async (): Promise<string | null> => {
    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined;

    const options: OpenDialogOptions = {
      properties: ["openFile"],
      filters: [{ name: "账套压缩包", extensions: ["oabk"] }]
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle("dialog:pick-package-save-path", async (_event, defaultFileName: string): Promise<string | null> => {
    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined;

    const options: SaveDialogOptions = {
      defaultPath: ensurePackageExtension(defaultFileName || "bookset-backup.oabk"),
      filters: [{ name: "账套压缩包", extensions: ["oabk"] }]
    };
    const result = owner
      ? await dialog.showSaveDialog(owner, options)
      : await dialog.showSaveDialog(options);

    if (result.canceled || !result.filePath) {
      return null;
    }
    return result.filePath;
  });

  ipcMain.handle("bookset:recent", () => {
    const auth = ensureAuthenticated();
    if (!auth.ok) {
      return [];
    }
    return dbService.listRecentBooksets();
  });

  ipcMain.handle("bookset-settings:get", () => {
    return withActiveBookset((db) => getBooksetSettings(db)) ?? null;
  });

  ipcMain.handle("bookset:select-accounting-date", (_event, date: string) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    if (typeof date !== "string") return { ok: false, message: "请选择有效日期。" };
    const result = withActiveBookset((db) => selectAccountingDate(db, date));
    if (result?.ok && openedBookset) {
      const current = withActiveBookset((db) => getCurrentAccountingPeriod(db));
      if (current) {
        const period = `${String(current.year).padStart(4, "0")}年${String(current.periodNo).padStart(2, "0")}期`;
        dbService.updateBooksetDisplay(openedBookset.id, openedBookset.name, period);
        openedBookset = { ...openedBookset, fiscalPeriod: period };
      }
    }
    return result ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("bookset-settings:save", (_event, payload: SaveBooksetSettingsPayload) => {
    const result = withActiveBookset((db) => saveBooksetSettings(db, payload));
    if (result?.ok && openedBookset) {
      dbService.updateBooksetDisplay(openedBookset.id, payload.identity.companyName, openedBookset.fiscalPeriod);
      openedBookset = { ...openedBookset, name: payload.identity.companyName };
    }
    return result ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("bookset-settings:update-period", (_event, payload: UpdateFiscalPeriodPayload) => {
    const result = withActiveBookset((db) => updateFiscalPeriod(db, payload));
    return result ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("bookset-settings:add-year", (_event, year: number) => {
    const result = withActiveBookset((db) => addFiscalYear(db, year));
    return result ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("bookset-settings:close-period", (_event, year: number, periodNo: number) => {
    const result = withActiveBookset((db) => closeFiscalPeriod(db, year, periodNo));
    if (result?.ok && openedBookset) {
      const db = new Database(openedBookset.filePath, { readonly: true });
      try {
        const period = db.prepare("SELECT value FROM bookset_meta WHERE key = 'fiscal_period'").get() as { value: string } | undefined;
        if (period) {
          dbService.updateBooksetDisplay(openedBookset.id, openedBookset.name, period.value);
          openedBookset = { ...openedBookset, fiscalPeriod: period.value };
        }
      } finally {
        db.close();
      }
    }
    return result ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("voucher:accounts", (_event, keyword = "") => {
    return withActiveBookset((db) => listVoucherAccounts(db, keyword)) ?? [];
  });

  ipcMain.handle("chart:list", () => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    const result = withActiveBookset((db) => listChartAccounts(db));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("chart:save", (_event, input: ChartAccountInput, originalCode?: string) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    return withActiveBookset((db) => saveChartAccount(db, input, originalCode)) ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("chart:create-for-detail", (_event, rootCode: string, detail: string, input: ChartAccountInput, voucherIds: number[]) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    return withActiveBookset((db) => createAccountForVoucherDetail(db, rootCode, detail, input, voucherIds)) ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("chart:create-flat-for-detail", (_event, rootCode: string, detail: string, voucherIds: number[]) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    return withActiveBookset((db) => createFlatAccountForVoucherDetail(db, rootCode, detail, voucherIds)) ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("chart:delete", (_event, code: string) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    return withActiveBookset((db) => deleteChartAccount(db, code)) ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("chart:unmapped", (_event, voucherIds?: number[]) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    const result = withActiveBookset((db) => listUnmappedDetails(db, voucherIds));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("chart:assign-detail", (_event, rootCode: string, detail: string, accountCode: string, voucherIds: number[]) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    return withActiveBookset((db) => db.transaction(() => assignVoucherDetailAccount(db, rootCode, detail, accountCode, voucherIds))()) ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("ledger:query", (_event, query: LedgerQuery) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    const result = withActiveBookset((db) => queryLedger(db, query));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("prepayment:query", (_event, from: PeriodKey, to: PeriodKey) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    const result = withActiveBookset((db) => queryPrepayments(db, from, to));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("advance-receipt:query", (_event, from: PeriodKey, to: PeriodKey) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    const result = withActiveBookset((db) => queryAdvanceReceipts(db, from, to));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("report:query", (_event, booksetId: number, range: PeriodRange) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset || openedBookset.id !== booksetId) throw new Error("账套已切换，请重新查询。");
    const result = withActiveBookset((db) => queryReports(db, booksetId, range));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("report:delete", (_event, report: ReportQueryRow) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset || !report || report.booksetId !== openedBookset.id) throw new Error("账套已切换，请重新查询。");
    const result = withActiveBookset((db) => { deleteReport(db, report); return true; });
    if (!result) throw new Error("请先打开账套。");
  });

  ipcMain.handle("report:rename", (_event, report: ReportQueryRow, number: string) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset || !report || report.booksetId !== openedBookset.id) throw new Error("账套已切换，请重新查询。");
    const result = withActiveBookset((db) => renameReport(db, report, number));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("report:finalize", (_event, report: ReportQueryRow) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset || !report || report.booksetId !== openedBookset.id) throw new Error("账套已切换，请重新查询。");
    const result = withActiveBookset((db) => finalizeReport(db, report));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("report:export", async (_event, reports: ReportQueryRow[], options: ReportBatchExportOptions) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset || !Array.isArray(reports) || reports.some((row) => !row || row.booksetId !== openedBookset!.id)) {
      throw new Error("账套已切换，请重新查询。");
    }
    const result = withActiveBookset((db) => exportReports(db, reports, options, BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("balance-sheet:get", (_event, period: PeriodKey) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset) throw new Error("请先打开账套。");
    const id = openedBookset.id;
    const result = withActiveBookset((db) => ({ report: getBalanceSheet(db, id, period) }));
    if (!result) throw new Error("请先打开账套。");
    return result.report;
  });

  ipcMain.handle("balance-sheet:create", (_event, period: PeriodKey) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset) throw new Error("请先打开账套。");
    const result = withActiveBookset((db) => createBalanceSheet(db, openedBookset!.id, period));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.on("balance-sheet:save", (event, report: BalanceSheetReport, final: boolean, reopen = false) => {
    try {
      const auth = ensureAuthenticated();
      if (!auth.ok) throw new Error(auth.message);
      if (!openedBookset || !report || report.booksetId !== openedBookset.id) throw new Error("账套已切换，无法保存报表。");
      if (typeof final !== "boolean" || typeof reopen !== "boolean") throw new Error("保存操作无效。");
      const saved = withActiveBookset((db) => saveBalanceSheet(db, report, final, reopen));
      if (!saved) throw new Error("请先打开账套。");
      event.returnValue = { ok: true, message: final ? "报表已入库。" : "草稿已保存。", report: saved };
    } catch (error) {
      event.returnValue = { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle("balance-sheet:reopen", (_event, report: BalanceSheetReport) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset || !report || report.booksetId !== openedBookset.id) throw new Error("账套已切换，请重新加载报表。");
    const result = withActiveBookset((db) => reopenBalanceSheet(db, report));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("flow-statement:get", (_event, kind: FlowStatementKind, period: PeriodRange) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset) throw new Error("请先打开账套。");
    const id = openedBookset.id;
    const result = withActiveBookset((db) => ({ report: getFlowStatement(db, id, kind, period) }));
    if (!result) throw new Error("请先打开账套。");
    return result.report;
  });
  ipcMain.handle("flow-statement:interest-mappings:get", () => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    const result = withActiveBookset((db) => getFlowStatementInterestAccountMappings(db));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });
  ipcMain.handle("flow-statement:interest-mappings:save", (_event, itemId: FlowStatementInterestAccountId, accountCode: string) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    const result = withActiveBookset((db) => saveFlowStatementInterestAccountMapping(db, itemId, accountCode));
    if (result === null) throw new Error("请先打开账套。");
  });
  ipcMain.handle("flow-statement:create", (_event, kind: FlowStatementKind, period: PeriodRange,
    interestMappings: FlowStatementInterestAccountMappings, previousRange?: PeriodRange) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset) throw new Error("请先打开账套。");
    const id = openedBookset.id;
    const result = withActiveBookset((db) => createFlowStatement(db, id, kind, period, interestMappings, previousRange));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });
  ipcMain.on("flow-statement:save", (event, report: FlowStatementReport, final: boolean, reopen = false) => {
    try {
      const auth = ensureAuthenticated();
      if (!auth.ok) throw new Error(auth.message);
      if (!openedBookset || !report || report.booksetId !== openedBookset.id) throw new Error("账套已切换，无法保存报表。");
      if (typeof final !== "boolean" || typeof reopen !== "boolean") throw new Error("保存操作无效。");
      const saved = withActiveBookset((db) => saveFlowStatement(db, report, final, reopen));
      if (!saved) throw new Error("请先打开账套。");
      event.returnValue = { ok: true, message: final ? "报表已入库。" : "草稿已保存。", report: saved };
    } catch (error) { event.returnValue = { ok: false, message: error instanceof Error ? error.message : String(error) }; }
  });
  ipcMain.handle("flow-statement:reopen", (_event, report: FlowStatementReport) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset || !report || report.booksetId !== openedBookset.id) throw new Error("账套已切换，请重新加载报表。");
    const result = withActiveBookset((db) => reopenFlowStatement(db, report));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });
  ipcMain.handle("flow-statement:export", async (_event, report: FlowStatementReport, period: PeriodRange, format: "pdf" | "xlsx") => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    if (!openedBookset || !report || openedBookset.id !== report.booksetId) return { ok: false, message: "账套已切换，请重新加载报表。" };
    if (report.kind !== "income" && report.kind !== "cashflow") return { ok: false, message: "报表类型无效。" };
    try {
      const data = withActiveBookset((db) => {
        const existing = getFlowStatement(db, report.booksetId, report.kind, period);
        const settings = getBooksetSettings(db);
        const from = settings.periods.items.find((item) => item.year === period.from.year && item.periodNo === period.from.periodNo);
        const to = settings.periods.items.find((item) => item.year === period.to.year && item.periodNo === period.to.periodNo);
        if (!existing || !from || !to) throw new Error("报表或会计期间不存在。");
        if (existing.revision !== report.revision || existing.standard !== report.standard ||
            existing.kind !== report.kind || existing.range.from.year !== report.range.from.year ||
            existing.range.from.periodNo !== report.range.from.periodNo || existing.range.to.year !== report.range.to.year ||
            existing.range.to.periodNo !== report.range.to.periodNo) throw new Error("报表已被修改，请重新加载。");
        if (period.from.year !== report.range.from.year || period.from.periodNo !== report.range.from.periodNo ||
            period.to.year !== report.range.to.year || period.to.periodNo !== report.range.to.periodNo) {
          throw new Error("导出期间与报表不一致。");
        }
        return { report, company: settings.identity.companyName, currency: settings.identity.baseCurrency,
          periodLabel: formatPeriodRange(period), date: to.endDate };
      });
      if (!data) throw new Error("请先打开账套。");
      return await exportFlowStatement(data.report, data.company, data.currency, data.periodLabel, data.date,
        format, BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined);
    } catch (error) { return { ok: false, message: `导出失败：${error instanceof Error ? error.message : String(error)}` }; }
  });

  ipcMain.handle("balance-sheet:export", async (_event, report: BalanceSheetReport, period: PeriodRange, format: "pdf" | "xlsx") => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    if (!openedBookset || !report || openedBookset.id !== report.booksetId) return { ok: false, message: "账套已切换，请重新加载报表。" };
    try {
      const data = withActiveBookset((db) => {
        const existing = getBalanceSheet(db, report.booksetId, period.to);
        const settings = getBooksetSettings(db);
        const from = settings.periods.items.find((item) => item.year === period.from.year && item.periodNo === period.from.periodNo);
        const to = settings.periods.items.find((item) => item.year === period.to.year && item.periodNo === period.to.periodNo);
        if (!existing || !from || !to) throw new Error("报表或会计期间不存在。");
        if (existing.revision !== report.revision || existing.standard !== report.standard ||
            existing.year !== report.year || existing.periodNo !== report.periodNo) throw new Error("报表已被修改，请重新加载。");
        if (period.to.year !== report.year || period.to.periodNo !== report.periodNo) throw new Error("导出期间与报表不一致。");
        return { report, company: settings.identity.companyName, currency: settings.identity.baseCurrency,
          periodLabel: formatPeriodRange(period), date: to.endDate };
      });
      if (!data) throw new Error("请先打开账套。");
      return await exportBalanceSheet(data.report, data.company, data.currency, data.periodLabel, data.date,
        format, BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined);
    } catch (error) {
      return { ok: false, message: `导出失败：${error instanceof Error ? error.message : String(error)}` };
    }
  });

  ipcMain.handle("carry:accounts", (_event, year: number, periodNo: number) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    const result = withActiveBookset((db) => getCarryForwardAccounts(db, year, periodNo));
    if (!result) throw new Error("请先打开账套。");
    return result;
  });

  ipcMain.handle("carry:generate", (_event, payload: GenerateCarryForwardPayload) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return { ...auth, voucherIds: [] };
    return withActiveBookset((db) => generateCarryForwardVouchers(db, payload)) ??
      { ok: false, message: "请先打开账套。", voucherIds: [] };
  });

  ipcMain.handle("ledger:export", async (_event, query: LedgerQuery, format: LedgerExportFormat) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    if (!["pdf", "xlsx", "csv"].includes(format)) return { ok: false, message: "导出格式无效。" };
    try {
      const data = withActiveBookset((db) => ({ result: queryLedger(db, query), indentStyle: getBooksetSettings(db).accountStructure.indentStyle }));
      if (!data) return { ok: false, message: "请先打开账套。" };
      return await exportLedger(query, data.result, format, BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined, data.indentStyle);
    } catch (error) {
      return { ok: false, message: `导出失败：${error instanceof Error ? error.message : String(error)}` };
    }
  });

  ipcMain.handle("voucher:detail-suggestions", (_event, accountCode: string) => {
    return withActiveBookset((db) => getVoucherDetailSuggestions(db, accountCode)) ?? [];
  });

  ipcMain.handle("voucher:search", (_event, payload: VoucherSearchPayload) => {
    return withActiveBookset((db) => searchVouchers(db, payload)) ?? [];
  });

  ipcMain.handle("voucher:search-with-bookset", (_event, payload: VoucherSearchPayload) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) throw new Error(auth.message);
    if (!openedBookset) throw new Error("请先打开账套。");
    const booksetId = openedBookset.id;
    const records = withActiveBookset((db) => searchVouchers(db, payload));
    if (!records) throw new Error("请先打开账套。");
    return { booksetId, records };
  });

  ipcMain.handle("voucher:get", (_event, voucherId: number) => {
    return withActiveBookset((db) => getVoucher(db, voucherId)) ?? null;
  });

  ipcMain.handle("voucher:reorder", (_event, payload: VoucherReorderPayload) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    if (!payload || !Number.isSafeInteger(payload.booksetId) || payload.booksetId <= 0) {
      return { ok: false, message: "请选择有效的凭证。" };
    }
    if (!openedBookset || openedBookset.id !== payload.booksetId) {
      return { ok: false, message: "账套已切换，请重新查询凭证。" };
    }
    return withActiveBookset((db) => reorderVouchers(db, payload.first, payload.second)) ??
      { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("voucher:export", async (_event, voucherIds: number[], options: VoucherExportOptions) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return auth;
    if (!Array.isArray(voucherIds) || voucherIds.length === 0 ||
      voucherIds.some((id) => !Number.isSafeInteger(id) || id <= 0) || new Set(voucherIds).size !== voucherIds.length) {
      return { ok: false, message: "请选择有效的凭证。" };
    }
    if (!options || (options.format !== "pdf" && options.format !== "xlsx") ||
      (options.format === "xlsx" && options.layout !== "list" && options.layout !== "voucher") ||
      typeof options.showAttachmentCount !== "boolean" || typeof options.blankAttachmentCount !== "boolean") {
      return { ok: false, message: "导出格式无效。" };
    }
    try {
      const records = withActiveBookset((db) => voucherIds.map((id) => {
        const record = getVoucher(db, id);
        if (!record) throw new Error(`凭证 ${id} 不存在，请重新查询。`);
        return record;
      }));
      if (!records) return { ok: false, message: "请先打开账套。" };
      return await exportVouchers(records, options, BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined);
    } catch (error) {
      return { ok: false, message: `导出失败：${error instanceof Error ? error.message : String(error)}` };
    }
  });

  ipcMain.handle("voucher:save", (_event, payload: VoucherInput, confirmUnpost = false) => {
    const result = withActiveBookset((db) => saveVoucher(db, payload, confirmUnpost));
    return result ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("voucher:delete", (_event, voucherId: number, confirmUnpost = false) => {
    const result = withActiveBookset((db) => deleteVoucher(db, voucherId, confirmUnpost));
    return result ?? { ok: false, message: "请先打开账套。" };
  });

  ipcMain.handle("voucher:delete-many", (_event, payload: VoucherBatchDeletePayload, confirmUnpost = false) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return { ...auth, affectedCount: 0 };
    if (!payload || !Array.isArray(payload.voucherIds) || !Number.isSafeInteger(payload.booksetId) ||
      payload.booksetId <= 0 || typeof confirmUnpost !== "boolean") {
      return { ok: false, message: "请选择有效的凭证。", affectedCount: 0 };
    }
    if (!openedBookset || openedBookset.id !== payload.booksetId) {
      return { ok: false, message: "账套已切换，请重新查询凭证。", affectedCount: 0 };
    }
    return withActiveBookset((db) => deleteVouchers(db, payload.voucherIds, confirmUnpost)) ??
      { ok: false, message: "请先打开账套。", affectedCount: 0 };
  });

  ipcMain.handle("voucher:post", (_event, payload: BookkeepingPayload) => {
    const result = withActiveBookset((db) => postVouchers(db, payload.voucherIds));
    return result ?? { ok: false, message: "请先打开账套。", affectedCount: 0 };
  });

  ipcMain.handle("voucher:unpost", (_event, payload: BookkeepingPayload) => {
    const auth = ensureAuthenticated();
    if (!auth.ok) return { ...auth, affectedCount: 0 };
    if (!payload || !Array.isArray(payload.voucherIds)) return { ok: false, message: "请选择有效的已记账凭证。", affectedCount: 0 };
    return withActiveBookset((db) => unpostVouchers(db, payload.voucherIds)) ?? { ok: false, message: "请先打开账套。", affectedCount: 0 };
  });

  ipcMain.handle("dialog:pick-voucher-attachments", async () => {
    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined;
    const options: OpenDialogOptions = {
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "原始凭证附件", extensions: ["pdf", "jpg", "jpeg", "png", "gif", "webp"] }]
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled) {
      return [];
    }
    return result.filePaths.map((filePath) => ({
      fileName: path.basename(filePath),
      filePath
    }));
  });
}

app.whenReady().then(() => {
  const dbPath = path.join(app.getPath("userData"), "data", "openaccountancy.db");
  systemDbFilePath = dbPath;
  hasDatabaseBeforeBootstrap = fs.existsSync(dbPath);
  dbService = new DatabaseService(dbPath);
  openedBookset = dbService.getOpenedBookset();

  registerIpcHandlers();
  mainWindow = createMainWindow();
  backupTimer = setInterval(runScheduledBackups, 30_000);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  if (backupTimer) clearInterval(backupTimer);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
