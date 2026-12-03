import type Database from "better-sqlite3";
import { amountInCents } from "../common/amount";
import { ensureChartSchema, listChartAccounts, listUnmappedDetails } from "./chartAccounts";
import type {
  BookkeepingResult,
  OperationResult,
  VoucherAccountOption,
  VoucherAttachmentInput,
  VoucherInput,
  VoucherMutationResult,
  VoucherOrderEntry,
  VoucherRecord,
  VoucherSearchPayload
} from "../common/contracts";

interface VoucherRow {
  voucher_id: number;
  voucher_date: string;
  voucher_no: number;
  status: "draft" | "posted";
  amount: number;
  payload_json: string;
}

interface VoucherPayload {
  lines: VoucherInput["lines"];
  attachments: VoucherAttachmentInput[];
  attachmentCount?: number;
}

export interface VoucherSubjectSeed {
  code: string;
  name: string;
  manual: boolean;
  requiresAttachment: boolean;
  fixedDetails: string[];
}

export function ensureVoucherSchema(db: Database.Database, subjectSeeds?: VoucherSubjectSeed[]): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS voucher_records (
      voucher_id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_date TEXT NOT NULL,
      voucher_no INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
      amount REAL NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (voucher_date, voucher_no)
    );
    CREATE INDEX IF NOT EXISTS idx_voucher_records_date ON voucher_records(voucher_date, voucher_no);
    CREATE INDEX IF NOT EXISTS idx_voucher_records_status ON voucher_records(status, voucher_date);

    CREATE TABLE IF NOT EXISTS voucher_account_catalog (
      account_code TEXT PRIMARY KEY,
      account_name TEXT NOT NULL,
      allows_manual_detail INTEGER NOT NULL,
      requires_attachment INTEGER NOT NULL,
      fixed_details_json TEXT NOT NULL DEFAULT '[]',
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS voucher_detail_hints (
      account_code TEXT NOT NULL,
      detail_name TEXT NOT NULL,
      use_count INTEGER NOT NULL DEFAULT 1,
      last_used_at TEXT NOT NULL,
      PRIMARY KEY (account_code, detail_name)
    );

    CREATE TABLE IF NOT EXISTS voucher_period_state (
      period_key TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
      closed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS voucher_posting_log (
      posting_log_id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_id INTEGER NOT NULL,
      action_type TEXT NOT NULL CHECK (action_type IN ('post', 'unpost')),
      action_time TEXT NOT NULL,
      FOREIGN KEY (voucher_id) REFERENCES voucher_records(voucher_id) ON DELETE CASCADE
    );
  `);

  if (!subjectSeeds?.length) return;

  const accounts = subjectSeeds;
  const codes = accounts.map((account) => account.code);
  db.prepare(`DELETE FROM voucher_account_catalog WHERE account_code NOT IN (${codes.map(() => "?").join(",")})`).run(...codes);
  const upsertAccount = db.prepare(`
    INSERT INTO voucher_account_catalog
      (account_code, account_name, allows_manual_detail, requires_attachment, fixed_details_json)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(account_code) DO UPDATE SET
      account_name = excluded.account_name,
      allows_manual_detail = excluded.allows_manual_detail,
      requires_attachment = excluded.requires_attachment,
      fixed_details_json = excluded.fixed_details_json,
      is_active = 1
  `);
  for (const account of accounts) {
    upsertAccount.run(
      account.code,
      account.name,
      account.manual ? 1 : 0,
      account.requiresAttachment ? 1 : 0,
      JSON.stringify(account.fixedDetails)
    );
  }
}

function parsePayload(row: VoucherRow): VoucherPayload {
  try {
    const payload = JSON.parse(row.payload_json) as VoucherPayload;
    return {
      lines: Array.isArray(payload.lines) ? payload.lines : [],
      attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
      attachmentCount: payload.attachmentCount
    };
  } catch {
    return { lines: [], attachments: [] };
  }
}

function isPeriodClosed(db: Database.Database, voucherDate: string): boolean {
  const fiscalPeriod = db.prepare(`SELECT status FROM fiscal_periods
    WHERE start_date <= ? AND end_date >= ? ORDER BY fiscal_year, period_no LIMIT 1`)
    .get(voucherDate, voucherDate) as { status: "open" | "closed" } | undefined;
  if (fiscalPeriod) return fiscalPeriod.status === "closed";

  const periodKey = voucherDate.slice(0, 7);
  const state = db
    .prepare("SELECT status FROM voucher_period_state WHERE period_key = ?")
    .get(periodKey) as { status: "open" | "closed" } | undefined;
  return state?.status === "closed";
}

function currentPeriodKey(db: Database.Database): string {
  const row = db.prepare("SELECT value FROM bookset_meta WHERE key = 'fiscal_period'")
    .get() as { value: string } | undefined;
  const match = row?.value.match(/(\d{4})\D*(\d{1,2})/);
  if (match) {
    return `${match[1]}-${match[2].padStart(2, "0")}`;
  }
  return new Date().toISOString().slice(0, 7);
}

function isCurrentPeriod(db: Database.Database, voucherDate: string): boolean {
  const yearRow = db.prepare("SELECT value FROM bookset_meta WHERE key = 'fiscal_year'").get() as { value: string } | undefined;
  const periodRow = db.prepare("SELECT value FROM bookset_meta WHERE key = 'fiscal_period_no'").get() as { value: string } | undefined;
  const currentYear = Number(yearRow?.value ?? NaN);
  const currentPeriodNo = Number(periodRow?.value ?? NaN);
  if (Number.isInteger(currentYear) && Number.isInteger(currentPeriodNo)) {
    const period = db.prepare(`SELECT start_date, end_date FROM fiscal_periods
      WHERE fiscal_year = ? AND period_no = ?`).get(currentYear, currentPeriodNo) as { start_date: string; end_date: string } | undefined;
    if (period) return voucherDate >= period.start_date && voucherDate <= period.end_date;
  }
  return voucherDate.slice(0, 7) === currentPeriodKey(db);
}

function isPastPeriod(db: Database.Database, voucherDate: string): boolean {
  const yearRow = db.prepare("SELECT value FROM bookset_meta WHERE key = 'fiscal_year'").get() as { value: string } | undefined;
  const periodRow = db.prepare("SELECT value FROM bookset_meta WHERE key = 'fiscal_period_no'").get() as { value: string } | undefined;
  const year = Number(yearRow?.value ?? NaN);
  const periodNo = Number(periodRow?.value ?? NaN);
  if (Number.isInteger(year) && Number.isInteger(periodNo)) {
    const period = db.prepare("SELECT start_date FROM fiscal_periods WHERE fiscal_year = ? AND period_no = ?")
      .get(year, periodNo) as { start_date: string } | undefined;
    if (period) return voucherDate < period.start_date;
  }
  return voucherDate.slice(0, 7) < currentPeriodKey(db);
}

function toRecord(db: Database.Database, row: VoucherRow): VoucherRecord {
  const payload = parsePayload(row);
  return {
    voucherId: row.voucher_id,
    voucherDate: row.voucher_date,
    voucherNo: row.voucher_no,
    status: row.status,
    amount: row.amount,
    lines: payload.lines,
    attachments: payload.attachments,
    attachmentCount: payload.attachmentCount ?? payload.attachments.length,
    periodClosed: isPeriodClosed(db, row.voucher_date),
    isCurrentPeriod: isCurrentPeriod(db, row.voucher_date),
    isPastPeriod: isPastPeriod(db, row.voucher_date)
  };
}

function validateVoucher(db: Database.Database, input: VoucherInput): { ok: true; amount: number } | { ok: false; message: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.voucherDate) || Number.isNaN(Date.parse(input.voucherDate))) {
    return { ok: false, message: "请选择有效的凭证日期。" };
  }

  if (input.voucherNo !== undefined && (!Number.isSafeInteger(input.voucherNo) || input.voucherNo < 1)) {
    return { ok: false, message: "凭证号必须为正整数。" };
  }
  if (input.attachmentCount !== undefined && (!Number.isSafeInteger(input.attachmentCount) || input.attachmentCount < 0)) {
    return { ok: false, message: "附件张数必须为非负整数。" };
  }

  if (input.lines.length !== 11) {
    return { ok: false, message: "每张凭证必须包含 11 行分录。" };
  }

  const populated = input.lines.filter((line) =>
    line.summary.trim() || line.accountCode || line.detail.trim() || line.debit !== 0 || line.credit !== 0
  );
  if (populated.length < 2) {
    return { ok: false, message: "凭证至少需要两条完整分录。" };
  }

  let debitCents = 0;
  let creditCents = 0;
  const chart = listChartAccounts(db);

  for (const line of populated) {
    if (!line.summary.trim()) {
      return { ok: false, message: `第 ${line.lineNo} 行请先填写摘要。` };
    }

    if (!line.accountCode.trim()) {
      return { ok: false, message: `第 ${line.lineNo} 行请选择总账科目。` };
    }

    const account = db
      .prepare("SELECT account_name, allows_manual_detail, requires_attachment, fixed_details_json FROM voucher_account_catalog WHERE account_code = ? AND is_active = 1")
      .get(line.accountCode) as {
        account_name: string;
        allows_manual_detail: number;
        requires_attachment: number;
        fixed_details_json: string;
      } | undefined;
    if (!account) {
      return { ok: false, message: `第 ${line.lineNo} 行科目无效，请重新选择。` };
    }
    if (line.detailAccountCode) {
      const target = chart.find((item) => item.code === line.detailAccountCode);
      if (!target || !target.code.startsWith(line.accountCode) ||
        (target.code !== line.accountCode && chart.some((item) => item.parentCode === target.code))) {
        return { ok: false, message: `第 ${line.lineNo} 行明细科目编码无效，请重新选择。` };
      }
    }

    const fixedDetails = JSON.parse(account.fixed_details_json) as string[];
    if (!account.allows_manual_detail && fixedDetails.length > 0 && !fixedDetails.includes(line.detail.trim())) {
      return { ok: false, message: `第 ${line.lineNo} 行明细科目必须从固定选项中选择。` };
    }

    if (!Number.isFinite(line.debit) || !Number.isFinite(line.credit)) {
      return { ok: false, message: `第 ${line.lineNo} 行金额无效。` };
    }

    const debit = amountInCents(line.debit);
    const credit = amountInCents(line.credit);
    if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit)) {
      return { ok: false, message: `第 ${line.lineNo} 行金额超出计算范围。` };
    }
    if ((debit !== 0) === (credit !== 0)) {
      return { ok: false, message: `第 ${line.lineNo} 行只能填写借方或贷方其中一项金额。` };
    }

    debitCents += debit;
    creditCents += credit;
    if (!Number.isSafeInteger(debitCents) || !Number.isSafeInteger(creditCents)) {
      return { ok: false, message: "凭证合计金额超出计算范围。" };
    }
  }

  if (debitCents !== creditCents) {
    return { ok: false, message: "当前借贷不平衡。" };
  }

  return { ok: true, amount: debitCents / 100 };
}

export function listVoucherAccounts(db: Database.Database, keyword = ""): VoucherAccountOption[] {
  ensureVoucherSchema(db);
  ensureChartSchema(db);
  const normalized = keyword.trim();
  const rows = db.prepare(`
    SELECT account_code, account_name, allows_manual_detail, requires_attachment, fixed_details_json
    FROM voucher_account_catalog
    WHERE is_active = 1 AND (? = '' OR account_code LIKE ? OR account_name LIKE ?)
    ORDER BY account_code
  `).all(normalized, `%${normalized}%`, `%${normalized}%`) as Array<{
    account_code: string;
    account_name: string;
    allows_manual_detail: number;
    requires_attachment: number;
    fixed_details_json: string;
  }>;

  const getHints = db.prepare(`
    SELECT detail_name FROM voucher_detail_hints
    WHERE account_code = ? ORDER BY use_count DESC, datetime(last_used_at) DESC LIMIT 10
  `);

  return rows.map((row) => ({
    accountCode: row.account_code,
    accountName: row.account_name,
    allowsManualDetail: row.allows_manual_detail === 1,
    requiresAttachment: row.requires_attachment === 1,
    detailOptions: JSON.parse(row.fixed_details_json) as string[],
    detailSuggestions: [...new Set([
      ...(getHints.all(row.account_code) as Array<{ detail_name: string }>).map((item) => item.detail_name)
    ])]
  }));
}

export function getVoucherDetailSuggestions(db: Database.Database, accountCode: string): string[] {
  ensureVoucherSchema(db);
  ensureChartSchema(db);
  const account = db.prepare("SELECT fixed_details_json, allows_manual_detail FROM voucher_account_catalog WHERE account_code = ? AND is_active = 1")
    .get(accountCode) as { fixed_details_json: string; allows_manual_detail: number } | undefined;
  if (!account) {
    return [];
  }

  const fixed = JSON.parse(account.fixed_details_json) as string[];
  const hints = db.prepare(`
    SELECT detail_name FROM voucher_detail_hints
    WHERE account_code = ? ORDER BY use_count DESC, datetime(last_used_at) DESC LIMIT 10
  `).all(accountCode) as Array<{ detail_name: string }>;
  return [...new Set([...fixed, ...hints.map((item) => item.detail_name)])];
}

export function searchVouchers(db: Database.Database, query: VoucherSearchPayload): VoucherRecord[] {
  ensureVoucherSchema(db);
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (query.dateFrom) {
    conditions.push("voucher_date >= ?");
    params.push(query.dateFrom);
  }
  if (query.dateTo) {
    conditions.push("voucher_date <= ?");
    params.push(query.dateTo);
  }
  if (query.month) {
    conditions.push("substr(voucher_date, 1, 7) = ?");
    params.push(query.month);
  }
  if (query.voucherNoFrom !== undefined) {
    conditions.push("voucher_no >= ?");
    params.push(query.voucherNoFrom);
  }
  if (query.voucherNoTo !== undefined) {
    conditions.push("voucher_no <= ?");
    params.push(query.voucherNoTo);
  }
  if (query.status) {
    conditions.push("status = ?");
    params.push(query.status);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT voucher_id, voucher_date, voucher_no, status, amount, payload_json
    FROM voucher_records ${where} ORDER BY voucher_date DESC, voucher_no DESC`).all(...params) as VoucherRow[];
  const keyword = query.keyword?.trim().toLocaleLowerCase();
  return rows
    .filter((row) => {
      if (!keyword) {
        return true;
      }
      return parsePayload(row).lines.some((line) => line.summary.toLocaleLowerCase().includes(keyword));
    })
    .map((row) => toRecord(db, row));
}

export function getVoucher(db: Database.Database, voucherId: number): VoucherRecord | null {
  ensureVoucherSchema(db);
  const row = db.prepare("SELECT voucher_id, voucher_date, voucher_no, status, amount, payload_json FROM voucher_records WHERE voucher_id = ?")
    .get(voucherId) as VoucherRow | undefined;
  return row ? toRecord(db, row) : null;
}

export function reorderVouchers(db: Database.Database, first: VoucherOrderEntry, second: VoucherOrderEntry): OperationResult {
  const valid = (entry: VoucherOrderEntry): boolean => Boolean(entry && Number.isSafeInteger(entry.voucherId) && entry.voucherId > 0 &&
    Number.isSafeInteger(entry.voucherNo) && entry.voucherNo > 0 && typeof entry.voucherDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(entry.voucherDate));
  if (!valid(first) || !valid(second) || first.voucherId === second.voucherId) {
    return { ok: false, message: "请选择两张有效的凭证。" };
  }
  if (first.voucherDate.slice(0, 7) !== second.voucherDate.slice(0, 7)) {
    return { ok: false, message: "不能调整不同月份的凭证顺序。" };
  }
  ensureVoucherSchema(db);
  const transaction = db.transaction(() => {
    const get = db.prepare("SELECT voucher_date, voucher_no, status FROM voucher_records WHERE voucher_id = ?");
    for (const entry of [first, second]) {
      const row = get.get(entry.voucherId) as { voucher_date: string; voucher_no: number; status: "draft" | "posted" } | undefined;
      if (!row || row.voucher_date !== entry.voucherDate || row.voucher_no !== entry.voucherNo) {
        throw new Error("凭证已发生变化，请重新查询后再调整。");
      }
      if (row.status !== "draft") throw new Error("已记账凭证不能调整顺序。");
      if (isPeriodClosed(db, row.voucher_date)) throw new Error("已结账期间的凭证不能调整顺序。");
    }
    const minimum = db.prepare("SELECT MIN(voucher_no) AS value FROM voucher_records WHERE voucher_date = ?")
      .get(first.voucherDate) as { value: number };
    const temporary = Math.min(0, minimum.value) - 1;
    if (!Number.isSafeInteger(temporary)) throw new Error("凭证号无效，无法调整顺序。");
    const now = new Date().toISOString();
    db.prepare("UPDATE voucher_records SET voucher_no = ? WHERE voucher_id = ?").run(temporary, first.voucherId);
    const update = db.prepare("UPDATE voucher_records SET voucher_date = ?, voucher_no = ?, updated_at = ? WHERE voucher_id = ?");
    update.run(first.voucherDate, first.voucherNo, now, second.voucherId);
    update.run(second.voucherDate, second.voucherNo, now, first.voucherId);
  });
  try {
    transaction();
    return { ok: true, message: "凭证顺序已调整。" };
  } catch (error) {
    return { ok: false, message: `调整凭证顺序失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

export function saveVoucher(db: Database.Database, input: VoucherInput, confirmUnpost: boolean): VoucherMutationResult {
  ensureVoucherSchema(db);
  const validation = validateVoucher(db, input);
  if (!validation.ok) {
    return { ok: false, message: validation.message };
  }

  const now = new Date().toISOString();
  const payloadJson = JSON.stringify({ lines: input.lines.map((line) => ({
    ...line, detailAccountCode: line.detailAccountCode || (!line.detail.trim() ? line.accountCode : undefined)
  })), attachments: input.attachments, attachmentCount: input.attachmentCount ?? input.attachments.length });
  const transaction = db.transaction(() => {
    let voucherId = input.voucherId;
    let existing: VoucherRow | undefined;
    if (voucherId !== undefined) {
      existing = db.prepare("SELECT voucher_id, voucher_date, voucher_no, status, amount, payload_json FROM voucher_records WHERE voucher_id = ?")
        .get(voucherId) as VoucherRow | undefined;
      if (!existing) {
        throw new Error("凭证不存在或已被删除。");
      }
      if (isPeriodClosed(db, existing.voucher_date) || isPeriodClosed(db, input.voucherDate)) {
        throw new Error("该账期已结账，无法修改");
      }
      if (existing.status === "posted" && isPastPeriod(db, existing.voucher_date) && !confirmUnpost) {
        throw new Error("需要确认反记账警告后才能修改该往期凭证。");
      }

      const voucherNo = input.voucherNo ?? existing.voucher_no;
      if (voucherNo !== existing.voucher_no || input.voucherDate.slice(0, 7) !== existing.voucher_date.slice(0, 7)) {
        const duplicate = db.prepare("SELECT 1 FROM voucher_records WHERE substr(voucher_date, 1, 7) = ? AND voucher_no = ? AND voucher_id <> ?")
          .get(input.voucherDate.slice(0, 7), voucherNo, voucherId);
        if (duplicate) throw new Error("该月份已存在相同的凭证号。");
      }
      db.prepare(`UPDATE voucher_records SET voucher_date = ?, voucher_no = ?, status = 'draft', amount = ?, payload_json = ?, updated_at = ? WHERE voucher_id = ?`)
        .run(input.voucherDate, voucherNo, validation.amount, payloadJson, now, voucherId);
      if (existing.status === "posted") {
        db.prepare("INSERT INTO voucher_posting_log (voucher_id, action_type, action_time) VALUES (?, 'unpost', ?)")
          .run(voucherId, now);
      }
    } else {
      const next = db.prepare("SELECT COALESCE(MAX(voucher_no), 0) + 1 AS next_no FROM voucher_records WHERE substr(voucher_date, 1, 7) = ?")
        .get(input.voucherDate.slice(0, 7)) as { next_no: number };
      const voucherNo = input.voucherNo ?? next.next_no;
      if (!Number.isSafeInteger(voucherNo) || voucherNo < 1) throw new Error("无法自动生成有效的凭证号。");
      if (input.voucherNo !== undefined && db.prepare("SELECT 1 FROM voucher_records WHERE substr(voucher_date, 1, 7) = ? AND voucher_no = ?")
        .get(input.voucherDate.slice(0, 7), voucherNo)) throw new Error("该月份已存在相同的凭证号。");
      const result = db.prepare(`INSERT INTO voucher_records
        (voucher_date, voucher_no, status, amount, payload_json, created_at, updated_at)
        VALUES (?, ?, 'draft', ?, ?, ?, ?)`)
        .run(input.voucherDate, voucherNo, validation.amount, payloadJson, now, now);
      voucherId = Number(result.lastInsertRowid);
    }

    const saveHint = db.prepare(`
      INSERT INTO voucher_detail_hints (account_code, detail_name, use_count, last_used_at)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(account_code, detail_name)
      DO UPDATE SET use_count = use_count + 1, last_used_at = excluded.last_used_at
    `);
    for (const line of input.lines) {
      if (line.accountCode && line.detail.trim()) {
        saveHint.run(line.accountCode, line.detail.trim(), now);
      }
    }
    return voucherId!;
  });

  try {
    const voucherId = transaction();
    return { ok: true, message: input.voucherId ? "凭证修改成功。" : "凭证保存成功。", voucherId };
  } catch (error) {
    return { ok: false, message: (error as Error).message || "凭证保存失败。" };
  }
}

export function saveVoucherBatch(db: Database.Database, inputs: VoucherInput[]): { ok: true; voucherIds: number[] } | { ok: false; message: string } {
  if (!inputs.length) return { ok: false, message: "没有可生成的凭证。" };
  const transaction = db.transaction(() => {
    const voucherIds: number[] = [];
    for (const input of inputs) {
      const result = saveVoucher(db, input, false);
      if (!result.ok || !result.voucherId) throw new Error(result.message || "凭证生成失败。");
      voucherIds.push(result.voucherId);
    }
    return voucherIds;
  });
  try {
    return { ok: true, voucherIds: transaction() };
  } catch (error) {
    return { ok: false, message: (error as Error).message || "凭证生成失败。" };
  }
}

function deleteVoucherRow(db: Database.Database, voucherId: number, confirmUnpost: boolean): string {
  const row = db.prepare("SELECT voucher_id, voucher_date, voucher_no, status, amount, payload_json FROM voucher_records WHERE voucher_id = ?")
    .get(voucherId) as VoucherRow | undefined;
  if (!row) {
    throw new Error("凭证不存在或已被删除。");
  }
  if (isPeriodClosed(db, row.voucher_date)) {
    throw new Error("该账期已结账，无法删除");
  }
  if (row.status === "posted" && isPastPeriod(db, row.voucher_date) && !confirmUnpost) {
    throw new Error("需要确认反记账警告后才能删除该往期凭证。");
  }
  if (row.status === "posted") {
    db.prepare("INSERT INTO voucher_posting_log (voucher_id, action_type, action_time) VALUES (?, 'unpost', ?)")
      .run(voucherId, new Date().toISOString());
  }
  db.prepare("DELETE FROM voucher_records WHERE voucher_id = ?").run(voucherId);
  return row.voucher_date.slice(0, 7);
}

function renumberVoucherMonth(db: Database.Database, month: string): void {
  const rows = db.prepare(`SELECT voucher_id, voucher_date, voucher_no FROM voucher_records
    WHERE substr(voucher_date, 1, 7) = ? ORDER BY voucher_no, voucher_date, voucher_id`)
    .all(month) as Array<{ voucher_id: number; voucher_date: string; voucher_no: number }>;
  const changes = rows.map((row, index) => ({ ...row, newNo: index + 1 }))
    .filter((row) => row.voucher_no !== row.newNo);
  for (const row of changes) {
    if (isPeriodClosed(db, row.voucher_date)) {
      throw new Error(`凭证 ${row.voucher_date} 第 ${row.voucher_no} 号所属账期已结账，无法调整凭证号。`);
    }
  }
  if (!changes.length) return;
  const minNo = rows.reduce((min, row) => Math.min(min, row.voucher_no), 0);
  if (rows.some((row) => !Number.isSafeInteger(row.voucher_no)) || minNo - changes.length < Number.MIN_SAFE_INTEGER) {
    throw new Error(`${month} 的凭证号无效，无法重新编号。`);
  }
  // Temporary numbers avoid unique (date, number) collisions during reassignment.
  const update = db.prepare("UPDATE voucher_records SET voucher_no = ? WHERE voucher_id = ?");
  changes.forEach((row, index) => update.run(minNo - index - 1, row.voucher_id));
  const finish = db.prepare("UPDATE voucher_records SET voucher_no = ?, updated_at = ? WHERE voucher_id = ?");
  const now = new Date().toISOString();
  for (const row of changes) finish.run(row.newNo, now, row.voucher_id);
}

export function deleteVoucher(db: Database.Database, voucherId: number, confirmUnpost: boolean): OperationResult {
  ensureVoucherSchema(db);
  const transaction = db.transaction(() => {
    const month = deleteVoucherRow(db, voucherId, confirmUnpost);
    renumberVoucherMonth(db, month);
  });
  try {
    transaction();
    return { ok: true, message: "凭证已删除。" };
  } catch (error) {
    return { ok: false, message: (error as Error).message || "删除凭证失败。" };
  }
}

export function deleteVouchers(db: Database.Database, voucherIds: number[], confirmUnpost: boolean): BookkeepingResult {
  if (!Array.isArray(voucherIds) || voucherIds.length === 0 ||
    voucherIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    return { ok: false, message: "请选择有效的凭证。", affectedCount: 0 };
  }
  ensureVoucherSchema(db);
  const uniqueIds = [...new Set(voucherIds)];
  const transaction = db.transaction(() => {
    const months = new Set<string>();
    for (const id of uniqueIds) {
      try {
        months.add(deleteVoucherRow(db, id, confirmUnpost === true));
      } catch (error) {
        throw new Error(`凭证 ID ${id}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const month of months) renumberVoucherMonth(db, month);
  });
  try {
    transaction();
    return { ok: true, message: `已删除 ${uniqueIds.length} 张凭证。`, affectedCount: uniqueIds.length };
  } catch (error) {
    return { ok: false, message: `删除失败，未删除任何凭证：${error instanceof Error ? error.message : String(error)}`, affectedCount: 0 };
  }
}

export function unpostVouchers(db: Database.Database, voucherIds: number[]): BookkeepingResult {
    ensureVoucherSchema(db);
    if (!Array.isArray(voucherIds) || voucherIds.length === 0 ||
      voucherIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      return { ok: false, message: "请选择有效的已记账凭证。", affectedCount: 0 };
    }
    const uniqueIds = [...new Set(voucherIds)];
    const transaction = db.transaction(() => {
      const getVoucher = db.prepare("SELECT voucher_date, voucher_no, status FROM voucher_records WHERE voucher_id = ?");
      for (const id of uniqueIds) {
        const voucher = getVoucher.get(id) as { voucher_date: string; voucher_no: number; status: "draft" | "posted" } | undefined;
        if (!voucher) throw new Error(`凭证 ID ${id} 不存在，请刷新后重试。`);
        if (voucher.status !== "posted") throw new Error(`凭证 ${voucher.voucher_date} 第 ${voucher.voucher_no} 号不是已记账状态，请刷新后重试。`);
        const periods = db.prepare("SELECT status FROM fiscal_periods WHERE start_date <= ? AND end_date >= ?")
          .all(voucher.voucher_date, voucher.voucher_date) as Array<{ status: "open" | "closed" }>;
        if (periods.length > 1) throw new Error(`凭证 ${voucher.voucher_date} 第 ${voucher.voucher_no} 号匹配多个会计期间，请检查期间设置。`);
        if (isPeriodClosed(db, voucher.voucher_date)) throw new Error(`凭证 ${voucher.voucher_date} 第 ${voucher.voucher_no} 号所属期间已结账，无法撤销记账。`);
      }
      const now = new Date().toISOString();
      const update = db.prepare("UPDATE voucher_records SET status = 'draft', updated_at = ? WHERE voucher_id = ?");
      const log = db.prepare("INSERT INTO voucher_posting_log (voucher_id, action_type, action_time) VALUES (?, 'unpost', ?)");
      for (const id of uniqueIds) {
        update.run(now, id);
        log.run(id, now);
      }
    });
    try {
      transaction();
      return { ok: true, message: `已撤销 ${uniqueIds.length} 张凭证的记账，相关账簿将重新计算。`, affectedCount: uniqueIds.length };
    } catch (error) {
      return { ok: false, message: `撤销记账失败：${error instanceof Error ? error.message : String(error)}`, affectedCount: 0 };
    }
}

export function postVouchers(db: Database.Database, voucherIds: number[]): BookkeepingResult {
  ensureVoucherSchema(db);
  const uniqueIds = [...new Set(voucherIds)];
  if (uniqueIds.length === 0) {
    return { ok: false, message: "请选择要记账的凭证。", affectedCount: 0 };
  }
  const now = new Date().toISOString();
  const transaction = db.transaction(() => {
    const candidates: Array<{ voucher_id: number; voucher_date: string; voucher_no: number }> = [];
    const skipped: number[] = [];
    for (const voucherId of uniqueIds) {
      const row = db.prepare("SELECT voucher_id, voucher_date, voucher_no, status, amount FROM voucher_records WHERE voucher_id = ?")
        .get(voucherId) as { voucher_id: number; voucher_date: string; voucher_no: number; status: "draft" | "posted"; amount: number } | undefined;
      if (!row) {
        throw new Error("选中的凭证中有记录不存在，请刷新后重试。");
      }
      if (row.status === "posted") {
        throw new Error("选中的凭证中包含已记账凭证，请刷新后重试。");
      }
      if (isPeriodClosed(db, row.voucher_date)) {
        skipped.push(voucherId);
        continue;
      }
      candidates.push(row);
    }
    if (!candidates.length) return { count: 0, skipped, periods: 0, roots: 0, details: 0 };
    const unmapped = listUnmappedDetails(db, candidates.map((row) => row.voucher_id));
    if (unmapped.length) throw new Error(`存在 ${unmapped.length} 项尚未指定科目编码的凭证明细，请先处理。`);
    const periods = new Set<string>();
    const roots = new Set<string>();
    const details = new Set<string>();
    const getPeriod = db.prepare("SELECT fiscal_year, period_no FROM fiscal_periods WHERE start_date <= ? AND end_date >= ?");
    const enabled = db.prepare(`SELECT start_date FROM fiscal_periods WHERE
      fiscal_year = CAST((SELECT value FROM bookset_meta WHERE key = 'enable_fiscal_year') AS INTEGER)
      AND period_no = CAST((SELECT value FROM bookset_meta WHERE key = 'enable_fiscal_period_no') AS INTEGER)`)
      .get() as { start_date: string } | undefined;
    if (!enabled) throw new Error("账套启用期间不存在，无法记账。");
    const getVoucher = db.prepare("SELECT payload_json FROM voucher_records WHERE voucher_id = ?");
    const accounts = listChartAccounts(db);
    candidates.sort((a, b) => a.voucher_date.localeCompare(b.voucher_date) || a.voucher_no - b.voucher_no || a.voucher_id - b.voucher_id);
    for (const row of candidates) {
      if (row.voucher_date < enabled.start_date) throw new Error(`凭证 ${row.voucher_id} 早于账套启用期间，无法记账。`);
      const period = getPeriod.all(row.voucher_date, row.voucher_date) as Array<{ fiscal_year: number; period_no: number }>;
      if (period.length !== 1) throw new Error(`凭证 ${row.voucher_id} 的日期不属于唯一的会计期间。`);
      periods.add(`${period[0]!.fiscal_year}-${period[0]!.period_no}`);
      const payload = JSON.parse((getVoucher.get(row.voucher_id) as { payload_json: string }).payload_json) as VoucherPayload;
      if (!Array.isArray(payload.lines)) throw new Error(`凭证 ${row.voucher_id} 的分录数据无效。`);
      for (const line of payload.lines) {
        if (!line.accountCode) continue;
        roots.add(line.accountCode);
        const code = line.detailAccountCode || (!line.detail.trim() ? line.accountCode : undefined);
        const target = accounts.find((item) => item.code === code);
        if (!target || !target.code.startsWith(line.accountCode) ||
          (target.level > 1 && accounts.some((item) => item.parentCode === target.code))) {
          throw new Error(`凭证 ${row.voucher_id} 的科目编码无效。`);
        }
        if (target.level > 1) {
          details.add(target.code);
        }
      }
      db.prepare("UPDATE voucher_records SET status = 'posted', updated_at = ? WHERE voucher_id = ?").run(now, row.voucher_id);
      db.prepare("INSERT INTO voucher_posting_log (voucher_id, action_type, action_time) VALUES (?, 'post', ?)").run(row.voucher_id, now);
    }
    return { count: candidates.length, skipped, periods: periods.size, roots: roots.size, details: details.size };
  });

  try {
    const result = transaction();
    const skipped = result.skipped.length ? ` 已结账期间的凭证（ID：${result.skipped.join("、")}）未记账。` : "";
    return { ok: result.count > 0, message: `已记账 ${result.count} 个凭证，共 ${result.periods} 期，${result.roots} 个总账科目，${result.details} 个明细科目。${skipped}`, affectedCount: result.count };
  } catch (error) {
    return { ok: false, message: (error as Error).message || "记账失败。", affectedCount: 0 };
  }
}
