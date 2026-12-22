/// <reference lib="webworker" />

import {
  parseTable,
  serializeTable,
  serializeXlsx,
  type ParseTableOptions,
  type SerializeTableOptions,
  type TableInputFormat,
  type TableOutputFormat,
} from "./dataConverterCore";

self.onmessage = async (event: MessageEvent<{
  source: TableInputFormat;
  target: TableOutputFormat;
  text: string;
  language?: string;
  options?: ParseTableOptions;
  serializeOptions?: SerializeTableOptions;
}>) => {
  const korean = event.data.language !== "en";
  try {
    const table = await parseTable(event.data.source, event.data.text, { korean, ...event.data.options });
    if (event.data.target === "xlsx") {
      const bytes = await serializeXlsx(table.headers, table.rows);
      self.postMessage({ type: "result", result: "", bytes: bytes.buffer, rows: table.rows.length, columns: table.headers.length, warnings: table.warnings }, [bytes.buffer]);
      return;
    }
    const result = serializeTable(event.data.target, table.headers, table.rows, event.data.serializeOptions);
    self.postMessage({ type: "result", result, rows: table.rows.length, columns: table.headers.length, warnings: table.warnings });
  } catch (error) {
    self.postMessage({ type: "error", message: error instanceof Error ? error.message : korean ? "표 데이터를 변환하지 못했습니다." : "The table data could not be converted." });
  }
};

export {};
