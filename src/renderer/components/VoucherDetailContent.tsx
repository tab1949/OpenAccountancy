import type { ReactElement } from "react";
import type { VoucherRecord } from "../../common/contracts";
import { ResizableTable } from "./ResizableTable";

function amountText(value: number): string {
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function VoucherDetailContent({ voucher }: { voucher: VoucherRecord }): ReactElement {
  return <>
    <header className="voucher-detail-heading">
      <div><h2>记账凭证</h2><p>{voucher.voucherDate}　编号：{voucher.voucherNo}　附件：共{voucher.attachmentCount}张</p></div>
      <span>{voucher.status === "posted" ? "已记账" : "未记账"}</span>
    </header>
    <div className="voucher-table-scroll">
      <ResizableTable className="voucher-entry-table voucher-readonly-table">
        <thead><tr><th>行</th><th>摘要</th><th>总账科目</th><th>明细科目</th><th>借方发生额</th><th>贷方发生额</th></tr></thead>
        <tbody>
          {voucher.lines.filter((line) => line.summary || line.accountCode || line.debit || line.credit).map((line) => (
            <tr key={line.lineNo}><td className="table-number">{line.lineNo}</td><td>{line.summary}</td><td>{line.accountCode} {line.accountName}</td><td>{line.detail}</td><td className="table-number">{line.debit ? amountText(line.debit) : ""}</td><td className="table-number">{line.credit ? amountText(line.credit) : ""}</td></tr>
          ))}
        </tbody>
        <tfoot><tr><th colSpan={4}>合计</th><th className="table-number">{amountText(voucher.amount)}</th><th className="table-number">{amountText(voucher.amount)}</th></tr></tfoot>
      </ResizableTable>
    </div>
    {voucher.attachments.length ? <ul className="voucher-attachment-list">{voucher.attachments.map((file) => <li key={file.filePath}>{file.fileName}</li>)}</ul> : null}
  </>;
}
