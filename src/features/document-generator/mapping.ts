import type { SpreadsheetCellData } from '../spreadsheet-core/inputAdapter.ts';
import { GeneratorError } from './errors.ts';
import { GENERATOR_DATA_FORMATS, type GeneratorFormatOptions, type GeneratorRow, type GeneratorSelection } from './types.ts';

export const forbiddenVariables = new Set(['__proto__', 'constructor', 'prototype']);
export function validateAlias(alias: string) {
  if (typeof alias !== 'string' || !alias || !alias.trim() || forbiddenVariables.has(alias) || /[{}\u0000-\u001f]/u.test(alias) || /^[#\/@%^!:?=]/u.test(alias) || alias === '.') {
    throw new GeneratorError('INVALID_ALIAS');
  }
  return alias;
}
function pad(value: number, length: number): string {
  return String(value).padStart(length, '0');
}

function isoDateFromParts(year: number, month: number, day: number): string | undefined {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return undefined;
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

function isoDateFromDate(value: Date): string | undefined {
  if (Number.isNaN(value.getTime())) return undefined;
  return isoDateFromParts(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
}

function isoDateFromSerial(serial: number, date1904: boolean): string | undefined {
  if (!Number.isFinite(serial) || serial < 0) return undefined;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  return isoDateFromDate(new Date(epoch + Math.floor(serial) * 86_400_000));
}

function isDateFormat(format: string | undefined): boolean {
  if (!format) return false;
  const cleaned = format
    .replace(/"[^"]*"/gu, '')
    .replace(/\\./gu, '')
    .replace(/\[[^\]]*\]/gu, '')
    .toLowerCase();
  return /(?:^|[^a-z])(?:y+|m+|d+)(?:[^a-z]|$)/u.test(cleaned);
}

function parseDateString(value: string): string | undefined {
  const trimmed = value.trim();
  let match = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T\s].*)?$/u.exec(trimmed);
  if (match) return isoDateFromParts(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/u.exec(trimmed);
  if (match) return isoDateFromParts(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{4})(\d{2})(\d{2})$/u.exec(trimmed);
  if (match) return isoDateFromParts(Number(match[1]), Number(match[2]), Number(match[3]));
  return undefined;
}

function formatExcelDate(cell: SpreadsheetCellData, date1904: boolean): string | undefined {
  if (cell.value instanceof Date) return isoDateFromDate(cell.value);
  if (typeof cell.value === 'number') {
    if (cell.type === 'date' || isDateFormat(cell.numberFormat)) return isoDateFromSerial(cell.value, date1904);
    return undefined;
  }
  if (typeof cell.value === 'string') {
    const parsed = parseDateString(cell.value);
    if (parsed) return parsed;
    if (isDateFormat(cell.numberFormat) && /^\d+(?:\.\d+)?$/u.test(cell.value.trim())) {
      return isoDateFromSerial(Number(cell.value.trim()), date1904);
    }
  }
  return undefined;
}

function groupedNumber(raw: string): string | undefined {
  const trimmed = raw.trim();
  const match = /^([+-]?)(0|[1-9]\d*)(?:\.(\d+))?$/u.exec(trimmed);
  if (!match) return undefined;
  const integer = match[2].replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
  return `${match[1]}${integer}${match[3] !== undefined ? `.${match[3]}` : ''}`;
}

function formatThousands(cell: SpreadsheetCellData): string | undefined {
  if (typeof cell.value === 'number' && Number.isFinite(cell.value)) return groupedNumber(String(cell.value));
  if (typeof cell.value === 'string') return groupedNumber(cell.value);
  return undefined;
}

export function cellDisplayValue(cell?: SpreadsheetCellData, options?: GeneratorFormatOptions, date1904 = false): string {
  if (cell?.type === 'error') throw new GeneratorError('CELL_ERROR');
  if (cell?.formula !== undefined && cell.cacheState !== 'present') throw new GeneratorError('MISSING_CACHE');
  if (!cell) return '';
  const base = cell.displayValue ?? (cell.value == null ? '' : String(cell.value));
  if (options?.excelDate) {
    const formatted = formatExcelDate(cell, date1904);
    if (formatted !== undefined) return formatted;
  }
  if (options?.thousandsSeparator) {
    const formatted = formatThousands(cell);
    if (formatted !== undefined) return formatted;
  }
  return base;
}
export function mapGeneratorRows(selections: readonly GeneratorSelection[], variables: readonly string[], formatOptions?: GeneratorFormatOptions): GeneratorRow[] {
  const rows: GeneratorRow[] = [];
  const sources = new Set<string>();
  for (const selection of selections) {
    const { source, sheetName, headerRow, aliases = {}, variableColumns = {} } = selection;
    const options = formatOptions ?? selection.formatOptions;
    const skipEmptyRows = options?.skipEmptyRows ?? true;
    if (sources.has(source.id)) throw new GeneratorError('INVALID_SELECTION');
    sources.add(source.id);
    if (!(GENERATOR_DATA_FORMATS as readonly string[]).includes(source.book.format)) throw new GeneratorError('UNSUPPORTED_DATA');
    const sheet = source.book.sheets.find(item => item.name === sheetName);
    if (!sheet || !Number.isInteger(headerRow) || headerRow < 1 || headerRow > sheet.rowCount) throw new GeneratorError('INVALID_SELECTION');
    const cells = new Map(sheet.cells.map(cell => [`${cell.row}:${cell.column}`, cell]));
    const headers = Array.from({ length: sheet.columnCount }, (_, i) => cellDisplayValue(cells.get(`${headerRow}:${i + 1}`)));
    const headerCounts = new Map<string, number>();
    headers.forEach(header => headerCounts.set(header, (headerCounts.get(header) ?? 0) + 1));
    const names = new Map<string, number>();
    const explicitVariables = new Set<string>();
    for (const variable of variables) {
      const descriptor = Object.getOwnPropertyDescriptor(variableColumns, variable);
      if (!descriptor) continue;
      if (!('value' in descriptor)) throw new GeneratorError('INVALID_SELECTION');
      const column = descriptor.value;
      if (!Number.isInteger(column) || column < 1 || column > sheet.columnCount) throw new GeneratorError('INVALID_SELECTION');
      names.set(variable, column);
      explicitVariables.add(variable);
    }
    const explicitAliases = new Map<number, string>();
    const disabledColumns = new Set<number>();
    const seenAliases = new Set<string>();
    for (let column = 1; column <= headers.length; column++) {
      const descriptor = Object.getOwnPropertyDescriptor(aliases, String(column));
      if (!descriptor) continue;
      if (!('value' in descriptor)) throw new GeneratorError('INVALID_ALIAS');
      const rawAlias = descriptor.value;
      if (rawAlias === '') { disabledColumns.add(column); continue; }
      const alias = validateAlias(rawAlias as string);
      if (seenAliases.has(alias)) throw new GeneratorError('INVALID_ALIAS');
      seenAliases.add(alias);
      explicitAliases.set(column, alias);
    }
    for (const [column, alias] of explicitAliases) {
      if (names.has(alias)) {
        if (explicitVariables.has(alias)) continue;
        throw new GeneratorError('INVALID_ALIAS');
      }
      names.set(alias, column);
    }
    for (let index = 0; index < headers.length; index++) {
      const column = index + 1;
      if (disabledColumns.has(column) || explicitAliases.has(column)) continue;
      const raw = headers[index];
      if (raw === '') continue;
      if ((headerCounts.get(raw) ?? 0) > 1) {
        if (variables.includes(raw) && !names.has(raw)) throw new GeneratorError('INVALID_ALIAS');
        continue;
      }
      let alias: string;
      try { alias = validateAlias(raw); }
      catch {
        if (variables.includes(raw) && !names.has(raw)) throw new GeneratorError('INVALID_ALIAS');
        continue;
      }
      if (names.has(alias)) {
        if (names.get(alias) === column) continue;
        if (variables.includes(alias) && !explicitVariables.has(alias)) throw new GeneratorError('INVALID_ALIAS');
        continue;
      }
      names.set(alias, column);
    }
    const missing = variables.filter(name => !names.has(name));
    if (missing.length) throw new GeneratorError('MISSING_MAPPING', { variables: [...missing] });
    const mappedColumns = [...new Set(names.values())];
    for (let row = headerRow + 1; row <= sheet.rowCount; row++) {
      if (skipEmptyRows) {
        const hasData = mappedColumns.some(column => {
          const cell = cells.get(`${row}:${column}`);
          if (!cell) return false;
          return cell.formula !== undefined || cell.type === 'error' || (cell.displayValue ?? (cell.value == null ? '' : String(cell.value))) !== '';
        });
        if (!hasData) continue;
      }
      const values: Record<string, string> = Object.create(null);
      let error: GeneratorRow['error'];
      for (const [name, column] of names) {
        try { values[name] = cellDisplayValue(cells.get(`${row}:${column}`), options, source.book.date1904 === true); }
        catch (cause) { error ??= cause instanceof GeneratorError ? cause.code : 'INVALID_VALUE'; }
      }
      const original = sheet.rowLineage.find(line => line.sourceRow === row)?.sourceRow ?? cells.get(`${row}:1`)?.sourceRow ?? row;
      rows.push({ id: `row-${rows.length + 1}`, sourceId: source.id, sourceFile: source.fileName, sheet: sheetName, row: original, values, error });
    }
  }
  return rows;
}
