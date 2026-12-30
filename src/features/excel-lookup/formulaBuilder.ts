import { columnIndexToLetter } from "../../components/spreadsheet/types.ts";

export interface GeneratedFormulaItem {
  kind: "xlookup" | "indexMatch" | "vlookup";
  supported: boolean;
  formula: string | null;
  unsupportedReason?: "left-of-key" | "composite-key";
  requiresDynamicArrayNote: boolean;
}

export interface LookupFormulaBundle {
  items: GeneratedFormulaItem[];
  isCompositeKey: boolean;
  notices: readonly ["normalizationNotReflected", "duplicateAlwaysFirst"];
}

const SIMPLE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const CELL_ADDRESS_SHAPE = /^[A-Za-z]{1,3}\d+$/u;

/** Quote a sheet name for Excel references when it is not a plain identifier. */
export function escapeExcelSheetName(sheetName: string): string {
  const escaped = sheetName.replace(/'/gu, "''");
  if (SIMPLE_IDENTIFIER.test(sheetName) && !CELL_ADDRESS_SHAPE.test(sheetName)) return escaped;
  return `'${escaped}'`;
}

function columnRange(columnIndex: number, startRow: number, endRow: number): string {
  const letter = columnIndexToLetter(columnIndex);
  return `$${letter}$${startRow}:$${letter}$${endRow}`;
}

function crossColumnRange(startColumn: number, endColumn: number, startRow: number, endRow: number): string {
  const startLetter = columnIndexToLetter(startColumn);
  const endLetter = columnIndexToLetter(endColumn);
  return `$${startLetter}$${startRow}:$${endLetter}$${endRow}`;
}

/** Build XLOOKUP, INDEX/MATCH, and VLOOKUP examples for the current lookup column selection. */
export function buildLookupFormulas(params: {
  referenceSheetName: string;
  referenceKeyColumns: readonly number[];
  targetKeyColumns: readonly number[];
  returnColumn: number;
  referenceDataStartRow: number;
  referenceDataEndRow: number;
  targetDataStartRow: number;
}): LookupFormulaBundle {
  const sheet = escapeExcelSheetName(params.referenceSheetName);
  const isCompositeKey = params.referenceKeyColumns.length > 1;
  const referenceDataStartRow = params.referenceDataStartRow;
  const referenceDataEndRow = params.referenceDataEndRow;
  const returnRange = `${sheet}!${columnRange(params.returnColumn, referenceDataStartRow, referenceDataEndRow)}`;

  const targetKeyCell = (columnIndex: number): string => `${columnIndexToLetter(columnIndex)}${params.targetDataStartRow}`;
  const targetKeyExpression = params.targetKeyColumns
    .map((columnIndex) => targetKeyCell(columnIndex))
    .join('&"|"&');
  const referenceKeyExpression = params.referenceKeyColumns
    .map((columnIndex) => `${sheet}!${columnRange(columnIndex, referenceDataStartRow, referenceDataEndRow)}`)
    .join('&"|"&');

  const xlookupFormula = `=XLOOKUP(${targetKeyExpression},${referenceKeyExpression},${returnRange},"")`;
  const indexMatchFormula = `=INDEX(${returnRange},MATCH(${targetKeyExpression},${referenceKeyExpression},0))`;

  const items: GeneratedFormulaItem[] = [];

  if (!isCompositeKey) {
    items.push({
      kind: "xlookup",
      supported: true,
      formula: xlookupFormula,
      requiresDynamicArrayNote: false,
    });
    items.push({
      kind: "indexMatch",
      supported: true,
      formula: indexMatchFormula,
      requiresDynamicArrayNote: false,
    });
    const keyColumn = params.referenceKeyColumns[0] ?? 0;
    if (params.returnColumn <= keyColumn) {
      items.push({
        kind: "vlookup",
        supported: false,
        formula: null,
        unsupportedReason: "left-of-key",
        requiresDynamicArrayNote: false,
      });
    } else {
      const keyCell = targetKeyCell(params.targetKeyColumns[0] ?? keyColumn);
      const range = crossColumnRange(keyColumn, params.returnColumn, referenceDataStartRow, referenceDataEndRow);
      const columnIndex = params.returnColumn - keyColumn + 1;
      items.push({
        kind: "vlookup",
        supported: true,
        formula: `=VLOOKUP(${keyCell},${sheet}!${range},${columnIndex},FALSE)`,
        requiresDynamicArrayNote: false,
      });
    }
  } else {
    items.push({
      kind: "xlookup",
      supported: true,
      formula: xlookupFormula,
      requiresDynamicArrayNote: true,
    });
    items.push({
      kind: "indexMatch",
      supported: true,
      formula: indexMatchFormula,
      requiresDynamicArrayNote: true,
    });
    items.push({
      kind: "vlookup",
      supported: false,
      formula: null,
      unsupportedReason: "composite-key",
      requiresDynamicArrayNote: false,
    });
  }

  return {
    items,
    isCompositeKey,
    notices: ["normalizationNotReflected", "duplicateAlwaysFirst"],
  };
}
