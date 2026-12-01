const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { ensureBooksetSettingsSchema } = require("../dist/electron/main/booksetSettings.js");
const { ensureVoucherSchema, reorderVouchers } = require("../dist/electron/main/vouchers.js");

test("reordering swaps voucher numbers and dates atomically while enforcing accounting restrictions", () => {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE bookset_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    ensureBooksetSettingsSchema(db);
    ensureVoucherSchema(db);
    db.exec(`INSERT INTO fiscal_periods (fiscal_year,period_no,start_date,end_date,status) VALUES
      (2026,1,'2026-01-01','2026-01-15','open'),
      (2026,2,'2026-01-16','2026-01-31','closed'),
      (2026,3,'2026-02-01','2026-02-28','open')`);
    const insert = db.prepare(`INSERT INTO voucher_records
      (voucher_date,voucher_no,status,amount,payload_json,created_at,updated_at) VALUES (?,?,?,10,?,'created','original')`);
    const add = (date, no, status = "draft") => Number(insert.run(date, no, status, JSON.stringify({ lines: [{ summary: `内容${no}` }] })).lastInsertRowid);
    const first = add("2026-01-01", 1);
    const second = add("2026-01-01", 2);
    const third = add("2026-01-02", 3);
    const posted = add("2026-01-02", 4, "posted");
    const closed = add("2026-01-20", 5);
    const otherMonth = add("2026-02-01", 1);
    const row = (id) => db.prepare("SELECT voucher_date, voucher_no, status, amount, payload_json, updated_at FROM voucher_records WHERE voucher_id = ?").get(id);
    const entry = (id) => { const item = row(id); return { voucherId: id, voucherDate: item.voucher_date, voucherNo: item.voucher_no }; };
    const snapshot = () => [first, second, third, posted, closed, otherMonth].map(row);
    const initial = snapshot();

    assert.equal(reorderVouchers(db, entry(first), entry(second)).ok, true);
    assert.deepEqual([row(first).voucher_no, row(second).voucher_no], [2, 1]);
    assert.equal(row(first).voucher_date, "2026-01-01");
    assert.equal(row(first).payload_json, initial[0].payload_json);
    assert.equal(row(second).payload_json, initial[1].payload_json);
    assert.equal(reorderVouchers(db, entry(first), entry(third)).ok, true);
    assert.deepEqual([row(first).voucher_date, row(first).voucher_no], ["2026-01-02", 3]);
    assert.deepEqual([row(third).voucher_date, row(third).voucher_no], ["2026-01-01", 2]);
    assert.equal(row(first).status, "draft");
    assert.equal(row(third).amount, 10);
    assert.equal(row(first).payload_json, initial[0].payload_json);

    const unchanged = snapshot();
    assert.match(reorderVouchers(db, entry(first), entry(otherMonth)).message, /不同月份/);
    assert.match(reorderVouchers(db, entry(first), entry(posted)).message, /已记账/);
    assert.match(reorderVouchers(db, entry(first), entry(closed)).message, /已结账/);
    assert.match(reorderVouchers(db, { ...entry(first), voucherNo: 999 }, entry(second)).message, /重新查询/);
    assert.equal(reorderVouchers(db, entry(first), entry(first)).ok, false);
    assert.equal(reorderVouchers(db, null, entry(first)).ok, false);
    assert.deepEqual(snapshot(), unchanged);

    db.exec(`CREATE TRIGGER reject_move BEFORE UPDATE OF voucher_date ON voucher_records
      WHEN OLD.voucher_id = ${first} BEGIN SELECT RAISE(ABORT, 'swap blocked'); END`);
    assert.match(reorderVouchers(db, entry(first), entry(second)).message, /swap blocked/);
    assert.deepEqual(snapshot(), unchanged);
  } finally { db.close(); }
});
