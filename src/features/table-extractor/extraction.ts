import {
  TABLE_MAX_CELLS,
  TABLE_MAX_COUNT,
  type ExtractedTable,
  type ExtractionResult,
  type SkippedTable,
  type TableCell,
} from "./types.ts";

export function normalizeExtractedText(value: string): string {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffc]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function tableTextGrid(cells: readonly TableCell[], rowCount: number, colCount: number): string[][] {
  const grid = Array.from({ length: Math.max(0, rowCount) }, () =>
    Array.from({ length: Math.max(0, colCount) }, () => ""),
  );
  for (const cell of cells) {
    if (cell.row < 0 || cell.col < 0 || cell.row >= grid.length) continue;
    if (cell.col >= grid[cell.row].length) continue;
    if (!grid[cell.row][cell.col]) grid[cell.row][cell.col] = cell.text;
  }
  return grid;
}

export function formatNestedTableText(table: ExtractedTable): string {
  const grid = tableTextGrid(table.cells, table.rowCount, table.colCount);
  return grid
    .map((row) => row.map((cell) => normalizeExtractedText(cell).replace(/\s*\n+\s*/g, " ").trim()))
    .filter((row) => row.some(Boolean))
    .map((row) => row.join(" | "))
    .join("\n");
}

export class ExtractionAccumulator {
  readonly tables: ExtractedTable[] = [];
  readonly skippedTables: SkippedTable[] = [];
  truncated = false;
  truncatedReason: "tables" | "cells" | undefined;
  private cellTotal = 0;
  private limitRecorded = false;

  add(table: ExtractedTable): boolean {
    if (this.truncated) return false;
    if (this.tables.length >= TABLE_MAX_COUNT) {
      this.markLimit("tables");
      return false;
    }
    const cellCount = Math.max(1, table.rowCount) * Math.max(1, table.colCount);
    if (this.cellTotal + cellCount > TABLE_MAX_CELLS) {
      this.markLimit("cells");
      return false;
    }
    this.cellTotal += cellCount;
    this.tables.push(table);
    return true;
  }

  skip(reason: SkippedTable["reason"], detail?: string): void {
    this.skippedTables.push(detail ? { reason, detail } : { reason });
  }

  private markLimit(reason: "tables" | "cells"): void {
    this.truncated = true;
    this.truncatedReason = reason;
    if (this.limitRecorded) return;
    this.limitRecorded = true;
    this.skip(reason === "tables" ? "table-limit" : "cell-limit");
  }

  result(
    status: ExtractionResult["status"],
    extra: Partial<Pick<ExtractionResult, "errorCode">> = {},
  ): ExtractionResult {
    const tables = status === "ok" ? this.tables : [];
    return {
      status,
      tables,
      skippedTables: [...this.skippedTables],
      ...(extra.errorCode ? { errorCode: extra.errorCode } : {}),
      ...(this.truncated ? { truncated: true, truncatedReason: this.truncatedReason } : {}),
    };
  }
}
