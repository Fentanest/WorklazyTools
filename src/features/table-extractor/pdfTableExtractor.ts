import {
  defaultTableTitle,
  TABLE_MAX_CELLS,
  TABLE_MAX_COUNT,
  type ExtractionResult,
  type ExtractedTable,
  type TableCell,
} from "./types.ts";

export interface PdfTableMatrix {
  page: number;
  rows: (string | null)[][];
}

export interface PdfTableExtractionPayload {
  tables: PdfTableMatrix[];
  pageCount: number;
  scannedLikely: boolean;
  maxImageCoverage: number;
  totalVisibleCharacters: number;
  pageProfiles?: Array<{ page: number; imageCoverage: number; visibleCharacters: number }>;
}

export function convertPdfTableMatricesToExtractionResult(
  payload: PdfTableExtractionPayload,
  language: "ko" | "en",
): ExtractionResult {
  const tables: ExtractedTable[] = [];
  const validTablePages: number[] = [];
  let totalCells = 0;
  let truncated = false;
  let truncatedReason: "tables" | "cells" | undefined;

  for (const [index, entry] of payload.tables.entries()) {
    if (tables.length >= TABLE_MAX_COUNT) {
      truncated = true;
      truncatedReason = "tables";
      break;
    }
    const rowCount = entry.rows.length;
    const colCount = entry.rows.reduce((width, row) => Math.max(width, row.length), 0);
    if (rowCount === 0 || colCount === 0) continue;
    if (totalCells + rowCount * colCount > TABLE_MAX_CELLS) {
      if (totalCells > 0) {
        truncated = true;
        truncatedReason = "cells";
        break;
      }
      continue;
    }
    const cells: TableCell[] = [];
    for (let row = 0; row < rowCount; row += 1) {
      for (let col = 0; col < colCount; col += 1) {
        cells.push({ row, col, rowSpan: 1, colSpan: 1, text: entry.rows[row]?.[col] ?? "" });
      }
    }
    totalCells += rowCount * colCount;
    validTablePages.push(entry.page);
    tables.push({
      title: `${defaultTableTitle(index + 1, language)} (${language === "en" ? `p. ${entry.page}` : `${entry.page}쪽`})`,
      rowCount,
      colCount,
      cells,
      isPdfFlattened: true,
    });
  }

  if (tables.length === 0) {
    return { status: "empty", tables: [], skippedTables: [], pdfScanFallback: true };
  }
  const tablePages = new Set(validTablePages);
  const pdfImageOnlyPagesWithoutTables = payload.pageProfiles
    ? payload.pageProfiles.filter((profile) => profile.imageCoverage >= 0.55 && !tablePages.has(profile.page)).length
    : (payload.maxImageCoverage >= 0.55 && payload.pageCount > tablePages.size ? 1 : 0);
  return {
    status: "ok",
    tables,
    skippedTables: [],
    ...(pdfImageOnlyPagesWithoutTables > 0 ? { pdfImageOnlyPagesWithoutTables } : {}),
    ...(truncated ? { truncated, truncatedReason } : {}),
  };
}
