import { runModuleWorker, type ModuleWorkerProgress } from "../../utils/workerLifecycle.ts";
import { sniffTableSourceFormat } from "./sniff.ts";
import type { HwpTableWorkerRequest, PrimaryTableFormat, TableWorkerRequest } from "./tableWorkerProtocol.ts";
import {
  TABLE_MAX_BYTES,
  type ExtractionErrorCode,
  type ExtractionResult,
  type TableExtractionOptions,
} from "./types.ts";

export const TABLE_EXTENSIONS = new Set(["hwpx", "hwp", "docx", "doc"]);
export const TABLE_ACCEPT = ".hwpx,.hwp,.docx,.doc,.pdf";
export const TABLE_MAX_FILE_BYTES = TABLE_MAX_BYTES;

function isExtractionResult(value: unknown): value is ExtractionResult {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ExtractionResult>;
  return (candidate.status === "ok" || candidate.status === "empty" || candidate.status === "unreadable")
    && Array.isArray(candidate.tables)
    && Array.isArray(candidate.skippedTables);
}

function unreadable(code: ExtractionErrorCode, reason: "encrypted" | "corrupt" | "empty" = "corrupt"): ExtractionResult {
  return {
    status: "unreadable",
    errorCode: code,
    tables: [],
    skippedTables: [{ reason: reason === "empty" ? "empty-table" : reason }],
  };
}

export async function extractTablesFromFile(
  file: File,
  options: TableExtractionOptions,
  signal: AbortSignal,
  onProgress: (progress: ModuleWorkerProgress) => void,
  password?: string,
): Promise<ExtractionResult> {
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  if (file.size > TABLE_MAX_BYTES) {
    throw Object.assign(new Error("FILE_TOO_LARGE"), { code: "FILE_TOO_LARGE" });
  }
  const buffer = await file.arrayBuffer();
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const sniffed = sniffTableSourceFormat(buffer, file.name);
  if (sniffed === "pdf" || extension === "pdf") {
    return unreadable("UNSUPPORTED");
  }
  if (sniffed === "encrypted-office") {
    return unreadable("ENCRYPTED_OFFICE", "encrypted");
  }
  const useHwpWorker = sniffed === "hwp" && extension !== "hwpx";
  if (useHwpWorker) {
    const worker = new Worker(new URL("./tableHwp.worker.ts", import.meta.url), { type: "module" });
    const request: HwpTableWorkerRequest = {
      buffer,
      options,
      ...(password ? { password } : {}),
    };
    try {
      return await runModuleWorker<HwpTableWorkerRequest, ExtractionResult>(
        () => worker,
        request,
        {
          transfer: [buffer],
          signal,
          onProgress,
          canceledMessage: "Cancelled",
          startErrorMessage: "RUNTIME_UNAVAILABLE",
          resultErrorMessage: "PARSE_FAILED",
          inactivityTimeoutMs: 120_000,
          timeoutMessage: "WORKER_TIMEOUT",
          hardTimeoutMs: 180_000,
          validateResult: isExtractionResult,
        },
      );
    } catch (error) {
      return mapWorkerFailure(error, signal);
    }
  }
  const actualFormat: PrimaryTableFormat | undefined = sniffed === "hwpx" || sniffed === "docx" || sniffed === "doc"
    ? sniffed
    : extension === "hwpx" || extension === "docx" || extension === "doc"
      ? extension
      : undefined;
  if (!actualFormat) return unreadable("UNSUPPORTED");
  const worker = new Worker(new URL("./tableExtractor.worker.ts", import.meta.url), { type: "module" });
  const request: TableWorkerRequest = { buffer, format: actualFormat, options };
  try {
    return await runModuleWorker<TableWorkerRequest, ExtractionResult>(
      () => worker,
      request,
      {
        transfer: [buffer],
        signal,
        onProgress,
        canceledMessage: "Cancelled",
        startErrorMessage: "RUNTIME_UNAVAILABLE",
        resultErrorMessage: "PARSE_FAILED",
        inactivityTimeoutMs: 120_000,
        timeoutMessage: "WORKER_TIMEOUT",
        hardTimeoutMs: 180_000,
        validateResult: isExtractionResult,
      },
    );
  } catch (error) {
    return mapWorkerFailure(error, signal);
  }
}

function mapWorkerFailure(error: unknown, signal: AbortSignal): ExtractionResult {
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  if (error instanceof DOMException && error.name === "AbortError") throw error;
  const rawCode = (error as { code?: string } | undefined)?.code;
  const code = rawCode ?? (error instanceof Error && error.message === "RUNTIME_UNAVAILABLE" ? "RUNTIME_UNAVAILABLE" : undefined);
  if (code === "ENCRYPTED" || code === "ENCRYPTED_OFFICE") return unreadable(code, "encrypted");
  if (code === "WRONG_PASSWORD") return unreadable("WRONG_PASSWORD", "encrypted");
  if (code === "PARSE_FAILED" || code === "CORRUPT") return unreadable("PARSE_FAILED");
  if (code === "WORKER_TIMEOUT" || code === "RUNTIME_UNAVAILABLE") {
    throw Object.assign(new Error(code), { code });
  }
  throw error;
}
