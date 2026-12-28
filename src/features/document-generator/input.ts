import * as XLSX from 'xlsx';
import { parseSpreadsheetInput, type SpreadsheetBookData, type SpreadsheetCellData, type SpreadsheetSheetData } from '../spreadsheet-core/inputAdapter.ts';
import { GeneratorError } from './errors.ts';
import { GENERATOR_DATA_FORMATS } from './types.ts';

function sheetRowLineage(count: number) {
  return Array.from({ length: count }, (_, index) => ({ id: `row:${index + 1}`, sourceRow: index + 1 }));
}
function sheetColumnLineage(count: number) {
  return Array.from({ length: count }, (_, index) => ({ id: `column:${index + 1}`, sourceColumn: index + 1 }));
}
function odsCellType(cell: XLSX.CellObject): SpreadsheetCellData['type'] {
  if (cell.t === 'e') return 'error';
  if (cell.t === 'n') return 'number';
  if (cell.t === 'b') return 'boolean';
  if (cell.t === 'd') return 'date';
  return 'string';
}
function parseOds(buffer: ArrayBuffer): SpreadsheetBookData {
  let workbook: XLSX.WorkBook;
  try { workbook = XLSX.read(new Uint8Array(buffer), { type: 'array', cellFormula: false, cellHTML: false, cellStyles: false }); }
  catch { throw new GeneratorError('DAMAGED_DATA'); }
  const sheets: SpreadsheetSheetData[] = workbook.SheetNames.map(name => {
    const sheet = workbook.Sheets[name];
    const range = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : { s: { r: 0, c: 0 }, e: { r: -1, c: -1 } };
    const rowCount = Math.max(0, range.e.r + 1);
    const columnCount = Math.max(0, range.e.c + 1);
    const cells: SpreadsheetCellData[] = [];
    for (let row = 0; row < rowCount; row++) {
      for (let column = 0; column < columnCount; column++) {
        const address = XLSX.utils.encode_cell({ r: row, c: column });
        const cell = sheet[address];
        if (!cell || cell.v === undefined || cell.v === null) continue;
        const value = cell.v;
        cells.push({
          row: row + 1, column: column + 1, address, type: odsCellType(cell), value: value as SpreadsheetCellData['value'],
          sourceRow: row + 1, sourceColumn: column + 1,
          rowLineageId: `row:${row + 1}`, columnLineageId: `column:${column + 1}`,
          displayValue: cell.w ?? (value instanceof Date ? value.toISOString().slice(0, 10) : String(value)),
        });
      }
    }
    return { name, rowCount, columnCount, cells, merges: [], rowLineage: sheetRowLineage(rowCount), columnLineage: sheetColumnLineage(columnCount), tables: [] };
  });
  if (!sheets.length) throw new GeneratorError('DAMAGED_DATA');
  const wbProps = workbook.Workbook as { WBDocOpts?: { date1904?: boolean } } | undefined;
  return { format: 'ods' as SpreadsheetBookData['format'], date1904: !!wbProps?.WBDocOpts?.date1904, supportsStyleComparison: false, definedNames: [], sheets };
}

function parseTsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const input = text.replace(/^\uFEFF/u, '');
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (inQuotes) {
      if (char === '"') {
        if (input[index + 1] === '"') { cell += '"'; index++; }
        else inQuotes = false;
      } else cell += char;
      continue;
    }
    if (char === '"' && cell === '') { inQuotes = true; continue; }
    if (char === '\t') { row.push(cell); cell = ''; continue; }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && input[index + 1] === '\n') index++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
      continue;
    }
    cell += char;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  while (rows.length && rows[rows.length - 1].every(value => value === '')) rows.pop();
  return rows;
}

export function parseGeneratorTsv(text: string, sheetName = 'Sheet1'): SpreadsheetBookData {
  const rows = parseTsvRows(text);
  if (!rows.length) throw new GeneratorError('DAMAGED_DATA');
  const columnCount = Math.max(...rows.map(row => row.length), 0);
  const cells: SpreadsheetCellData[] = [];
  rows.forEach((row, rowIndex) => {
    row.forEach((value, columnIndex) => {
      if (value === '') return;
      cells.push({
        row: rowIndex + 1,
        column: columnIndex + 1,
        address: XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex }),
        type: 'string',
        value,
        sourceRow: rowIndex + 1,
        sourceColumn: columnIndex + 1,
        rowLineageId: `row:${rowIndex + 1}`,
        columnLineageId: `column:${columnIndex + 1}`,
        displayValue: value,
      });
    });
  });
  return {
    format: 'csv',
    date1904: false,
    supportsStyleComparison: false,
    definedNames: [],
    sheets: [{
      name: sheetName,
      rowCount: rows.length,
      columnCount,
      cells,
      merges: [],
      rowLineage: sheetRowLineage(rows.length),
      columnLineage: sheetColumnLineage(columnCount),
      tables: [],
    }],
  };
}

export async function parseGeneratorData(fileName: string, buffer: ArrayBuffer, signal?: AbortSignal): Promise<SpreadsheetBookData> {
  signal?.throwIfAborted();
  const book = fileName.toLowerCase().endsWith('.ods') ? parseOds(buffer) : await parseSpreadsheetInput(fileName, new Uint8Array(buffer), { signal });
  if (!(GENERATOR_DATA_FORMATS as readonly string[]).includes(book.format)) throw new GeneratorError('UNSUPPORTED_DATA');
  return book;
}
