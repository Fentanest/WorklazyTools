import { ToolIntro } from "../../components/ToolIntro";
import { ToolGuideLink } from "../../components/ToolGuideLink";
import { useMemoryHandoff } from "../../components/AppShell";
import { acceptsFile, fileAccepts } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { grantOneShotSafeTarget, setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import type { DeliveryResult, IntakeContext } from "../../app/memoryHandoff";
import { BlobWriter } from "@zip.js/zip.js";
import { AlertCircle, ArrowDown, ArrowUp, Download, FileSpreadsheet, GripVertical, LoaderCircle, Plus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { OperationProgress } from "../../components/OperationProgress";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { FileDropZone, PageHeader, SegmentedControl, ToggleRow, formatBytes } from "../../components/ui";
import { UtilityField, UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard, UtilitySelect, UtilityTextarea } from "../../components/UtilitySurface";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Switch } from "../../components/ui/switch";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { createUniqueSafeFileName, SafeFileNameRegistry, type SafeFileName } from "../../utils/fileNameSafety.ts";
import { writeZipArchive } from "../../utils/zipArchive.ts";
import { businessStatusColumnId, companyCompareColumnId, hasBusinessStatusColumn, hasCompanyCompareColumn } from "./derivedColumns.ts";
import { ExcelCleanerRuleFields } from "./ExcelCleanerRuleFields.tsx";
import { excelCleanerExtraCopy, formatExtraCount } from "./excelCleanerExtraCopy.ts";
import { inspectExcelCleanerFile, runExcelCleanerFile } from "./excelCleanerClient.ts";
import { validatePipelineColumnLineage } from "./model.ts";
import { buildPresetPipeline, type ExcelCleanerPresetId } from "./presets.ts";
import { deleteRecipe, readRecipes, saveRecipe, type RecipeStatus } from "./recipeStore.ts";
import { activeColumnsFor, columnsBeforeRule, defaultRule, type ColumnOption, type RuleFieldLabels } from "./ruleForm.ts";
import { createSampleOrderWorkbookFile } from "./sampleWorkbook.ts";
import { validateExcelCleanerPipeline } from "./schema.ts";
import { EXCEL_CLEANER_RULE_TYPES, type ExcelCleanerInspection, type ExcelCleanerOutput, type ExcelCleanerPipeline, type ExcelCleanerResult, type ExcelCleanerRule, type ExcelCleanerRuleType } from "./types.ts";

const ACCEPT = ".xlsx,.xlsm,.xls,.xlsb,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv";
const PRESET_IDS: ExcelCleanerPresetId[] = ["shop-orders", "client-directory", "report-table", "csv-safe", "kr-tax-accounting"];
type LooseT = (key: string, options?: Record<string, unknown>) => string;

interface FileItem {
  id: string;
  file: File;
  inspection?: ExcelCleanerInspection;
  inspecting: boolean;
  error?: string;
  selectedSheets: string[];
  headerRows: Record<string, number>;
}

interface RuleDraft { key: string; rule: ExcelCleanerRule; enabled: boolean; }
interface DownloadItem { fileId: string; fileName: SafeFileName; blob: Blob; url: string; kind: "xlsx" | "csv"; csvRiskCount: number; }
interface FailedItem { fileName: string; message: string; }

export function ExcelCleanerPage() {
  const { t: ht } = useTranslation("common");
  const intakeRoot = useRef<HTMLDivElement>(null);
  const intakeGeneration = useRef(0);
  const intakeMount = useRef(0);
  useEffect(() => { const mount = ++intakeMount.current; return () => { queueMicrotask(() => { if (mount === intakeMount.current) intakeGeneration.current++; }); }; }, []);
  const { t, i18n } = useTranslation(["features", "common"]);
  const translate = t as unknown as LooseT;
  const language = i18n.language.startsWith("en") ? "en" : "ko";
  const copy = excelCleanerExtraCopy(language);
  const extraText = (key: string, fallback: string) => {
    const bare = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
    const value = translate(key);
    return value === key || value === bare ? fallback : value;
  };
  const operation = useOperationProgress();
  const sender = useMemoryHandoff();
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const previewControllerRef = useRef<AbortController | undefined>(undefined);
  const previewGeneration = useRef(0);
  const dragRuleIndex = useRef<number | undefined>(undefined);
  const urls = useRef<Set<string>>(new Set());
  const lastInspections = useRef<WeakMap<File, ExcelCleanerInspection>>(new WeakMap());
  const [items, setItems] = useState<FileItem[]>([]);
  const handoffRollback = useRef<{ generation: number; signal: AbortSignal; items: FileItem[] } | null>(null);
  const [drafts, setDrafts] = useState<RuleDraft[]>([]);
  const [addType, setAddType] = useState<ExcelCleanerRuleType>("trim-whitespace");
  const [output, setOutput] = useState<"xlsx" | "csv" | "both">("xlsx");
  const [csvSafeMode, setCsvSafeMode] = useState(false);
  const [confirmFormulaDowngrade, setConfirmFormulaDowngrade] = useState(false);
  const [preview, setPreview] = useState<ExcelCleanerResult>();
  const [previewStale, setPreviewStale] = useState(false);
  const [previewError, setPreviewError] = useState<string>();
  const [previewView, setPreviewView] = useState<"result" | "compare">("result");
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [failures, setFailures] = useState<FailedItem[]>([]);
  const [zip, setZip] = useState<{ fileName: SafeFileName; url: string; size: number }>();
  const [importText, setImportText] = useState("");
  const [pipelineMessage, setPipelineMessage] = useState<string>();
  const [liveMessage, setLiveMessage] = useState<string>();
  const [recipeState, setRecipeState] = useState(() => readRecipes());
  const [recipeName, setRecipeName] = useState("");
  const [recipeMessage, setRecipeMessage] = useState<RecipeStatus | "saved" | "loaded" | "deleted">();
  useEffect(() => {
    const refresh = (event: StorageEvent) => { if (event.key === null || event.key === "worklazy:excel-cleaner-recipes") setRecipeState(readRecipes()); };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);

  useEffect(() => () => {
    controllerRef.current?.abort();
    previewControllerRef.current?.abort();
    urls.current.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const parsedPipeline = useMemo(() => parseDrafts(drafts), [drafts]);
  const firstReady = items.find((item) => item.inspection && !item.error && item.selectedSheets.length);
  const firstSelectedSheet = firstReady?.inspection?.sheets.find((sheet) => sheet.name === firstReady.selectedSheets[0]);
  const columns = (firstSelectedSheet?.headerRows.find((row) => row.row === (firstReady && firstReady.headerRows[firstReady.selectedSheets[0]] || 1))?.values ?? [])
    .map((name, index) => ({ id: `column:${index + 1}`, name }));
  const activeColumns = useMemo(() => {
    if (!parsedPipeline.pipeline) return columns;
    try {
      const ids = validatePipelineColumnLineage(columns, parsedPipeline.pipeline);
      return ids.map((id) => ({ id, name: columnLabel(id, columns, parsedPipeline.pipeline!) }));
    } catch {
      try {
        const computed = activeColumnsFor(columns, drafts);
        return Array.isArray(computed) ? computed : columns;
      } catch { return columns; }
    }
  }, [columns, drafts, parsedPipeline.pipeline]);
  const readyItems = items.filter((item) => item.inspection && !item.error && item.selectedSheets.length && !item.inspection.hardLimitExceeded);
  const busy = operation.status === "running";

  const replaceFiles = async (files: File[], context?: IntakeContext): Promise<File[]> => {
    const generation = ++intakeGeneration.current;
    const currentIntake = () => generation === intakeGeneration.current && !context?.signal.aborted;
    const current = new Map(items.map((item) => [item.file, item]));
    const next = files.map((file) => current.get(file) ?? { id: crypto.randomUUID(), file, inspecting: true, selectedSheets: [], headerRows: {} });
    handoffRollback.current = context ? { generation, signal: context.signal, items } : null;
    setItems(next);
    const ready: File[] = [];
    for (const item of next) {
      if (!currentIntake()) return [];
      if (item.inspection && !item.error && !item.inspection.hardLimitExceeded && item.selectedSheets.length) ready.push(item.file);
      else if (!item.error && await inspectItem(item, [1], currentIntake)) ready.push(item.file);
    }
    if (!currentIntake()) return [];
    handoffRollback.current = null;
    markPreviewStale();
    if (ready.length && handoff.notReceived && !context) handoff.dismiss();
    return ready;
  };

  const inspectItem = async (item: FileItem, headerRows = [1], currentIntake = () => true) => {
    setItems((current) => current.map((candidate) => candidate.id === item.id ? { ...candidate, inspecting: true } : candidate));
    try {
      const inspection = await inspectExcelCleanerFile(item.file, language, undefined, headerRows);
      if (!currentIntake()) return false;
      lastInspections.current.set(item.file, inspection);
      setItems((current) => current.map((candidate) => {
        if (candidate.id !== item.id) return candidate;
        const first = candidate.selectedSheets[0] ?? inspection.sheets[0]?.name;
        const selectedSheets = candidate.selectedSheets.filter((name) => inspection.sheets.some((sheet) => sheet.name === name));
        if (!selectedSheets.length && first) selectedSheets.push(first);
        const nextHeaders = { ...candidate.headerRows };
        inspection.sheets.forEach((sheet) => { nextHeaders[sheet.name] ??= 1; });
        return { ...candidate, inspection, inspecting: false, error: undefined, selectedSheets, headerRows: nextHeaders };
      }));
      return !!inspection.sheets.length && !inspection.hardLimitExceeded;
    } catch (error) {
      if (!currentIntake()) return false;
      setItems((current) => current.map((candidate) => candidate.id === item.id ? { ...candidate, inspecting: false, error: safeError(error, translate) } : candidate));
      return false;
    }
  };

  const updateSelection = (id: string, sheet: string, selected: boolean) => {
    setItems((current) => current.map((item) => item.id === id ? { ...item, selectedSheets: selected ? [...item.selectedSheets, sheet] : item.selectedSheets.filter((name) => name !== sheet) } : item));
    markPreviewStale();
  };
  const updateHeader = (id: string, sheet: string, value: number) => {
    setItems((current) => current.map((item) => item.id === id ? { ...item, headerRows: { ...item.headerRows, [sheet]: Math.max(1, value || 1) } } : item));
    markPreviewStale();
  };
  const refreshHeader = async (id: string, sheet: string) => {
    const item = items.find((candidate) => candidate.id === id);
    if (!item) return;
    await inspectItem(item, [1, item.headerRows[sheet] ?? 1]);
  };

  const fieldLabels = (): RuleFieldLabels => ({
    combined: t("features:excelCleaner.defaults.combined"),
    newColumn: t("features:excelCleaner.defaults.newColumn"),
    rowNumber: t("features:excelCleaner.defaults.rowNumber"),
    part: (number) => t("features:excelCleaner.defaults.part", { number }),
    statusColumn: copy.defaults.statusColumn,
    compareColumn: copy.defaults.compareColumn,
    koreanAmountColumn: copy.defaults.koreanAmountColumn,
  });

  const addRule = () => {
    try {
      const rule = defaultRule(addType, activeColumns, fieldLabels());
      setDrafts((current) => [...current, { key: rule.id, rule, enabled: true }]);
      markPreviewStale();
      setPipelineMessage(undefined);
      setLiveMessage(extraText("features:excelCleaner.pipeline.added", language === "en" ? "{{type}} rule added." : "{{type}} 규칙을 추가했습니다.").replace("{{type}}", extraText(`features:excelCleaner.rules.${addType}`, copy.rules[addType] ?? addType)));
    } catch {
      setPipelineMessage(t("features:excelCleaner.pipeline.columnsRequired"));
    }
  };
  const updateRule = (index: number, rule: ExcelCleanerRule) => {
    setDrafts((current) => current.map((draft, position) => position === index ? { ...draft, rule } : draft));
    markPreviewStale();
    setPipelineMessage(undefined);
  };
  const setRuleEnabled = (index: number, enabled: boolean) => {
    setDrafts((current) => current.map((draft, position) => position === index ? { ...draft, enabled } : draft));
    markPreviewStale();
    setLiveMessage(t(enabled ? "features:excelCleaner.pipeline.toggledOn" : "features:excelCleaner.pipeline.toggledOff", { number: index + 1 }));
  };
  const moveRule = (from: number, to: number) => {
    if (to < 0 || to >= drafts.length || from === to) return;
    setDrafts((current) => { const next = [...current]; const [rule] = next.splice(from, 1); next.splice(to, 0, rule); return next; });
    markPreviewStale();
  };
  const removeRule = (index: number) => { setDrafts((current) => current.filter((_draft, position) => position !== index)); markPreviewStale(); };

  const applyPreset = (preset: ExcelCleanerPresetId) => {
    if (!activeColumns.length) {
      setPipelineMessage(t("features:excelCleaner.pipeline.columnsRequired"));
      return;
    }
    try {
      const result = buildPresetPipeline(preset, activeColumns, language);
      setDrafts(result.pipeline.rules.map((rule) => ({ key: rule.id, rule, enabled: true })));
      if (result.output) setOutput(result.output);
      if (result.csvSafeMode !== undefined) setCsvSafeMode(result.csvSafeMode);
      const skipped = result.skippedRules ?? [];
      setPipelineMessage(skipped.length
        ? copy.presetSkippedRules.replace("{{rules}}", skipped.map((type) => extraText(`features:excelCleaner.rules.${type}`, copy.rules[type] ?? type)).join(", "))
        : undefined);
      markPreviewStale();
      setLiveMessage(extraText("features:excelCleaner.presets.applied", language === "en" ? "{{name}} preset applied. Recalculate the preview." : "{{name}} 프리셋을 적용했습니다. 미리보기를 다시 계산해 주세요.").replace("{{name}}", extraText(`features:excelCleaner.presets.${preset}`, copy.presets[preset] ?? preset)));
    } catch {
      setPipelineMessage(t("features:excelCleaner.pipeline.columnsRequired"));
    }
  };

  const loadSample = async () => {
    if (busy) return;
    setPipelineMessage(undefined);
    setLiveMessage(t("features:excelCleaner.sample.loading"));
    try {
      const file = await createSampleOrderWorkbookFile();
      const ready = await replaceFiles([file]);
      if (!ready.length) return;
      const inspection = lastInspections.current.get(file);
      const sheet = inspection?.sheets[0];
      if (!inspection || !sheet) return;
      const headerValues = sheet.headerRows.find((row) => row.row === 1)?.values ?? [];
      const sampleColumns: ColumnOption[] = headerValues.map((name, index) => ({ id: `column:${index + 1}`, name }));
      const preset = buildPresetPipeline("shop-orders", sampleColumns);
      setDrafts(preset.pipeline.rules.map((rule) => ({ key: rule.id, rule, enabled: true })));
      setOutput("xlsx");
      setCsvSafeMode(false);
      markPreviewStale();
      const controller = new AbortController();
      previewControllerRef.current = controller;
      const generation = previewGeneration.current;
      setPreviewError(undefined);
      const options = {
        selections: [{ sheetName: sheet.name, headerRow: 1 }],
        pipeline: preset.pipeline,
        output: "xlsx" as const,
        csvSafeMode: false,
        confirmFormulaDowngrade: false,
        previewRows: 20,
      };
      const result = await runExcelCleanerFile(file, options, language, "preview", controller.signal);
      if (generation !== previewGeneration.current) return;
      setPreview(result);
      setPreviewStale(false);
      setLiveMessage(t("features:excelCleaner.sample.loaded"));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setPreviewError(safeError(error, translate));
      setLiveMessage(t("features:excelCleaner.sample.failed"));
    }
  };

  const applyImport = () => {
    try {
      const pipeline = validateExcelCleanerPipeline(importText);
      setDrafts(pipeline.rules.map((rule) => ({ key: rule.id, rule, enabled: true })));
      setPipelineMessage(t("features:excelCleaner.pipeline.imported"));
      markPreviewStale();
    } catch {
      setPipelineMessage(t("features:excelCleaner.pipeline.invalid"));
    }
  };

  const runPreview = async () => {
    if (!firstReady || !parsedPipeline.pipeline) return;
    previewControllerRef.current?.abort();
    const controller = new AbortController();
    previewControllerRef.current = controller;
    const generation = ++previewGeneration.current;
    setPreviewError(undefined);
    try {
      const result = await runExcelCleanerFile(firstReady.file, optionsFor(firstReady, parsedPipeline.pipeline, output, csvSafeMode, confirmFormulaDowngrade), language, "preview", controller.signal);
      if (generation !== previewGeneration.current) return;
      setPreview(result);
      setPreviewStale(false);
    } catch (error) {
      if (generation !== previewGeneration.current || error instanceof DOMException && error.name === "AbortError") return;
      setPreviewError(safeError(error, translate));
    }
  };

  const cleanupResults = () => {
    downloads.forEach((item) => { URL.revokeObjectURL(item.url); urls.current.delete(item.url); });
    if (zip) { URL.revokeObjectURL(zip.url); urls.current.delete(zip.url); }
    setDownloads([]); setFailures([]); setZip(undefined);
  };

  const run = async () => {
    if (!parsedPipeline.pipeline || !readyItems.length || busy) return;
    cleanupResults();
    const controller = new AbortController();
    controllerRef.current = controller;
    const names = new SafeFileNameRegistry();
    const completed: DownloadItem[] = [];
    const failed: FailedItem[] = [];
    operation.start(t("features:excelCleaner.progress.starting", { count: readyItems.length }));
    for (let index = 0; index < readyItems.length; index += 1) {
      const item = readyItems[index];
      try {
        const result = await runExcelCleanerFile(item.file, optionsFor(item, parsedPipeline.pipeline, output, csvSafeMode, confirmFormulaDowngrade), language, "run", controller.signal, ({ progress, phase, ruleId }) => {
          const overall = Math.round(((index + progress / 100) / readyItems.length) * 94);
          operation.update(overall, progressText(phase, ruleId, index, readyItems.length, translate), ruleId ? `${item.id}:${ruleId}` : `${item.id}:${phase}`);
        });
        result.outputs.forEach((workerOutput) => completed.push(createDownload(item.id, workerOutput, names, urls)));
        setDownloads([...completed]);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") break;
        failed.push({ fileName: item.file.name, message: safeError(error, translate) });
        setFailures([...failed]);
      }
    }
    if (controller.signal.aborted) { operation.fail(t("features:excelCleaner.progress.canceled")); controllerRef.current = undefined; return; }
    if (completed.length >= 2) {
      try {
        operation.update(96, t("features:excelCleaner.progress.ZIPPING"), "zip");
        const writer = new BlobWriter("application/zip");
        await writeZipArchive(completed.map((item) => ({ fileName: item.fileName, blob: item.blob })), writer, controller.signal);
        const blob = await writer.getData();
        const fileName = createUniqueSafeFileName("worklazy-excel-cleaner-results.zip", names, "excel-cleaner-results.zip");
        const url = keepUrl(URL.createObjectURL(blob), urls);
        setZip({ fileName, url, size: blob.size });
      } catch (error) { failed.push({ fileName: t("features:excelCleaner.results.zip"), message: safeError(error, translate) }); setFailures([...failed]); }
    }
    operation.succeed(t("features:excelCleaner.progress.complete", { success: completed.length, failed: failed.length }));
    controllerRef.current = undefined;
  };

  useUnsavedWorkGuard("excel-cleaner", items.length > 0 || downloads.length > 0, { kind: "files", scopePath: "/tools/excel-cleaner", safePaths: ["/tools/excel-cleaner"] });
  const handoff = useHandoffReceiver("excel-cleaner", {
    kind: "inspection",
    invalidate: () => {
      const rollback = handoffRollback.current;
      if (!rollback?.signal.aborted) return;
      handoffRollback.current = null;
      if (rollback.generation !== intakeGeneration.current) return;
      intakeGeneration.current++;
      setItems(rollback.items);
    },
    receive: async (entry, context) => {
      const eligible = entry.files.filter(file => acceptsFile("excel-cleaner", file)).slice(0, 50);
      const accepted = await replaceFiles(eligible, context);
      if (context.signal.aborted) return { status: "cancelled", accepted: [], rejected: [] };
      if (accepted.length) setUnsavedWork("excel-cleaner", { hasWork: true, kind: "files", scopePath: "/tools/excel-cleaner", safePaths: ["/tools/excel-cleaner"] });
      return { status: accepted.length === entry.files.length ? "accepted" : accepted.length ? "partial" : "rejected", accepted, rejected: entry.files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "inspection" })) };
    },
  });
  const exported = parsedPipeline.pipeline ? JSON.stringify(parsedPipeline.pipeline, null, 2) : "";
  const csvRiskCount = downloads.reduce((sum, item) => sum + item.csvRiskCount, 0);
  const finalSample = preview?.stages.at(-1)?.sample ?? preview?.initialSample;
  const changed = changedCellSet(preview?.initialSample, finalSample);
  const cleanedList = downloads.map((item) => ({
    item,
    file: new File([item.blob], item.fileName, { type: item.blob.type || (item.kind === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv;charset=utf-8") }),
  }));
  const mergerFiles = cleanedList.filter(({ file }) => acceptsFile("excel-merger", file)).map(({ file }) => file);
  const mergerReady = mergerFiles.length > 0 && mergerFiles.length === cleanedList.length && mergerFiles.length <= fileAccepts["excel-merger"].max;
  const comparePair = (() => {
    if (cleanedList.length !== 1) return undefined;
    const candidate = cleanedList[0];
    const original = items.find((item) => item.id === candidate.item.fileId && item.inspection && !item.error);
    if (!original || !acceptsFile("excel-compare", original.file) || !acceptsFile("excel-compare", candidate.file)) return undefined;
    return { original: original.file, cleaned: candidate.file };
  })();
  const sendToMerger = () => {
    if (!mergerFiles.length) return;
    grantOneShotSafeTarget("excel-cleaner", "/tools/excel-merger");
    sender.send({ receiverId: "excel-merger", entryPath: "/tools/excel-merger", files: mergerFiles, origin: "generated", source: "excel-cleaner" });
  };
  const sendToCompare = () => {
    if (!comparePair) return;
    grantOneShotSafeTarget("excel-cleaner", "/tools/excel-compare");
    sender.send({ receiverId: "excel-compare", entryPath: "/tools/excel-compare", files: [comparePair.original, comparePair.cleaned], roles: ["before", "after"], origin: "generated", source: "excel-cleaner" });
  };
  const generatorDataFiles = cleanedList.map(({ file }) => file).filter((file) => acceptsFile("document-generator", file));
  const sendToDocumentGenerator = () => {
    if (!generatorDataFiles.length) return;
    grantOneShotSafeTarget("excel-cleaner", "/tools/document-generator");
    sender.send({ receiverId: "document-generator", entryPath: "/tools/document-generator", files: generatorDataFiles, roles: generatorDataFiles.map(() => "data" as const), origin: "generated", source: "excel-cleaner" });
  };

  return <UtilityPage toolId="excel-cleaner">
    <div className="contents" data-testid="excel-cleaner-page" ref={intakeRoot}>
      {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" role="status" className="mb-4 flex-col items-start gap-2" data-handoff-recovery>
        <p>{ht(handoff.recoveryFiles.length ? "handoff.partial" : "handoff.notReceived", { count: handoff.recoveryFiles.length })}</p>
        <ul className="max-w-full break-all">{handoff.recoveryFiles.map((file, index) => <li key={index}>{file.name}</li>)}</ul>
        <div className="flex flex-wrap gap-2">
          {!!handoff.recoveryFiles.length && <Button type="button" variant="outline" onClick={() => {
            for (const file of handoff.recoveryFiles) { const url = URL.createObjectURL(file); const a = document.createElement("a"); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
            setTimeout(() => handoff.dismiss(), 0);
          }}>{ht("handoff.downloadReceived")}</Button>}
          <Button type="button" variant="outline" disabled={busy} onClick={() => intakeRoot.current?.querySelector<HTMLInputElement>('input[type="file"]')?.click()}>{ht("handoff.selectAgain")}</Button>
          <Button type="button" variant="ghost" onClick={() => handoff.dismiss()}>{ht("handoff.close")}</Button>
        </div>
      </UtilityNotice>}

      <PageHeader intro={<ToolIntro toolId="excel-cleaner" guideSlug="excelCleaner" />} eyebrow="EXCEL CLEANER" title={t("features:excelCleaner.title")} description={t("features:excelCleaner.description")} />

      <UtilitySectionCard step={1} title={t("features:excelCleaner.files.title")} description={t("features:excelCleaner.files.description")}>
        <FileDropZone hint={t("features:excelCleaner.files.hint")} accept={ACCEPT} multiple files={items.map((item) => item.file)} onFiles={async files => { await replaceFiles(files); }} accent="green" disabled={busy} />
        <div className="mt-3 flex flex-col items-stretch gap-2.5 rounded-2xl border border-dashed border-border bg-muted/30 p-3 sm:flex-row sm:items-center sm:gap-3" data-testid="excel-cleaner-sample-section">
          <Button type="button" variant="secondary" className="h-auto min-h-11 max-w-full shrink-0 whitespace-normal rounded-xl py-2 text-left font-bold" data-testid="excel-cleaner-sample" disabled={busy} onClick={() => void loadSample()}><Sparkles size={17} />{t("features:excelCleaner.sample.button")}</Button>
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t("features:excelCleaner.sample.description")}</p>
        </div>
        <div className="mt-3 grid gap-2.5" data-testid="excel-cleaner-files">
          {items.map((item, index) => <Card as="article" className="gap-0 overflow-visible rounded-2xl border border-border p-3 shadow-sm" key={item.id} data-testid="excel-cleaner-file" data-inspecting={item.inspecting || undefined}>
            <header className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5"><FileSpreadsheet className="text-primary dark:text-primary" size={18} /><span className="min-w-0"><strong className="block overflow-hidden text-ellipsis whitespace-nowrap text-sm">{item.file.name}</strong><small className="mt-0.5 block text-xs text-muted-foreground">{formatBytes(item.file.size)}{item.inspection ? ` · ${item.inspection.format.toUpperCase()}` : ""}</small></span><Button type="button" variant="ghost" size="icon-sm" className="rounded-lg text-destructive hover:bg-destructive/10 hover:text-destructive" data-testid="excel-cleaner-remove" aria-label={t("common:files.remove", { name: item.file.name })} onClick={() => void replaceFiles(items.filter((_candidate, position) => position !== index).map((candidate) => candidate.file))}><X size={16} /></Button></header>
            {item.inspecting && <p className="mt-2 text-sm text-muted-foreground">{t("features:excelCleaner.files.inspecting")} <ToolGuideLink /></p>}
            {item.error && <UtilityNotice className="mt-2" kind="error" role="alert"><span>{item.error}</span></UtilityNotice>}
            {item.inspection?.softLimitExceeded && !item.inspection.hardLimitExceeded && <UtilityNotice className="mt-2"><span>{t("features:excelCleaner.files.large", { count: item.inspection.cellCount.toLocaleString() })}</span></UtilityNotice>}
            {item.inspection?.hardLimitExceeded && <UtilityNotice className="mt-2" kind="error" role="alert"><span>{t("features:excelCleaner.files.tooLarge", { count: item.inspection.cellCount.toLocaleString() })}</span></UtilityNotice>}
            {item.inspection && <div className="mt-3 grid gap-2" data-testid="excel-cleaner-sheets">{item.inspection.sheets.map((sheet) => { const selected = item.selectedSheets.includes(sheet.name); return <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-border bg-muted/50 p-2.5 max-[620px]:grid-cols-1" key={sheet.name}><label className="flex min-w-0 items-center gap-2 text-sm"><input className="size-4 [accent-color:var(--primary)]" type="checkbox" checked={selected} onChange={(event) => updateSelection(item.id, sheet.name, event.target.checked)} /><span className="min-w-0"><strong className="block overflow-hidden text-ellipsis whitespace-nowrap">{sheet.name}</strong><small className="text-xs text-muted-foreground">{sheet.rowCount.toLocaleString()} × {sheet.columnCount.toLocaleString()}</small></span></label>{selected && <UtilityField className="grid grid-cols-[auto_72px] items-center gap-2"><span>{t("features:excelCleaner.files.headerRow")}</span><UtilityInput className="h-8 rounded-lg px-2" type="number" min={1} max={Math.max(1, sheet.rowCount)} value={item.headerRows[sheet.name] ?? 1} onChange={(event) => updateHeader(item.id, sheet.name, Number(event.target.value))} onBlur={() => void refreshHeader(item.id, sheet.name)} /></UtilityField>}</div>; })}</div>}
            {item.inspection && <p className="mt-2 text-xs text-muted-foreground">{t("features:excelCleaner.files.unselectedOmitted")}</p>}
          </Card>)}
        </div>
      </UtilitySectionCard>

      <UtilitySectionCard step={2} title={t("features:excelCleaner.pipeline.title")} description={t("features:excelCleaner.pipeline.description")}>
        <div className="mb-3 grid gap-2 rounded-2xl border border-border bg-muted/30 p-3" data-testid="excel-cleaner-presets">
          <div>
            <h3 className="text-sm font-bold">{t("features:excelCleaner.presets.title")}</h3>
            <p className="text-sm text-muted-foreground">{t("features:excelCleaner.presets.description")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {PRESET_IDS.map((preset) => <Button key={preset} type="button" variant="outline" className="h-auto min-h-10 max-w-full shrink whitespace-normal rounded-xl py-2 text-left" data-testid={`excel-cleaner-preset-${preset}`} disabled={busy} onClick={() => applyPreset(preset)}>{extraText(`features:excelCleaner.presets.${preset}`, copy.presets[preset] ?? preset)}</Button>)}
          </div>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 max-[620px]:grid-cols-1" data-testid="excel-cleaner-add-rule"><UtilityField><span>{t("features:excelCleaner.pipeline.ruleType")}</span><UtilitySelect value={addType} onChange={(event) => setAddType(event.target.value as ExcelCleanerRuleType)}>{EXCEL_CLEANER_RULE_TYPES.map((type) => <option value={type} key={type}>{extraText(`features:excelCleaner.rules.${type}`, copy.rules[type] ?? type)}</option>)}</UtilitySelect></UtilityField><Button type="button" variant="secondary" className="h-10 rounded-xl font-bold" onClick={addRule}><Plus size={16} />{t("features:excelCleaner.pipeline.add")}</Button></div>
        {liveMessage && <UtilityNotice className="mt-3" kind="success" role="status" announce="polite" data-testid="excel-cleaner-live"><span>{liveMessage}</span></UtilityNotice>}
        <div className="mt-3 grid gap-2.5" data-testid="excel-cleaner-rules" aria-label={t("features:excelCleaner.pipeline.orderLabel")}>
          {drafts.map((draft, index) => {
            const computedColumns = columnsBeforeRule(columns, drafts, index);
            const ruleColumns = Array.isArray(computedColumns) ? computedColumns : columns;
            return <Card as="article" key={draft.key} className={`gap-0 overflow-visible rounded-2xl border border-border p-3 shadow-sm ${draft.enabled ? "" : "opacity-60"}`} data-testid="excel-cleaner-rule" data-rule-type={draft.rule.type} data-rule-enabled={draft.enabled ? "true" : "false"} draggable onDragStart={() => { dragRuleIndex.current = index; }} onDragOver={(event) => event.preventDefault()} onDrop={() => { if (dragRuleIndex.current !== undefined) moveRule(dragRuleIndex.current, index); dragRuleIndex.current = undefined; }}>
              <header className="mb-2 flex flex-wrap items-center gap-1.5">
                <GripVertical className="shrink-0 text-muted-foreground" size={17} />
                <strong className="text-sm">{t("features:excelCleaner.pipeline.rule", { number: index + 1 })}</strong>
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground">{extraText(`features:excelCleaner.rules.${draft.rule.type}`, copy.rules[draft.rule.type] ?? draft.rule.type)}</span>
                <Switch className="mx-1" aria-label={t("features:excelCleaner.pipeline.toggle", { number: index + 1 })} checked={draft.enabled} onCheckedChange={(next) => setRuleEnabled(index, next)} data-testid="excel-cleaner-rule-toggle" render={<button type="button" />} />
                <Button variant="ghost" size="icon-sm" className="size-9" type="button" onClick={() => moveRule(index, index - 1)} disabled={index === 0} aria-label={t("features:excelCleaner.pipeline.moveUp")}><ArrowUp size={15} /></Button>
                <Button variant="ghost" size="icon-sm" className="size-9" type="button" onClick={() => moveRule(index, index + 1)} disabled={index === drafts.length - 1} aria-label={t("features:excelCleaner.pipeline.moveDown")}><ArrowDown size={15} /></Button>
                <Button variant="ghost" size="icon-sm" className="size-9 text-destructive hover:bg-destructive/10 hover:text-destructive" type="button" onClick={() => removeRule(index)} aria-label={t("features:excelCleaner.pipeline.remove")}><Trash2 size={15} /></Button>
              </header>
              <div aria-label={t("features:excelCleaner.pipeline.settings", { number: index + 1 })}>
                <ExcelCleanerRuleFields rule={draft.rule} columns={ruleColumns} disabled={!draft.enabled} onChange={(rule) => updateRule(index, rule)} />
              </div>
              {parsedPipeline.errors[index] && <p className="mt-1.5 text-sm font-bold text-destructive">{t("features:excelCleaner.pipeline.invalidRule")}</p>}
            </Card>;
          })}
          {!drafts.length && <p className="rounded-xl border border-dashed border-border p-4 text-center text-sm text-muted-foreground">{t("features:excelCleaner.pipeline.empty")}</p>}
        </div>
        <div className="mt-3 grid gap-3 rounded-2xl border border-border p-3" data-testid="excel-cleaner-recipes">
          <h3 className="text-sm font-bold">{t("features:excelCleaner.recipes.title")}</h3>
          <p className="text-sm text-muted-foreground">{t("features:excelCleaner.recipes.description")}</p>
          <div className="flex flex-wrap items-end gap-2">
            <UtilityField className="min-w-0 flex-1"><span>{t("features:excelCleaner.recipes.name")}</span><UtilityInput data-testid="recipe-name" value={recipeName} onChange={event => setRecipeName(event.target.value)} /></UtilityField>
            <Button type="button" variant="outline" disabled={busy || !parsedPipeline.pipeline} data-testid="recipe-save" onClick={() => {
              const saved = saveRecipe(recipeName, parsedPipeline.pipeline);
              if (saved.status === "ok") { setRecipeState(saved); setRecipeName(""); }
              setRecipeMessage(saved.status === "ok" ? "saved" : saved.status);
            }}>{t("features:excelCleaner.recipes.save")}</Button>
          </div>
          {recipeState.recipes.length ? <ul className="grid gap-2">{recipeState.recipes.map((recipe, index) => <li key={`${recipe.savedAt}:${index}`} className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl bg-muted/40 p-2" data-testid="recipe-item">
            <span className="min-w-0 flex-1 break-all text-sm font-bold">{recipe.name}</span>
            <Button type="button" variant="secondary" disabled={busy} data-testid="recipe-load" onClick={() => {
              try {
                const pipeline = validateExcelCleanerPipeline(recipe.pipeline);
                setDrafts(pipeline.rules.map(rule => ({ key: rule.id, rule, enabled: true })));
                markPreviewStale(); setPipelineMessage(undefined); setRecipeMessage("loaded");
              } catch { setRecipeMessage("invalid"); }
            }}>{t("features:excelCleaner.recipes.load")}</Button>
            <Button type="button" variant="ghost" disabled={busy} data-testid="recipe-delete" aria-label={t("features:excelCleaner.recipes.deleteNamed", { name: recipe.name })} onClick={() => {
              const deleted = deleteRecipe(recipe);
              if (deleted.status === "ok") setRecipeState(deleted);
              setRecipeMessage(deleted.status === "ok" ? "deleted" : deleted.status);
            }}>{t("features:excelCleaner.recipes.delete")}</Button>
          </li>)}</ul> : <p className="text-sm text-muted-foreground">{t("features:excelCleaner.recipes.empty")}</p>}
          {(recipeMessage || recipeState.status !== "ok") && <p role="status" className="text-sm" data-testid="recipe-message">{t(`features:excelCleaner.recipes.messages.${recipeMessage ?? recipeState.status}` as never)}</p>}
        </div>
        <details className="mt-3 rounded-2xl border border-border bg-muted/40 p-3" data-testid="excel-cleaner-json"><summary className="cursor-pointer text-sm font-bold">{t("features:excelCleaner.pipeline.json")}</summary><div className="mt-3 grid grid-cols-2 gap-3 max-[720px]:grid-cols-1"><UtilityField><span>{t("features:excelCleaner.pipeline.export")}</span><UtilityTextarea className="min-h-44 rounded-xl font-mono text-xs" readOnly value={exported} /></UtilityField><UtilityField><span>{t("features:excelCleaner.pipeline.import")}</span><UtilityTextarea className="min-h-44 rounded-xl font-mono text-xs" value={importText} onChange={(event) => setImportText(event.target.value)} /><Button className="mt-1 self-start rounded-xl" variant="secondary" type="button" onClick={applyImport}>{t("features:excelCleaner.pipeline.apply")}</Button></UtilityField></div></details>
        {(pipelineMessage || parsedPipeline.rootError) && <p className="mt-2 text-sm font-bold text-destructive" role="alert">{pipelineMessage ?? t("features:excelCleaner.pipeline.invalid")}</p>}
      </UtilitySectionCard>

      <UtilitySectionCard step={3} title={t("features:excelCleaner.output.title")} description={t("features:excelCleaner.output.description")}>
        <SegmentedControl label={t("features:excelCleaner.output.title")} value={output} options={(["xlsx", "csv", "both"] as const).map((value) => ({ value, label: t(`features:excelCleaner.output.${value}` as never) }))} onChange={setOutput} />
        <div className="mt-2 divide-y divide-border [&_[data-ui-component=toggle-row]]:min-h-[45px]">
          {(output === "csv" || output === "both") && <ToggleRow checked={csvSafeMode} onChange={setCsvSafeMode} label={t("features:excelCleaner.output.csvSafeMode")} description={t("features:excelCleaner.output.csvSafeModeDescription")} />}
          <ToggleRow checked={confirmFormulaDowngrade} onChange={setConfirmFormulaDowngrade} label={t("features:excelCleaner.output.formulaConfirmation")} description={t("features:excelCleaner.output.formulaConfirmationDescription")} />
        </div>
        <UtilityNotice className="mt-3"><span>{t("features:excelCleaner.output.formulaNote")}</span></UtilityNotice>
      </UtilitySectionCard>

      <Card className="mt-4 flex-row items-center justify-end gap-2 overflow-visible rounded-3xl border border-border p-4 shadow-md min-[821px]:sticky min-[821px]:bottom-3 min-[821px]:z-20 min-[821px]:bg-card/95 min-[821px]:backdrop-blur-md max-[620px]:grid max-[620px]:grid-cols-2 [&>*]:min-h-10" data-sticky-action-bar="true" data-testid="excel-cleaner-actions"><Button type="button" variant="secondary" className="rounded-xl font-bold" onClick={() => void runPreview()} disabled={!firstReady || !parsedPipeline.pipeline || busy}><RefreshCw size={17} />{t("features:excelCleaner.actions.preview")}</Button><Button type="button" size="lg" data-ui-component="primary-button" className="h-12 rounded-2xl bg-primary text-[15px] font-bold text-white shadow-md shadow-primary/20 hover:bg-primary/90 focus-visible:border-primary focus-visible:ring-primary/30" onClick={() => void run()} disabled={!readyItems.length || !parsedPipeline.pipeline || busy} aria-busy={busy}>{busy && <LoaderCircle className="animate-spin" size={19} aria-hidden="true" />}<FileSpreadsheet size={18} />{t("features:excelCleaner.actions.run", { count: readyItems.length })}</Button></Card>
      {busy && <div className="mt-2 flex justify-end"><Button className="rounded-xl" variant="destructive" type="button" data-testid="excel-cleaner-cancel" onClick={() => controllerRef.current?.abort()}><X size={16} />{t("features:excelCleaner.actions.cancel")}</Button></div>}
      <OperationProgress {...operation} accent="green" title={t("features:excelCleaner.progress.title")} />

      {(preview || previewError) && <Card as="section" className="mt-4 gap-0 rounded-3xl border border-border p-4 shadow-sm" data-testid="excel-cleaner-preview">
        <div>
          <p className="text-xs font-extrabold tracking-[.08em] text-primary uppercase dark:text-primary">PREVIEW</p>
          <h2 className="mt-1 font-heading text-xl font-medium">{t("features:excelCleaner.preview.title")}{previewStale && <span className="ml-2 rounded-full bg-amber-500/10 px-2 py-1 align-middle text-xs font-bold text-amber-800 dark:text-amber-300" data-testid="excel-cleaner-preview-stale">{t("features:excelCleaner.preview.stale")}</span>}</h2>
          {previewError && <p className="mt-2 text-sm text-muted-foreground">{previewError}</p>}
        </div>
        {preview && <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="excel-cleaner-preview-summary">
          <div className="rounded-xl border border-border bg-muted/30 p-2.5"><dt className="text-xs font-bold text-muted-foreground">{t("features:excelCleaner.preview.rows")}</dt><dd className="mt-0.5 text-base font-bold">{preview.summary.inputRows.toLocaleString()} → {preview.summary.outputRows.toLocaleString()}</dd></div>
          <div className="rounded-xl border border-border bg-muted/30 p-2.5"><dt className="text-xs font-bold text-muted-foreground">{t("features:excelCleaner.preview.changed")}</dt><dd className="mt-0.5 text-base font-bold">{preview.summary.changedCells.toLocaleString()}</dd></div>
          <div className="rounded-xl border border-border bg-muted/30 p-2.5"><dt className="text-xs font-bold text-muted-foreground">{t("features:excelCleaner.preview.deletedRows")}</dt><dd className="mt-0.5 text-base font-bold">{preview.summary.deletedRows.toLocaleString()}</dd></div>
          <div className="rounded-xl border border-border bg-muted/30 p-2.5"><dt className="text-xs font-bold text-muted-foreground">{t("features:excelCleaner.preview.duplicates")}</dt><dd className="mt-0.5 text-base font-bold">{preview.summary.duplicates.toLocaleString()}</dd></div>
          <div className="rounded-xl border border-border bg-muted/30 p-2.5"><dt className="text-xs font-bold text-muted-foreground">{extraText("features:excelCleaner.preview.recoveredZeros", copy.summary.recoveredZeros)}</dt><dd className="mt-0.5 text-base font-bold" data-testid="excel-cleaner-recovered-zeros">{preview.summary.recoveredZeros.toLocaleString()}</dd></div>
        </dl>}
        {preview && (finalSample?.length || preview.initialSample?.length) && <>
          <div className="mt-3 max-w-sm">
            <SegmentedControl label={t("features:excelCleaner.preview.viewLabel")} value={previewView} options={[{ value: "result", label: t("features:excelCleaner.preview.resultView") }, { value: "compare", label: t("features:excelCleaner.preview.compareView") }]} onChange={setPreviewView} />
          </div>
          {previewView === "result" && finalSample?.length ? <div className="mt-3" data-testid="excel-cleaner-preview-result"><SampleTable rows={finalSample} changed={changed} /></div> : null}
          {previewView === "compare" && <div className="mt-3 grid gap-3 lg:grid-cols-2" data-testid="excel-cleaner-preview-compare">
            <div><p className="mb-1.5 text-sm font-bold">{t("features:excelCleaner.preview.before")}</p>{preview.initialSample?.length ? <SampleTable rows={preview.initialSample} /> : <p className="text-sm text-muted-foreground">{t("features:excelCleaner.preview.unavailable")}</p>}</div>
            <div><p className="mb-1.5 text-sm font-bold">{t("features:excelCleaner.preview.after")}</p>{finalSample?.length ? <SampleTable rows={finalSample} changed={changed} /> : <p className="text-sm text-muted-foreground">{t("features:excelCleaner.preview.unavailable")}</p>}</div>
          </div>}
        </>}
      </Card>}

      {Boolean(downloads.length || failures.length) && <Card as="section" className="mt-4 gap-0 overflow-visible rounded-3xl border border-border p-4 shadow-sm" data-testid="excel-cleaner-results"><div><p className="text-xs font-extrabold tracking-[.08em] text-primary uppercase dark:text-primary">RESULTS</p><h2 className="mt-1 font-heading text-xl font-medium">{t("features:excelCleaner.results.title")}</h2><p className="mt-2 text-sm text-muted-foreground">{t("features:excelCleaner.results.description", { success: downloads.length, failed: failures.length })}</p></div>
        {csvRiskCount > 0 && !csvSafeMode && <UtilityNotice className="mt-3" data-testid="csv-risk-warning"><span>{t("features:excelCleaner.results.csvRisk", { count: csvRiskCount })}</span></UtilityNotice>}
        <div className="mt-3 grid grid-cols-2 gap-2 max-[620px]:grid-cols-1">{downloads.map((item) => <Button render={<a href={item.url} download={item.fileName} data-testid="excel-cleaner-download" />} variant="secondary" className="h-auto min-h-12 justify-start rounded-xl px-3 py-2 text-left" key={`${item.fileId}-${item.fileName}`}><Download size={18} /><span className="min-w-0"><strong className="block">{item.kind.toUpperCase()}</strong><small className="block overflow-hidden text-ellipsis text-xs text-muted-foreground">{item.fileName} · {formatBytes(item.blob.size)}</small></span></Button>)}{zip && <Button render={<a href={zip.url} download={zip.fileName} data-testid="excel-cleaner-download" />} variant="secondary" className="h-auto min-h-12 justify-start rounded-xl px-3 py-2 text-left"><Download size={18} /><span className="min-w-0"><strong className="block">{t("features:excelCleaner.results.zip")}</strong><small className="block overflow-hidden text-ellipsis text-xs text-muted-foreground">{zip.fileName} · {formatBytes(zip.size)}</small></span></Button>}</div>
        {!!downloads.length && <div className="mt-4 grid gap-2 rounded-2xl border border-border p-3" data-testid="excel-cleaner-handoff">
          <h3 className="text-sm font-bold">{t("features:excelCleaner.results.handoffTitle")}</h3>
          <div className="flex flex-wrap gap-2">
            {mergerReady && <Button type="button" variant="outline" className="min-h-10 rounded-xl" data-testid="excel-cleaner-send-merger" disabled={busy} onClick={sendToMerger}>{t("features:excelCleaner.results.sendMerger", { count: mergerFiles.length })}</Button>}
            {comparePair && <Button type="button" variant="outline" className="min-h-10 rounded-xl" data-testid="excel-cleaner-send-compare" disabled={busy} onClick={sendToCompare}>{t("features:excelCleaner.results.sendCompare")}</Button>}
            {!!generatorDataFiles.length && <Button type="button" variant="outline" className="min-h-10 rounded-xl" data-testid="excel-cleaner-send-document-generator" disabled={busy} onClick={sendToDocumentGenerator}>{formatExtraCount(extraText("features:excelCleaner.results.sendDocumentGenerator", copy.results.sendDocumentGenerator), generatorDataFiles.length)}</Button>}
          </div>
          <p className="text-sm text-muted-foreground">{extraText("features:excelCleaner.results.handoffDescription", copy.results.handoffDescription)}</p>
          {sender.reason && <p role="alert" className="text-sm font-bold text-destructive">{t("features:excelCleaner.results.handoffFailed")}</p>}
        </div>}
        {failures.map((item) => <UtilityNotice className="mt-2" kind="error" role="alert" key={`${item.fileName}-${item.message}`}><span className="flex flex-col"><strong>{item.fileName}</strong>{item.message}</span></UtilityNotice>)}
        {downloads.length > 0 && <PostActionRetentionBar
          toolId="excel-cleaner"
          completedKey={downloads.map((item) => item.url).join("|")}
          outputFiles={comparePair ? [comparePair.original, comparePair.cleaned] : cleanedList.map((item) => item.file)}
          outputRoles={comparePair ? ["before", "after"] : undefined}
          omitReceivers={["excel-compare", "excel-merger", "document-generator"]}
          icsReminder={{ toolPath: "/tools/excel-cleaner", defaultFrequency: "monthly" }}
        />}
      </Card>}

      <ToolGuideWrapper slug="excelCleaner" />
    </div>
  </UtilityPage>;

  function markPreviewStale() { previewControllerRef.current?.abort(); previewGeneration.current += 1; if (preview) setPreviewStale(true); }
}

function SampleTable({ rows, changed }: { rows: string[][]; changed?: Set<string> }) {
  return <div className="overflow-x-auto rounded-xl border border-border">
    <table className="w-full min-w-max border-collapse text-sm [&_td]:border-t [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_td]:whitespace-nowrap [&_th]:bg-muted [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:whitespace-nowrap">
      <tbody>
        {rows.map((row, rowIndex) => <tr key={rowIndex}>
          {row.map((value, columnIndex) => {
            const isChanged = changed?.has(`${rowIndex}:${columnIndex}`) ?? false;
            const className = isChanged ? "bg-amber-200/60 font-bold dark:bg-amber-500/20" : undefined;
            return rowIndex === 0
              ? <th key={columnIndex} className={className} data-changed={isChanged ? "true" : undefined}>{value}</th>
              : <td key={columnIndex} className={className} data-changed={isChanged ? "true" : undefined}>{value}</td>;
          })}
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function changedCellSet(initial: string[][] | undefined, final: string[][] | undefined) {
  const result = new Set<string>();
  if (!initial || !final) return result;
  const initialBySource = new Map<string, string[]>();
  initial.forEach((row, index) => { if (index > 0 && row[0] !== undefined) initialBySource.set(row[0], row); });
  final.forEach((row, rowIndex) => {
    const initialRow = rowIndex === 0 ? initial[0] : (initialBySource.get(row[0]) ?? initial[rowIndex]);
    if (!initialRow) { row.forEach((_value, columnIndex) => result.add(`${rowIndex}:${columnIndex}`)); return; }
    const width = Math.max(row.length, initialRow.length);
    for (let columnIndex = 0; columnIndex < width; columnIndex += 1) {
      if ((row[columnIndex] ?? "") !== (initialRow[columnIndex] ?? "")) result.add(`${rowIndex}:${columnIndex}`);
    }
  });
  return result;
}

function parseDrafts(drafts: RuleDraft[]) {
  const errors: Record<number, true> = {};
  const rules: unknown[] = [];
  const draftIndexes: number[] = [];
  drafts.forEach((draft, index) => {
    if (!draft.enabled) return;
    rules.push(draft.rule);
    draftIndexes.push(index);
  });
  try {
    return { errors, rootError: false as const, pipeline: validateExcelCleanerPipeline({ version: 1, rules }) };
  } catch (error) {
    const path = error && typeof error === "object" && "path" in error ? String(error.path) : "";
    const match = path.match(/\$\.rules\[(\d+)\]/u);
    if (match) {
      const index = Number(match[1]);
      if (draftIndexes[index] !== undefined) errors[draftIndexes[index]] = true;
    }
    return { errors, rootError: true as const, pipeline: undefined };
  }
}

function optionsFor(item: FileItem, pipeline: ExcelCleanerPipeline, output: "xlsx" | "csv" | "both", csvSafeMode: boolean, confirmFormulaDowngrade: boolean) {
  return { selections: item.selectedSheets.map((sheetName) => ({ sheetName, headerRow: item.headerRows[sheetName] ?? 1 })), pipeline, output, csvSafeMode, confirmFormulaDowngrade, previewRows: 20 };
}
function createDownload(fileId: string, output: ExcelCleanerOutput, names: SafeFileNameRegistry, urls: { current: Set<string> }): DownloadItem {
  const fileName = createUniqueSafeFileName(output.suggestedName, names, output.kind === "xlsx" ? "cleaned.xlsx" : "cleaned.csv");
  const blob = new Blob([output.buffer], { type: output.kind === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv;charset=utf-8" });
  output.buffer = new ArrayBuffer(0);
  return { fileId, fileName, blob, url: keepUrl(URL.createObjectURL(blob), urls), kind: output.kind, csvRiskCount: output.csvRiskCount ?? 0 };
}
function keepUrl(url: string, ref: { current: Set<string> }) { ref.current.add(url); return url; }
function safeError(error: unknown, t: LooseT) {
  const typed = error as { code?: string; details?: string[]; ruleId?: string } | undefined;
  const code = typed?.code ?? "PROCESSING_FAILED";
  const base = t(`features:excelCleaner.error.${code}`, { defaultValue: t("features:excelCleaner.error.PROCESSING_FAILED") });
  const detail = code === "FORMULA_CACHE_MISSING" && typed?.details?.length ? ` ${t("features:excelCleaner.error.cells", { cells: typed.details.slice(0, 20).join(", "), count: typed.details.length })}` : "";
  const rule = typed?.ruleId ? ` ${t("features:excelCleaner.error.rule", { id: typed.ruleId })}` : "";
  return `${base}${detail}${rule}`;
}
function progressText(phase: string | undefined, ruleId: string | undefined, index: number, total: number, t: LooseT) { return t(`features:excelCleaner.progress.${phase ?? "PROCESSING"}`, { defaultValue: t("features:excelCleaner.progress.PROCESSING"), current: index + 1, total, rule: ruleId ?? "" }); }
function columnLabel(id: string, initial: Array<{ id: string; name: string }>, pipeline: ExcelCleanerPipeline) {
  const source = initial.find((column) => column.id === id);
  if (source) {
    let name = source.name;
    pipeline.rules.forEach((rule) => { if (rule.type === "rename-column" && rule.columnId === id) name = rule.newName; });
    return name;
  }
  for (const rule of pipeline.rules) {
    if ((rule.type === "combine-columns" || rule.type === "add-constant-column" || rule.type === "add-row-number-column" || rule.type === "add-korean-amount-column") && rule.outputColumnId === id) return rule.outputName;
    if (rule.type === "split-column") { const index = rule.outputColumnIds.indexOf(id); if (index >= 0) return rule.outputNames[index]; }
    if (rule.type === "format-business-number" && hasBusinessStatusColumn(rule) && businessStatusColumnId(rule) === id) return rule.statusColumnName || "Business number status";
    if (rule.type === "normalize-company-name" && hasCompanyCompareColumn(rule) && companyCompareColumnId(rule) === id) return rule.outputName || "Company name (compare)";
  }
  return id;
}
