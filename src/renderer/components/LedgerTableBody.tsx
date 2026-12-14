import type { KeyboardEvent, ReactElement } from "react";
import { formatLedgerCell, isNumericLedgerCell } from "../../common/ledgerTable";
import type { LedgerTable } from "../../common/ledgerTable";
import type { LedgerKind } from "../../common/contracts";

function activate(event: KeyboardEvent, action: () => void): void {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    action();
  }
}

export function LedgerTableBody({ table, kind, onVoucherSelect, onAccountSelect }: {
  table: LedgerTable; kind: LedgerKind; onVoucherSelect?: (voucherId: number) => void; onAccountSelect?: (accountCode: string) => void;
}): ReactElement {
  return <tbody>{table.rows.map((row, index) => {
    const { voucherId, accountCode } = row;
    const selectRow = voucherId !== undefined && onVoucherSelect
      ? () => onVoucherSelect(voucherId)
      : accountCode !== undefined && onAccountSelect ? () => onAccountSelect(accountCode) : undefined;
    return <tr key={index} className={`ledger-row-${row.kind}${selectRow ? " ledger-selectable" : ""}`}
      tabIndex={selectRow ? 0 : undefined} onClick={selectRow ? (event) => { event.currentTarget.focus(); selectRow(); } : undefined}
      onKeyDown={selectRow ? (event) => activate(event, selectRow) : undefined}
      aria-label={selectRow ? row.voucherId !== undefined ? `预览 ${row.cells[1]} 第 ${row.cells[2]} 号凭证` : `预览 ${row.accountCode} 科目明细账` : undefined}>
      {row.cells.map((cell, cellIndex) => {
        const groupStart = cellIndex < 3 ? 0 : 3;
        const code = row.accountCodes?.[groupStart];
        const selectAccount = code !== undefined && onAccountSelect ? () => onAccountSelect(code) : undefined;
        return <td key={cellIndex} colSpan={row.cellColSpans?.[cellIndex]} className={[
          isNumericLedgerCell(table, row, cellIndex) && "table-number",
          row.unpostedCells?.includes(cellIndex) && "ledger-unposted",
          row.detailCells?.includes(cellIndex) && "ledger-detail",
          selectAccount && "ledger-selectable"
        ].filter(Boolean).join(" ") || undefined}
          onClick={selectAccount ? (event) => { event.currentTarget.parentElement?.querySelector<HTMLTableCellElement>(`td:nth-child(${groupStart + 1})`)?.focus(); selectAccount(); } : undefined}
          tabIndex={selectAccount && cellIndex === groupStart ? 0 : undefined}
          onKeyDown={selectAccount && cellIndex === groupStart ? (event) => activate(event, selectAccount) : undefined}
          aria-label={selectAccount && cellIndex === groupStart ? `预览 ${code} 科目明细账` : undefined}>
          {formatLedgerCell(cell, kind)}
        </td>;
      })}
    </tr>;
  })}</tbody>;
}
