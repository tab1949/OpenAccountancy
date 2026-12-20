import { useEffect, useRef, useState } from "react";
import { ResizableTable } from "../../components/ResizableTable";
import type { ReactElement } from "react";
import { useLocation, useOutletContext } from "react-router-dom";
import {
  cashflowStatementIndentLevels, flowStatementInterestAccountNames, flowStatementTemplates, incomeStatementIndentLevels,
  recalculateFlowStatement, type FlowStatementColumn, type FlowStatementInterestAccountId,
  type FlowStatementInterestAccountMappings, type FlowStatementKind, type FlowStatementReport
} from "../../../common/flowStatements";
import { formatPeriodRange } from "../../../common/accountingPeriod";
import { formatReportAmountInput, type BalanceSheetItem, type BalanceSheetStandard } from "../../../common/balanceSheet";
import type { BooksetSettings, ChartAccount, PeriodKey, PeriodRange, ReportQueryRow } from "../../../common/contracts";
import type { ShellContextState } from "../types";
import { reportRangeFromSearch } from "./reportNavigation";

function key(period: PeriodKey): string { return `${period.year}:${period.periodNo}`; }
function reportKey(range: PeriodRange): string { return `${key(range.from)}-${key(range.to)}`; }
function comparePeriods(left: PeriodKey, right: PeriodKey): number {
  return left.year - right.year || left.periodNo - right.periodNo;
}
function parse(value: string): PeriodKey {
  const [year, periodNo] = value.split(":").map(Number);
  return { year: year!, periodNo: periodNo! };
}
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function interestAccountLabel(id: FlowStatementInterestAccountId): string {
  return id === "interestExpense" ? "利息费用" : "利息收入";
}
function findInterestAccount(accounts: ChartAccount[], id: FlowStatementInterestAccountId): ChartAccount | undefined {
  const matches = flowStatementInterestAccountNames[id];
  return matches.map((name) => accounts.find((account) => account.category === "损益" && account.level > 1 && account.name === name) ??
    accounts.find((account) => account.category === "损益" && account.name === name)).find((account) => account !== undefined);
}

export function FlowStatementPage({ kind }: { kind: FlowStatementKind }): ReactElement {
  const { shellState } = useOutletContext<ShellContextState>();
  const location = useLocation();
  const [settings, setSettings] = useState<BooksetSettings | null>(null);
  const [savedIncomeReports, setSavedIncomeReports] = useState<ReportQueryRow[]>([]);
  const [selectedPreviousReport, setSelectedPreviousReport] = useState("");
  const [fromPeriod, setFromPeriod] = useState("");
  const [toPeriod, setToPeriod] = useState("");
  const [report, setReport] = useState<FlowStatementReport | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const [interestSelection, setInterestSelection] = useState<{ id: FlowStatementInterestAccountId; accounts: ChartAccount[] } | null>(null);
  const [selectedInterestCode, setSelectedInterestCode] = useState("");
  const panel = useRef<HTMLElement>(null), unsaved = useRef(false);
  const editedAmounts = useRef(new Map<string, { label: string; value: string }>());
  const editSession = useRef<{ created: boolean; reopened: boolean } | null>(null);
  const interestSelectionResolver = useRef<((accountCode: string | null) => void) | null>(null);
  const standard: BalanceSheetStandard = settings?.identity.accountingStandard ?? "ASBE_2006";
  const template = flowStatementTemplates[kind][standard];
  const indentLevels = kind === "income" ? incomeStatementIndentLevels(template.items) : cashflowStatementIndentLevels(template.items);
  const range: PeriodRange | null = fromPeriod && toPeriod
    ? { from: parse(fromPeriod), to: parse(toPeriod) }
    : null;

  useEffect(() => {
    let active = true;
    setSettings(null); setSavedIncomeReports([]); setSelectedPreviousReport("");
    setFromPeriod(""); setToPeriod(""); setReport(null); setEditing(false); setMessage("");
    void window.openAccountancy.getBooksetSettings().then((result) => {
      if (!active) return;
      if (!result) throw new Error("请先打开账套。");
      setSettings(result);
      const selected = reportRangeFromSearch(location.search, result.periods.items);
      if (selected) { setFromPeriod(key(selected.from)); setToPeriod(key(selected.to)); }
    }).catch((error: unknown) => { if (active) setMessage(`读取账套设置失败：${errorText(error)}`); });
    return () => { active = false; };
  }, [kind, shellState.activeBooksetId, shellState.activeBooksetLabel, shellState.hasOpenedBookset, location.search]);

  useEffect(() => {
    const periods = settings?.periods.items;
    const booksetId = shellState.activeBooksetId;
    if (kind !== "income" || !periods?.length || typeof booksetId !== "number") {
      setSavedIncomeReports([]);
      return;
    }
    let active = true;
    const ordered = [...periods].sort((left, right) => comparePeriods(left, right));
    const range = { from: ordered[0]!, to: ordered[ordered.length - 1]! };
    void window.openAccountancy.queryReports(booksetId, range).then((reports) => {
      if (active) setSavedIncomeReports(reports.filter((item) => item.kind === "income"));
    }).catch((error: unknown) => {
      if (active) setMessage(`读取已保存利润表失败：${errorText(error)}`);
    });
    return () => { active = false; };
  }, [kind, settings, shellState.activeBooksetId, fromPeriod, toPeriod]);

  useEffect(() => {
    let active = true;
    editSession.current = null;
    editedAmounts.current.clear();
    setReport(null); setEditing(false); setMessage("");
    if (!range) { setBusy(false); return () => { active = false; }; }
    setBusy(true);
    void window.openAccountancy.getFlowStatement(kind, range).then((result) => { if (active) setReport(result); })
      .catch((error: unknown) => { if (active) setMessage(`读取报表失败：${errorText(error)}`); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [kind, fromPeriod, toPeriod, shellState.activeBooksetId, shellState.activeBooksetLabel]);

  useEffect(() => {
    const leave = (event: BeforeUnloadEvent): void => { if (unsaved.current) { event.preventDefault(); event.returnValue = ""; } };
    const click = (event: MouseEvent): void => {
      if (unsaved.current && event.target instanceof Node && !panel.current?.contains(event.target)) {
        event.preventDefault(); event.stopPropagation(); setMessage("本次填写尚未保存，请先保存或取消。");
      }
    };
    window.addEventListener("beforeunload", leave); document.addEventListener("click", click, true);
    return () => { window.removeEventListener("beforeunload", leave); document.removeEventListener("click", click, true); };
  }, []);

  const save = (next: FlowStatementReport, final = false): boolean => {
    const invalid = [...editedAmounts.current.values()].find(({ value }) => formatReportAmountInput(value) === null);
    if (invalid) {
      setMessage(`${invalid.label}数值无效，请填写不超过两位小数的数值。`);
      return false;
    }
    const result = window.openAccountancy.saveFlowStatement(next, final, editSession.current?.reopened ?? false);
    if (!result.ok || !result.report) {
      unsaved.current = true; setDirty(true); setReport(next); setMessage(`保存失败：${result.message}`); return false;
    }
    unsaved.current = false; setDirty(false); setReport(result.report);
    editSession.current = null; setEditing(false);
    editedAmounts.current.clear();
    setMessage(result.message); return true;
  };
  const change = (column: FlowStatementColumn, entry: BalanceSheetItem, value: string): void => {
    if (!report || report.status !== "draft" || entry.formula || !report.manual[column].includes(entry.id)) return;
    editedAmounts.current.set(`${column}:${entry.id}`, { label: entry.label, value });
    const columnValues = column === "cumulative" ? report.data.cumulative : report.data[column];
    let values = { ...columnValues, [entry.id]: value };
    try {
      values = recalculateFlowStatement(template, values);
      unsaved.current = true; setDirty(true);
      setReport({ ...report, data: column === "cumulative"
        ? { ...report.data, cumulative: values }
        : { ...report.data, [column]: values } });
      setMessage("修改尚未保存。");
    } catch (error) {
      unsaved.current = true; setDirty(true);
      setReport({ ...report, data: column === "cumulative"
        ? { ...report.data, cumulative: values }
        : { ...report.data, [column]: values } });
      setMessage(`计算失败：${errorText(error)}，请修正金额后重试。`);
    }
  };
  const formatInput = (column: FlowStatementColumn, entry: BalanceSheetItem, value: string): void => {
    if (!editedAmounts.current.has(`${column}:${entry.id}`)) return;
    const formatted = formatReportAmountInput(value);
    if (formatted === null) setMessage(`${entry.label}数值无效，请填写不超过两位小数的数值。`);
    else if (formatted !== value) change(column, entry, formatted);
  };
  const selectInterestAccount = (id: FlowStatementInterestAccountId, accounts: ChartAccount[]): Promise<string | null> =>
    new Promise((resolve) => {
      interestSelectionResolver.current = resolve;
      setSelectedInterestCode("");
      setInterestSelection({ id, accounts });
    });
  const finishInterestSelection = (accountCode: string | null): void => {
    const resolve = interestSelectionResolver.current;
    interestSelectionResolver.current = null;
    setInterestSelection(null);
    setSelectedInterestCode("");
    resolve?.(accountCode);
  };
  const create = async (): Promise<void> => {
    if (!range) return;
    setBusy(true);
    unsaved.current = true; setDirty(true);
    try {
      const interestMappings: FlowStatementInterestAccountMappings = {};
      if (kind === "income") {
        const [accounts, savedMappings] = await Promise.all([
          window.openAccountancy.listChartAccounts(),
          window.openAccountancy.getFlowStatementInterestAccountMappings()
        ]);
        for (const id of Object.keys(flowStatementInterestAccountNames) as FlowStatementInterestAccountId[]) {
          const label = interestAccountLabel(id);
          const savedCode = savedMappings[id];
          const savedAccount = savedCode ? accounts.find((account) => account.code === savedCode && account.category === "损益") : undefined;
          let selectedCode: string | null = null;
          if (savedCode && savedAccount) {
            if (window.confirm(`已保存“${label}”科目映射：${savedAccount.code} ${savedAccount.name}。是否继续使用？`)) {
              selectedCode = savedAccount.code;
            } else {
              selectedCode = await selectInterestAccount(id, accounts);
            }
          } else {
            if (savedCode) window.alert(`已保存的“${label}”科目映射已失效，请重新选择。`);
            if (!findInterestAccount(accounts, id) &&
              window.confirm(`科目表中未找到“${label}”科目，是否从科目表中选择科目？`)) {
              selectedCode = await selectInterestAccount(id, accounts);
            }
          }
          if (selectedCode) {
            await window.openAccountancy.saveFlowStatementInterestAccountMapping(id, selectedCode);
            interestMappings[id] = selectedCode;
          }
        }
      }
      const previousReport = selectedPreviousReport
        ? savedIncomeReports.find((item) => reportKey(item.range) === selectedPreviousReport)
        : undefined;
      if (selectedPreviousReport && !previousReport) throw new Error("所选上期利润表已不存在，请重新选择。");
      const created = await window.openAccountancy.createFlowStatement(kind, range, interestMappings, previousReport?.range);
      editSession.current = { created: true, reopened: false };
      unsaved.current = true; setDirty(true); setReport(created);
      setEditing(true); setMessage("已填列可确定的项目；黄色项目需要人工分析。");
    } catch (error) {
      unsaved.current = false; setDirty(false);
      const detail = errorText(error);
      const mismatch = detail.indexOf("损益类科目借贷发生额不一致：");
      const message = mismatch >= 0 ? detail.slice(mismatch) : detail;
      if (kind === "income" && mismatch >= 0) window.alert(message);
      setMessage(`填列失败：${message}`);
    }
    finally { setBusy(false); }
  };
  const cancel = async (): Promise<void> => {
    if (!range || !report || !editSession.current || !window.confirm("确定取消本次填写并放弃修改？")) return;
    setBusy(true);
    try {
      let current: FlowStatementReport | null;
      if (editSession.current.created) {
        await window.openAccountancy.deleteReport({ booksetId: report.booksetId, kind: report.kind, range: report.range,
          number: report.data.number, savedAt: null, status: "draft", revision: report.revision });
        current = null;
      } else {
        current = await window.openAccountancy.getFlowStatement(kind, range);
      }
      setReport(current); setEditing(false); unsaved.current = false; setDirty(false);
      editSession.current = null; editedAmounts.current.clear(); setCancelFailed(false); setMessage("已取消本次填写。");
    } catch (error) { setCancelFailed(true); setMessage(`取消失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const reloadAfterCancelFailure = async (): Promise<void> => {
    if (!range || !window.confirm("将放弃本次修改并重新加载现有报表；已有草稿将保留。确认继续？")) return;
    setBusy(true);
    try {
      setReport(await window.openAccountancy.getFlowStatement(kind, range));
      setEditing(false); unsaved.current = false; setDirty(false); setCancelFailed(false); editSession.current = null;
      editedAmounts.current.clear();
      setMessage("已放弃本次修改并重新加载报表。");
    } catch (error) { setMessage(`重新加载失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const reopen = async (): Promise<void> => {
    if (!report || !window.confirm("确定重新编制？保存后报表将出库。")) return;
    try {
      const cumulative = kind === "income" ? recalculateFlowStatement(template, report.data.cumulative ?? {}) : undefined;
      const first = recalculateFlowStatement(template, report.data.first);
      const second = kind === "income" ? report.data.second : recalculateFlowStatement(template, report.data.second);
      editSession.current = { created: false, reopened: true };
      unsaved.current = true; setDirty(true);
      setReport({ ...report, status: "draft", data: { ...report.data, ...(cumulative ? { cumulative } : {}), first, second } });
      setEditing(true); setMessage("正在重新编制；保存前原报表仍为已入库状态。");
    } catch (error) { setMessage(`重新编制失败：${errorText(error)}`); }
  };
  const exportReport = async (format: "pdf" | "xlsx"): Promise<void> => {
    if (!report) return;
    setBusy(true);
    try { setMessage((await window.openAccountancy.exportFlowStatement(report, report.range, format)).message); }
    catch (error) { setMessage(`导出失败：${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const selectStart = (value: string): void => {
    if (dirty) { setMessage("本次填写尚未保存，请先保存或取消。"); return; }
    setFromPeriod(value);
    if (!value) setToPeriod("");
    if (value && toPeriod && comparePeriods(parse(value), parse(toPeriod)) > 0) setToPeriod(value);
  };
  const selectEnd = (value: string): void => {
    if (dirty) { setMessage("本次填写尚未保存，请先保存或取消。"); return; }
    setToPeriod(value);
    if (value && fromPeriod && comparePeriods(parse(fromPeriod), parse(value)) > 0) setFromPeriod(value);
  };
  const periods = settings?.periods.items ?? [];
  const from = fromPeriod ? parse(fromPeriod) : null;
  const to = toPeriod ? parse(toPeriod) : null;
  const selectedEnd = to && periods.find((item) => key(item) === toPeriod);
  const dataColumns: FlowStatementColumn[] = kind === "income"
    ? ["cumulative", "first", "second"] : ["first", "second"];

  return <section className="panel flow-statement-page" ref={panel}>
    <h2>{template.title}</h2>
    <div className="ledger-filters">
      <label>起始期间<select value={fromPeriod} disabled={busy} onChange={(event) => selectStart(event.target.value)}>
        <option value="">请选择</option>{periods.filter((item) => !to || comparePeriods(item, to) <= 0).map((item) =>
          <option key={key(item)} value={key(item)}>{item.year}年{String(item.periodNo).padStart(2, "0")}期</option>)}</select></label>
      <label>结束期间<select value={toPeriod} disabled={busy || !from} onChange={(event) => selectEnd(event.target.value)}>
        <option value="">请选择</option>{periods.filter((item) => !from || comparePeriods(item, from) >= 0).map((item) =>
          <option key={key(item)} value={key(item)}>{item.year}年{String(item.periodNo).padStart(2, "0")}期</option>)}</select></label>
      {kind === "income" && <label>上期表格<select value={selectedPreviousReport} disabled={busy || Boolean(report)}
        onChange={(event) => setSelectedPreviousReport(event.target.value)}>
        <option value="">不选择</option>{savedIncomeReports.map((item) =>
          <option key={reportKey(item.range)} value={reportKey(item.range)}>
            {formatPeriodRange(item.range)}　{item.number}（{item.status === "final" ? "已入库" : "草稿"}）
          </option>)}
      </select></label>}
      {range && !report && !busy && !message.startsWith("读取报表失败") && <button type="button" className="btn btn-primary" onClick={() => void create()}>填列表格</button>}
      {report?.status === "draft" && !editing && <button type="button" className="btn" disabled={busy}
        onClick={() => { editSession.current = { created: false, reopened: false }; setCancelFailed(false); setEditing(true); }}>编辑</button>}
      {report?.status === "draft" && editing && <>
        <button type="button" className="btn" disabled={busy} onClick={() => save(report)}>保存</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => {
          if (window.confirm("入库后报表只读，可通过重新编制出库。确认入库？")) save(report, true);
        }}>入库</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void cancel()}>取消</button>
        {cancelFailed && <button type="button" className="btn" disabled={busy} onClick={() => void reloadAfterCancelFailure()}>放弃修改并重新加载</button>}</>}
      {report && (["pdf", "xlsx"] as const).map((format) =>
        <button key={format} type="button" className="btn" disabled={busy} onClick={() => void exportReport(format)}>导出 {format.toUpperCase()}</button>)}
      {report?.status === "final" && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void reopen()}>重新编制</button>}
    </div>
    {message && <p role="status">{message}</p>}
    {interestSelection && <div className="modal-backdrop" role="presentation">
      <div className="modal-card modal-card-narrow" role="dialog" aria-modal="true"
        aria-label={`选择${interestAccountLabel(interestSelection.id)}科目`} onClick={(event) => event.stopPropagation()}>
        <p>请选择用于“{interestAccountLabel(interestSelection.id)}”的损益类科目。</p>
        <label>科目<select value={selectedInterestCode} onChange={(event) => setSelectedInterestCode(event.target.value)}>
          <option value="">请选择科目</option>
          {interestSelection.accounts.filter((account) => account.category === "损益").map((account) => {
            const parent = account.parentCode ? interestSelection.accounts.find((item) => item.code === account.parentCode) : undefined;
            return <option key={account.code} value={account.code}>
              {account.code} {account.name}{parent ? `（${parent.name}）` : ""}
            </option>;
          })}
        </select></label>
        <button type="button" className="btn btn-primary" disabled={!selectedInterestCode}
          onClick={() => finishInterestSelection(selectedInterestCode)}>确认选择</button>
        <button type="button" className="btn" onClick={() => finishInterestSelection(null)}>取消</button>
      </div>
    </div>}
    {report && <p>{report.status === "final" ? "已入库，只读。" : "草稿：修改后请点击保存或入库；黄色项目需要人工分析。"} 单位：{settings?.identity.baseCurrency}</p>}
    <p><label>表格编号：{editing && report?.status === "draft"
      ? <input aria-label="表格编号" maxLength={100} value={report.data.number} disabled={busy} onChange={(event) => {
          unsaved.current = true; setDirty(true); setMessage("修改尚未保存。");
          setReport({ ...report, data: { ...report.data, number: event.target.value } });
        }} />
      : report?.data.number ?? template.number}</label>{"　"}编制单位：{settings?.identity.companyName ?? ""}
      {"　"}{range ? `期间：${formatPeriodRange(range)}　` : ""}日期：{selectedEnd?.endDate ?? ""}</p>
    <div className="voucher-result-scroll"><ResizableTable className="voucher-result-table flow-statement-table">
      <thead><tr>{["行次", "项目", ...template.columns].map((label, index) => <th key={`${label}-${index}`}>{label}</th>)}</tr></thead>
      <tbody>{template.items.map((entry, index) => <tr key={entry.id}
        className={/^[一二三四五六七八九十百]+、/.test(entry.label) ? "flow-statement-section" : undefined}>
        <td className="table-number">{entry.line}</td><td className={entry.formula ? "statement-calculated" : undefined}
          style={indentLevels[index] ? { paddingLeft: 7 + indentLevels[index] * 16 } : undefined}>{entry.label}</td>
        {dataColumns.map((column, index) => {
          const value = report?.data[column]?.[entry.id] ?? "";
          const manual = Boolean(report && !entry.heading && !entry.formula && report.manual[column].includes(entry.id));
          return <td key={column} className={`table-number${entry.formula ? " statement-calculated" : manual ? " balance-sheet-manual" : ""}`}>{!entry.heading && editing && report?.status === "draft"
            ? <input aria-label={`${entry.label} ${template.columns[index]}`} value={value} inputMode="decimal" disabled={busy || !manual}
                onChange={(event) => change(column, entry, event.target.value)}
                onBlur={(event) => formatInput(column, entry, event.target.value)} />
            : value}</td>;
        })}
      </tr>)}</tbody>
    </ResizableTable></div>
  </section>;
}
