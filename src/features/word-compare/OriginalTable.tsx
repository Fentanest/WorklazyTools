import { MessageSquare } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useAppLanguage } from "../../i18n/routing";
import type {
  WordDiffSegment,
  WordTableComparison,
  WordTableCell,
  WordViewKind,
} from "../excel-merger/types";
import type { DocumentCellChangeTarget, DocumentChangeTarget } from "../document-compare/documentChangeTargets";
import {
  buildFoldedTableRows,
  collectChangedTableRows,
  synthesizeTableLayout,
  tableNaturalWidthPx,
  type FoldedTableSegment,
  type TableRowRange,
} from "./tableFold";
import { LAZY_TABLE_ROW_THRESHOLD } from "./tableViewConfig";

export interface OriginalTableProps {
  table: WordTableComparison;
  side: "before" | "after";
  itemIndex: number;
  scale: number;
  foldUnchanged: boolean;
  targets: DocumentChangeTarget[];
  activeTarget?: DocumentChangeTarget;
  onSelectTargetIndex?: (index: number) => void;
  caption?: boolean;
}

/** One side of a compared table, drawn on the original grid: `<colgroup>` widths,
 *  merged cells, measured row heights and the header rows in `<thead>`. */
export function OriginalTable({
  table,
  side,
  itemIndex,
  scale,
  foldUnchanged,
  targets,
  activeTarget,
  onSelectTargetIndex,
  caption = true,
}: OriginalTableProps) {
  const language = useAppLanguage();
  const sourceLayout = table.layout?.[side];
  const grid = table[side];
  const layout = useMemo(() => synthesizeTableLayout(sourceLayout, grid), [grid, sourceLayout]);
  const kinds = side === "before" ? table.beforeKinds : table.afterKinds;
  const rowCount = grid.length;
  const columnCount = Math.max(grid[0]?.length ?? 0, layout?.colWidths.length ?? 0, 1);
  const headerRows = layout?.headerRows ?? 0;
  const naturalWidth = tableNaturalWidthPx(layout, columnCount);
  const widthPx = naturalWidth * scale;
  const baseFont = layout?.unit === "twips" || layout?.unit === "none" ? 12 : 13.33;
  const fontSize = Math.max(8, baseFont * scale);
  const [expandedRanges, setExpandedRanges] = useState<TableRowRange[]>([]);
  const [mounted, setMounted] = useState(rowCount < LAZY_TABLE_ROW_THRESHOLD);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => setExpandedRanges([]), [foldUnchanged, table.index, side]);

  const targetsForTable = useMemo(
    () => targets.filter((target): target is DocumentCellChangeTarget => target.kind === "cell"
      && target.itemIndex === itemIndex
      && target.tableIndex === table.index),
    [itemIndex, table.index, targets],
  );
  const activeCovered = targetsForTable.some((target) => target.key === activeTarget?.key)
    || (activeTarget?.kind === "block" && activeTarget.itemIndex === itemIndex);
  useEffect(() => {
    if (rowCount < LAZY_TABLE_ROW_THRESHOLD || mounted || activeCovered) return;
    const element = wrapperRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setMounted(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setMounted(true);
    }, { rootMargin: "600px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [activeCovered, mounted, rowCount]);
  useEffect(() => {
    if (activeCovered) setMounted(true);
  }, [activeCovered]);

  const changedRows = useMemo(() => {
    const rows = collectChangedTableRows(table);
    return side === "before" ? rows.beforeRows : rows.afterRows;
  }, [side, table]);
  const blocks = useMemo(
    () => buildFoldedTableRows(layout, rowCount, changedRows, foldUnchanged, expandedRanges),
    [changedRows, expandedRanges, foldUnchanged, layout, rowCount],
  );

  const cellTargets = useMemo(() => {
    const map = new Map<string, { primaryId: string; extraIds: string[]; active: boolean; targetIndex: number }>();
    for (const target of targetsForTable) {
      const row = side === "before" ? target.beforeRow : target.afterRow;
      const col = side === "before" ? target.beforeCol : target.afterCol;
      if (row === null || row === undefined || col === null || col === undefined) continue;
      const key = `${row}:${col}`;
      const id = side === "before" ? target.beforeElementId : target.afterElementId;
      const entry = map.get(key);
      const active = target.key === activeTarget?.key;
      if (entry) {
        entry.extraIds.push(id);
        entry.active ||= active;
      } else {
        map.set(key, { primaryId: id, extraIds: [], active, targetIndex: targets.indexOf(target) });
      }
    }
    return map;
  }, [activeTarget?.key, side, targets, targetsForTable]);

  const columnWidths = layout?.unit !== "none" && layout?.colWidths.length === columnCount
    && layout.colWidths.every((width) => Number.isFinite(width) && width > 0)
    ? layout.colWidths
    : Array.from({ length: columnCount }, () => 1);
  const widthTotal = columnWidths.reduce((sum, width) => sum + width, 0);

  const headRows: ReactNode[] = [];
  const bodyRows: ReactNode[] = [];
  for (const block of blocks) {
    if (block.type === "fold") {
      bodyRows.push(
        <tr className="doc-cmp-foldrow" key={`fold-${block.fromRow}-${block.toRow}`}>
          <td colSpan={columnCount}>
            <button
              type="button"
              className="doc-cmp-fold-btn"
              onClick={() => setExpandedRanges((current) => [...current, [block.fromRow, block.toRow] as const])}
            >
              {language === "en"
                ? `⋯ ${block.hiddenCount} unchanged rows (${block.fromRow + 1}–${block.toRow + 1}) folded · press to expand`
                : `⋯ 바뀌지 않은 ${block.hiddenCount}행 (${block.fromRow + 1}–${block.toRow + 1}행) 접힘 · 눌러서 펼치기`}
            </button>
          </td>
        </tr>,
      );
      continue;
    }
    renderSegmentRows(block, {
      grid,
      kinds,
      headerRows,
      side,
      tableIndex: table.index,
      rowHeights: layout?.rowHeightsPx,
      scale,
      cellTargets,
      onSelectTargetIndex,
      headRows,
      bodyRows,
    });
  }

  const scrollRegionProps = caption ? {
    role: "region" as const,
    tabIndex: 0,
    "aria-label": language === "en"
      ? `${side === "before" ? "Before" : "After"} table ${table.index + 1} scroll area`
      : `${side === "before" ? "수정 전" : "수정 후"} 표 ${table.index + 1} 스크롤 영역`,
  } : {};

  if (!mounted) {
    return (
      <div className="doc-cmp-mtable" ref={wrapperRef} {...scrollRegionProps}>
        {caption && <TableCaption table={table} side={side} scale={scale} />}
        <div className="doc-cmp-table-placeholder" style={{ height: `${Math.min(rowCount * 26, 620)}px` }} role="status">
          {language === "en" ? "Loading table…" : "표를 불러오는 중…"}
        </div>
      </div>
    );
  }

  return (
    <div className="doc-cmp-mtable" ref={wrapperRef} {...scrollRegionProps}>
      {caption && <TableCaption table={table} side={side} scale={scale} />}
      <table
        className="doc-cmp-table"
        data-testid="document-table"
        data-table-side={side}
        aria-label={language === "en"
          ? `${side === "before" ? "Before" : "After"} table ${table.index + 1}`
          : `${side === "before" ? "수정 전" : "수정 후"} 표 ${table.index + 1}`}
        style={{ width: `${widthPx.toFixed(1)}px`, fontSize: `${fontSize.toFixed(2)}px`, tableLayout: "fixed" }}
      >
        <colgroup>
          {columnWidths.map((width, index) => (
            <col key={index} style={{ width: `${(width / Math.max(1, widthTotal) * 100).toFixed(3)}%` }} />
          ))}
        </colgroup>
        {headRows.length > 0 && <thead>{headRows}</thead>}
        <tbody>{bodyRows.length > 0 ? bodyRows : <tr><td colSpan={columnCount}>&nbsp;</td></tr>}</tbody>
      </table>
      {sourceLayout?.unit === "none" && (
        <p className="doc-cmp-unit-note">
          {language === "en"
            ? "Column widths are unavailable for DOC files; equal widths are shown."
            : "DOC은 원본 열 너비를 알 수 없어 같은 너비로 보여 줍니다"}
        </p>
      )}
    </div>
  );
}

function renderSegmentRows(segment: FoldedTableSegment, context: {
  grid: WordTableCell[][];
  kinds: WordViewKind[][];
  headerRows: number;
  side: "before" | "after";
  tableIndex: number;
  rowHeights?: number[];
  scale: number;
  cellTargets: Map<string, { primaryId: string; extraIds: string[]; active: boolean; targetIndex: number }>;
  onSelectTargetIndex?: (index: number) => void;
  headRows: ReactNode[];
  bodyRows: ReactNode[];
}) {
  const { grid, kinds, headerRows, side, rowHeights, scale, cellTargets, onSelectTargetIndex, headRows, bodyRows } = context;
  for (const row of segment.rows) {
    const height = rowHeights?.[row.row];
    const cells = row.cells.map((placement) => {
      const sourceRow = placement.source.row;
      const cell = grid[sourceRow]?.[placement.col];
      const kind = kinds[sourceRow]?.[placement.col];
      const target = placement.continued ? undefined : cellTargets.get(`${sourceRow}:${placement.col}`);
      const changed = kind !== undefined && kind !== "unchanged";
      const isHeader = row.row < headerRows || placement.source.header === true;
      const classes = [
        "doc-cmp-td",
        isHeader ? "doc-cmp-th" : "",
        changed && kind === "format" ? "doc-cmp-cell-format" : "",
        changed && side === "before" && kind !== "format" ? "doc-cmp-cell-before" : "",
        changed && side === "after" && kind !== "format" ? "doc-cmp-cell-after" : "",
        placement.continued ? "doc-cmp-cont" : "",
        isNumeric(cell?.text) ? "doc-cmp-num" : "",
        target?.active ? "doc-cmp-focus-pulse" : "",
      ].filter(Boolean).join(" ");
      const style = !changed && placement.source.fill
        ? { backgroundColor: placement.source.fill }
        : undefined;
      return (
        <td
          key={`${row.row}-${placement.col}`}
          id={target?.primaryId}
          rowSpan={placement.rowSpan > 1 ? placement.rowSpan : undefined}
          colSpan={placement.colSpan > 1 ? placement.colSpan : undefined}
          className={classes}
          style={style}
          data-document-kind={kind}
          data-active-change={target?.active ? "true" : undefined}
          tabIndex={target ? 0 : undefined}
          onClick={target ? () => onSelectTargetIndex?.(target.targetIndex) : undefined}
          onKeyDown={target ? (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            onSelectTargetIndex?.(target.targetIndex);
          } : undefined}
        >
          {target?.extraIds.map((id) => <span id={id} key={id} aria-hidden="true" />)}
          {changed
            ? <SideDiffText segments={cell?.segments ?? []} side={side} fallback={cell?.text ?? ""} />
            : (cell?.text ? cell.text : "\u00a0")}
          {cell?.comments?.length ? <CellComments comments={cell.comments} /> : null}
        </td>
      );
    });
    const tr = (
      <tr key={`row-${row.row}`} style={height ? { height: `${(height * scale).toFixed(1)}px` } : undefined}>
        {cells}
      </tr>
    );
    if (row.row < headerRows) headRows.push(tr);
    else bodyRows.push(tr);
  }
}

function TableCaption({ table, side, scale }: { table: WordTableComparison; side: "before" | "after"; scale: number }) {
  const language = useAppLanguage();
  const grid = table[side];
  return (
    <div className="doc-cmp-tcap">
      <strong>{language === "en" ? `Table ${table.index + 1}` : `표 ${table.index + 1}`} · {grid.length}{language === "en" ? " rows" : "행"} {grid[0]?.length ?? 0}{language === "en" ? " cols" : "열"}</strong>
      <span className="doc-cmp-scale">{language === "en" ? "Scale" : "배율"} {Math.round(scale * 100)}%</span>
    </div>
  );
}

function CellComments({ comments }: { comments: WordTableCell["comments"] }) {
  return (
    <div className="doc-cmp-cell-comments">
      {comments.map((comment, index) => (
        <span key={`${comment.id}-${index}`} className="doc-cmp-cell-comment">
          <MessageSquare size={9} aria-hidden="true" />
          {comment.author && <strong>{comment.author}</strong>}
          {comment.text}
        </span>
      ))}
    </div>
  );
}

function isNumeric(text: string | undefined) {
  return Boolean(text && /^[+\-]?[\d,.]+$/u.test(text.trim()));
}

/** Keep the equal runs plus this side's change runs, then merge adjacent runs. */
export function SideDiffText({ segments, side, fallback }: {
  segments: WordDiffSegment[];
  side: "before" | "after";
  fallback: string;
}) {
  const changeType = side === "before" ? "deleted" : "added";
  const visible = mergeSideSegments(segments.filter((segment) => segment.type === "equal" || segment.type === changeType), changeType);
  if (!visible.length) return <>{fallback}</>;
  return <>{visible.map((segment, index) => {
    if (segment.type === "deleted") return <span className="doc-cmp-del" data-diff-kind="deleted" key={`${segment.type}-${index}`}>{segment.text}</span>;
    if (segment.type === "added") return <span className="doc-cmp-ins" data-diff-kind="added" key={`${segment.type}-${index}`}>{segment.text}</span>;
    return <span key={`${segment.type}-${index}`}>{segment.text}</span>;
  })}</>;
}

export function mergeSideSegments(segments: WordDiffSegment[], changeType: "added" | "deleted") {
  const merged: WordDiffSegment[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const next = segments[index + 1];
    const previous = merged.at(-1);
    if (segment.type === "equal" && /^\s+$/u.test(segment.text) && previous?.type === changeType && next?.type === changeType) {
      previous.text += segment.text + next.text;
      index += 1;
      continue;
    }
    if (previous?.type === segment.type) previous.text += segment.text;
    else merged.push({ ...segment });
  }
  return merged;
}
