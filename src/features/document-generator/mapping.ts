import type { SpreadsheetCellData } from '../spreadsheet-core/inputAdapter.ts';
import { GeneratorError } from './errors.ts';
import { GENERATOR_DATA_FORMATS, type GeneratorRow, type GeneratorSelection } from './types.ts';

export const forbiddenVariables = new Set(['__proto__', 'constructor', 'prototype']);
export function validateAlias(alias: string) {
  if (typeof alias !== 'string' || !alias || !alias.trim() || forbiddenVariables.has(alias) || /[{}\u0000-\u001f]/u.test(alias) || /^[#\/@%^!:?=]/u.test(alias) || alias === '.') {
    throw new GeneratorError('INVALID_ALIAS');
  }
  return alias;
}
export function cellDisplayValue(cell?: SpreadsheetCellData): string {
  if (cell?.type === 'error') throw new GeneratorError('CELL_ERROR');
  if (cell?.formula !== undefined && cell.cacheState !== 'present') throw new GeneratorError('MISSING_CACHE');
  if (!cell) return '';
  return cell.displayValue ?? (cell.value == null ? '' : String(cell.value));
}
export function mapGeneratorRows(selections: readonly GeneratorSelection[], variables: readonly string[]): GeneratorRow[] {
  const rows: GeneratorRow[] = [];
  const sources = new Set<string>();
  for (const selection of selections) {
    const { source, sheetName, headerRow, aliases = {}, variableColumns = {} } = selection;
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
    const mappedColumns = new Set(names.values());
    const dataRows = new Set(sheet.cells.filter(cell => mappedColumns.has(cell.column) && (cell.formula !== undefined || cell.type === 'error' || (cell.displayValue ?? (cell.value == null ? '' : String(cell.value))) !== '')).map(cell => cell.row));
    for (let row = headerRow + 1; row <= sheet.rowCount; row++) {
      if (!dataRows.has(row)) continue;
      const values: Record<string, string> = Object.create(null);
      let error: GeneratorRow['error'];
      for (const [name, column] of names) {
        try { values[name] = cellDisplayValue(cells.get(`${row}:${column}`)); }
        catch (cause) { error ??= cause instanceof GeneratorError ? cause.code : 'INVALID_VALUE'; }
      }
      const original = sheet.rowLineage.find(line => line.sourceRow === row)?.sourceRow ?? cells.get(`${row}:1`)?.sourceRow ?? row;
      rows.push({ id: `row-${rows.length + 1}`, sourceId: source.id, sourceFile: source.fileName, sheet: sheetName, row: original, values, error });
    }
  }
  return rows;
}
