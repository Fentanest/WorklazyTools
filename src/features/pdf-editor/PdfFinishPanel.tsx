import { useTranslation } from "react-i18next";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { acceptsFile } from "../../app/fileAccepts";
import type { DeliveryResult, IntakeContext } from "../../app/memoryHandoff";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, FileCheck2, Hash, Image as ImageIcon, Minus, PanelTop, PenLine, Plus, Redo2, SquareDashed, Stamp, Type, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { OperationProgress } from "../../components/OperationProgress";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { useWorkDesk, workDeskStore } from "../../app/workDeskStore";
import { UtilityField, UtilityInput, UtilityNotice, UtilitySelect, UtilityTextarea } from "../../components/UtilitySurface";
import { FileDropZone, FileList, PrimaryButton, SectionCard, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { useGuardedNavigate } from "../../components/AppShell";
import { useNavigate } from "react-router-dom";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import { PDF_FINISH_SAFE_PATHS } from "./pdfUi";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { featureResource } from "../../i18n/featureMessages";
import { localizedPath } from "../../i18n/languages";
import { useAppLanguage } from "../../i18n/routing";
import { cn } from "../../lib/utils";
import { PdfThumbnail } from "./PdfThumbnail";
import { inspectPdf, isWorkerSetupFailure, releasePdf } from "./pdfPreview";
import { PdfDownloadCard, PdfError, useDownloadResults } from "./pdfUi";
import {
  finishPdfFiles,
  preflightPdfFiles,
  PdfFinishEngineError,
  type PdfFinishPreflightError,
  type PdfFinishOutput,
  type PdfFinishWarningCode,
} from "./finish/engine.ts";
import { isThumbnailDisabled, createPageSelection, toggleThumbnailPage, type PageParity } from "./finish/selection.ts";
import { parseFilenameLimit } from "./finish/tokens.ts";
import { bottomMaskSelectedTargets, type BottomMaskUnit } from "./finish/bottomMask.ts";
import { pdfBinderCopy } from "./pdfBinderCopy";
import type { FinishRegion } from "./finish/geometry.ts";
import type { PdfWatermarkSettings, WatermarkContentKind, WatermarkLayer, WatermarkPattern, WatermarkRegion } from "./finish/watermark.ts";
import { commitStamp, createStampHistory, redoStamp, undoStamp, type NormalizedStamp } from "./finish/stamp.ts";
import type { PdfFormMode, PdfStructureOptions } from "./finish/structure.ts";
import { DEFAULT_RASTER_DPI, DEFAULT_RASTER_FORMAT, RASTER_DPI_VALUES, type RasterDpi } from "./finish/raster.ts";
import type { RasterOutputFormat } from "./finish/canvasPolicy.ts";
import { createLocalId, type PdfFinishPreset, type PdfFinishTab, type PdfPageItem } from "./types";
import {
  disposeFinishOutputs,
  emptySelection,
  formatFinishWarning,
  formatPreflightError,
  implementedTab,
  initialStamp,
  inspectionErrorMessage,
  numericInput,
  type FinishCopy,
  type FinishFormState,
} from "./pdfFinishHelpers.ts";
import { FinishPreview } from "./PdfFinishPreview.tsx";

type ImplementedFinishTab = PdfFinishTab;

interface FinishSource {
  key: string;
  file: File;
  pageCount: number;
}

const DEFAULT_FORMS: Record<ImplementedFinishTab, FinishFormState> = {
  "page-numbers": { template: "{page} / {pages}", region: "bottom-center", fontSize: "10", color: "#34343a", margin: "24", filenameLimit: "" },
  "header-footer": { template: "{filename} · {date}", region: "top-center", fontSize: "10", color: "#34343a", margin: "24", filenameLimit: "" },
  watermark: { template: "CONFIDENTIAL", region: "center", fontSize: "36", color: "#8b3f55", margin: "24", filenameLimit: "" },
  stamp: { template: "", region: "center", fontSize: "10", color: "#34343a", margin: "0", filenameLimit: "" },
};

const regions: FinishRegion[] = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];
const watermarkRegions: WatermarkRegion[] = ["top-left", "top-center", "top-right", "center", "bottom-left", "bottom-center", "bottom-right"];

export function PdfFinishPanel({ preset, handoffIntake, handoffIntent, onHandoffAccepted, onHandoffFailed, organizePath, onBackToOrganize }: {
  preset: PdfFinishPreset;
  /**
   * Prepared handoff from organize. The panel inserts it
   * via the normal inspection path and acks only on inspection success.
   */
  handoffIntake?: { blob: Blob; name: string; generation: number; attempt: number } | null;
  handoffIntent?: "page-numbers";
  onHandoffAccepted?: (generation: number, attempt: number) => void;
  /**
   * Reports the completed intake inspection's failure, bound to
   * the exact (generation, attempt) that ran it, plus whether the failure
   * implicates the shared pdfjs runtime (worker/module unloadable) as
   * opposed to bad content. Only the former can poison the module and
   * justify spending a fresh epoch on retry. Unknown shapes count as
   * content: every completed inspection notifies exactly once, so nothing
   * hangs in silence.
   */
  onHandoffFailed?: (generation: number, attempt: number, isWorkerFailure: boolean) => void;
  /** Localized organize path for [① 정리로 돌아가기]. */
  organizePath?: string;
  /**
   * Arms the organize reopen (passes the files to reopen) and returns the
   * target path, or null when there is nothing to reopen. Called inside the
   * guarded perform so Stay never leaves stale reopen state behind.
   */
  onBackToOrganize?: (files: File[]) => string | null;
}) {
  const language = useAppLanguage();
  const { t } = useTranslation("common");
  const { profile } = useWorkDesk();
  const intakeElementRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const requestGuardedNavigate = useGuardedNavigate();
  const copy = featureResource<FinishCopy>(language, "pdf.finish");
  const [activeTab, setActiveTab] = useState<ImplementedFinishTab>(() => implementedTab(preset.initialTab));
  const [enabled, setEnabled] = useState<Record<ImplementedFinishTab, boolean>>(() => ({
    "page-numbers": preset.initialTab === "page-numbers",
    "header-footer": preset.initialTab === "header-footer",
    watermark: preset.initialTab === "watermark",
    stamp: preset.initialTab === "stamp",
  }));
  const [forms, setForms] = useState(DEFAULT_FORMS);
  const [templateLimitNotices, setTemplateLimitNotices] = useState<Record<ImplementedFinishTab, boolean>>({ "page-numbers": false, "header-footer": false, watermark: false, stamp: false });
  const [watermark, setWatermark] = useState<{
    content: WatermarkContentKind;
    image?: File;
    layer: WatermarkLayer;
    pattern: WatermarkPattern;
    rotation: string;
    opacity: string;
    sizePercent: string;
    gap: string;
    offsetX: string;
    offsetY: string;
  }>({ content: "text", layer: "foreground", pattern: "single", rotation: "-32", opacity: "0.2", sizePercent: "60", gap: "72", offsetX: "24", offsetY: "24" });
  const [stampImage, setStampImage] = useState<File>();
  const [stampImageStatus, setStampImageStatus] = useState<"empty" | "loading" | "ready" | "error">("empty");
  const [stampHistory, setStampHistory] = useState(() => createStampHistory(initialStamp()));
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [structure, setStructure] = useState<PdfStructureOptions>({ removeMetadata: false, removeAnnotations: false, removeAttachments: false, formMode: "preserve" });
  const [rasterEnabled, setRasterEnabled] = useState(false);
  const [rasterDpi, setRasterDpi] = useState<RasterDpi>(DEFAULT_RASTER_DPI);
  const [rasterFormat, setRasterFormat] = useState<RasterOutputFormat>(DEFAULT_RASTER_FORMAT);
  const [file, setFile] = useState<File | null>(null);
  const [sources, setSources] = useState<FinishSource[]>([]);
  const [fileKey, setFileKey] = useState("");
  const [pageCount, setPageCount] = useState(0);
  const [rangeText, setRangeText] = useState("");
  const [parity, setParity] = useState<PageParity>("all");
  const [startNumber, setStartNumber] = useState("1");
  const [startPage, setStartPage] = useState("1");
  const [excludeCover, setExcludeCover] = useState(false);
  const [bottomMaskEnabled, setBottomMaskEnabled] = useState(false);
  const [bottomMaskUnit, setBottomMaskUnit] = useState<BottomMaskUnit>("percent");
  const [bottomMaskValue, setBottomMaskValue] = useState("4");
  const [maskPreviewConfirmed, setMaskPreviewConfirmed] = useState(false);
  const [maskPreviewStatuses, setMaskPreviewStatuses] = useState<Record<string, "rendering" | "ready" | "failed">>({});
  const appliedHandoffPresetRef = useRef("");
  const maskCopy = pdfBinderCopy(language).finish;
  const [error, setError] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [preflight, setPreflight] = useState<{
    status: "idle" | "checking" | "ready";
    errors: PdfFinishPreflightError[];
    warnings: PdfFinishWarningCode[];
    embeddedFontOutputCount: number;
    failure: string;
  }>({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
  const operation = useOperationProgress();
  const download = useDownloadResults();
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const executionOwnerRef = useRef(0);
  const fileLifecycleControllerRef = useRef<AbortController | undefined>(undefined);
  const fileRequestRef = useRef(0);
  const previewOwnerRef = useRef<Set<object> | undefined>(undefined);
  const fileRef = useRef<File | null>(null);
  const sourcesRef = useRef<FinishSource[]>([]);
  const tabPanelId = useId();
  const form = forms[activeTab];
  const profileChipFields = (["name", "department", "company", "watermarkText"] as const).flatMap((field) => {
    const value = profile[field];
    return typeof value === "string" && value.trim() !== "" ? [{ field, value }] : [];
  });
  const locked = inspecting || operation.status === "running";
  // Finish protection: sources present and no
  // *saved* result yet. A produced result alone does not clear the guard —
  // only an actual download click / completed share does. Safe only on the
  // five finish paths (exact set, no OR).
  // Saved state is tracked per result URL; partial results and the
  // post-cancel preserved output use the same rule.
  const [presetSaved, setPresetSaved] = useState(false);
  useEffect(() => {
    setPresetSaved(false);
  }, [activeTab, forms, watermark, structure, download.results]);
  const [savedResultUrls, setSavedResultUrls] = useState<ReadonlySet<string>>(new Set());
  const markResultSaved = useCallback((url: string) => {
    setSavedResultUrls((current) => {
      if (current.has(url)) return current;
      const next = new Set(current);
      next.add(url);
      return next;
    });
  }, []);
  const finishHasWork =
    inspecting || (sources.length > 0 &&
    (download.results.length === 0 || download.results.some((result) => !savedResultUrls.has(result.url))));
  useUnsavedWorkGuard("pdf-finish", finishHasWork, {
    kind: "files",
    scopePath: "/tools/pdf-editor/finish",
    safePaths: [...PDF_FINISH_SAFE_PATHS],
    messageKey: "pdf.messages.PdfEditorPage.unsavedFinish",
  });
  const fontSize = numericInput(form.fontSize);
  const margin = numericInput(form.margin);
  const startingNumber = numericInput(startNumber);
  const startingPage = numericInput(startPage);
  const watermarkRotation = numericInput(watermark.rotation);
  const watermarkOpacity = numericInput(watermark.opacity);
  const watermarkSize = numericInput(watermark.sizePercent);
  const watermarkGap = numericInput(watermark.gap);
  const watermarkOffsetX = numericInput(watermark.offsetX);
  const watermarkOffsetY = numericInput(watermark.offsetY);
  const validLowerBound = Number.isSafeInteger(startingPage) && startingPage >= 1;
  const segmenterSupported = typeof Intl.Segmenter === "function";
  const headerFilenameParsed = parseFilenameLimit(forms["header-footer"].filenameLimit);
  const headerFilenamePolicy = headerFilenameParsed.valid ? { limit: headerFilenameParsed.limit } : undefined;
  const headerFilenameError = !headerFilenameParsed.valid
    ? copy.filenameLimitError
    : headerFilenameParsed.limit !== null && !segmenterSupported
      ? copy.filenameLimitUnsupported
      : "";
  const lowerBound = useMemo(
    () => validLowerBound ? { startPage: startingPage, excludeCover } : null,
    [excludeCover, startingPage, validLowerBound],
  );

  useEffect(() => {
    const tab = implementedTab(preset.initialTab);
    setActiveTab(tab);
    setEnabled((current) => ({ ...current, [tab]: true }));
  }, [preset.initialTab]);
  useEffect(() => {
    if (!handoffIntake || handoffIntent !== "page-numbers") return;
    const key = `${handoffIntake.generation}:${handoffIntake.attempt}`;
    if (appliedHandoffPresetRef.current === key) return;
    appliedHandoffPresetRef.current = key;
    setActiveTab("page-numbers");
    setEnabled((current) => ({ ...current, "page-numbers": true }));
    setForms((current) => ({ ...current, "page-numbers": { ...current["page-numbers"], template: "- {page} / {pages} -" } }));
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    setRiskAccepted(false);
    download.clearResults();
  }, [download, handoffIntent, handoffIntake]);
  useEffect(() => { fileRef.current = file; }, [file]);
  useEffect(() => { sourcesRef.current = sources; }, [sources]);
  useEffect(() => {
    if (!stampImage) {
      setStampImageStatus("empty");
      return;
    }
    const type = stampImage.type.toLowerCase();
    const name = stampImage.name.toLowerCase();
    if (!(type === "image/png" || type === "image/jpeg" || name.endsWith(".png") || name.endsWith(".jpg") || name.endsWith(".jpeg"))) {
      setStampImageStatus("error");
      return;
    }
    const url = URL.createObjectURL(stampImage);
    const image = new Image();
    let active = true;
    setStampImageStatus("loading");
    image.onload = () => {
      if (!active || image.naturalWidth <= 0 || image.naturalHeight <= 0) return;
      setStampHistory(createStampHistory(initialStamp(image.naturalWidth / image.naturalHeight)));
      setStampImageStatus("ready");
    };
    image.onerror = () => { if (active) setStampImageStatus("error"); };
    image.src = url;
    return () => {
      active = false;
      image.onload = null;
      image.onerror = null;
      URL.revokeObjectURL(url);
    };
  }, [stampImage]);
  useEffect(() => () => {
    executionOwnerRef.current += 1;
    controllerRef.current?.abort();
    fileLifecycleControllerRef.current?.abort();
    // Invalidate in-flight inspections so a late completion cannot
    // commit or notify after unmount (leave/discard paths rely on this).
    fileRequestRef.current += 1;
    if (fileRef.current) void releasePdf(fileRef.current);
    for (const source of sourcesRef.current) {
      if (source.file !== fileRef.current) void releasePdf(source.file);
    }
  }, []);

  const selectionEvaluation = useMemo(() => {
    if (!pageCount || !lowerBound) return { selection: emptySelection(), error: "" };
    const result = createPageSelection(pageCount, rangeText, parity, lowerBound);
    return "error" in result ? { selection: result.state, error: result.error } : { selection: result, error: "" };
  }, [lowerBound, pageCount, parity, rangeText]);
  const selection = selectionEvaluation.selection;
  const batchSelection = useMemo(() => {
    if (!lowerBound) return { files: [], error: "" };
    const files = [];
    for (const source of sources) {
      const result = createPageSelection(source.pageCount, rangeText, parity, lowerBound);
      if ("error" in result) return { files: [], error: result.error };
      files.push({ key: source.key, file: source.file, selection: result });
    }
    return { files, error: "" };
  }, [lowerBound, parity, rangeText, sources]);

  const bottomMaskActive = enabled["page-numbers"] && bottomMaskEnabled;
  const bottomMaskNumber = numericInput(bottomMaskValue);
  const bottomMaskError = !bottomMaskActive
    ? ""
    : !bottomMaskValue.trim() || !Number.isFinite(bottomMaskNumber)
      ? maskCopy.heightRequired
      : bottomMaskUnit === "percent"
        ? bottomMaskNumber < 1 || bottomMaskNumber > 25 ? maskCopy.percentRange : ""
        : bottomMaskNumber < 8 || bottomMaskNumber > 180 ? maskCopy.ptRange : "";
  const bottomMaskSettings = bottomMaskActive && !bottomMaskError ? { unit: bottomMaskUnit, value: bottomMaskNumber } : undefined;
  const sourcesKey = useMemo(() => sources.map((source) => source.key).join("|"), [sources]);
  const maskResetKey = `${sourcesKey}|${bottomMaskActive}|${bottomMaskUnit}|${bottomMaskValue}|${rangeText}|${parity}|${startPage}|${excludeCover}`;
  const maskPreviewGroups = useMemo(() => {
    if (!bottomMaskActive) return [];
    return batchSelection.files.flatMap((entry) => {
      if (entry.selection.exactPages.length === 0) return [];
      return [{
        key: entry.key,
        file: entry.file,
        pageCount: entry.selection.totalPages,
        pages: bottomMaskSelectedTargets(entry.selection.exactPages),
      }];
    });
  }, [batchSelection.files, bottomMaskActive]);
  const maskStatusCallbacks = useMemo(() => {
    const callbacks = new Map<string, (status: "rendering" | "ready" | "failed") => void>();
    for (const group of maskPreviewGroups) {
      for (const pageNumber of group.pages) {
        const cardKey = `${maskResetKey}::${group.key}:${pageNumber}`;
        callbacks.set(`${group.key}:${pageNumber}`, (status) => {
          setMaskPreviewStatuses((current) => current[cardKey] === status ? current : { ...current, [cardKey]: status });
        });
      }
    }
    return callbacks;
  }, [maskPreviewGroups, maskResetKey]);
  const totalMaskPreviewCount = useMemo(
    () => maskPreviewGroups.reduce((sum, group) => sum + group.pages.length, 0),
    [maskPreviewGroups],
  );
  const allMaskPreviewsReady = useMemo(
    () => totalMaskPreviewCount > 0 && maskPreviewGroups.every((group) =>
      group.pages.every((pageNumber) => maskPreviewStatuses[`${maskResetKey}::${group.key}:${pageNumber}`] === "ready"),
    ),
    [maskPreviewGroups, maskPreviewStatuses, maskResetKey, totalMaskPreviewCount],
  );
  const maskPreviewBlocked = bottomMaskActive && (!!bottomMaskError || !allMaskPreviewsReady || !maskPreviewConfirmed);

  useEffect(() => {
    setMaskPreviewConfirmed(false);
    setMaskPreviewStatuses((current) => {
      const prefix = `${maskResetKey}::`;
      const entries = Object.entries(current).filter(([key]) => key.startsWith(prefix));
      return entries.length === Object.keys(current).length ? current : Object.fromEntries(entries);
    });
  }, [maskResetKey]);

  useEffect(() => {
    if (bottomMaskActive || sources.length <= 1) return;
    for (let index = 1; index < sources.length; index += 1) {
      void releasePdf(sources[index].file);
    }
  }, [bottomMaskActive, sources]);

  const pages = useMemo<PdfPageItem[]>(() => file ? Array.from({ length: pageCount }, (_, index) => ({
    id: `${fileKey}-page-${index + 1}`,
    sourceId: fileKey,
    sourceName: file.name,
    sourcePageIndex: index,
    rotation: 0,
  })) : [], [file, fileKey, pageCount]);

  const updateForm = <K extends keyof FinishFormState>(field: K, value: FinishFormState[K]) => {
    if (Object.is(forms[activeTab][field], value)) return;
    setForms((current) => ({ ...current, [activeTab]: { ...current[activeTab], [field]: value } }));
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    setRiskAccepted(false);
    if (field === "template" && typeof value === "string" && value.length < 300) {
      setTemplateLimitNotices((current) => ({ ...current, [activeTab]: false }));
    }
    download.clearResults();
  };

  const appendProfileText = (text: string) => {
    const current = forms[activeTab].template;
    const separator = current.length > 0 ? " " : "";
    const combined = `${current}${separator}${text}`;
    const next = combined.slice(0, 300);
    if (next === current) {
      if (combined.length > 300) setTemplateLimitNotices((notice) => ({ ...notice, [activeTab]: true }));
      return;
    }
    updateForm("template", next);
    if (combined.length > 300) setTemplateLimitNotices((notice) => ({ ...notice, [activeTab]: true }));
  };

  const saveFinishPreset = () => {
    const saved = workDeskStore.savePreset({
      toolId: "pdf-editor",
      name: t("workdesk.retention.pdfEditorPresetName" as never, { defaultValue: "PDF editor preset" }),
      options: {
        activeTab,
        template: form.template,
        region: form.region,
        fontSize: form.fontSize,
        color: form.color,
        margin: form.margin,
        "watermark.layer": watermark.layer,
        "watermark.pattern": watermark.pattern,
        "watermark.rotation": watermark.rotation,
        "watermark.opacity": watermark.opacity,
        "watermark.sizePercent": watermark.sizePercent,
        "structure.removeMetadata": structure.removeMetadata,
        "structure.removeAnnotations": structure.removeAnnotations,
        "structure.removeAttachments": structure.removeAttachments,
        "structure.formMode": structure.formMode,
      },
    });
    setPresetSaved(Boolean(saved));
  };

  const updateWatermark = <K extends keyof typeof watermark>(field: K, value: (typeof watermark)[K]) => {
    if (Object.is(watermark[field], value)) return;
    setWatermark((current) => ({ ...current, [field]: value }));
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    setRiskAccepted(false);
    download.clearResults();
  };

  const resetStampValidation = () => {
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    setRiskAccepted(false);
    download.clearResults();
  };

  const updateStampImage = (image?: File) => {
    setStampImage(image);
    setStampImageStatus(image ? "loading" : "empty");
    resetStampValidation();
  };

  const updateStampPlacement = (next: NormalizedStamp) => {
    setStampHistory((current) => commitStamp(current, next));
    resetStampValidation();
  };

  const nudgeStamp = (change: Partial<Pick<NormalizedStamp, "cx" | "cy" | "rw">>) => {
    const current = stampHistory.present;
    updateStampPlacement({
      ...current,
      cx: Math.min(1, Math.max(0, change.cx ?? current.cx)),
      cy: Math.min(1, Math.max(0, change.cy ?? current.cy)),
      rw: Math.min(1, Math.max(0.05, change.rw ?? current.rw)),
    });
  };

  const stepStampHistory = (direction: "undo" | "redo") => {
    setStampHistory((current) => direction === "undo" ? undoStamp(current) : redoStamp(current));
    resetStampValidation();
  };

  const updatePreflightInput = <T,>(currentValue: T, nextValue: T, setValue: (value: T) => void) => {
    if (Object.is(currentValue, nextValue)) return;
    setValue(nextValue);
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    setRiskAccepted(false);
    download.clearResults();
  };

  const updateStructure = <K extends keyof PdfStructureOptions>(field: K, value: PdfStructureOptions[K]) => {
    setStructure((current) => ({ ...current, [field]: value }));
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    download.clearResults();
  };

  const updateRaster = (next: { enabled?: boolean; dpi?: RasterDpi; format?: RasterOutputFormat }) => {
    if (next.enabled !== undefined) setRasterEnabled(next.enabled);
    if (next.dpi !== undefined) setRasterDpi(next.dpi);
    if (next.format !== undefined) setRasterFormat(next.format);
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    download.clearResults();
  };

  const resetBottomMaskValidation = () => {
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    setRiskAccepted(false);
    download.clearResults();
  };

  const updateBottomMaskEnabled = (checked: boolean) => {
    if (Object.is(bottomMaskEnabled, checked)) return;
    setBottomMaskEnabled(checked);
    resetBottomMaskValidation();
  };

  const updateBottomMaskUnit = (unit: BottomMaskUnit) => {
    if (unit === bottomMaskUnit) return;
    setBottomMaskUnit(unit);
    resetBottomMaskValidation();
  };

  const updateBottomMaskValue = (value: string) => {
    if (value === bottomMaskValue) return;
    setBottomMaskValue(value);
    resetBottomMaskValidation();
  };

  const selectTab = (tab: ImplementedFinishTab) => {
    if (activeTab === tab) return;
    setActiveTab(tab);
    setError("");
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    setRiskAccepted(false);
  };

  const setDecorationEnabled = (tab: ImplementedFinishTab, value: boolean) => {
    setEnabled((current) => ({ ...current, [tab]: value }));
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    setRiskAccepted(false);
    download.clearResults();
  };

  const noteTemplateLimitAttempt = (currentValue: string, selectionStart: number | null, selectionEnd: number | null, inserted: string) => {
    const selectedLength = Math.max(0, (selectionEnd ?? currentValue.length) - (selectionStart ?? currentValue.length));
    if (currentValue.length - selectedLength + inserted.length > 300) {
      setTemplateLimitNotices((current) => ({ ...current, [activeTab]: true }));
    }
  };

  const updatePreviewing = useCallback((next: boolean, owner: object) => {
    if (next) {
      const owners = previewOwnerRef.current ?? new Set<object>();
      owners.add(owner);
      previewOwnerRef.current = owners;
      setPreviewing(true);
    } else if (previewOwnerRef.current?.delete(owner) && previewOwnerRef.current.size === 0) {
      previewOwnerRef.current = undefined;
      setPreviewing(false);
    }
  }, []);

  // Request id of the in-flight intake inspection (null when the
  // latest request is not an intake or has settled). Both handoff signals are
  // emitted from the completion of exactly this request, never inferred from
  // render state, so an earlier attempt's error/inspecting cannot leak into a
  // newer attempt.
  const pendingIntakeRequestRef = useRef<number | null>(null);
  const handoffRollback = useRef<{ requestId: number; signal: AbortSignal; controller: AbortController; files: File[] } | null>(null);

  const replaceFile = async (incoming: File[], intake?: { generation: number; attempt: number }, context?: IntakeContext): Promise<DeliveryResult | undefined> => {
    if (!incoming.length || context?.signal.aborted) return;
    if (!context && incoming.some((next) => !/\.pdf$/iu.test(next.name) && next.type !== "application/pdf")) {
      setError(copy.invalidFile);
      return;
    }
    const requestId = fileRequestRef.current + 1;
    fileRequestRef.current = requestId;
    pendingIntakeRequestRef.current = intake ? requestId : null;
    executionOwnerRef.current += 1;
    fileLifecycleControllerRef.current?.abort();
    controllerRef.current?.abort();
    const controller = new AbortController();
    fileLifecycleControllerRef.current = controller;
    const isCurrent = () => !controller.signal.aborted && !context?.signal.aborted && fileRequestRef.current === requestId;
    const abort = () => controller.abort();
    context?.signal.addEventListener("abort", abort, { once: true });
    const previous = fileRef.current;
    const retainPrimary = previous === incoming[0];
    const retainedSources = new Map(sources.map(source => [source.file, source]));
    handoffRollback.current = context ? { requestId, signal: context.signal, controller, files: incoming.filter(next => !retainedSources.has(next)) } : null;
    setInspecting(true);
    const resetForInput = () => {
      previewOwnerRef.current?.clear(); previewOwnerRef.current = undefined; setPreviewing(false); setError("");
      setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
      setRiskAccepted(false); operation.reset(); download.clearResults();
    };
    if (!context) resetForInput();
    try {
      const inspectedSources: FinishSource[] = [];
      const rejected: DeliveryResult["rejected"] = [];
      for (const next of incoming) {
        if (!isCurrent()) return;
        const retained = retainedSources.get(next);
        if (retained) { inspectedSources.push(retained); continue; }
        try {
          if (context && !acceptsFile("pdf-finish", next)) throw new Error(copy.invalidFile);
          const inspected = await inspectPdf(next, language, { requirePdfLibCompatibility: true, signal: controller.signal });
          if (inspectedSources.length > 0) await releasePdf(next);
          if (!isCurrent()) { void releasePdf(next); return; }
          inspectedSources.push({ key: createLocalId("finish-source"), file: next, pageCount: inspected.pageCount });
        } catch (reason) {
          if (!context) throw reason;
          void releasePdf(next);
          if (!isCurrent()) return;
          rejected.push({ file: next, reasonCode: "unreadable-document" });
        }
      }
      if (!isCurrent()) return;
      const result: DeliveryResult = { status: rejected.length ? (inspectedSources.length ? "partial" : "rejected") : "accepted", accepted: inspectedSources.map(source => source.file), rejected };
      if (!inspectedSources.length) return result;
      const first = inspectedSources[0];
      // Re-check ownership right before committing: a discard, leave,
      // or newer request may have invalidated this run after its last await.
      if (!isCurrent()) return;
      if (context) resetForInput();
      const nextFiles = new Set(inspectedSources.map((source) => source.file));
      if (previous && !retainPrimary) void releasePdf(previous);
      for (const oldSource of sourcesRef.current) {
        if (!nextFiles.has(oldSource.file)) void releasePdf(oldSource.file);
      }
      fileRef.current = first.file;
      setFile(first.file);
      setSources(inspectedSources);
      setFileKey(first.key);
      setPageCount(first.pageCount);
      if (!retainPrimary) { setRangeText(`1-${first.pageCount}`); setParity("all"); }
      if (intake || context) {
        // Ack only after this exact intake request inspected successfully.
        // Order: finish protection first (direct registry write),
        // then the ack, which lets the parent release the result guard.
        pendingIntakeRequestRef.current = null;
        setUnsavedWork("pdf-finish", {
          hasWork: true,
          kind: "files",
          scopePath: "/tools/pdf-editor/finish",
          safePaths: [...PDF_FINISH_SAFE_PATHS],
          messageKey: "pdf.messages.PdfEditorPage.unsavedFinish",
        });
        if (intake) onHandoffAccepted?.(intake.generation, intake.attempt);
      }
      if (!context && handoff.notReceived) handoff.dismiss();
      return result;
    } catch (reason) {
      if (!isCurrent()) return;
      if (intake) {
        // The failure of this completed intake request, bound to its
        // own (generation, attempt). Every completed intake inspection
        // notifies exactly once; unknown shapes classify as content (no
        // epoch), so nothing waits in silence. Structural classification
        // (not instanceof): the preview module may be duplicated across lazy
        // chunks, but the failure shape still classifies.
        pendingIntakeRequestRef.current = null;
        onHandoffFailed?.(intake.generation, intake.attempt, isWorkerSetupFailure(reason));
      }
      setError(inspectionErrorMessage(reason, language, copy));
      for (const next of incoming) if (!retainedSources.has(next)) await releasePdf(next);
    } finally {
      context?.signal.removeEventListener("abort", abort);
      if (handoffRollback.current?.requestId === requestId) handoffRollback.current = null;
      if (!isCurrent()) for (const next of incoming) if (!retainedSources.has(next)) void releasePdf(next);
      if (isCurrent()) setInspecting(false);
    }
  };

  const removeFile = (index?: number) => {
    handoffRollback.current = null;
    if (index !== undefined && sources.length > 1) {
      void replaceFile(sources.filter((_, sourceIndex) => sourceIndex !== index).map(({ file: sourceFile }) => sourceFile));
      return;
    }
    fileRequestRef.current += 1;
    executionOwnerRef.current += 1;
    fileLifecycleControllerRef.current?.abort();
    fileLifecycleControllerRef.current = undefined;
    controllerRef.current?.abort();
    const current = fileRef.current;
    fileRef.current = null;
    if (current) void releasePdf(current);
    for (const oldSource of sourcesRef.current) {
      if (oldSource.file !== current) void releasePdf(oldSource.file);
    }
    sourcesRef.current = [];
    setInspecting(false);
    previewOwnerRef.current?.clear();
    previewOwnerRef.current = undefined;
    setPreviewing(false);
    setFile(null);
    setSources([]);
    setPageCount(0);
    setRangeText("");
    setError("");
    setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
    setRiskAccepted(false);
    operation.reset();
    download.clearResults();
  };

  const handoff = useHandoffReceiver("pdf-finish", {
    kind: "inspection",
    receive: async (entry, context) => await replaceFile(entry.files, undefined, context)
      ?? { status: "cancelled", accepted: [], rejected: [] },
    invalidate: () => {
      const rollback = handoffRollback.current;
      if (!rollback?.signal.aborted) return;
      handoffRollback.current = null;
      if (rollback.requestId !== fileRequestRef.current) return;
      fileRequestRef.current++;
      rollback.controller.abort();
      rollback.files.forEach(file => { void releasePdf(file); });
      if (fileLifecycleControllerRef.current === rollback.controller) {
        fileLifecycleControllerRef.current = undefined; setInspecting(false); operation.reset();
      }
      // No removeFile(): the previously inspected document and its options,
      // output/preflight state stay owned by the user until a successful swap.

    },
  });
  const downloadReceived = () => {
    for (const file of handoff.recoveryFiles) {
      const url = URL.createObjectURL(file);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = file.name;
      document.body.append(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
    setTimeout(() => handoff.dismiss(), 0);
  };

  // Prepared handoff intake: insert through the normal
  // inspection path. The ack goes out only after inspection success, and the
  // finish protection is registered first (direct setUnsavedWork, so the
  // registry — not the hook effect — defines the order).
  // No consumed-once guard. A StrictMode remount aborts the first insert
  // via the lifecycle controller, and the re-setup must start it again;
  // treating the aborted run as consumed leaves the intake empty forever.
  // Superseded runs exit silently through the fileRequestRef generation
  // check inside replaceFile, so re-running is always safe.
  useEffect(() => {
    if (!handoffIntake) {
      // The intake was withdrawn (discard/back/accepted). If its
      // inspection is still in flight, invalidate it so a late completion
      // can neither commit nor notify, and drop the pending inspection flag
      // so the finish guard does not stick on. A settled request (e.g. an
      // acked intake whose file is now live) is left alone: its lifecycle
      // signal drives the committed file's preview.
      if (pendingIntakeRequestRef.current !== null && pendingIntakeRequestRef.current === fileRequestRef.current) {
        pendingIntakeRequestRef.current = null;
        fileRequestRef.current += 1;
        fileLifecycleControllerRef.current?.abort();
        fileLifecycleControllerRef.current = undefined;
        setInspecting(false);
      }
      return;
    }
    void replaceFile(
      [new File([handoffIntake.blob], handoffIntake.name, { type: "application/pdf" })],
      { generation: handoffIntake.generation, attempt: handoffIntake.attempt },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoffIntake]);
  const backToOrganizePath = organizePath ?? localizedPath(language, "/tools/pdf-editor");
  const backToOrganize = () => {
    requestGuardedNavigate(backToOrganizePath, () => {
      const target = onBackToOrganize
        ? onBackToOrganize(sources.map(({ file: sourceFile }) => sourceFile))
        : backToOrganizePath;
      if (!target) return false;
      navigate(target);
      return true;
    });
  };

  const watermarkActive = activeTab === "watermark";
  const stampActive = activeTab === "stamp";
  const watermarkForm = forms.watermark;
  const watermarkSettings: PdfWatermarkSettings | undefined = enabled.watermark ? {
    ...watermark,
    region: watermarkForm.region,
    rotation: watermarkRotation,
    opacity: watermarkOpacity,
    sizePercent: watermarkSize,
    gap: watermarkGap,
    offsetX: watermarkOffsetX,
    offsetY: watermarkOffsetY,
  } : undefined;
  const stampSettings = enabled.stamp && stampImage && stampImageStatus === "ready"
    ? { image: stampImage, placement: stampHistory.present }
    : undefined;
  const textDecorations = (["page-numbers", "header-footer"] as const)
    .filter((tab) => enabled[tab])
    .map((tab) => {
      const { filenameLimit: _filenameLimit, ...rest } = forms[tab];
      return {
        ...rest,
        region: forms[tab].region as FinishRegion,
        fontSize: numericInput(forms[tab].fontSize),
        margin: numericInput(forms[tab].margin),
        ...(tab === "header-footer" && headerFilenamePolicy ? { filenamePolicy: headerFilenamePolicy } : {}),
        ...(tab === "page-numbers" && bottomMaskSettings ? { bottomMask: bottomMaskSettings } : {}),
        startNumber: startingNumber,
        startPage: startingPage,
        excludeCover,
        opacity: 0.9,
      };
    });
  const baseForm = enabled.watermark ? watermarkForm : DEFAULT_FORMS["page-numbers"];
  const finishOptions = {
    template: baseForm.template,
    region: baseForm.region,
    fontSize: numericInput(baseForm.fontSize),
    color: baseForm.color,
    margin: numericInput(baseForm.margin),
    startNumber: startingNumber,
    startPage: startingPage,
    excludeCover,
    opacity: 0.9,
    textDecorations,
    watermark: watermarkSettings,
    stamp: stampSettings,
    structure,
    raster: { enabled: rasterEnabled, dpi: rasterDpi, format: rasterFormat },
  };
  const baseFieldErrors = useMemo(() => ({
    fontSize: stampActive || watermarkActive && watermark.content === "image" ? "" : !Number.isFinite(fontSize) || fontSize < 6 || fontSize > 72 ? copy.fieldErrors.fontSize : "",
    margin: stampActive ? "" : !Number.isFinite(margin) || margin < 0 || margin > 144 ? copy.fieldErrors.margin : "",
    startNumber: stampActive ? "" : !Number.isSafeInteger(startingNumber) ? copy.fieldErrors.startNumber : "",
    startPage: stampActive ? "" : !validLowerBound ? copy.fieldErrors.startPage : "",
    template: stampActive || watermarkActive && watermark.content === "image" ? "" : !form.template ? copy.fieldErrors.template : form.template.length > 300 ? copy.fieldErrors.templateLength : "",
    image: stampActive
      ? !stampImage || stampImageStatus === "error" ? copy.fieldErrors.stampImage : stampImageStatus === "loading" ? copy.fieldErrors.imageLoading : ""
      : watermarkActive && watermark.content === "image" && !watermark.image ? copy.fieldErrors.image : "",
    rotation: watermarkActive && (!Number.isFinite(watermarkRotation) || watermarkRotation < -180 || watermarkRotation > 180) ? copy.fieldErrors.rotation : "",
    opacity: watermarkActive && (!Number.isFinite(watermarkOpacity) || watermarkOpacity < 0.01 || watermarkOpacity > 1) ? copy.fieldErrors.opacity : "",
    sizePercent: watermarkActive && (!Number.isFinite(watermarkSize) || watermarkSize < 1 || watermarkSize > 100) ? copy.fieldErrors.size : "",
    gap: watermarkActive && watermark.pattern === "tile" && (!Number.isFinite(watermarkGap) || watermarkGap < 0 || watermarkGap > 2_000) ? copy.fieldErrors.gap : "",
    offsetX: watermarkActive && watermark.pattern === "tile" && (!Number.isFinite(watermarkOffsetX) || watermarkOffsetX < -2_000 || watermarkOffsetX > 2_000) ? copy.fieldErrors.offset : "",
    offsetY: watermarkActive && watermark.pattern === "tile" && (!Number.isFinite(watermarkOffsetY) || watermarkOffsetY < -2_000 || watermarkOffsetY > 2_000) ? copy.fieldErrors.offset : "",
    filenameLimit: activeTab === "header-footer" ? headerFilenameError : "",
  }), [copy.fieldErrors, fontSize, form.template, margin, stampActive, stampImage, stampImageStatus, startingNumber, validLowerBound, watermark.content, watermark.image, watermark.pattern, watermarkActive, watermarkGap, watermarkOffsetX, watermarkOffsetY, watermarkOpacity, watermarkRotation, watermarkSize, activeTab, headerFilenameError]);
  const baseFieldError = enabled[activeTab] ? Object.values(baseFieldErrors).find(Boolean) ?? "" : "";
  const combinedFieldError = baseFieldError
    || (enabled["header-footer"] && headerFilenameError ? headerFilenameError : "")
    || (!Number.isSafeInteger(startingNumber) ? copy.fieldErrors.startNumber : "")
    || (!validLowerBound ? copy.fieldErrors.startPage : "")
    || (textDecorations.some(({ fontSize: size }) => !Number.isFinite(size) || size < 6 || size > 72) ? copy.fieldErrors.fontSize : "")
    || (textDecorations.some(({ margin: value }) => !Number.isFinite(value) || value < 0 || value > 144) ? copy.fieldErrors.margin : "")
    || (textDecorations.some(({ template }) => !template || template.length > 300) ? copy.fieldErrors.template : "")
    || (enabled.watermark && watermark.content === "text" && (!watermarkForm.template || watermarkForm.template.length > 300) ? copy.fieldErrors.template : "")
    || (enabled.watermark && watermark.content === "text" && (!Number.isFinite(numericInput(watermarkForm.fontSize)) || numericInput(watermarkForm.fontSize) < 6 || numericInput(watermarkForm.fontSize) > 72) ? copy.fieldErrors.fontSize : "")
    || (enabled.watermark && (!Number.isFinite(numericInput(watermarkForm.margin)) || numericInput(watermarkForm.margin) < 0 || numericInput(watermarkForm.margin) > 144) ? copy.fieldErrors.margin : "")
    || (enabled.watermark && watermark.content === "image" && !watermark.image ? copy.fieldErrors.image : "")
    || (enabled.stamp && (!stampImage || stampImageStatus !== "ready") ? copy.fieldErrors.stampImage : "")
    || (enabled.watermark && (!Number.isFinite(watermarkRotation) || watermarkRotation < -180 || watermarkRotation > 180) ? copy.fieldErrors.rotation : "")
    || (enabled.watermark && (!Number.isFinite(watermarkOpacity) || watermarkOpacity < 0.01 || watermarkOpacity > 1) ? copy.fieldErrors.opacity : "")
    || (enabled.watermark && (!Number.isFinite(watermarkSize) || watermarkSize < 1 || watermarkSize > 100) ? copy.fieldErrors.size : "")
    || (enabled.watermark && watermark.pattern === "tile" && (!Number.isFinite(watermarkGap) || watermarkGap < 0 || watermarkGap > 2_000) ? copy.fieldErrors.gap : "")
    || (enabled.watermark && watermark.pattern === "tile" && (!Number.isFinite(watermarkOffsetX) || watermarkOffsetX < -2_000 || watermarkOffsetX > 2_000) ? copy.fieldErrors.offset : "")
    || (enabled.watermark && watermark.pattern === "tile" && (!Number.isFinite(watermarkOffsetY) || watermarkOffsetY < -2_000 || watermarkOffsetY > 2_000) ? copy.fieldErrors.offset : "")
    || bottomMaskError;

  useEffect(() => {
    if (!file || !batchSelection.files.length || combinedFieldError || batchSelection.error || !lowerBound) {
      setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setPreflight({ status: "checking", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" });
      void preflightPdfFiles({
        files: batchSelection.files,
        options: finishOptions,
        locale: language === "ko" ? "ko-KR" : "en-US",
        signal: controller.signal,
      }).then((result) => {
        if (!controller.signal.aborted) setPreflight({ status: "ready", ...result, failure: "" });
      }).catch((reason) => {
        if (reason instanceof Error && reason.name === "AbortError") return;
        const code = reason instanceof PdfFinishEngineError ? reason.code : "processing-failed";
        if (!controller.signal.aborted) setPreflight({ status: "ready", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: code });
      });
    }, 120);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [activeTab, baseFieldError, batchSelection, bottomMaskActive, bottomMaskError, bottomMaskNumber, bottomMaskUnit, combinedFieldError, enabled, excludeCover, file, fileKey, fontSize, form.color, form.fontSize, form.margin, form.region, form.template, forms, language, lowerBound, margin, rasterDpi, rasterEnabled, rasterFormat, selection, selectionEvaluation.error, stampHistory.present, stampImage, stampImageStatus, startNumber, startPage, startingNumber, startingPage, structure, watermark.content, watermark.gap, watermark.image, watermark.layer, watermark.offsetX, watermark.offsetY, watermark.opacity, watermark.pattern, watermark.rotation, watermark.sizePercent, watermarkGap, watermarkOffsetX, watermarkOffsetY, watermarkOpacity, watermarkRotation, watermarkSize]);

  const firstPreflightError = preflight.errors[0];
  const preflightErrorText = firstPreflightError ? formatPreflightError(copy, firstPreflightError) : "";
  const fieldErrors = {
    ...baseFieldErrors,
    template: baseFieldErrors.template || (firstPreflightError?.field === "template" ? preflightErrorText : ""),
    fontSize: baseFieldErrors.fontSize || (firstPreflightError?.field === "fontSize" ? preflightErrorText : ""),
    margin: baseFieldErrors.margin || (firstPreflightError?.field === "margin" ? preflightErrorText : ""),
    image: baseFieldErrors.image || (firstPreflightError?.field === "image" ? preflightErrorText : ""),
    watermark: firstPreflightError?.field === "watermark" ? preflightErrorText : "",
  };
  const fieldError = combinedFieldError || (firstPreflightError ? preflightErrorText : "");
  const preflightFailure = preflight.failure ? copy.errors[preflight.failure] ?? copy.errors["processing-failed"] : "";
  const riskWarnings = preflight.warnings.filter((warning) => warning.startsWith("risky-"));
  const preflightBlocked = preflight.status !== "ready" || preflight.errors.length > 0 || !!preflight.failure || riskWarnings.length > 0 && !riskAccepted;

  const execute = async () => {
    if (!file || !batchSelection.files.length || fieldError || batchSelection.error || preflightBlocked || maskPreviewBlocked || !!bottomMaskError) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const executionOwner = executionOwnerRef.current + 1;
    executionOwnerRef.current = executionOwner;
    const ownsResults = () => executionOwnerRef.current === executionOwner;
    setError("");
    download.clearResults();
    operation.start(copy.creating);
    let outputs: PdfFinishOutput[] = [];
    let handedOff = false;
    try {
      outputs = await finishPdfFiles({
        files: batchSelection.files,
        options: finishOptions,
        locale: language === "ko" ? "ko-KR" : "en-US",
        allowRiskyDocuments: riskAccepted,
        outputName: copy.outputFileName,
        signal: controller.signal,
        onProgress: (progress) => operation.update(Math.max(2, progress.percent), copy.progress[progress.phase], progress.phase),
      });
      if (!ownsResults()) {
        await disposeFinishOutputs(outputs);
        return;
      }
      const embeddedFontOutputCount = outputs.filter((output) => output.warnings.includes("embedded-font")).length;
      const items: Array<{ blob: Blob; fileName: string; warnings: string[]; dispose?: () => void | Promise<void> }> = outputs.map((output) => ({
        blob: output.blob,
        fileName: output.fileName,
        warnings: output.warnings.map((warning) => formatFinishWarning(copy, warning, embeddedFontOutputCount)),
        dispose: output.dispose,
      }));
      if (outputs.length > 1) {
        operation.update(97, copy.packing, "zip");
        try {
          const [{ BlobWriter }, { createSafeZipArchiveSources, writeZipArchive }] = await Promise.all([
            import("@zip.js/zip.js"), import("../../utils/zipArchive.ts"),
          ]);
          const writer = new BlobWriter("application/zip");
          await writeZipArchive(createSafeZipArchiveSources(outputs), writer, controller.signal);
          const blob = await writer.getData();
          items.push({ blob, fileName: copy.archiveFileName, warnings: [] });
        } catch (reason) {
          if (reason instanceof Error && reason.name === "AbortError") throw reason;
          if (reason instanceof PdfFinishEngineError) throw reason;
          throw new PdfFinishEngineError("save-failed", {}, reason);
        }
      }
      if (!ownsResults()) {
        await disposeFinishOutputs(outputs);
        return;
      }
      download.makeBlobResults(items);
      handedOff = true;
      operation.succeed(copy.complete);
    } catch (reason) {
      if (!handedOff) {
        const partial = outputs.length ? outputs : reason && typeof reason === "object" && "partialResults" in reason
          ? (reason as { partialResults: readonly PdfFinishOutput[] }).partialResults
          : [];
        if (!ownsResults()) {
          await disposeFinishOutputs(partial);
          return;
        }
        if (partial.length) {
          const embeddedFontOutputCount = partial.filter((output) => output.warnings.includes("embedded-font")).length;
          download.makeBlobResults(partial.map((output) => ({
            blob: output.blob,
            fileName: output.fileName,
            warnings: output.warnings.map((warning) => formatFinishWarning(copy, warning, embeddedFontOutputCount)),
            dispose: output.dispose,
          })));
          handedOff = true;
        }
      }
      const canceled = reason instanceof Error && reason.name === "AbortError";
      const code = reason instanceof PdfFinishEngineError ? reason.code : "processing-failed";
      const message = canceled ? copy.canceled : copy.errors[code] ?? copy.errors["processing-failed"];
      setError(message);
      operation.fail(message);
    } finally {
      if (controllerRef.current === controller) controllerRef.current = undefined;
    }
  };

  return (
    <section className="pdf-finish-panel" data-testid="pdf-finish-ready" data-pdf-finish-tab={activeTab} data-preflight-status={preflight.status}>
      {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" className="mb-4 flex-col items-start gap-2" role="status" data-pdf-handoff-recovery>
        <p>{handoff.recoveryFiles.length ? t("handoff.partial", { count: handoff.recoveryFiles.length }) : t("handoff.notReceived")}</p>
        {handoff.recoveryFiles.length > 0 && <ul className="max-w-full break-all text-sm">{handoff.recoveryFiles.map((file, index) => <li key={index}>{file.name}</li>)}</ul>}
        <div className="flex flex-wrap gap-2">
          {handoff.recoveryFiles.length > 0 && <Button type="button" variant="outline" onClick={downloadReceived}>{t("handoff.downloadReceived")}</Button>}
          <Button type="button" variant="outline" disabled={locked} onClick={() => intakeElementRef.current?.querySelector<HTMLInputElement>('input[type="file"]')?.click()}>{t("handoff.selectAgain")}</Button>
          <Button type="button" variant="ghost" onClick={() => handoff.dismiss()}>{t("handoff.close")}</Button>
        </div>
      </UtilityNotice>}
      <div className="mb-4 grid grid-cols-4 gap-1 rounded-2xl bg-muted p-1" role="tablist" aria-label={copy.tabsLabel}>
        {(["page-numbers", "header-footer", "watermark", "stamp"] as const).map((tab) => {
          const selected = activeTab === tab;
          const Icon = tab === "page-numbers" ? Hash : tab === "header-footer" ? PanelTop : tab === "watermark" ? Stamp : PenLine;
          return <Button key={tab} id={`${tabPanelId}-${tab}`} className={cn("h-auto min-h-14 min-w-0 rounded-xl bg-card px-1 text-foreground sm:min-h-11 sm:px-3", selected && "text-[var(--brand-strong)] shadow-sm ")} variant="ghost" type="button" role="tab" aria-selected={selected} aria-controls={tabPanelId} data-finish-tab={tab} data-pdf-watermark-owned={tab === "watermark" || undefined} data-pdf-stamp-owned={tab === "stamp" || undefined} onClick={() => selectTab(tab)}><span className="flex min-w-0 flex-col items-center justify-center gap-1 sm:flex-row sm:gap-1.5" data-finish-tab-content><Icon size={17} /><span className="min-w-0 whitespace-normal text-center text-[11px] leading-tight sm:text-sm">{copy.tabs[tab]}</span></span></Button>;
        })}
      </div>

      <div className="mb-2 grid grid-cols-4 gap-1" role="group" aria-label={copy.includeDecoration}>
        {(["page-numbers", "header-footer", "watermark", "stamp"] as const).map((tab) => <label key={tab} className="flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl text-xs font-medium sm:text-sm" data-pdf-finish-owned data-pdf-watermark-owned={tab === "watermark" || undefined} data-pdf-stamp-owned={tab === "stamp" || undefined}>
          <input type="checkbox" style={{ accentColor: "var(--primary)" }} className="h-5 w-5 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" data-testid={`pdf-finish-include-${tab}`} aria-label={`${copy.tabs[tab]}: ${copy.includeDecoration}`} checked={enabled[tab]} disabled={locked} onChange={(event) => setDecorationEnabled(tab, event.target.checked)} />
          <span>{copy.includeShort}</span>
        </label>)}
      </div>
      <p className="mb-4 text-xs leading-relaxed text-muted-foreground">{copy.includeDecorationDescription}</p>

      <div id={tabPanelId} role="tabpanel" aria-labelledby={`${tabPanelId}-${activeTab}`}>
        {stampActive && <UtilityNotice className="mb-4 flex-col" kind="warning" data-testid="pdf-stamp-notice" data-pdf-stamp-owned><strong className="block text-foreground" data-testid="pdf-stamp-notice-title">{copy.stamp.noticeTitle}</strong><span data-testid="pdf-stamp-notice-description">{copy.stamp.noticeDescription}</span></UtilityNotice>}
        <SectionCard step={1} title={copy.uploadTitle} description={copy.uploadDescription} className="">
          <div ref={intakeElementRef}><FileDropZone accept=".pdf,application/pdf" multiple files={sources.map(({ file: sourceFile }) => sourceFile)} onFiles={(files) => { void replaceFile(files); }} disabled={locked} accent="violet" hint={inspecting ? copy.inspecting : copy.uploadHint} /></div>
          <FileList files={sources.map(({ file: sourceFile }) => sourceFile)} onRemove={removeFile} accent="violet" />
          <Button type="button" variant="ghost" className="mt-2 min-h-10 w-fit rounded-xl px-3 text-xs font-bold text-[var(--brand-strong)]" data-testid="pdf-finish-back-to-organize" onClick={backToOrganize} disabled={locked}>
            {copy.backToOrganize}
          </Button>
          {(inspecting || previewing) && operation.status !== "running" && <Button type="button" variant="outline" className="mt-2 min-h-11 w-full rounded-xl text-destructive" data-testid="pdf-finish-file-cancel" onClick={() => removeFile()}><X size={17} />{copy.cancel}</Button>}
        </SectionCard>
        <PdfError message={error} />

        {file && pageCount > 0 && (
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(280px,0.72fr)] items-start gap-4 max-[820px]:grid-cols-1">
            <div className="min-w-0">
              <SectionCard step={2} title={stampActive ? copy.stamp.settingsTitle : copy.settingsTitle} description={stampActive ? copy.stamp.settingsDescription : copy.settingsDescription} className="">
                {watermarkActive && <div className="grid grid-cols-3 gap-3 max-[620px]:grid-cols-1" data-pdf-watermark-owned>
                  <UtilityField>{copy.watermark.contentType}<div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={copy.watermark.contentType}><Button type="button" variant="outline" role="radio" aria-checked={watermark.content === "text"} data-testid="pdf-watermark-content-text" className={cn("min-h-11 rounded-xl", watermark.content === "text" && "border-primary bg-primary/10 text-foreground ")} disabled={locked} onClick={() => updateWatermark("content", "text")}><Type size={16} />{copy.watermark.text}</Button><Button type="button" variant="outline" role="radio" aria-checked={watermark.content === "image"} data-testid="pdf-watermark-content-image" className={cn("min-h-11 rounded-xl", watermark.content === "image" && "border-primary bg-primary/10 text-foreground ")} disabled={locked} onClick={() => updateWatermark("content", "image")}><ImageIcon size={16} />{copy.watermark.image}</Button></div></UtilityField>
                  <UtilityField>{copy.watermark.layer}<UtilitySelect data-testid="pdf-watermark-layer" value={watermark.layer} disabled={locked} onChange={(event) => updateWatermark("layer", event.target.value as WatermarkLayer)}><option value="background">{copy.watermark.background}</option><option value="foreground">{copy.watermark.foreground}</option></UtilitySelect></UtilityField>
                  <UtilityField>{copy.watermark.pattern}<UtilitySelect data-testid="pdf-watermark-pattern" value={watermark.pattern} disabled={locked} onChange={(event) => updateWatermark("pattern", event.target.value as WatermarkPattern)}><option value="single">{copy.watermark.single}</option><option value="tile">{copy.watermark.tile}</option></UtilitySelect></UtilityField>
                </div>}
                {stampActive ? <div className="space-y-4" data-pdf-stamp-owned>
                  <UtilityField>{copy.stamp.imageFile}<UtilityInput data-testid="pdf-stamp-image" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" disabled={locked} aria-invalid={stampImageStatus === "error" || !stampImage || undefined} aria-describedby={`${tabPanelId}-stamp-image-hint${fieldErrors.image ? ` ${tabPanelId}-stamp-image-status` : ""}`} onChange={(event) => updateStampImage(event.target.files?.[0])} /><span id={`${tabPanelId}-stamp-image-hint`} className="text-xs leading-relaxed text-muted-foreground">{stampImage?.name || copy.stamp.imageHint}</span>{fieldErrors.image && <span id={`${tabPanelId}-stamp-image-status`} className={cn("text-xs leading-relaxed", stampImageStatus === "loading" ? "text-muted-foreground" : "text-destructive")} role={stampImageStatus === "loading" ? "status" : "alert"}>{fieldErrors.image}</span>}</UtilityField>
                  <UtilityNotice>{copy.stamp.samePosition}</UtilityNotice>
                  <div className="rounded-2xl border border-border p-3">
                    <p className="mb-3 text-xs leading-relaxed text-muted-foreground">{copy.stamp.historyScope}</p>
                    <div className="grid grid-cols-4 gap-2 max-[520px]:grid-cols-2">
                      <Button type="button" variant="outline" className="min-h-11 rounded-xl" data-testid="pdf-stamp-undo" disabled={locked || stampHistory.past.length === 0} onClick={() => stepStampHistory("undo")}><Undo2 size={16} />{copy.stamp.undo}</Button>
                      <Button type="button" variant="outline" className="min-h-11 rounded-xl" data-testid="pdf-stamp-redo" disabled={locked || stampHistory.future.length === 0} onClick={() => stepStampHistory("redo")}><Redo2 size={16} />{copy.stamp.redo}</Button>
                      <Button type="button" variant="outline" className="min-h-11 rounded-xl" aria-label={copy.stamp.smaller} title={copy.stamp.smaller} disabled={locked} onClick={() => nudgeStamp({ rw: stampHistory.present.rw - 0.02 })}><Minus size={16} />{copy.stamp.smaller}</Button>
                      <Button type="button" variant="outline" className="min-h-11 rounded-xl" aria-label={copy.stamp.larger} title={copy.stamp.larger} disabled={locked} onClick={() => nudgeStamp({ rw: stampHistory.present.rw + 0.02 })}><Plus size={16} />{copy.stamp.larger}</Button>
                      <Button type="button" variant="outline" className="min-h-11 rounded-xl" aria-label={copy.stamp.moveLeft} title={copy.stamp.moveLeft} disabled={locked} onClick={() => nudgeStamp({ cx: stampHistory.present.cx - 0.02 })}><ArrowLeft size={16} />{copy.stamp.moveLeft}</Button>
                      <Button type="button" variant="outline" className="min-h-11 rounded-xl" aria-label={copy.stamp.moveRight} title={copy.stamp.moveRight} disabled={locked} onClick={() => nudgeStamp({ cx: stampHistory.present.cx + 0.02 })}><ArrowRight size={16} />{copy.stamp.moveRight}</Button>
                      <Button type="button" variant="outline" className="min-h-11 rounded-xl" aria-label={copy.stamp.moveUp} title={copy.stamp.moveUp} disabled={locked} onClick={() => nudgeStamp({ cy: stampHistory.present.cy - 0.02 })}><ArrowUp size={16} />{copy.stamp.moveUp}</Button>
                      <Button type="button" variant="outline" className="min-h-11 rounded-xl" aria-label={copy.stamp.moveDown} title={copy.stamp.moveDown} disabled={locked} onClick={() => nudgeStamp({ cy: stampHistory.present.cy + 0.02 })}><ArrowDown size={16} />{copy.stamp.moveDown}</Button>
                    </div>
                  </div>
                </div> : watermarkActive && watermark.content === "image" ? <UtilityField className="mt-5" data-pdf-watermark-owned>{copy.watermark.imageFile}<UtilityInput data-testid="pdf-watermark-image" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" disabled={locked} aria-invalid={!!fieldErrors.image || undefined} aria-describedby={fieldErrors.image ? `${tabPanelId}-image-error` : `${tabPanelId}-image-hint`} onChange={(event) => updateWatermark("image", event.target.files?.[0])} /><span id={`${tabPanelId}-image-hint`} className="text-xs leading-relaxed text-muted-foreground">{watermark.image?.name || copy.watermark.imageHint}</span>{fieldErrors.image && <span id={`${tabPanelId}-image-error`} className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.image}</span>}</UtilityField> : <>
                  <UtilityField className={watermarkActive ? "mt-5" : undefined} data-pdf-watermark-owned={watermarkActive || undefined}>{copy.template}<UtilityTextarea data-testid="pdf-finish-template" className={cn("min-h-24 max-h-48", watermarkActive && "aria-invalid:text-red-800 dark:aria-invalid:text-red-200")} value={form.template} disabled={locked} maxLength={300} placeholder={copy.templatePlaceholder[activeTab]} aria-invalid={!!fieldErrors.template || undefined} aria-describedby={`${tabPanelId}-template-count${fieldErrors.template || templateLimitNotices[activeTab] ? ` ${tabPanelId}-template-error` : ""}`} onBeforeInput={(event) => { const nativeEvent = event.nativeEvent as InputEvent; if (nativeEvent.data) noteTemplateLimitAttempt(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd, nativeEvent.data); }} onPaste={(event) => noteTemplateLimitAttempt(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd, event.clipboardData.getData("text"))} onChange={(event) => updateForm("template", event.target.value)} />{(fieldErrors.template || templateLimitNotices[activeTab]) && <span id={`${tabPanelId}-template-error`} className="text-xs leading-relaxed text-red-800 dark:text-red-200" role="alert">{fieldErrors.template || copy.fieldErrors.templateLength}</span>}</UtilityField>
                  {(activeTab === "header-footer" || activeTab === "watermark") && profileChipFields.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="pdf-finish-profile-chips" data-pdf-watermark-owned={watermarkActive || undefined}>
                    {profileChipFields.map(({ field, value }) => <Button key={field} type="button" variant="outline" size="xs" disabled={locked} data-testid={`pdf-finish-profile-chip-${field}`} title={t(`workdesk.drawer.profile.${field}` as never, { defaultValue: field })} onClick={() => appendProfileText(value)}>{value}</Button>)}
                  </div>}
                  <div className="mt-2 flex items-start justify-between gap-3 text-xs leading-relaxed text-muted-foreground" data-pdf-watermark-owned={watermarkActive || undefined}><p>{copy.templateHelp} <code>{"{page} {pages} {filename} {date} {date:YYYY-MM-DD}"}</code></p><span id={`${tabPanelId}-template-count`} className="shrink-0 tabular-nums" data-testid="pdf-finish-template-count">{copy.templateCount.replace("{{count}}", `${form.template.length}`)}</span></div>
                </>}
                {!stampActive && (!watermarkActive || watermark.pattern === "single") && <fieldset className="mt-5" disabled={locked} data-pdf-watermark-owned={watermarkActive || undefined}><legend className="mb-2 text-[13px] font-bold text-muted-foreground">{copy.position}</legend><div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={copy.position}>{(watermarkActive ? watermarkRegions : regions).map((region) => <Button key={region} type="button" variant="outline" role="radio" aria-checked={form.region === region} data-finish-region={region} data-selected={form.region === region || undefined} className={cn("min-h-11 rounded-xl text-xs", form.region === region && "border-primary bg-primary/10 text-foreground ")} onClick={() => updateForm("region", region)}>{copy.regions[region]}</Button>)}</div></fieldset>}
                {!stampActive && <div className="mt-5 grid grid-cols-3 gap-3 max-[620px]:grid-cols-1" data-pdf-watermark-owned={watermarkActive || undefined}>
                  {(!watermarkActive || watermark.content === "text") && <UtilityField>{copy.fontSize}<UtilityInput data-testid="pdf-finish-font-size" type="number" min={6} max={72} step={1} value={form.fontSize} disabled={locked} aria-invalid={!!fieldErrors.fontSize || undefined} aria-describedby={fieldErrors.fontSize ? `${tabPanelId}-font-size-error` : undefined} onChange={(event) => updateForm("fontSize", event.target.value)} />{fieldErrors.fontSize && <span id={`${tabPanelId}-font-size-error`} className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.fontSize}</span>}</UtilityField>}
                  <UtilityField>{copy.margin}<UtilityInput data-testid="pdf-finish-margin" type="number" min={0} max={144} step={1} value={form.margin} disabled={locked} aria-invalid={!!fieldErrors.margin || undefined} aria-describedby={fieldErrors.margin ? `${tabPanelId}-margin-error` : undefined} onChange={(event) => updateForm("margin", event.target.value)} />{fieldErrors.margin && <span id={`${tabPanelId}-margin-error`} className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.margin}</span>}</UtilityField>
                  {(!watermarkActive || watermark.content === "text") && <UtilityField>{copy.color}<UtilityInput data-testid="pdf-finish-color" className="p-1" type="color" value={form.color} disabled={locked} onChange={(event) => updateForm("color", event.target.value)} /></UtilityField>}
                </div>}
                {activeTab === "header-footer" && !stampActive && !watermarkActive && <div className="mt-5 grid grid-cols-3 gap-3 max-[620px]:grid-cols-1">
                  <UtilityField>{copy.filenameLimit}<UtilityInput data-testid="pdf-finish-filename-limit" type="text" inputMode="numeric" autoComplete="off" placeholder="" value={forms["header-footer"].filenameLimit} disabled={locked} aria-invalid={!!fieldErrors.filenameLimit || undefined} aria-describedby={`${tabPanelId}-filename-limit-help${fieldErrors.filenameLimit ? ` ${tabPanelId}-filename-limit-error` : ""}`} onChange={(event) => updateForm("filenameLimit", event.target.value)} /><span id={`${tabPanelId}-filename-limit-help`} className="text-xs leading-relaxed text-muted-foreground">{copy.filenameLimitHelp}</span>{fieldErrors.filenameLimit && <span id={`${tabPanelId}-filename-limit-error`} data-testid="pdf-finish-filename-limit-error" className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.filenameLimit}</span>}</UtilityField>
                </div>}
                {watermarkActive && <div className="mt-5 grid grid-cols-3 gap-3 max-[620px]:grid-cols-1" data-pdf-watermark-owned>
                  <UtilityField>{copy.watermark.rotation}<UtilityInput data-testid="pdf-watermark-rotation" type="number" min={-180} max={180} step={1} value={watermark.rotation} disabled={locked} aria-invalid={!!fieldErrors.rotation || undefined} onChange={(event) => updateWatermark("rotation", event.target.value)} />{fieldErrors.rotation && <span className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.rotation}</span>}</UtilityField>
                  <UtilityField>{copy.watermark.opacity}<UtilityInput data-testid="pdf-watermark-opacity" type="number" min={0.01} max={1} step={0.01} value={watermark.opacity} disabled={locked} aria-invalid={!!fieldErrors.opacity || undefined} onChange={(event) => updateWatermark("opacity", event.target.value)} />{fieldErrors.opacity && <span className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.opacity}</span>}</UtilityField>
                  <UtilityField>{copy.watermark.size}<UtilityInput data-testid="pdf-watermark-size" type="number" min={1} max={100} step={1} value={watermark.sizePercent} disabled={locked} aria-invalid={!!fieldErrors.sizePercent || undefined} onChange={(event) => updateWatermark("sizePercent", event.target.value)} />{fieldErrors.sizePercent && <span className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.sizePercent}</span>}</UtilityField>
                </div>}
                {watermarkActive && watermark.pattern === "tile" && <div className="mt-3 grid grid-cols-3 gap-3 max-[620px]:grid-cols-1" data-pdf-watermark-owned>
                  <UtilityField>{copy.watermark.gap}<UtilityInput data-testid="pdf-watermark-gap" type="number" min={0} max={2000} step={1} value={watermark.gap} disabled={locked} aria-invalid={!!fieldErrors.gap || undefined} onChange={(event) => updateWatermark("gap", event.target.value)} />{fieldErrors.gap && <span className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.gap}</span>}</UtilityField>
                  <UtilityField>{copy.watermark.offsetX}<UtilityInput data-testid="pdf-watermark-offset-x" type="number" min={-2000} max={2000} step={1} value={watermark.offsetX} disabled={locked} aria-invalid={!!fieldErrors.offsetX || undefined} onChange={(event) => updateWatermark("offsetX", event.target.value)} />{fieldErrors.offsetX && <span className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.offsetX}</span>}</UtilityField>
                  <UtilityField>{copy.watermark.offsetY}<UtilityInput data-testid="pdf-watermark-offset-y" type="number" min={-2000} max={2000} step={1} value={watermark.offsetY} disabled={locked} aria-invalid={!!fieldErrors.offsetY || undefined} onChange={(event) => updateWatermark("offsetY", event.target.value)} />{fieldErrors.offsetY && <span className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.offsetY}</span>}</UtilityField>
                </div>}
                {!stampActive && <><h3 className="mt-6 mb-3 font-heading text-base font-medium">{copy.numberingTitle}</h3>
                <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
                  <UtilityField>{copy.startNumber}<UtilityInput data-testid="pdf-finish-start-number" type="number" step={1} value={startNumber} disabled={locked} aria-invalid={!!fieldErrors.startNumber || undefined} aria-describedby={fieldErrors.startNumber ? `${tabPanelId}-start-number-error` : undefined} onChange={(event) => updatePreflightInput(startNumber, event.target.value, setStartNumber)} />{fieldErrors.startNumber && <span id={`${tabPanelId}-start-number-error`} className="text-xs leading-relaxed text-destructive" role="alert">{fieldErrors.startNumber}</span>}</UtilityField>
                  <UtilityField>{copy.startPage}<UtilityInput data-testid="pdf-finish-start-page" type="number" min={1} max={pageCount} step={1} value={startPage} disabled={locked} aria-invalid={!!fieldErrors.startPage || undefined} aria-describedby={fieldErrors.startPage ? `${tabPanelId}-start-page-error` : undefined} onChange={(event) => updatePreflightInput(startPage, event.target.value, setStartPage)} />{fieldErrors.startPage && <span id={`${tabPanelId}-start-page-error`} className="text-xs leading-relaxed text-destructive" data-testid="pdf-finish-start-page-error" role="alert">{fieldErrors.startPage}</span>}</UtilityField>
                </div>
                <div className="mt-4 overflow-hidden rounded-2xl border border-border"><ToggleRow label={copy.excludeCover} description={copy.excludeCoverDescription} checked={excludeCover} onChange={(checked) => updatePreflightInput(excludeCover, checked, setExcludeCover)} disabled={locked} /></div></>}
                {activeTab === "page-numbers" && (
                  <div className="mt-4 rounded-2xl border border-border p-4" data-testid="pdf-finish-bottom-mask" data-pdf-bottom-mask-owned>
                    <div data-testid="pdf-finish-bottom-mask-toggle">
                      <ToggleRow label={maskCopy.bottomMaskToggle} description={maskCopy.bottomMaskDescription} checked={bottomMaskEnabled} onChange={updateBottomMaskEnabled} disabled={locked || !enabled["page-numbers"]} />
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-amber-800 dark:text-amber-200" data-testid="pdf-finish-bottom-mask-warning" role="note">{maskCopy.bottomMaskWarning}</p>
                    {bottomMaskActive && (
                      <div className="mt-3 grid gap-2">
                        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
                          <UtilityField>{maskCopy.heightLabel}<UtilityInput data-testid="pdf-finish-bottom-mask-value" type="number" min={bottomMaskUnit === "percent" ? 1 : 8} max={bottomMaskUnit === "percent" ? 25 : 180} step={1} value={bottomMaskValue} disabled={locked} aria-invalid={!!bottomMaskError || undefined} onChange={(event) => updateBottomMaskValue(event.target.value)} /><span className="text-xs leading-relaxed text-muted-foreground">{maskCopy.heightHint}</span></UtilityField>
                          <UtilityField>{maskCopy.unitLabel}<UtilitySelect data-testid="pdf-finish-bottom-mask-unit" value={bottomMaskUnit} disabled={locked} onChange={(event) => updateBottomMaskUnit(event.target.value as BottomMaskUnit)}><option value="percent">{maskCopy.unitPercent}</option><option value="pt">{maskCopy.unitPt}</option></UtilitySelect></UtilityField>
                        </div>
                        {bottomMaskError && <span className="text-xs leading-relaxed text-destructive" role="alert" data-testid="pdf-finish-bottom-mask-error">{bottomMaskError}</span>}
                      </div>
                    )}
                  </div>
                )}
                <details className="mt-4 rounded-2xl border border-border p-4" data-testid="pdf-finish-structure" data-pdf-structure-owned>
                  <summary className="cursor-pointer font-heading font-medium" data-testid="pdf-finish-structure-summary">{copy.structure.title}</summary>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{copy.structure.description}</p>
                  <UtilityNotice className="mt-3" kind="warning" data-testid="pdf-finish-link-preservation">{copy.structure.linkNotice}</UtilityNotice>
                  <div className="mt-3 overflow-hidden rounded-xl border border-border" data-testid="pdf-finish-structure-cleanup-switches">
                    <ToggleRow label={copy.structure.metadata} description={copy.structure.metadataDescription} checked={structure.removeMetadata} onChange={(value) => updateStructure("removeMetadata", value)} disabled={locked} />
                    <ToggleRow label={copy.structure.annotations} description={copy.structure.annotationsDescription} checked={structure.removeAnnotations} onChange={(value) => updateStructure("removeAnnotations", value)} disabled={locked} />
                    <ToggleRow label={copy.structure.attachments} description={copy.structure.attachmentsDescription} checked={structure.removeAttachments} onChange={(value) => updateStructure("removeAttachments", value)} disabled={locked} />
                  </div>
                  <UtilityField className="mt-3">{copy.structure.forms}<UtilitySelect data-testid="pdf-finish-form-mode" value={structure.formMode} disabled={locked} onChange={(event) => updateStructure("formMode", event.target.value as PdfFormMode)}>{(["preserve", "remove", "flatten"] as const).map((value) => <option key={value} value={value}>{copy.structure.formOptions[value]}</option>)}</UtilitySelect></UtilityField>
                  <div className="mt-4 overflow-hidden rounded-2xl border border-border" data-testid="pdf-finish-raster" data-pdf-raster-owned>
                    <ToggleRow label={copy.raster.enabled} description={copy.raster.enabledDescription} checked={rasterEnabled} onChange={(enabled) => updateRaster({ enabled })} disabled={locked} />
                    {rasterEnabled && <div className="border-t border-border p-4" data-testid="pdf-finish-raster-settings">
                      <h3 className="font-heading text-sm font-medium">{copy.raster.title}</h3>
                      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{copy.raster.description}</p>
                      <div className="mt-3 grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
                        <UtilityField>{copy.raster.dpi}<UtilitySelect data-testid="pdf-finish-raster-dpi" value={rasterDpi} disabled={locked} onChange={(event) => updateRaster({ dpi: Number(event.target.value) as RasterDpi })}>{RASTER_DPI_VALUES.map((dpi) => <option key={dpi} value={dpi}>{dpi} DPI</option>)}</UtilitySelect></UtilityField>
                        <UtilityField>{copy.raster.format}<UtilitySelect data-testid="pdf-finish-raster-format" value={rasterFormat} disabled={locked} onChange={(event) => updateRaster({ format: event.target.value as RasterOutputFormat })}>{(["png", "jpeg"] as const).map((format) => <option key={format} value={format}>{copy.raster.formats[format]}</option>)}</UtilitySelect></UtilityField>
                      </div>
                      <UtilityNotice className="mt-3" kind="warning" data-testid="pdf-finish-raster-loss">{copy.raster.lossNotice}</UtilityNotice>
                      <p className="mt-2 text-xs leading-relaxed text-muted-foreground" data-testid="pdf-finish-raster-mobile-limit">{copy.raster.mobileLimitNotice}</p>
                    </div>}
                  </div>
                  <h3 className="mt-4 text-sm font-bold">{copy.structure.tableTitle}</h3>
                  <div className="mt-2 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr><th className="pb-2 pr-3">{copy.structure.structureLabel}</th><th className="pb-2">{copy.structure.resultLabel}</th></tr></thead><tbody>{[
                    { id: "pages", label: copy.structure.pages, result: copy.structure.pagesResult },
                    { id: "outlines", label: copy.structure.outlines, result: copy.structure.outlinesResult },
                    { id: "destinations", label: copy.structure.destinations, result: copy.structure.destinationsResult },
                    { id: "embedded-files", label: copy.structure.embeddedFiles, result: structure.removeAttachments ? copy.structure.removeResult : copy.structure.preserveResult },
                    { id: "page-labels", label: copy.structure.pageLabels, result: copy.structure.pageLabelsResult },
                    { id: "viewer-preferences", label: copy.structure.viewerPreferences, result: copy.structure.viewerPreferencesResult },
                    { id: "optional-content", label: copy.structure.optionalContent, result: copy.structure.optionalContentResult },
                    { id: "tagged-structure", label: copy.structure.taggedStructure, result: copy.structure.taggedStructureResult },
                    { id: "xmp-metadata", label: copy.structure.xmpMetadata, result: structure.removeMetadata ? copy.structure.removeResult : copy.structure.preserveResult },
                    { id: "acroform", label: copy.structure.acroForm, result: copy.structure.formResults[structure.formMode] },
                    { id: "link-annotations", label: copy.structure.linkAnnotations, result: copy.structure.linksResult },
                    { id: "markup-annotations", label: copy.structure.markupAnnotations, result: structure.removeAnnotations ? copy.structure.removeResult : copy.structure.preserveResult },
                    { id: "unsupported", label: copy.structure.unsupported, result: copy.structure.unsupportedResult },
                  ].map(({ id, label, result }) => <tr key={id} className="border-t border-border" data-structure-row={id}><th scope="row" className="py-2 pr-3 align-top">{label}</th><td className="py-2 leading-relaxed text-muted-foreground">{result}</td></tr>)}</tbody></table></div>
                </details>
              </SectionCard>

              <SectionCard step={3} title={copy.pagesTitle} description={copy.pagesDescription} className="">
                <div className="grid grid-cols-[minmax(0,1fr)_180px] gap-3 max-[620px]:grid-cols-1">
                  <UtilityField>{copy.pageRange}<UtilityInput data-testid="pdf-finish-range" value={rangeText} disabled={locked} placeholder={copy.pageRangeExample} aria-invalid={!!(selectionEvaluation.error || batchSelection.error) || undefined} onChange={(event) => updatePreflightInput(rangeText, event.target.value, setRangeText)} onBlur={() => { if (selection.canExecute) setRangeText(selection.rangeText); }} /></UtilityField>
                  <UtilityField>{copy.parity}<UtilitySelect data-testid="pdf-finish-parity" value={parity} disabled={locked} onChange={(event) => updatePreflightInput(parity, event.target.value as PageParity, setParity)}>{(["all", "odd", "even"] as const).map((value) => <option key={value} value={value}>{copy.parityOptions[value]}</option>)}</UtilitySelect></UtilityField>
                </div>
                {(selectionEvaluation.error || batchSelection.error) && <UtilityNotice className="mt-3" kind="error" role="alert">{copy.rangeErrors[selectionEvaluation.error || batchSelection.error]}</UtilityNotice>}
                <p className="mt-3 text-sm font-bold text-foreground" aria-live="polite">{copy.selectedPages.replace("{{count}}", `${selection.exactPages.length}`).replace("{{total}}", `${pageCount}`)}</p>
                <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3 max-[620px]:grid-cols-2" data-testid="pdf-finish-thumbnails">
                  {pages.map((item, index) => <PdfThumbnail key={item.id} item={item} file={file} outputIndex={index} totalItems={pages.length} draggable={false} selected={selection.exactPages.includes(index + 1)} selectionDisabled={locked || !lowerBound || isThumbnailDisabled(index + 1, pageCount, lowerBound)} onSelect={() => { if (!lowerBound) return; const next = toggleThumbnailPage(selection, index + 1, lowerBound); setRangeText(next.rangeText); setParity(next.parity); setPreflight({ status: "idle", errors: [], warnings: [], embeddedFontOutputCount: 0, failure: "" }); setRiskAccepted(false); download.clearResults(); }} />)}
                </div>
              </SectionCard>
            </div>

            <aside className="sticky top-6 min-w-0 max-[820px]:static">
              <Card as="section" className="gap-0 overflow-visible rounded-3xl border border-border p-5 py-5 shadow-sm ring-0" aria-labelledby={`${tabPanelId}-preview-title`}>
                <div className="mb-4 flex items-center gap-2 text-primary "><SquareDashed size={18} /><h2 id={`${tabPanelId}-preview-title`} className="font-heading text-base font-medium text-foreground">{stampActive ? copy.stamp.previewTitle : copy.previewTitle}</h2></div>
                <p className="mb-4 text-sm leading-relaxed text-muted-foreground">{stampActive ? copy.stamp.previewDescription : copy.previewDescription}</p>
                {!enabled[activeTab] && <p className="mb-3 text-xs leading-relaxed text-muted-foreground" data-testid="pdf-finish-excluded-draft" data-pdf-finish-owned>{copy.excludedDraft}</p>}
                <FinishPreview file={file} pageIndex={Math.max(0, (selection.exactPages[0] ?? 1) - 1)} language={language} form={{ template: form.template, region: form.region, color: form.color, fontSize: Number.isFinite(fontSize) ? fontSize : 10, margin: Number.isFinite(margin) ? margin : 24, filenamePolicy: activeTab === "header-footer" ? headerFilenamePolicy : undefined }} startNumber={Number.isSafeInteger(startingNumber) ? startingNumber : 1} startPage={validLowerBound ? startingPage : 1} excludeCover={excludeCover} pageCount={pageCount} copy={copy} lifecycleSignal={fileLifecycleControllerRef.current?.signal} onRenderingChange={updatePreviewing} watermark={watermarkActive ? { ...watermark, rotation: watermarkRotation, opacity: watermarkOpacity, sizePercent: watermarkSize, gap: watermarkGap, offsetX: watermarkOffsetX, offsetY: watermarkOffsetY } : undefined} stamp={stampActive && stampImage && stampImageStatus === "ready" ? { image: stampImage, placement: stampHistory.present, onCommit: updateStampPlacement } : undefined} locked={locked} bottomMask={bottomMaskSettings} />
                {bottomMaskActive && (
                  <div className="mt-4 rounded-2xl border border-amber-300/70 bg-amber-50/40 p-3 dark:border-amber-800 dark:bg-amber-950/20" data-testid="pdf-finish-bottom-mask-previews">
                    <strong className="block text-sm font-bold text-foreground">{maskCopy.previewTitle}</strong>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{maskCopy.previewDescription}</p>
                    <div className="mt-3 grid gap-3">
                      {maskPreviewGroups.map((group) => (
                        <div key={group.key} className="grid gap-3">
                          {maskPreviewGroups.length > 1 && (
                            <strong
                              className="block truncate rounded-lg bg-amber-100/70 px-2.5 py-1 text-xs font-bold text-foreground dark:bg-amber-900/30"
                              data-testid="pdf-finish-bottom-mask-file-header"
                              title={group.file.name}
                            >
                              {group.file.name}
                            </strong>
                          )}
                          {group.pages.map((pageNumber) => (
                            <div
                              key={`${group.key}:${pageNumber}`}
                              className="rounded-xl border border-border bg-card p-2"
                              data-testid="pdf-finish-bottom-mask-preview"
                              data-mask-page={pageNumber}
                              data-mask-file={group.file.name}
                            >
                              <span className="mb-2 block text-xs font-bold text-foreground">{maskCopy.previewPageLabel(pageNumber)}</span>
                              <FinishPreview
                                testId="pdf-finish-bottom-mask-page"
                                file={group.file}
                                pageIndex={pageNumber - 1}
                                language={language}
                                form={{ template: form.template, region: form.region, color: form.color, fontSize: Number.isFinite(fontSize) ? fontSize : 10, margin: Number.isFinite(margin) ? margin : 24, filenamePolicy: activeTab === "header-footer" ? headerFilenamePolicy : undefined }}
                                startNumber={Number.isSafeInteger(startingNumber) ? startingNumber : 1}
                                startPage={validLowerBound ? startingPage : 1}
                                excludeCover={excludeCover}
                                pageCount={group.pageCount}
                                copy={copy}
                                lifecycleSignal={fileLifecycleControllerRef.current?.signal}
                                onRenderingChange={updatePreviewing}
                                onStatusChange={maskStatusCallbacks.get(`${group.key}:${pageNumber}`)}
                                locked={locked}
                                bottomMask={bottomMaskSettings}
                              />
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                    <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm font-bold text-foreground">
                      <input type="checkbox" className="mt-0.5" data-testid="pdf-finish-bottom-mask-confirm" checked={maskPreviewConfirmed} disabled={locked || !allMaskPreviewsReady || !!bottomMaskError} onChange={(event) => setMaskPreviewConfirmed(event.target.checked)} />
                      <span>{maskCopy.confirmLabel}</span>
                    </label>
                    {!maskPreviewConfirmed && <p className="mt-2 text-xs leading-relaxed text-amber-800 dark:text-amber-200" data-testid="pdf-finish-bottom-mask-confirm-hint">{maskCopy.confirmRequired}</p>}
                  </div>
                )}
                {!stampActive && <UtilityNotice className="mt-3" kind="warning" data-testid="pdf-finish-preview-disclaimer" data-pdf-watermark-owned={watermarkActive || undefined}>{copy.previewDisclaimer}</UtilityNotice>}
                {preflight.status === "checking" && <UtilityNotice className="mt-3" kind="warning" role="status" data-testid="pdf-finish-preflight-checking" data-pdf-watermark-owned={watermarkActive || undefined}>{copy.preflightChecking}</UtilityNotice>}
                {preflight.status === "ready" && <span className="sr-only" data-testid="pdf-finish-preflight-ready">ready</span>}
                {preflightErrorText && <UtilityNotice className={cn("mt-3", watermarkActive && "text-red-800 dark:text-red-200")} kind="error" role="alert" data-testid="pdf-finish-preflight-error" data-error-code={firstPreflightError?.code} data-pdf-watermark-owned={watermarkActive || undefined} data-pdf-raster-owned={firstPreflightError?.field === "raster" || undefined}>{preflightErrorText}</UtilityNotice>}
                {preflightFailure && <UtilityNotice className={cn("mt-3", watermarkActive && "text-red-800 dark:text-red-200")} kind="error" role="alert" data-testid="pdf-finish-preflight-error" data-error-code={preflight.failure} data-pdf-watermark-owned={watermarkActive || undefined} data-pdf-structure-owned={["structure-unsupported", "form-unsupported"].includes(preflight.failure) || undefined}>{preflightFailure}</UtilityNotice>}
                {!!preflight.warnings.length && <div className="mt-3 space-y-2" data-testid="pdf-finish-preflight-warnings" data-pdf-watermark-owned={watermarkActive || undefined} data-pdf-raster-owned={rasterEnabled || undefined}>{preflight.warnings.map((warning) => {
                  const message = formatFinishWarning(copy, warning, preflight.embeddedFontOutputCount);
                  return <UtilityNotice key={warning} kind="warning" data-warning-code={warning}>{message}</UtilityNotice>;
                })}</div>}
                {!!riskWarnings.length && <div className="mt-3 overflow-hidden rounded-2xl border border-amber-300/70 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20" data-testid="pdf-watermark-risk-confirmation" data-pdf-watermark-owned><p className="px-4 pt-4 text-sm font-bold text-foreground">{copy.watermark.riskTitle}</p><ToggleRow label={copy.watermark.riskConsent} description={copy.watermark.riskConsentDescription} checked={riskAccepted} onChange={(checked) => { setRiskAccepted(checked); download.clearResults(); }} disabled={locked} /></div>}
                {(selectionEvaluation.error || batchSelection.error) && <UtilityNotice className="mt-3" kind="error" role="alert">{copy.rangeErrors[selectionEvaluation.error || batchSelection.error]}</UtilityNotice>}
                <div className="mt-4">
                  <PrimaryButton accent="violet" disabled={!batchSelection.files.length || !!fieldError || !!(selectionEvaluation.error || batchSelection.error) || preflightBlocked || maskPreviewBlocked || !!bottomMaskError || locked} loading={operation.status === "running"} onClick={() => void execute()}>{operation.status !== "running" && <FileCheck2 size={18} />}{operation.status === "running" ? copy.creating : operation.status === "error" ? copy.retry : copy.create}</PrimaryButton>
                  {operation.status === "running" && <Button type="button" variant="outline" className="mt-2 min-h-11 w-full rounded-xl text-destructive" data-testid="pdf-finish-cancel" onClick={() => controllerRef.current?.abort()}><X size={17} />{copy.cancel}</Button>}
                </div>
                <OperationProgress {...operation} compact accent="coral" title={copy.progressTitle} />
                {operation.status === "error" && download.results.length > 0 && <UtilityNotice className="mt-3" kind="warning" role="status" data-testid="pdf-finish-partial-results">{copy.partialResultsAvailable}</UtilityNotice>}
                {download.results.map((result) => <PdfDownloadCard key={result.url} compact result={result} title={copy.ready} onSaved={() => markResultSaved(result.url)} />)}
                {download.results.length > 0 && <PostActionRetentionBar
                  toolId="pdf-editor"
                  completedKey={download.results.map((item) => item.url).join("|")}
                  onSavePreset={saveFinishPreset}
                  presetSaved={presetSaved}
                />}
              </Card>
            </aside>
          </div>
        )}
      </div>
    </section>
  );
}

