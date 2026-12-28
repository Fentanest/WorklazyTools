import { analyzePdfDocument } from "./pdfCompression.ts";
import { detectDocumentFormat } from "./formatDetection.ts";
import { analyzeZipDocument } from "./zipCompression.ts";
import { DocumentCompressorError, MAX_INPUT_BYTES, type SizeAnalysis } from "./types.ts";

export async function analyzeDocumentSize(bytes: Uint8Array, fileName?: string): Promise<SizeAnalysis> {
  if (bytes.length > MAX_INPUT_BYTES) {
    throw new DocumentCompressorError("file-too-large", "The file exceeds the 100 MiB limit.");
  }
  const format = await detectDocumentFormat(bytes, fileName);
  if (format === "pdf") return analyzePdfDocument(bytes);
  return analyzeZipDocument(bytes, format);
}
