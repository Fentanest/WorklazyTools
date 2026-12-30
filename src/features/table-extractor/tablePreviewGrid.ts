import {
  columnIndexToLetter,
  type SheetCellMeta,
  type SheetPreviewColumn,
  type SheetPreviewGridLabels,
} from "../../components/spreadsheet/types.ts";
import { transformTable } from "./tableTransform.ts";
import type { ExportedCell, ExtractedTable, TableTransformOptions } from "./types.ts";

export interface SheetPreviewAdapter {
  columns: SheetPreviewColumn[];
  rowCount: number;
  getCellValue: (rowIndex: number, colIndex: number) => string;
  getCellMeta: (rowIndex: number, colIndex: number) => SheetCellMeta | undefined;
}

export function buildSheetPreviewAdapter(
  table: ExtractedTable,
  options: TableTransformOptions,
): SheetPreviewAdapter {
  const transformed = transformTable(table, options);
  const masters = new Map<string, ExportedCell>();
  const covered = new Map<string, { row: number; col: number }>();
  for (const cell of transformed.cells) {
    masters.set(`${cell.row}:${cell.col}`, cell);
    if (options.mergeMode !== "preserve" || (cell.rowSpan <= 1 && cell.colSpan <= 1)) continue;
    for (let row = cell.row; row < cell.row + cell.rowSpan; row += 1) {
      for (let col = cell.col; col < cell.col + cell.colSpan; col += 1) {
        if (row === cell.row && col === cell.col) continue;
        covered.set(`${row}:${col}`, { row: cell.row, col: cell.col });
      }
    }
  }
  const columns: SheetPreviewColumn[] = Array.from({ length: Math.max(0, table.colCount) }, (_, index) => {
    const header = masters.get(`0:${index}`);
    const label = header ? String(header.value).trim().replace(/\s+/g, " ") : "";
    return { index, letter: columnIndexToLetter(index), label: label || `Col ${index + 1}` };
  });
  return {
    columns,
    rowCount: Math.max(0, table.rowCount),
    getCellValue: (rowIndex, colIndex) => (
      covered.has(`${rowIndex}:${colIndex}`) ? "" : String(masters.get(`${rowIndex}:${colIndex}`)?.value ?? "")
    ),
    getCellMeta: (rowIndex, colIndex) => {
      const origin = covered.get(`${rowIndex}:${colIndex}`);
      return origin ? { mergedFrom: origin } : undefined;
    },
  };
}

export function sheetPreviewGridLabels(language: "ko" | "en"): SheetPreviewGridLabels {
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  return {
    legendFilled: L("채움", "Filled"),
    legendWarning: L("확인 필요", "Warning"),
    legendUnmatched: L("미일치", "Unmatched"),
    legendError: L("오류", "Error"),
    statusIdle: L("선택한 셀 없음", "No cell selected"),
    statusPrevious: L("이전", "Previous"),
    statusCurrent: L("현재", "Current"),
    statusMerged: L("병합", "Merged"),
    statusNote: L("메모", "Note"),
    emptyTable: L("데이터 없음", "No data"),
    rowNumberHeader: L("행", "Row"),
    pasteLabel: L("표 붙여넣기", "Paste table"),
    pastePlaceholder: L("스프레드시트에서 복사한 셀을 붙여넣으세요", "Paste cells copied from a spreadsheet"),
    pasteApply: L("적용", "Apply"),
    pasteClear: L("지우기", "Clear"),
    inlineDiffToggle: L("인라인 차이", "Inline difference"),
  };
}
