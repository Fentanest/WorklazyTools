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

export async function parseGeneratorData(fileName: string, buffer: ArrayBuffer, signal?: AbortSignal): Promise<SpreadsheetBookData> {
  signal?.throwIfAborted();
  const book = fileName.toLowerCase().endsWith('.ods') ? parseOds(buffer) : await parseSpreadsheetInput(fileName, new Uint8Array(buffer), { signal });
  if (!(GENERATOR_DATA_FORMATS as readonly string[]).includes(book.format)) throw new GeneratorError('UNSUPPORTED_DATA');
  return book;
}
