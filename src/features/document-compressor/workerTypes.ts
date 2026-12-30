import type {
  CompressionResult,
  DocumentCompressorFormat,
  LegacyDocumentFormat,
  PdfCompressionResult,
  SizeAnalysis,
  ZipDocumentFormat,
} from "./types.ts";

export interface CompressorWorkerRequest {
  id: number;
  type: "analyze" | "compress-zip" | "compress-pdf";
  bytes: Uint8Array;
  fileName: string;
  format?: ZipDocumentFormat;
  targetBytes?: number;
  stripProperties?: boolean;
  clearAuthors?: boolean;
  clearAppProperties?: boolean;
}

export type CompressorWorkerResult = SizeAnalysis | CompressionResult | PdfCompressionResult;

export type CompressorWorkerResponse =
  | { id: number; type: "progress"; progress: number; stage?: number }
  | { id: number; type: "result"; result: CompressorWorkerResult }
  | {
      id: number;
      type: "error";
      code: string;
      message: string;
      legacyFormat?: LegacyDocumentFormat;
      details?: string;
    };

export type { DocumentCompressorFormat };
