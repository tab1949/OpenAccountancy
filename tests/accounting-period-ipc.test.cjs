const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

test("preload IPC selects accounting date and displays book name and code", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "openaccountancy-ipc-"));
  const handlers = new Map();
  let api;
  let service;
  const originalLoad = Module._load;
  const originalInterval = global.setInterval;
  const databaseModule = require("../dist/electron/main/database.js");
  const OriginalDatabaseService = databaseModule.DatabaseService;
  databaseModule.DatabaseService = class extends OriginalDatabaseService {
    constructor(...args) {
      super(...args);
      service = this;
    }
  };
  const electron = {
    app: {
      whenReady: () => Promise.resolve(),
      getPath: () => directory,
      getVersion: () => "test",
      on: () => {},
      quit: () => {}
    },
    BrowserWindow: class {
      static getAllWindows() { return []; }
      static getFocusedWindow() { return null; }
      constructor() { this.webContents = { openDevTools() {} }; }
      loadFile() {}
      loadURL() {}
    },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: () => {} },
    ipcRenderer: { invoke: async (name, ...args) => handlers.get(name)({}, ...args) },
    contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
    dialog: {}
  };
  Module._load = function (request, parent, isMain) {
    return request === "electron" ? electron : originalLoad.call(this, request, parent, isMain);
  };
  global.setInterval = () => ({ unref() {} });
  try {
    require("../dist/electron/main/main.js");
    await new Promise((resolve) => setImmediate(resolve));
    require("../dist/electron/preload/index.js");
    assert.equal((await api.deleteVouchers({ voucherIds: [1], booksetId: 1 })).ok, false);
    await assert.rejects(api.queryAdvanceReceipts({ year: 2026, periodNo: 11 }, { year: 2026, periodNo: 11 }));
    const initialized = await api.initSystem({
      dbStoragePath: directory,
      adminUserName: "admin",
      adminPassword: "password",
      securityQuestions: [1, 2, 3].map((number) => ({ question: `question${number}`, answer: `answer${number}` }))
    });
    assert.equal(initialized.ok, true);
    assert.equal((await api.login({ userName: "admin", password: "password" })).ok, true);
    const created = await api.createBookset({
      name: "测试公司", bookCode: "TEST000001", accountingStandard: "ASBE_2006",
      fiscalYear: 2026, fiscalPeriodNo: 11, baseCurrency: "CNY"
    });
    assert.equal(created.ok, true, created.message);
    assert.deepEqual((await api.queryAdvanceReceipts({ year: 2026, periodNo: 11 }, { year: 2026, periodNo: 11 })).rows, []);
    await assert.rejects(api.queryAdvanceReceipts({ year: 2026, periodNo: 12 }, { year: 2026, periodNo: 11 }), /有效的起止会计期间/);
    assert.equal((await api.getShellState()).activeBooksetLabel, "测试公司(TEST000001)");
    const selected = await api.selectAccountingDate("2026-12-05");
    assert.equal(selected.ok, true, selected.message);
    const shell = await api.getShellState();
    assert.equal(shell.activeBooksetLabel, "测试公司(TEST000001)");
    assert.equal(shell.currentAccountingPeriod.date, "2026-12-05");
    assert.equal(shell.currentAccountingPeriod.periodNo, 12);
    assert.equal(shell.currentAccountingPeriod.status, "open");
    const accounts = await api.listChartAccounts();
    assert.ok(accounts.some((account) => account.code === "1001" && account.category === "资产"));
    const lines = [
      { lineNo: 1, summary: "备用金", accountCode: "1001", accountName: "库存现金", detail: "备用金", debit: 10, credit: 0 },
      { lineNo: 2, summary: "付款", accountCode: "1002", accountName: "银行存款", detail: "", debit: 0, credit: 10 },
      ...Array.from({ length: 9 }, (_, index) => ({ lineNo: index + 3, summary: "", accountCode: "", accountName: "", detail: "", debit: 0, credit: 0 }))
    ];
    const saved = await api.saveVoucher({ voucherDate: "2026-11-05", lines, attachments: [] });
    assert.equal(saved.ok, true, saved.message);
    assert.equal((await api.postVouchers({ voucherIds: [saved.voucherId] })).ok, false);
    assert.equal((await api.listUnmappedDetails([saved.voucherId])).length, 1);
    const newAccount = await api.createAccountForVoucherDetail("1001", "备用金", { parentCode: "1001", code: "100101", name: "备用金", category: "资产", direction: "借或贷" }, [saved.voucherId]);
    assert.equal(newAccount.ok, true, newAccount.message);
    assert.equal((await api.listChartAccounts()).find((account) => account.code === "100101").direction, "借或贷");
    assert.ok((await api.listVoucherAccounts()).find((account) => account.accountCode === "1001").detailSuggestions.includes("备用金"));
    assert.equal((await api.listUnmappedDetails([saved.voucherId])).length, 0);
    assert.equal((await api.postVouchers({ voucherIds: [saved.voucherId] })).affectedCount, 1);
    const ledger = await api.queryLedger({ kind: "subsidiary", from: { year: 2026, periodNo: 11 }, to: { year: 2026, periodNo: 11 }, accountCode: "100101" });
    assert.equal(ledger.rows.find((row) => row.kind === "entry").debit, 10);
    const trial = await api.queryLedger({ kind: "trial-balance", from: { year: 2026, periodNo: 11 }, to: { year: 2026, periodNo: 11 }, rootsOnly: true });
    assert.equal(trial.balances.find((row) => row.code === "1002").closingCredit, 10);
    assert.equal((await api.unpostVouchers({ voucherIds: [saved.voucherId] })).affectedCount, 1);
    assert.equal((await api.getVoucher(saved.voucherId)).status, "draft");
    const afterUnpost = await api.queryLedger({ kind: "trial-balance", from: { year: 2026, periodNo: 11 }, to: { year: 2026, periodNo: 11 }, rootsOnly: true });
    assert.equal(afterUnpost.balances.find((row) => row.code === "1002").closingCredit, 0);
    assert.equal((await api.postVouchers({ voucherIds: [saved.voucherId] })).affectedCount, 1);
    const laterLines = lines.map((line) => line.lineNo === 1 ? { ...line, detailAccountCode: "100101" } : line);
    const later = await api.saveVoucher({ voucherDate: "2026-11-06", lines: laterLines, attachments: [] });
    assert.equal(later.ok, true, later.message);
    assert.deepEqual(await api.listUnmappedDetails([later.voucherId]), []);
    assert.equal((await api.postVouchers({ voucherIds: [later.voucherId] })).affectedCount, 1);
    const flatLines = lines.map((line) => line.lineNo === 1 ? { ...line, detail: "甲（乙）" } : line);
    const flatVoucher = await api.saveVoucher({ voucherDate: "2026-11-07", lines: flatLines, attachments: [] });
    assert.equal(flatVoucher.ok, true, flatVoucher.message);
    const flatAccount = await api.createFlatAccountForVoucherDetail("1001", "甲（乙）", [flatVoucher.voucherId]);
    assert.equal(flatAccount.ok, true, flatAccount.message);
    assert.equal((await api.listChartAccounts()).find((account) => account.name === "甲（乙）").code, "100102");
    assert.equal((await api.postVouchers({ voucherIds: [flatVoucher.voucherId] })).affectedCount, 1);
    const hierarchyLines = lines.map((line) => line.lineNo === 1 ? { ...line, detail: "上级-下级" } : line);
    const hierarchyVoucher = await api.saveVoucher({ voucherDate: "2026-11-08", lines: hierarchyLines, attachments: [] });
    assert.equal(hierarchyVoucher.ok, true, hierarchyVoucher.message);
    assert.equal((await api.saveChartAccount({ parentCode: "1001", code: "100103", name: "上级", category: "资产", direction: "借" })).ok, true);
    const hierarchyAccount = await api.createAccountForVoucherDetail("1001", "上级-下级",
      { parentCode: "100103", code: "10010301", name: "下级", category: "资产", direction: "借" }, [hierarchyVoucher.voucherId]);
    assert.equal(hierarchyAccount.ok, true, hierarchyAccount.message);
    assert.equal((await api.postVouchers({ voucherIds: [hierarchyVoucher.voucherId] })).affectedCount, 1);
    const deleteOne = await api.saveVoucher({ voucherDate: "2026-11-09", lines: laterLines, attachments: [] });
    const deleteTwo = await api.saveVoucher({ voucherDate: "2026-11-10", lines: laterLines, attachments: [] });
    const remaining = await api.saveVoucher({ voucherDate: "2026-11-11", lines: laterLines, attachments: [] });
    assert.equal(deleteOne.ok, true);
    assert.equal(deleteTwo.ok, true);
    assert.equal(remaining.ok, true);
    const originalNo = (await api.getVoucher(remaining.voucherId)).voucherNo;
    const scoped = await api.searchVouchersWithBookset({ dateFrom: "2026-11-09", dateTo: "2026-11-10" });
    assert.ok(scoped.records.some((voucher) => voucher.voucherId === deleteOne.voucherId));
    const orderEntry = (record) => ({ voucherId: record.voucherId, voucherDate: record.voucherDate, voucherNo: record.voucherNo });
    const firstOrder = orderEntry(await api.getVoucher(deleteOne.voucherId));
    const secondOrder = orderEntry(await api.getVoucher(deleteTwo.voucherId));
    const swap = { booksetId: scoped.booksetId, first: firstOrder, second: secondOrder };
    assert.match((await api.reorderVouchers({ ...swap, booksetId: scoped.booksetId + 1 })).message, /账套已切换/);
    assert.equal((await api.reorderVouchers(swap)).ok, true);
    assert.deepEqual(orderEntry(await api.getVoucher(deleteOne.voucherId)), { ...secondOrder, voucherId: deleteOne.voucherId });
    assert.deepEqual(orderEntry(await api.getVoucher(deleteTwo.voucherId)), { ...firstOrder, voucherId: deleteTwo.voucherId });
    assert.match((await api.reorderVouchers(swap)).message, /重新查询/);
    assert.match((await api.deleteVouchers({ voucherIds: [deleteOne.voucherId], booksetId: scoped.booksetId + 1 })).message, /账套已切换/);
    assert.equal((await api.deleteVouchers({ voucherIds: [deleteOne.voucherId, 99999], booksetId: scoped.booksetId })).affectedCount, 0);
    assert.ok(await api.getVoucher(deleteOne.voucherId));
    assert.equal((await api.deleteVouchers({ voucherIds: [deleteOne.voucherId, deleteTwo.voucherId], booksetId: scoped.booksetId })).affectedCount, 2);
    assert.equal(await api.getVoucher(deleteOne.voucherId), null);
    assert.equal(await api.getVoucher(deleteTwo.voucherId), null);
    assert.equal((await api.getVoucher(remaining.voucherId)).voucherNo, originalNo - 2);
    assert.equal((await api.deleteVoucher(remaining.voucherId)).ok, true);
    const closed = await api.closeFiscalPeriod(2026, 11);
    assert.equal(closed.ok, true, closed.message);
    assert.equal((await api.unpostVouchers({ voucherIds: [saved.voucherId] })).ok, false);
    assert.equal((await api.getVoucher(saved.voucherId)).status, "posted");
    assert.equal((await api.getShellState()).currentAccountingPeriod.status, "open");
    assert.equal((await api.selectAccountingDate("2026-11-05")).ok, true);
    const closedPeriod = (await api.getShellState()).currentAccountingPeriod;
    assert.equal(closedPeriod.periodNo, 11);
    assert.equal(closedPeriod.status, "closed");
    assert.equal((await api.selectAccountingDate("2026-12-05")).ok, true);
    assert.equal((await api.getShellState()).currentAccountingPeriod.status, "open");
    assert.equal((await api.selectAccountingDate("2027-01-01")).ok, false);
    assert.equal((await api.getShellState()).currentAccountingPeriod.date, "2026-12-05");
    const closedCurrent = await api.closeFiscalPeriod(2026, 12);
    assert.equal(closedCurrent.ok, true, closedCurrent.message);
    const nextPeriod = (await api.getShellState()).currentAccountingPeriod;
    assert.equal(nextPeriod.year, 2027);
    assert.equal(nextPeriod.periodNo, 1);
    assert.equal(nextPeriod.status, "open");
    assert.equal((await api.selectAccountingDate("2026-12-05")).ok, true);
    assert.equal((await api.getShellState()).currentAccountingPeriod.status, "closed");
  } finally {
    Module._load = originalLoad;
    global.setInterval = originalInterval;
    databaseModule.DatabaseService = OriginalDatabaseService;
    service?.db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});