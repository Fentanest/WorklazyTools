import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ClipboardEvent as ReactClipboardEvent, ChangeEvent } from "react";
import { useTranslation } from "react-i18next";

import { parseClipboardTable } from "./clipboardTableParser.ts";
import {
  columnIndexToLetter,
  DEFAULT_SHEET_PREVIEW_GRID_LABELS,
  type ParsedClipboardTable,
  type SheetCellMeta,
  type SheetCellStatus,
  type SheetPreviewColumn,
  type SheetPreviewGridLabels,
  type SheetPreviewGridProps,
} from "./types.ts";

export { DEFAULT_SHEET_PREVIEW_GRID_LABELS } from "./types.ts";

const DEFAULT_COLUMN_WIDTH = 120;
const ROW_NUMBER_WIDTH = 56;
const DEFAULT_HEADER_HEIGHT = 108;
const STATUS_STYLES: Record<Exclude<SheetCellStatus, "normal">, { background: string; color: string; symbol: string }> = {
  filled: { background: "#DCFCE7", color: "#14532D", symbol: "＋" },
  warning: { background: "#FEF08A", color: "#713F12", symbol: "!" },
  unmatched: { background: "#FFE4E6", color: "#881337", symbol: "×" },
  error: { background: "#FFE4E6", color: "#881337", symbol: "×" },
};

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function highlightHeaderBackground(highlight: SheetPreviewColumn["highlight"]): string {
  if (highlight === "key") return "var(--wl-infoBg)";
  if (highlight === "value") return "var(--wl-successBg)";
  if (highlight === "added") return "var(--wl-soft)";
  return "transparent";
}

function findPrefixIndex(prefix: readonly number[], position: number): number {
  let low = 0;
  let high = prefix.length - 2;
  let result = 0;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (prefix[mid] <= position) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

export function SheetPreviewGrid({
  columns,
  rows,
  rowCount,
  getCellValue,
  getCellMeta,
  rowNumberOffset = 1,
  rowNumbers,
  renderColumnHeaderAction,
  onColumnHeaderClick,
  headerHeight = DEFAULT_HEADER_HEIGHT,
  height = 420,
  rowHeight = 32,
  overscanRows = 6,
  overscanCols = 3,
  showInlineDiff = false,
  showPasteArea = false,
  onPasteTable,
  labels,
  ariaLabel,
  dataTestId,
}: SheetPreviewGridProps) {
  const { t } = useTranslation("features", { useSuspense: false });

  const text = useCallback((key: keyof SheetPreviewGridLabels): string => {
    const override = labels?.[key];
    if (typeof override === "string" && override.length > 0) return override;
    const translated = t(`sheetPreviewGrid.${key}`, { defaultValue: DEFAULT_SHEET_PREVIEW_GRID_LABELS[key] });
    if (typeof translated === "string" && translated.length > 0 && translated !== `sheetPreviewGrid.${key}`) return translated;
    return DEFAULT_SHEET_PREVIEW_GRID_LABELS[key];
  }, [labels, t]);

  const totalRows = Math.max(0, rowCount ?? rows?.length ?? 0);
  const columnCount = columns.length;
  const columnWidths = useMemo(() => columns.map((column) => (
    column.width !== undefined && Number.isFinite(column.width) && column.width > 0 ? column.width : DEFAULT_COLUMN_WIDTH
  )), [columns]);
  const columnPrefix = useMemo(() => {
    const prefix = new Array<number>(columnWidths.length + 1);
    prefix[0] = 0;
    for (let index = 0; index < columnWidths.length; index += 1) prefix[index + 1] = prefix[index] + columnWidths[index];
    return prefix;
  }, [columnWidths]);
  const totalColumnWidth = columnPrefix[columnPrefix.length - 1] ?? 0;
  const totalWidth = ROW_NUMBER_WIDTH + totalColumnWidth;
  const totalBodyHeight = totalRows * rowHeight;
  const totalContentHeight = headerHeight + totalBodyHeight;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const cellRefs = useRef(new Map<string, HTMLDivElement>());
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const [viewportWidth, setViewportWidth] = useState(800);
  const [activeCell, setActiveCell] = useState({ row: 0, col: 0 });
  const [hoverCell, setHoverCell] = useState<{ row: number; col: number } | null>(null);
  const [pasteText, setPasteText] = useState("");
  const pendingFocusKey = useRef<string | null>(null);

  useEffect(() => {
    setActiveCell((current) => {
      if (totalRows === 0 || columnCount === 0) return current;
      return {
        row: clamp(current.row, 0, totalRows - 1),
        col: clamp(current.col, 0, columnCount - 1),
      };
    });
  }, [totalRows, columnCount]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth > 0) setViewportWidth(element.clientWidth);
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    return undefined;
  }, []);

  const firstVisibleRow = clamp(Math.floor(scroll.top / rowHeight) - overscanRows, 0, Math.max(0, totalRows - 1));
  const lastVisibleRowExclusive = clamp(
    Math.ceil((scroll.top + height) / rowHeight) + overscanRows,
    0,
    totalRows,
  );
  const firstVisibleCol = columnCount > 0
    ? clamp(findPrefixIndex(columnPrefix, scroll.left) - overscanCols, 0, columnCount - 1)
    : 0;
  const lastVisibleColExclusive = columnCount > 0
    ? clamp(findPrefixIndex(columnPrefix, scroll.left + viewportWidth) + 1 + overscanCols, 0, columnCount)
    : 0;

  const rowIndexes: number[] = [];
  for (let rowIndex = firstVisibleRow; rowIndex < lastVisibleRowExclusive; rowIndex += 1) rowIndexes.push(rowIndex);
  const columnIndexes: number[] = [];
  for (let colIndex = firstVisibleCol; colIndex < lastVisibleColExclusive; colIndex += 1) columnIndexes.push(colIndex);
  const hasMountedActiveCell = rowIndexes.includes(activeCell.row) && columnIndexes.includes(activeCell.col);
  const fallbackRowIndex = rowIndexes[0];
  const fallbackColIndex = columnIndexes[0];
  const isTabStopCell = (rowIndex: number, colIndex: number): boolean => (
    hasMountedActiveCell
      ? activeCell.row === rowIndex && activeCell.col === colIndex
      : rowIndex === fallbackRowIndex && colIndex === fallbackColIndex
  );

  const cellValue = useCallback((rowIndex: number, colIndex: number): string => {
    if (getCellValue) return getCellValue(rowIndex, colIndex);
    return rows?.[rowIndex]?.[colIndex] ?? "";
  }, [getCellValue, rows]);

  const columnLetter = useCallback((colIndex: number): string => {
    const column = columns[colIndex];
    if (!column) return columnIndexToLetter(colIndex);
    if (column.letter) return column.letter;
    return columnIndexToLetter(column.index ?? colIndex);
  }, [columns]);

  const rowNumberFor = useCallback((rowIndex: number): number => (
    rowNumbers?.[rowIndex] ?? (rowIndex + rowNumberOffset)
  ), [rowNumberOffset, rowNumbers]);

  const coordinateFor = useCallback((rowIndex: number, colIndex: number): string => (
    `${columnLetter(colIndex)}${rowNumberFor(rowIndex)}`
  ), [columnLetter, rowNumberFor]);

  const applyScroll = useCallback((nextTop: number, nextLeft: number) => {
    const maximumTop = Math.max(0, totalContentHeight - height);
    const maximumLeft = Math.max(0, totalWidth - viewportWidth);
    const top = clamp(nextTop, 0, maximumTop);
    const left = clamp(nextLeft, 0, maximumLeft);
    const element = scrollRef.current;
    if (element) {
      if (element.scrollTop !== top) element.scrollTop = top;
      if (element.scrollLeft !== left) element.scrollLeft = left;
    }
    setScroll((current) => (current.top === top && current.left === left ? current : { top, left }));
  }, [height, totalContentHeight, totalWidth, viewportWidth]);

  const ensureCellVisible = useCallback((rowIndex: number, colIndex: number, top: number, left: number) => {
    let nextTop = top;
    let nextLeft = left;
    const rowTop = headerHeight + rowIndex * rowHeight;
    const rowBottom = rowTop + rowHeight;
    if (rowTop < top + headerHeight) nextTop = rowTop - headerHeight;
    else if (rowBottom > top + height) nextTop = rowBottom - height;
    const columnLeft = ROW_NUMBER_WIDTH + (columnPrefix[colIndex] ?? 0);
    const columnRight = columnLeft + (columnWidths[colIndex] ?? DEFAULT_COLUMN_WIDTH);
    if (columnLeft < left + ROW_NUMBER_WIDTH) nextLeft = columnLeft - ROW_NUMBER_WIDTH;
    else if (columnRight > left + viewportWidth) nextLeft = columnRight - viewportWidth;
    return { top: nextTop, left: nextLeft };
  }, [columnPrefix, columnWidths, headerHeight, height, rowHeight, viewportWidth]);

  const moveActiveCell = useCallback((rowIndex: number, colIndex: number) => {
    if (totalRows === 0 || columnCount === 0) return;
    const nextRow = clamp(rowIndex, 0, totalRows - 1);
    const nextCol = clamp(colIndex, 0, columnCount - 1);
    setActiveCell({ row: nextRow, col: nextCol });
    setHoverCell(null);
    pendingFocusKey.current = `${nextRow}:${nextCol}`;
    const target = ensureCellVisible(nextRow, nextCol, scroll.top, scroll.left);
    if (target.top !== scroll.top || target.left !== scroll.left) applyScroll(target.top, target.left);
  }, [applyScroll, columnCount, ensureCellVisible, scroll.left, scroll.top, totalRows]);

  useEffect(() => {
    const key = pendingFocusKey.current;
    if (!key) return;
    const cell = cellRefs.current.get(key);
    if (cell) {
      cell.focus({ preventScroll: true });
      pendingFocusKey.current = null;
    }
  });

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (totalRows === 0 || columnCount === 0) return;
    const pageSize = Math.max(1, Math.floor((height - headerHeight) / rowHeight));
    const { row, col } = activeCell;
    let nextRow = row;
    let nextCol = col;
    const control = event.ctrlKey || event.metaKey;
    switch (event.key) {
      case "ArrowUp":
        nextRow = row - 1;
        break;
      case "ArrowDown":
        nextRow = row + 1;
        break;
      case "ArrowLeft":
        nextCol = col - 1;
        break;
      case "ArrowRight":
        nextCol = col + 1;
        break;
      case "Home":
        if (control) nextRow = 0;
        nextCol = 0;
        break;
      case "End":
        if (control) nextRow = totalRows - 1;
        nextCol = columnCount - 1;
        break;
      case "PageUp":
        nextRow = row - pageSize;
        break;
      case "PageDown":
        nextRow = row + pageSize;
        break;
      default:
        return;
    }
    event.preventDefault();
    moveActiveCell(nextRow, nextCol);
  }, [activeCell, columnCount, headerHeight, height, moveActiveCell, rowHeight, totalRows]);

  const handleCellFocus = useCallback((rowIndex: number, colIndex: number) => {
    setActiveCell({ row: rowIndex, col: colIndex });
    setHoverCell(null);
  }, []);

  const handlePasteEvent = useCallback((event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const html = event.clipboardData?.getData("text/html") ?? "";
    const plain = event.clipboardData?.getData("text/plain") ?? "";
    event.preventDefault();
    const parsed = parseClipboardTable({ html, text: plain });
    onPasteTable?.(parsed);
    setPasteText("");
  }, [onPasteTable]);

  const handleApplyPaste = useCallback((parsedInput?: ParsedClipboardTable) => {
    const parsed = parsedInput ?? parseClipboardTable({ text: pasteText });
    onPasteTable?.(parsed);
    setPasteText("");
  }, [onPasteTable, pasteText]);

  const statusCell = hoverCell ?? activeCell;
  const statusRow = clamp(statusCell.row, 0, Math.max(0, totalRows - 1));
  const statusCol = clamp(statusCell.col, 0, Math.max(0, columnCount - 1));
  const statusMeta = totalRows > 0 && columnCount > 0 ? getCellMeta?.(statusRow, statusCol) : undefined;
  const statusValue = totalRows > 0 && columnCount > 0 ? cellValue(statusRow, statusCol) : "";
  const statusCoordinate = totalRows > 0 && columnCount > 0 ? coordinateFor(statusRow, statusCol) : "";

  const describeCell = (rowIndex: number, colIndex: number, value: string, meta: SheetCellMeta | undefined): string => {
    const parts: string[] = [coordinateFor(rowIndex, colIndex)];
    if (meta?.status && meta.status !== "normal") {
      const statusKey = meta.status === "filled" ? "legendFilled"
        : meta.status === "warning" ? "legendWarning"
          : meta.status === "error" ? "legendError" : "legendUnmatched";
      parts.push(text(statusKey));
    }
    if (meta?.previousValue !== undefined) {
      parts.push(`${text("statusPrevious")}: ${meta.previousValue} → ${text("statusCurrent")}: ${value}`);
    } else if (value) parts.push(value);
    if (meta?.mergedFrom) {
      parts.push(`${text("statusMerged")} ${coordinateFor(meta.mergedFrom.row, meta.mergedFrom.col)}`);
    }
    if (meta?.note) parts.push(`${text("statusNote")} ${meta.note}`);
    return parts.join(" | ");
  };

  const statusDetails: string[] = [];
  if (statusCoordinate) statusDetails.push(statusCoordinate);
  if (statusMeta?.status && statusMeta.status !== "normal") {
    const statusKey = statusMeta.status === "filled" ? "legendFilled"
      : statusMeta.status === "warning" ? "legendWarning"
        : statusMeta.status === "error" ? "legendError" : "legendUnmatched";
    statusDetails.push(text(statusKey));
  }
  if (statusMeta?.previousValue !== undefined) {
    statusDetails.push(`${text("statusPrevious")}: ${statusMeta.previousValue} → ${text("statusCurrent")}: ${statusValue}`);
  } else if (statusValue) {
    statusDetails.push(statusValue);
  }
  if (statusMeta?.mergedFrom) {
    statusDetails.push(`${text("statusMerged")} ${coordinateFor(statusMeta.mergedFrom.row, statusMeta.mergedFrom.col)}`);
  }
  if (statusMeta?.note) statusDetails.push(`${text("statusNote")} ${statusMeta.note}`);
  const statusLine = statusDetails.length > 0 ? statusDetails.join(" · ") : text("statusIdle");

  const outerStyle: CSSProperties = { maxWidth: "100%" };
  const viewportStyle: CSSProperties = {
    height,
    maxWidth: "100%",
    overflowX: "auto",
    overflowY: "auto",
  };
  const contentStyle: CSSProperties = {
    position: "relative",
    width: totalWidth,
    height: totalContentHeight,
    minWidth: totalWidth,
  };
  const headerStyle: CSSProperties = {
    position: "sticky",
    top: 0,
    zIndex: 20,
    display: "flex",
    width: totalWidth,
    height: headerHeight,
    background: "var(--wl-surface, var(--bg-solid))",
    borderBottom: "1px solid var(--wl-border, var(--border))",
  };
  const cornerStyle: CSSProperties = {
    position: "sticky",
    left: 0,
    zIndex: 30,
    width: ROW_NUMBER_WIDTH,
    flexShrink: 0,
    display: "flex",
    alignItems: "flex-end",
    padding: "4px 6px",
    background: "var(--wl-surface, var(--bg-solid))",
    borderRight: "1px solid var(--wl-border, var(--border))",
    color: "var(--wl-secondary)",
    fontSize: 11,
  };

  return (
    <div
      className="w-full max-w-full overflow-hidden rounded-lg border"
      style={{ ...outerStyle, borderColor: "var(--wl-border)", background: "var(--wl-surface, var(--bg-solid))" }}
      data-testid={dataTestId}
    >
      <div className="flex flex-wrap items-center gap-3 px-2 py-1 text-xs" style={{ color: "var(--wl-secondary)" }}>
        {(["filled", "warning", "unmatched", "error"] as const).map((status) => {
          const style = STATUS_STYLES[status];
          const labelKey = status === "filled" ? "legendFilled"
            : status === "warning" ? "legendWarning"
              : status === "unmatched" ? "legendUnmatched" : "legendError";
          return (
            <span key={status} className="inline-flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-flex h-4 w-4 items-center justify-center rounded-sm text-[11px] font-bold leading-none"
                style={{ backgroundColor: style.background, color: style.color }}
              >
                {style.symbol}
              </span>
              <span>{text(labelKey)}</span>
            </span>
          );
        })}
      </div>
      <div
        aria-live="polite"
        className="whitespace-nowrap overflow-hidden text-ellipsis border-t px-2 py-1 text-xs"
        style={{ borderColor: "var(--wl-border)", color: "var(--wl-text)", minHeight: 26 }}
      >
        {statusLine}
      </div>
      {showPasteArea && (
        <div className="flex flex-col gap-1 border-t p-2" style={{ borderColor: "var(--wl-border)" }}>
          <label className="text-xs" style={{ color: "var(--wl-secondary)" }}>
            <span>{text("pasteLabel")}</span>
            <textarea
              className="mt-1 min-h-[64px] w-full rounded-md border p-2 text-sm"
              style={{ borderColor: "var(--wl-border)", background: "var(--wl-surface, var(--bg-solid))", color: "var(--wl-text)" }}
              value={pasteText}
              placeholder={text("pastePlaceholder")}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setPasteText(event.target.value)}
              onPaste={handlePasteEvent}
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              className="min-h-[40px] rounded-md border px-3 text-sm"
              style={{ borderColor: "var(--wl-border)", backgroundColor: "var(--wl-surface, var(--bg-solid))", color: "var(--wl-text)" }}
              onClick={() => handleApplyPaste()}
            >
              {text("pasteApply")}
            </button>
            <button
              type="button"
              className="min-h-[40px] rounded-md border px-3 text-sm"
              style={{ borderColor: "var(--wl-border)", backgroundColor: "var(--wl-surface, var(--bg-solid))", color: "var(--wl-text)" }}
              onClick={() => setPasteText("")}
            >
              {text("pasteClear")}
            </button>
          </div>
        </div>
      )}
      {totalRows === 0 || columnCount === 0 ? (
        <div className="px-3 py-6 text-sm" style={{ color: "var(--wl-secondary)" }}>{text("emptyTable")}</div>
      ) : (
        <div
          ref={scrollRef}
          role="grid"
          aria-label={ariaLabel ?? text("rowNumberHeader")}
          aria-rowcount={totalRows + 1}
          aria-colcount={columnCount + 1}
          tabIndex={-1}
          className="w-full max-w-full overflow-auto"
          style={viewportStyle}
          onKeyDown={handleKeyDown}
          onScroll={(event) => {
            const element = event.currentTarget;
            setScroll((current) => (
              current.top === element.scrollTop && current.left === element.scrollLeft
                ? current
                : { top: element.scrollTop, left: element.scrollLeft }
            ));
          }}
        >
          <div style={contentStyle}>
            <div role="row" aria-rowindex={1} style={headerStyle}>
              <div role="columnheader" aria-colindex={1} style={cornerStyle}>
                <span>{text("rowNumberHeader")}</span>
              </div>
              {firstVisibleCol > 0 && <div aria-hidden="true" style={{ width: columnPrefix[firstVisibleCol], flexShrink: 0 }} />}
              {columnIndexes.map((colIndex) => {
                const column = columns[colIndex];
                const letter = columnLetter(colIndex);
                const width = columnWidths[colIndex];
                return (
                  <div
                    key={`header-${colIndex}`}
                    role="columnheader"
                    aria-colindex={colIndex + 2}
                    className="flex flex-col justify-between overflow-hidden border-r"
                    style={{
                      width,
                      flexShrink: 0,
                      height: headerHeight,
                      borderColor: "var(--wl-border)",
                      background: highlightHeaderBackground(column.highlight),
                    }}
                  >
                    <div className="flex shrink-0 items-center justify-between gap-1 px-1.5 py-1 text-[11px] leading-4 font-semibold" style={{ color: "var(--wl-secondary)" }}>
                      <span>{letter}</span>
                      {column.badgeText && (
                        <span
                          data-column-badge=""
                          className="inline-flex items-center rounded border px-1 text-[10px] font-semibold leading-4"
                          style={{ backgroundColor: "var(--wl-infoBg)", color: "var(--wl-text)", borderColor: "var(--wl-border)" }}
                        >
                          {column.badgeText}
                        </span>
                      )}
                    </div>
                    <div className={`${onColumnHeaderClick ? "min-h-[40px]" : "min-h-[28px]"} flex min-w-0 items-center px-1`}>
                      {onColumnHeaderClick ? (
                        <button
                          type="button"
                          className="min-h-[40px] w-full truncate text-left text-xs font-medium"
                          style={{ color: "var(--wl-text)" }}
                          onClick={() => onColumnHeaderClick(column.index)}
                        >
                          {column.label}
                        </button>
                      ) : (
                        <span className="w-full truncate text-xs font-medium" style={{ color: "var(--wl-text)" }}>{column.label}</span>
                      )}
                    </div>
                    <div className="shrink-0 px-1 pb-1">
                      {renderColumnHeaderAction?.(column)}
                    </div>
                  </div>
                );
              })}
              {lastVisibleColExclusive < columnCount && (
                <div
                  aria-hidden="true"
                  style={{ width: totalColumnWidth - columnPrefix[lastVisibleColExclusive], flexShrink: 0 }}
                />
              )}
            </div>
            {rowIndexes.map((rowIndex) => (
              <div
                key={`row-${rowIndex}`}
                role="row"
                aria-rowindex={rowIndex + 2}
                style={{
                  position: "absolute",
                  top: headerHeight + rowIndex * rowHeight,
                  left: 0,
                  display: "flex",
                  width: totalWidth,
                  height: rowHeight,
                }}
              >
                <div
                  role="rowheader"
                  aria-colindex={1}
                  aria-rowindex={rowIndex + 2}
                  className="flex items-center justify-end border-b border-r px-1 text-[11px]"
                  style={{
                    position: "sticky",
                    left: 0,
                    zIndex: 5,
                    width: ROW_NUMBER_WIDTH,
                    flexShrink: 0,
                    background: "var(--wl-surface, var(--bg-solid))",
                    borderColor: "var(--wl-border)",
                    color: "var(--wl-secondary)",
                  }}
                >
                  {rowNumberFor(rowIndex)}
                </div>
                {firstVisibleCol > 0 && <div aria-hidden="true" style={{ width: columnPrefix[firstVisibleCol], flexShrink: 0 }} />}
                {columnIndexes.map((colIndex) => {
                  const value = cellValue(rowIndex, colIndex);
                  const meta = getCellMeta?.(rowIndex, colIndex);
                  const status = meta?.status ?? "normal";
                  const statusStyle = status === "normal" ? undefined : STATUS_STYLES[status];
                  const isActive = activeCell.row === rowIndex && activeCell.col === colIndex;
                  const isTabStop = isTabStopCell(rowIndex, colIndex);
                  const label = describeCell(rowIndex, colIndex, value, meta);
                  const cellKey = `${rowIndex}:${colIndex}`;
                  return (
                    <div
                      key={cellKey}
                      ref={(element) => {
                        if (element) cellRefs.current.set(cellKey, element);
                        else cellRefs.current.delete(cellKey);
                      }}
                      role="gridcell"
                      aria-rowindex={rowIndex + 2}
                      aria-colindex={colIndex + 2}
                      aria-label={label}
                      aria-selected={isActive}
                      tabIndex={isTabStop ? 0 : -1}
                      className="relative flex items-center gap-1 overflow-hidden border-b border-r px-1 text-xs"
                      style={{
                        width: columnWidths[colIndex],
                        flexShrink: 0,
                        backgroundColor: statusStyle?.background,
                        color: statusStyle?.color ?? "var(--wl-text)",
                        borderColor: "var(--wl-border)",
                      }}
                      onFocus={() => handleCellFocus(rowIndex, colIndex)}
                      onMouseEnter={() => setHoverCell({ row: rowIndex, col: colIndex })}
                      onMouseLeave={() => setHoverCell((current) => (
                        current && current.row === rowIndex && current.col === colIndex ? null : current
                      ))}
                      onTouchStart={() => setHoverCell({ row: rowIndex, col: colIndex })}
                    >
                      <span className="overflow-hidden text-ellipsis whitespace-nowrap">{value}</span>
                      {statusStyle && (
                        <span aria-hidden="true" className="ml-auto font-bold" style={{ color: statusStyle.color }}>
                          {statusStyle.symbol}
                        </span>
                      )}
                      {showInlineDiff && meta?.previousValue !== undefined && (
                        <span
                          data-inline-diff=""
                          className="ml-1 shrink-0 text-[10px] opacity-80"
                          style={{ color: "var(--wl-secondary)" }}
                        >
                          {`${meta.previousValue} → ${value}`}
                        </span>
                      )}
                    </div>
                  );
                })}
                {lastVisibleColExclusive < columnCount && (
                  <div
                    aria-hidden="true"
                    style={{ width: totalColumnWidth - columnPrefix[lastVisibleColExclusive], flexShrink: 0 }}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
