import type { ExtractionResult, TableExtractionOptions } from "./types.ts";

export type PrimaryTableFormat = "hwpx" | "docx" | "doc";

export interface TableWorkerRequest {
  buffer: ArrayBuffer;
  format: PrimaryTableFormat;
  options: TableExtractionOptions;
}

export interface HwpTableWorkerRequest {
  buffer: ArrayBuffer;
  password?: string;
  options: TableExtractionOptions;
}

export type TableWorkerResponse =
  | { type: "progress"; progress: number; phase?: string }
  | { type: "result"; result: ExtractionResult }
  | { type: "error"; code?: string };
