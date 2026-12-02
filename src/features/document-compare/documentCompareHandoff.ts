import type { AppLanguage } from "../../i18n/languages";
import type { DocumentCompareOptions, DocumentFilePair } from "./documentCompareClient";
import type { DocumentCompareSessionValue, DocumentPairResult } from "./documentCompareSession";
import { documentFileKey, stripDocumentExtension } from "./filePairs";

type CompareSettings = Pick<DocumentCompareSessionValue,
  "webOutput" | "excelOutput" | "trackedOutput" | "rewriteRevisionAuthor" | "revisionAuthor" |
  "formattingMask" | "formatting" | "tables" | "metadata">;

type TransferResult = Omit<DocumentPairResult, "reportUrl" | "trackedUrl" | "originalBeforeUrl" | "originalAfterUrl">;

export interface DocumentCompareSnapshot extends CompareSettings {
  beforeFiles: File[];
  afterFiles: File[];
  passwords: Record<string, string>;
  results: TransferResult[];
}

export function createDocumentCompareSnapshot(session: DocumentCompareSessionValue): DocumentCompareSnapshot {
  const { beforeFiles, afterFiles, passwords, webOutput, excelOutput, trackedOutput,
    rewriteRevisionAuthor, revisionAuthor, formattingMask, formatting, tables, metadata } = session;
  const results = session.results.map(pair => {
    const { reportUrl, trackedUrl, originalBeforeUrl, originalAfterUrl, ...data } = pair;
    return data;
  });
  return { beforeFiles, afterFiles, passwords, webOutput, excelOutput, trackedOutput,
    rewriteRevisionAuthor, revisionAuthor, formattingMask, formatting, tables, metadata, results };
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
    tables: settings.tables,
    metadata: settings.metadata,
    trackedDocument: settings.trackedOutput,
    rewriteRevisionAuthor: settings.trackedOutput && settings.rewriteRevisionAuthor,
    revisionAuthor: settings.revisionAuthor.trim() || "Worklazy Tools",
  };
}

export function trackedArtifact(buffer: ArrayBuffer | undefined, pairNumber: number, beforeName: string, afterName: string, language: AppLanguage) {
  if (!buffer) return { trackedStatus: "unavailable" as const };
  const base = `${pairNumber}_${stripDocumentExtension(beforeName)}_vs_${stripDocumentExtension(afterName)}`.replace(/[\\/:*?"<>|]/g, "_");
  const trackedBlob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  return {
    trackedBlob,
    trackedUrl: URL.createObjectURL(trackedBlob),
    trackedFileName: `${base.slice(0, 120)}_${language === "en" ? "tracked-changes" : "변경추적"}.docx`,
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
        onTracked: (index, buffer, warnings) => {
          const pair = pending[index];
          if (!signal.aborted) update(pair.pairNumber, current => ({
            ...current,
            result: { ...current.result, warnings: [...new Set([...current.result.warnings, ...warnings])] },
            ...trackedArtifact(buffer, current.pairNumber, current.result.beforeName, current.result.afterName, language),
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
