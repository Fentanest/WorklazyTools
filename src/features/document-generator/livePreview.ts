import type { SpreadsheetCellData } from '../spreadsheet-core/inputAdapter.ts';
import { GeneratorError } from './errors.ts';
import { cellDisplayValue, mapGeneratorRows } from './mapping.ts';
import { assignGeneratorNames, nameVariables, type GeneratorNameExtension } from './names.ts';
import type { GeneratorErrorCode, GeneratorFormatOptions, GeneratorSelection, GeneratorSource } from './types.ts';

export interface LivePreviewDraft {
  sheetName: string;
  headerRow: number;
  variableColumns: Record<string, number>;
  formatOptions?: GeneratorFormatOptions;
}

export interface LivePreviewSelection {
  source: GeneratorSource;
  draft: LivePreviewDraft;
}

export type LivePreviewWarning = 'empty' | 'error';

export interface LivePreviewCell {
  value: string;
  warning?: LivePreviewWarning;
}

export interface LivePreviewRow {
  id: string;
  sourceFile: string;
  row: number;
  fileName?: string;
  error?: GeneratorErrorCode;
  cells: Record<string, LivePreviewCell>;
}

export interface LivePreviewResult {
  variables: string[];
  rows: LivePreviewRow[];
  totalRows: number;
  error?: GeneratorErrorCode;
  missing?: string[];
}

export function previewVariables(templateVariables: readonly string[], pattern: string): string[] {
  let patternVariables: string[] = [];
  try { patternVariables = nameVariables(pattern); }
  catch { patternVariables = []; }
  return [...new Set([...templateVariables, ...patternVariables])];
}

function resolveColumn(selection: GeneratorSelection, sheet: GeneratorSource['book']['sheets'][number], cells: Map<string, SpreadsheetCellData>, variable: string): number | undefined {
  const map = selection.variableColumns ?? {};
  const descriptor = Object.getOwnPropertyDescriptor(map, variable);
  if (descriptor && 'value' in descriptor && Number.isInteger(descriptor.value) && descriptor.value >= 1 && descriptor.value <= sheet.columnCount) return descriptor.value;
  const headers = Array.from({ length: sheet.columnCount }, (_, index) => {
    const cell = cells.get(`${selection.headerRow}:${index + 1}`);
    try { return cellDisplayValue(cell); }
    catch { return undefined; }
  });
  const matches = headers.map((header, index) => ({ header, column: index + 1 })).filter(({ header }) => header === variable);
  return matches.length === 1 ? matches[0].column : undefined;
}

export function buildLivePreview(selections: readonly LivePreviewSelection[], templateVariables: readonly string[], pattern: string, limit = 3, extension: GeneratorNameExtension = 'docx', formatOptions?: GeneratorFormatOptions): LivePreviewResult {
  let patternVariables: string[];
  try { patternVariables = nameVariables(pattern); }
  catch (error) {
    if (!(error instanceof GeneratorError)) throw error;
    return { variables: [...templateVariables], rows: [], totalRows: 0, error: error.code };
  }
  const variables = [...new Set([...templateVariables, ...patternVariables])];
  const generatorSelections: GeneratorSelection[] = selections.map(({ source, draft }) => ({
    source,
    sheetName: draft.sheetName,
    headerRow: draft.headerRow,
    variableColumns: draft.variableColumns,
    formatOptions: draft.formatOptions,
  }));
  let mapped;
  try {
    mapped = mapGeneratorRows(generatorSelections, variables, formatOptions);
  } catch (error) {
    if (!(error instanceof GeneratorError)) throw error;
    return { variables, rows: [], totalRows: 0, error: error.code, missing: error.variables };
  }
  let named;
  try {
    named = assignGeneratorNames(mapped, pattern, extension);
  } catch (error) {
    if (!(error instanceof GeneratorError)) throw error;
    return { variables, rows: [], totalRows: 0, error: error.code, missing: error.variables };
  }
  const selectionBySource = new Map(generatorSelections.map((selection) => [selection.source.id, selection]));
  const sheetById = new Map<string, { sheet: GeneratorSource['book']['sheets'][number]; cells: Map<string, SpreadsheetCellData> }>();
  for (const { source, draft } of selections) {
    const sheet = source.book.sheets.find((candidate) => candidate.name === draft.sheetName);
    if (!sheet) continue;
    sheetById.set(source.id, { sheet, cells: new Map(sheet.cells.map((cell) => [`${cell.row}:${cell.column}`, cell])) });
  }
  const rows = named.slice(0, Math.max(0, limit)).map((row): LivePreviewRow => {
    const selection = selectionBySource.get(row.sourceId);
    const sheetInfo = sheetById.get(row.sourceId);
    const cells: Record<string, LivePreviewCell> = Object.create(null);
    for (const variable of variables) {
      const value = Object.prototype.hasOwnProperty.call(row.values, variable) ? row.values[variable] : '';
      let warning: LivePreviewWarning | undefined;
      if (!Object.prototype.hasOwnProperty.call(row.values, variable) && row.error) warning = 'error';
      else if (selection && sheetInfo) {
        const column = resolveColumn(selection, sheetInfo.sheet, sheetInfo.cells, variable);
        const cell = column === undefined ? undefined : sheetInfo.cells.get(`${row.row}:${column}`);
        if (cell?.type === 'error' || (cell?.formula !== undefined && cell.cacheState !== 'present')) warning = 'error';
        else if (value === '') warning = 'empty';
      } else if (value === '') warning = 'empty';
      cells[variable] = warning ? { value, warning } : { value };
    }
    return { id: row.id, sourceFile: row.sourceFile, row: row.row, fileName: row.fileName, error: row.error, cells };
  });
  return { variables, rows, totalRows: named.length };
}
