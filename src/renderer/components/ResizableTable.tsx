import { useLayoutEffect, useRef, useState } from "react";
import type { ComponentProps, PointerEvent, ReactElement } from "react";

type Props = ComponentProps<"table">;

export function headerColumns(table: HTMLTableElement): Map<HTMLTableCellElement, number> {
  const result = new Map<HTMLTableCellElement, number>();
  const occupied: number[] = [];
  for (const row of Array.from(table.tHead?.rows ?? [])) {
    let column = 0;
    for (const cell of Array.from(row.cells)) {
      while (occupied[column] > 0) column++;
      result.set(cell, column + cell.colSpan - 1);
      for (let i = column; i < column + cell.colSpan; i++) occupied[i] = cell.rowSpan;
      column += cell.colSpan;
    }
    for (let i = 0; i < occupied.length; i++) occupied[i] = Math.max(0, (occupied[i] || 0) - 1);
  }
  return result;
}

export function resizedColumnWidth(minimum: number, startWidth: number, available: number, otherWidths: number, delta: number): number {
  const maximum = Math.max(minimum, startWidth, available - otherWidths);
  return Math.max(minimum, Math.min(maximum, startWidth + delta));
}

function measureColumns(table: HTMLTableElement, count: number): number[] {
  const clone = table.cloneNode(true) as HTMLTableElement;
  clone.querySelectorAll("colgroup").forEach((group) => group.remove());
  clone.querySelectorAll("input[name]").forEach((input) => input.removeAttribute("name"));
  clone.classList.add("table-measuring");
  clone.setAttribute("aria-hidden", "true");
  clone.removeAttribute("style");
  const group = document.createElement("colgroup");
  for (let i = 0; i < count; i++) group.appendChild(document.createElement("col"));
  clone.prepend(group);
  document.body.appendChild(clone);
  try {
    const originals = table.querySelectorAll("input");
    clone.querySelectorAll("input").forEach((input, index) => {
      const original = originals[index];
      if (!original || ["checkbox", "radio", "hidden"].includes(input.type)) return;
      const style = getComputedStyle(original);
      const text = document.createElement("span");
      text.style.cssText = `position:absolute;white-space:pre;font:${style.font}`;
      text.textContent = original.value || original.placeholder || "";
      document.body.appendChild(text);
      input.style.setProperty("width", "auto", "important");
      const naturalWidth = input.getBoundingClientRect().width;
      const width = text.getBoundingClientRect().width
        + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth) + 2;
      text.remove();
      input.style.setProperty("width", `${Math.max(width, naturalWidth, parseFloat(style.minWidth) || 0)}px`, "important");
    });
    return Array.from(group.children, (col) => Math.ceil(col.getBoundingClientRect().width));
  } finally {
    clone.remove();
  }
}

export function ResizableTable({ children, className = "", ...props }: Props): ReactElement {
  const tableRef = useRef<HTMLTableElement>(null);
  const minimums = useRef<number[]>([]);
  const chosen = useRef<Array<number | undefined>>([]);
  const widthsRef = useRef<number[]>([]);
  const [widths, setWidths] = useState<number[]>([]);

  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const columns = headerColumns(table);
      const count = Math.max(0, ...Array.from(columns.values(), (index) => index + 1));
      if (!count) return;
      if (chosen.current.length !== count) chosen.current = Array(count).fill(undefined);
      minimums.current = measureColumns(table, count);
      const next = minimums.current.map((minimum, index) => Math.max(minimum, chosen.current[index] ?? minimum));
      widthsRef.current = next;
      setWidths((previous) => previous.length === next.length && previous.every((width, i) => width === next[i]) ? previous : next);
    };
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const observer = new MutationObserver((mutations) => {
      if (mutations.some((mutation) => !(mutation.target instanceof Element && mutation.target.closest("colgroup")))) schedule();
    });
    observer.observe(table, { childList: true, characterData: true, subtree: true });
    table.addEventListener("input", schedule);
    table.addEventListener("change", schedule);
    measure();
    return () => {
      observer.disconnect();
      table.removeEventListener("input", schedule);
      table.removeEventListener("change", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const edge = (event: PointerEvent<HTMLTableElement>): number | undefined => {
    const target = event.target;
    if (!(target instanceof Element)) return undefined;
    const cell = target.closest("thead th");
    const table = tableRef.current;
    if (!(cell instanceof HTMLTableCellElement) || !table || !table.contains(cell)) return undefined;
    if (Math.abs(event.clientX - cell.getBoundingClientRect().right) > 6) return undefined;
    return headerColumns(table).get(cell);
  };

  const startResize = (event: PointerEvent<HTMLTableElement>): void => {
    const index = edge(event);
    const table = tableRef.current;
    if (index === undefined || !table || event.button !== 0 || !widthsRef.current[index]) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = widthsRef.current[index];
    const pointerId = event.pointerId;
    table.setPointerCapture(pointerId);
    const move = (moveEvent: globalThis.PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      const current = widthsRef.current;
      const otherWidths = current.reduce((sum, width, i) => sum + (i === index ? 0 : width), 0);
      const available = table.parentElement?.clientWidth ?? table.clientWidth;
      const width = resizedColumnWidth(minimums.current[index], startWidth, available, otherWidths, moveEvent.clientX - startX);
      const next = current.map((value, i) => i === index ? width : value);
      chosen.current[index] = width;
      widthsRef.current = next;
      setWidths(next);
    };
    const finish = (endEvent: globalThis.PointerEvent): void => {
      if (endEvent.pointerId !== pointerId) return;
      table.removeEventListener("pointermove", move);
      table.removeEventListener("pointerup", finish);
      table.removeEventListener("pointercancel", finish);
      if (table.hasPointerCapture(pointerId)) table.releasePointerCapture(pointerId);
      table.style.cursor = "";
    };
    table.addEventListener("pointermove", move);
    table.addEventListener("pointerup", finish);
    table.addEventListener("pointercancel", finish);
  };

  return <table {...props} ref={tableRef} className={`${className} resizable-table`}
    style={widths.length ? { ...props.style, width: widths.reduce((sum, width) => sum + width, 0) } : props.style}
    onPointerMove={(event) => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.style.cursor = edge(event) === undefined ? "" : "col-resize";
      props.onPointerMove?.(event);
    }}
    onPointerLeave={(event) => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.style.cursor = ""; props.onPointerLeave?.(event); }}
    onPointerDown={(event) => { startResize(event); props.onPointerDown?.(event); }}>
    <colgroup>{widths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
    {children}
  </table>;
}
