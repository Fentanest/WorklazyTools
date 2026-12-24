import {encodeWordReportCells} from "./wordReportText.ts";
import ExcelJS from "exceljs";

import type {
  WordCompareResult,
  WordDiffSegment,
  WordExcelReportOptions,
  WordExcelTableSheetScope,
  WordTableCell,
  WordTableComparison,
  WordTableLayout,
  WordViewKind,
} from "../word-compare/types";

type Localizer = (ko: string, en: string) => string;

const TABLE_TOP_ROW = 3;

// Shared immutable style objects — reused across every cell for large tables.
const DELETE_FONT = { color: { argb: "FF1D4ED8" }, strike: true };
const ADD_FONT = { color: { argb: "FFDC2626" }, bold: true };
const HYPERLINK_FONT = { color: { argb: "FF0563C1" }, underline: true };
const BEFORE_CHANGED_FILL = "FFDCE6FF";
const AFTER_CHANGED_FILL = "FFFFE1DE";
const FORMAT_FILL = "FFEDE9FE";
const FORMAT_FONT_COLOR = "FF6D28D9";
const DEFAULT_HEADER_FILL = "FFF3F5F8";
const TABLE_BORDER = thinBorder("FF3B3B40");
const CHANGE_BORDER = thinBorder("FFD8D8DC");

interface TableSheetPlan {
  table: WordTableComparison;
  beforeName?: string;
  afterName?: string;
}

function thinBorder(argb: string): Partial<ExcelJS.Borders> {
  const edge = { style: "thin" as const, color: { argb } };
  return { top: edge, left: edge, bottom: edge, right: edge };
}

function colName(column: number) {
  let value = column;
  let result = "";
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result || "A";
}

function escapeSheetName(name: string) {
  return name.replace(/'/g, "''");
}

function uniqueSheetName(candidate: string, used: Set<string>) {
  let sanitized = candidate.replace(/[\\/*?:[\]]/g, "_").trim() || "Sheet";
  if (sanitized.toLowerCase() === "history") sanitized = "History_";
  let name = sanitized.slice(0, 31);
  let suffix = 2;
  while (used.has(name.toLowerCase())) {
    const postfix = ` (${suffix})`;
    name = `${sanitized.slice(0, 31 - postfix.length)}${postfix}`;
    suffix += 1;
  }
  used.add(name.toLowerCase());
  return name;
}

function toArrayBuffer(value: Uint8Array | ArrayBuffer) {
  if (value instanceof ArrayBuffer) return value;
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy.buffer;
}

export async function buildWordReport(
  result: WordCompareResult,
  language: "ko" | "en",
  reportProgress: (value: number, message: string) => void,
  options?: WordExcelReportOptions,
): Promise<ArrayBuffer> {
  const local: Localizer = (ko, en) => language === "en" ? en : ko;
  const scope: WordExcelTableSheetScope = options?.tableSheetScope ?? "changed-only";
  reportProgress(10, local("보고서 생성을 시작했습니다.", "Starting report generation."));
  reportProgress(20, local("요약 시트를 구성하고 있습니다.", "Building the summary sheet."));

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Worklazy Tools";

  // Reserve sheet names before any link is written so links and sheets match exactly.
  const usedNames = new Set<string>();
  const summaryName = uniqueSheetName(local("요약", "Summary"), usedNames);
  const changesName = uniqueSheetName(local("변경 내용", "Changes"), usedNames);
  const tablePlans = planTableSheets(result, local, scope, usedNames);

  buildSummarySheet(workbook, summaryName, result, local, scope, tablePlans);
  reportProgress(40, local(`${result.changes.length}개 변경 내용을 보고서에 기록합니다.`, `Writing ${result.changes.length} changes to the report.`));
  buildChangesSheet(workbook, changesName, result, local, tablePlans);

  reportProgress(62, local(`${tablePlans.size}개 표의 전후 비교 시트를 구성합니다.`, `Building before-and-after sheets for ${tablePlans.size} tables.`));
  buildWordTableSheets(workbook, result, local, tablePlans, changesName);

  reportProgress(85, local("보고서 서식 적용 완료 · Excel 파일 저장 중…", "Report formatting complete · Saving the Excel file…"));
  encodeWordReportCells(workbook);
  return toArrayBuffer(await workbook.xlsx.writeBuffer());
}

function hasTableChanges(table: WordTableComparison) {
  if (table.kind !== "unchanged") return true;
  return [table.beforeKinds, table.afterKinds].some((kinds) =>
    kinds.some((row) => row.some((kind) => kind !== "unchanged")));
}

function planTableSheets(
  result: WordCompareResult,
  local: Localizer,
  scope: WordExcelTableSheetScope,
  usedNames: Set<string>,
) {
  const plans = new Map<number, TableSheetPlan>();
  (result.tables ?? []).forEach((table) => {
    if (scope !== "all" && !hasTableChanges(table)) return;
    const beforeName = table.beforeIndex !== null || table.before.length > 0
      ? uniqueSheetName(local(`표 ${table.index + 1} (수정 전)`, `Table ${table.index + 1} (Before)`), usedNames)
      : undefined;
    const afterName = table.afterIndex !== null || table.after.length > 0
      ? uniqueSheetName(local(`표 ${table.index + 1} (수정 후)`, `Table ${table.index + 1} (After)`), usedNames)
      : undefined;
    plans.set(table.index, { table, beforeName, afterName });
  });
  return plans;
}

function setSummaryRow(sheet: ExcelJS.Worksheet, row: number, label: string, value: ExcelJS.CellValue, fill?: string) {
  sheet.getCell(row, 1).value = label;
  const cell = sheet.getCell(row, 2);
  cell.value = value;
  if (fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
}

function buildSummarySheet(
  workbook: ExcelJS.Workbook,
  name: string,
  result: WordCompareResult,
  local: Localizer,
  scope: WordExcelTableSheetScope,
  plans: Map<number, TableSheetPlan>,
) {
  const summary = workbook.addWorksheet(name);
  summary.columns = [
    { header: local("항목", "Item"), key: "label", width: 24 },
    { header: local("내용", "Value"), key: "value", width: 70 },
  ];
  // B2..B8 keep their original coordinates for existing report consumers.
  summary.addRows([
    { label: local("수정 전", "Before"), value: result.beforeName },
    { label: local("수정 후", "After"), value: result.afterName },
    { label: local("추가", "Added"), value: result.summary.added },
    { label: local("삭제", "Deleted"), value: result.summary.deleted },
    { label: local("내용 변경", "Content changed"), value: result.summary.changed },
    { label: local("서식 변경", "Formatting changed"), value: result.summary.format },
    { label: local("이동", "Moved"), value: result.summary.moved ?? 0 },
  ]);
  styleHeader(summary.getRow(1), "D3D3D3", "FF1D1D1F");

  const generated: string[] = [];
  for (const plan of plans.values()) {
    if (plan.beforeName) generated.push(plan.beforeName);
    if (plan.afterName) generated.push(plan.afterName);
  }
  const omitted = (result.tables ?? [])
    .filter((table) => !plans.has(table.index))
    .map((table) => local(`표 ${table.index + 1}`, `Table ${table.index + 1}`));
  const empty = local("없음", "None");

  setSummaryRow(summary, 9, local("표시 규칙", "Display rules"), "");
  setSummaryRow(summary, 10, local("삭제", "Deleted"), {
    richText: [{ text: local("파란 취소선", "Blue strikethrough"), font: DELETE_FONT }],
  });
  setSummaryRow(summary, 11, local("추가", "Added"), {
    richText: [{ text: local("빨간 굵은 글자", "Bold red"), font: ADD_FONT }],
  });
  setSummaryRow(summary, 12, local("바뀐 칸(수정 전)", "Changed cell (before)"), local("옅은 파랑 배경", "Light blue background"), BEFORE_CHANGED_FILL);
  setSummaryRow(summary, 13, local("바뀐 칸(수정 후)", "Changed cell (after)"), local("옅은 빨강 배경", "Light red background"), AFTER_CHANGED_FILL);
  setSummaryRow(summary, 14, local("표 시트 범위", "Table sheet scope"), scope === "all"
    ? local("전체 표", "All tables")
    : local("바뀐 칸 있는 표만", "Tables with changed cells only"));
  setSummaryRow(summary, 15, local("생성된 표 시트", "Generated table sheets"), generated.join(", ") || empty);
  setSummaryRow(summary, 16, local("바뀌지 않은 표", "Unchanged tables"), omitted.join(", ") || empty);
  summary.getColumn(1).font = { bold: true };
  return summary;
}

function cellLink(sheetName: string | undefined, row: number | null | undefined, column: number | null | undefined): ExcelJS.CellValue {
  if (!sheetName || row == null || column == null) return "—";
  const ref = `${colName(column + 1)}${TABLE_TOP_ROW + row}`;
  return { text: `${ref} ↗`, hyperlink: `#'${escapeSheetName(sheetName)}'!${ref}` };
}

function buildChangesSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  result: WordCompareResult,
  local: Localizer,
  plans: Map<number, TableSheetPlan>,
) {
  const changes = workbook.addWorksheet(name);
  changes.columns = [
    { header: "#", width: 5 },
    { header: local("구분", "Section"), width: 12 },
    { header: local("위치", "Location"), width: 22 },
    { header: local("열 이름", "Column"), width: 18 },
    { header: local("쪽", "Page"), width: 7 },
    { header: local("수정 전", "Before"), width: 44 },
    { header: local("수정 후", "After"), width: 44 },
    { header: local("종류", "Type"), width: 12 },
    { header: local("수정 전 칸", "Before cell"), width: 12 },
    { header: local("수정 후 칸", "After cell"), width: 12 },
  ];

  result.changes.forEach((change, index) => {
    const plan = change.section === "table" ? plans.get(change.tableIndex ?? -1) : undefined;
    const row = changes.addRow([
      index + 1,
      sectionLabel(change.section, local),
      change.location,
      change.columnHeader || (change.section === "table" ? "" : sectionLabel(change.section, local)),
      change.pageNumber ? local(`${change.pageNumber}쪽`, `p.${change.pageNumber}`) : "",
      change.before === "" ? "" : wordDiffRichText(change, "before"),
      change.after === "" ? "" : wordDiffRichText(change, "after"),
      `${changeKindLabel(change.kind, local)}${change.moved && change.kind !== "moved" ? ` · ${local("이동", "Moved")}` : ""}`,
      cellLink(plan?.beforeName, change.beforeRow, change.beforeCol),
      cellLink(plan?.afterName, change.afterRow, change.afterCol),
    ]);
    row.alignment = { vertical: "top", wrapText: true };
    row.eachCell({ includeEmpty: true }, (cell) => { cell.border = CHANGE_BORDER; });
    if (typeof row.getCell(9).value === "object") row.getCell(9).font = HYPERLINK_FONT;
    if (typeof row.getCell(10).value === "object") row.getCell(10).font = HYPERLINK_FONT;
    const kind = row.getCell(8);
    if (change.kind === "added") kind.font = { color: { argb: "FFDC2626" }, bold: true };
    else if (change.kind === "deleted") kind.font = { color: { argb: "FF1D4ED8" }, bold: true };
    else if (change.kind === "format") kind.font = { color: { argb: FORMAT_FONT_COLOR }, bold: true };
    else if (change.moved && change.kind !== "moved") kind.font = { color: { argb: "FF0F8B8D" }, bold: true };
  });

  styleHeader(changes.getRow(1), "E7ECF3", "FF1D1D1F");
  changes.getRow(1).alignment = { vertical: "middle", horizontal: "center" };
  changes.views = [{ state: "frozen", ySplit: 1 }];
  changes.autoFilter = "A1:J1";
}

function gridColumns(table: WordTableComparison, side: "before" | "after") {
  return Math.max(1, ...table[side].map((row) => row.length), 0);
}

function excelColumnWidth(layout: WordTableLayout | undefined, index: number) {
  const width = layout?.colWidths[index];
  if (!layout || layout.unit === "none" || width === undefined) return 18;
  const pixelsPerUnit = layout.unit === "hwpunit" ? 96 / 7200 : 96 / 1440;
  const pixels = width * pixelsPerUnit;
  return Math.min(120, Math.max(2.5, Number(((pixels - 5) / 7).toFixed(2))));
}

function isOccupied(occupied: Set<string>, row: number, column: number, rowSpan: number, colSpan: number) {
  for (let r = row; r < row + rowSpan; r += 1) {
    for (let c = column; c < column + colSpan; c += 1) {
      if (occupied.has(`${r}:${c}`)) return true;
    }
  }
  return false;
}

function markOccupied(occupied: Set<string>, row: number, column: number, rowSpan: number, colSpan: number) {
  for (let r = row; r < row + rowSpan; r += 1) {
    for (let c = column; c < column + colSpan; c += 1) occupied.add(`${r}:${c}`);
  }
}

function buildWordTableSheets(
  workbook: ExcelJS.Workbook,
  result: WordCompareResult,
  local: Localizer,
  plans: Map<number, TableSheetPlan>,
  changesName: string,
) {
  for (const plan of plans.values()) {
    if (plan.beforeName) buildTableSheet(workbook, result, local, plan.table, "before", plan.beforeName, changesName);
    if (plan.afterName) buildTableSheet(workbook, result, local, plan.table, "after", plan.afterName, changesName);
  }
}

function buildTableSheet(
  workbook: ExcelJS.Workbook,
  result: WordCompareResult,
  local: Localizer,
  table: WordTableComparison,
  side: "before" | "after",
  sheetName: string,
  changesName: string,
) {
  const sheet = workbook.addWorksheet(sheetName);
  const layout = side === "before" ? table.layout?.before : table.layout?.after;
  const grid = table[side];
  const columns = gridColumns(table, side);
  const columnCount = Math.max(1, columns, layout?.colWidths.length ?? 0);
  const headerRows = layout?.headerRows ?? 0;
  const fileName = side === "before" ? result.beforeName : result.afterName;
  const sideLabel = side === "before" ? local("수정 전", "Before") : local("수정 후", "After");
  const title = local(
    `표 ${table.index + 1} · ${sideLabel} · ${fileName} · ${grid.length}행 ${columns}열`,
    `Table ${table.index + 1} · ${sideLabel} · ${fileName} · ${grid.length} rows × ${columns} columns`,
  );
  const backLink = { text: local("↩ 변경 내용", "↩ Changes"), hyperlink: `#'${escapeSheetName(changesName)}'!A1` };

  for (let column = 1; column <= columnCount; column += 1) sheet.getColumn(column).width = excelColumnWidth(layout, column - 1);

  if (columnCount > 3) {
    sheet.mergeCells(1, 1, 1, Math.max(1, columnCount - 3));
    sheet.getCell(1, 1).value = title;
    sheet.mergeCells(1, columnCount - 2, 1, columnCount);
    const back = sheet.getCell(1, columnCount - 2);
    back.value = backLink;
    back.font = HYPERLINK_FONT;
    back.alignment = { horizontal: "right", vertical: "middle" };
    sheet.getRow(2).height = 6;
  } else {
    sheet.getCell(1, 1).value = title;
    const back = sheet.getCell(2, 1);
    back.value = backLink;
    back.font = HYPERLINK_FONT;
    sheet.getRow(2).height = 18;
  }
  sheet.getRow(1).height = 22;
  sheet.getCell(1, 1).font = { bold: true, size: 12, color: { argb: side === "before" ? "FF1E40AF" : "FFB91C1C" } };

  const kinds = side === "before" ? table.beforeKinds : table.afterKinds;
  const fallbackKind: WordViewKind = side === "before" ? "deleted" : "added";
  const changeByLocation = new Map(
    result.changes
      .filter((change) => change.section === "table" && change.tableIndex === table.index && change.kind !== "format")
      .map((change) => [side === "before" ? change.beforeLocation : change.afterLocation, change])
      .filter((entry): entry is [string, WordCompareResult["changes"][number]] => Boolean(entry[0])),
  );
  const occupied = new Set<string>();

  const writeCell = (row: number, column: number, rowSpan: number, colSpan: number, cellLayout?: WordTableLayout["cells"][number]) => {
    const targetRow = TABLE_TOP_ROW + row;
    const targetColumn = column + 1;
    if ((rowSpan > 1 || colSpan > 1) && !isOccupied(occupied, targetRow, targetColumn, rowSpan, colSpan)) {
      sheet.mergeCells(targetRow, targetColumn, targetRow + rowSpan - 1, targetColumn + colSpan - 1);
      markOccupied(occupied, targetRow, targetColumn, rowSpan, colSpan);
    }
    const source: WordTableCell | undefined = grid[row]?.[column];
    const kind: WordViewKind = kinds[row]?.[column] ?? fallbackKind;
    const cell = sheet.getCell(targetRow, targetColumn);

    if (kind === "changed" || kind === "deleted" || kind === "added") {
      const change = source ? changeByLocation.get(source.location) : undefined;
      const segments = source?.segments?.length ? source.segments : change?.segments ?? [];
      cell.value = diffSegmentsRichText(segments, source?.text ?? "", side);
    } else {
      cell.value = source?.text ?? "";
    }

    let fill: string | undefined;
    if (kind === "changed" || kind === "deleted" || kind === "added") {
      fill = side === "before" ? BEFORE_CHANGED_FILL : AFTER_CHANGED_FILL;
    } else if (kind === "format") {
      fill = FORMAT_FILL;
      cell.font = { color: { argb: FORMAT_FONT_COLOR } };
    } else if (typeof cellLayout?.fill === "string" && /^#[0-9a-f]{6}$/i.test(cellLayout.fill)) {
      fill = `FF${cellLayout.fill.slice(1).toUpperCase()}`;
    } else if (row < headerRows) {
      fill = DEFAULT_HEADER_FILL;
    }
    if (fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };

    const isHeader = row < headerRows;
    const numeric = /^[+\-]?[\d,.]+$/.test(source?.text ?? "");
    cell.alignment = { vertical: "middle", wrapText: true, horizontal: isHeader ? "center" : numeric ? "right" : "left" };
    if (isHeader) {
      cell.font = { ...(cell.font ?? {}), bold: true };
      const value = cell.value;
      if (value && typeof value === "object" && "richText" in value) {
        cell.value = { richText: value.richText.map((run) => ({ ...run, font: { ...(run.font ?? {}), bold: true } })) };
      }
    }

    for (let r = targetRow; r < targetRow + rowSpan; r += 1) {
      for (let c = targetColumn; c < targetColumn + colSpan; c += 1) sheet.getCell(r, c).border = TABLE_BORDER;
    }
  };

  if (layout?.cells?.length) {
    for (const cellLayout of layout.cells) {
      writeCell(cellLayout.row, cellLayout.col, cellLayout.rowSpan, cellLayout.colSpan, cellLayout);
    }
  } else {
    for (let row = 0; row < grid.length; row += 1) {
      for (let column = 0; column < columns; column += 1) writeCell(row, column, 1, 1);
    }
  }

  layout?.rowHeightsPx?.forEach((height, index) => {
    if (height > 0) sheet.getRow(TABLE_TOP_ROW + index).height = Math.max(15, Number((height * 0.75).toFixed(1)));
  });
  sheet.views = [{ state: "frozen", ySplit: TABLE_TOP_ROW - 1 + headerRows, zoomScale: 100 }];
  sheet.pageSetup = {
    orientation: "landscape",
    paperSize: 9,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    ...(headerRows > 0 ? { printTitlesRow: `${TABLE_TOP_ROW}:${TABLE_TOP_ROW + headerRows - 1}` } : {}),
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
  };
}

function wordDiffRichText(change: WordCompareResult["changes"][number], side: "before" | "after"): ExcelJS.CellValue {
  const fallbackText = side === "before" ? change.before : change.after;
  return diffSegmentsRichText(change.segments, fallbackText, side);
}

function diffSegmentsRichText(segments: WordDiffSegment[], fallbackText: string, side: "before" | "after"): ExcelJS.CellValue {
  const allowedType = side === "before" ? "deleted" : "added";
  const visible = segments.filter((segment) => segment.type === "equal" || segment.type === allowedType);
  const runs = visible.length ? visible : fallbackText === "" ? [] : [{ type: allowedType, text: fallbackText }];
  if (!runs.length) return "";
  return {
    richText: runs.map((segment) => {
      if (segment.type === "deleted") return { text: segment.text, font: DELETE_FONT };
      if (segment.type === "added") return { text: segment.text, font: ADD_FONT };
      return { text: segment.text };
    }),
  };
}

function styleHeader(row: ExcelJS.Row, color: string, fontColor = "FFFFFFFF") {
  row.font = { bold: true, color: { argb: fontColor } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${color.toUpperCase()}` } };
  row.alignment = { vertical: "middle" };
  row.height = 24;
}

function sectionLabel(section: string, local: Localizer) {
  if (section === "body") return local("본문", "Body");
  if (section === "table") return local("표", "Table");
  if (section === "headerFooter") return local("머리말·꼬리말", "Header/Footer");
  if (section === "comment") return local("메모", "Comment");
  return local("각주·미주", "Footnote/Endnote");
}

function changeKindLabel(kind: string, local: Localizer) {
  return kind === "added" ? local("추가", "Added") : kind === "deleted" ? local("삭제", "Deleted") : kind === "format" ? local("서식 변경", "Formatting changed") : kind === "moved" ? local("이동", "Moved") : local("내용 변경", "Content changed");
}
