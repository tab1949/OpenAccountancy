import type { ReactElement } from "react";
import { formatLedgerCell, isNumericLedgerCell } from "../../common/ledgerTable";
import type { LedgerTable } from "../../common/ledgerTable";
import type { LedgerKind } from "../../common/contracts";

export function LedgerTableBody({ table, kind }: { table: LedgerTable; kind: LedgerKind }): ReactElement {
  return <tbody>{table.rows.map((row, index) => <tr key={index} className={`ledger-row-${row.kind}`}>
    {row.cells.map((cell, cellIndex) => <td key={cellIndex} colSpan={row.cellColSpans?.[cellIndex]} className={[
      isNumericLedgerCell(table, row, cellIndex) && "table-number",
      row.unpostedCells?.includes(cellIndex) && "ledger-unposted",
      row.detailCells?.includes(cellIndex) && "ledger-detail"
    ].filter(Boolean).join(" ") || undefined}>{formatLedgerCell(cell, kind)}</td>)}
  </tr>)}</tbody>;
}
