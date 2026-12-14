import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { LedgerResult, PeriodKey } from "../../common/contracts";
import { ledgerTable } from "../../common/ledgerTable";
import { LedgerTableBody } from "./LedgerTableBody";
import { LedgerTableHeader } from "./LedgerTableHeader";
import { LedgerVoucherPreview } from "./LedgerVoucherPreview";
import { ResizableTable } from "./ResizableTable";

function label(period: PeriodKey): string {
  return `${String(period.year).padStart(4, "0")}年${String(period.periodNo).padStart(2, "0")}期`;
}

export function SubsidiaryLedgerDialog({ account, from, to, includeUnposted, onClose }: {
  account: { code: string; name: string };
  from: PeriodKey;
  to: PeriodKey;
  includeUnposted?: boolean;
  onClose: () => void;
}): ReactElement {
  const [result, setResult] = useState<LedgerResult | null>(null);
  const [message, setMessage] = useState("");
  const [previewId, setPreviewId] = useState<number | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;
    setResult(null);
    setMessage("");
    void window.openAccountancy.queryLedger({ kind: "subsidiary", accountCode: account.code, from, to, includeUnposted })
      .then((data) => { if (active) setResult(data); })
      .catch((error: unknown) => {
        if (active) setMessage(`查询明细账失败：${error instanceof Error ? error.message : String(error)}`);
      });
    return () => { active = false; };
  }, [account.code, from.year, from.periodNo, to.year, to.periodNo, includeUnposted]);

  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);

  const table = result ? ledgerTable(result) : null;
  return <><div className="modal-backdrop" role="presentation" onClick={onClose}>
    <div className="modal-card voucher-detail-modal" role="dialog" aria-modal="true" aria-label="科目明细账"
      onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
        if (event.key === "Tab") {
          const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), [tabindex='0']"));
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
      }}>
      <h2>科目明细账</h2>
      <p>{account.code} {account.name}　{label(from)} - {label(to)}</p>
      {includeUnposted && <p>本次查询包含未记账凭证。</p>}
      {message ? <p role="alert">{message}</p> : !table ? <p role="status">正在查询明细账…</p> :
        <div className="voucher-result-scroll"><ResizableTable className="voucher-result-table ledger-table">
          <LedgerTableHeader rows={table.headerRows} />
          <LedgerTableBody table={table} kind="subsidiary" onVoucherSelect={setPreviewId} />
        </ResizableTable></div>}
      <div className="modal-actions"><button ref={closeRef} type="button" className="btn" onClick={onClose}>关闭</button></div>
    </div>
  </div>
    {previewId !== null && <LedgerVoucherPreview voucherId={previewId} onClose={() => setPreviewId(null)} />}
  </>;
}
