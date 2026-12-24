import { featureMessage } from "../../i18n/featureMessages";
import type { AppLanguage } from "../../i18n/languages";
import { isPdfDisplayLoadError } from "./pdfPreview";
import type {
  PdfFinishOutput,
  PdfFinishPreflightError,
  PdfFinishProgress,
  PdfFinishWarningCode,
} from "./finish/engine.ts";
import type { PageParity, PageSelectionState } from "./finish/selection.ts";
import type { NormalizedStamp } from "./finish/stamp.ts";
import type { PdfFormMode } from "./finish/structure.ts";
import type { RasterOutputFormat } from "./finish/canvasPolicy.ts";
import type { WatermarkRegion } from "./finish/watermark.ts";
import type { PdfFinishTab } from "./types";

export interface FinishFormState {
  template: string;
  region: WatermarkRegion;
  fontSize: string;
  color: string;
  margin: string;
  filenameLimit: string;
}

export type FinishPreviewFormState = Omit<FinishFormState, "fontSize" | "margin" | "filenameLimit"> & {
  fontSize: number;
  margin: number;
  filenamePolicy: { limit: number | null } | undefined;
};

export interface FinishCopy {
  tabsLabel: string;
  tabs: Record<PdfFinishTab, string>;
  uploadTitle: string;
  uploadDescription: string;
  uploadHint: string;
  invalidFile: string;
  inspecting: string;
  settingsTitle: string;
  settingsDescription: string;
  includeDecoration: string;
  includeShort: string;
  excludedDraft: string;
  includeDecorationDescription: string;
  template: string;
  templateHelp: string;
  templateCount: string;
  templatePlaceholder: Record<PdfFinishTab, string>;
  position: string;
  regions: Record<WatermarkRegion, string>;
  fontSize: string;
  color: string;
  margin: string;
  filenameLimit: string;
  filenameLimitHelp: string;
  filenameLimitError: string;
  filenameLimitUnsupported: string;
  watermark: {
    contentType: string;
    text: string;
    image: string;
    imageFile: string;
    imageHint: string;
    layer: string;
    background: string;
    foreground: string;
    pattern: string;
    single: string;
    tile: string;
    rotation: string;
    opacity: string;
    size: string;
    gap: string;
    offsetX: string;
    offsetY: string;
    riskTitle: string;
    riskConsent: string;
    riskConsentDescription: string;
  };
  stamp: {
    noticeTitle: string;
    noticeDescription: string;
    settingsTitle: string;
    settingsDescription: string;
    imageFile: string;
    imageHint: string;
    samePosition: string;
    historyScope: string;
    undo: string;
    redo: string;
    move: string;
    resize: string;
    moveLeft: string;
    moveRight: string;
    moveUp: string;
    moveDown: string;
    smaller: string;
    larger: string;
    previewTitle: string;
    previewDescription: string;
    create: string;
    complete: string;
  };
  structure: {
    title: string;
    description: string;
    metadata: string;
    metadataDescription: string;
    annotations: string;
    annotationsDescription: string;
    attachments: string;
    attachmentsDescription: string;
    forms: string;
    formOptions: Record<PdfFormMode, string>;
    formResults: Record<PdfFormMode, string>;
    linkNotice: string;
    tableTitle: string;
    structureLabel: string;
    resultLabel: string;
    pages: string;
    outlines: string;
    destinations: string;
    embeddedFiles: string;
    pageLabels: string;
    viewerPreferences: string;
    optionalContent: string;
    taggedStructure: string;
    xmpMetadata: string;
    acroForm: string;
    linkAnnotations: string;
    markupAnnotations: string;
    unsupported: string;
    preserveResult: string;
    removeResult: string;
    pagesResult: string;
    outlinesResult: string;
    destinationsResult: string;
    pageLabelsResult: string;
    viewerPreferencesResult: string;
    linksResult: string;
    optionalContentResult: string;
    taggedStructureResult: string;
    unsupportedResult: string;
  };
  raster: {
    title: string;
    description: string;
    enabled: string;
    enabledDescription: string;
    dpi: string;
    format: string;
    formats: Record<RasterOutputFormat, string>;
    lossNotice: string;
    mobileLimitNotice: string;
  };
  numberingTitle: string;
  startNumber: string;
  startPage: string;
  excludeCover: string;
  excludeCoverDescription: string;
  pagesTitle: string;
  pagesDescription: string;
  pageRange: string;
  pageRangeExample: string;
  parity: string;
  parityOptions: Record<PageParity, string>;
  selectedPages: string;
  previewTitle: string;
  previewDescription: string;
  previewDisclaimer: string;
  previewWaiting: string;
  previewFailed: string;
  preflightChecking: string;
  preflightErrors: Record<PdfFinishPreflightError["code"], string>;
  create: string;
  creating: string;
  packing: string;
  retry: string;
  cancel: string;
  canceled: string;
  partialResultsAvailable: string;
  backToOrganize: string;
  suggestionTitle: string;
  suggestionInsert: string;
  suggestionHint: string;
  progressTitle: string;
  progress: Record<PdfFinishProgress["phase"], string>;
  complete: string;
  ready: string;
  fieldErrors: Record<string, string>;
  rangeErrors: Record<string, string>;
  errors: Record<string, string>;
  warnings: Record<PdfFinishWarningCode, string>;
  outputFileName: { suffix: string; fallback: string };
  archiveFileName: string;
}

export function initialStamp(aspect = 2): NormalizedStamp {
  return { cx: 0.75, cy: 0.78, rw: 0.28, aspect };
}

export function implementedTab(tab: PdfFinishTab): PdfFinishTab {
  return tab;
}

export function emptySelection(): PageSelectionState {
  return { totalPages: 0, exactPages: [], parity: "all", rangeText: "", canExecute: false };
}

export function numericInput(value: string) {
  return value.trim() ? Number(value) : Number.NaN;
}

export function formatPreflightError(copy: FinishCopy, error: PdfFinishPreflightError) {
  return copy.preflightErrors[error.code]
    .replace("{{page}}", `${error.physicalPage}`)
    .replace("{{line}}", `${error.line ?? 1}`)
    .replace("{{column}}", `${error.column ?? 1}`);
}

export async function disposeFinishOutputs(outputs: readonly PdfFinishOutput[]) {
  await Promise.allSettled(outputs.map((output) => output.dispose()));
}

export function formatFinishWarning(copy: FinishCopy, warning: PdfFinishWarningCode, embeddedFontOutputCount: number) {
  if (warning !== "embedded-font") return copy.warnings[warning];
  return copy.warnings[warning]
    .replace("{{count}}", `${embeddedFontOutputCount}`)
    .replace("{{total}}", (embeddedFontOutputCount * 3.8).toFixed(1));
}

export function inspectionErrorMessage(reason: unknown, language: AppLanguage, copy: FinishCopy) {
  if (isPdfDisplayLoadError(reason)) return reason.message;
  const message = reason instanceof Error ? reason.message : "";
  const protectedErrors = [
    "pdf.messages.pdfPreview.encryptedOrPermissionRestrictedPdfsCannotBeEdited",
    "pdf.messages.pdfPreview.thisPdfIsPasswordProtectedTryAgainWith",
  ].map((key) => featureMessage(language, key));
  return protectedErrors.includes(message) ? copy.errors["protected-document"] : copy.errors["unreadable-document"];
}
