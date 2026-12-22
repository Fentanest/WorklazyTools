/// <reference lib="webworker" />

import {
  applyColumnSelection,
  parseTable,
  serializeTable,
  serializeXlsx,
  sortTableRows,
  type ParseTableOptions,
  type SerializeTableOptions,
  type TableData,
  type TableInputFormat,
  type TableOutputFormat,
} from "./dataConverterCore";

const PREVIEW_ROW_LIMIT = 100;

export interface DataConverterWorkerRequest {
  action?: "preview" | "convert";
  requestId?: number;
  source: TableInputFormat;
  target?: TableOutputFormat;
  text: string;
  language?: string;
  options?: ParseTableOptions;
  serializeOptions?: SerializeTableOptions;
  selectedColumns?: number[];
  sort?: { column: number | null; direction: "ascending" | "descending" | null };
  includePreview?: boolean;
  previewLimit?: number;
}

export interface TablePreviewPayload {
  headers: string[];
  previewHeaders: string[];
  previewRows: string[][];
  totalRows: number;
  warnings: string[];
}

interface CachedParse {
  source: TableInputFormat;
  text: string;
  korean: boolean;
  flatten: boolean;
  table: TableData;
}

let cached: CachedParse | null = null;

async function getParsedTable(
  source: TableInputFormat,
  text: string,
  korean: boolean,
  flatten: boolean,
): Promise<TableData> {
  if (
    cached &&
    cached.source === source &&
    cached.text === text &&
    cached.korean === korean &&
    cached.flatten === flatten
  ) {
    return cached.table;
  }
  const table = await parseTable(source, text, { korean, flatten });
  cached = { source, text, korean, flatten, table };
  return table;
}

function buildPreviewPayload(parsed: TableData, derived: TableData, limit: number): TablePreviewPayload {
  return {
    headers: parsed.headers,
    previewHeaders: derived.headers,
    previewRows: derived.rows.slice(0, limit),
    totalRows: derived.rows.length,
    warnings: parsed.warnings,
  };
}

self.onmessage = async (event: MessageEvent<DataConverterWorkerRequest>) => {
  const data = event.data;
  const action = data.action ?? "convert";
  const requestId = data.requestId ?? 0;
  const korean = data.language !== "en";
  const flatten = Boolean(data.options?.flatten);
  const previewLimit = data.previewLimit ?? PREVIEW_ROW_LIMIT;

  try {
    const parsed = await getParsedTable(data.source, data.text, korean, flatten);
    const filtered = data.selectedColumns ? applyColumnSelection(parsed, data.selectedColumns) : parsed;
    const derived = data.sort ? sortTableRows(filtered, data.sort.column, data.sort.direction) : filtered;

    if (action === "preview") {
      self.postMessage({
        type: "preview",
        action: "preview",
        requestId,
        ...buildPreviewPayload(parsed, derived, previewLimit),
      });
      return;
    }

    const target = data.target ?? "json";
    const preview = data.includePreview ? buildPreviewPayload(parsed, derived, previewLimit) : undefined;
    if (target === "xlsx") {
      const bytes = await serializeXlsx(derived.headers, derived.rows);
      self.postMessage(
        {
          type: "result",
          action: "convert",
          requestId,
          result: "",
          bytes: bytes.buffer,
          rows: derived.rows.length,
          columns: derived.headers.length,
          warnings: derived.warnings,
          preview,
        },
        [bytes.buffer],
      );
      return;
    }

    const result = serializeTable(target, derived.headers, derived.rows, data.serializeOptions);
    self.postMessage({
      type: "result",
      action: "convert",
      requestId,
      result,
      rows: derived.rows.length,
      columns: derived.headers.length,
      warnings: derived.warnings,
      preview,
    });
  } catch (error) {
    self.postMessage({
      type: "error",
      action,
      requestId,
      message: error instanceof Error ? error.message : korean ? "표 데이터를 변환하지 못했습니다." : "The table data could not be converted.",
    });
  }
};

export {};
