import { useEffect, useRef, useState } from "react";
import { ResizableTable } from "../../components/ResizableTable";
import type { ReactElement } from "react";
import { useOutletContext } from "react-router-dom";
import type { ChartAccount, CurrentAccountingPeriod, UnmappedDetail, VoucherRecord } from "../../../common/contracts";
import { VoucherAccountDialog } from "../../components/VoucherAccountDialog";
import type { ShellContextState } from "../types";

function money(value: number): string {
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function bookkeepingDateRange(
  period: CurrentAccountingPeriod | null, enabled: boolean, fromMonth: string, toMonth: string
): { dateFrom: string; dateTo: string } {
  if (!enabled) {
    if (!period) throw new Error("请先在工具栏选择会计期间。");
    return { dateFrom: period.startDate, dateTo: period.endDate };
  }
  const validMonth = (month: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  if (!validMonth(fromMonth) || !validMonth(toMonth)) throw new Error("请选择完整的起止月份。");
  if (fromMonth > toMonth) throw new Error("起始月份不能晚于结束月份。");
  const [year, month] = toMonth.split("-").map(Number);
  const lastDay = new Date(0);
  lastDay.setUTCHours(0, 0, 0, 0);
  lastDay.setUTCFullYear(year!, month!, 0);
  return { dateFrom: `${fromMonth}-01`, dateTo: lastDay.toISOString().slice(0, 10) };
}

export function BookkeepingPage(): ReactElement {
  const { shellState } = useOutletContext<ShellContextState>();
  const currentPeriod = shellState.currentAccountingPeriod;
  const [rangeEnabled, setRangeEnabled] = useState(false);
  const [fromMonth, setFromMonth] = useState(() => currentPeriod?.date.slice(0, 7) ?? "");
  const [toMonth, setToMonth] = useState(() => currentPeriod?.date.slice(0, 7) ?? "");
  const activeFromMonth = rangeEnabled ? fromMonth : "";
  const activeToMonth = rangeEnabled ? toMonth : "";
  const requestVersion = useRef(0);
  const [vouchers, setVouchers] = useState<VoucherRecord[]>([]);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [postedVouchers, setPostedVouchers] = useState<VoucherRecord[]>([]);
  const [selectedPostedIds, setSelectedPostedIds] = useState<number[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [posting, setPosting] = useState(false);
  const [unposting, setUnposting] = useState(false);
  const [unmapped, setUnmapped] = useState<UnmappedDetail[] | null>(null);
  const [accounts, setAccounts] = useState<ChartAccount[]>([]);
  const [standard, setStandard] = useState<"ASBE_2006" | "SBE_2011">("ASBE_2006");

  const refresh = async (): Promise<boolean> => {
    const version = ++requestVersion.current;
    setLoading(true);
    try {
      const range = bookkeepingDateRange(currentPeriod, rangeEnabled, activeFromMonth, activeToMonth);
      const [draftResult, postedResult] = await Promise.all([
        window.openAccountancy.searchVouchersWithBookset({ ...range, status: "draft" }),
        window.openAccountancy.searchVouchersWithBookset({ ...range, status: "posted" })
      ]);
      if (version !== requestVersion.current) return false;
      if (draftResult.booksetId !== postedResult.booksetId) throw new Error("账套已切换，请重新刷新。");
      const records = draftResult.records;
      const posted = postedResult.records;
      setVouchers(records);
      setPostedVouchers(posted);
      setSelectedIds((current) => current.filter((id) => records.some((voucher) => voucher.voucherId === id)));
      setSelectedPostedIds((current) => current.filter((id) => posted.some((voucher) => voucher.voucherId === id && !voucher.periodClosed)));
      return true;
    } catch (error) {
      if (version !== requestVersion.current) return false;
      setVouchers([]);
      setPostedVouchers([]);
      setSelectedIds([]);
      setSelectedPostedIds([]);
      setMessage(`读取凭证失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!rangeEnabled && currentPeriod) {
      setFromMonth(currentPeriod.date.slice(0, 7));
      setToMonth(currentPeriod.date.slice(0, 7));
    }
  }, [currentPeriod?.date, rangeEnabled]);

  useEffect(() => {
    setVouchers([]);
    setSelectedIds([]);
    setPostedVouchers([]);
    setSelectedPostedIds([]);
    setUnmapped(null);
    setMessage("");
    void refresh();
    return () => { requestVersion.current += 1; };
  }, [shellState, rangeEnabled, activeFromMonth, activeToMonth]);

  const changeRange = (change: () => void): void => {
    requestVersion.current += 1;
    setVouchers([]);
    setPostedVouchers([]);
    setSelectedIds([]);
    setSelectedPostedIds([]);
    setLoading(true);
    change();
  };

  const toggle = (id: number): void => {
    setSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  };

  const toggleAll = (): void => {
    setSelectedIds(selectedIds.length === vouchers.length ? [] : vouchers.map((voucher) => voucher.voucherId));
  };
  const eligibleSelectedIds = (): number[] => selectedIds.filter((id) => vouchers.some((voucher) => voucher.voucherId === id && !voucher.periodClosed));

  const unpostSelected = async (): Promise<void> => {
    if (!selectedPostedIds.length) return;
    if (!window.confirm(`警告：确认撤销选中的 ${selectedPostedIds.length} 张凭证的记账？凭证将变为未记账，相关账簿及余额将重新计算。若任一凭证已结账或状态已变化，本次操作将全部取消。`)) return;
    setUnposting(true);
    setMessage("");
    try {
      const result = await window.openAccountancy.unpostVouchers({ voucherIds: selectedPostedIds });
      if (result.ok) {
        setSelectedPostedIds([]);
        if (!await refresh()) {
          setMessage(`${result.message} 但凭证列表刷新失败，请手动刷新。`);
          return;
        }
      }
      setMessage(result.message);
    } catch (error) {
      setMessage(`撤销记账失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setUnposting(false);
    }
  };

  const postSelected = async (): Promise<void> => {
    if (!selectedIds.length) return;
    setPosting(true);
    setMessage("");
    const version = requestVersion.current;
    try {
      const eligibleIds = eligibleSelectedIds();
      const unresolved = await window.openAccountancy.listUnmappedDetails(eligibleIds);
      if (version !== requestVersion.current) return;
      if (unresolved.length) {
        const [list, settings] = await Promise.all([window.openAccountancy.listChartAccounts(), window.openAccountancy.getBooksetSettings()]);
        if (version !== requestVersion.current) return;
        if (!settings) throw new Error("请先打开账套。");
        setAccounts(list);
        setStandard(settings.identity.accountingStandard);
        setUnmapped(unresolved);
        setMessage("记账前请为新发现的凭证明细新建科目。");
        return;
      }
      const result = await window.openAccountancy.postVouchers({ voucherIds: selectedIds });
      setMessage(result.message);
      if (result.ok) {
        setSelectedIds([]);
        await refresh();
      }
    } catch (error) {
      setMessage(`记账失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setPosting(false);
    }
  };

  return (
    <section className="voucher-query-page">
      <div className="panel bookkeeping-range">
        <label><input type="checkbox" checked={rangeEnabled} disabled={posting || unposting || Boolean(unmapped)}
          onChange={(event) => changeRange(() => setRangeEnabled(event.target.checked))} />显示时间范围内的凭证</label>
        <div className="bookkeeping-range-months">
          <label>从 <input type="month" aria-label="起始月份" value={fromMonth} disabled={!rangeEnabled || posting || unposting || Boolean(unmapped)}
            onChange={(event) => changeRange(() => setFromMonth(event.target.value))} /></label>
          <label>到 <input type="month" aria-label="结束月份" value={toMonth} disabled={!rangeEnabled || posting || unposting || Boolean(unmapped)}
            onChange={(event) => changeRange(() => setToMonth(event.target.value))} /></label>
        </div>
      </div>
      <div className="panel voucher-bookkeeping-toolbar">
        <div><h2>待记账凭证</h2><p>选择已平衡且未记账的凭证，可直接执行记账，无需审批。</p></div>
        <div className="auth-actions">
          <button type="button" className="btn" disabled={loading || posting || unposting || Boolean(unmapped)} onClick={() => { setMessage(""); void refresh(); }}>刷新</button>
          <button type="button" className="btn btn-primary" disabled={loading || posting || unposting || Boolean(unmapped) || selectedIds.length === 0} onClick={() => void postSelected()}>
            {posting ? "记账中..." : `记账（${selectedIds.length}）`}
          </button>
        </div>
      </div>
      {message ? <p className="auth-hint">{message}</p> : null}
      {unmapped?.length ? <VoucherAccountDialog voucherIds={eligibleSelectedIds()} initialDetails={unmapped}
        initialAccounts={accounts} standard={standard}
        onComplete={(result) => { setUnmapped(null); setMessage(`${result} 请再次点击记账。`); }}
        onCancel={() => setUnmapped(null)} /> : null}
      <div className="panel voucher-results-panel">
        <div className="voucher-result-scroll">
          <ResizableTable className="voucher-result-table">
            <thead>
              <tr>
                <th><input type="checkbox" aria-label="全选待记账凭证" disabled={loading || posting || unposting || Boolean(unmapped)} checked={vouchers.length > 0 && selectedIds.length === vouchers.length} onChange={toggleAll} /></th>
                <th>日期</th>
                <th>凭证号</th>
                <th>摘要</th>
                <th>借方合计</th>
                <th>贷方合计</th>
                <th>附件</th>
              </tr>
            </thead>
            <tbody>
              {vouchers.map((voucher) => (
                <tr key={voucher.voucherId}>
                  <td><input type="checkbox" aria-label={`选择凭证 ${voucher.voucherNo}`} disabled={loading || posting || unposting || Boolean(unmapped)} checked={selectedIds.includes(voucher.voucherId)} onChange={() => toggle(voucher.voucherId)} /></td>
                  <td>{voucher.voucherDate}</td>
                  <td className="table-number">{voucher.voucherNo}</td>
                  <td>{voucher.lines.find((line) => line.summary)?.summary ?? ""}</td>
                  <td className="table-number">{money(voucher.amount)}</td>
                  <td className="table-number">{money(voucher.amount)}</td>
                  <td className="table-number">{voucher.attachmentCount}</td>
                </tr>
              ))}
              {vouchers.length === 0 && !loading ? <tr><td colSpan={7} className="voucher-empty-state">暂无待记账凭证</td></tr> : null}
              {loading ? <tr><td colSpan={7} className="voucher-empty-state">正在读取...</td></tr> : null}
            </tbody>
          </ResizableTable>
        </div>
      </div>
      <div className="panel voucher-results-panel">
        <div className="voucher-results-heading">
          <div><h2>已记账凭证</h2><p>已结账期间的凭证不能撤销记账。</p></div>
          <button type="button" className="btn" disabled={loading || posting || unposting || Boolean(unmapped) || selectedPostedIds.length === 0} onClick={() => void unpostSelected()}>
            {unposting ? "撤销中..." : `撤销记账（${selectedPostedIds.length}）`}
          </button>
        </div>
        <div className="voucher-result-scroll">
          <ResizableTable className="voucher-result-table">
            <thead><tr>
              <th><input type="checkbox" aria-label="全选可撤销记账凭证"
                checked={postedVouchers.some((voucher) => !voucher.periodClosed) && postedVouchers.filter((voucher) => !voucher.periodClosed).every((voucher) => selectedPostedIds.includes(voucher.voucherId))}
                disabled={loading || posting || unposting || Boolean(unmapped) || !postedVouchers.some((voucher) => !voucher.periodClosed)}
                onChange={(event) => setSelectedPostedIds(event.target.checked ? postedVouchers.filter((voucher) => !voucher.periodClosed).map((voucher) => voucher.voucherId) : [])} /></th>
              <th>日期</th><th>凭证号</th><th>摘要</th><th>借方合计</th><th>贷方合计</th><th>附件</th><th>期间状态</th>
            </tr></thead>
            <tbody>
              {postedVouchers.map((voucher) => <tr key={voucher.voucherId}>
                <td><input type="checkbox" aria-label={`选择已记账凭证 ${voucher.voucherDate} 第 ${voucher.voucherNo} 号`}
                  disabled={voucher.periodClosed || loading || posting || unposting || Boolean(unmapped)}
                  checked={selectedPostedIds.includes(voucher.voucherId)}
                  onChange={() => setSelectedPostedIds((current) => current.includes(voucher.voucherId) ? current.filter((id) => id !== voucher.voucherId) : [...current, voucher.voucherId])} /></td>
                <td>{voucher.voucherDate}</td><td className="table-number">{voucher.voucherNo}</td>
                <td>{voucher.lines.find((line) => line.summary)?.summary ?? ""}</td>
                <td className="table-number">{money(voucher.amount)}</td><td className="table-number">{money(voucher.amount)}</td><td className="table-number">{voucher.attachmentCount}</td>
                <td>{voucher.periodClosed ? "已结账" : "未结账"}</td>
              </tr>)}
              {postedVouchers.length === 0 ? <tr><td colSpan={8} className="voucher-empty-state">{loading ? "正在读取..." : "暂无已记账凭证"}</td></tr> : null}
            </tbody>
          </ResizableTable>
        </div>
      </div>
    </section>
  );
}
