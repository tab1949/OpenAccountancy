const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { ensureVoucherSchema, unpostVouchers, postVouchers, saveVoucher, deleteVoucher, deleteVouchers, getVoucher } = require("../dist/electron/main/vouchers.js");
const { ensureBooksetSettingsSchema } = require("../dist/electron/main/booksetSettings.js");
const { loadStandardSubjects } = require("../dist/electron/main/accountingSubjects.js");
const { queryLedger } = require("../dist/electron/main/ledgers.js");

test("negative and zero-total vouchers save, post and retain signed ledger movements", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare(`INSERT INTO bookset_meta VALUES ('accounting_standard_code','ASBE_2006'),
      ('enable_fiscal_year','2026'), ('enable_fiscal_period_no','1')`).run();
    ensureBooksetSettingsSchema(db);
    ensureVoucherSchema(db, loadStandardSubjects("ASBE_2006"));
    db.prepare("INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date,status) VALUES (2026,1,'2026-01-01','2026-01-31','open')").run();
    const makeLines = (values) => Array.from({ length: 11 }, (_, i) => ({
      lineNo: i + 1, summary: values[i] ? "冲销" : "", accountCode: values[i] ? (i % 2 ? "1002" : "1001") : "",
      accountName: values[i] ? (i % 2 ? "银行存款" : "库存现金") : "", detail: "",
      debit: values[i]?.[0] ?? 0, credit: values[i]?.[1] ?? 0
    }));
    const input = (values) => ({ voucherDate: "2026-01-05", lines: makeLines(values), attachments: [] });
    const negative = saveVoucher(db, input([[-10.125, 0], [0, -10.125]]), false);
    assert.equal(negative.ok, true, negative.message);
    assert.equal(getVoucher(db, negative.voucherId).amount, -10.13);
    assert.equal(getVoucher(db, negative.voucherId).lines[0].debit, -10.125);
    const zero = saveVoucher(db, input([[10, 0], [0, 5], [-10, 0], [0, -5]]), false);
    assert.equal(zero.ok, true, zero.message);
    assert.equal(getVoucher(db, zero.voucherId).amount, 0);
    assert.match(saveVoucher(db, input([[-10, 0], [0, -9]]), false).message, /不平衡/);
    assert.match(saveVoucher(db, input([[-10, -1], [0, -10]]), false).message, /只能填写/);
    assert.match(saveVoucher(db, input([[0, 0], [0, 0]]), false).message, /只能填写/);
    assert.equal(postVouchers(db, [negative.voucherId, zero.voucherId]).ok, true);
    const result = queryLedger(db, { kind: "journal", accountCode: "1001",
      from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 } });
    const entries = result.rows.filter((row) => row.kind === "entry");
    assert.deepEqual(entries.map((row) => row.debit), [-10.13, 10, -10]);
    assert.equal(entries[0].direction, "贷");
    assert.equal(entries[0].balance, 10.13);
    assert.equal(result.rows.find((row) => row.kind === "period").debit, -10.13);
  } finally { db.close(); }
});

test("manual voucher numbers and attachment counts persist with monthly conflict checks", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare("INSERT INTO bookset_meta VALUES ('accounting_standard_code','ASBE_2006')").run();
    ensureBooksetSettingsSchema(db);
    ensureVoucherSchema(db, loadStandardSubjects("ASBE_2006"));
    const lines = [
      { lineNo: 1, summary: "现金", accountCode: "1001", accountName: "库存现金", detail: "", debit: 10, credit: 0 },
      { lineNo: 2, summary: "银行", accountCode: "1002", accountName: "银行存款", detail: "", debit: 0, credit: 10 },
      ...Array.from({ length: 9 }, (_, i) => ({ lineNo: i + 3, summary: "", accountCode: "", accountName: "", detail: "", debit: 0, credit: 0 }))
    ];
    const input = { voucherDate: "2026-01-01", voucherNo: 7, attachmentCount: 3, lines, attachments: [] };
    const saved = saveVoucher(db, input, false);
    assert.equal(saved.ok, true, saved.message);
    assert.equal(getVoucher(db, saved.voucherId).voucherNo, 7);
    assert.equal(getVoucher(db, saved.voucherId).attachmentCount, 3);
    assert.match(saveVoucher(db, { ...input, voucherDate: "2026-01-02" }, false).message, /相同的凭证号/);
    assert.equal(saveVoucher(db, { ...input, voucherDate: "2026-02-01" }, false).ok, true);
    const auto = saveVoucher(db, { voucherDate: "2026-01-02", lines, attachments: [{ fileName: "a", filePath: "a" }] }, false);
    assert.equal(getVoucher(db, auto.voucherId).voucherNo, 8);
    assert.equal(getVoucher(db, auto.voucherId).attachmentCount, 1);
    assert.match(saveVoucher(db, { ...input, voucherId: saved.voucherId, voucherNo: 8 }, false).message, /相同的凭证号/);
    assert.equal(saveVoucher(db, { ...input, voucherId: saved.voucherId, voucherNo: 5, attachmentCount: 0 }, false).ok, true);
    assert.equal(getVoucher(db, saved.voucherId).voucherNo, 5);
    assert.equal(getVoucher(db, saved.voucherId).attachmentCount, 0);
    for (const voucherNo of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.match(saveVoucher(db, { ...input, voucherNo }, false).message, /正整数/);
    }
    for (const attachmentCount of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.match(saveVoucher(db, { ...input, attachmentCount }, false).message, /非负整数/);
    }
    db.prepare("UPDATE voucher_records SET payload_json = ? WHERE voucher_id = ?")
      .run(JSON.stringify({ lines, attachments: [{ fileName: "a", filePath: "a" }] }), saved.voucherId);
    assert.equal(getVoucher(db, saved.voucherId).attachmentCount, 1);
  } finally { db.close(); }
});

test("unposting is atomic, logs changes, respects closing and updates ledgers", () => {
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare("INSERT INTO bookset_meta VALUES ('accounting_standard_code','ASBE_2006'), ('enable_fiscal_year','2026'), ('enable_fiscal_period_no','1')").run();
    ensureBooksetSettingsSchema(db);
    ensureVoucherSchema(db, loadStandardSubjects("ASBE_2006"));
    db.prepare("INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date,status) VALUES (2026,1,'2026-01-01','2026-01-31','open'), (2026,2,'2026-02-01','2026-02-28','closed')").run();
    const insert = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,'posted',?,?,'','')");
    const payload = JSON.stringify({ lines: [
      { lineNo: 1, accountCode: "1001", detail: "", summary: "现金", debit: 10, credit: 0 },
      { lineNo: 2, accountCode: "1002", detail: "", summary: "银行", debit: 0, credit: 10 }
    ], attachments: [] });
    const a = Number(insert.run("2026-01-10", 1, 10, payload).lastInsertRowid);
    const b = Number(insert.run("2026-01-11", 2, 10, payload).lastInsertRowid);
    const closed = Number(insert.run("2026-02-01", 1, 10, payload).lastInsertRowid);
    const status = (id) => db.prepare("SELECT status FROM voucher_records WHERE voucher_id = ?").get(id).status;
    const logs = () => db.prepare("SELECT voucher_id, action_type FROM voucher_posting_log ORDER BY posting_log_id").all();
    const query = { kind: "trial-balance", from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 }, rootsOnly: true };
    const balance = () => queryLedger(db, query).balances.find((item) => item.code === "1001").closingDebit;
    assert.equal(balance(), 20);
    assert.equal(unpostVouchers(db, []).ok, false);
    assert.equal(unpostVouchers(db, [a, closed]).ok, false);
    assert.equal(unpostVouchers(db, [a, 99999]).ok, false);
    assert.equal(status(a), "posted");
    assert.deepEqual(logs(), []);
    assert.equal(unpostVouchers(db, [a, a]).affectedCount, 1);
    assert.equal(status(a), "draft");
    assert.equal(balance(), 10);
    assert.deepEqual(logs(), [{ voucher_id: a, action_type: "unpost" }]);
    assert.equal(unpostVouchers(db, [b, a]).ok, false);
    assert.equal(status(b), "posted");
    assert.equal(postVouchers(db, [a]).ok, true);
    assert.equal(balance(), 20);
    assert.equal(unpostVouchers(db, [a, b]).affectedCount, 2);
    assert.equal(balance(), 0);
    assert.deepEqual(logs().map((entry) => entry.action_type), ["unpost", "post", "unpost", "unpost"]);
  } finally { db.close(); }
});

test("batch deletion is atomic and respects closed periods and past posting confirmation", () => {
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare(`INSERT INTO bookset_meta VALUES ('accounting_standard_code','ASBE_2006'),
      ('enable_fiscal_year','2026'), ('enable_fiscal_period_no','1'), ('fiscal_year','2026'), ('fiscal_period_no','2')`).run();
    ensureBooksetSettingsSchema(db);
    ensureVoucherSchema(db, loadStandardSubjects("ASBE_2006"));
    db.prepare(`INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date,status) VALUES
      (2026,1,'2026-01-01','2026-01-31','open'),
      (2026,2,'2026-02-01','2026-02-28','open'),
      (2026,3,'2026-03-01','2026-03-31','closed')`).run();
    const payload = JSON.stringify({ lines: [
      { lineNo: 1, accountCode: "1001", detail: "", summary: "现金", debit: 10, credit: 0 },
      { lineNo: 2, accountCode: "1002", detail: "", summary: "银行", debit: 0, credit: 10 }
    ], attachments: [] });
    const insert = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,10,?,'','')");
    const draft = Number(insert.run("2026-02-10", 1, "draft", payload).lastInsertRowid);
    const past = Number(insert.run("2026-01-10", 1, "posted", payload).lastInsertRowid);
    const current = Number(insert.run("2026-02-11", 2, "posted", payload).lastInsertRowid);
    const closed = Number(insert.run("2026-03-10", 1, "draft", payload).lastInsertRowid);
    const exists = (id) => Boolean(db.prepare("SELECT 1 FROM voucher_records WHERE voucher_id = ?").get(id));
    const logs = () => db.prepare("SELECT voucher_id FROM voucher_posting_log").all();
    const balance = () => queryLedger(db, { kind: "trial-balance", from: { year: 2026, periodNo: 1 },
      to: { year: 2026, periodNo: 2 }, rootsOnly: true }).balances.find((item) => item.code === "1001").closingDebit;

    assert.equal(balance(), 20);
    assert.equal(deleteVouchers(db, [], false).ok, false);
    assert.equal(deleteVouchers(db, [draft, -1], false).ok, false);
    assert.match(deleteVouchers(db, [draft, closed], true).message, /已结账/);
    assert.match(deleteVouchers(db, [draft, 99999], true).message, /不存在/);
    assert.match(deleteVouchers(db, [draft, past], false).message, /反记账/);
    assert.ok(exists(draft) && exists(past) && exists(current) && exists(closed));
    assert.deepEqual(logs(), []);

    db.exec(`CREATE TRIGGER reject_voucher_delete BEFORE DELETE ON voucher_records
      WHEN OLD.voucher_id = ${current} BEGIN SELECT RAISE(ABORT, 'delete blocked'); END`);
    assert.match(deleteVouchers(db, [draft, past, current], true).message, /delete blocked/);
    assert.ok(exists(draft) && exists(past) && exists(current));
    assert.deepEqual(logs(), []);
    assert.equal(balance(), 20);
    db.exec("DROP TRIGGER reject_voucher_delete");

    const result = deleteVouchers(db, [draft, past, current, draft], true);
    assert.equal(result.ok, true, result.message);
    assert.equal(result.affectedCount, 3);
    assert.ok(!exists(draft) && !exists(past) && !exists(current) && exists(closed));
    assert.equal(balance(), 0);
  } finally { db.close(); }
});

test("deletion renumbers affected months in voucher-number order and preserves posted ledger entries", () => {
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare(`INSERT INTO bookset_meta VALUES ('accounting_standard_code','ASBE_2006'),
      ('enable_fiscal_year','2026'), ('enable_fiscal_period_no','1'), ('fiscal_year','2026'), ('fiscal_period_no','2')`).run();
    ensureBooksetSettingsSchema(db);
    ensureVoucherSchema(db, loadStandardSubjects("ASBE_2006"));
    db.prepare(`INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date,status) VALUES
      (2026,1,'2026-01-01','2026-01-31','open'), (2026,2,'2026-02-01','2026-02-28','open')`).run();
    const lines = [
      { lineNo: 1, summary: "现金", accountCode: "1001", accountName: "库存现金", detail: "", debit: 10, credit: 0 },
      { lineNo: 2, summary: "银行", accountCode: "1002", accountName: "银行存款", detail: "", debit: 0, credit: 10 },
      ...Array.from({ length: 9 }, (_, i) => ({ lineNo: i + 3, summary: "", accountCode: "", accountName: "", detail: "", debit: 0, credit: 0 }))
    ];
    const insert = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,10,?,'','')");
    const add = (date, no, status = "draft") => Number(insert.run(date, no, status, JSON.stringify({ lines, attachments: [] })).lastInsertRowid);
    const jan1 = add("2026-01-20", 1);
    const jan2 = add("2026-01-03", 2);
    const jan3 = add("2026-01-03", 3, "posted");
    const jan4 = add("2026-01-03", 4, "posted");
    const feb1 = add("2026-02-01", 1);
    const feb2 = add("2026-02-01", 2);
    const feb3 = add("2026-02-01", 3);
    assert.equal(deleteVoucher(db, jan2, false).ok, true);
    assert.deepEqual([jan1, jan3, jan4].map((id) => getVoucher(db, id).voucherNo), [1, 2, 3]);
    assert.equal(getVoucher(db, jan3).status, "posted");
    assert.deepEqual([feb1, feb2, feb3].map((id) => getVoucher(db, id).voucherNo), [1, 2, 3]);
    const ledger = queryLedger(db, { kind: "journal", accountCode: "1001", from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 1 } });
    assert.deepEqual(ledger.rows.filter((row) => row.kind === "entry").map((row) => row.voucherNo), ["0002", "0003"]);
    assert.equal(ledger.rows.filter((row) => row.kind === "entry").reduce((sum, row) => sum + row.debit, 0), 20);
    const saved = saveVoucher(db, { voucherDate: "2026-01-21", lines, attachments: [] }, false);
    assert.equal(saved.ok, true, saved.message);
    assert.equal(getVoucher(db, saved.voucherId).voucherNo, 4);
    assert.equal(deleteVouchers(db, [feb3, jan4, feb1], true).ok, true);
    assert.deepEqual([jan1, jan3, saved.voucherId].map((id) => getVoucher(db, id).voucherNo), [1, 2, 3]);
    assert.equal(getVoucher(db, feb2).voucherNo, 1);
  } finally { db.close(); }
});

test("renumbering handles existing duplicate numbers and rolls back on update failure", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    ensureBooksetSettingsSchema(db);
    ensureVoucherSchema(db);
    const insert = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,'draft',0,'{}','','')");
    const add = (day, no) => Number(insert.run(`2026-01-${day}`, no).lastInsertRowid);
    const ids = [add("01", 1), add("02", 1), add("01", 2), add("02", 2), add("01", 3), add("03", 4)];
    const numbers = () => ids.map((id) => db.prepare("SELECT voucher_no FROM voucher_records WHERE voucher_id = ?").get(id)?.voucher_no ?? null);
    db.exec(`CREATE TRIGGER reject_renumber BEFORE UPDATE OF voucher_no ON voucher_records
      WHEN OLD.voucher_id = ${ids[4]} AND NEW.voucher_no > 0 BEGIN SELECT RAISE(ABORT, 'renumber blocked'); END`);
    assert.match(deleteVoucher(db, ids[5], false).message, /renumber blocked/);
    assert.deepEqual(numbers(), [1, 1, 2, 2, 3, 4]);
    db.exec("DROP TRIGGER reject_renumber");
    assert.equal(deleteVoucher(db, ids[5], false).ok, true);
    assert.deepEqual(numbers(), [1, 2, 3, 4, 5, null]);
  } finally { db.close(); }
});

test("deletion does not renumber vouchers in a closed period within the same month", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    ensureBooksetSettingsSchema(db);
    ensureVoucherSchema(db);
    db.prepare(`INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date,status) VALUES
      (2026,1,'2026-01-01','2026-01-15','open'), (2026,2,'2026-01-16','2026-01-31','closed')`).run();
    const insert = db.prepare("INSERT INTO voucher_records (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,'draft',0,'{}','','')");
    const first = Number(insert.run("2026-01-05", 1).lastInsertRowid);
    const closed = Number(insert.run("2026-01-20", 2).lastInsertRowid);
    const last = Number(insert.run("2026-01-06", 3).lastInsertRowid);
    assert.match(deleteVouchers(db, [first, last], false).message, /已结账.*无法调整凭证号/);
    assert.deepEqual([first, closed, last].map((id) => getVoucher(db, id).voucherNo), [1, 2, 3]);
    assert.equal(deleteVoucher(db, last, false).ok, true);
    assert.equal(getVoucher(db, closed).voucherNo, 2);
    assert.match(deleteVoucher(db, first, false).message, /已结账.*无法调整凭证号/);
    assert.equal(getVoucher(db, first).voucherNo, 1);
  } finally { db.close(); }
});

test("saving a voucher does not require original-voucher attachments", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare("INSERT INTO bookset_meta VALUES ('accounting_standard_code','ASBE_2006'), ('enable_fiscal_year','2026'), ('enable_fiscal_period_no','1')").run();
    ensureVoucherSchema(db, loadStandardSubjects("ASBE_2006"));

    const lines = [
      { lineNo: 1, summary: "应收款", accountCode: "1122", accountName: "应收账款", detail: "", debit: 100, credit: 0 },
      { lineNo: 2, summary: "银行收款", accountCode: "1002", accountName: "银行存款", detail: "", debit: 0, credit: 100 },
      ...Array.from({ length: 9 }, (_, index) => ({
        lineNo: index + 3,
        summary: "",
        accountCode: "",
        accountName: "",
        detail: "",
        debit: 0,
        credit: 0
      }))
    ];

    const result = saveVoucher(db, {
      voucherDate: "2026-11-21",
      lines,
      attachments: []
    }, false);

    assert.equal(result.ok, true);
  } finally {
    db.close();
  }
});
