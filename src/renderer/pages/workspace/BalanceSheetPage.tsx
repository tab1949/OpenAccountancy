import { useEffect, useRef, useState } from "react";
import { ResizableTable } from "../../components/ResizableTable";
import type { ReactElement } from "react";
import { useLocation, useOutletContext } from "react-router-dom";
import { formatPeriodRange } from "../../../common/accountingPeriod";
import {
  balanceSheetBalance, balanceSheetFormulaOverrides, balanceSheetImbalances, balanceSheetRows, balanceSheetTemplates, formatReportAmountInput, recalculateBalanceSheet,
  type BalanceSheetItem, type BalanceSheetReport, type BalanceSheetStandard
} from "../../../common/balanceSheet";
import type { BooksetSettings, PeriodKey, PeriodRange } from "../../../common/contracts";
import type { ShellContextState } from "../types";
import { reportRangeFromSearch } from "./reportNavigation";

function periodKey(period: PeriodKey): string { return `${period.year}:${period.periodNo}`; }
function parsePeriod(value: string): PeriodKey {
  const [year, periodNo] = value.split(":").map(Number);
  return { year: year!, periodNo: periodNo! };
}
function comparePeriods(left: PeriodKey, right: PeriodKey): number {
  return left.year - right.year || left.periodNo - right.periodNo;
}
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export function BalanceSheetPage(): ReactElement {
  const { shellState } = useOutletContext<ShellContextState>();
  const location = useLocation();
  const [settings, setSettings] = useState<BooksetSettings | null>(null);
  const [fromPeriod, setFromPeriod] = useState("");
  const [period, setPeriod] = useState("");
  const [report, setReport] = useState<BalanceSheetReport | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const unsaved = useRef(false);
  const editedAmounts = useRef(new Map<string, { label: string; value: string }>());
  const editSession = useRef<{ created: boolean; reopened: boolean } | null>(null);
  const standard: BalanceSheetStandard = settings?.identity.accountingStandard ?? "ASBE_2006";
  const template = balanceSheetTemplates[standard];

  useEffect(() => {
    let active = true;
    setSettings(null);
    setFromPeriod("");
    setPeriod("");
    setReport(null);
    setEditing(false);
    setMessage("");
    void window.openAccountancy.getBooksetSettings().then((result) => {
      if (!active) return;
      if (!result) throw new Error("请先打开账套。");
      setSettings(result);
      const selected = reportRangeFromSearch(location.search, result.periods.items);
      if (selected) { setFromPeriod(periodKey(selected.from)); setPeriod(periodKey(selected.to)); }
    }).catch((error: unknown) => { if (active) setMessage(`读取账套设置失败：${errorText(error)}`); });
    return () => { active = false; };
  }, [shellState.activeBooksetId, shellState.activeBooksetLabel, shellState.hasOpenedBookset, location.search]);

  useEffect(() => {
    let active = true;
    editSession.current = null;
    editedAmounts.current.clear();
    setReport(null);
    setEditing(false);
    setMessage("");
    if (!period) { setBusy(false); return () => { active = false; }; }
    setBusy(true);
    void window.openAccountancy.getBalanceSheet(parsePeriod(period)).then((result) => {
      if (active) setReport(result);
    }).catch((error: unknown) => { if (active) setMessage(`读取报表失败：${errorText(error)}`); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [period, shellState.activeBooksetId, shellState.activeBooksetLabel]);

  useEffect(() => {
    const leave = (event: BeforeUnloadEvent): void => {
      if (unsaved.current) { event.preventDefault(); event.returnValue = ""; }
    };
    const click = (event: MouseEvent): void => {
      if (unsaved.current && event.target instanceof Node && !panel.current?.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        setMessage("本次填写尚未保存，请先保存或取消。");
      }
    };
    window.addEventListener("beforeunload", leave);
    document.addEventListener("click", click, true);
    return () => { window.removeEventListener("beforeunload", leave); document.removeEventListener("click", click, true); };
  }, []);

  const save = (next: BalanceSheetReport, final = false): boolean => {
    const invalid = [...editedAmounts.current.values()].find(({ value }) => formatReportAmountInput(value) === null);
    if (invalid) {
      setMessage(`${invalid.label}金额无效，请填写不超过两位小数的金额。`);
      return false;
    }
    const imbalances = balanceSheetImbalances(next.data, template.priorLabel);
    if (imbalances.length) {
      const warning = `资产负债表不平衡，${imbalances.join("、")}的资产总计与负债和所有者权益（或股东权益）总计不相等，请修正后再保存。`;
      window.alert(warning);
      setMessage(warning);
      return false;
    }
    const result = window.openAccountancy.saveBalanceSheet(next, final, editSession.current?.reopened ?? false);
    if (!result.ok || !result.report) {
      unsaved.current = true;
      setDirty(true);
      setReport(next);
      setMessage(`保存失败：${result.message}`);
      return false;
    }
    unsaved.current = false;
    setDirty(false);
    setReport(result.report);
    editSession.current = null;
    editedAmounts.current.clear();
    setEditing(false);
    setMessage(result.message);
    return true;
  };
  const change = (column: "current" | "prior", entry: BalanceSheetItem, value: string): void => {
    if (!report || report.status !== "draft" || (entry.formula && !balanceSheetFormulaOverrides(report, column).has(entry.id)) ||
        !(column === "current" ? report.manual : report.priorManual).includes(entry.id)) return;
    editedAmounts.current.set(`${column}:${entry.id}`, { label: entry.label, value });
    let values = { ...report.data[column], [entry.id]: value };
    try {
      values = recalculateBalanceSheet(standard, values, balanceSheetFormulaOverrides(report, column));
      unsaved.current = true;
      setDirty(true);
      setReport({ ...report, data: { ...report.data, [column]: values } });
      setMessage("修改尚未保存。");
    } catch (error) {
      unsaved.current = true;
      setDirty(true);
      setReport({ ...report, data: { ...report.data, [column]: values } });
      setMessage(`计算失败：${errorText(error)}，请修正金额后重试。`);
    }
  };
  const formatInput = (column: "current" | "prior", entry: BalanceSheetItem, value: string): void => {
    if (!editedAmounts.current.has(`${column}:${entry.id}`)) return;
    const formatted = formatReportAmountInput(value);
    if (formatted === null) setMessage(`${entry.label}金额无效，请填写不超过两位小数的金额。`);
    else if (formatted !== value) change(column, entry, formatted);
  };
  const selectPeriod = (value: string): void => {
    if (dirty) { setMessage("本次填写尚未保存，请先保存或取消。"); return; }
    setPeriod(value);
    if (value && fromPeriod && comparePeriods(parsePeriod(fromPeriod), parsePeriod(value)) > 0) setFromPeriod(value);
  };
  const selectStartPeriod = (value: string): void => {
    if (dirty) { setMessage("本次填写尚未保存，请先保存或取消。"); return; }
    setFromPeriod(value);
    if (!value) setPeriod("");
    if (value && period && comparePeriods(parsePeriod(value), parsePeriod(period)) > 0) setPeriod(value);
  };
  const create = async (): Promise<void> => {
    if (!period) return;
    setBusy(true);
    unsaved.current = true;
    setDirty(true);
    try {
      const result = await window.openAccountancy.createBalanceSheet(parsePeriod(period));
      editSession.current = { created: true, reopened: false };
      unsaved.current = true;
      setDirty(true);
      setReport(result);
      setEditing(true);
      setMessage("已按已记账总账余额填列；黄色项目需要人工分析。");
    } catch (error) { unsaved.current = false; setDirty(false); setMessage(`填列失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const cancel = async (): Promise<void> => {
    if (!period || !report || !editSession.current || !window.confirm("确定取消本次填写并放弃修改？")) return;
    setBusy(true);
    try {
      let current: BalanceSheetReport | null;
      if (editSession.current.created) {
        const key = { year: report.year, periodNo: report.periodNo };
        await window.openAccountancy.deleteReport({ booksetId: report.booksetId, kind: "balance-sheet",
          range: { from: key, to: key }, number: report.data.number, savedAt: null, status: "draft", revision: report.revision });
        current = null;
      } else {
        current = await window.openAccountancy.getBalanceSheet(parsePeriod(period));
      }
      setReport(current);
      setEditing(false);
      editedAmounts.current.clear();
      unsaved.current = false;
      setDirty(false);
      editSession.current = null;
      setCancelFailed(false);
      setMessage("已取消本次填写。");
    } catch (error) { setCancelFailed(true); setMessage(`取消失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const reloadAfterCancelFailure = async (): Promise<void> => {
    if (!period || !window.confirm("将放弃本次修改并重新加载现有报表；已有草稿将保留。确认继续？")) return;
    setBusy(true);
    try {
      setReport(await window.openAccountancy.getBalanceSheet(parsePeriod(period)));
      setEditing(false); unsaved.current = false; setDirty(false); setCancelFailed(false); editSession.current = null;
      editedAmounts.current.clear();
      setMessage("已放弃本次修改并重新加载报表。");
    } catch (error) { setMessage(`重新加载失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const exportReport = async (format: "pdf" | "xlsx"): Promise<void> => {
    if (!report) return;
    setBusy(true);
    try {
      if (!fromPeriod || !period) return;
      const result = await window.openAccountancy.exportBalanceSheet(
        report, { from: parsePeriod(fromPeriod), to: parsePeriod(period) }, format);
      setMessage(result.message);
    } catch (error) { setMessage(`导出失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const reopen = async (): Promise<void> => {
    if (!report || !window.confirm("确定重新编制？保存后报表将出库，已生成报表的年初余额不会自动更新。")) return;
    try {
      const current = recalculateBalanceSheet(standard, report.data.current, balanceSheetFormulaOverrides(report, "current"));
      const prior = recalculateBalanceSheet(standard, report.data.prior, balanceSheetFormulaOverrides(report, "prior"));
      editSession.current = { created: false, reopened: true };
      unsaved.current = true;
      setDirty(true);
      setReport({ ...report, status: "draft", data: { ...report.data, current, prior } });
      setEditing(true);
      setMessage("正在重新编制；保存前原报表仍为已入库状态。");
    } catch (error) { setMessage(`重新编制失败：${errorText(error)}`); }
  };
  const cells = (entry: BalanceSheetItem | undefined, side: string, indent: number): ReactElement[] => {
    if (!entry) return [0, 1, 2, 3].map((index) => <td key={`${side}-${index}`} />);
    if (entry.heading) return [<td key={`${side}-line`} />, <td key={`${side}-heading`}>{entry.label}</td>,
      ...[2, 3].map((index) => <td key={`${side}-${index}`} />)];
    return [
      <td key={`${side}-line`} className="table-number">{entry.line}</td>,
      <td key={`${side}-label`} className={entry.formula ? "statement-calculated" : undefined}
        style={indent ? { paddingLeft: 7 + indent * 16 } : undefined}>{entry.label}</td>,
      ...(["current", "prior"] as const).map((column) => {
        const value = report?.data[column][entry.id] ?? "";
        const requiresInput = Boolean(report && (!entry.formula || balanceSheetFormulaOverrides(report, column).has(entry.id)) &&
          (column === "current" ? report.manual : report.priorManual).includes(entry.id));
        const unbalanced = Boolean(report && balanceSheetBalance(report.data[column]) === false);
        return <td key={`${side}-${column}`} className={`table-number${requiresInput ? " balance-sheet-manual" : entry.formula ? " statement-calculated" : ""}`}>
          {editing && report?.status === "draft"
            ? <input aria-label={`${entry.label} ${column === "current" ? "期末余额" : template.priorLabel}`}
                className={unbalanced ? "balance-sheet-unbalanced" : undefined} aria-invalid={unbalanced || undefined}
                value={value} inputMode="decimal" disabled={busy || !requiresInput}
                onChange={(event) => change(column, entry, event.target.value)}
                onBlur={(event) => formatInput(column, entry, event.target.value)} />
            : value}
        </td>;
      })
    ];
  };
  const periods = settings?.periods.items ?? [];
  const from = fromPeriod ? parsePeriod(fromPeriod) : null;
  const selectedEnd = periods.find((item) => periodKey(item) === period);
  const range: PeriodRange | null = from && selectedEnd
    ? { from, to: { year: selectedEnd.year, periodNo: selectedEnd.periodNo } }
    : null;

  return <section className="panel balance-sheet-page" ref={panel}>
    <h2>资产负债表</h2>
    <div className="ledger-filters">
      <label>起始期间<select value={fromPeriod} disabled={busy} onChange={(event) => selectStartPeriod(event.target.value)}>
        <option value="">请选择</option>{periods.filter((item) => !period || comparePeriods(item, parsePeriod(period)) <= 0).map((item) =>
          <option key={periodKey(item)} value={periodKey(item)}>{item.year}年{String(item.periodNo).padStart(2, "0")}期</option>)}
      </select></label>
      <label>结束期间<select value={period} disabled={busy || !from} onChange={(event) => selectPeriod(event.target.value)}>
        <option value="">请选择</option>{periods.filter((item) => !from || comparePeriods(item, from) >= 0).map((item) =>
          <option key={periodKey(item)} value={periodKey(item)}>{item.year}年{String(item.periodNo).padStart(2, "0")}期</option>)}
      </select></label>
      {period && !report && !busy && !message.startsWith("读取报表失败") &&
        <button type="button" className="btn btn-primary" onClick={() => void create()}>填列表格</button>}
      {report?.status === "draft" && !editing && <button type="button" className="btn" disabled={busy}
        onClick={() => { editSession.current = { created: false, reopened: false }; setCancelFailed(false); setEditing(true); }}>编辑</button>}
      {report?.status === "draft" && editing && <>
        <button type="button" className="btn" disabled={busy} onClick={() => save(report)}>保存</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => {
          if (window.confirm("入库后报表只读，可通过重新编制出库。确认入库？")) save(report, true);
        }}>入库</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void cancel()}>取消</button>
        {cancelFailed && <button type="button" className="btn" disabled={busy} onClick={() => void reloadAfterCancelFailure()}>放弃修改并重新加载</button>}
      </>}
      {report && (["pdf", "xlsx"] as const).map((format) =>
        <button key={format} type="button" className="btn" disabled={busy} onClick={() => void exportReport(format)}>导出 {format.toUpperCase()}</button>)}
      {report?.status === "final" && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void reopen()}>重新编制</button>}
    </div>
    {message && <p role="status">{message}</p>}
    {report && <p>{report.status === "final" ? "已入库，只读。" : "草稿：修改后请点击保存或入库；黄色项目需要人工分析。"}
      {" "}单位：{settings?.identity.baseCurrency}</p>}
    <p><label>表格编号：{editing && report?.status === "draft"
      ? <input aria-label="表格编号" maxLength={100} value={report.data.number} disabled={busy}
          onChange={(event) => {
            unsaved.current = true; setDirty(true); setMessage("修改尚未保存。");
            setReport({ ...report, data: { ...report.data, number: event.target.value } });
          }} />
      : report?.data.number ?? template.title}</label>
      {"　"}编制单位：{settings?.identity.companyName ?? ""}　{range ? `期间：${formatPeriodRange(range)}　` : ""}
      日期：{selectedEnd?.endDate ?? ""}</p>
    <div className="voucher-result-scroll"><ResizableTable className="voucher-result-table balance-sheet-table">
      <thead><tr>{["行次", "资产", "期末余额", template.priorLabel, "行次", "负债和所有者权益（或股东权益）", "期末余额", template.priorLabel]
        .map((label, index) => <th key={`${label}-${index}`}>{label}</th>)}</tr></thead>
      <tbody>{balanceSheetRows(standard).map(({ asset, liability, assetIndent, liabilityIndent }, index) =>
        <tr key={index}>
          {cells(asset, "asset", assetIndent)}{cells(liability, "liability", liabilityIndent)}
        </tr>)}</tbody>
    </ResizableTable></div>
  </section>;
}
