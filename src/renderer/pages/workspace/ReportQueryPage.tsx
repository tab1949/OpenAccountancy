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

export function ReportQueryPage(): ReactElement {
  const { shellState } = useOutletContext<ShellContextState>();
  const navigate = useNavigate();
  const [settings, setSettings] = useState<BooksetSettings | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rows, setRows] = useState<ReportQueryRow[] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setSettings(null); setFrom(""); setTo(""); setRows(null); setMessage(""); setBusy(false);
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
    setBusy(true); setMessage(""); setRows(null);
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
      if (generation.current === current) setRows(result);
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
        setMessage("报表已删除。");
      }
    } catch (error) {
      if (generation.current === current) setMessage(`删除失败：${errorText(error)}`);
    } finally { if (generation.current === current) setBusy(false); }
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
      <button type="button" className="btn btn-primary" disabled={busy || !settings || Boolean(from) !== Boolean(to)} onClick={() => void search()}>查询</button>
    </div>
    <p>未指定期间时查询当前会计年度；查询与期间有重叠的报表，资产负债表按结束期间查询。</p>
    {message && <p role="status">{message}</p>}
    {rows && <div className="voucher-result-scroll"><ResizableTable className="voucher-result-table">
      <thead><tr><th>类型</th><th>编号</th><th>保存时间</th><th>会计期间</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>{rows.length === 0 ? <tr><td colSpan={6}>所选期间没有报表。</td></tr> : rows.map((row) =>
        <tr key={`${row.kind}-${key(row.range.from)}-${key(row.range.to)}`} className="report-query-row"
          tabIndex={0} onClick={() => { if (!busy) navigate(reportPath(row)); }}
          onKeyDown={(event) => { if (!busy && event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault(); navigate(reportPath(row));
          } }}>
          <td><Link to={reportPath(row)} onClick={(event) => event.stopPropagation()}>{titles[row.kind]}</Link></td>
          <td>{row.number}</td><td>{savedTimeText(row.savedAt)}</td><td>{queryPeriodText(row.range)}</td><td>{row.status === "draft" ? "草稿（已保存）" : "已入库"}</td>
          <td><button type="button" className="btn btn-danger" disabled={busy} onClick={(event) => {
            event.stopPropagation(); void remove(row);
          }}>删除</button></td>
        </tr>)}</tbody>
    </ResizableTable></div>}
  </section>;
}
