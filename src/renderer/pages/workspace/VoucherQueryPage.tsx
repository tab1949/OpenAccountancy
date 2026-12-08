import { useEffect, useMemo, useRef, useState } from "react";
import { ResizableTable } from "../../components/ResizableTable";
import type { JSX } from "react";
import type { VoucherExportOptions, VoucherRecord, VoucherSearchPayload } from "@common/contracts";
import { useCurrentAccountingPeriod } from "../../CurrentAccountingPeriodContext";
import { VoucherEditor } from "./VoucherEditor";

type DatePreset = "custom" | "month" | "3days" | "7days" | "30days" | "90days" | "lastWeek" | "lastMonth";
type SortKey = "voucherDate" | "voucherNo" | "amount";
type FilterGroup = "date" | "month" | "number" | "keyword";

export function buildVoucherSearchPayload(group: FilterGroup, values: {
  dateFrom: string;
  dateTo: string;
  month: string;
  voucherNoFrom: string;
  voucherNoTo: string;
  keyword: string;
}): VoucherSearchPayload {
  switch (group) {
    case "date": return { dateFrom: values.dateFrom || undefined, dateTo: values.dateTo || undefined };
    case "month": return { month: values.month || undefined };
    case "number": return {
      voucherNoFrom: values.voucherNoFrom ? Number(values.voucherNoFrom) : undefined,
      voucherNoTo: values.voucherNoTo ? Number(values.voucherNoTo) : undefined
    };
    case "keyword": return { keyword: values.keyword.trim() || undefined };
  }
}

function dateOnly(date: Date): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function getPresetRange(preset: Exclude<DatePreset, "custom">): { from: string; to: string } {
  const today = new Date();
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let start = new Date(end);

  if (preset === "month") start = new Date(end.getFullYear(), end.getMonth(), 1);
  if (preset === "3days") start.setDate(end.getDate() - 2);
  if (preset === "7days") start.setDate(end.getDate() - 6);
  if (preset === "30days") start.setDate(end.getDate() - 29);
  if (preset === "90days") start.setDate(end.getDate() - 89);
  if (preset === "lastWeek") {
    const daysSinceMonday = (end.getDay() + 6) % 7;
    start.setDate(end.getDate() - daysSinceMonday - 7);
    end.setDate(end.getDate() - daysSinceMonday - 1);
  }
  if (preset === "lastMonth") {
    start = new Date(end.getFullYear(), end.getMonth() - 1, 1);
    end.setDate(0);
  }

  return { from: dateOnly(start), to: dateOnly(end) };
}

function amountText(value: number): string {
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function VoucherQueryPage(): JSX.Element {
  const { currentAccountingPeriod } = useCurrentAccountingPeriod();
  const [records, setRecords] = useState<VoucherRecord[]>([]);
  const lastQuery = useRef<VoucherSearchPayload | null>(null);
  const [resultsBooksetId, setResultsBooksetId] = useState<number | null>(null);
  const [filterGroup, setFilterGroup] = useState<FilterGroup>("month");
  const [datePreset, setDatePreset] = useState<DatePreset>("month");
  const [dateFrom, setDateFrom] = useState(() => getPresetRange("month").from);
  const [dateTo, setDateTo] = useState(() => getPresetRange("month").to);
  const [month, setMonth] = useState(() => (currentAccountingPeriod?.date ?? dateOnly(new Date())).slice(0, 7));
  const [voucherNoFrom, setVoucherNoFrom] = useState("");
  const [voucherNoTo, setVoucherNoTo] = useState("");
  const [keyword, setKeyword] = useState("");
  const [selected, setSelected] = useState<VoucherRecord | null>(null);
  const [editing, setEditing] = useState<VoucherRecord | null>(null);
  const [message, setMessage] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("voucherNo");
  const [sortAscending, setSortAscending] = useState(false);
  const [searching, setSearching] = useState(false);
  const [unposting, setUnposting] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<number>>(() => new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<"xlsx" | "pdf">("xlsx");
  const [exportLayout, setExportLayout] = useState<"list" | "voucher">("list");
  const [showAttachmentCount, setShowAttachmentCount] = useState(true);
  const [blankAttachmentCount, setBlankAttachmentCount] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [moving, setMoving] = useState(false);

  const search = async (preserveSelection = false): Promise<boolean> => {
    setSearching(true);
    setMessage("");
    try {
      const filters = preserveSelection && lastQuery.current ? lastQuery.current :
        buildVoucherSearchPayload(filterGroup, { dateFrom, dateTo, month, voucherNoFrom, voucherNoTo, keyword });
      const result = await window.openAccountancy.searchVouchersWithBookset(filters);
      lastQuery.current = filters;
      setRecords(result.records);
      setResultsBooksetId(result.booksetId);
      setCheckedIds((current) => preserveSelection
        ? new Set(result.records.filter((record) => current.has(record.voucherId)).map((record) => record.voucherId))
        : new Set());
      return true;
    } catch (error) {
      setMessage(`查询失败：${(error as Error).message}`);
      return false;
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    void search();
  }, []);

  const sortedRecords = useMemo(() => [...records].sort((a, b) => {
    let result = 0;
    if (sortKey === "voucherDate") result = a.voucherDate.localeCompare(b.voucherDate) || a.voucherNo - b.voucherNo || a.voucherId - b.voucherId;
    if (sortKey === "voucherNo") result = a.voucherNo - b.voucherNo || a.voucherDate.localeCompare(b.voucherDate) || a.voucherId - b.voucherId;
    if (sortKey === "amount") result = a.amount - b.amount;
    return sortAscending ? result : -result;
  }), [records, sortAscending, sortKey]);
  const checkedRecords = sortedRecords.filter((record) => checkedIds.has(record.voucherId));
  const selectedIds = checkedRecords.map((record) => record.voucherId);
  const allChecked = sortedRecords.length > 0 && selectedIds.length === sortedRecords.length;

  const canMove = (record: VoucherRecord, neighbor: VoucherRecord | undefined): boolean =>
    Boolean(neighbor && sortKey !== "amount" && !searching && !deleting && !moving &&
      record.status === "draft" && neighbor.status === "draft" && !record.periodClosed && !neighbor.periodClosed &&
      record.voucherDate.slice(0, 7) === neighbor.voucherDate.slice(0, 7));

  const moveVoucher = async (record: VoucherRecord, neighbor: VoucherRecord | undefined): Promise<void> => {
    if (!neighbor || !canMove(record, neighbor) || resultsBooksetId === null) return;
    const dates = record.voucherDate !== neighbor.voucherDate
      ? ` 同时，将会替换凭证日期：${record.voucherDate} ↔ ${neighbor.voucherDate}。` : "";
    if (!window.confirm(`确认调整凭证顺序吗？此操作将修改：${record.voucherNo}号 -> ${neighbor.voucherNo}号 和 ${neighbor.voucherNo}号 -> ${record.voucherNo}号。${dates}`)) return;
    const entry = (voucher: VoucherRecord) => ({ voucherId: voucher.voucherId, voucherDate: voucher.voucherDate, voucherNo: voucher.voucherNo });
    setMoving(true);
    setMessage("");
    try {
      const result = await window.openAccountancy.reorderVouchers({ booksetId: resultsBooksetId, first: entry(record), second: entry(neighbor) });
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      if (!await search(true)) {
        setRecords([]);
        setCheckedIds(new Set());
        setResultsBooksetId(null);
        setMessage(`${result.message} 但查询结果刷新失败，请手动重新查询。`);
        return;
      }
      setMessage(result.message);
    } catch (error) {
      setMessage(`调整凭证顺序失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setMoving(false);
    }
  };

  const exportSelected = async (): Promise<void> => {
    if (!selectedIds.length) return;
    const attachmentOptions = { showAttachmentCount, blankAttachmentCount: showAttachmentCount && blankAttachmentCount };
    const options: VoucherExportOptions = exportFormat === "xlsx"
      ? { format: "xlsx", layout: exportLayout, ...attachmentOptions }
      : { format: "pdf", ...attachmentOptions };
    setExporting(true);
    setMessage("");
    try {
      const result = await window.openAccountancy.exportVouchers(selectedIds, options);
      setMessage(result.message);
      if (result.ok) setExportOpen(false);
    } catch (error) {
      setMessage(`导出失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setExporting(false);
    }
  };

  const deleteSelected = async (): Promise<void> => {
    if (!selectedIds.length || resultsBooksetId === null || deleting || searching) return;
    const hasPastPosted = checkedRecords.some((record) => record.status === "posted" && record.isPastPeriod);
    const hasPosted = checkedRecords.some((record) => record.status === "posted");
    const warning = hasPastPosted
      ? "其中包含往期已记账凭证，删除涉及反记账，相关账簿及余额将重新计算。确认表示您知晓相关风险。"
      : hasPosted ? "其中包含已记账凭证，删除后相关账簿及余额将重新计算。" : "";
    if (!window.confirm(`确认删除选中的 ${selectedIds.length} 张凭证？此操作无法撤销，受影响月份的凭证号将重新连续编号。${warning}`)) return;
    setDeleting(true);
    setMessage("");
    try {
      const result = await window.openAccountancy.deleteVouchers({ voucherIds: selectedIds, booksetId: resultsBooksetId }, hasPastPosted);
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      const removed = new Set(selectedIds);
      setRecords((current) => current.filter((record) => !removed.has(record.voucherId)));
      setCheckedIds(new Set());
      if (!await search()) {
        setRecords([]);
        setResultsBooksetId(null);
        setMessage(`${result.message} 但查询结果刷新失败，请手动重新查询。`);
        return;
      }
      setMessage(result.message);
    } catch (error) {
      setMessage(`删除失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setDeleting(false);
    }
  };

  const updatePreset = (preset: DatePreset): void => {
    setDatePreset(preset);
    if (preset !== "custom") {
      const range = getPresetRange(preset);
      setDateFrom(range.from);
      setDateTo(range.to);
    }
  };

  const startEdit = (record: VoucherRecord): void => {
    if (record.periodClosed) {
      window.alert("该账期已结账，无法修改");
      return;
    }
    setSelected(null);
    setEditing(record);
  };

  const remove = async (record: VoucherRecord): Promise<void> => {
    if (record.periodClosed) {
      window.alert("该账期已结账，无法删除");
      return;
    }

    let confirmUnpost = false;
    const isPast = record.isPastPeriod;
    if (record.status === "posted" && isPast) {
      confirmUnpost = window.confirm("您正在尝试反记账，确认则表示您知晓相关风险，并删除该凭证。删除后关联的账目将自动重新计算，受影响月份的凭证号将重新连续编号。");
    } else {
      confirmUnpost = window.confirm("您确认删除该凭证吗？删除后受影响月份的凭证号将重新连续编号。");
    }
    if (!confirmUnpost) return;

    const result = await window.openAccountancy.deleteVoucher(record.voucherId, record.status === "posted" && isPast);
    setMessage(result.message);
    if (result.ok) {
      setSelected(null);
      if (!await search()) {
        setRecords([]);
        setCheckedIds(new Set());
        setResultsBooksetId(null);
        setMessage(`${result.message} 但查询结果刷新失败，请手动重新查询。`);
        return;
      }
    }
  };

  const unpost = async (record: VoucherRecord): Promise<void> => {
    if (record.periodClosed) {
      setMessage("该账期已结账，无法撤销记账。");
      return;
    }
    if (!window.confirm(`警告：确认撤销 ${record.voucherDate} 第 ${record.voucherNo} 号凭证的记账？凭证将变为未记账，相关账簿及余额将重新计算。`)) return;
    setUnposting(true);
    setMessage("");
    try {
      const result = await window.openAccountancy.unpostVouchers({ voucherIds: [record.voucherId] });
      if (result.ok) {
        setSelected(null);
        await search();
      }
      setMessage(result.message);
    } catch (error) {
      setMessage(`撤销记账失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setUnposting(false);
    }
  };

  const chooseSort = (key: SortKey): void => {
    if (sortKey === key) setSortAscending((current) => !current);
    else {
      setSortKey(key);
      setSortAscending(true);
    }
  };

  const refreshSelected = async (): Promise<void> => {
    if (!selected) return;
    const refreshed = await window.openAccountancy.getVoucher(selected.voucherId);
    setSelected(refreshed);
  };

  if (editing) {
    return (
      <VoucherEditor
        voucher={editing}
        onCancel={() => setEditing(null)}
        onSaved={async () => {
          setEditing(null);
          await search();
        }}
      />
    );
  }

  return (
    <section className="voucher-query-page">
      <div className="panel voucher-filter-panel">
        <div className="voucher-filter-grid">
          <fieldset className="voucher-filter-group voucher-date-filter" disabled={filterGroup !== "date"}>
            <legend><label><input type="radio" name="voucher-filter-group" checked={filterGroup === "date"} onChange={() => setFilterGroup("date")} />按日期查询</label></legend>
            <div className="voucher-filter-fields">
              <label>
                时间范围
                <select value={datePreset} onChange={(event) => updatePreset(event.target.value as DatePreset)}>
                  <option value="month">本月</option>
                  <option value="3days">近3天</option>
                  <option value="7days">近7天</option>
                  <option value="30days">近30日</option>
                  <option value="90days">近90日</option>
                  <option value="lastWeek">上周</option>
                  <option value="lastMonth">上月</option>
                  <option value="custom">自定义</option>
                </select>
              </label>
              <label>开始日期<input type="date" value={dateFrom} onChange={(event) => { setDatePreset("custom"); setDateFrom(event.target.value); }} /></label>
              <label>结束日期<input type="date" value={dateTo} onChange={(event) => { setDatePreset("custom"); setDateTo(event.target.value); }} /></label>
            </div>
          </fieldset>
          <fieldset className="voucher-filter-group" disabled={filterGroup !== "month"}>
            <legend><label><input type="radio" name="voucher-filter-group" checked={filterGroup === "month"} onChange={() => setFilterGroup("month")} />按凭证月份查询</label></legend>
            <div className="voucher-filter-fields">
              <label>凭证月份<input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label>
            </div>
          </fieldset>
          <fieldset className="voucher-filter-group voucher-number-filter" disabled={filterGroup !== "number"}>
            <legend><label><input type="radio" name="voucher-filter-group" checked={filterGroup === "number"} onChange={() => setFilterGroup("number")} />按凭证号查询</label></legend>
            <div className="voucher-filter-fields">
              <label>凭证号起<input type="number" min="1" value={voucherNoFrom} onChange={(event) => setVoucherNoFrom(event.target.value)} /></label>
              <label>凭证号止<input type="number" min="1" value={voucherNoTo} onChange={(event) => setVoucherNoTo(event.target.value)} /></label>
            </div>
          </fieldset>
          <fieldset className="voucher-filter-group voucher-keyword-field" disabled={filterGroup !== "keyword"}>
            <legend><label><input type="radio" name="voucher-filter-group" checked={filterGroup === "keyword"} onChange={() => setFilterGroup("keyword")} />按摘要查询</label></legend>
            <div className="voucher-filter-fields">
              <label>摘要关键词<input type="search" value={keyword} onChange={(event) => setKeyword(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !deleting && !moving && !searching) void search(); }} /></label>
            </div>
          </fieldset>
          <div className="voucher-query-actions">
            <button type="button" className="btn btn-primary" disabled={searching || deleting || moving} onClick={() => void search()}>{searching ? "查询中..." : "查询"}</button>
            {selectedIds.length > 0 ? <>
              <button type="button" className="btn" disabled={searching || deleting || moving} onClick={() => { setMessage(""); setExportOpen(true); }}>导出...</button>
              <button type="button" className="btn btn-danger" disabled={searching || deleting || moving} onClick={() => void deleteSelected()}>{deleting ? "删除中..." : "删除..."}</button>
            </> : null}
          </div>
        </div>
      </div>

      {message ? <p className="auth-hint">{message}</p> : null}

      <div className="panel voucher-results-panel">
        <div className="voucher-results-heading"><h2>查询结果</h2><span>{records.length} 张</span></div>
        <div className="voucher-result-scroll">
          <ResizableTable className="voucher-result-table">
            <thead>
              <tr>
                <th><label><input type="checkbox" aria-label="全选凭证" checked={allChecked} disabled={deleting || moving}
                  ref={(element) => { if (element) element.indeterminate = selectedIds.length > 0 && !allChecked; }}
                  onChange={(event) => setCheckedIds(event.target.checked ? new Set(sortedRecords.map((record) => record.voucherId)) : new Set())} />全选</label></th>
                <th><button type="button" disabled={moving} onClick={() => chooseSort("voucherDate")}>日期{sortKey === "voucherDate" ? (sortAscending ? " ↑" : " ↓") : ""}</button></th>
                <th><button type="button" disabled={moving} onClick={() => chooseSort("voucherNo")}>凭证号{sortKey === "voucherNo" ? (sortAscending ? " ↑" : " ↓") : ""}</button></th>
                <th>摘要...</th>
                <th className="voucher-result-amount"><button type="button" disabled={moving} onClick={() => chooseSort("amount")}>金额{sortKey === "amount" ? (sortAscending ? " ↑" : " ↓") : ""}</button></th>
                <th>状态</th>
                <th>详情</th>
              </tr>
            </thead>
            <tbody>
              {sortedRecords.map((record, index) => (
                <tr key={record.voucherId}>
                  <td className="voucher-order-cell"><input type="checkbox" aria-label={`选择 ${record.voucherDate} 第 ${record.voucherNo} 号凭证`} checked={checkedIds.has(record.voucherId)} disabled={deleting || moving}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setCheckedIds((current) => {
                        const next = new Set(current);
                        if (checked) next.add(record.voucherId);
                        else next.delete(record.voucherId);
                        return next;
                      });
                    }} /><span className="voucher-order-controls">
                      <button type="button" aria-label={`上移 ${record.voucherDate} 第 ${record.voucherNo} 号凭证`} title="仅在按日期或凭证号排序时调整同月未记账且未结账的相邻凭证" disabled={!canMove(record, sortedRecords[index - 1])} onClick={() => void moveVoucher(record, sortedRecords[index - 1])}>↑</button>
                      <button type="button" aria-label={`下移 ${record.voucherDate} 第 ${record.voucherNo} 号凭证`} title="仅在按日期或凭证号排序时调整同月未记账且未结账的相邻凭证" disabled={!canMove(record, sortedRecords[index + 1])} onClick={() => void moveVoucher(record, sortedRecords[index + 1])}>↓</button>
                    </span></td>
                  <td>{record.voucherDate}</td>
                  <td className="table-number">{record.voucherNo}</td>
                  <td>{record.lines.find((line) => line.lineNo === 1)?.summary ?? ""}</td>
                  <td className="voucher-result-amount">{amountText(record.amount)}</td>
                  <td>{record.status === "posted" ? "已记账" : "未记账"}</td>
                  <td><button type="button" className="link-button" disabled={deleting || moving} onClick={() => setSelected(record)}>查看</button></td>
                </tr>
              ))}
            </tbody>
          </ResizableTable>
        </div>
      </div>

      {exportOpen ? (
        <div className="modal-backdrop" role="presentation" onClick={() => { if (!exporting) setExportOpen(false); }}>
          <div className="modal-card modal-card-narrow" role="dialog" aria-modal="true" aria-labelledby="voucher-export-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="voucher-export-title">导出选中的{selectedIds.length}张凭证...</h2>
            <fieldset className="voucher-export-options" disabled={exporting}>
              <legend>格式</legend>
              <label><input type="radio" name="voucher-export-format" checked={exportFormat === "xlsx"} onChange={() => setExportFormat("xlsx")} /> XLSX</label>
              <label><input type="radio" name="voucher-export-format" checked={exportFormat === "pdf"} onChange={() => setExportFormat("pdf")} /> PDF</label>
            </fieldset>
            {exportFormat === "xlsx" ? <fieldset className="voucher-export-options" disabled={exporting}>
              <legend>样式</legend>
              <label><input type="radio" name="voucher-export-layout" checked={exportLayout === "list"} onChange={() => setExportLayout("list")} /> 列表式</label>
              <label><input type="radio" name="voucher-export-layout" checked={exportLayout === "voucher"} onChange={() => setExportLayout("voucher")} /> 凭证式</label>
            </fieldset> : null}
            <fieldset className="voucher-export-options" disabled={exporting}>
              <legend>附件数</legend>
              <label><input type="checkbox" checked={showAttachmentCount} onChange={(event) => setShowAttachmentCount(event.target.checked)} /> 显示附件数</label>
              <label><input type="checkbox" checked={showAttachmentCount && blankAttachmentCount} disabled={!showAttachmentCount} onChange={(event) => setBlankAttachmentCount(event.target.checked)} /> 附件数留空</label>
            </fieldset>
            {message ? <p role="status">{message}</p> : null}
            <div className="modal-actions">
              <button type="button" className="btn btn-primary" disabled={exporting} onClick={() => void exportSelected()}>{exporting ? "导出中..." : "导出"}</button>
              <button type="button" className="btn" disabled={exporting} onClick={() => setExportOpen(false)}>取消</button>
            </div>
          </div>
        </div>
      ) : null}

      {selected ? (
        <div className="modal-backdrop" role="presentation" onClick={() => { if (!unposting) setSelected(null); }}>
          <div className="modal-card voucher-detail-modal" role="dialog" aria-modal="true" aria-label="凭证详情" onClick={(event) => event.stopPropagation()}>
            <header className="voucher-detail-heading">
              <div><h2>记账凭证</h2><p>{selected.voucherDate}　编号：{selected.voucherNo}　附件：共{selected.attachmentCount}张</p></div>
              <span>{selected.status === "posted" ? "已记账" : "未记账"}</span>
            </header>
            <div className="voucher-table-scroll">
              <ResizableTable className="voucher-entry-table voucher-readonly-table">
                <thead><tr><th>行</th><th>摘要</th><th>总账科目</th><th>明细科目</th><th>借方发生额</th><th>贷方发生额</th></tr></thead>
                <tbody>
                  {selected.lines.filter((line) => line.summary || line.accountCode || line.debit || line.credit).map((line) => (
                    <tr key={line.lineNo}><td className="table-number">{line.lineNo}</td><td>{line.summary}</td><td>{line.accountCode} {line.accountName}</td><td>{line.detail}</td><td className="table-number">{line.debit ? amountText(line.debit) : ""}</td><td className="table-number">{line.credit ? amountText(line.credit) : ""}</td></tr>
                  ))}
                </tbody>
                <tfoot><tr><th colSpan={4}>合计</th><th className="table-number">{amountText(selected.amount)}</th><th className="table-number">{amountText(selected.amount)}</th></tr></tfoot>
              </ResizableTable>
            </div>
            {selected.attachments.length ? <ul className="voucher-attachment-list">{selected.attachments.map((file) => <li key={file.filePath}>{file.fileName}</li>)}</ul> : null}
            {message ? <p className="auth-hint">{message}</p> : null}
            <div className="modal-actions">
              {selected.status === "posted" ? <button type="button" className="btn" disabled={selected.periodClosed || unposting} onClick={() => void unpost(selected)}>{unposting ? "撤销中..." : "撤销记账"}</button> : null}
              <button type="button" className="btn btn-primary" disabled={selected.periodClosed || unposting} onClick={() => startEdit(selected)}>编辑</button>
              <button type="button" className="btn btn-danger" disabled={selected.periodClosed || unposting} onClick={() => void remove(selected)}>删除</button>
              <button type="button" className="btn" disabled={unposting} onClick={() => void refreshSelected()}>刷新</button>
              <button type="button" className="btn" disabled={unposting} onClick={() => setSelected(null)}>关闭</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
