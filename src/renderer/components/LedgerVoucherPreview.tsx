import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { VoucherRecord } from "../../common/contracts";
import { VoucherDetailContent } from "./VoucherDetailContent";

export function LedgerVoucherPreview({ voucherId, onClose }: { voucherId: number; onClose: () => void }): ReactElement {
  const [voucher, setVoucher] = useState<VoucherRecord | null>(null);
  const [message, setMessage] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;
    setVoucher(null);
    setMessage("");
    void window.openAccountancy.getVoucher(voucherId).then((record) => {
      if (!active) return;
      if (record) setVoucher(record);
      else setMessage("凭证不存在或当前账套已关闭，请重新查询账簿。");
    }).catch((error: unknown) => {
      if (active) setMessage(`读取凭证失败：${error instanceof Error ? error.message : String(error)}`);
    });
    return () => { active = false; };
  }, [voucherId]);

  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);

  return <div className="modal-backdrop" role="presentation" onClick={onClose}>
    <div className="modal-card voucher-detail-modal" role="dialog" aria-modal="true" aria-label="凭证预览"
      onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onClose();
        if (event.key === "Tab") event.preventDefault();
      }}>
      {voucher ? <VoucherDetailContent voucher={voucher} /> : <p role={message ? "alert" : "status"}>{message || "正在读取凭证…"}</p>}
      <div className="modal-actions"><button ref={closeRef} type="button" className="btn" onClick={onClose}>关闭</button></div>
    </div>
  </div>;
}
