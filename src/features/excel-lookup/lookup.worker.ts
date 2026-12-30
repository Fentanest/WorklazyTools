/// <reference lib="webworker" />

import { parseSpreadsheetInput } from "../spreadsheet-core/inputAdapter.ts";
import { scanOoxmlLoss } from "../spreadsheet-core/ooxmlLossScanner.ts";
import { writeStyledXlsxBuffer } from "../spreadsheet-core/xlsxExportWorkerHelper.ts";
import { buildLookupExportSheets, runLookupJoin } from "./lookupEngine.ts";
import type {
  LookupParsedSheet,
  LookupParsedWorkbook,
  LookupRawValue,
  LookupWorkerRequest,
} from "./types.ts";

const worker = self as unknown as DedicatedWorkerGlobalScope;

worker.onmessage = (event: MessageEvent<LookupWorkerRequest>) => {
  void handle(event.data).finally(() => worker.close());
};

async function handle(request: LookupWorkerRequest) {
  try {
    progress(5, request.type);
    if (request.type === "parse-file") {
      const parsed = await parseFile(request.fileName, request.buffer);
      progress(100, "READY");
      worker.postMessage({ type: "result", result: parsed });
      return;
    }
    if (request.type === "run-lookup") {
      progress(20, "JOINING");
      const result = runLookupJoin(request.reference, request.target, request.config);
      progress(100, "DONE");
      worker.postMessage({ type: "result", result });
      return;
    }
    progress(20, "EXPORTING");
    const sheets = buildLookupExportSheets(request.result, {
      includeUnmatchedSheet: request.includeUnmatchedSheet,
      resultSheetName: request.resultSheetName,
      unmatchedSheetName: request.unmatchedSheetName,
    });
    const buffer = await writeStyledXlsxBuffer(sheets);
    progress(100, "DONE");
    worker.postMessage({ type: "result", result: { buffer } }, [buffer]);
  } catch (error) {
    const typed = error as Error & { code?: string };
    worker.postMessage({
      type: "error",
      code: typed?.code ?? "LOOKUP_FAILED",
      details: typed?.message ? [typed.message] : undefined,
    });
  }
}

async function parseFile(fileName: string, buffer: ArrayBuffer): Promise<LookupParsedWorkbook> {
  const bytes = new Uint8Array(buffer);
  const ooxmlLoss = await scanOoxmlLoss(bytes);
  const book = await parseSpreadsheetInput(fileName, buffer);
  const sheets: LookupParsedSheet[] = book.sheets.map((sheet) => {
    const rowCount = sheet.rowCount;
    const columnCount = sheet.columnCount;
    const rows: string[][] = Array.from({ length: rowCount }, () => Array.from({ length: columnCount }, () => ""));
    const rawValues: LookupRawValue[][] = Array.from(
      { length: rowCount },
      () => Array.from({ length: columnCount }, (): LookupRawValue => null),
    );
    for (const cell of sheet.cells) {
      const rowIndex = cell.row - 1;
      const columnIndex = cell.column - 1;
      if (rowIndex < 0 || columnIndex < 0 || rowIndex >= rowCount || columnIndex >= columnCount) continue;
      const display = cell.displayValue ?? scalarText(cell.value);
      rows[rowIndex][columnIndex] = display;
      rawValues[rowIndex][columnIndex] = cell.value;
    }
    return { name: sheet.name, rows, rawValues, rowCount, columnCount };
  });
  return { format: book.format, ooxmlLoss, sheets };
}

function scalarText(value: LookupRawValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function progress(value: number, phase: string) {
  worker.postMessage({ type: "progress", progress: value, phase });
}

export {};
