import { FOLDER_COPY } from './copy.ts';
import type { EntryView, RowView } from './owner.ts';

type Language = 'ko' | 'en';
const FORMULA_PREFIX = /^[\t\r\n ]*[=+\-@]/;
const HEADERS = ['csvStatus', 'csvPath', 'csvOriginalSize', 'csvRevisedSize', 'csvSizeDiff', 'csvIntegrity', 'csvReason'] as const;

export function rowStatus(row: RowView): string {
  return row.pairing === 'matched' ? row.content : row.pairing;
}
export function deltaEntries(rows: readonly RowView[]): EntryView[] {
  return rows.filter(row => rowStatus(row) === 'different' || rowStatus(row) === 'right-only')
    .flatMap(row => row.right).filter(entry => !entry.directory && !entry.issue);
}
const sideBytes = (entries: readonly EntryView[]): number | undefined => {
  if (!entries.length) return undefined;
  return entries.filter(entry => !entry.directory).reduce((total, entry) => total + entry.size, 0);
};
const guardCell = (value: string) => FORMULA_PREFIX.test(value) ? `'${value}` : value;
const escapeCsv = (value: string | number) => {
  const text = typeof value === 'number' ? String(value) : guardCell(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
function manifestTable(rows: readonly RowView[], language: Language): (string | number)[][] {
  const copy = FOLDER_COPY[language];
  const label = (key: string) => key in copy ? copy[key as keyof typeof copy] : key;
  const table: (string | number)[][] = [HEADERS.map(key => copy[key])];
  for (const row of rows) {
    const left = sideBytes(row.left), right = sideBytes(row.right);
    const diff = left === undefined || right === undefined ? '' : right - left;
    table.push([label(rowStatus(row)), row.key, left ?? '', right ?? '', diff, label(row.integrity), row.reason ?? '']);
  }
  return table;
}
export function buildFolderManifestCsv(rows: readonly RowView[], language: Language): string {
  const table = manifestTable(rows, language);
  return '\ufeff' + table.map(row => row.map(escapeCsv).join(',')).join('\r\n') + '\r\n';
}
export async function buildFolderManifestXlsx(rows: readonly RowView[], language: Language): Promise<Blob> {
  const ExcelJS = (await import('exceljs')).default;
  const copy = FOLDER_COPY[language];
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet(copy.summarySheet);
  const statuses = ['all', 'different', 'left-only', 'right-only', 'equal'] as const;
  const counts = new Map<string, number>(statuses.map(status => [status, status === 'all' ? rows.length : 0]));
  for (const row of rows) {
    const status = rowStatus(row);
    if (status !== 'all' && counts.has(status)) counts.set(status, counts.get(status)! + 1);
  }
  summary.addRow([copy.statusColumn, copy.countColumn]);
  for (const status of statuses) summary.addRow([status === 'all' ? copy.summaryAll : copy[status as keyof typeof copy], counts.get(status)!]);
  const details = workbook.addWorksheet(copy.changesSheet);
  const table = manifestTable(rows, language);
  details.addRow(table[0]);
  for (const row of table.slice(1)) details.addRow(row.map(cell => typeof cell === 'string' ? guardCell(cell) : cell));
  details.columns = HEADERS.map((_, index) => ({ width: index === 1 ? 60 : 18 }));
  return new Blob([await workbook.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
