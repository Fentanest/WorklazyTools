import docToText, { type LegacyWordModel, type LegacyWordParagraph } from "legacy-word-doc-reader";

import { ExtractionAccumulator, normalizeExtractedText } from "./extraction.ts";
import {
  defaultTableTitle,
  type ExtractionResult,
  type TableCell,
  type TableExtractionOptions,
} from "./types.ts";

function paragraphText(paragraph: LegacyWordParagraph): string {
  return normalizeExtractedText((paragraph.runs ?? []).map((run) => (typeof run.text === "string" ? run.text : "")).join(""));
}

function paragraphHasImage(paragraph: LegacyWordParagraph): boolean {
  return (paragraph.runs ?? []).some((run) => {
    const image = (run as { image?: unknown }).image;
    return image !== undefined && image !== null && image !== false;
  });
}

export async function parseDocTables(
  input: Uint8Array | ArrayBuffer,
  options: TableExtractionOptions,
): Promise<ExtractionResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const acc = new ExtractionAccumulator();
  let model: LegacyWordModel | null;
  try {
    model = docToText.model(bytes);
  } catch (error) {
    acc.skip("corrupt", error instanceof Error ? error.message : String(error));
    return acc.result("unreadable", { errorCode: "PARSE_FAILED" });
  }
  if (!model) {
    acc.skip("corrupt", "legacy .doc model could not be read");
    return acc.result("unreadable", { errorCode: "PARSE_FAILED" });
  }
  const body = model.body ?? [];
  let lastParagraphText = "";
  let tableTitle = "";
  let tableNumber = 0;
  let tableRows: string[][] = [];
  let currentRow: string[] = [];
  let tableStarted = false;
  let bodyHasImage = false;

  const flushTable = () => {
    if (currentRow.length) {
      tableRows.push(currentRow);
      currentRow = [];
    }
    if (tableStarted && tableRows.length) {
      const rowCount = tableRows.length;
      const colCount = Math.max(1, ...tableRows.map((row) => row.length));
      const cells: TableCell[] = [];
      tableRows.forEach((row, rowIndex) => {
        for (let colIndex = 0; colIndex < colCount; colIndex += 1) {
          cells.push({
            row: rowIndex,
            col: colIndex,
            rowSpan: 1,
            colSpan: 1,
            text: normalizeExtractedText(row[colIndex] ?? ""),
          });
        }
      });
      const hasText = cells.some((cell) => cell.text.length > 0);
      if (hasText) {
        acc.add({
          title: tableTitle || defaultTableTitle(tableNumber, options.language),
          rowCount,
          colCount,
          cells,
          isLegacyDocFlattened: true,
        });
      } else {
        acc.skip("empty-table", tableTitle);
      }
    }
    tableRows = [];
    currentRow = [];
    tableTitle = "";
    tableStarted = false;
  };

  for (const paragraph of body) {
    const kind = paragraph.kind;
    if (kind === "cell" || kind === "rowEnd") {
      if (!tableStarted) {
        tableStarted = true;
        tableNumber += 1;
        tableTitle = lastParagraphText || defaultTableTitle(tableNumber, options.language);
        lastParagraphText = "";
      }
      currentRow.push(paragraphText(paragraph));
      if (kind === "rowEnd") {
        tableRows.push(currentRow);
        currentRow = [];
      }
      continue;
    }
    flushTable();
    if (paragraphHasImage(paragraph)) bodyHasImage = true;
    const text = paragraphText(paragraph);
    if (text) lastParagraphText = text;
  }
  flushTable();

  if (acc.tables.length === 0 && !acc.truncated) {
    if (bodyHasImage) acc.skip("picture-only-document");
    return acc.result("empty");
  }
  return acc.result("ok");
}
