import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { useOutletContext } from "react-router-dom";
import type { ContactBalanceResult, FiscalPeriodSetting, LedgerResult, PeriodKey } from "../../../common/contracts";
import { ledgerTable } from "../../../common/ledgerTable";
import { LedgerTableBody } from "../../components/LedgerTableBody";
import { LedgerTableHeader } from "../../components/LedgerTableHeader";
import { ResizableTable } from "../../components/ResizableTable";
import { useCurrentAccountingPeriod } from "../../CurrentAccountingPeriodContext";
import { initialLedgerPeriod, ledgerPeriodRange } from "./LedgerPage";
import type { ShellContextState } from "../types";

type ContactBalanceKind = "prepayment" | "advance-receipt";

function key(period: PeriodKey): string { return `${period.year}:${period.periodNo}`; }
function label(period: PeriodKey): string {
  return `${String(period.year).padStart(4, "0")}年${String(period.periodNo).padStart(2, "0")}期`;
}

export function ContactBalancePage({ kind }: { kind: ContactBalanceKind }): ReactElement {
  const { currentAccountingPeriod } = useCurrentAccountingPeriod();
  const { shellState } = useOutletContext<ShellContextState>();
  const [periods, setPeriods] = useState<FiscalPeriodSetting[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<ContactBalanceResult | null>(null);
  const [selected, setSelected] = useState<ContactBalanceResult["rows"][number] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const version = ++request.current;
    setPeriods([]);
    setFrom("");
    setTo("");
    setResult(null);
    setSelected(null);
    setMessage("");
    setBusy(false);
    void window.openAccountancy.getBooksetSettings().then((settings) => {
      if (request.current !== version) return;
      if (!settings) throw new Error("请先打开账套。");
      const sorted = [...settings.periods.items].sort((a, b) => a.startDate.localeCompare(b.startDate));
      const initial = initialLedgerPeriod(sorted, currentAccountingPeriod, false);
      setPeriods(sorted);
      setFrom(initial);
      setTo(initial);
    }).catch((error: unknown) => {
      if (request.current === version) setMessage(`读取期间失败：${error instanceof Error ? error.message : String(error)}`);
    });
    return () => { request.current++; };
  }, [shellState, kind]);

  const search = async (): Promise<void> => {
    if (!from || !to) {
      setMessage("请选择起止会计期间。");
      return;
    }
    const version = ++request.current;
    setBusy(true);
    setMessage("");
    setResult(null);
    setSelected(null);
    try {
      const range = ledgerPeriodRange(from, to, false);
      const data = kind === "prepayment"
        ? await window.openAccountancy.queryPrepayments(range.from, range.to)
        : await window.openAccountancy.queryAdvanceReceipts(range.from, range.to);
      if (request.current === version) setResult(data);
    } catch (error) {
      if (request.current === version) setMessage(`查询失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (request.current === version) setBusy(false);
    }
  };

  return <section className="panel ledger-page">
    <h2>{kind === "prepayment" ? "预付管理" : "预收管理"}</h2>
    <p>仅统计已记账凭证；账套启用期以前的余额按零计算。点击单位名称可查看明细。</p>
    <div className="ledger-filters">
      <label>起始期间<select value={from} onChange={(event) => setFrom(event.target.value)}>
        <option value="">请选择</option>{periods.map((period) => <option key={key(period)} value={key(period)}>{label(period)}</option>)}
      </select></label>
      <label>结束期间<select value={to} onChange={(event) => setTo(event.target.value)}>
        <option value="">请选择</option>{periods.map((period) => <option key={key(period)} value={key(period)}>{label(period)}</option>)}
      </select></label>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void search()}>查询</button>
    </div>
    {message && <p role="status">{message}</p>}
    {result && <ContactBalanceTable result={result} kind={kind} onSelect={setSelected} />}
    {result && selected && <ContactBalanceLedgerDialog account={selected} periods={result.periods} onClose={() => setSelected(null)} />}
  </section>;
}

export function ContactBalanceTable({ result, kind, onSelect }: {
  result: ContactBalanceResult;
  kind: ContactBalanceKind;
  onSelect: (account: ContactBalanceResult["rows"][number]) => void;
}): ReactElement {
  return <div className="voucher-result-scroll">
      <ResizableTable className="voucher-result-table ledger-table ledger-trial-balance-table">
        <thead>
          <tr><th rowSpan={2}>序号</th><th rowSpan={2}>单位名称</th><th rowSpan={2}>期初余额</th><th rowSpan={2}>方向</th>
            {result.periods.map((period) => <th key={key(period)} colSpan={4}>{label(period)}</th>)}</tr>
          <tr>{result.periods.map((period) => <FragmentColumns key={key(period)} />)}</tr>
        </thead>
        <tbody>
          {result.rows.map((row, index) => <tr key={row.code}>
            <td className="table-number">{index + 1}</td><td><button type="button" className="link-button" title={row.code}
              onClick={() => onSelect(row)}>{row.name}</button></td>
            <td className="table-number">{row.balances[0]!.openingBalance.toFixed(2)}</td>
            <td>{row.balances[0]!.openingDirection}</td>
            {row.balances.map((balance, periodIndex) => <FragmentValues key={key(result.periods[periodIndex]!)} balance={balance} />)}
          </tr>)}
          {result.rows.length === 0 && <tr><td colSpan={4 + result.periods.length * 4}>所选期间内没有{kind === "prepayment" ? "预付账款" : "预收账款"}明细发生额。</td></tr>}
        </tbody>
      </ResizableTable>
    </div>;
}

export function ContactBalanceLedgerDialog({ account, periods, onClose }: {
  account: ContactBalanceResult["rows"][number];
  periods: PeriodKey[];
  onClose: () => void;
}): ReactElement {
  const [result, setResult] = useState<LedgerResult | null>(null);
  const [message, setMessage] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);
  const from = periods[0]!;
  const to = periods[periods.length - 1]!;

  useEffect(() => {
    let active = true;
    void window.openAccountancy.queryLedger({ kind: "subsidiary", accountCode: account.code, from, to })
      .then((data) => { if (active) setResult(data); })
      .catch((error: unknown) => {
        if (active) setMessage(`查询明细账失败：${error instanceof Error ? error.message : String(error)}`);
      });
    return () => { active = false; };
  }, [account.code, from.year, from.periodNo, to.year, to.periodNo]);

  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);

  const table = result ? ledgerTable(result) : null;
  return <div className="modal-backdrop" role="presentation" onClick={onClose}>
    <div className="modal-card voucher-detail-modal" role="dialog" aria-modal="true" aria-labelledby="contact-balance-ledger-title"
      onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
        if (event.key === "Tab") event.preventDefault();
      }}>
      <h2 id="contact-balance-ledger-title">科目明细账</h2>
      <p>{account.code} {account.name}　{label(from)} - {label(to)}</p>
      {message ? <p role="alert">{message}</p> : !table ? <p role="status">正在查询明细账…</p> :
        <div className="voucher-result-scroll"><ResizableTable className="voucher-result-table ledger-table">
          <LedgerTableHeader rows={table.headerRows} />
          <LedgerTableBody table={table} kind="subsidiary" />
        </ResizableTable></div>}
      <div className="modal-actions"><button ref={closeRef} type="button" className="btn" onClick={onClose}>关闭</button></div>
    </div>
  </div>;
}

function FragmentColumns(): ReactElement {
  return <><th>借方</th><th>贷方</th><th>期末余额</th><th>方向</th></>;
}

function FragmentValues({ balance }: { balance: ContactBalanceResult["rows"][number]["balances"][number] }): ReactElement {
  return <><td className="table-number">{balance.debit.toFixed(2)}</td><td className="table-number">{balance.credit.toFixed(2)}</td>
    <td className="table-number">{balance.closingBalance.toFixed(2)}</td><td>{balance.direction}</td></>;
}
