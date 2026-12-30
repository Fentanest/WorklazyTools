import { DocumentExport, HwpDocument } from "@rhwp/core";

export type HmlConvertFormat = "hwp" | "hwpx";

export interface ContentLossEntry {
  code: string;
  subject: string;
  path: string;
  reason: string;
  resourceId?: number;
}

export interface ContentLossReport {
  schemaVersion: 1;
  outputFormat: HmlConvertFormat;
  count: number;
  losses: ContentLossEntry[];
}

export interface HmlVerificationSummary {
  bytesLen: number;
  pageCountBefore: number;
  pageCountAfter: number;
  recovered: true;
}

export type HmlConvertErrorCode =
  | "ENCRYPTED"
  | "PARSE_FAILED"
  | "VERIFICATION_FAILED"
  | "EXPORT_FAILED";

export type HmlConvertResult =
  | {
      ok: true;
      format: HmlConvertFormat;
      bytes: Uint8Array;
      contentLoss: ContentLossReport;
      verification?: HmlVerificationSummary;
    }
  | {
      ok: false;
      code: HmlConvertErrorCode;
      message?: string;
      verificationFailed?: true;
      recovered?: boolean;
      pageCountBefore?: number | null;
      pageCountAfter?: number | null;
    };

export type HmlConvertPhase = "verifying" | "exporting";

export interface HmlQuickConvertRequest {
  id: number;
  buffer: ArrayBuffer;
  format: HmlConvertFormat;
}

export type HmlQuickConvertWorkerResponse =
  | {
      type: "progress";
      id: number;
      progress: number;
      phase: "runtime" | HmlConvertPhase;
      loadedBytes?: number;
      totalBytes?: number;
    }
  | {
      type: "result";
      id: number;
      bytes: ArrayBuffer;
      contentLoss: ContentLossReport;
      verification?: HmlVerificationSummary;
    }
  | {
      type: "error";
      id: number;
      code: string;
      message?: string;
      verificationFailed?: true;
      recovered?: boolean;
      pageCountBefore?: number | null;
      pageCountAfter?: number | null;
    };

export function isPasswordErrorMessage(message: string): boolean {
  return /password|비밀번호|암호|encrypt|decrypt/i.test(message);
}

export function parseContentLoss(raw: string): ContentLossReport {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid content loss report");
  }
  const record = parsed as Record<string, unknown>;
  if (record.schemaVersion !== 1) throw new Error("Unsupported content loss schema");
  if (record.outputFormat !== "hwp" && record.outputFormat !== "hwpx") {
    throw new Error("Unsupported content loss output format");
  }
  if (typeof record.count !== "number" || !Number.isInteger(record.count) || record.count < 0 || !Array.isArray(record.losses)) {
    throw new Error("Invalid content loss count");
  }
  if (record.losses.length !== record.count) throw new Error("Content loss count mismatch");
  const losses: ContentLossEntry[] = record.losses.map((rawEntry, index) => {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      throw new Error(`Invalid content loss entry ${index}`);
    }
    const entry = rawEntry as Record<string, unknown>;
    if (
      typeof entry.code !== "string"
      || typeof entry.subject !== "string"
      || typeof entry.path !== "string"
      || typeof entry.reason !== "string"
    ) {
      throw new Error(`Invalid content loss entry ${index}`);
    }
    if (entry.resourceId !== undefined && (typeof entry.resourceId !== "number" || !Number.isFinite(entry.resourceId))) {
      throw new Error(`Invalid content loss resourceId ${index}`);
    }
    return {
      code: entry.code,
      subject: entry.subject,
      path: entry.path,
      reason: entry.reason,
      ...(entry.resourceId === undefined ? {} : { resourceId: entry.resourceId }),
    };
  });
  return {
    schemaVersion: 1,
    outputFormat: record.outputFormat,
    count: record.count,
    losses,
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message;
  }
  return String(error);
}

function extractExportBytes(exported: DocumentExport): { bytes: Uint8Array; contentLoss: ContentLossReport } {
  const contentLoss = parseContentLoss(exported.contentLoss());
  const bytes = new Uint8Array(exported.takeBytes());
  return { bytes, contentLoss };
}

/**
 * HWPML 문서 바이트를 HWP 또는 HWPX로 변환한다. HWP는 내보내기 전에 재열기 검증을 통과한 경우에만 바이트를 반환한다.
 */
export function convertHmlDocument(
  input: Uint8Array,
  format: HmlConvertFormat,
  onPhase?: (phase: HmlConvertPhase) => void,
): HmlConvertResult {
  let document: HwpDocument | undefined;
  try {
    document = new HwpDocument(input);
  } catch (error) {
    const message = errorMessage(error);
    return {
      ok: false,
      code: isPasswordErrorMessage(message) ? "ENCRYPTED" : "PARSE_FAILED",
      ...(message ? { message } : {}),
    };
  }
  try {
    if (format === "hwp") {
      onPhase?.("verifying");
      let rawVerification: string;
      try {
        rawVerification = document.exportHwpVerify();
      } catch (error) {
        const message = errorMessage(error);
        return {
          ok: false,
          code: "VERIFICATION_FAILED",
          message,
          verificationFailed: true,
          recovered: false,
          pageCountBefore: null,
          pageCountAfter: null,
        };
      }
      let verification: unknown;
      try {
        verification = JSON.parse(rawVerification);
      } catch (error) {
        return {
          ok: false,
          code: "VERIFICATION_FAILED",
          message: errorMessage(error),
          verificationFailed: true,
          recovered: false,
          pageCountBefore: null,
          pageCountAfter: null,
        };
      }
      const report = verification && typeof verification === "object" ? verification as Record<string, unknown> : undefined;
      const recovered = report?.recovered === true;
      const pageCountBefore = typeof report?.pageCountBefore === "number" ? report.pageCountBefore : null;
      const pageCountAfter = typeof report?.pageCountAfter === "number" ? report.pageCountAfter : null;
      if (!recovered || typeof report?.pageCountBefore !== "number" || pageCountBefore !== pageCountAfter) {
        return {
          ok: false,
          code: "VERIFICATION_FAILED",
          verificationFailed: true,
          recovered,
          pageCountBefore,
          pageCountAfter,
        };
      }
      const bytesLen = typeof report?.bytesLen === "number" ? report.bytesLen : undefined;
      onPhase?.("exporting");
      let exported: DocumentExport | undefined;
      try {
        const current = document.exportHwpWithReport();
        exported = current;
        const { bytes, contentLoss } = extractExportBytes(current);
        return {
          ok: true,
          format,
          bytes,
          contentLoss,
          verification: {
            bytesLen: bytesLen ?? bytes.byteLength,
            pageCountBefore: pageCountBefore as number,
            pageCountAfter: pageCountAfter as number,
            recovered: true,
          },
        };
      } catch (error) {
        return {
          ok: false,
          code: "EXPORT_FAILED",
          message: errorMessage(error),
        };
      } finally {
        exported?.free();
      }
    }

    onPhase?.("exporting");
    let exported: DocumentExport | undefined;
    try {
      const current = document.exportHwpxWithReport();
      exported = current;
      const { bytes, contentLoss } = extractExportBytes(current);
      return { ok: true, format, bytes, contentLoss };
    } catch (error) {
      return {
        ok: false,
        code: "EXPORT_FAILED",
        message: errorMessage(error),
      };
    } finally {
      exported?.free();
    }
  } finally {
    document.free();
  }
}
