import { normalizeFormattingMask, defaultFormattingMask } from "./formattingMask.ts";
import type { WordComparisonEvents, WordCompareOptions, WordWorkerPairResult } from "../word-compare/wordWorkerClient.ts";
import { compareWordFilePairs, extractWordDocumentModel } from "../word-compare/wordWorkerClient.ts";
import type { HwpCompareOptions } from "../hwp-compare/hwpWorkerClient.ts";
import { compareHwpFilePairs, extractHwpDocumentModel } from "../hwp-compare/hwpWorkerClient.ts";
import { normalizeCrossComparisonModel } from "./crossDocumentNormalize.ts";
import { compareDocumentModels, type ComparisonModel } from "./documentComparison.ts";
import { screenResult } from "./screenResult.ts";
import { sniffDocumentFormat, validateDocumentPairFormats, type DocumentFormat, type DocumentPairFormat } from "./documentFormat.ts";

export interface DocumentFilePair {
  beforeFile: File;
  afterFile: File;
  beforePassword?: string;
  afterPassword?: string;
}

export interface DocumentCompareOptions extends HwpCompareOptions, WordCompareOptions {
  ignoreAutoNumbering?: boolean;
}

interface InspectedPair extends DocumentFilePair {
  index: number;
  formats: DocumentPairFormat;
}

interface ComparisonGroup {
  family: "word" | "hwp" | "cross";
  native: boolean;
  pairs: InspectedPair[];
}

export function crossComparisonOptions(options: DocumentCompareOptions): DocumentCompareOptions {
  return {
    ...options,
    formattingMask: { ...defaultFormattingMask },
    requestedFormattingMask: undefined,
    formatting: false,
    tables: options.tables,
    metadata: false,
  };
}

export async function compareDocumentFilePairs(
  pairs: DocumentFilePair[],
  options: DocumentCompareOptions,
  onProgress?: (progress: number, message: string) => void,
  language: "ko" | "en" = "ko",
  signal?: AbortSignal,
  events?: WordComparisonEvents,
) {
  const inspected = await inspectPairs(pairs, language, signal);
  const indexedResults = new Map<number, WordWorkerPairResult>();
  const groups: ComparisonGroup[] = ([
    { family: "cross", native: true, pairs: inspected.filter((pair) => pair.formats.family === "cross") },
    { family: "word", native: false, pairs: inspected.filter((pair) => pair.formats.trackedDocxEligible) },
    { family: "word", native: true, pairs: inspected.filter((pair) => pair.formats.family === "word" && !pair.formats.trackedDocxEligible) },
    { family: "hwp", native: true, pairs: inspected.filter((pair) => pair.formats.family === "hwp") },
  ] as ComparisonGroup[]).filter((group) => group.pairs.length);
  let completed = 0;

  for (const group of groups) {
    if (signal?.aborted) throw cancelled(language);
    const base = (completed / pairs.length) * 100;
    const share = (group.pairs.length / pairs.length) * 100;
    const progress = (value: number, message: string) => onProgress?.(base + (value / 100) * share, message);
    const applied = formattingScopeForPair(!group.native, options);
    // A native pair with a narrowed formatting mask says the mask applies to DOCX only (once, before it is shown).
    const warned = new WeakSet<object>();
    const nativeWarning = (result: WordWorkerPairResult["result"]) => {
      if (!group.native || warned.has(result) || !Object.values(normalizeFormattingMask(options.formattingMask)).some(enabled=>!enabled)) return;
      warned.add(result);
      result.warnings.push(language === "en" ? "Detailed formatting groups apply to DOCX pairs only. This pair uses the full native formatting scope when formatting is enabled." : "세부 서식 선택은 DOCX 쌍에만 적용됩니다. 이 문서 쌍은 서식 비교를 켜면 기존의 전체 서식 범위로 비교합니다.");
    };
    if (group.family === "cross") {
      const ignoreAutoNumbering = options.ignoreAutoNumbering ?? true;
      const extractOptions = { formatting: false, tables: options.tables, metadata: false };
      const crossOptions = crossComparisonOptions(options);
      for (const [position, pair] of group.pairs.entries()) {
        progress((position / group.pairs.length) * 100, language === "en"
          ? `Comparing ${pair.beforeFile.name} and ${pair.afterFile.name} by text…`
          : `${pair.beforeFile.name}과 ${pair.afterFile.name}의 글자를 비교하는 중…`);
        const [beforeModel, afterModel] = await Promise.all([
          extractModel(pair.beforeFile, pair.beforePassword, pair.formats.before, extractOptions, language, signal),
          extractModel(pair.afterFile, pair.afterPassword, pair.formats.after, extractOptions, language, signal),
        ]);
        const comparison = compareDocumentModels(
          pair.beforeFile.name,
          pair.afterFile.name,
          normalizeCrossComparisonModel(beforeModel, { ignoreAutoNumbering }),
          normalizeCrossComparisonModel(afterModel, { ignoreAutoNumbering }),
          crossOptions,
          language,
        );
        const result = screenResult(comparison);
        result.warnings.push(language === "en"
          ? "Word and HWP documents were compared by body text and table text only. Formatting, images, tracked-change files, and Original Page View are unavailable."
          : "Word와 HWP 문서는 글자와 표 글자만 비교했습니다. 서식·그림·변경 추적 파일·원본 쪽 보기는 지원하지 않습니다.");
        const entry: WordWorkerPairResult = { result };
        indexedResults.set(pair.index, entry);
        events?.onScreen?.(pair.index, result);
        events?.onTracked?.(pair.index, undefined, [], undefined);
        progress(((position + 1) / group.pairs.length) * 100, language === "en"
          ? `Text comparison ready for ${pair.beforeFile.name} ↔ ${pair.afterFile.name}`
          : `${pair.beforeFile.name} ↔ ${pair.afterFile.name} 글자 비교 완료`);
      }
      completed += group.pairs.length;
      continue;
    }
    // Events carry the caller's pair index; screen results of groups without a separate tracked pass arrive with the group.
    const forward: WordComparisonEvents | undefined = events && {
      onScreen: (index, result) => { nativeWarning(result); events.onScreen?.(group.pairs[index].index, result); },
      onTracked: (index, buffer, warnings, format) => events.onTracked?.(group.pairs[index].index, buffer, warnings, format),
    };
    const results = group.family === "word"
      ? await compareWordFilePairs(group.pairs.map(({ beforeFile, afterFile }) => ({ beforeFile, afterFile })), applied, progress, language, signal, forward)
      : await compareHwpFilePairs(group.pairs.map(({ beforeFile, afterFile, beforePassword, afterPassword }) => ({ beforeFile, afterFile, beforePassword, afterPassword })), applied, progress, language, signal);
    results.forEach((result, resultIndex) => {
      nativeWarning(result.result);
      indexedResults.set(group.pairs[resultIndex].index, result);
      if (group.family === "hwp") {
        const pairIndex = group.pairs[resultIndex].index;
        events?.onScreen?.(pairIndex, result.result);
        // The HWP worker already put any redline failure warning into the screen result once.
        if (options.trackedDocument) events?.onTracked?.(pairIndex, result.trackedBuffer, [], result.trackedFormat);
      }
    });
    completed += group.pairs.length;
  }
  return pairs.map((_, index) => indexedResults.get(index)!);
}

function extractModel(
  file: File,
  password: string | undefined,
  format: DocumentFormat,
  options: { formatting: boolean; tables: boolean; metadata: boolean },
  language: "ko" | "en",
  signal?: AbortSignal,
): Promise<ComparisonModel> {
  if (format === "docx" || format === "doc") {
    return extractWordDocumentModel(file, options, undefined, language, signal);
  }
  if (format === "hwp" || format === "hwpx") {
    return extractHwpDocumentModel(file, password, options, undefined, language, signal);
  }
  throw new Error(language === "en" ? "The actual file format could not be identified." : "파일의 실제 형식을 확인할 수 없습니다.");
}

export async function inspectPairs(
  pairs: DocumentFilePair[],
  language: "ko" | "en",
  signal?: AbortSignal,
) {
  const inspected: InspectedPair[] = [];
  for (let index = 0; index < pairs.length; index += 1) {
    if (signal?.aborted) throw cancelled(language);
    const pair = pairs[index];
    const [beforeBuffer, afterBuffer] = await Promise.all([pair.beforeFile.arrayBuffer(), pair.afterFile.arrayBuffer()]);
    try {
      inspected.push({
        ...pair,
        index,
        formats: validateDocumentPairFormats(
          sniffDocumentFormat(beforeBuffer),
          sniffDocumentFormat(afterBuffer),
          language,
        ),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(language === "en" ? `Document pair ${index + 1}: ${detail}` : `${index + 1}번 문서 쌍: ${detail}`);
    }
  }
  return inspected;
}

function cancelled(language: "ko" | "en") {
  return new DOMException(language === "en" ? "Document comparison was cancelled." : "문서 비교를 취소했습니다.", "AbortError");
}

export function formattingScopeForPair(docxPair:boolean, options:DocumentCompareOptions):DocumentCompareOptions {
  const requested=normalizeFormattingMask(options.formattingMask);
  return {...options,formattingMask:docxPair?requested:{...defaultFormattingMask},requestedFormattingMask:docxPair?undefined:requested};
}
