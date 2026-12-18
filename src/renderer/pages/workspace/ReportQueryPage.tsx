import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import type { BooksetSettings, PeriodKey, ReportQueryRow } from "../../../common/contracts";
import { formatPeriodRange } from "../../../common/accountingPeriod";
import { ResizableTable } from "../../components/ResizableTable";
import type { ShellContextState } from "../types";
import { reportPath } from "./reportNavigation";

const titles: Record<ReportQueryRow["kind"], string> = {
  "balance-sheet": "资产负债表", income: "利润表", cashflow: "现金流量表"
};
function key(period: PeriodKey): string { return `${period.year}:${period.periodNo}`; }
function rowKey(row: ReportQueryRow): string { return `${row.kind}-${key(row.range.from)}-${key(row.range.to)}`; }
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }
export function queryPeriodText(range: ReportQueryRow["range"]): string {
  const label = (period: PeriodKey) => `${period.year}年${String(period.periodNo).padStart(2, "0")}期`;
  return `${label(range.from)} - ${label(range.to)}`;
}
export function savedTimeText(value: string | null): string {
  if (value === null) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "时间无效" : date.toLocaleString("zh-CN", { hour12: false });
}
export function sortReportRows(rows: ReportQueryRow[], periods: BooksetSettings["periods"]["items"],
  sortKey: "savedAt" | "period", ascending: boolean): ReportQueryRow[] {
  return [...rows].sort((a, b) => {
    if (sortKey === "savedAt") {
      if (!a.savedAt || !b.savedAt) return a.savedAt ? -1 : b.savedAt ? 1 : 0;
      return (ascending ? 1 : -1) * a.savedAt.localeCompare(b.savedAt);
    }
    const aDate = periods.find((item) => key(item) === key(a.range.to))?.startDate ?? "";
    const bDate = periods.find((item) => key(item) === key(b.range.to))?.startDate ?? "";
    return (ascending ? 1 : -1) * aDate.localeCompare(bDate);
  });
}

export function ReportQueryPage(): ReactElement {
  const { shellState } = useOutletContext<ShellContextState>();
  const navigate = useNavigate();
  const [settings, setSettings] = useState<BooksetSettings | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rows, setRows] = useState<ReportQueryRow[] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [finalOnly, setFinalOnly] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sortKey, setSortKey] = useState<"savedAt" | "period">("period");
  const [ascending, setAscending] = useState(false);
  const [renaming, setRenaming] = useState<ReportQueryRow | null>(null);
  const [number, setNumber] = useState("");
  const [exportOpen, setExportOpen] = useState(false);
  const [formats, setFormats] = useState<Array<"pdf" | "xlsx">>(["pdf"]);
  const [destination, setDestination] = useState<"directory" | "zip">("directory");
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setSettings(null); setFrom(""); setTo(""); setRows(null); setMessage(""); setBusy(false);
    setSelected(new Set()); setRenaming(null); setExportOpen(false); setFinalOnly(false);
    if (shellState.activeBooksetId !== null) {
      void window.openAccountancy.getBooksetSettings().then((result) => {
        if (generation.current !== current) return;
        if (!result) throw new Error("请先打开账套。");
        setSettings(result);
      }).catch((error: unknown) => { if (generation.current === current) setMessage(`读取账套设置失败：${errorText(error)}`); });
    }
    return () => { generation.current += 1; };
  }, [shellState.activeBooksetId, shellState.hasOpenedBookset]);

  const periods = settings?.periods.items ?? [];
  const start = periods.find((item) => key(item) === from);
  const end = periods.find((item) => key(item) === to);
  const search = async (): Promise<void> => {
    if (shellState.activeBooksetId === null || !settings) return;
    const current = generation.current;
    setBusy(true); setMessage(""); setRows(null); setSelected(new Set());
    try {
      let first = start, last = end;
      if (!from && !to) {
        const year = shellState.currentAccountingPeriod?.year;
        if (year === undefined) throw new Error("请先选择当前会计日期。");
        const annual = periods.filter((item) => item.year === year).sort((a, b) => a.startDate.localeCompare(b.startDate));
        first = annual[0]; last = annual[annual.length - 1];
        if (!first || !last) throw new Error("当前会计年度没有会计期间。");
      }
      if (!first || !last) throw new Error("请选择完整的起止会计期间。");
      const result = await window.openAccountancy.queryReports(shellState.activeBooksetId, {
        from: { year: first.year, periodNo: first.periodNo }, to: { year: last.year, periodNo: last.periodNo }
      });
      if (generation.current === current) setRows(finalOnly ? result.filter((row) => row.status === "final") : result);
    } catch (error) {
      if (generation.current === current) setMessage(`查询失败：${errorText(error)}`);
    } finally { if (generation.current === current) setBusy(false); }
  };
  const remove = async (row: ReportQueryRow): Promise<void> => {
    const warning = row.status === "final" ? "该报表已入库；其他已生成报表的年初余额不会随之更新。" : "";
    if (!window.confirm(`确认删除${titles[row.kind]}（${formatPeriodRange(row.range)}）？${warning}删除后无法恢复。`)) return;
    const current = generation.current;
    setBusy(true); setMessage("");
    try {
      await window.openAccountancy.deleteReport(row);
      if (generation.current === current) {
        setRows((previous) => previous?.filter((item) => item !== row) ?? null);
        setSelected((previous) => { const next = new Set(previous); next.delete(rowKey(row)); return next; });
        setMessage("报表已删除。");
      }
    } catch (error) {
      if (generation.current === current) setMessage(`删除失败：${errorText(error)}`);
    } finally { if (generation.current === current) setBusy(false); }
  };
  const updateRow = (updated: ReportQueryRow): void => {
    setRows((previous) => previous?.map((row) => rowKey(row) === rowKey(updated) ? updated : row) ?? null);
  };
  const rename = async (): Promise<void> => {
    if (!renaming) return;
    const current = generation.current;
    setBusy(true); setMessage("");
    try {
      const updated = await window.openAccountancy.renameReport(renaming, number);
      if (generation.current === current) { updateRow(updated); setRenaming(null); setMessage("报表编号已修改。"); }
    } catch (error) { if (generation.current === current) setMessage(`修改失败：${errorText(error)}`); }
    finally { if (generation.current === current) setBusy(false); }
  };
  const finalize = async (row: ReportQueryRow): Promise<void> => {
    if (!window.confirm("入库后报表只读，可通过重新编制出库。确认入库？")) return;
    const current = generation.current;
    setBusy(true); setMessage("");
    try {
      const updated = await window.openAccountancy.finalizeReport(row);
      if (generation.current === current) { updateRow(updated); setMessage("报表已入库。"); }
    } catch (error) { if (generation.current === current) setMessage(`入库失败：${errorText(error)}`); }
    finally { if (generation.current === current) setBusy(false); }
  };
  const exportRows = async (items: ReportQueryRow[], selectedFormats: Array<"pdf" | "xlsx">,
    target: "single" | "directory" | "zip"): Promise<void> => {
    if (!items.length || !selectedFormats.length) return;
    const current = generation.current;
    setBusy(true); setMessage("");
    try {
      const result = await window.openAccountancy.exportReports(items, { formats: selectedFormats, destination: target });
      if (generation.current === current) { setMessage(result.message); if (result.ok) setExportOpen(false); }
    } catch (error) { if (generation.current === current) setMessage(`导出失败：${errorText(error)}`); }
    finally { if (generation.current === current) setBusy(false); }
  };
  const sortedRows = sortReportRows(rows ?? [], periods, sortKey, ascending);
  const selectedRows = sortedRows.filter((row) => selected.has(rowKey(row)));
  const allSelected = sortedRows.length > 0 && selectedRows.length === sortedRows.length;
  const chooseSort = (field: "savedAt" | "period"): void => {
    if (sortKey === field) setAscending(!ascending);
    else { setSortKey(field); setAscending(false); }
  };

  return <section className="panel">
    <h2>报表查询</h2>
    <div className="ledger-filters">
      <label>起始期间<select value={from} disabled={busy} onChange={(event) => {
        setFrom(event.target.value); setRows(null);
      }}><option value="">请选择</option>{periods.filter((item) => !end || item.startDate <= end.startDate)
        .map((item) => <option key={key(item)} value={key(item)}>{item.year}年{String(item.periodNo).padStart(2, "0")}期</option>)}</select></label>
      <label>结束期间<select value={to} disabled={busy} onChange={(event) => {
        setTo(event.target.value); setRows(null);
      }}><option value="">请选择</option>{periods.filter((item) => !start || item.startDate >= start.startDate)
        .map((item) => <option key={key(item)} value={key(item)}>{item.year}年{String(item.periodNo).padStart(2, "0")}期</option>)}</select></label>
      <label><input type="checkbox" checked={finalOnly} disabled={busy} onChange={(event) => {
        setFinalOnly(event.target.checked); setRows(null); setSelected(new Set());
      }} />已入库</label>
      <button type="button" className="btn btn-primary" disabled={busy || !settings || Boolean(from) !== Boolean(to)} onClick={() => void search()}>查询</button>
      {selectedRows.length > 0 && <button type="button" className="btn" disabled={busy}
        onClick={() => { setMessage(""); setExportOpen(true); }}>批量导出...</button>}
    </div>
    <p>未指定期间时查询当前会计年度；查询与期间有重叠的报表，资产负债表按结束期间查询。</p>
    {message && <p role="status">{message}</p>}
    {rows && <div className="voucher-result-scroll"><ResizableTable className="voucher-result-table">
      <thead><tr><th><input type="checkbox" aria-label="全选报表" checked={allSelected} disabled={busy || !sortedRows.length}
        ref={(element) => { if (element) element.indeterminate = selectedRows.length > 0 && !allSelected; }}
        onChange={(event) => setSelected(event.target.checked ? new Set(sortedRows.map(rowKey)) : new Set())} /></th><th>类型</th><th>编号</th>
        <th><button type="button" onClick={() => chooseSort("savedAt")}>保存时间{sortKey === "savedAt" ? ascending ? " ↑" : " ↓" : ""}</button></th>
        <th><button type="button" onClick={() => chooseSort("period")}>会计期间（按结束期间）{sortKey === "period" ? ascending ? " ↑" : " ↓" : ""}</button></th>
        <th>状态</th><th>操作</th></tr></thead>
      <tbody>{rows.length === 0 ? <tr><td colSpan={7}>所选期间没有报表。</td></tr> : sortedRows.map((row) =>
        <tr key={rowKey(row)} className="report-query-row"
          tabIndex={0} onClick={() => { if (!busy) navigate(reportPath(row)); }}
          onKeyDown={(event) => { if (!busy && event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault(); navigate(reportPath(row));
          } }}>
          <td onClick={(event) => event.stopPropagation()}><input type="checkbox" aria-label={`选择${titles[row.kind]} ${queryPeriodText(row.range)}`}
            checked={selected.has(rowKey(row))} disabled={busy} onChange={(event) => {
              const checked = event.target.checked;
              setSelected((previous) => { const next = new Set(previous); if (checked) next.add(rowKey(row)); else next.delete(rowKey(row)); return next; });
            }} /></td>
          <td><Link to={reportPath(row)} onClick={(event) => event.stopPropagation()}>{titles[row.kind]}</Link></td>
          <td><button type="button" className="link-button" disabled={busy} onClick={(event) => {
            event.stopPropagation(); setNumber(row.number); setMessage(""); setRenaming(row);
          }}>{row.number || "（空）"}</button></td>
          <td>{savedTimeText(row.savedAt)}</td><td>{queryPeriodText(row.range)}</td><td>{row.status === "draft" ? "草稿（已保存）" : "已入库"}</td>
          <td onClick={(event) => event.stopPropagation()}>
            <button type="button" className="btn" disabled={busy || row.status === "final"} onClick={() => void finalize(row)}>入库</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void exportRows([row], ["pdf"], "single")}>导出PDF</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void exportRows([row], ["xlsx"], "single")}>导出XLSX</button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove(row)}>删除</button>
          </td>
        </tr>)}</tbody>
    </ResizableTable></div>}
    {renaming && <div className="modal-backdrop" role="presentation">
      <div className="modal-card modal-card-narrow" role="dialog" aria-modal="true" aria-labelledby="report-number-title">
        <h2 id="report-number-title">修改报表编号</h2>
        <label>报表编号<input value={number} maxLength={100} disabled={busy} onChange={(event) => setNumber(event.target.value)} /></label>
        {message && <p role="status">{message}</p>}
        <div className="modal-actions"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void rename()}>确认</button>
          <button type="button" className="btn" disabled={busy} onClick={() => setRenaming(null)}>取消</button></div>
      </div>
    </div>}
    {exportOpen && <div className="modal-backdrop" role="presentation">
      <div className="modal-card modal-card-narrow" role="dialog" aria-modal="true" aria-labelledby="report-export-title">
        <h2 id="report-export-title">导出选项</h2>
        <fieldset className="voucher-export-options" disabled={busy}><legend>格式</legend>
          {(["pdf", "xlsx"] as const).map((format) => <label key={format}><input type="checkbox" checked={formats.includes(format)}
            onChange={(event) => setFormats(event.target.checked ? [...formats, format] : formats.filter((item) => item !== format))} /> {format.toUpperCase()}</label>)}
        </fieldset>
        <fieldset className="voucher-export-options" disabled={busy}><legend>文件</legend>
          <label><input type="radio" name="report-export-destination" checked={destination === "directory"} onChange={() => setDestination("directory")} /> 导出到目录</label>
          <label><input type="radio" name="report-export-destination" checked={destination === "zip"} onChange={() => setDestination("zip")} /> 导出到ZIP</label>
        </fieldset>
        {message && <p role="status">{message}</p>}
        <div className="modal-actions"><button type="button" className="btn btn-primary" disabled={busy || !formats.length}
          onClick={() => void exportRows(selectedRows, formats, destination)}>导出</button>
          <button type="button" className="btn" disabled={busy} onClick={() => setExportOpen(false)}>取消</button></div>
      </div>
    </div>}
  </section>;
}
