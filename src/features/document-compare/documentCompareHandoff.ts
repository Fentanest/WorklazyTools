import type { AppLanguage } from "../../i18n/languages";
import type { DocumentCompareOptions, DocumentFilePair } from "./documentCompareClient";
import type { DocumentCompareSessionValue, DocumentPairResult } from "./documentCompareSession";
import type { WideTableLayoutMode } from "../word-compare/tableViewConfig";
import { documentFileKey, stripDocumentExtension } from "./filePairs.ts";

type CompareSettings = Pick<DocumentCompareSessionValue,
  "webOutput" | "excelOutput" | "trackedOutput" | "excelTableSheetScope" | "rewriteRevisionAuthor" | "revisionAuthor" |
  "formattingMask" | "formatting" | "ignoreAutoNumbering" | "tables" | "metadata">;

type TransferResult = Omit<DocumentPairResult, "reportUrl" | "trackedUrl" | "originalBeforeUrl" | "originalAfterUrl">;

export interface DocumentCompareSnapshot extends CompareSettings {
  beforeFiles: File[];
  afterFiles: File[];
  passwords: Record<string, string>;
  results: TransferResult[];
  /** Display-only wide-table preference carried across the results handoff when known. */
  wideTableLayoutMode?: WideTableLayoutMode;
  /** Originating URL to restore when leaving an isolated page-view document via Back. */
  returnUrl?: string;
}

export function createDocumentCompareSnapshot(
  session: DocumentCompareSessionValue,
  options?: { returnUrl?: string },
): DocumentCompareSnapshot {
  const { beforeFiles, afterFiles, passwords, webOutput, excelOutput, trackedOutput, excelTableSheetScope,
    rewriteRevisionAuthor, revisionAuthor, formattingMask, formatting, ignoreAutoNumbering, tables, metadata, wideTableLayoutMode } = session;
  const results = session.results.map(pair => {
    const { reportUrl, trackedUrl, originalBeforeUrl, originalAfterUrl, ...data } = pair;
    return data;
  });
  return {
    beforeFiles, afterFiles, passwords, webOutput, excelOutput, trackedOutput, excelTableSheetScope,
    rewriteRevisionAuthor, revisionAuthor, formattingMask, formatting, ignoreAutoNumbering, tables, metadata, results, wideTableLayoutMode,
    ...(options?.returnUrl ? { returnUrl: options.returnUrl } : {}),
  };
}

export function comparisonPair(snapshot: Pick<DocumentCompareSnapshot, "beforeFiles" | "afterFiles" | "passwords">, index: number): DocumentFilePair {
  const beforeFile = snapshot.beforeFiles[index];
  const afterFile = snapshot.afterFiles[index];
  return {
    beforeFile, afterFile,
    beforePassword: snapshot.passwords[documentFileKey(beforeFile)] || undefined,
    afterPassword: snapshot.passwords[documentFileKey(afterFile)] || undefined,
  };
}

export function documentCompareOptions(settings: CompareSettings): DocumentCompareOptions {
  return {
    formatting: settings.formatting,
    formattingMask: settings.formattingMask,
    ignoreAutoNumbering: settings.ignoreAutoNumbering,
    tables: settings.tables,
    metadata: settings.metadata,
    trackedDocument: settings.trackedOutput,
    rewriteRevisionAuthor: settings.trackedOutput && settings.rewriteRevisionAuthor,
    revisionAuthor: settings.revisionAuthor.trim() || "Worklazy Tools",
  };
}

export type TrackedArtifactFormat = "docx" | "hwp" | "hwpx";

export function trackedArtifact(
  buffer: ArrayBuffer | undefined,
  pairNumber: number,
  beforeName: string,
  afterName: string,
  language: AppLanguage,
  format: TrackedArtifactFormat = "docx",
) {
  if (!buffer) return { trackedStatus: "unavailable" as const, trackedFormat: format };
  const base = `${pairNumber}_${stripDocumentExtension(beforeName)}_vs_${stripDocumentExtension(afterName)}`.replace(/[\\/:*?"<>|]/g, "_");
  const suffix = language === "en" ? "redline" : "변경표시";
  const artifact = format === "hwp"
    ? { type: "application/x-hwp", extension: "hwp", label: language === "en" ? "HWP redline document" : "한글 변경 표시 문서" }
    : format === "hwpx"
      ? { type: "application/hwp+zip", extension: "hwpx", label: language === "en" ? "HWPX redline document" : "한글 변경 표시 문서" }
      : {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        extension: "docx",
        label: language === "en" ? "Tracked Word file" : "Word 변경 추적",
      };
  const trackedBlob = new Blob([buffer], { type: artifact.type });
  return {
    trackedBlob,
    trackedUrl: URL.createObjectURL(trackedBlob),
    trackedFileName: format === "docx"
      ? `${base.slice(0, 120)}_${language === "en" ? "tracked-changes" : "변경추적"}.docx`
      : `${base.slice(0, 120)}_${suffix}.${artifact.extension}`,
    trackedLabel: artifact.label,
    trackedFormat: format,
    trackedStatus: "ready" as const,
  };
}

export function restoreDocumentCompareResults(snapshot: DocumentCompareSnapshot): DocumentPairResult[] {
  return snapshot.results.map(pair => ({
    ...pair,
    originalBeforeUrl: URL.createObjectURL(snapshot.beforeFiles[pair.pairNumber - 1]),
    originalAfterUrl: URL.createObjectURL(snapshot.afterFiles[pair.pairNumber - 1]),
    reportUrl: pair.reportBlob ? URL.createObjectURL(pair.reportBlob) : undefined,
    trackedUrl: pair.trackedBlob ? URL.createObjectURL(pair.trackedBlob) : undefined,
  }));
}

export async function resumePendingTrackedResults(
  snapshot: DocumentCompareSnapshot,
  language: AppLanguage,
  signal: AbortSignal,
  update: DocumentCompareSessionValue["updateResult"],
) {
  const pending = snapshot.results.filter(pair => pair.trackedStatus === "pending");
  let completed = false;
  try {
    const { compareDocumentFilePairs } = await import("./documentCompareClient");
    signal.throwIfAborted();
    await compareDocumentFilePairs(pending.map(pair => comparisonPair(snapshot, pair.pairNumber - 1)),
      documentCompareOptions(snapshot), undefined, language, signal, {
        onTracked: (index, buffer, warnings, format) => {
          const pair = pending[index];
          if (!signal.aborted) update(pair.pairNumber, current => ({
            ...current,
            result: { ...current.result, warnings: [...new Set([...current.result.warnings, ...warnings])] },
            ...trackedArtifact(buffer, current.pairNumber, current.result.beforeName, current.result.afterName, language, format),
          }));
        },
      });
    completed = true;
  } finally {
    if (!signal.aborted) for (const pair of pending) {
      update(pair.pairNumber, current => current.trackedStatus === "pending" ? { ...current, trackedStatus: completed ? undefined : "unavailable" } : current);
    }
  }
}
