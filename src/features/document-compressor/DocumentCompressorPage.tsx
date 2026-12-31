import { AlertTriangle, CheckCircle2, Download, FileText, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { useMemoryHandoff } from "../../components/AppShell";
import { OperationProgress } from "../../components/OperationProgress";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { ToolIntro } from "../../components/ToolIntro";
import { FileDropZone, FileList, PageHeader, PrimaryButton, formatBytes } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { UtilityField, UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard } from "../../components/UtilitySurface";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { useUnsavedWorkGuard } from "../../app/toolState";
import { workDeskStore } from "../../app/workDeskStore";
import type { RetentionNextTarget } from "../../app/workDeskTypes";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { useTranslation } from "react-i18next";
import { featureMessage } from "../../i18n/featureMessages";
import { localizedPath } from "../../i18n/languages";
import { useAppLanguage } from "../../i18n/routing";
import { createOwnedPdfPageRenderer } from "./browserPdfRenderer.ts";
import { createOwnedPdfTextVerifier } from "./browserPdfVerifier.ts";
import { analyzeInWorker, compressPdfInWorker, compressZipInWorker, type WorkerJob } from "./documentCompressorClient.ts";
import { compressPdfSecondStage, verifyCompressedPdfTextIntegrity } from "./pdfCompression.ts";
import {
  DETECTED_PROPERTY_LABELS,
  DocumentCompressorError,
  MAX_INPUT_BYTES,
  MAX_TARGET_MB,
  MIN_TARGET_MB,
  TARGET_PRESETS_MB,
  isAbortError,
  legacyFormatGuidance,
  validateTargetBytes,
  type CompressionResult,
  type DocumentCompressorFormat,
  type LegacyDocumentFormat,
  type SizeAnalysis,
  type SkippedCategory,
  type TargetPreset,
} from "./types.ts";

function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function mimeForFormat(format: DocumentCompressorFormat): string {
  if (format === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (format === "pptx") return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  if (format === "xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (format === "hwpx") return "application/hwp+zip";
  return "application/pdf";
}

function outputNameFor(sourceName: string, format: DocumentCompressorFormat, language: "ko" | "en"): string {
  const base = (sourceName.split(/[\\/]/u).pop() ?? sourceName)
    .replace(/\.[^.]+$/u, "")
    .replace(/[\\/:*?"<>|]+/gu, "-")
    .trim() || "document";
  return `${base}-${language === "en" ? "compressed" : "압축"}.${format}`;
}

function skippedCategoryLabel(category: SkippedCategory, L: (ko: string, en: string) => string): string {
  switch (category) {
    case "vector": return L("벡터 이미지(EMF·WMF·SVG)", "Vector images (EMF/WMF/SVG)");
    case "animated-gif": return L("애니메이션 GIF", "Animated GIF");
    case "cmyk-jpeg": return L("CMYK JPEG", "CMYK JPEG");
    case "chart": return L("차트 XML", "Chart XML");
    case "embedded-object": return L("내장 개체", "Embedded objects");
    case "audio-video": return L("오디오·비디오", "Audio/video");
    case "non-raster-media": return L("기타 비래스터 미디어", "Other non-raster media");
    case "unreadable-image": return L("읽지 못한 그림", "Unreadable images");
    case "pdf-ineligible-colorspace": return L("색상 공간이 다른 PDF 이미지", "PDF images with another color space");
    case "pdf-ineligible-filter": return L("지원하지 않는 압축 방식의 PDF 이미지", "PDF images with an unsupported filter");
    case "pdf-ineligible-bits": return L("8비트가 아닌 PDF 이미지", "PDF images that are not 8-bit");
    case "pdf-masked-image": return L("투명 마스크가 있는 PDF 이미지", "PDF images with a mask");
    case "pdf-small-image": return L("보존한 작은 PDF 이미지", "Preserved small PDF images");
    default: return L("처리하지 못한 PDF 이미지", "Unprocessed PDF images");
  }
}

function unmetReasonLabel(code: string, fallback: string, L: (ko: string, en: string) => string): string {
  if (code === "low-image-share") return L("삽입 그림 비중이 작아 목표에 못 미쳤습니다", "Images make up a small share of this file, so the target was not reached.");
  if (code === "opaque-png-heavy") return L("불투명 PNG 사진 비중이 높아 형식 유지 방식으로는 목표에 못 미쳤습니다", "Opaque PNG photos make up a large share, so format-preserving compression could not reach the target.");
  if (code === "vector-or-embedded-heavy") return L("줄이지 못한 벡터·내장 개체 비중이 높습니다", "Vector graphics and embedded objects that cannot be reduced make up a large share.");
  if (code === "target-too-small") return L("현재 형식을 유지한 압축으로는 목표 용량에 도달하지 못했습니다", "Format-preserving compression could not reach this target size.");
  return fallback;
}

function hiddenCountsText(format: DocumentCompressorFormat, counts: { notesSlides: number; comments: number; hiddenSheets: number }, L: (ko: string, en: string) => string): string {
  if (format === "pptx") {
    return L(`발표자 노트 ${counts.notesSlides}개 · 메모 ${counts.comments}개`, `Speaker notes: ${counts.notesSlides} · Comments: ${counts.comments}`);
  }
  return L(`메모 ${counts.comments}개 · 숨긴 시트 ${counts.hiddenSheets}개`, `Comments: ${counts.comments} · Hidden sheets: ${counts.hiddenSheets}`);
}

export function DocumentCompressorPage() {
  const language = useAppLanguage();
  const { t: ht } = useTranslation("common");
  const L = (ko: string, en: string) => language === "en" ? en : ko;
  const sender = useMemoryHandoff();
  const operation = useOperationProgress();
  const [file, setFile] = useState<File | null>(null);
  const [fileBytes, setFileBytes] = useState<Uint8Array | null>(null);
  const [analysis, setAnalysis] = useState<SizeAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState("");
  const [legacy, setLegacy] = useState<{ format: LegacyDocumentFormat; path: string; receiver: "hwp-editor" | "office-editor" } | null>(null);
  const [targetPreset, setTargetPreset] = useState<TargetPreset>("10");
  const [customTargetMb, setCustomTargetMb] = useState("10");
  const [stripProperties, setStripProperties] = useState(false);
  const [clearAuthors, setClearAuthors] = useState(true);
  const [clearAppProperties, setClearAppProperties] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CompressionResult | null>(null);
  const [resultFile, setResultFile] = useState<File | null>(null);
  const [resultUrl, setResultUrl] = useState("");
  const [presetSaved, setPresetSaved] = useState(false);
  const [saved, setSaved] = useState(false);
  const [pdfConsent, setPdfConsent] = useState(false);
  const [pdfSecondBusy, setPdfSecondBusy] = useState(false);
  const [pdfSecondError, setPdfSecondError] = useState("");
  const [pdfSecondApplied, setPdfSecondApplied] = useState(false);

  const generation = useRef(0);
  const analyzeJob = useRef<WorkerJob<SizeAnalysis> | undefined>(undefined);
  const compressJob = useRef<WorkerJob<unknown> | undefined>(undefined);
  const activeAbort = useRef<AbortController | undefined>(undefined);
  const resultUrlRef = useRef("");

  const revokeResultUrl = () => {
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current);
      resultUrlRef.current = "";
    }
    setResultUrl("");
  };

  const cancelWork = () => {
    generation.current += 1;
    analyzeJob.current?.cancel();
    compressJob.current?.cancel();
    analyzeJob.current = undefined;
    compressJob.current = undefined;
    activeAbort.current?.abort();
    activeAbort.current = undefined;
    setAnalyzing(false);
    setBusy(false);
    setPdfSecondBusy(false);
    operation.reset();
  };

  useEffect(() => () => {
    generation.current += 1;
    analyzeJob.current?.cancel();
    compressJob.current?.cancel();
    activeAbort.current?.abort();
    if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
  }, []);

  const clearResultState = () => {
    revokeResultUrl();
    setResult(null);
    setResultFile(null);
    setPresetSaved(false);
    setSaved(false);
    setPdfConsent(false);
    setPdfSecondError("");
    setPdfSecondApplied(false);
  };

  const errorMessage = (caught: unknown): string => {
    if (caught instanceof DocumentCompressorError) {
      if (caught.code === "legacy-format" && caught.legacyFormat) {
        setLegacy(legacyFormatGuidance(caught.legacyFormat));
        return caught.legacyFormat === "hwp"
          ? L("구형 HWP 파일은 지원하지 않습니다. 한글 에디터에서 .hwpx로 변환한 뒤 다시 시도해 주세요.", "Legacy HWP files are not supported. Convert the file to .hwpx in the HWP editor and try again.")
          : L("구형 Office 파일은 지원하지 않습니다. Office 에디터에서 .docx/.pptx/.xlsx로 변환한 뒤 다시 시도해 주세요.", "Legacy Office files are not supported. Convert the file to .docx, .pptx or .xlsx in the Office editor and try again.");
      }
      if (caught.code === "file-too-large") return L("100 MiB 이하 파일만 처리할 수 있습니다.", "Files must be no larger than 100 MiB.");
      if (caught.code === "encrypted") return L("암호화되었거나 권한 제한이 있는 문서는 처리할 수 없습니다. 암호를 해제한 사본을 선택해 주세요.", "Encrypted or permission-restricted documents cannot be processed. Choose an unlocked copy.");
      if (caught.code === "unsupported-format") return L("지원하지 않는 문서 형식입니다. DOCX, PPTX, XLSX, HWPX, PDF 파일만 압축할 수 있습니다.", "This document format is not supported. Only DOCX, PPTX, XLSX, HWPX and PDF files can be compressed.");
      if (caught.code === "damaged") return L("문서가 손상되었거나 열 수 없습니다. 원본 파일을 확인해 주세요.", "The document is damaged or could not be opened. Check the original file.");
      if (caught.code === "invalid-target") return L("목표 용량은 0.1~100 MB 범위에서 입력해 주세요.", "Enter a target size between 0.1 and 100 MB.");
      if (caught.code === "verification-failed") return L("압축 결과의 자가검증을 통과하지 못해 다운로드를 막았습니다. 원본 파일은 변경되지 않았습니다.", "The compressed result failed self-verification, so download was blocked. Your original file was not changed.");
    }
    return L("문서를 압축하지 못했습니다. 다른 파일이나 더 큰 목표 용량으로 다시 시도해 주세요.", "Could not compress the document. Try another file or a larger target size.");
  };

  function applyResult(next: CompressionResult, source: File) {
    clearResultState();
    setResult(next);
    const mime = mimeForFormat(next.format);
    const buffer = exactArrayBuffer(next.bytes);
    const nextFile = new File([buffer], outputNameFor(source.name, next.format, language), { type: mime });
    setResultFile(nextFile);
    const url = URL.createObjectURL(new Blob([buffer], { type: mime }));
    resultUrlRef.current = url;
    setResultUrl(url);
  }

  async function loadIncomingFile(incoming: File) {
    generation.current += 1;
    analyzeJob.current?.cancel();
    compressJob.current?.cancel();
    analyzeJob.current = undefined;
    compressJob.current = undefined;
    activeAbort.current?.abort();
    activeAbort.current = undefined;
    operation.reset();
    clearResultState();
    setAnalysis(null);
    setFileBytes(null);
    setError("");
    setLegacy(null);
    setAnalyzing(false);
    setBusy(false);
    setPdfSecondBusy(false);
    setStripProperties(false);
    setClearAuthors(true);
    setClearAppProperties(false);
    if (incoming.size > MAX_INPUT_BYTES) {
      setFile(incoming);
      setError(L("100 MiB 이하 파일만 처리할 수 있습니다.", "Files must be no larger than 100 MiB."));
      return;
    }
    setFile(incoming);
    setAnalyzing(true);
    const currentGeneration = generation.current;
    try {
      const bytes = new Uint8Array(await incoming.arrayBuffer());
      if (currentGeneration !== generation.current) return;
      setFileBytes(bytes);
      const job = analyzeInWorker(bytes, incoming.name);
      analyzeJob.current = job;
      const nextAnalysis = await job.promise;
      if (currentGeneration !== generation.current) return;
      analyzeJob.current = undefined;
      setAnalysis(nextAnalysis);
    } catch (caught) {
      if (currentGeneration !== generation.current) return;
      analyzeJob.current = undefined;
      if (isAbortError(caught)) return;
      setError(errorMessage(caught));
    } finally {
      if (currentGeneration === generation.current) setAnalyzing(false);
    }
  }

  function resetFile() {
    generation.current += 1;
    analyzeJob.current?.cancel();
    compressJob.current?.cancel();
    activeAbort.current?.abort();
    analyzeJob.current = undefined;
    compressJob.current = undefined;
    activeAbort.current = undefined;
    operation.reset();
    clearResultState();
    setFile(null);
    setFileBytes(null);
    setAnalysis(null);
    setAnalyzing(false);
    setBusy(false);
    setPdfSecondBusy(false);
    setError("");
    setLegacy(null);
  }

  const handoffEpoch = useRef(0);
  const handoff = useHandoffReceiver("document-compressor", {
    kind: "inspection",
    invalidate: () => {
      handoffEpoch.current++;
      resetFile();
    },
    receive: async (entry, context) => {
      const epoch = ++handoffEpoch.current;
      const incoming = entry.files[0];
      if (entry.files.length !== 1 || !acceptsFile("document-compressor", incoming)) {
        return { status: "rejected", accepted: [], rejected: entry.files.map(file => ({ file, reasonCode: "inspection" })) };
      }
      try {
        await loadIncomingFile(incoming);
        if (context.signal.aborted || epoch !== handoffEpoch.current) return { status: "cancelled", accepted: [], rejected: [] };
        return { status: "accepted", accepted: [incoming], rejected: [] };
      } catch {
        if (context.signal.aborted || epoch !== handoffEpoch.current) return { status: "cancelled", accepted: [], rejected: [] };
        return { status: "rejected", accepted: [], rejected: [{ file: incoming, reasonCode: "read" }] };
      }
    },
  });

  const targetMb = targetPreset === "custom" ? Number(customTargetMb) : Number(targetPreset);
  const targetValid = Number.isFinite(targetMb) && targetMb >= MIN_TARGET_MB && targetMb <= MAX_TARGET_MB;
  const targetBytesPreview = targetValid ? Math.round(targetMb * 1024 * 1024) : 0;

  async function runCompression() {
    if (!file || !fileBytes || !analysis || busy || analyzing || !targetValid) return;
    let targetBytes: number;
    try {
      targetBytes = validateTargetBytes(targetMb);
    } catch (caught) {
      setError(errorMessage(caught));
      return;
    }
    generation.current += 1;
    const currentGeneration = generation.current;
    setError("");
    setLegacy(null);
    setBusy(true);
    setPdfSecondError("");
    clearResultState();
    operation.reset();
    operation.start(L("문서 압축을 시작합니다...", "Starting compression..."));
    const onProgress = (value: number, stage?: number) => {
      if (currentGeneration !== generation.current) return;
      const progress = Math.max(1, Math.min(90, Math.round(value * 0.9)));
      operation.update(progress, stage
        ? L(`압축 단계 ${stage} · 삽입 그림을 다시 압축하는 중...`, `Compression stage ${stage} · Recompressing images...`)
        : L("문서를 분석하는 중...", "Analyzing the document..."));
    };
    const strip = (analysis.format === "pptx" || analysis.format === "xlsx" || analysis.format === "pdf") && stripProperties;
    try {
      if (analysis.format === "pdf") {
        const job = compressPdfInWorker(fileBytes, file.name, targetBytes, strip, clearAuthors, onProgress);
        compressJob.current = job;
        const pdfResult = await job.promise;
        compressJob.current = undefined;
        if (currentGeneration !== generation.current) return;
        operation.update(92, L("압축 전후 글자와 쪽 수를 검증하는 중...", "Verifying page count and text before download..."));
        const controller = new AbortController();
        activeAbort.current = controller;
        const verifier = createOwnedPdfTextVerifier(language, controller.signal);
        const integrity = await verifyCompressedPdfTextIntegrity(fileBytes, pdfResult.bytes, verifier);
        activeAbort.current = undefined;
        if (currentGeneration !== generation.current) return;
        const finalResult: CompressionResult = { ...pdfResult, pdfTextVerified: true, textIntegrity: integrity };
        applyResult(finalResult, file);
        operation.succeed(L("압축과 자가검증을 마쳤습니다.", "Compression and self-verification completed."));
      } else {
        const job = compressZipInWorker(fileBytes, file.name, analysis.format, targetBytes, strip, clearAuthors, clearAppProperties, onProgress);
        compressJob.current = job;
        const zipResult = await job.promise;
        compressJob.current = undefined;
        if (currentGeneration !== generation.current) return;
        applyResult(zipResult, file);
        operation.succeed(L("압축과 자가검증을 마쳤습니다.", "Compression and self-verification completed."));
      }
    } catch (caught) {
      compressJob.current = undefined;
      if (currentGeneration !== generation.current) return;
      if (isAbortError(caught)) {
        operation.reset();
        return;
      }
      activeAbort.current = undefined;
      const message = errorMessage(caught);
      setError(message);
      operation.fail(message);
    } finally {
      if (currentGeneration === generation.current) setBusy(false);
    }
  }

  async function runPdfSecondStage() {
    if (!result || result.format !== "pdf" || !pdfConsent || !file || !fileBytes || busy || pdfSecondBusy) return;
    generation.current += 1;
    const currentGeneration = generation.current;
    setPdfSecondBusy(true);
    setPdfSecondError("");
    operation.reset();
    operation.start(L("이미지 기반 압축을 시작합니다...", "Starting image-based compression..."));
    const controller = new AbortController();
    activeAbort.current = controller;
    try {
      const renderer = createOwnedPdfPageRenderer(language, controller.signal);
      const stage = await compressPdfSecondStage({
        bytes: result.bytes,
        targetBytes: result.targetBytes,
        renderer,
        signal: controller.signal,
        onProgress: (update) => {
          if (currentGeneration !== generation.current) return;
          operation.update(Math.max(1, Math.min(90, Math.round(update.value * 0.9))), update.stage
            ? L(`이미지 기반 압축 ${update.stage}단계 · 페이지를 다시 그리는 중...`, `Image-based compression stage ${update.stage} · Redrawing pages...`)
            : L("페이지를 이미지로 변환하는 중...", "Rendering pages to images..."));
        },
      });
      activeAbort.current = undefined;
      if (currentGeneration !== generation.current) return;
      const updated: CompressionResult = {
        ...result,
        bytes: stage.bytes,
        outputBytes: stage.outputBytes,
        reductionPercent: result.originalBytes > 0 ? Math.max(0, (1 - stage.outputBytes / result.originalBytes) * 100) : 0,
        goalMet: stage.goalMet,
        unmetReason: stage.goalMet ? undefined : result.unmetReason,
        stagesAttempted: stage.stagesAttempted,
        stageReached: stage.stageReached,
        recommendedSecondStage: !stage.goalMet,
        pdfTextVerified: false,
        textIntegrity: undefined,
      };
      applyResult(updated, file);
      setPdfSecondApplied(true);
      operation.succeed(L("이미지 기반 압축을 마쳤습니다.", "Image-based compression completed."));
    } catch (caught) {
      activeAbort.current = undefined;
      if (currentGeneration !== generation.current) return;
      if (isAbortError(caught)) {
        operation.reset();
        return;
      }
      const message = errorMessage(caught);
      setPdfSecondError(message);
      operation.fail(message);
    } finally {
      if (currentGeneration === generation.current) setPdfSecondBusy(false);
    }
  }

  function sendToPreSendCheck() {
    const targetFile = resultFile ?? file;
    if (!targetFile) return;
    sender.send({
      receiverId: "pre-send-check",
      entryPath: "/tools/pre-send-check",
      files: [targetFile],
      origin: resultFile ? "generated" : "user-input",
      source: "document-compressor",
    });
  }

  const savePreset = () => {
    const saved = workDeskStore.savePreset({
      toolId: "document-compressor",
      name: L("문서 압축 프리셋", "Document compressor preset"),
      options: {
        targetPreset,
        customTargetMb,
        stripProperties,
        clearAuthors,
        clearAppProperties,
      },
    });
    setPresetSaved(Boolean(saved));
  };

  const retentionTargets: RetentionNextTarget[] = result
    ? (result.format === "docx" || result.format === "hwpx"
        ? [
            { label: L("발송 전 점검으로 보내기", "Send to Pre-Send Check"), entryPath: "/tools/pre-send-check", receiverId: "pre-send-check" },
            { label: L("문서 → PDF로 보내기", "Send to Document to PDF"), entryPath: "/tools/pdf-converter/document-to-pdf", isolatedReceiverId: "document-to-pdf" },
          ]
        : result.format === "pptx" || result.format === "xlsx"
          ? [
              { label: L("문서 → PDF로 보내기", "Send to Document to PDF"), entryPath: "/tools/pdf-converter/document-to-pdf", isolatedReceiverId: "document-to-pdf" },
            ]
          : [
              { label: L("PDF 마무리로 보내기", "Send to PDF Finish"), entryPath: "/tools/pdf-editor/watermark", receiverId: "pdf-finish" },
            ])
    : [];

  useUnsavedWorkGuard("document-compressor", (Boolean(file) || Boolean(result)) && !saved, {
    kind: "files",
    scopePath: "/tools/document-compressor",
  });

  const skippedGroups = result ? [...result.skippedItems.reduce((map, item) => {
    const current = map.get(item.category) ?? { count: 0, bytes: 0 };
    current.count += 1;
    current.bytes += item.bytes;
    map.set(item.category, current);
    return map;
  }, new Map<SkippedCategory, { count: number; bytes: number }>()).entries()] : [];
  const controlsDisabled = busy || analyzing || pdfSecondBusy;
  const canCompress = Boolean(file && fileBytes && analysis) && !controlsDisabled && targetValid;
  const propertyOptionVisible = analysis?.format === "pptx" || analysis?.format === "xlsx" || analysis?.format === "pdf";

  return (
    <UtilityPage toolId="document-compressor">
      {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" role="status" className="mb-4 flex-col items-start gap-2" data-handoff-recovery>
        <p>{ht(handoff.recoveryFiles.length ? "handoff.partial" : "handoff.notReceived", { count: handoff.recoveryFiles.length })}</p>
        <ul className="max-w-full break-all">{handoff.recoveryFiles.map((incoming, index) => <li key={index}>{incoming.name}</li>)}</ul>
        <div className="flex flex-wrap gap-2">
          {!!handoff.recoveryFiles.length && <Button variant="outline" onClick={() => {
            for (const incoming of handoff.recoveryFiles) { const url = URL.createObjectURL(incoming); const a = document.createElement("a"); a.href = url; a.download = incoming.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
            handoff.dismiss();
          }}>{ht("handoff.downloadReceived")}</Button>}
          <Button variant="ghost" onClick={handoff.dismiss}>{ht("handoff.close")}</Button>
        </div>
      </UtilityNotice>}
      <PageHeader
        intro={<ToolIntro toolId="document-compressor" guideSlug="documentCompressor" />}
        eyebrow="DOCUMENT COMPRESSOR"
        title={L("문서 용량 줄이기", "Reduce document size")}
        description={L("DOCX·PPTX·XLSX·HWPX·PDF의 삽입 그림을 형식 그대로 다시 압축해 목표 용량에 맞춥니다.", "Recompress inserted images in DOCX, PPTX, XLSX, HWPX and PDF files while keeping their formats to reach a target size.")}
      >
        <PrivacyBanner compact />
      </PageHeader>

      {error && (
        <UtilityNotice kind="error" role="alert" className="mb-4 flex-col items-start gap-2" data-testid="document-compressor-error">
          <span>{error}</span>
          {legacy && (
            <Button render={<Link to={localizedPath(language, legacy.path)} data-testid="document-compressor-legacy-link" />} variant="secondary" size="sm">
              {legacy.receiver === "hwp-editor"
                ? L("한글 에디터에서 변환하기", "Open the HWP editor")
                : L("Office 에디터에서 변환하기", "Open the Office editor")}
            </Button>
          )}
        </UtilityNotice>
      )}

      <UtilitySectionCard step={1} title={L("문서 선택", "Choose a document")} description={L("DOCX · PPTX · XLSX · HWPX · PDF · 파일당 최대 100 MiB", "DOCX · PPTX · XLSX · HWPX · PDF · up to 100 MiB each")}>
        <FileDropZone
          accent="blue"
          accept=".docx,.pptx,.xlsx,.hwpx,.pdf"
          files={file ? [file] : []}
          onFiles={(files) => {
            const next = files[0];
            if (next) void loadIncomingFile(next);
          }}
          disabled={controlsDisabled}
          hint={L("문서를 끌어다 놓거나 선택하세요. 파일은 브라우저 안에서만 처리됩니다.", "Drop or choose a document. Files are processed only inside your browser.")}
        />
        {file && <FileList files={[file]} accent="blue" onRemove={resetFile} />}
        {analyzing && <UtilityNotice kind="info" className="mt-3" role="status">{L("문서를 분석하는 중입니다...", "Analyzing the document...")}</UtilityNotice>}
      </UtilitySectionCard>

      {analysis && (
        <UtilitySectionCard step={2} title={L("용량 구성", "Size breakdown")} description={L("전체 용량에서 삽입 그림과 기타 미디어가 차지하는 비율입니다.", "Share of the file taken up by inserted pictures and other media.")}>
          <div data-testid="document-compressor-size-bar" className="flex h-4 w-full overflow-hidden rounded-full bg-muted">
            <span className="h-full bg-primary" style={{ width: `${Math.min(100, analysis.totalBytes ? (analysis.rasterImageBytes / analysis.totalBytes) * 100 : 0)}%` }} />
            <span className="h-full bg-amber-500" style={{ width: `${Math.min(100, analysis.totalBytes ? (analysis.otherMediaBytes / analysis.totalBytes) * 100 : 0)}%` }} />
            <span className="h-full bg-muted" style={{ width: `${Math.max(0, 100 - analysis.imagePercent)}%` }} />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <span>{L(`전체 ${formatBytes(analysis.totalBytes)}`, `Total ${formatBytes(analysis.totalBytes)}`)}</span>
            <span>{L(`삽입 그림 ${formatBytes(analysis.imageBytes)} · ${analysis.imagePercent.toFixed(1)}%`, `Images ${formatBytes(analysis.imageBytes)} · ${analysis.imagePercent.toFixed(1)}%`)}</span>
            {analysis.rasterImageCount > 0 && <span>{L(`래스터 ${analysis.rasterImageCount}개`, `Raster images: ${analysis.rasterImageCount}`)}</span>}
            {analysis.pdfPageCount !== undefined && <span>{L(`${analysis.pdfPageCount}쪽`, `${analysis.pdfPageCount} page(s)`)}</span>}
          </div>
          {analysis.lowImageShare && (
            <UtilityNotice kind="warning" className="mt-3" data-testid="low-image-share-notice">
              {L("삽입 그림 비중이 작아 용량이 크게 줄지 않을 수 있습니다", "Images make up a small share of this file, so size reduction may be limited.")}
            </UtilityNotice>
          )}
          {analysis.hasDigitalSignature && (
            <UtilityNotice kind="warning" className="mt-3" data-testid="pdf-signature-notice">
              {L("전자서명이 포함된 PDF를 다시 저장하면 기존 서명이 무효화됩니다.", "Re-saving a PDF that contains a digital signature invalidates the existing signature.")}
            </UtilityNotice>
          )}
          {(analysis.format === "pptx" || analysis.format === "xlsx") && (
            <p className="mt-3 text-sm" data-testid="hidden-info-counts">
              {hiddenCountsText(analysis.format, analysis.hiddenInfo, L)}
              {" · "}
              {L("삭제하지 않고 유지합니다.", "These items are kept, not deleted.")}
            </p>
          )}
          {analysis.detectedPropertyNames && analysis.detectedPropertyNames.length > 0 && (
            <p className="mt-3 text-sm" data-testid="detected-property-names">
              {L(
                `감지된 문서 속성: ${analysis.detectedPropertyNames.map(key => DETECTED_PROPERTY_LABELS[key].ko).join(', ')}`,
                `Detected document properties: ${analysis.detectedPropertyNames.map(key => DETECTED_PROPERTY_LABELS[key].en).join(', ')}`,
              )}
            </p>
          )}
        </UtilitySectionCard>
      )}

      {analysis && (
        <UtilitySectionCard step={3} title={L("목표 용량과 옵션", "Target size and options")} description={L("목표 용량에 도달하는 첫 단계에서 즉시 멈춥니다.", "Compression stops at the first stage that reaches the target size.")}>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={L("목표 용량 프리셋", "Target size presets")}>
            {TARGET_PRESETS_MB.map((mb) => (
              <Button
                key={mb}
                type="button"
                role="radio"
                aria-checked={targetPreset === String(mb)}
                variant={targetPreset === String(mb) ? "default" : "outline"}
                size="sm"
                disabled={controlsDisabled}
                data-testid={`target-preset-${mb}`}
                onClick={() => setTargetPreset(String(mb) as TargetPreset)}
              >
                {L(`${mb} MB 이하`, `${mb} MB or less`)}
              </Button>
            ))}
            <Button
              type="button"
              role="radio"
              aria-checked={targetPreset === "custom"}
              variant={targetPreset === "custom" ? "default" : "outline"}
              size="sm"
              disabled={controlsDisabled}
              data-testid="target-preset-custom"
              onClick={() => setTargetPreset("custom")}
            >
              {L("직접 입력(MB)", "Custom (MB)")}
            </Button>
          </div>
          {targetPreset === "custom" && (
            <UtilityField className="mt-3 max-w-xs">
              {L("목표 용량(MB)", "Target size (MB)")}
              <UtilityInput
                type="number"
                min={MIN_TARGET_MB}
                max={MAX_TARGET_MB}
                step={0.1}
                value={customTargetMb}
                disabled={controlsDisabled}
                data-testid="target-custom-input"
                onChange={(event) => setCustomTargetMb(event.currentTarget.value)}
              />
            </UtilityField>
          )}
          {!targetValid && (
            <UtilityNotice kind="error" className="mt-3">{L("목표 용량은 0.1~100 MB 범위에서 입력해 주세요.", "Enter a target size between 0.1 and 100 MB.")}</UtilityNotice>
          )}
          {targetValid && <p className="mt-2 text-sm text-muted-foreground">{L(`목표: ${formatBytes(targetBytesPreview)}`, `Target: ${formatBytes(targetBytesPreview)}`)}</p>}

          {propertyOptionVisible && (
            <div className="mt-4 space-y-2" data-testid="document-compressor-property-options">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={stripProperties}
                  disabled={controlsDisabled}
                  data-testid="strip-properties-checkbox"
                  onChange={(event) => setStripProperties(event.currentTarget.checked)}
                />
                {L("파일 속성 비우기", "Clear file properties")}
              </label>
              {stripProperties && (
                <label className="ml-6 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={clearAuthors}
                    disabled={controlsDisabled}
                    data-testid="clear-authors-checkbox"
                    onChange={(event) => setClearAuthors(event.currentTarget.checked)}
                  />
                  {L("작성자·최종 저장자 비우기", "Clear author and last saved by")}
                </label>
              )}
              {stripProperties && (analysis.format === "pptx" || analysis.format === "xlsx") && (
                <label className="ml-6 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={clearAppProperties}
                    disabled={controlsDisabled}
                    data-testid="clear-app-properties-checkbox"
                    onChange={(event) => setClearAppProperties(event.currentTarget.checked)}
                  />
                  {L("회사·관리자·총 편집 시간(app.xml)도 함께 비우기", "Also clear Company, Manager, and TotalTime (app.xml)")}
                </label>
              )}
              {stripProperties && analysis.format !== "pdf" && (
                <p className="ml-6 text-xs text-muted-foreground">{L("사용자 지정 속성(docProps/custom.xml)은 유지됩니다.", "Custom properties (docProps/custom.xml) are kept.")}</p>
              )}
              {stripProperties && analysis.format === "pdf" && (
                <p className="ml-6 text-xs text-muted-foreground">{L("PDF 메타데이터(작성자·제목·주제·키워드·생성기)도 함께 비웁니다.", "PDF metadata (author, title, subject, keywords, producer) is cleared as well.")}</p>
              )}
            </div>
          )}

          {(analysis.format === "docx" || analysis.format === "hwpx") && (
            <div className="mt-4 flex flex-col items-start gap-2" data-testid="document-compressor-presend-option">
              <p className="text-sm text-muted-foreground">
                {L("작성자·숨은 정보·메모·변경 추적 점검은 발송 전 점검에서 이어서 할 수 있습니다.", "Continue checking author info, hidden data, comments and tracked changes in Pre-Send Check.")}
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={controlsDisabled}
                data-testid="document-compressor-presend-handoff"
                onClick={sendToPreSendCheck}
              >
                <ShieldCheck size={15} /> {L("작성자·숨은 정보·메모 점검은 발송 전 점검에서", "Check author info, hidden data, and comments in Pre-Send Check")}
              </Button>
              {sender.reason && <p className="text-sm text-destructive">{L("발송 전 점검으로 보낼 수 없습니다.", "Could not send to Pre-Send Check.")}</p>}
            </div>
          )}

          <div className="mt-4">
            <PrimaryButton accent="blue" disabled={!canCompress} loading={busy} onClick={() => void runCompression()}>
              <FileText size={18} aria-hidden="true" /> {L("용량 줄이기 시작", "Start compressing")}
            </PrimaryButton>
          </div>
        </UtilitySectionCard>
      )}

      {(busy || analyzing || pdfSecondBusy) && (
        <div className="my-4 flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" data-testid="document-compressor-cancel" onClick={cancelWork}>
            <AlertTriangle size={15} /> {L("취소", "Cancel")}
          </Button>
        </div>
      )}
      <OperationProgress
        status={operation.status}
        progress={operation.progress}
        message={operation.message}
        logs={operation.logs}
        activeLogId={operation.activeLogId}
        activeStageKey={operation.activeStageKey}
        accent="blue"
        compact
      />

      {result && resultFile && resultUrl && (
        <UtilitySectionCard title={L("압축 결과", "Compression result")} data-testid="document-compressor-result">
          <div className="flex flex-wrap items-start gap-4">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2" data-testid="goal-badge">
                {result.goalMet ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-sm font-bold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                    <CheckCircle2 size={15} /> {L("목표 달성", "Target reached")}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-sm font-bold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                    <AlertTriangle size={15} /> {L("목표 미달", "Target not reached")}
                  </span>
                )}
                <span className="text-sm font-semibold">{formatBytes(result.originalBytes)} → {formatBytes(result.outputBytes)}</span>
                <span className="text-sm text-muted-foreground">{L(`${result.reductionPercent.toFixed(1)}% 절감`, `${result.reductionPercent.toFixed(1)}% smaller`)}</span>
              </div>
              <p className="text-sm text-muted-foreground">{L(`목표 ${formatBytes(result.targetBytes)}`, `Target ${formatBytes(result.targetBytes)}`)}</p>
              {!result.goalMet && result.unmetReason && (
                <UtilityNotice kind="warning" data-testid="unmet-reason">
                  {unmetReasonLabel(result.unmetReason.code, result.unmetReason.message, L)}
                </UtilityNotice>
              )}
              {result.stagesAttempted > 0 && (
                <p className="text-sm text-muted-foreground">
                  {L(`압축 사다리 ${result.stageReached}단계까지 시도했습니다.`, `Compression ladder attempted ${result.stagesAttempted} stage(s).`)}
                </p>
              )}
              {result.hasDigitalSignature && (
                <UtilityNotice kind="warning">
                  {L("전자서명이 포함된 PDF를 다시 저장하면 기존 서명이 무효화됩니다.", "Re-saving a PDF that contains a digital signature invalidates the existing signature.")}
                </UtilityNotice>
              )}
              {result.format === "pdf" && result.pdfTextVerified && (
                <p className="text-sm text-emerald-700 dark:text-emerald-300" data-testid="pdf-text-verified">
                  {L("압축 전후 쪽 수와 쪽별 글자 항목 수가 같은 것을 확인했습니다.", "Page count and per-page text item counts were verified against the original.")}
                </p>
              )}
              {result.format === "pdf" && pdfSecondApplied && (
                <UtilityNotice kind="warning">
                  {L("이미지 기반 압축 결과입니다. 검색 가능한 텍스트·링크·양식·전자서명은 보존되지 않습니다.", "This is an image-based compression result. Searchable text, links, forms and digital signatures are not preserved.")}
                </UtilityNotice>
              )}
              {(result.format === "pptx" || result.format === "xlsx") && (
                <p className="text-sm" data-testid="result-hidden-info-counts">{hiddenCountsText(result.format, result.hiddenInfo, L)}</p>
              )}
              {result.preservedSmallImages > 0 && (
                <p className="text-sm text-muted-foreground">
                  {L(`작은 직인·아이콘 ${result.preservedSmallImages}개는 원본 그대로 보존했습니다.`, `${result.preservedSmallImages} small logo or icon image(s) were preserved unchanged.`)}
                </p>
              )}
              {result.requiresPreSendCheckHandoff && (
                <div>
                  <Button type="button" variant="secondary" size="sm" data-testid="document-compressor-result-presend-handoff" onClick={sendToPreSendCheck}>
                    <ShieldCheck size={15} /> {L("작성자·숨은 정보·메모 점검은 발송 전 점검에서", "Check author info, hidden data, and comments in Pre-Send Check")}
                  </Button>
                </div>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <Button
                render={<a href={resultUrl} download={resultFile.name} data-testid="document-compressor-download" onClick={() => setSaved(true)} />}
                variant="default"
                className="rounded-xl font-bold"
              >
                <Download size={16} /> {L("압축 파일 내려받기", "Download compressed file")}
              </Button>
              <span className="break-all text-xs text-muted-foreground">{resultFile.name}</span>
            </div>
          </div>

          {skippedGroups.length > 0 && (
            <div className="mt-4" data-testid="skipped-items">
              <h3 className="mb-1 text-sm font-bold">{L("줄이지 못한 항목", "Items not reduced")}</h3>
              <ul className="list-inside list-disc space-y-1 text-sm">
                {skippedGroups.map(([category, info]) => (
                  <li key={category}>
                    {skippedCategoryLabel(category, L)} · {L(`${info.count}개`, `${info.count} item(s)`)} · {formatBytes(info.bytes)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result.format === "pdf" && result.recommendedSecondStage && (
            <div className="mt-4 rounded-2xl border border-amber-300 p-4 dark:border-amber-700" data-testid="pdf-second-stage-card">
              <h3 className="mb-2 font-bold">{L("목표에 못 미쳤나요? 이미지 기반 압축", "Still above target? Image-based compression")}</h3>
              <UtilityNotice kind="warning">
                {featureMessage(language, "pdf.messages.pdf.imageBasedCompressionRedrawsPagesSoSearchableText")}
              </UtilityNotice>
              <label className="mt-3 flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-primary"
                  checked={pdfConsent}
                  disabled={pdfSecondBusy || busy}
                  data-testid="pdf-second-stage-consent"
                  onChange={(event) => setPdfConsent(event.currentTarget.checked)}
                />
                <span>{L("위 경고를 확인했으며, 페이지를 이미지로 다시 그리는 압축을 실행하는 데 동의합니다.", "I understand the warning above and agree to run compression that redraws pages as images.")}</span>
              </label>
              {pdfSecondError && <UtilityNotice kind="error" className="mt-3" role="alert">{pdfSecondError}</UtilityNotice>}
              <div className="mt-3">
                <Button
                  type="button"
                  variant="default"
                  disabled={!pdfConsent || pdfSecondBusy || busy}
                  data-testid="pdf-second-stage-run"
                  onClick={() => void runPdfSecondStage()}
                >
                  {L("이미지 기반 압축 실행", "Run image-based compression")}
                </Button>
              </div>
            </div>
          )}
        </UtilitySectionCard>
      )}

      {result && resultFile && (
        <PostActionRetentionBar
          toolId="document-compressor"
          completedKey={`${result.format}:${result.outputBytes}:${result.stagesAttempted}:${pdfSecondApplied ? "second" : "first"}`}
          outputFiles={[resultFile]}
          nextTargets={retentionTargets}
          omitReceivers={result.format === "docx" || result.format === "hwpx" ? ["pre-send-check"] : undefined}
          onSavePreset={savePreset}
          presetSaved={presetSaved}
        />
      )}

      <ToolGuideWrapper slug="documentCompressor" />
    </UtilityPage>
  );
}
