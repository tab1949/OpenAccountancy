import { useEffect, useRef, useState } from "react";
import { ResizableTable } from "../../components/ResizableTable";
import type { ReactElement } from "react";
import { useOutletContext } from "react-router-dom";
import { flowStatementTemplates, recalculateFlowStatement, type FlowStatementColumn, type FlowStatementKind, type FlowStatementReport } from "../../../common/flowStatements";
import { formatPeriodRange } from "../../../common/accountingPeriod";
import type { BalanceSheetItem, BalanceSheetStandard } from "../../../common/balanceSheet";
import type { BooksetSettings, PeriodKey, PeriodRange } from "../../../common/contracts";
import type { ShellContextState } from "../types";

function key(period: PeriodKey): string { return `${period.year}:${period.periodNo}`; }
function comparePeriods(left: PeriodKey, right: PeriodKey): number {
  return left.year - right.year || left.periodNo - right.periodNo;
}
function parse(value: string): PeriodKey {
  const [year, periodNo] = value.split(":").map(Number);
  return { year: year!, periodNo: periodNo! };
}
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export function FlowStatementPage({ kind }: { kind: FlowStatementKind }): ReactElement {
  const { shellState } = useOutletContext<ShellContextState>();
  const [settings, setSettings] = useState<BooksetSettings | null>(null);
  const [fromPeriod, setFromPeriod] = useState("");
  const [toPeriod, setToPeriod] = useState("");
  const [report, setReport] = useState<FlowStatementReport | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);
  const panel = useRef<HTMLElement>(null), unsaved = useRef(false);
  const standard: BalanceSheetStandard = settings?.identity.accountingStandard ?? "ASBE_2006";
  const template = flowStatementTemplates[kind][standard];
  const range: PeriodRange | null = fromPeriod && toPeriod
    ? { from: parse(fromPeriod), to: parse(toPeriod) }
    : null;

  useEffect(() => {
    let active = true;
    setSettings(null); setFromPeriod(""); setToPeriod(""); setReport(null); setEditing(false); setMessage("");
    void window.openAccountancy.getBooksetSettings().then((result) => {
      if (!active) return;
      if (!result) throw new Error("请先打开账套。");
      setSettings(result);
    }).catch((error: unknown) => { if (active) setMessage(`读取账套设置失败：${errorText(error)}`); });
    return () => { active = false; };
  }, [kind, shellState.activeBooksetLabel, shellState.hasOpenedBookset]);

  useEffect(() => {
    let active = true;
    setReport(null); setEditing(false); setMessage("");
    if (!range) { setBusy(false); return () => { active = false; }; }
    setBusy(true);
    void window.openAccountancy.getFlowStatement(kind, range).then((result) => { if (active) setReport(result); })
      .catch((error: unknown) => { if (active) setMessage(`读取报表失败：${errorText(error)}`); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [kind, fromPeriod, toPeriod, shellState.activeBooksetLabel]);

  useEffect(() => {
    const leave = (event: BeforeUnloadEvent): void => { if (unsaved.current) { event.preventDefault(); event.returnValue = ""; } };
    const click = (event: MouseEvent): void => {
      if (unsaved.current && event.target instanceof Node && !panel.current?.contains(event.target)) {
        event.preventDefault(); event.stopPropagation(); setMessage("草稿尚未保存，请先重试保存，避免丢失修改。");
      }
    };
    window.addEventListener("beforeunload", leave); document.addEventListener("click", click, true);
    return () => { window.removeEventListener("beforeunload", leave); document.removeEventListener("click", click, true); };
  }, []);

  const save = (next: FlowStatementReport, final = false): boolean => {
    const result = window.openAccountancy.saveFlowStatement(next, final);
    if (!result.ok || !result.report) {
      unsaved.current = true; setDirty(true); setReport(next); setMessage(`保存失败：${result.message}`); return false;
    }
    unsaved.current = false; setDirty(false); setReport(result.report);
    if (final) setEditing(false);
    setMessage(result.message); return true;
  };
  const change = (column: FlowStatementColumn, entry: BalanceSheetItem, value: string): void => {
    if (!report || report.status !== "draft" || entry.formula || !report.manual[column].includes(entry.id)) return;
    let values = { ...report.data[column], [entry.id]: value };
    try {
      values = recalculateFlowStatement(template, values);
      save({ ...report, data: { ...report.data, [column]: values } });
    } catch (error) {
      unsaved.current = true; setDirty(true); setReport({ ...report, data: { ...report.data, [column]: values } });
      setMessage(`计算失败：${errorText(error)}，请修正金额后重试。`);
    }
  };
  const create = async (): Promise<void> => {
    if (!range) return;
    setBusy(true);
    try {
      setReport(await window.openAccountancy.createFlowStatement(kind, range));
      setEditing(true); setMessage("已填列可确定的项目；黄色项目需要人工分析。");
    } catch (error) { setMessage(`填列失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const discard = async (): Promise<void> => {
    if (!range || !window.confirm("将放弃未保存的修改并重新加载，确认继续？")) return;
    setBusy(true);
    try {
      setReport(await window.openAccountancy.getFlowStatement(kind, range));
      setEditing(false); unsaved.current = false; setDirty(false); setMessage("已重新加载报表。");
    } catch (error) { setMessage(`重新加载失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const reopen = async (): Promise<void> => {
    if (!report || !window.confirm("确定将已入库报表出库并重新编制？")) return;
    setBusy(true);
    try { setReport(await window.openAccountancy.reopenFlowStatement(report)); setEditing(true); setMessage("报表已出库，可以重新编辑。"); }
    catch (error) { setMessage(`出库失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const exportReport = async (format: "pdf" | "xlsx"): Promise<void> => {
    if (!report) return;
    if (dirty) { setMessage("草稿尚未保存，请先修正并保存后再导出。"); return; }
    setBusy(true);
    try { setMessage((await window.openAccountancy.exportFlowStatement(kind, report.range, report.booksetId, format)).message); }
    catch (error) { setMessage(`导出失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const selectStart = (value: string): void => {
    if (dirty) { setMessage("草稿尚未保存，请先重试保存。"); return; }
    setFromPeriod(value);
    if (!value) setToPeriod("");
    if (value && toPeriod && comparePeriods(parse(value), parse(toPeriod)) > 0) setToPeriod(value);
  };
  const selectEnd = (value: string): void => {
    if (dirty) { setMessage("草稿尚未保存，请先重试保存。"); return; }
    setToPeriod(value);
    if (value && fromPeriod && comparePeriods(parse(fromPeriod), parse(value)) > 0) setFromPeriod(value);
  };
  const periods = settings?.periods.items ?? [];
  const from = fromPeriod ? parse(fromPeriod) : null;
  const to = toPeriod ? parse(toPeriod) : null;
  const selectedEnd = to && periods.find((item) => key(item) === toPeriod);

  return <section className="panel flow-statement-page" ref={panel}>
    <h2>{template.title}</h2>
    <div className="ledger-filters">
      <label>起始期间<select value={fromPeriod} disabled={busy} onChange={(event) => selectStart(event.target.value)}>
        <option value="">请选择</option>{periods.filter((item) => !to || comparePeriods(item, to) <= 0).map((item) =>
          <option key={key(item)} value={key(item)}>{item.year}年{String(item.periodNo).padStart(2, "0")}期</option>)}</select></label>
      <label>结束期间<select value={toPeriod} disabled={busy || !from} onChange={(event) => selectEnd(event.target.value)}>
        <option value="">请选择</option>{periods.filter((item) => !from || comparePeriods(item, from) >= 0).map((item) =>
          <option key={key(item)} value={key(item)}>{item.year}年{String(item.periodNo).padStart(2, "0")}期</option>)}</select></label>
      {range && !report && !busy && !message.startsWith("读取报表失败") && <button type="button" className="btn btn-primary" onClick={() => void create()}>填列表格</button>}
      {report?.status === "draft" && !editing && <button type="button" className="btn" onClick={() => setEditing(true)}>编辑</button>}
      {report?.status === "draft" && editing && <>
        <button type="button" className="btn" onClick={() => { if (save(report)) setEditing(false); }}>保存</button>
        <button type="button" className="btn btn-primary" onClick={() => {
          if (window.confirm("入库后报表只读，可通过重新编制出库。确认入库？")) save(report, true);
        }}>入库</button></>}
      {dirty && <button type="button" className="btn" disabled={busy} onClick={() => void discard()}>放弃未保存修改并重新加载</button>}
      {report && (["pdf", "xlsx"] as const).map((format) =>
        <button key={format} type="button" className="btn" disabled={busy} onClick={() => void exportReport(format)}>导出 {format.toUpperCase()}</button>)}
      {report?.status === "final" && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void reopen()}>重新编制</button>}
    </div>
    {message && <p role="status">{message}</p>}
    {report && <p>{report.status === "final" ? "已入库，只读。" : "草稿：修改后立即自动保存；黄色项目需要人工分析。"} 单位：{settings?.identity.baseCurrency}</p>}
    <p><label>表格编号：{editing && report?.status === "draft"
      ? <input aria-label="表格编号" maxLength={100} value={report.data.number} onChange={(event) => save({ ...report, data: { ...report.data, number: event.target.value } })} />
      : report?.data.number ?? template.number}</label>{"　"}编制单位：{settings?.identity.companyName ?? ""}
      {"　"}{range ? `期间：${formatPeriodRange(range)}　` : ""}日期：{selectedEnd?.endDate ?? ""}</p>
    <div className="voucher-result-scroll"><ResizableTable className="voucher-result-table flow-statement-table">
      <thead><tr>{["行次", "项目", ...template.columns].map((label, index) => <th key={`${label}-${index}`}>{label}</th>)}</tr></thead>
      <tbody>{template.items.map((entry) => <tr key={entry.id}>
        <td className="table-number">{entry.line}</td><td className={entry.formula ? "statement-calculated" : undefined}>{entry.label}</td>
        {(["first", "second"] as const).map((column, index) => {
          const value = report?.data[column][entry.id] ?? "";
          const manual = Boolean(report && !entry.heading && !entry.formula && report.manual[column].includes(entry.id));
          return <td key={column} className={`table-number${entry.formula ? " statement-calculated" : manual ? " balance-sheet-manual" : ""}`}>{!entry.heading && editing && report?.status === "draft"
            ? <input aria-label={`${entry.label} ${template.columns[index]}`} value={value} inputMode="decimal" disabled={!manual} onChange={(event) => change(column, entry, event.target.value)} />
            : value}</td>;
        })}
      </tr>)}</tbody>
    </ResizableTable></div>
  </section>;
}
