import { Buffer } from "buffer";
import ExcelJS from "exceljs";
import Papa from "papaparse";

import {
  appendXlsxReportSheets,
  sanitizeXlsxText,
  uniqueWorksheetName,
  writeUntrustedText,
  writeXlsxWorkbook,
  type XlsxReportSheet,
} from "../../utils/xlsxReport.ts";
import type { SpreadsheetScalar } from "../spreadsheet-core/inputAdapter.ts";
import type { CleanerCell, CleanerSheetModel, ExcelCleanerEngineResult, ExcelCleanerOutput, ExcelCleanerPipeline } from "./types.ts";

export interface ExcelCleanerOutputContext {
  fileName: string;
  language: "ko" | "en";
  pipeline: ExcelCleanerPipeline;
  csvSafeMode: boolean;
  confirmFormulaDowngrade: boolean;
}

const CSV_RISK = /^[=+\-@\t\r\n ]/u;
const FORMULA_ERRORS = new Set<ExcelJS.CellErrorValue["error"]>(["#N/A", "#REF!", "#NAME?", "#DIV/0!", "#NULL!", "#VALUE!", "#NUM!"]);

export async function buildExcelCleanerOutputs(result: ExcelCleanerEngineResult, context: ExcelCleanerOutputContext, output: "xlsx" | "csv" | "both") {
  const outputs: ExcelCleanerOutput[] = [];
  if (output === "xlsx" || output === "both") outputs.push(await buildXlsx(result, context));
  if (output === "csv" || output === "both") {
    result.sheets.forEach((sheet) => outputs.push(buildCsv(sheet, context)));
  }
  return outputs;
}

async function buildXlsx(result: ExcelCleanerEngineResult, context: ExcelCleanerOutputContext): Promise<ExcelCleanerOutput> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Worklazy Tools";
  workbook.created = new Date();
  workbook.modified = new Date();
  result.sheets.forEach((model) => writeCleanedSheet(workbook, model, context.confirmFormulaDowngrade));
  appendXlsxReportSheets(workbook, reportSheets(result, context));
  const buffer = transferable(await writeXlsxWorkbook(workbook));
  return { kind: "xlsx", suggestedName: `${fileStem(context.fileName)}-cleaned.xlsx`, byteLength: buffer.byteLength, buffer };
}

function writeCleanedSheet(workbook: ExcelJS.Workbook, model: CleanerSheetModel, confirmFormulaDowngrade: boolean) {
  const sheet = workbook.addWorksheet(uniqueWorksheetName(workbook, model.name, "Sheet"));
  const header = sheet.getRow(model.headerRow);
  model.columns.forEach((column, index) => writeUntrustedText(header.getCell(index + 1), column.name));
  header.font = { bold: true };
  model.rows.forEach((row, rowIndex) => model.columns.forEach((column, columnIndex) => {
    const source = row.cells[column.id];
    if (!source) return;
    const target = sheet.getCell(model.headerRow + rowIndex + 1, columnIndex + 1);
    writeCleanedCell(target, source, confirmFormulaDowngrade);
  }));
  model.merges.forEach((range) => { try { sheet.mergeCells(range); } catch { /* Preflight keeps unsupported merge topology out of structural runs. */ } });
  sheet.views = [{ state: "frozen", ySplit: model.headerRow }];
  model.columns.forEach((_column, index) => { sheet.getColumn(index + 1).width = 16; });
}

function writeCleanedCell(target: ExcelJS.Cell, source: CleanerCell, confirmFormulaDowngrade: boolean) {
  if (source.formula && !source.formulaDegraded) {
    target.value = { formula: sanitizeXlsxText(source.formula), result: formulaResult(source) };
  } else if (source.formula) {
    // The existing consent toggle affects only formulas actually downgraded.
    // With consent, write displayed error text; otherwise preserve its type.
    target.value = (!confirmFormulaDowngrade ? formulaErrorValue(source) : undefined) ?? excelValue(source.cachedValue);
  } else if (!source.formula && source.type === "error" && typeof source.value === "string") {
    target.value = { error: sanitizeXlsxText(source.value) as ExcelJS.CellErrorValue["error"] };
  } else target.value = excelValue(source.value);
  if (source.style) {
    const style = structuredClone(source.style) as Partial<ExcelJS.Style>;
    if (typeof style.numFmt === "string") style.numFmt = sanitizeXlsxText(style.numFmt);
    target.style = style;
  }
  if (source.numberFormat) target.numFmt = sanitizeXlsxText(source.numberFormat);
}

function buildCsv(sheet: CleanerSheetModel, context: ExcelCleanerOutputContext): ExcelCleanerOutput {
  let csvRiskCount = 0;
  const protect = (value: unknown) => {
    const text = scalarText(value);
    if (!CSV_RISK.test(text)) return text;
    csvRiskCount += 1;
    return context.csvSafeMode ? `'${text}` : text;
  };
  const rows = [sheet.columns.map((column) => protect(column.name)), ...sheet.rows.map((row) => sheet.columns.map((column) => protect(decisionValue(row.cells[column.id]))))];
  const bytes = new TextEncoder().encode(`\ufeff${Papa.unparse(rows, { newline: "\r\n" })}`);
  const buffer = bytes.slice().buffer;
  return { kind: "csv", sheetName: sheet.name, suggestedName: `${fileStem(context.fileName)}-${sheet.name}.csv`, byteLength: buffer.byteLength, buffer, csvRiskCount };
}

function reportSheets(result: ExcelCleanerEngineResult, context: ExcelCleanerOutputContext): XlsxReportSheet[] {
  const ko = context.language === "ko";
  const summaryRows = Object.entries(result.summary).map(([key, value]) => [key, value]);
  const ruleRows = result.ruleStats.map((stats, index) => [index + 1, stats.ruleId, stats.type, JSON.stringify(context.pipeline.rules[index]), stats.changedCells, stats.deletedRows, stats.deletedColumns, stats.duplicates, stats.conversionFailures, stats.excludedRows, stats.recoveredZeros ?? 0]);
  ruleRows.unshift([0, "settings", "csv-mode", context.csvSafeMode ? "apostrophe-prefix" : "original-with-warning", 0, 0, 0, 0, 0, 0, 0]);
  const issues = (values: typeof result.errors, truncated: number) => {
    const rows: unknown[][] = values.map((item) => [item.sheet, item.ruleId, item.ruleType, item.sourceRow ?? "", item.address ?? "", item.reason, item.values]);
    if (truncated) rows.push(["", "", "", "", "", ko ? `${truncated}개 행은 상한을 넘어 생략되었습니다.` : `${truncated} rows were omitted after the report limit.`, ""]);
    return rows;
  };
  return [
    { name: ko ? "변경 요약" : "Change Summary", headers: [ko ? "항목" : "Metric", ko ? "값" : "Value"], rows: summaryRows },
    { name: ko ? "처리 규칙" : "Processing Rules", headers: ["#", ko ? "규칙 ID" : "Rule ID", ko ? "종류" : "Type", ko ? "설정" : "Settings", ko ? "변경 셀" : "Changed Cells", ko ? "삭제 행" : "Deleted Rows", ko ? "삭제 열" : "Deleted Columns", ko ? "중복" : "Duplicates", ko ? "변환 실패" : "Conversion Failures", ko ? "제외 행" : "Excluded Rows", ko ? "0 복원" : "Zeros Restored"], rows: ruleRows },
    { name: ko ? "오류 행" : "Error Rows", headers: [ko ? "시트" : "Sheet", "Rule ID", ko ? "규칙" : "Rule", ko ? "원본 행" : "Source Row", ko ? "위치" : "Address", ko ? "사유" : "Reason", ko ? "값" : "Values"], rows: issues(result.errors, result.summary.errorRowsTruncated) },
    { name: ko ? "제외 행" : "Excluded Rows", headers: [ko ? "시트" : "Sheet", "Rule ID", ko ? "규칙" : "Rule", ko ? "원본 행" : "Source Row", ko ? "위치" : "Address", ko ? "사유" : "Reason", ko ? "규칙 직전 원문" : "Values Before Rule"], rows: issues(result.excluded, result.summary.excludedRowsTruncated) },
  ];
}

export function hasCsvInjectionRisk(value: unknown) { return CSV_RISK.test(scalarText(value)); }
export function protectCsvValue(value: unknown) { const text = scalarText(value); return CSV_RISK.test(text) ? `'${text}` : text; }
function decisionValue(value: CleanerCell | undefined) { return value?.formula ? value.cachedValue : value?.value; }
function scalarText(value: unknown) { return value instanceof Date ? value.toISOString() : value === null || value === undefined ? "" : String(value); }
function excelValue(value: SpreadsheetScalar | undefined): ExcelJS.CellValue { return typeof value === "string" ? sanitizeXlsxText(value) : value ?? null; }
function formulaResult(source: CleanerCell): ExcelJS.CellFormulaValue["result"] {
  const value = source.cachedValue;
  return formulaErrorValue(source) ?? (typeof value === "string" ? sanitizeXlsxText(value) : value ?? "");
}
function formulaErrorValue(source: CleanerCell): ExcelJS.CellErrorValue | undefined {
  const value = source.cachedValue;
  // Match the adapter's cache type, not error-looking text. ExcelJS's typed
  // error contract covers these seven codes; other caches keep scalar output.
  if (source.type === "error" && typeof value === "string" && FORMULA_ERRORS.has(value as ExcelJS.CellErrorValue["error"])) {
    return { error: value as ExcelJS.CellErrorValue["error"] };
  }
  return undefined;
}
function fileStem(value: string) { return value.replace(/\.[^.]+$/u, ""); }
function transferable(value: ExcelJS.Buffer) {
  if (value instanceof ArrayBuffer) return value;
  const bytes = new Uint8Array(value as Buffer);
  return bytes.slice().buffer;
}
