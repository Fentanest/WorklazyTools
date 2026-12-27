/// <reference lib="webworker" />

import {
  isPreflightError,
  PreflightError,
  type LocalizedText,
  type PreflightDocument,
  type PreflightResult,
  type PreflightWorkerRequest,
  type PreflightWorkerResponse,
} from "../types.ts";
import { runPreflightAudit } from "../detectors/runPreflightAudit.ts";
import { parseDocDocument } from "../parsers/docParser.ts";
import { parseDocxDocument } from "../parsers/docxParser.ts";
import { parseHwpxDocument } from "../parsers/hwpxParser.ts";
import { sniffPreflightFormat, validateDocumentPairFamily } from "../parsers/formatSniffer.ts";
import { patchDocxDocument } from "../patchers/docxPatcher.ts";
import { patchHwpxDocument } from "../patchers/hwpxPatcher.ts";

const scope = self as unknown as DedicatedWorkerGlobalScope;

function post(response: PreflightWorkerResponse) {
  scope.postMessage(response);
}

function progress(id: number, phase: "sniff" | "parse" | "audit" | "patch" | "verify", percent: number, ko: string, en: string) {
  post({ id, type: "progress", progress: { phase, percent, message: { ko, en } } });
}

function errorResponse(id: number, reason: unknown): PreflightWorkerResponse {
  if (isPreflightError(reason)) {
    return { id, type: "error", code: reason.code, localizedMessage: reason.localizedMessage, ...(reason.detail ? { detail: reason.detail } : {}) };
  }
  const detail = reason instanceof Error ? reason.message : String(reason);
  const localizedMessage: LocalizedText = {
    ko: "문서를 처리하는 중 오류가 발생했습니다.",
    en: "An error occurred while processing the document.",
  };
  return { id, type: "error", code: "PARSE_FAILED", localizedMessage, detail };
}

async function parseMainOrRoute(
  id: number,
  fileName: string,
  buffer: ArrayBuffer,
  password: string | undefined,
): Promise<{ document?: PreflightDocument; route?: "hwp" | "hwpx-encrypted" }> {
  const bytes = new Uint8Array(buffer);
  progress(id, "sniff", 10, "문서 형식을 확인하는 중입니다.", "Checking the document format.");
  const sniff = await sniffPreflightFormat(bytes, fileName);
  if (sniff.actualFormat === "hwp") {
    post({ id, type: "needs-hwp-worker", format: "hwp" });
    return { route: "hwp" };
  }
  if (sniff.actualFormat === "hwpx" && sniff.encrypted) {
    post({ id, type: "needs-hwp-worker", format: "hwpx-encrypted" });
    return { route: "hwpx-encrypted" };
  }
  progress(id, "parse", 35, "문서를 읽는 중입니다.", "Reading the document.");
  let document: PreflightDocument;
  if (sniff.actualFormat === "docx") document = await parseDocxDocument(bytes, fileName, password ? { password } : {});
  else if (sniff.actualFormat === "hwpx") document = await parseHwpxDocument(bytes, fileName);
  else document = await parseDocDocument(bytes, fileName);
  progress(id, "parse", 65, "문서 구조를 정리했습니다.", "Document structure extracted.");
  return { document };
}

scope.onmessage = async (event: MessageEvent<PreflightWorkerRequest>) => {
  const request = event.data;
  const id = typeof request?.id === "number" ? request.id : 0;
  try {
    if (!request || typeof request.id !== "number") throw new PreflightError("PARSE_FAILED", { ko: "잘못된 작업 요청입니다.", en: "Invalid worker request." });
    if (request.type === "parse") {
      const parsed = await parseMainOrRoute(request.id, request.fileName, request.bytes, request.password);
      if (parsed.document) post({ id: request.id, type: "parsed", document: parsed.document });
      return;
    }
    if (request.type === "audit") {
      progress(request.id, "audit", 40, "점검을 실행하는 중입니다.", "Running the audit.");
      const result = runPreflightAudit(request.document, request.options, request.predecessorDocument);
      post({ id: request.id, type: "audited", result });
      return;
    }
    if (request.type === "parse-and-audit") {
      const main = await parseMainOrRoute(request.id, request.fileName, request.bytes, request.password);
      if (main.route) return;
      if (!main.document) throw new PreflightError("PARSE_FAILED", { ko: "본 문서를 읽지 못했습니다.", en: "The main document could not be parsed." });
      let predecessor: PreflightDocument | undefined;
      if (request.predecessorFileName && request.predecessorBytes) {
        const predParsed = await parseMainOrRoute(request.id, request.predecessorFileName, request.predecessorBytes, request.predecessorPassword);
        if (predParsed.route) return;
        predecessor = predParsed.document;
        if (predecessor) validateDocumentPairFamily(main.document.actualFormat, predecessor.actualFormat);
      }
      progress(request.id, "audit", 70, "점검을 실행하는 중입니다.", "Running the audit.");
      const result: PreflightResult = runPreflightAudit(main.document, request.options, predecessor);
      post({ id: request.id, type: "audited", result });
      return;
    }
    if (request.type === "patch") {
      progress(request.id, "patch", 20, "문서를 수정하는 중입니다.", "Patching the document.");
      const format = request.document.actualFormat;
      const bytes = new Uint8Array(request.bytes);
      let outcome;
      if (format === "hwpx") outcome = await patchHwpxDocument(bytes, request.document, request.plan);
      else if (format === "docx") outcome = await patchDocxDocument(bytes, request.document, request.plan, request.password ? { password: request.password } : {});
      else {
        throw new PreflightError(
          "UNSUPPORTED_PATCH_FORMAT",
          { ko: "이 문서 형식은 자동 수정을 지원하지 않습니다.", en: "This document format does not support automatic patching." },
          format,
        );
      }
      progress(request.id, "verify", 95, "수정 결과를 검증했습니다.", "Patched archive verified.");
      post({ id: request.id, type: "patched", outcome });
      return;
    }
    throw new PreflightError("PARSE_FAILED", { ko: "알 수 없는 작업 유형입니다.", en: "Unknown worker operation." });
  } catch (reason) {
    post(errorResponse(id, reason));
  }
};
