const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { queryReports, deleteReport, renameReport } = require("../dist/electron/main/reportQuery.js");

const period = (periodNo) => ({ year: 2026, periodNo });
const range = (from, to) => ({ from: period(from), to: period(to) });
function setup() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE fiscal_periods (fiscal_year INTEGER, period_no INTEGER, start_date TEXT);
    INSERT INTO fiscal_periods VALUES (2026,1,'2026-01-01'),(2026,2,'2026-02-01'),
      (2026,3,'2026-03-01'),(2026,4,'2026-04-01'),(2026,5,'2026-05-01');
    CREATE TABLE balance_sheet_reports (fiscal_year INTEGER, period_no INTEGER, standard TEXT, status TEXT, revision INTEGER, data_json TEXT, manual_json TEXT);
    CREATE TABLE flow_statement_reports (kind TEXT, from_year INTEGER, from_period_no INTEGER, fiscal_year INTEGER,
      period_no INTEGER, standard TEXT, status TEXT, revision INTEGER, data_json TEXT, manual_json TEXT,
      PRIMARY KEY(kind, from_year, from_period_no, fiscal_year, period_no));`);
  db.prepare("INSERT INTO balance_sheet_reports VALUES (2026,2,'ASBE_2006','draft',1,?,?)").run('{"number":"资产表"}', '[]');
  const add = db.prepare("INSERT INTO flow_statement_reports VALUES (?,2026,?,2026,?,'ASBE_2006',?,2,?,?)");
  add.run("income", 1, 3, "draft", '{"number":"利润表1"}', '{}');
  add.run("income", 2, 4, "final", '{"number":"利润表2"}', '{}');
  add.run("cashflow", 4, 5, "final", '{"number":"现金表"}', '{}');
  return db;
}

test("queries all report statuses using inclusive period overlap", () => {
  const db = setup();
  try {
    const rows = queryReports(db, 9, range(3, 3));
    assert.deepEqual(rows.map((row) => row.number), ["利润表2", "利润表1"]);
    assert.deepEqual(rows.map((row) => row.savedAt), [null, null]);
    assert.deepEqual(rows.map((row) => row.status), ["final", "draft"]);
    assert.deepEqual(queryReports(db, 9, range(2, 2)).map((row) => row.kind).sort(),
      ["balance-sheet", "income", "income"]);
    assert.deepEqual(queryReports(db, 9, range(5, 5)).map((row) => row.kind), ["cashflow"]);
    assert.throws(() => queryReports(db, 9, range(4, 2)), /有效的起止/);
    assert.throws(() => queryReports(db, 9, range(1, 6)), /不存在/);
  } finally { db.close(); }
});

test("deletion targets exact range, revision and status, including finalized reports", () => {
  const db = setup();
  try {
    const rows = queryReports(db, 9, range(1, 5));
    const final = rows.find((row) => row.number === "利润表2");
    const other = rows.find((row) => row.number === "利润表1");
    assert.throws(() => deleteReport(db, { ...final, revision: 1 }), /已被修改/);
    assert.throws(() => deleteReport(db, { ...final, status: "draft" }), /已被修改/);
    deleteReport(db, final);
    assert.throws(() => deleteReport(db, final), /不存在/);
    assert.ok(queryReports(db, 9, range(1, 5)).some((row) => row.number === other.number));
    deleteReport(db, other);
    const balance = rows.find((row) => row.kind === "balance-sheet");
    assert.throws(() => deleteReport(db, { ...balance, range: range(1, 2) }), /期间无效/);
    deleteReport(db, balance);
    assert.deepEqual(queryReports(db, 9, range(1, 3)), []);
  } finally { db.close(); }
});

test("queries and deletes legacy single-period flow reports", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`CREATE TABLE fiscal_periods (fiscal_year INTEGER,period_no INTEGER,start_date TEXT);
      INSERT INTO fiscal_periods VALUES (2026,2,'2026-02-01');
      CREATE TABLE flow_statement_reports (kind TEXT, fiscal_year INTEGER, period_no INTEGER, standard TEXT,
        status TEXT, revision INTEGER, data_json TEXT, manual_json TEXT, PRIMARY KEY(kind,fiscal_year,period_no));
      INSERT INTO flow_statement_reports VALUES ('income',2026,2,'ASBE_2006','draft',1,'{"number":"旧表"}','{}');`);
    const rows = queryReports(db, 9, range(2, 2));
    assert.deepEqual(rows[0].range, range(2, 2));
    assert.equal(rows[0].savedAt, null);
    deleteReport(db, rows[0]);
    assert.deepEqual(queryReports(db, 9, range(2, 2)), []);
  } finally { db.close(); }
});

test("renaming preserves report status and data and rejects stale revisions", () => {
  const db = setup();
  try {
    const rows = queryReports(db, 9, range(1, 5));
    for (const row of [rows.find((item) => item.kind === "balance-sheet"), rows.find((item) => item.status === "final")]) {
      const updated = renameReport(db, row, "新编号");
      assert.equal(updated.number, "新编号");
      assert.equal(updated.status, row.status);
      assert.equal(updated.revision, row.revision + 1);
      assert.ok(updated.savedAt);
      assert.throws(() => renameReport(db, row, "过期"), /已被修改/);
      assert.throws(() => renameReport(db, updated, "x".repeat(101)), /编号无效/);
    }
  } finally { db.close(); }
});
