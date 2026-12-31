import { ToolIntro } from "../../components/ToolIntro";
import { ToolGuideLink } from "../../components/ToolGuideLink";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver, usePersistentHandoffReceiver } from "../../app/useHandoffReceiver";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import type { IntakeContext } from "../../app/memoryHandoff";
import { FileSpreadsheet, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router-dom";
import { navigateAcrossIsolation } from "../../app/redactorIsolation";
import { withSiteBasePath } from "../../app/siteBasePath";
import { useMemoryHandoff } from "../../components/AppShell";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { OperationProgress } from "../../components/OperationProgress";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { workDeskStore } from "../../app/workDeskStore";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { UtilityField, UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard } from "../../components/UtilitySurface";
import {
  FileDropZone,
  formatBytes,
  PageHeader,
  PrimaryButton,
  SegmentedControl,
} from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { inspectExcelFiles, mergeExcelFiles } from "./excelWorkerClient";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { stripLanguagePrefix } from "../../i18n/languages";
import { useLocalizedPath } from "../../i18n/routing";
import { convertOfficeXlsx, hasActiveOfficeSession, releaseOfficePdfSession } from "../pdf-converter/officePdfClient";
import type { ExcelInspectionResult, MergeMode, SheetNameRule, SheetSelectionMode, VerticalStrategy } from "./types";
import { requiresLegacySpreadsheetConversion, xlsPreserveError } from "./xlsPreserve";
import {
  createPreserveUrl,
  normalizeOutputName,
  parseSheetPositions,
  retentionForFile,
  type DownloadResult,
  type ExcelFileEntry,
} from "./excelMergerHelpers.ts";
import { ExcelFileList } from "./ExcelMergerFileList.tsx";
import { ExcelSheetSelector } from "./ExcelMergerSheetSelector.tsx";
import { ExcelOutputSettingsSection } from "./ExcelMergerSettingsSection.tsx";
import { ExcelOutputProtectSection } from "./ExcelMergerProtectSection.tsx";
import { ExcelResultSection } from "./ExcelMergerResultSection.tsx";
import { MergerColumnChipPicker } from "./MergerColumnChipPicker.tsx";
import { buildHeaderColumns, buildUnionSchema, selectUnionColumns, type HeaderSheetInput } from "./smartVerticalMerge.ts";
import { pickDefaultSummaryValueColumn } from "./summarySheetBuilder.ts";
import { VBA_SNIPPET } from "./vbaSnippet.ts";

const SUPPORTED_EXTENSIONS = new Set(["xlsx", "xls", "xlsb", "xlsm", "csv"]);
let fileIdSequence = 0;

export function ExcelMergerPage() {
  const { t: ht } = useTranslation("common");
  const sender = useMemoryHandoff();
  const intakeRoot = useRef<HTMLDivElement>(null);
  const intakeGeneration = useRef(0);
  const intakeMount = useRef(0);
  useEffect(() => { const mount = ++intakeMount.current; return () => { queueMicrotask(() => { if (mount === intakeMount.current) intakeGeneration.current++; }); }; }, []);
  const { t, i18n } = useTranslation("features");
  const translate = t as unknown as (key: string, opts?: Record<string, unknown>) => string;
  const language = i18n.resolvedLanguage === "en" ? "en" : "ko";
  const location = useLocation();
  const preserveLegacyXls = stripLanguagePrefix(location.pathname).replace(/\/+$/, "") === "/tools/excel-merger/xls-preserve";
  const initialXlsRetention = getInitialXlsRetention(preserveLegacyXls, location.search);
  const standardPath = useLocalizedPath("/tools/excel-merger/");
  const lookupPath = useLocalizedPath("/tools/excel-lookup");
  const preservePath = useLocalizedPath("/tools/excel-merger/xls-preserve/");
  const [entries, setEntries] = useState<ExcelFileEntry[]>([]);
  const handoffRollback = useRef<{ generation: number; signal: AbortSignal; ids: Set<string> } | null>(null);
  const [mergeMode, setMergeMode] = useState<MergeMode>("sheets");
  const [xlsxFormulas, setXlsxFormulas] = useState(true);
  const [xlsxFormatting, setXlsxFormatting] = useState(true);
  const [xlsFormulas, setXlsFormulas] = useState(initialXlsRetention.formulas);
  const [xlsFormatting, setXlsFormatting] = useState(initialXlsRetention.formatting);
  const [trimEmptyEdges, setTrimEmptyEdges] = useState(true);
  const [sheetTrimRows, setSheetTrimRows] = useState(false);
  const [sheetTrimColumns, setSheetTrimColumns] = useState(false);
  const [sheetTrimThreshold, setSheetTrimThreshold] = useState(3);
  const [skipHeaderRows, setSkipHeaderRows] = useState(0);
  const [csvEncoding, setCsvEncoding] = useState<"auto" | "utf-8" | "euc-kr">("auto");
  const [sheetNameRule, setSheetNameRule] = useState<SheetNameRule>("file-sheet");
  const [sheetSelectionMode, setSheetSelectionMode] = useState<SheetSelectionMode>("all");
  const [sheetPositionPattern, setSheetPositionPattern] = useState("1");
  const [verticalStrategy, setVerticalStrategy] = useState<VerticalStrategy>("position");
  const [includeSourceFile, setIncludeSourceFile] = useState(false);
  const [includeSourceSheet, setIncludeSourceSheet] = useState(false);
  const [selectedColumnKeys, setSelectedColumnKeys] = useState<string[] | undefined>(undefined);
  const [summaryEnabled, setSummaryEnabled] = useState(false);
  const [summaryGroupColumns, setSummaryGroupColumns] = useState<string[]>([]);
  const [summaryValueColumns, setSummaryValueColumns] = useState<string[]>([]);
  const [summaryMetrics, setSummaryMetrics] = useState({ sum: true, average: false, count: true });
  const [vbaCopied, setVbaCopied] = useState(false);
  const [protectOutput, setProtectOutput] = useState(false);
  const [outputPassword, setOutputPassword] = useState("");
  const [outputPasswordConfirm, setOutputPasswordConfirm] = useState("");
  const [showOutputPassword, setShowOutputPassword] = useState(false);
  const [outputName, setOutputName] = useState(() => t("excel.defaultName"));
  const [loading, setLoading] = useState(false);
  const [precisionPreparing, setPrecisionPreparing] = useState(false);
  const operation = useOperationProgress();
  const [error, setError] = useState<string | null>(null);
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  const [result, setResult] = useState<DownloadResult | null>(null);
  const [presetSaved, setPresetSaved] = useState(false);
  useEffect(() => {
    setPresetSaved(false);
  }, [mergeMode, sheetSelectionMode, sheetNameRule, trimEmptyEdges, sheetTrimRows, sheetTrimColumns, sheetTrimThreshold, skipHeaderRows, csvEncoding, xlsxFormulas, xlsxFormatting, verticalStrategy, includeSourceFile, includeSourceSheet, selectedColumnKeys, summaryEnabled, summaryGroupColumns, summaryValueColumns, summaryMetrics, result]);
  const mergeControllerRef = useRef<AbortController | undefined>(undefined);
  const precisionControllerRef = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => {
    mergeControllerRef.current?.abort();
    precisionControllerRef.current?.abort();
    if (result?.url) URL.revokeObjectURL(result.url);
  }, [result?.url]);
  useEffect(() => () => { releaseOfficePdfSession(); }, []);

  const encryptedCount = entries.filter((entry) => entry.encrypted).length;
  const inspecting = entries.some((entry) => entry.inspection === "checking");
  const inspectionFailed = entries.some((entry) => entry.inspection === "error");
  const missingInputPassword = entries.some((entry) => entry.encrypted && !entry.password);
  const outputPasswordMismatch = protectOutput && outputPassword !== outputPasswordConfirm;
  const outputPasswordMissing = protectOutput && !outputPassword;
  const selectedSheetsByFile = useMemo(() => entries.map((entry) => ({
    id: entry.id,
    names: resolveSelectedSheetNames(entry, sheetSelectionMode, sheetPositionPattern),
  })), [entries, sheetSelectionMode, sheetPositionPattern]);
  const selectedSheetCount = selectedSheetsByFile.reduce((total, item) => total + item.names.length, 0);
  const ready = entries.length > 0
    && !precisionPreparing
    && !inspecting
    && !inspectionFailed
    && !missingInputPassword
    && selectedSheetCount > 0
    && !outputPasswordMissing
    && !outputPasswordMismatch;

  const mergeModeLabel = t(`excel.modes.${mergeMode}`);
  const visibleFiles = useMemo(() => entries.map((entry) => entry.file), [entries]);
  const smartUnionSchema = useMemo(() => {
    const sheets: HeaderSheetInput[] = [];
    selectedSheetsByFile.forEach((item) => {
      const entry = entries.find((candidate) => candidate.id === item.id);
      if (!entry) return;
      item.names.forEach((sheetName) => {
        const preview = entry.sheetPreviews?.[sheetName];
        const headerRow = entry.headerRow || 1;
        const headers = preview && headerRow >= 1 && headerRow <= preview.length ? preview[headerRow - 1] : [];
        sheets.push({ fileName: entry.file.name, sheetName, headers });
      });
    });
    return buildUnionSchema(sheets);
  }, [entries, selectedSheetsByFile]);
  const smartSelectedColumns = useMemo(
    () => selectUnionColumns(smartUnionSchema.columns, selectedColumnKeys),
    [smartUnionSchema, selectedColumnKeys],
  );
  const outputColumnNames = (() => {
    const names: string[] = [];
    if (mergeMode !== "vertical") return names;
    if (includeSourceFile) names.push(translate("excel.smart.sourceFileHeader"));
    if (includeSourceSheet) names.push(translate("excel.smart.sourceSheetHeader"));
    if (verticalStrategy === "header") {
      smartSelectedColumns.forEach((column) => names.push(column.name));
      return names;
    }
    const firstEntry = entries.find((entry) => resolveSelectedSheetNames(entry, sheetSelectionMode, sheetPositionPattern).length > 0);
    const firstSheet = firstEntry ? resolveSelectedSheetNames(firstEntry, sheetSelectionMode, sheetPositionPattern)[0] : undefined;
    const firstRow = firstEntry && firstSheet ? firstEntry.sheetPreviews?.[firstSheet]?.[0] : undefined;
    if (firstRow && firstRow.length) {
      firstRow.forEach((name, index) => names.push(name || translate("excel.smart.columnFallback", { number: index + 1 })));
    } else {
      smartUnionSchema.columns.forEach((column) => names.push(column.name));
    }
    return names;
  })();
  const effectiveSummaryGroups = summaryGroupColumns.filter((name) => outputColumnNames.includes(name)).slice(0, 2);
  const effectiveSummaryValues = summaryValueColumns.filter((name) => outputColumnNames.includes(name));
  const activeSourceHeaders: string[] = [];
  if (mergeMode === "vertical" && includeSourceFile) activeSourceHeaders.push(translate("excel.smart.sourceFileHeader"));
  if (mergeMode === "vertical" && includeSourceSheet) activeSourceHeaders.push(translate("excel.smart.sourceSheetHeader"));
  const summarySelectionIncomplete = summaryEnabled
    && (effectiveSummaryGroups.length === 0 || effectiveSummaryValues.length === 0 || !Object.values(summaryMetrics).some(Boolean));

  const toggleSummary = (checked: boolean) => {
    if (checked && outputColumnNames.length > 0) {
      const previewValues = collectOutputColumnPreviewValues(entries, selectedSheetsByFile, outputColumnNames, activeSourceHeaders.length, verticalStrategy);
      let nextGroups = effectiveSummaryGroups;
      if (effectiveSummaryGroups.length === 0) {
        const group = pickDefaultSummaryGroup(outputColumnNames, activeSourceHeaders, previewValues);
        if (group) {
          nextGroups = [group];
          setSummaryGroupColumns([group]);
        }
      }
      if (effectiveSummaryValues.length === 0) {
        const value = pickDefaultSummaryValue(outputColumnNames, activeSourceHeaders, nextGroups[0], previewValues);
        if (value) setSummaryValueColumns([value]);
      }
    }
    setSummaryEnabled(checked);
    clearResult();
  };

  const updateHeaderRow = (id: string, value: number) => {
    setEntries((current) => current.map((entry) => entry.id === id
      ? { ...entry, headerRow: Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1 }
      : entry));
    clearResult();
  };

  const copyVbaSnippet = () => {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (!clipboard) return;
    void clipboard.writeText(VBA_SNIPPET)
      .then(() => setVbaCopied(true))
      .catch(() => setVbaCopied(false));
  };

  const handleFiles = async (nextFiles: File[], context?: IntakeContext): Promise<File[]> => {
    if (precisionPreparing) return [];
    const generation = ++intakeGeneration.current;
    const currentIntake = () => generation === intakeGeneration.current && !context?.signal.aborted;
    const accepted: File[] = [];
    const rejected: string[] = [];
    const existingKeys = new Set(entries.map((entry) => fileKey(entry.file)));

    nextFiles.forEach((file) => {
      if (existingKeys.has(fileKey(file))) return;
      const extension = file.name.split(".").pop()?.toLowerCase() || "";
      if (!SUPPORTED_EXTENSIONS.has(extension)) {
        rejected.push(file.name);
        return;
      }
      existingKeys.add(fileKey(file));
      accepted.push(file);
    });

    if (rejected.length) setFileNotice(t("excel.unsupportedFiles", { files: rejected.join(", ") }));
    else setFileNotice(null);
    if (!accepted.length) return [];

    const additions = accepted.map((file) => ({
      id: createFileId(),
      file,
      inspection: "checking" as const,
      encrypted: false,
      password: "",
      sheetNames: [],
      selectedSheetNames: [],
      headerRow: 1,
    }));
    if (context) handoffRollback.current = { generation, signal: context.signal, ids: new Set(additions.map(item => item.id)) };
    setEntries((current) => [...current, ...additions]);
    if (!context) { clearResult(); setError(null); }

    const legacyAdditions = preserveLegacyXls
      ? (await Promise.all(additions.map(async (entry) => ({
          entry,
          requiresConversion: getExtension(entry.file.name) === "xls" && await requiresLegacySpreadsheetConversion(entry.file),
        })))).filter(({ requiresConversion }) => requiresConversion).map(({ entry }) => entry)
      : [];
    if (!currentIntake()) return [];
    if (legacyAdditions.length) {
      const preparation = prepareLegacyInputs(additions, legacyAdditions, context, generation);
      // Handoff must acknowledge inspected files; manual selection releases the
      // drop zone while the cancellable preparation owns its separate UI lock.
      if (context) {
        try {
          const ready = await preparation;
          // Unlike ordinary inspection, legacy preparation can set a page-level error.
          // With no accepted files, retain that error and the previous downloadable result.
          if (currentIntake() && ready.length) { clearResult(); setError(null); }
          return ready;
        } finally {
          // Completed legacy inspection owns the inputs now; a late invalidate
          // must not roll them back. Aborted inspections retain their rollback.
          if (currentIntake() && handoffRollback.current?.generation === generation) handoffRollback.current = null;
        }
      }
      void preparation;
      return [];
    }

    return await inspectExcelFiles(additions.map(({ id, file }) => ({ id, file, csvEncoding })), language)
      .then((inspectionResults) => {
        if (!currentIntake()) return [];
        if (context) { handoffRollback.current = null; clearResult(); setError(null); }
        const byId = new Map(inspectionResults.map((item) => [item.id, item]));
        setEntries((current) => current.map((entry) => {
          const inspectionResult = byId.get(entry.id);
          if (!inspectionResult) return entry;
          return applyInspectionResult(entry, inspectionResult);
        }));
        const ready = additions.filter(entry => inspectionResults.some(result => result.id === entry.id && !result.error && !result.encrypted && result.sheetNames.length)).map(entry => entry.file);
        if (ready.length && handoff.notReceived && !context) handoff.dismiss();
        return ready;
      })
      .catch((inspectionError: Error) => {
        if (!currentIntake()) return [];
        if (context) handoffRollback.current = null;
        setEntries((current) => current.map((entry) => additions.some((item) => item.id === entry.id)
          ? { ...entry, inspection: "error", error: inspectionError.message }
          : entry));
        return [];
      });
  };

  const prepareLegacyInputs = async (additions: ExcelFileEntry[], legacyAdditions: ExcelFileEntry[], context?: IntakeContext, generation = intakeGeneration.current): Promise<File[]> => {
    const controller = new AbortController();
    precisionControllerRef.current = controller;
    const ownsIntake = () => generation === intakeGeneration.current && !context?.signal.aborted;
    const currentIntake = () => ownsIntake() && !controller.signal.aborted;
    const checkIntake = () => { if (!ownsIntake()) return false; controller.signal.throwIfAborted(); return true; };
    const cancel = () => controller.abort(); context?.signal.addEventListener("abort", cancel, { once: true });
    if (!currentIntake()) { context?.signal.removeEventListener("abort", cancel); return []; }
    setPrecisionPreparing(true);
    operation.start(t("excel.xlsPreserve.status.checking"));
    const additionIds = new Set(additions.map((entry) => entry.id));
    const failEntries = (ids: Set<string>, message: string) => {
      setEntries((current) => current.map((entry) => ids.has(entry.id)
        ? { ...entry, inspection: "error", error: message }
        : entry));
    };
    let uiStage: "idle" | "downloading" | "preparing" | "converting" = "idle";
    let uiPercent = -1;
    let uiMessage = "";
    try {
      if (!crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
        throw new Error("isolation-required");
      }
      const convertedById = new Map<string, File>();
      const degradedIds = new Set<string>();
      if (hasActiveOfficeSession()) {
        operation.update(78, t("excel.xlsPreserve.status.reusing"));
        uiStage = "preparing";
        uiPercent = 78;
      }
      for (let index = 0; index < legacyAdditions.length; index += 1) {
        if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException("Cancelled", "AbortError");
        const entry = legacyAdditions[index];
        const startPercent = 80 + Math.round((index / Math.max(1, legacyAdditions.length)) * 14);
        const endPercent = 80 + Math.round(((index + 1) / Math.max(1, legacyAdditions.length)) * 14);
        const convertingMessage = t("excel.xlsPreserve.status.converting", { current: index + 1, total: legacyAdditions.length, name: entry.file.name });
        try {
          const converted = await convertOfficeXlsx(entry.file, controller.signal, (value, detail) => {
            if (!currentIntake()) return;
            if (detail?.phase === "downloading" && detail.loaded !== undefined && detail.total) {
              const percent = Math.max(2, Math.min(74, Math.round(2 + ((value - 2) / 57) * 72)));
              if (uiStage === "downloading" && percent <= uiPercent) return;
              const message = t("excel.xlsPreserve.status.downloading", {
                loaded: formatBytes(detail.loaded),
                total: formatBytes(detail.total),
                fileNumber: detail.fileNumber ?? 1,
                fileCount: detail.fileCount ?? 2,
              });
              if (uiStage === "downloading") operation.updateCurrent(percent, message);
              else operation.update(percent, message);
              uiStage = "downloading";
              uiPercent = percent;
              uiMessage = message;
              return;
            }
            if (detail?.phase === "initializing") {
              if (uiStage === "preparing") return;
              operation.update(78, t("excel.xlsPreserve.status.preparing"));
              uiStage = "preparing";
              uiPercent = 78;
              return;
            }
            if (detail?.phase === "converting") {
              const ratio = Math.max(0, Math.min(1, (value - 90) / 10));
              const percent = Math.min(94, Math.max(startPercent, startPercent + Math.round(ratio * (endPercent - startPercent))));
              if (uiStage === "converting" && uiMessage === convertingMessage && percent <= uiPercent) return;
              if (uiStage === "converting" && uiMessage === convertingMessage) operation.updateCurrent(percent, convertingMessage);
              else operation.update(percent, convertingMessage);
              uiStage = "converting";
              uiPercent = percent;
              uiMessage = convertingMessage;
            }
          });
          if (!checkIntake()) return [];
          convertedById.set(entry.id, new File([converted.bytes], converted.fileName, {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            lastModified: entry.file.lastModified,
          }));
        } catch (reason) {
          if (controller.signal.aborted || (typeof reason === "object" && reason !== null && (reason as { name?: unknown }).name === "AbortError")) throw reason;
          const code = reason instanceof Error ? reason.message : "";
          const recoverableValue = typeof reason === "object" && reason !== null ? (reason as { recoverable?: unknown }).recoverable : undefined;
          const degrade = (
            code === "office-operation-timeout"
            || (recoverableValue !== false && (recoverableValue === true || code === "convert-failed" || code === "office-convert-verification-failed"))
          )
            && code !== "isolation-required"
            && code !== "asset-download-failed"
            && code !== "cache-unavailable";
          if (!degrade) throw reason;
          degradedIds.add(entry.id);
        }
      }
      if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException("Cancelled", "AbortError");
      const prepared = additions.map((entry) => {
        const processingFile = convertedById.get(entry.id);
        if (processingFile) return { ...entry, processingFile, preservedLegacy: true, degradedLegacy: false };
        if (degradedIds.has(entry.id)) return { ...entry, processingFile: undefined, preservedLegacy: false, degradedLegacy: true };
        return entry;
      });
      if (!checkIntake()) return [];
      setEntries((current) => current.map((entry) => {
        return prepared.find((item) => item.id === entry.id) ?? entry;
      }));
      operation.update(96, t("excel.xlsPreserve.status.inspecting"));
      const inspectionResults = await inspectExcelFiles(prepared.map((entry) => ({
        id: entry.id,
        file: entry.processingFile ?? entry.file,
        displayName: entry.file.name,
        preservedLegacy: entry.preservedLegacy,
        degradedLegacy: entry.degradedLegacy,
        csvEncoding,
      })), language);
      if (!checkIntake()) return [];
      const byId = new Map(inspectionResults.map((item) => [item.id, item]));
      setEntries((current) => current.map((entry) => {
        const inspectionResult = byId.get(entry.id);
        if (!inspectionResult) return entry;
        return applyInspectionResult(prepared.find((item) => item.id === entry.id) ?? entry, inspectionResult);
      }));
      const firstError = inspectionResults.find((result) => result.error)?.error;
      if (firstError) operation.fail(firstError);
      else if (degradedIds.size) operation.succeed(t("excel.xlsPreserve.status.degraded", { count: degradedIds.size }));
      else operation.succeed(t("excel.xlsPreserve.status.ready", { count: legacyAdditions.length }));
      return additions.filter(entry => inspectionResults.some(result => result.id === entry.id && !result.error && !result.encrypted && result.sheetNames.length)).map(entry => entry.file);
    } catch (reason) {
      if (!ownsIntake()) return [];
      const message = xlsPreserveError(reason, language);
      failEntries(additionIds, message);
      setError(message);
      operation.fail(message);
      return [];
    } finally {
      context?.signal.removeEventListener("abort", cancel);
      if (generation === intakeGeneration.current) setPrecisionPreparing(false);
      if (precisionControllerRef.current === controller) precisionControllerRef.current = undefined;
    }
  };

  const changeXlsRetention = (kind: "formulas" | "formatting", checked: boolean) => {
    if (precisionPreparing || loading) return;
    const next = {
      formulas: kind === "formulas" ? checked : xlsFormulas,
      formatting: kind === "formatting" ? checked : xlsFormatting,
    };
    const requiresNavigation = preserveLegacyXls ? !next.formulas && !next.formatting : next.formulas || next.formatting;
    if (requiresNavigation) {
      if (entries.length > 0 && !window.confirm(t("excel.xlsPreserve.switchConfirm"))) return;
      if (!next.formulas && !next.formatting) {
        navigateAcrossIsolation(withSiteBasePath(standardPath, import.meta.env.BASE_URL), "assign", { skipBeforeUnload: true });
        return;
      }
      navigateAcrossIsolation(createPreserveUrl(preservePath, next), "assign", { skipBeforeUnload: true });
      return;
    }
    setXlsFormulas(next.formulas);
    setXlsFormatting(next.formatting);
    window.history.replaceState(window.history.state, "", createPreserveUrl(preservePath, next));
    clearResult();
  };

  const removeFile = (id: string) => {
    setEntries((current) => current.filter((entry) => entry.id !== id));
    setError(null);
    clearResult();
  };

  const moveFile = (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= entries.length) return;
    setEntries((current) => {
      const next = [...current];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    });
    clearResult();
  };

  const updateInputPassword = (id: string, password: string) => {
    setEntries((current) => current.map((entry) => entry.id === id ? { ...entry, password, error: undefined, inspection: "ready" } : entry));
    setError(null);
  };

  const inspectProtectedFile = (id: string, password: string) => {
    const entry = entries.find((item) => item.id === id);
    if (!entry || !password) return;
    setEntries((current) => current.map((item) => item.id === id ? { ...item, inspection: "checking", error: undefined } : item));
    void inspectExcelFiles([{
      id,
      file: entry.processingFile ?? entry.file,
      displayName: entry.file.name,
      preservedLegacy: entry.preservedLegacy,
      degradedLegacy: entry.degradedLegacy,
      password,
    }], language).then(([inspectionResult]) => {
      setEntries((current) => current.map((item) => item.id === id ? applyInspectionResult(item, inspectionResult, true) : item));
    }).catch((inspectionError: Error) => {
      setEntries((current) => current.map((item) => item.id === id
        ? { ...item, inspection: "error", error: inspectionError.message }
        : item));
    });
  };

  const toggleSheet = (id: string, sheetName: string) => {
    setEntries((current) => current.map((entry) => {
      if (entry.id !== id) return entry;
      const selected = new Set(entry.selectedSheetNames);
      if (selected.has(sheetName)) selected.delete(sheetName);
      else selected.add(sheetName);
      return { ...entry, selectedSheetNames: entry.sheetNames.filter((name) => selected.has(name)) };
    }));
    clearResult();
  };

  const setAllSheetsForFile = (id: string, selected: boolean) => {
    setEntries((current) => current.map((entry) => entry.id === id
      ? { ...entry, selectedSheetNames: selected ? entry.sheetNames : [] }
      : entry));
    clearResult();
  };

  const runMerge = async () => {
    if (!ready) return;
    clearResult();
    setLoading(true);
    const controller = new AbortController();
    mergeControllerRef.current = controller;
    operation.start(t("excel.status.preparing", { count: entries.length }));
    setError(null);

    try {
      const mergeEntries = entries.map((entry) => ({
        entry,
        selectedSheetNames: resolveSelectedSheetNames(entry, sheetSelectionMode, sheetPositionPattern),
      })).filter((item) => item.selectedSheetNames.length > 0);
      const merged = await mergeExcelFiles(
        mergeEntries.map(({ entry, selectedSheetNames }) => ({
          id: entry.id,
          file: entry.processingFile ?? entry.file,
          displayName: entry.file.name,
          preservedLegacy: entry.preservedLegacy,
          degradedLegacy: entry.degradedLegacy,
          themePalette: entry.themePalette,
          password: entry.password || undefined,
          selectedSheetNames,
          csvEncoding,
          retention: entry.degradedLegacy ? { formulas: false, formatting: false } : retentionForFile(entry.file.name, {
            xlsx: { formulas: xlsxFormulas, formatting: xlsxFormatting },
            xls: { formulas: xlsFormulas, formatting: xlsFormatting },
          }),
        })),
        {
          mergeMode,
          trimEmptyEdges,
          sheetTrimRows,
          sheetTrimColumns,
          sheetTrimThreshold,
          skipHeaderRows: mergeMode === "vertical" ? skipHeaderRows : 0,
          sheetNameRule,
          outputPassword: protectOutput ? outputPassword : undefined,
          verticalStrategy: mergeMode === "vertical" ? verticalStrategy : "position",
          includeSourceFile: mergeMode === "vertical" && includeSourceFile,
          includeSourceSheet: mergeMode === "vertical" && includeSourceSheet,
          headerRows: Object.fromEntries(entries.map((entry) => [entry.id, entry.headerRow || 1])),
          selectedColumns: mergeMode === "vertical" && verticalStrategy === "header" ? selectedColumnKeys : undefined,
          summary: mergeMode === "vertical"
            ? { enabled: summaryEnabled, groupColumns: effectiveSummaryGroups, valueColumns: effectiveSummaryValues, metrics: summaryMetrics }
            : { enabled: false, groupColumns: [], valueColumns: [], metrics: summaryMetrics },
          xlsxFormulas,
        },
        (nextProgress, message) => {
          operation.update(nextProgress, message);
        },
        language,
        controller.signal,
      );

      const fileName = normalizeOutputName(outputName, t("excel.defaultName"));
      const blob = new Blob([merged.buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = URL.createObjectURL(blob);
      setResult({
        file: new File([blob], fileName, { type: blob.type }),
        url,
        fileName,
        size: blob.size,
        fileCount: merged.fileCount,
        sheetCount: merged.sheetCount,
        outputSheetCount: merged.outputSheetCount,
        encrypted: merged.encrypted,
        warnings: merged.warnings,
        summaryTextNumericExcludedCount: merged.summaryTextNumericExcludedCount,
      });

      // Passwords should not remain in React state after the operation is complete.
      setEntries((current) => current.map((entry) => ({ ...entry, password: "" })));
      setOutputPassword("");
      setOutputPasswordConfirm("");
      operation.succeed(t("excel.status.complete"));
    } catch (mergeError) {
      const normalized = mergeError as Error & { code?: string; fileName?: string };
      setError(normalized.message);
      operation.fail(normalized.message);
      if (normalized.code === "PASSWORD_REQUIRED" && normalized.fileName) {
        setEntries((current) => current.map((entry) => entry.file.name === normalized.fileName
          ? { ...entry, encrypted: true, inspection: "ready" }
          : entry));
      }
    } finally {
      setLoading(false);
      if (mergeControllerRef.current === controller) mergeControllerRef.current = undefined;
    }
  };

  const clearResult = () => {
    setResult((current) => {
      if (current?.url) URL.revokeObjectURL(current.url);
      return null;
    });
  };

  const saveMergerPreset = () => {
    const saved = workDeskStore.savePreset({
      toolId: "excel-merger",
      name: ht("workdesk.retention.excelMergerPresetName" as never, { defaultValue: "Excel merger preset" }),
      options: {
        mergeMode,
        sheetSelectionMode,
        sheetNameRule,
        trimEmptyEdges,
        sheetTrimRows,
        sheetTrimColumns,
        sheetTrimThreshold,
        skipHeaderRows,
        csvEncoding,
        xlsxFormulas,
        xlsxFormatting,
      },
    });
    setPresetSaved(Boolean(saved));
  };

  const invalidateHandoff = () => {
    const rollback = handoffRollback.current;
    if (!rollback?.signal.aborted) return;
    handoffRollback.current = null;
    if (rollback.generation === intakeGeneration.current) {
      intakeGeneration.current++;
      if (precisionControllerRef.current) {
        precisionControllerRef.current.abort();
        setPrecisionPreparing(false);
        operation.reset();
      }
    }
    setEntries(current => current.filter(item => !rollback.ids.has(item.id)));
  };

  useUnsavedWorkGuard("excel-merger", entries.length > 0 || !!result, { kind: "files", scopePath: "/tools/excel-merger", safePaths: ["/tools/excel-merger", "/tools/excel-merger/xls-preserve"] });
  const memoryHandoff = useHandoffReceiver("excel-merger", {
    kind: "inspection",
    invalidate: invalidateHandoff,
    receive: async (entry, context) => {
      const eligible = entry.files.filter(file => acceptsFile("excel-merger", file)).slice(0, Math.max(0, 50 - entries.length));
      const accepted = await handleFiles(eligible, context);
      if (context.signal.aborted) return { status: "cancelled", accepted: [], rejected: [] };
      if (accepted.length) setUnsavedWork("excel-merger", { hasWork: true, kind: "files", scopePath: "/tools/excel-merger" });
      return { status: accepted.length === entry.files.length ? "accepted" : accepted.length ? "partial" : "rejected", accepted, rejected: entry.files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "inspection" })) };
    },
  });
  const persistentHandoff = usePersistentHandoffReceiver("xls-preserve", {
    kind: "inspection",
    invalidate: invalidateHandoff,
    receive: async (files, context) => {
      const accepted = await handleFiles(files.filter(file => acceptsFile("excel-merger", file)), context);
      if (context.signal.aborted) return { status: "cancelled", accepted: [], rejected: [] };
      if (accepted.length) setUnsavedWork("excel-merger", { hasWork: true, kind: "files", scopePath: "/tools/excel-merger" });
      return { status: accepted.length === files.length ? "accepted" : accepted.length ? "partial" : "rejected", accepted, rejected: files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "inspection" })) };
    },
  });
  const handoff = preserveLegacyXls ? persistentHandoff : memoryHandoff;
  return (
    <UtilityPage toolId="excel-merger" adState={preserveLegacyXls ? "unavailable" : "ready"}><div ref={intakeRoot} className="contents">
      {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" role="status" className="mb-4 flex-col items-start gap-2" data-handoff-recovery>
        <p>{ht(handoff.recoveryFiles.length ? "handoff.partial" : "handoff.notReceived", { count: handoff.recoveryFiles.length })}</p>
        <ul className="max-w-full break-all">{handoff.recoveryFiles.map((file, index) => <li key={index}>{file.name}</li>)}</ul>
        <div className="flex flex-wrap gap-2">
          {!!handoff.recoveryFiles.length && <Button type="button" variant="outline" onClick={() => {
            for (const file of handoff.recoveryFiles) { const url = URL.createObjectURL(file); const a = document.createElement("a"); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
            setTimeout(() => handoff.dismiss(), 0);
          }}>{ht("handoff.downloadReceived")}</Button>}
          <Button type="button" variant="outline" disabled={loading || precisionPreparing} onClick={() => intakeRoot.current?.querySelector<HTMLInputElement>('input[type="file"]')?.click()}>{ht("handoff.selectAgain")}</Button>
          <Button type="button" variant="ghost" onClick={() => handoff.dismiss()}>{ht("handoff.close")}</Button>
        </div>
      </UtilityNotice>}

      <div className="contents" data-testid="excel-merger-page">
      <PageHeader
        intro={preserveLegacyXls
          ? <div className="mt-2 flex items-center"><ToolGuideLink className="inline-flex min-h-8 items-center py-1 text-sm font-bold text-[var(--brand-on-bg)] hover:underline" /></div>
          : <ToolIntro toolId="excel-merger" guideSlug="excel" />}
        eyebrow="SPREADSHEET TOOL"
        title={t("excel.title")}
        description={t("excel.description")}
      >
        <div className="max-[620px]:-mb-[10px]"><PrivacyBanner compact /></div>
      </PageHeader>
      {!preserveLegacyXls && (
        <p className="mt-3 flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground" data-testid="excel-lookup-cross-link">
          {t("excel.lookupCrossLink")}
          <Link className="font-semibold text-foreground underline underline-offset-4 hover:text-[var(--brand-strong)]" to={lookupPath}>
            {t("excel.lookupCrossLinkAction")}
          </Link>
        </p>
      )}

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)_280px] items-start gap-5 max-[900px]:grid-cols-1">
        <div className="min-w-0">
          <UtilitySectionCard step={1} title={t("excel.steps.files.title")} description={t("excel.steps.files.description")}>
            <FileDropZone
              accept=".xlsx,.xls,.xlsb,.xlsm,.csv"
              hint={t("excel.steps.files.hint")}
              multiple
              files={visibleFiles}
              onFiles={async files => { await handleFiles(files); }}
              disabled={precisionPreparing || operation.status === "running"}
              accent="green"
            />
            <UtilityNotice className="mt-3" kind="warning">{t(preserveLegacyXls ? "excel.steps.files.preserveNotice" : "excel.steps.files.notice")}</UtilityNotice>
            {fileNotice && <UtilityNotice className="mt-2" role="status">{fileNotice}</UtilityNotice>}
            <ExcelFileList
              entries={entries}
              onRemove={removeFile}
              onMove={moveFile}
              onPasswordChange={updateInputPassword}
              onPasswordInspect={inspectProtectedFile}
              t={t}
            />
          </UtilitySectionCard>

          <UtilitySectionCard step={2} title={t("excel.steps.sheets.title")} description={t("excel.steps.sheets.description")}>
            <div data-testid="excel-sheet-selection-mode"><SegmentedControl
              label={t("excel.sheetSelection.label")}
              value={sheetSelectionMode}
              onChange={(value) => { setSheetSelectionMode(value); clearResult(); }}
              options={[
                { value: "all", label: t("excel.sheetSelection.all") },
                { value: "positions", label: t("excel.sheetSelection.positions") },
                { value: "custom", label: t("excel.sheetSelection.custom") },
              ]}
            /></div>
            {sheetSelectionMode === "positions" && (
              <UtilityField className="mt-3" data-testid="excel-sheet-position-input">
                <span>{t("excel.sheetSelection.positionLabel")}</span>
                <UtilityInput
                  id="sheet-position-pattern"
                  value={sheetPositionPattern}
                  onChange={(event) => { setSheetPositionPattern(event.target.value); clearResult(); }}
                  placeholder={t("excel.sheetSelection.placeholder")}
                />
                <small className="font-normal text-muted-foreground">{t("excel.sheetSelection.help")}</small>
              </UtilityField>
            )}
            {entries.length > 0 && (
              <div className="hidden items-center gap-2 rounded-xl border border-green-700/30 bg-green-50 px-3 py-2 text-sm font-bold text-green-900 shadow-sm max-[620px]:sticky max-[620px]:top-[calc(var(--wl-header-height)+env(safe-area-inset-top))] max-[620px]:z-10 max-[620px]:mt-3 max-[620px]:flex dark:border-green-300/40 dark:bg-green-950/90 dark:text-green-200" data-testid="excel-mobile-sheet-summary" role="status">
                <FileSpreadsheet size={16} aria-hidden="true" />
                <span>{t("excel.sheetList.mobileSummary", { files: entries.length, sheets: selectedSheetCount })}</span>
              </div>
            )}
            <ExcelSheetSelector
              entries={entries}
              mode={sheetSelectionMode}
              resolveNames={(entry) => resolveSelectedSheetNames(entry, sheetSelectionMode, sheetPositionPattern)}
              onToggle={toggleSheet}
              onSetAll={setAllSheetsForFile}
              t={t}
            />
            {entries.length > 0 && !inspecting && selectedSheetCount === 0 && <UtilityNotice className="mt-2" data-testid="excel-sheet-required" role="status">{t("excel.sheetSelection.required")}</UtilityNotice>}
          </UtilitySectionCard>

          <UtilitySectionCard step={3} title={t("excel.steps.mode.title")} description={t("excel.steps.mode.description")}>
            <div data-testid="excel-merge-mode" className="[&_[data-slot=toggle-group-item]]:h-auto [&_[data-slot=toggle-group-item]]:min-h-9 [&_[data-slot=toggle-group-item]]:py-2 [&_[data-slot=toggle-group-item]]:wrap-anywhere [&_[data-slot=toggle-group-item]]:whitespace-normal max-[620px]:[&_[data-slot=toggle-group-item]]:min-h-11 max-[620px]:[&_[data-slot=toggle-group-item]]:px-1">
              <SegmentedControl
                label={t("excel.steps.mode.label")}
                value={mergeMode}
                onChange={(value) => { setMergeMode(value); clearResult(); }}
                options={[
                  { value: "sheets", label: t("excel.modes.sheets") },
                  { value: "vertical", label: t("excel.modes.vertical") },
                  { value: "horizontal", label: t("excel.modes.horizontal") },
                ]}
              />
            </div>
            <UtilityNotice className="mt-3" kind="info">{t(`excel.modeHelp.${mergeMode}`)}</UtilityNotice>
            {mergeMode === "vertical" && (
              <div className="mt-3 grid gap-3 rounded-2xl border border-border p-3" data-testid="excel-vertical-options">
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <label className="inline-flex min-h-9 items-center gap-2 text-sm font-bold">
                    <input
                      type="checkbox"
                      data-testid="excel-source-file-toggle"
                      checked={includeSourceFile}
                      onChange={(event) => { setIncludeSourceFile(event.target.checked); clearResult(); }}
                    />
                    {translate("excel.smart.sourceFile")}
                  </label>
                  <label className="inline-flex min-h-9 items-center gap-2 text-sm font-bold">
                    <input
                      type="checkbox"
                      data-testid="excel-source-sheet-toggle"
                      checked={includeSourceSheet}
                      onChange={(event) => { setIncludeSourceSheet(event.target.checked); clearResult(); }}
                    />
                    {translate("excel.smart.sourceSheet")}
                  </label>
                </div>
                <div data-testid="excel-vertical-strategy">
                  <SegmentedControl
                    label={translate("excel.smart.strategyLabel")}
                    value={verticalStrategy}
                    onChange={(value) => { setVerticalStrategy(value as VerticalStrategy); clearResult(); }}
                    options={[
                      { value: "position", label: translate("excel.smart.strategyPosition") },
                      { value: "header", label: translate("excel.smart.strategyHeader") },
                    ]}
                  />
                </div>
                {verticalStrategy === "header" && (
                  <div className="grid gap-3">
                    {entries.length > 0 && (
                      <div className="grid gap-2" data-testid="excel-header-rows">
                        {entries.map((entry) => {
                          const suggested = entry.sheetHeaderRows
                            ? Object.values(entry.sheetHeaderRows)[0] ?? 1
                            : 1;
                          return (
                            <label key={entry.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                              <span className="min-w-0 break-all font-bold">{entry.file.name}</span>
                              <span className="flex items-center gap-2">
                                <span className="text-muted-foreground">{translate("excel.smart.headerRowLabel")}</span>
                                <UtilityInput
                                  type="number"
                                  min={1}
                                  step={1}
                                  inputMode="numeric"
                                  className="w-20"
                                  value={entry.headerRow}
                                  aria-label={translate("excel.smart.headerRowAria", { name: entry.file.name })}
                                  onChange={(event) => updateHeaderRow(entry.id, Number(event.target.value))}
                                />
                                {entry.headerRow === suggested && (
                                  <small className="font-normal text-muted-foreground">{translate("excel.smart.headerRowSuggested", { row: suggested })}</small>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                    {entries.length > 0 && (
                      <div data-testid="excel-header-diff-report" className="grid gap-1 rounded-xl border border-border bg-muted/40 p-2 text-sm">
                        <strong className="font-heading text-sm">{translate("excel.smart.diffTitle")}</strong>
                        {smartUnionSchema.reports.map((report) => (
                          <div key={`${report.fileIndex}:${report.sheetName}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-bold">{report.fileName} · {report.sheetName}</span>
                            {report.missing.length > 0 && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900 dark:bg-amber-900/50 dark:text-amber-100">{translate("excel.smart.diffMissing", { columns: report.missing.join(", ") })}</span>}
                            {report.extra.length > 0 && <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-bold text-green-900 dark:bg-green-900/50 dark:text-green-100">{translate("excel.smart.diffExtra", { columns: report.extra.join(", ") })}</span>}
                            {report.missing.length === 0 && report.extra.length === 0 && <span className="text-xs text-muted-foreground">{translate("excel.smart.diffNone")}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                    <div>
                      <p className="mb-1 text-sm font-bold">{translate("excel.smart.columnsTitle")}</p>
                      <MergerColumnChipPicker
                        columns={smartUnionSchema.columns.map((column) => ({ id: column.key, name: column.name }))}
                        selected={selectedColumnKeys}
                        onChange={(next) => { setSelectedColumnKeys(next); clearResult(); }}
                        label={translate("excel.smart.columnsLabel")}
                        allLabel={translate("excel.smart.columnsAll")}
                        clearLabel={translate("excel.smart.columnsClear")}
                        emptyLabel={translate("excel.smart.noColumns")}
                        selectedLabel={translate("excel.smart.selected")}
                        unselectedLabel={translate("excel.smart.unselected")}
                        testId="excel-merger-column-chips"
                      />
                    </div>
                  </div>
                )}
                <div className="border-t border-border pt-3" data-testid="excel-summary-options">
                  <label className="inline-flex min-h-9 items-center gap-2 text-sm font-bold">
                    <input
                      type="checkbox"
                      data-testid="excel-summary-toggle"
                      checked={summaryEnabled}
                      onChange={(event) => { toggleSummary(event.target.checked); }}
                    />
                    {translate("excel.smart.summaryToggle")}
                  </label>
                  {summaryEnabled && (
                    <div className="mt-2 grid gap-3">
                      {summarySelectionIncomplete && (
                        <UtilityNotice kind="warning" data-testid="excel-summary-selection-notice">
                          {translate("excel.smart.summarySelectionRequired")}
                        </UtilityNotice>
                      )}
                      <div>
                        <p className="mb-1 text-sm font-bold">{translate("excel.smart.summaryGroup")}</p>
                        <MergerColumnChipPicker
                          columns={outputColumnNames.map((name) => ({ id: name, name }))}
                          selected={summaryGroupColumns}
                          onChange={(next) => { setSummaryGroupColumns((next === undefined ? outputColumnNames : next).slice(0, 2)); clearResult(); }}
                          label={translate("excel.smart.summaryGroup")}
                          allLabel={translate("excel.smart.columnsAll")}
                          clearLabel={translate("excel.smart.columnsClear")}
                          emptyLabel={translate("excel.smart.noColumns")}
                          selectedLabel={translate("excel.smart.selected")}
                          unselectedLabel={translate("excel.smart.unselected")}
                          testId="excel-summary-group-columns"
                        />
                      </div>
                      <div>
                        <p className="mb-1 text-sm font-bold">{translate("excel.smart.summaryValue")}</p>
                        <MergerColumnChipPicker
                          columns={outputColumnNames.map((name) => ({ id: name, name }))}
                          selected={summaryValueColumns}
                          onChange={(next) => { setSummaryValueColumns(next === undefined ? outputColumnNames : next); clearResult(); }}
                          label={translate("excel.smart.summaryValue")}
                          allLabel={translate("excel.smart.columnsAll")}
                          clearLabel={translate("excel.smart.columnsClear")}
                          emptyLabel={translate("excel.smart.noColumns")}
                          selectedLabel={translate("excel.smart.selected")}
                          unselectedLabel={translate("excel.smart.unselected")}
                          testId="excel-summary-value-columns"
                        />
                      </div>
                      <div>
                        <p className="mb-1 text-sm font-bold">{translate("excel.smart.summaryMetrics")}</p>
                        <div className="flex flex-wrap gap-x-5 gap-y-2">
                          <label className="inline-flex min-h-9 items-center gap-2 text-sm">
                            <input type="checkbox" checked={summaryMetrics.sum} onChange={(event) => { setSummaryMetrics((current) => ({ ...current, sum: event.target.checked })); clearResult(); }} />
                            {translate("excel.smart.sum")}
                          </label>
                          <label className="inline-flex min-h-9 items-center gap-2 text-sm">
                            <input type="checkbox" checked={summaryMetrics.average} onChange={(event) => { setSummaryMetrics((current) => ({ ...current, average: event.target.checked })); clearResult(); }} />
                            {translate("excel.smart.average")}
                          </label>
                          <label className="inline-flex min-h-9 items-center gap-2 text-sm">
                            <input type="checkbox" checked={summaryMetrics.count} onChange={(event) => { setSummaryMetrics((current) => ({ ...current, count: event.target.checked })); clearResult(); }} />
                            {translate("excel.smart.count")}
                          </label>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </UtilitySectionCard>

          <ExcelOutputSettingsSection
            t={t}
            mergeMode={mergeMode}
            sheetNameRule={sheetNameRule}
            setSheetNameRule={setSheetNameRule}
            xlsxFormulas={xlsxFormulas}
            setXlsxFormulas={setXlsxFormulas}
            xlsxFormatting={xlsxFormatting}
            setXlsxFormatting={setXlsxFormatting}
            xlsFormulas={xlsFormulas}
            xlsFormatting={xlsFormatting}
            changeXlsRetention={changeXlsRetention}
            precisionPreparing={precisionPreparing}
            loading={loading}
            csvEncoding={csvEncoding}
            setCsvEncoding={setCsvEncoding}
            clearResult={clearResult}
            trimEmptyEdges={trimEmptyEdges}
            setTrimEmptyEdges={setTrimEmptyEdges}
            sheetTrimRows={sheetTrimRows}
            setSheetTrimRows={setSheetTrimRows}
            sheetTrimColumns={sheetTrimColumns}
            setSheetTrimColumns={setSheetTrimColumns}
            sheetTrimThreshold={sheetTrimThreshold}
            setSheetTrimThreshold={setSheetTrimThreshold}
            skipHeaderRows={skipHeaderRows}
            setSkipHeaderRows={setSkipHeaderRows}
            outputName={outputName}
            setOutputName={setOutputName}
          />

          <ExcelOutputProtectSection
            t={t}
            protectOutput={protectOutput}
            setProtectOutput={setProtectOutput}
            setOutputPassword={setOutputPassword}
            setOutputPasswordConfirm={setOutputPasswordConfirm}
            clearResult={clearResult}
            outputPassword={outputPassword}
            outputPasswordConfirm={outputPasswordConfirm}
            showOutputPassword={showOutputPassword}
            setShowOutputPassword={setShowOutputPassword}
            outputPasswordMismatch={outputPasswordMismatch}
          />
        </div>

        <aside className="sticky top-24 max-[900px]:static" data-testid="excel-merge-summary">
          <Card className="gap-0 overflow-visible rounded-3xl border border-border p-4 shadow-md">
            <div className="flex items-center gap-2"><SlidersHorizontal className="text-green-700 dark:text-green-300" size={19} /><h2 className="font-heading text-lg font-medium">{t("excel.summary.title")}</h2></div>
            <dl className="mt-3 divide-y divide-border text-sm [&>div]:flex [&>div]:items-start [&>div]:justify-between [&>div]:gap-3 [&>div]:py-2 [&_dd]:text-right [&_dd]:font-bold [&_dt]:text-muted-foreground">
              <div><dt>{t("excel.summary.files")}</dt><dd>{t("excel.summary.count", { count: entries.length })}</dd></div>
              <div><dt>{t("excel.summary.sheets")}</dt><dd>{t("excel.summary.count", { count: selectedSheetCount })}</dd></div>
              <div><dt>{t("excel.summary.encryptedInputs")}</dt><dd>{t("excel.summary.count", { count: encryptedCount })}</dd></div>
              <div><dt>{t("excel.summary.mode")}</dt><dd>{mergeModeLabel}</dd></div>
              <div><dt>{translate("excel.smart.summaryFile")}</dt><dd>{translate(includeSourceFile ? "excel.smart.on" : "excel.smart.off")}</dd></div>
              <div><dt>{translate("excel.smart.summarySheet")}</dt><dd>{translate(includeSourceSheet ? "excel.smart.on" : "excel.smart.off")}</dd></div>
              <div><dt>{t("excel.summary.xlsxFormulas")}</dt><dd>{t(xlsxFormulas ? "excel.summary.enabled" : "excel.summary.disabled")}</dd></div>
              <div><dt>{t("excel.summary.xlsxFormatting")}</dt><dd>{t(xlsxFormatting ? "excel.summary.enabled" : "excel.summary.disabled")}</dd></div>
              <div><dt>{t("excel.summary.xlsFormulas")}</dt><dd>{t(xlsFormulas ? "excel.summary.enabled" : "excel.summary.disabled")}</dd></div>
              <div><dt>{t("excel.summary.xlsFormatting")}</dt><dd>{t(xlsFormatting ? "excel.summary.enabled" : "excel.summary.disabled")}</dd></div>
              <div><dt>{t("excel.summary.middleEmpty")}</dt><dd>{sheetTrimRows || sheetTrimColumns ? t("excel.summary.emptyEnabled", { axes: `${sheetTrimRows ? t("excel.summary.rows") : ""}${sheetTrimRows && sheetTrimColumns ? "·" : ""}${sheetTrimColumns ? t("excel.summary.columns") : ""}`, count: sheetTrimThreshold }) : t("excel.summary.disabled")}</dd></div>
              <div><dt>{t("excel.summary.format")}</dt><dd>{t(protectOutput ? "excel.summary.protected" : "excel.summary.unprotected")}</dd></div>
            </dl>
            <div className="mt-3"><PrimaryButton accent="green" disabled={!ready} loading={loading} onClick={() => void runMerge()}>
              {loading ? t("excel.summary.processing", { progress: operation.progress }) : t("excel.summary.merge")}
            </PrimaryButton></div>
            {loading && <Button className="mt-2 w-full rounded-xl" type="button" variant="secondary" onClick={() => mergeControllerRef.current?.abort()}>{t("excel.summary.cancel")}</Button>}
            {precisionPreparing && <Button className="mt-2 w-full rounded-xl" type="button" variant="secondary" onClick={() => precisionControllerRef.current?.abort()}>{t("excel.xlsPreserve.cancel")}</Button>}
            {!loading && inspecting && <p className="mt-2 text-center text-xs text-muted-foreground">{t("excel.summary.inspecting")}</p>}
            {!loading && inspectionFailed && <p className="mt-2 text-center text-xs font-bold text-destructive">{t("excel.summary.inspectionFailed")}</p>}
            {!loading && !result && missingInputPassword && <p className="mt-2 text-center text-xs font-bold text-destructive">{t("excel.summary.inputPassword")}</p>}
            {!loading && entries.length > 0 && selectedSheetCount === 0 && <p className="mt-2 text-center text-xs font-bold text-destructive">{t("excel.summary.selectSheet")}</p>}
            {!loading && !result && outputPasswordMissing && <p className="mt-2 text-center text-xs font-bold text-destructive">{t("excel.summary.outputPassword")}</p>}
          </Card>
          <OperationProgress
            accent="green"
            status={operation.status}
            progress={operation.progress}
            message={operation.message}
            logs={operation.logs}
            title={t("excel.progressTitle")}
          />
        </aside>
      </div>

      {error && <UtilityNotice className="mt-4" data-testid="excel-merge-error" kind="error" role="alert"><div className="flex flex-col"><strong>{t("excel.failed")}</strong><span>{error}</span></div></UtilityNotice>}

      {result && <ExcelResultSection result={result} preserveLegacyXls={preserveLegacyXls} sender={sender} t={t} />}
      {result && !preserveLegacyXls && <PostActionRetentionBar
        toolId="excel-merger"
        completedKey={result.url}
        outputFiles={[result.file]}
        omitReceivers={["excel-cleaner"]}
        icsReminder={{ toolPath: "/tools/excel-merger", defaultFrequency: "monthly" }}
        onSavePreset={saveMergerPreset}
        presetSaved={presetSaved}
      />}

      <details className="mt-4 rounded-2xl border border-border bg-card p-3" data-testid="excel-vba-snippet">
        <summary className="cursor-pointer text-sm font-bold">{translate("excel.smart.vbaTitle")}</summary>
        <div className="mt-2 grid gap-2">
          <p className="text-sm text-muted-foreground">{translate("excel.smart.vbaNoMacro")}</p>
          <p className="text-sm text-muted-foreground">{translate("excel.smart.vbaSecurityNotice")}</p>
          <div>
            <Button type="button" variant="outline" onClick={copyVbaSnippet}>{translate(vbaCopied ? "excel.smart.vbaCopied" : "excel.smart.vbaCopy")}</Button>
          </div>
          <pre className="overflow-x-auto rounded-xl border border-border bg-muted/40 p-3 text-xs" data-testid="excel-vba-snippet-code"><code>{VBA_SNIPPET}</code></pre>
        </div>
      </details>
      <ToolGuideWrapper slug="excel" />
      </div>
    </div></UtilityPage>
  );
}

function collectOutputColumnPreviewValues(
  entries: readonly ExcelFileEntry[],
  selectedSheetsByFile: readonly { id: string; names: string[] }[],
  outputColumnNames: readonly string[],
  sourceColumnCount: number,
  verticalStrategy: VerticalStrategy,
): Map<string, string[]> {
  const values = new Map<string, string[]>();
  outputColumnNames.forEach((name) => { if (!values.has(name)) values.set(name, []); });
  const dataColumnNames = outputColumnNames.slice(sourceColumnCount);
  selectedSheetsByFile.forEach((item) => {
    const entry = entries.find((candidate) => candidate.id === item.id);
    if (!entry) return;
    const headerRow = entry.headerRow || 1;
    item.names.forEach((sheetName) => {
      const preview = entry.sheetPreviews?.[sheetName];
      if (!preview) return;
      const headerLabels = (preview[headerRow - 1] ?? []).map((cell) => String(cell ?? "").trim());
      const headerColumns = verticalStrategy === "header" ? buildHeaderColumns(headerLabels) : undefined;
      for (let rowIndex = headerRow; rowIndex < preview.length; rowIndex += 1) {
        const row = preview[rowIndex] ?? [];
        dataColumnNames.forEach((name, index) => {
          const sourcePosition = verticalStrategy === "header"
            ? headerColumns?.find((column) => column.name === name)?.position
            : index;
          if (sourcePosition === undefined) return;
          values.get(name)?.push(String(row[sourcePosition] ?? "").trim());
        });
      }
    });
  });
  return values;
}

function pickDefaultSummaryGroup(
  outputColumnNames: readonly string[],
  sourceHeaders: readonly string[],
  previewValues: Map<string, string[]>,
): string | undefined {
  const sourceSet = new Set(sourceHeaders);
  const dataColumns = outputColumnNames.filter((name) => !sourceSet.has(name));
  for (const name of dataColumns) {
    const values = previewValues.get(name) ?? [];
    if (values.some((value) => value !== "" && !Number.isFinite(Number(value)))) return name;
  }
  return outputColumnNames[0];
}

function pickDefaultSummaryValue(
  outputColumnNames: readonly string[],
  sourceHeaders: readonly string[],
  groupName: string | undefined,
  previewValues: Map<string, string[]>,
): string | undefined {
  return pickDefaultSummaryValueColumn(outputColumnNames, sourceHeaders, groupName, previewValues);
}

function applyInspectionResult(entry: ExcelFileEntry, result: ExcelInspectionResult, preserveSelection = false): ExcelFileEntry {
  return {
    ...entry,
    inspection: result.error ? "error" : entry.degradedLegacy ? "degradedLegacy" : "ready",
    encrypted: result.encrypted,
    sheetNames: result.sheetNames,
    selectedSheetNames: preserveSelection && entry.sheetNames.length
      ? result.sheetNames.filter((name) => entry.selectedSheetNames.includes(name))
      : result.sheetNames,
    themePalette: result.themePalette,
    headerRow: result.suggestedHeaderRow ?? entry.headerRow ?? 1,
    sheetHeaderRows: result.sheetHeaderRows,
    sheetPreviews: result.sheetPreviews,
    error: result.error,
  };
}




function fileKey(file: File) {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

function getExtension(fileName: string) {
  return fileName.split(".").pop()?.toLowerCase() ?? "";
}

function getInitialXlsRetention(preserveRoute: boolean, search: string) {
  if (!preserveRoute) return { formulas: false, formatting: false };
  const parameters = new URLSearchParams(search);
  if (!parameters.has("formula") && !parameters.has("format")) return { formulas: true, formatting: true };
  return {
    formulas: parameters.get("formula") === "1",
    formatting: parameters.get("format") === "1",
  };
}



function resolveSelectedSheetNames(entry: ExcelFileEntry, mode: SheetSelectionMode, pattern: string) {
  if (mode === "all") return entry.sheetNames;
  if (mode === "custom") return entry.sheetNames.filter((name) => entry.selectedSheetNames.includes(name));
  return parseSheetPositions(pattern, entry.sheetNames.length).map((index) => entry.sheetNames[index]);
}


function createFileId() {
  fileIdSequence += 1;
  return `excel-file-${Date.now().toString(36)}-${fileIdSequence.toString(36)}`;
}

