export type DocumentCompressorFormat = "docx" | "pptx" | "xlsx" | "hwpx" | "pdf";
export type ZipDocumentFormat = Exclude<DocumentCompressorFormat, "pdf">;
export type LegacyDocumentFormat = "hwp" | "doc" | "ppt" | "xls";

export type DocumentCompressorErrorCode =
  | "file-too-large"
  | "encrypted"
  | "legacy-format"
  | "unsupported-format"
  | "damaged"
  | "invalid-target"
  | "verification-failed"
  | "canceled"
  | "processing-failed";

export class DocumentCompressorError extends Error {
  readonly code: DocumentCompressorErrorCode;
  readonly legacyFormat?: LegacyDocumentFormat;
  readonly details?: string;

  constructor(code: DocumentCompressorErrorCode, message?: string, options?: { legacyFormat?: LegacyDocumentFormat; details?: string }) {
    super(message ?? code);
    this.name = "DocumentCompressorError";
    this.code = code;
    this.legacyFormat = options?.legacyFormat;
    this.details = options?.details;
  }
}

export function isDocumentCompressorError(error: unknown): error is DocumentCompressorError {
  return error instanceof DocumentCompressorError;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
    || error instanceof Error && error.name === "AbortError";
}

export interface LegacyFormatGuidance {
  format: LegacyDocumentFormat;
  receiver: "hwp-editor" | "office-editor";
  path: "/tools/hwp-editor" | "/tools/office-editor";
  extensions: string;
}

export function legacyFormatGuidance(format: LegacyDocumentFormat): LegacyFormatGuidance {
  if (format === "hwp") {
    return { format, receiver: "hwp-editor", path: "/tools/hwp-editor", extensions: ".hwp" };
  }
  return { format, receiver: "office-editor", path: "/tools/office-editor", extensions: ".doc,.ppt,.xls" };
}

export const MAX_INPUT_BYTES = 100 * 1024 * 1024;
export const MIN_TARGET_MB = 0.1;
export const MAX_TARGET_MB = 100;
export const SMALL_IMAGE_BYTES = 32 * 1024;
export const SMALL_IMAGE_EDGE = 256;
export const REDUCTION_THRESHOLD = 0.97;
export const LOW_IMAGE_SHARE_RATIO = 0.15;

export const TARGET_PRESETS_MB = [10, 5, 2] as const;
export type TargetPreset = "10" | "5" | "2" | "custom";

export const COMPRESSION_LADDER = [
  { maxLongEdge: 2400, quality: 0.82 },
  { maxLongEdge: 1600, quality: 0.82 },
  { maxLongEdge: 1600, quality: 0.70 },
  { maxLongEdge: 1200, quality: 0.70 },
] as const;

export const PDF_IMAGE_STAGES = [
  { dpi: 150, quality: 0.78 },
  { dpi: 120, quality: 0.65 },
  { dpi: 96, quality: 0.55 },
] as const;

export type RasterFormat = "jpeg" | "png" | "webp" | "bmp";

export function rasterMimeType(format: RasterFormat): string {
  if (format === "jpeg") return "image/jpeg";
  if (format === "png") return "image/png";
  if (format === "webp") return "image/webp";
  return "image/bmp";
}

export interface RasterTranscodeInput {
  bytes: Uint8Array;
  inputFormat: RasterFormat;
  outputFormat: RasterFormat;
  maxLongEdge: number;
  quality: number;
}

export interface RasterTranscodeOutput {
  bytes: Uint8Array;
  width: number;
  height: number;
  format: RasterFormat;
  mimeType: string;
}

export interface RasterTranscoder {
  transcode(input: RasterTranscodeInput): Promise<RasterTranscodeOutput>;
}

export type SkippedCategory =
  | "vector"
  | "animated-gif"
  | "cmyk-jpeg"
  | "chart"
  | "embedded-object"
  | "audio-video"
  | "non-raster-media"
  | "unreadable-image"
  | "pdf-ineligible-colorspace"
  | "pdf-ineligible-filter"
  | "pdf-ineligible-bits"
  | "pdf-masked-image"
  | "pdf-small-image"
  | "pdf-ineligible-image";

export interface SkippedItem {
  path: string;
  category: SkippedCategory;
  reason: SkippedCategory;
  bytes: number;
}

export interface HiddenInfoCounts {
  notesSlides: number;
  comments: number;
  hiddenSheets: number;
}

export function emptyHiddenInfo(): HiddenInfoCounts {
  return { notesSlides: 0, comments: 0, hiddenSheets: 0 };
}

export type DetectedPropertyKey =
  | "creator"
  | "lastModifiedBy"
  | "title"
  | "subject"
  | "keywords"
  | "description"
  | "Company"
  | "Manager"
  | "TotalTime"
  | "thumbnail"
  | "pdfCreator"
  | "pdfProducer"
  | "xmpMetadata";

export const DETECTED_PROPERTY_LABELS: Readonly<Record<DetectedPropertyKey, { ko: string; en: string }>> = {
  creator: { ko: "작성자", en: "Author" },
  lastModifiedBy: { ko: "마지막 수정자", en: "Last modified by" },
  title: { ko: "제목", en: "Title" },
  subject: { ko: "주제", en: "Subject" },
  keywords: { ko: "키워드", en: "Keywords" },
  description: { ko: "설명", en: "Description" },
  Company: { ko: "회사", en: "Company" },
  Manager: { ko: "관리자", en: "Manager" },
  TotalTime: { ko: "총 편집 시간", en: "Total editing time" },
  thumbnail: { ko: "미리보기 썸네일", en: "Preview thumbnail" },
  pdfCreator: { ko: "생성 응용 프로그램", en: "Creator application" },
  pdfProducer: { ko: "PDF 생성기", en: "PDF producer" },
  xmpMetadata: { ko: "XMP 메타데이터", en: "XMP metadata" },
};

export const DETECTED_PROPERTY_ORDER: readonly DetectedPropertyKey[] = [
  "creator",
  "lastModifiedBy",
  "title",
  "subject",
  "keywords",
  "description",
  "Company",
  "Manager",
  "TotalTime",
  "thumbnail",
  "pdfCreator",
  "pdfProducer",
  "xmpMetadata",
];

export interface SizeAnalysis {
  format: DocumentCompressorFormat;
  totalBytes: number;
  rasterImageBytes: number;
  otherMediaBytes: number;
  imageBytes: number;
  imagePercent: number;
  imageShareRatio: number;
  lowImageShare: boolean;
  rasterImageCount: number;
  otherMediaCount: number;
  hiddenInfo: HiddenInfoCounts;
  preservedSmallImages: number;
  pdfPageCount?: number;
  hasDigitalSignature?: boolean;
  detectedPropertyNames?: DetectedPropertyKey[];
}

export type UnmetReasonCode =
  | "low-image-share"
  | "opaque-png-heavy"
  | "vector-or-embedded-heavy"
  | "target-too-small";

export interface UnmetReason {
  code: UnmetReasonCode;
  message: string;
}

export const UNMET_REASON_MESSAGES: Record<UnmetReasonCode, string> = {
  "low-image-share": "삽입 그림 비중이 작아 목표에 못 미쳤습니다",
  "opaque-png-heavy": "불투명 PNG 사진 비중이 높아 형식 유지 방식으로는 목표에 못 미쳤습니다",
  "vector-or-embedded-heavy": "줄이지 못한 벡터·내장 개체 비중이 높습니다",
  "target-too-small": "현재 형식을 유지한 압축으로는 목표 용량에 도달하지 못했습니다",
};

export interface CompressionResult {
  format: DocumentCompressorFormat;
  bytes: Uint8Array;
  originalBytes: number;
  outputBytes: number;
  reductionPercent: number;
  targetBytes: number;
  goalMet: boolean;
  unmetReason?: UnmetReason;
  stagesAttempted: number;
  stageReached: number | null;
  modifiedPaths: string[];
  skippedItems: SkippedItem[];
  preservedSmallImages: number;
  requiresPreSendCheckHandoff: boolean;
  propertyClearingApplied: boolean;
  hiddenInfo: HiddenInfoCounts;
  hasDigitalSignature?: boolean;
  pdfTextVerified?: boolean;
  textIntegrity?: { pageCount: number; pageItemCounts: number[] };
  recommendedSecondStage?: boolean;
}

export interface ZipCompressionOptions {
  format: ZipDocumentFormat;
  targetBytes: number;
  stripProperties?: boolean;
  clearAuthors?: boolean;
  clearAppProperties?: boolean;
  transcoder: RasterTranscoder;
  signal?: AbortSignal;
  onProgress?: (progress: { value: number; stage?: number }) => void;
}

export interface PdfTextExtract {
  pageCount: number;
  pageItemCounts: number[];
}

export interface PdfTextVerifier {
  extract(bytes: Uint8Array): Promise<PdfTextExtract>;
}

export interface PdfFirstStageOptions {
  bytes: Uint8Array;
  targetBytes: number;
  stripProperties?: boolean;
  clearAuthors?: boolean;
  transcoder: RasterTranscoder;
  signal?: AbortSignal;
  onProgress?: (progress: { value: number; stage?: number }) => void;
}

export interface PdfCompressionResult extends Omit<CompressionResult, "format" | "requiresPreSendCheckHandoff" | "hiddenInfo"> {
  format: "pdf";
  requiresPreSendCheckHandoff: false;
  hiddenInfo: HiddenInfoCounts;
}

export interface PdfRenderedPage {
  jpegBytes: Uint8Array;
  width: number;
  height: number;
  pageWidth: number;
  pageHeight: number;
}

export interface PdfPageRenderer {
  renderPages(bytes: Uint8Array, options: { dpi: number; quality: number; signal?: AbortSignal; onPage?: (completed: number, total: number) => void }): Promise<PdfRenderedPage[]>;
}

export interface PdfSecondStageOptions {
  bytes: Uint8Array;
  targetBytes: number;
  renderer: PdfPageRenderer;
  signal?: AbortSignal;
  onProgress?: (progress: { value: number; stage?: number }) => void;
}

export interface PdfSecondStageResult {
  bytes: Uint8Array;
  outputBytes: number;
  goalMet: boolean;
  stagesAttempted: number;
  stageReached: number | null;
  pages: number;
}

export function validateTargetBytes(targetMb: number): number {
  if (!Number.isFinite(targetMb) || targetMb < MIN_TARGET_MB || targetMb > MAX_TARGET_MB) {
    throw new DocumentCompressorError("invalid-target", "Target size must be between 0.1 and 100 MB.");
  }
  return Math.round(targetMb * 1024 * 1024);
}

export function normalizeTargetBytes(targetBytes: number): number {
  if (!Number.isFinite(targetBytes) || targetBytes <= 0) {
    throw new DocumentCompressorError("invalid-target", "Target size must be a positive number of bytes.");
  }
  return Math.floor(targetBytes);
}
