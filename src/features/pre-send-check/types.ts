export type PreflightFormat = "hwpx" | "hwp" | "docx" | "doc";
export type PreflightLanguage = "ko" | "en";

export interface LocalizedText {
  ko: string;
  en: string;
}

export type PreflightErrorCode =
  | "FILE_TOO_LARGE"
  | "ARCHIVE_LIMIT_EXCEEDED"
  | "ENCRYPTED_DOCUMENT"
  | "WRONG_PASSWORD"
  | "DISTRIBUTION_LOCKED"
  | "DRM_PROTECTED"
  | "CORRUPT_CONTAINER"
  | "CORRUPT_XML"
  | "UNSUPPORTED_FORMAT"
  | "INVALID_PATCH_VALUE"
  | "PATCH_CONFLICT"
  | "PATCH_VERIFICATION_FAILED"
  | "UNSUPPORTED_PATCH_FORMAT"
  | "PAIR_FAMILY_MISMATCH"
  | "WORKER_CANCELLED"
  | "PARSE_FAILED";

export class PreflightError extends Error {
  readonly code: PreflightErrorCode;
  readonly localizedMessage: LocalizedText;
  readonly detail?: string;

  constructor(code: PreflightErrorCode, localizedMessage: LocalizedText, detail?: string) {
    super(localizedMessage.en);
    this.name = "PreflightError";
    this.code = code;
    this.localizedMessage = localizedMessage;
    this.detail = detail;
  }
}

export function isPreflightError(error: unknown): error is PreflightError {
  return error instanceof PreflightError;
}

export const PREFLIGHT_LIMITS = {
  maxFileBytes: 50 * 1024 * 1024,
  maxZipEntries: 10_000,
  maxSingleXmlBytes: 32 * 1024 * 1024,
  maxTotalXmlBytes: 128 * 1024 * 1024,
  maxExifImages: 40,
  maxTotalExifBytes: 32 * 1024 * 1024,
  exifSliceThresholdBytes: 4 * 1024 * 1024,
  exifSliceBytes: 256 * 1024,
} as const;

export type StoryZone =
  | "body"
  | "table-cell"
  | "header"
  | "footer"
  | "footnote"
  | "endnote"
  | "comment"
  | "textbox"
  | "caption"
  | "tracked-delete"
  | "tracked-insert"
  | "hidden-text"
  | "field-instruction"
  | "preview-cache";

export type PatchTarget =
  | {
      format: "hwpx";
      zipPath: string;
      elementPath: number[];
      textNodeIndex: number;
    }
  | {
      format: "docx";
      zipPath: string;
      elementPath: number[];
      textNodeIndex: number;
      isDelText?: boolean;
    };

export interface TextRunSpan {
  start: number;
  end: number;
  rawText: string;
  hidden?: boolean;
  highlight?: boolean;
  styleKey?: string;
  revision?: {
    kind: "insert" | "delete";
    author?: string;
    date?: string;
  };
  syntheticBreak?: "tab" | "linebreak" | "nbspace";
  nonPatchableKind?: "field" | "hyperlink" | "revision" | "dutmal" | "control";
  patchTarget?: PatchTarget;
}

export interface TableCoordinate {
  tableNumber: number;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  rowCount?: number;
  colCount?: number;
  nestedIn?: string;
  isApprovalBoxCandidate?: boolean;
}

export interface PreflightSegment {
  id: string;
  zone: StoryZone;
  sectionIndex: number;
  paragraphIndex: number;
  location: LocalizedText;
  table?: TableCoordinate;
  author?: string;
  createdAt?: string;
  text: string;
  runs: TextRunSpan[];
}

export interface PreflightMetadata {
  status: "ok" | "absent" | "partial-corrupt";
  corruptDetail?: string;
  corruptFields?: string[];
  title?: string;
  subject?: string;
  creator?: string;
  lastModifiedBy?: string;
  company?: string;
  manager?: string;
  keywords?: string;
  description?: string;
  template?: string;
  application?: string;
  revision?: string;
  totalEditingTime?: string;
  createdAt?: string;
  modifiedAt?: string;
  lastPrintedAt?: string;
  customProperties: Array<{ name: string; value: string }>;
  previewText?: string;
  hasPreviewImage: boolean;
  previewImagePath?: string;
}

export interface PreflightLinkItem {
  kind: "url" | "mailto" | "local-path" | "unc-path" | "external-media" | "external-template";
  target: string;
  visibleText?: string;
  zone: StoryZone;
  location: LocalizedText;
  zipPath?: string;
  segmentId?: string;
}

export interface PreflightMediaItem {
  internalPath: string;
  byteSize: number;
  mimeType: string;
  sha256?: string;
  originalName?: string;
  altText?: string;
  inApprovalBox?: boolean;
  exif?: {
    hasGps: boolean;
    make?: string;
    model?: string;
    software?: string;
    artist?: string;
    dateTimeOriginal?: string;
    tagCount: number;
  };
  scanSkippedReason?: "unsupported-vector" | "size-cap" | "count-cap" | "corrupt-exif";
}

export interface PreflightDynamicField {
  kind:
    | "date"
    | "time"
    | "author"
    | "last-saved-by"
    | "username"
    | "filename"
    | "docproperty"
    | "click-here"
    | "content-control";
  fieldCode: string;
  guideText?: string;
  currentValue?: string;
  isUnfilledPlaceholder?: boolean;
  zone: StoryZone;
  location: LocalizedText;
  segmentId?: string;
}

export interface PreflightEmbeddedObject {
  internalPath: string;
  kind: "excel" | "ole" | "package";
  progId?: string;
  byteSize?: number;
  location?: LocalizedText;
}

export interface PreflightDocumentHistory {
  present: boolean;
  versionCount: number;
  entries: string[];
}

export interface PreflightHiddenMarker {
  location: LocalizedText;
  text?: string;
}

export interface PreflightTrackedChangeSummary {
  hasTrackedChanges: boolean;
  hasDeletions: boolean;
  hasInsertions: boolean;
  hasFormattingOnly: boolean;
  hasComplexStructureChanges: boolean;
  complexReasons: string[];
  canAutoAcceptAll: boolean;
}

export interface PreflightAttachmentMentions {
  referencedNumbers: number[];
  hasUnnumberedMention: boolean;
  listedNumbers: number[];
}

export interface PreflightCapabilities {
  canInspectTrackedChanges: boolean;
  canInspectComments: boolean;
  canInspectHiddenText: boolean;
  canInspectEmbeddedExif: boolean;
  canInspectPreviewCache: boolean;
  canInspectDocumentHistory: boolean;
  canInspectDynamicFields: boolean;
  unreadableLocations: LocalizedText[];
  uninspectedItems: LocalizedText[];
}

export interface PreflightDocument {
  fileName: string;
  fileSize: number;
  declaredExtension: string;
  actualFormat: PreflightFormat;
  extensionMismatch: boolean;
  patchable: boolean;
  sha256: string;
  segments: PreflightSegment[];
  metadata: PreflightMetadata;
  links: PreflightLinkItem[];
  media: PreflightMediaItem[];
  dynamicFields: PreflightDynamicField[];
  embeddedObjects: PreflightEmbeddedObject[];
  documentHistory: PreflightDocumentHistory;
  hiddenCommentMarkers: PreflightHiddenMarker[];
  trackedChangeSummary: PreflightTrackedChangeSummary;
  attachmentMentions: PreflightAttachmentMentions;
  capabilities: PreflightCapabilities;
}

export type FindingRuleId =
  | "P1" | "P2" | "P3" | "P4" | "P5"
  | "U1" | "U2" | "U3" | "U4" | "U5" | "U6" | "U7"
  | "D1" | "D2" | "D3" | "D4" | "D5" | "D6" | "D7" | "D8" | "D9" | "D10" | "D11" | "D12" | "D13"
  | "O1" | "O2" | "O3" | "O4" | "O5"
  | "H1" | "H2" | "H3" | "H4" | "H5" | "H6" | "H7" | "H8" | "H9" | "H10" | "H11" | "H12" | "H13" | "H14" | "H15" | "H16"
  | "X1" | "X2" | "X3" | "X4" | "X5" | "X6" | "X7" | "X8" | "X9" | "X10"
  | "FX1" | "FX2" | "FX3" | "FX4" | "FX5" | "FX6" | "FX7";

export type PatchActionId = "FX1" | "FX2" | "FX3" | "FX4" | "FX5" | "FX6" | "FX7";
export type FindingSeverity = "critical" | "warning" | "info" | "manual";
export type FindingCategory = "profile" | "predecessor" | "date" | "outlier" | "hidden" | "draft";
export type FindingResolution = "unresolved" | "fixed" | "confirmed" | "ignored";

export interface ContextSnippet {
  before: string;
  match: string;
  after: string;
}

export interface FindingPatchSuggestion {
  action: PatchActionId;
  segmentId?: string;
  start?: number;
  end?: number;
  originalText?: string;
  replacementText?: string;
  autoPatchable: boolean;
  manualFixReason?: LocalizedText;
  crossesStyleBoundary?: boolean;
  defaultSelected: boolean;
}

export interface PreflightFinding {
  id: string;
  ruleId: FindingRuleId;
  category: FindingCategory;
  severity: FindingSeverity;
  title: LocalizedText;
  message: LocalizedText;
  recommendation: LocalizedText;
  zone?: StoryZone;
  location: LocalizedText;
  matchedValue: string;
  maskedValue?: string;
  snippet?: ContextSnippet;
  groupKey: string;
  carryOverKey: string;
  occurrenceCount?: number;
  patch?: FindingPatchSuggestion;
  meta?: Record<string, string | number | boolean>;
}

export interface AuditProfileInput {
  name?: string;
  englishName?: string;
  title?: string;
  department?: string;
  organization?: string;
  phone?: string;
  extension?: string;
  email?: string;
  fiscalStartMonth?: number;
  companyHolidays?: string[];
}

export interface PreflightRuleToggles {
  checkProfile?: boolean;
  checkPredecessor?: boolean;
  checkTableSum?: boolean;
  checkPastDates?: boolean;
  checkKoreanHolidays?: boolean;
  checkOutliers?: boolean;
  checkHiddenMetadata?: boolean;
  checkSensitivePii?: boolean;
  checkDraftDebris?: boolean;
}

export interface PreflightOptions {
  language: PreflightLanguage;
  referenceDate?: string;
  profile?: AuditProfileInput;
  oldValues?: string[];
  replacements?: Record<string, string>;
  rules?: PreflightRuleToggles;
  strictWarningGate?: boolean;
  scrubPreviewDefault?: boolean;
}

export interface ExtractedInventory {
  names: Array<{ value: string; count: number }>;
  departments: Array<{ value: string; count: number }>;
  contacts: Array<{ value: string; kind: "email" | "phone"; count: number }>;
  dates: Array<{ value: string; iso?: string; count: number }>;
  years: Array<{ year: number; count: number }>;
}

export interface PredecessorComparisonSummary {
  identicalContent: boolean;
  bodyChangePercent: number;
  headerChanged: boolean;
  footerChanged: boolean;
  tablesTotal: number;
  tablesChanged: number;
  orderPossiblyReversed: boolean;
  summaryText: LocalizedText;
}

export interface PreSendGateResult {
  ready: boolean;
  strictWarningGate: boolean;
  totalCritical: number;
  unresolvedCritical: number;
  totalWarning: number;
  unresolvedWarning: number;
  totalInfo: number;
  totalManual: number;
  fixedCount: number;
  confirmedCount: number;
  ignoredCount: number;
  unreviewedWarningNotice?: LocalizedText;
}

export interface PreflightResult {
  document: PreflightDocument;
  predecessorDocument?: PreflightDocument;
  referenceDate: string;
  auditedAt: string;
  holidayNotice?: LocalizedText;
  findings: PreflightFinding[];
  inventory: ExtractedInventory;
  comparison?: PredecessorComparisonSummary;
  gate: PreSendGateResult;
  disabledRules: string[];
}

export interface TextPatchOperation {
  id: string;
  action: "FX1" | "FX2";
  segmentId: string;
  start: number;
  end: number;
  originalText: string;
  replacementText: string;
}

export interface MetadataScrubPlan {
  clearCreator?: boolean;
  replaceCreator?: string;
  clearLastModifiedBy?: boolean;
  replaceLastModifiedBy?: string;
  clearTitle?: boolean;
  clearSubject?: boolean;
  clearKeywords?: boolean;
  clearDescription?: boolean;
  clearCompany?: boolean;
  clearManager?: boolean;
  resetRevision?: boolean;
  resetTotalEditingTime?: boolean;
  clearLastPrinted?: boolean;
  removeCustomPropertyNames?: string[];
  removeAllCustomProperties?: boolean;
}

export interface PatchPlan {
  textPatches: TextPatchOperation[];
  metadataScrub?: MetadataScrubPlan;
  removeComments?: boolean;
  acceptAllTrackedChanges?: boolean;
  scrubPreviewDefault?: boolean;
  stripMediaExif?: boolean;
  stripMediaAltTextPaths?: boolean;
}

export interface SkippedPatchItem {
  patchId: string;
  reason:
    | "boundary-protected"
    | "overlap-conflict"
    | "target-not-found"
    | "format-unsupported"
    | "complex-tracked-changes";
  message: LocalizedText;
}

export interface PatchVerificationReport {
  passed: boolean;
  reparseOk: boolean;
  xmlWellFormed: boolean;
  hwpxMimetypeFirstStore?: boolean;
  docxDanglingRefsCount?: number;
  unchangedEntriesVerified: number;
  mutatedUnintendedEntries: string[];
  trackedChangesRemainingCount?: number;
  errors: string[];
}

export interface PatchOutcome {
  bytes: Uint8Array;
  suggestedFileName: string;
  appliedTextPatchCount: number;
  crossStyleBoundaryPatchIds: string[];
  skippedPatches: SkippedPatchItem[];
  metadataScrubbedFields: string[];
  commentsRemovedCount: number;
  trackedChangesAccepted: boolean;
  previewTextRegenerated: boolean;
  previewImageRemoved: boolean;
  mediaExifStrippedCount: number;
  mediaAltPathsCleanedCount: number;
  verification: PatchVerificationReport;
  reparsedDocument: PreflightDocument;
}

export interface PreflightWorkerProgress {
  phase: "sniff" | "parse" | "runtime" | "audit" | "patch" | "verify";
  percent: number;
  message: LocalizedText;
}

export type PreflightWorkerRequest =
  | {
      id: number;
      type: "parse";
      fileName: string;
      bytes: ArrayBuffer;
      password?: string;
    }
  | {
      id: number;
      type: "audit";
      document: PreflightDocument;
      predecessorDocument?: PreflightDocument;
      options: PreflightOptions;
    }
  | {
      id: number;
      type: "parse-and-audit";
      fileName: string;
      bytes: ArrayBuffer;
      password?: string;
      predecessorFileName?: string;
      predecessorBytes?: ArrayBuffer;
      predecessorPassword?: string;
      options: PreflightOptions;
    }
  | {
      id: number;
      type: "patch";
      fileName: string;
      bytes: ArrayBuffer;
      document: PreflightDocument;
      plan: PatchPlan;
      password?: string;
    };

export type PreflightWorkerResponse =
  | { id: number; type: "progress"; progress: PreflightWorkerProgress }
  | { id: number; type: "parsed"; document: PreflightDocument }
  | { id: number; type: "audited"; result: PreflightResult }
  | { id: number; type: "patched"; outcome: PatchOutcome }
  | { id: number; type: "needs-hwp-worker"; format: "hwp" | "hwpx-encrypted" }
  | {
      id: number;
      type: "error";
      code: PreflightErrorCode;
      localizedMessage: LocalizedText;
      detail?: string;
    };

export type HwpWorkerRequest = {
  id: number;
  type: "parse-hwp";
  fileName: string;
  bytes: ArrayBuffer;
  password?: string;
};

export type HwpWorkerResponse =
  | { id: number; type: "progress"; progress: PreflightWorkerProgress }
  | { id: number; type: "parsed"; document: PreflightDocument }
  | {
      id: number;
      type: "error";
      code: PreflightErrorCode;
      localizedMessage: LocalizedText;
      detail?: string;
    };

export function pickLocalized(text: LocalizedText, language: PreflightLanguage): string {
  return language === "en" ? text.en : text.ko;
}
