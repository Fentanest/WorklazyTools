import { Buffer } from "buffer";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import officeCrypto from "officecrypto-tool";
import * as XLSX from "xlsx";

import { readCsvWorkbook } from "./csvImport.ts";
import { parseThemePalette, type ExcelThemePalette } from "./excelThemeColors.ts";
import type { ExcelInputPayload, ExcelRetentionOptions, SheetNameRule } from "./types.ts";

export interface SheetBounds {
  rows: number;
  columns: number;
}

export interface SheetPlan {
  fileIndex: number;
  source: ExcelJS.Worksheet;
  target: ExcelJS.Worksheet;
  rowOffset: number;
  columnOffset: number;
  bounds: SheetBounds;
  skipRows: number;
  retention: ExcelRetentionOptions;
  themePalette?: ExcelThemePalette;
  styleCache: WeakMap<object, Partial<ExcelJS.Style>>;
  sourceFileName?: string;
  sourceSheetName?: string;
}

export async function readCsv(fileName: string, data: Uint8Array, encoding: ExcelInputPayload["csvEncoding"] = "auto") {
  const sheetName = createSafeUniqueName(stripExtension(fileName) || "CSV", new Set());
  return readCsvWorkbook(decodeCsv(data, encoding), sheetName);
}

export function readConvertedWorkbook(data: Uint8Array) {
  const source = XLSX.read(data, {
    type: "array",
    cellDates: true,
    cellFormula: true,
    cellNF: true,
    cellStyles: true,
  });
  return convertSheetJsWorkbook(source);
}

export function readSpreadsheetMlWorkbook(data: Uint8Array) {
  const raw = expandSpreadsheetMlCdata(new TextDecoder("utf-8").decode(data));
  const source = XLSX.read(raw, {
    type: "string",
    cellDates: true,
    cellFormula: true,
    cellNF: true,
    cellStyles: true,
  });
  return convertSheetJsWorkbook(source);
}

export function convertSheetJsWorkbook(source: XLSX.WorkBook) {
  const workbook = new ExcelJS.Workbook();
  const usedNames = new Set<string>();

  source.SheetNames.forEach((name) => {
    const sourceSheet = source.Sheets[name];
    const worksheet = workbook.addWorksheet(createSafeUniqueName(name, usedNames));
    if (!sourceSheet["!ref"]) return;

    const range = XLSX.utils.decode_range(sourceSheet["!ref"]);
    for (let row = range.s.r; row <= range.e.r; row += 1) {
      for (let column = range.s.c; column <= range.e.c; column += 1) {
        const sourceCell = sourceSheet[XLSX.utils.encode_cell({ r: row, c: column })];
        if (!sourceCell) continue;
        const targetCell = worksheet.getCell(row + 1, column + 1);

        targetCell.value = sourceCell.f
          ? { formula: sourceCell.f, result: normalizeSheetJsValue(sourceCell.v) } as ExcelJS.CellFormulaValue
          : normalizeSheetJsValue(sourceCell.v) as ExcelJS.CellValue;
        if (sourceCell.z) targetCell.numFmt = sourceCell.z;
      }
    }

    const merges = sourceSheet["!merges"] || [];
    merges.forEach((merge) => worksheet.mergeCells(merge.s.r + 1, merge.s.c + 1, merge.e.r + 1, merge.e.c + 1));

    const columns = sourceSheet["!cols"] || [];
    columns.forEach((column, index) => {
      if (column?.wch) worksheet.getColumn(index + 1).width = column.wch;
      if (column?.hidden) worksheet.getColumn(index + 1).hidden = true;
    });
    const rows = sourceSheet["!rows"] || [];
    rows.forEach((row, index) => {
      if (row?.hpt) worksheet.getRow(index + 1).height = row.hpt;
      if (row?.hidden) worksheet.getRow(index + 1).hidden = true;
    });
  });

  return workbook;
}

export function expandSpreadsheetMlCdata(raw: string) {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_section, content: string) => content
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;"));
}

export function normalizeSheetJsValue(value: unknown) {
  if (value === undefined || value === null) return null;
  if (value instanceof Date || ["string", "number", "boolean"].includes(typeof value)) return value;
  return String(value);
}

export function getSheetBounds(sheet: ExcelJS.Worksheet, trim: boolean, retainFormatting = true): SheetBounds {
  if (!trim && retainFormatting) return { rows: sheet.rowCount, columns: sheet.columnCount };
  let rows = 0;
  let columns = 0;

  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
      if ((cell.value !== null && cell.value !== "") || hasCellMetadata(cell)) {
        rows = Math.max(rows, rowNumber);
        columns = Math.max(columns, columnNumber);
      }
    });
  });

  for (const mergeRange of retainFormatting ? sheet.model.merges || [] : []) {
    const merge = XLSX.utils.decode_range(mergeRange);
    rows = Math.max(rows, merge.e.r + 1);
    columns = Math.max(columns, merge.e.c + 1);
  }
  return { rows, columns };
}

export function isSheetTrimValueEmpty(value: ExcelJS.CellValue) {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

export function decodeCsv(data: Uint8Array, encoding: ExcelInputPayload["csvEncoding"]) {
  if (encoding && encoding !== "auto") return new TextDecoder(encoding, { fatal: true }).decode(data);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data); }
  catch { return new TextDecoder("euc-kr", { fatal: true }).decode(data); }
}

export async function readThemePalette(data: Uint8Array) {
  try {
    const archive = await JSZip.loadAsync(data);
    const theme = archive.file("xl/theme/theme1.xml");
    return theme ? parseThemePalette(await theme.async("string")) : undefined;
  } catch {
    return undefined;
  }
}

export function buildSheetTrimBlocks(indexes: number[], threshold: number): Array<[number, number]> {
  if (!indexes.length) return [];
  const blocks: Array<[number, number]> = [];
  let start = indexes[0];
  let previous = indexes[0];

  for (let index = 1; index < indexes.length; index += 1) {
    const current = indexes[index];
    if (current !== previous + 1) {
      const count = previous - start + 1;
      if (count >= threshold) blocks.push([start, count]);
      start = current;
    }
    previous = current;
  }

  const count = previous - start + 1;
  if (count >= threshold) blocks.push([start, count]);
  return blocks;
}

export function hasCellStyle(cell: ExcelJS.Cell) {
  return Boolean(cell.style && Object.keys(cell.style).length);
}

export function hasCellMetadata(cell: ExcelJS.Cell) {
  return Boolean(cell.note || (cell.dataValidation && Object.keys(cell.dataValidation).length) || cell.protection);
}

export function parsedSheetOptions(source: ExcelJS.Worksheet, retention: ExcelRetentionOptions) {
  if (!retention.formatting) return undefined;
  return {
    properties: cloneData(source.properties),
    pageSetup: cloneData(source.pageSetup),
    views: cloneData(source.views),
  };
}

export function cloneCellValue(value: ExcelJS.CellValue | undefined): ExcelJS.CellValue {
  if (value === undefined || value === null) return null;
  return cloneData(value);
}

export function cloneData<T>(value: T): T {
  return structuredClone(value);
}

export function isEncryptedFile(fileName: string, data: Uint8Array) {
  const extension = getExtension(fileName);
  if (extension === "csv") return false;
  const isCompoundFile = data.length >= 8
    && data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0
    && data[4] === 0xa1 && data[5] === 0xb1 && data[6] === 0x1a && data[7] === 0xe1;
  if (["xlsx", "xlsb", "xlsm"].includes(extension)) return isCompoundFile;
  if (extension === "xls" && isCompoundFile) {
    try { return officeCrypto.isEncrypted(Buffer.from(data)); }
    catch { return false; }
  }
  return false;
}

export function createSheetName(fileName: string, sheetName: string, rule: SheetNameRule, used: Set<string>) {
  const baseFileName = stripExtension(fileName);
  const candidate = rule === "file-sheet"
    ? `${baseFileName}_${sheetName}`
    : rule === "sheet-file"
      ? `${sheetName}_${baseFileName}`
      : sheetName;
  return createSafeUniqueName(candidate, used);
}

export function createSafeUniqueName(candidate: string, used: Set<string>) {
  let sanitized = candidate.replace(/[\\/*?:[\]]/g, "_").replace(/^'+|'+$/g, "").trim() || "Sheet";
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

export function quoteSheetName(name: string) {
  return `'${name.replace(/'/g, "''")}'`;
}

export function columnLettersToNumber(letters: string) {
  return letters.split("").reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0);
}

export function columnNumberToLetters(column: number) {
  let value = column;
  let result = "";
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

export function planKey(fileIndex: number, sheetName: string) {
  return `${fileIndex}:${sheetName}`;
}

export function getExtension(fileName: string) {
  return fileName.split(".").pop()?.toLowerCase() || "";
}

export function stripExtension(fileName: string) {
  return fileName.replace(/\.[^.]+$/, "");
}

export function toArrayBuffer(value: Uint8Array | ArrayBuffer) {
  if (value instanceof ArrayBuffer) return value;
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy.buffer;
}
