import { Check, Copy, Download, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { acceptsFile } from "../../app/fileAccepts";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { useMemoryHandoff } from "../../components/AppShell";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { SheetPreviewGrid } from "../../components/spreadsheet/SheetPreviewGrid";
import {
  columnIndexToLetter,
  type ParsedClipboardTable,
  type SheetCellMeta,
  type SheetPreviewColumn,
} from "../../components/spreadsheet/types";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { ToolIntro } from "../../components/ToolIntro";
import { PageHeader } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { UtilityField, UtilityNotice, UtilityPage, UtilitySectionCard, UtilitySelect } from "../../components/UtilitySurface";
import { downloadBlob } from "../../utils/blobDownload";
import { runModuleWorker } from "../../utils/workerLifecycle";
import { buildLookupFormulas } from "./formulaBuilder";
import { buildLookupTableData, detectHeaderRow } from "./lookupEngine";
import {
  DEFAULT_LOOKUP_NORMALIZATION,
  type DuplicateKeyPolicy,
  type LookupConfig,
  type LookupNormalizationOptions,
  type LookupParsedSheet,
  type LookupParsedWorkbook,
  type LookupResult,
  type LookupReturnColumnMapping,
  type LookupSourceFormat,
  type LookupWorkerRequest,
  type LookupWriteMode,
} from "./types";

type LooseT = (key: string, options?: Record<string, unknown>) => string;

interface LoadedWorkbook {
  fileName: string;
  format: LookupSourceFormat;
  ooxmlLoss: LookupParsedWorkbook["ooxmlLoss"];
  sheets: LookupParsedSheet[];
}

interface WorkerMessages {
  canceled: string;
  start: string;
  parse: string;
  lookup: string;
  export: string;
}

const ACCEPT = ".xlsx,.xlsm,.xls,.xlsb,.csv";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const NORMALIZATION_OPTIONS: Array<keyof LookupNormalizationOptions> = [
  "trimCollapseWhitespace",
  "ignoreCase",
  "equateNumericStrings",
  "stripCorporateDesignators",
  "ignoreLeadingZeros",
  "ignoreHyphens",
];
const DUPLICATE_POLICIES: DuplicateKeyPolicy[] = ["warn-skip", "first", "last", "sum", "join"];
const WRITE_MODES: LookupWriteMode[] = ["append-columns", "fill-empty-only", "overwrite-existing"];
const SELECTED_TOGGLE_CLASS = "border-primary bg-primary/10 font-semibold text-foreground";

function createLookupWorker(): Worker {
  return new Worker(new URL("./lookup.worker.ts", import.meta.url), { type: "module" });
}

function emptyOoxmlLoss(): LookupParsedWorkbook["ooxmlLoss"] {
  return { hasPotentialLoss: false, isMacroEnabled: false, categories: [], items: [] };
}

export function ExcelLookupPage() {
  const { t, i18n } = useTranslation(["features", "common"]);
  const ht = useTranslation("common").t;
  const tr = t as unknown as LooseT;
  const language = i18n.language.startsWith("en") ? "en" : "ko";

  const [referenceBook, setReferenceBook] = useState<LoadedWorkbook>();
  const [targetBook, setTargetBook] = useState<LoadedWorkbook>();
  const [referenceSheetName, setReferenceSheetName] = useState("");
  const [targetSheetName, setTargetSheetName] = useState("");
  const [referenceHeaderRow, setReferenceHeaderRow] = useState(1);
  const [targetHeaderRow, setTargetHeaderRow] = useState(1);
  const [referenceKeyColumns, setReferenceKeyColumns] = useState<number[]>([]);
  const [targetKeyColumns, setTargetKeyColumns] = useState<number[]>([]);
  const [returnColumnIndices, setReturnColumnIndices] = useState<number[]>([]);
  const [mappingTargets, setMappingTargets] = useState<Record<number, number | "">>({});
  const [normalization, setNormalization] = useState<LookupNormalizationOptions>({ ...DEFAULT_LOOKUP_NORMALIZATION });
  const [duplicatePolicy, setDuplicatePolicy] = useState<DuplicateKeyPolicy>("warn-skip");
  const [writeMode, setWriteMode] = useState<LookupWriteMode>("append-columns");
  const [includeDuplicateCandidatesColumn, setIncludeDuplicateCandidatesColumn] = useState(false);
  const [includeUnmatchedSheet, setIncludeUnmatchedSheet] = useState(false);
  const [joinSeparator, setJoinSeparator] = useState("; ");
  const [unmatchedFilter, setUnmatchedFilter] = useState<"all" | "unmatched">("all");
  const [showInlineDiff, setShowInlineDiff] = useState(false);
  const [parseErrors, setParseErrors] = useState<{ reference?: string; target?: string }>({});
  const [parseBusy, setParseBusy] = useState<{ reference: boolean; target: boolean }>({ reference: false, target: false });
  const [result, setResult] = useState<LookupResult>();
  const [resultError, setResultError] = useState<string>();
  const [running, setRunning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string>();
  const [copiedKind, setCopiedKind] = useState<string>();
  const [copyError, setCopyError] = useState<string>();
  const [exportedFile, setExportedFile] = useState<File>();
  const [targetSourceFile, setTargetSourceFile] = useState<File>();
  const runGeneration = useRef(0);
  const parseGeneration = useRef<{ reference: number; target: number }>({ reference: 0, target: 0 });
  const handoffEpoch = useRef(0);
  const sender = useMemoryHandoff();

  const messages = useMemo<WorkerMessages>(() => ({
    canceled: tr("excelLookup.worker.canceled"),
    start: tr("excelLookup.worker.start"),
    parse: tr("excelLookup.worker.parse"),
    lookup: tr("excelLookup.worker.lookup"),
    export: tr("excelLookup.worker.export"),
  }), [language]);

  const referenceTable = useMemo(
    () => buildLookupTableData(referenceBook, referenceSheetName, referenceHeaderRow),
    [referenceBook, referenceSheetName, referenceHeaderRow],
  );
  const targetTable = useMemo(
    () => buildLookupTableData(targetBook, targetSheetName, targetHeaderRow),
    [targetBook, targetSheetName, targetHeaderRow],
  );

  const returnMappings = useMemo<LookupReturnColumnMapping[]>(() => {
    if (!referenceTable) return [];
    return returnColumnIndices.map((referenceColIndex) => {
      const header = referenceTable.headers[referenceColIndex] ?? columnIndexToLetter(referenceColIndex);
      const suffix = tr("excelLookup.result.lookupSuffix");
      const mapping: LookupReturnColumnMapping = {
        referenceColIndex,
        outputHeader: suffix ? `${header} ${suffix}` : header,
      };
      const selectedTarget = mappingTargets[referenceColIndex];
      if (writeMode !== "append-columns" && typeof selectedTarget === "number") {
        mapping.targetColIndex = selectedTarget;
      }
      return mapping;
    });
  }, [referenceTable, returnColumnIndices, mappingTargets, writeMode, language]);

  const configError = useMemo(() => {
    if (!referenceTable || !targetTable) return undefined;
    if (referenceKeyColumns.length === 0) return tr("excelLookup.errors.needReferenceKey");
    if (targetKeyColumns.length === 0) return tr("excelLookup.errors.needTargetKey");
    if (referenceKeyColumns.length !== targetKeyColumns.length) return tr("excelLookup.errors.keyCountMismatch");
    if (returnColumnIndices.length === 0) return tr("excelLookup.errors.needReturnColumn");
    return undefined;
  }, [referenceTable, targetTable, referenceKeyColumns, targetKeyColumns, returnColumnIndices, language]);

  const config = useMemo<LookupConfig | null>(() => {
    if (!referenceTable || !targetTable || configError) return null;
    return {
      referenceKeyColumns,
      targetKeyColumns,
      returnColumns: returnMappings,
      normalization,
      duplicatePolicy,
      writeMode,
      includeDuplicateCandidatesColumn,
      includeUnmatchedSheet,
      joinSeparator,
      locale: language,
    };
  }, [
    referenceTable,
    targetTable,
    configError,
    referenceKeyColumns,
    targetKeyColumns,
    returnMappings,
    normalization,
    duplicatePolicy,
    writeMode,
    includeDuplicateCandidatesColumn,
    includeUnmatchedSheet,
    joinSeparator,
    language,
  ]);

  const hasInput = Boolean(referenceBook || targetBook);
  useUnsavedWorkGuard("excel-lookup", hasInput, { kind: "files", scopePath: "/tools/excel-lookup" });

  useEffect(() => {
    const generation = ++runGeneration.current;
    setExportedFile(undefined);
    if (!config || !referenceTable || !targetTable) {
      setResult(undefined);
      setResultError(undefined);
      setRunning(false);
      return;
    }
    setRunning(true);
    setResultError(undefined);
    const controller = new AbortController();
    const request: LookupWorkerRequest = { type: "run-lookup", reference: referenceTable, target: targetTable, config };
    runModuleWorker<LookupWorkerRequest, LookupResult>(createLookupWorker, request, {
      signal: controller.signal,
      canceledMessage: messages.canceled,
      startErrorMessage: messages.start,
      resultErrorMessage: messages.lookup,
    }).then((next) => {
      if (generation !== runGeneration.current) return;
      setResult(next);
      setRunning(false);
    }).catch((error: unknown) => {
      if (generation !== runGeneration.current) return;
      if (error instanceof Error && error.name === "AbortError") return;
      setResult(undefined);
      setResultError(error instanceof Error ? error.message : messages.lookup);
      setRunning(false);
    });
    return () => controller.abort();
  }, [config, referenceTable, targetTable, language]);

  const applyLoadedWorkbook = (side: "reference" | "target", loaded: LoadedWorkbook, sourceFile?: File) => {
    const firstSheet = loaded.sheets[0];
    const firstRows = firstSheet?.rows ?? [];
    const headerRow = detectHeaderRow(firstRows);
    if (side === "reference") {
      setReferenceBook(loaded);
      setReferenceSheetName(firstSheet?.name ?? "");
      setReferenceHeaderRow(headerRow);
      setReferenceKeyColumns([]);
      setReturnColumnIndices([]);
      setMappingTargets({});
    } else {
      setTargetBook(loaded);
      setTargetSheetName(firstSheet?.name ?? "");
      setTargetHeaderRow(headerRow);
      setTargetKeyColumns([]);
      setTargetSourceFile(sourceFile);
    }
  };

  const parseFile = async (file: File, signal?: AbortSignal): Promise<LoadedWorkbook> => {
    const buffer = await file.arrayBuffer();
    if (signal?.aborted) throw new DOMException(messages.canceled, "AbortError");
    const request: LookupWorkerRequest = { type: "parse-file", fileName: file.name, buffer };
    const parsed = await runModuleWorker<LookupWorkerRequest, LookupParsedWorkbook>(createLookupWorker, request, {
      transfer: [buffer],
      signal,
      canceledMessage: messages.canceled,
      startErrorMessage: messages.start,
      resultErrorMessage: messages.parse,
    });
    return {
      fileName: file.name,
      format: parsed.format,
      ooxmlLoss: parsed.ooxmlLoss,
      sheets: parsed.sheets,
    };
  };

  const loadFile = async (side: "reference" | "target", file: File) => {
    handoffEpoch.current++;
    const generation = ++parseGeneration.current[side];
    setParseErrors((current) => ({ ...current, [side]: undefined }));
    setParseBusy((current) => ({ ...current, [side]: true }));
    try {
      const loaded = await parseFile(file);
      if (generation !== parseGeneration.current[side]) return;
      applyLoadedWorkbook(side, loaded, file);
    } catch (error) {
      if (generation !== parseGeneration.current[side]) return;
      setParseErrors((current) => ({
        ...current,
        [side]: error instanceof Error ? error.message : messages.parse,
      }));
    } finally {
      if (generation === parseGeneration.current[side]) {
        setParseBusy((current) => ({ ...current, [side]: false }));
      }
    }
  };

  const applyPaste = (side: "reference" | "target", parsed: ParsedClipboardTable) => {
    handoffEpoch.current++;
    parseGeneration.current[side] += 1;
    setParseBusy((current) => ({ ...current, [side]: false }));
    setParseErrors((current) => ({ ...current, [side]: undefined }));
    let maxRowWidth = 0;
    for (const row of parsed.rows) {
      if (row.length > maxRowWidth) maxRowWidth = row.length;
    }
    const width = Math.max(parsed.columnCount, maxRowWidth);
    const rows = parsed.rows.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? ""));
    const sheetName = tr("excelLookup.pasteSheetName");
    const loaded: LoadedWorkbook = {
      fileName: "paste",
      format: "paste",
      ooxmlLoss: emptyOoxmlLoss(),
      sheets: [{
        name: sheetName,
        rows,
        rawValues: rows.map((row) => [...row]),
        rowCount: rows.length,
        columnCount: width,
      }],
    };
    applyLoadedWorkbook(side, loaded);
  };

  const resetLookupInputs = () => {
    parseGeneration.current.reference += 1;
    parseGeneration.current.target += 1;
    setReferenceBook(undefined);
    setTargetBook(undefined);
    setReferenceSheetName("");
    setTargetSheetName("");
    setReferenceHeaderRow(1);
    setTargetHeaderRow(1);
    setReferenceKeyColumns([]);
    setTargetKeyColumns([]);
    setReturnColumnIndices([]);
    setMappingTargets({});
    setTargetSourceFile(undefined);
    setExportedFile(undefined);
    setResult(undefined);
    setResultError(undefined);
    setParseErrors({});
    setParseBusy({ reference: false, target: false });
  };

  const handoff = useHandoffReceiver("excel-lookup", {
    kind: "inspection",
    invalidate: () => {
      handoffEpoch.current++;
      resetLookupInputs();
    },
    receive: async (entry, context) => {
      const epoch = ++handoffEpoch.current;
      const current = () => !context.signal.aborted && epoch === handoffEpoch.current;
      const accepted: File[] = [];
      if (entry.files.length < 1 || entry.files.length > 2) {
        return { status: "rejected", accepted, rejected: entry.files.map((file) => ({ file, reasonCode: "count" })) };
      }
      const loadedFiles: Array<{ side: "reference" | "target"; file: File; loaded: LoadedWorkbook }> = [];
      for (const [index, file] of entry.files.entries()) {
        if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
        if (!acceptsFile("excel-lookup", file)) continue;
        const side = index === 0 ? "reference" : "target";
        try {
          const loaded = await parseFile(file, context.signal);
          if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
          loadedFiles.push({ side, file, loaded });
          accepted.push(file);
        } catch {
          if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
        }
      }
      if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
      resetLookupInputs();
      for (const item of loadedFiles) applyLoadedWorkbook(item.side, item.loaded, item.file);
      if (accepted.length) {
        setUnsavedWork("excel-lookup", { hasWork: true, kind: "files", scopePath: "/tools/excel-lookup" });
      }
      return {
        status: accepted.length === entry.files.length ? "accepted" : accepted.length ? "partial" : "rejected",
        accepted,
        rejected: entry.files.filter((file) => !accepted.includes(file)).map((file) => ({ file, reasonCode: "inspection" })),
      };
    },
  });

  const selectSheet = (side: "reference" | "target", sheetName: string) => {
    const book = side === "reference" ? referenceBook : targetBook;
    const sheet = book?.sheets.find((candidate) => candidate.name === sheetName);
    const headerRow = detectHeaderRow(sheet?.rows ?? []);
    if (side === "reference") {
      setReferenceSheetName(sheetName);
      setReferenceHeaderRow(headerRow);
      setReferenceKeyColumns([]);
      setReturnColumnIndices([]);
      setMappingTargets({});
    } else {
      setTargetSheetName(sheetName);
      setTargetHeaderRow(headerRow);
      setTargetKeyColumns([]);
    }
  };

  const toggleKeyColumn = (side: "reference" | "target", columnIndex: number) => {
    const setter = side === "reference" ? setReferenceKeyColumns : setTargetKeyColumns;
    setter((current) => {
      if (current.includes(columnIndex)) return current.filter((value) => value !== columnIndex);
      if (current.length >= 3) return current;
      return [...current, columnIndex];
    });
  };

  const toggleReturnColumn = (columnIndex: number) => {
    setReturnColumnIndices((current) => (
      current.includes(columnIndex)
        ? current.filter((value) => value !== columnIndex)
        : [...current, columnIndex]
    ));
  };

  const toggleNormalization = (key: keyof LookupNormalizationOptions) => {
    setNormalization((current) => ({ ...current, [key]: !current[key] }));
  };

  const exportResult = async () => {
    if (!result) return;
    setExporting(true);
    setExportError(undefined);
    try {
      const request: LookupWorkerRequest = {
        type: "export-xlsx",
        result,
        includeUnmatchedSheet,
        resultSheetName: tr("excelLookup.result.resultSheetName"),
        unmatchedSheetName: tr("excelLookup.result.unmatchedSheetName"),
      };
      const exported = await runModuleWorker<LookupWorkerRequest, { buffer: ArrayBuffer }>(createLookupWorker, request, {
        canceledMessage: messages.canceled,
        startErrorMessage: messages.start,
        resultErrorMessage: messages.export,
      });
      const outputFile = new File([exported.buffer], "excel-lookup-result.xlsx", { type: XLSX_MIME });
      setExportedFile(outputFile);
      downloadBlob(new Blob([exported.buffer], { type: XLSX_MIME }), outputFile.name);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : messages.export);
    } finally {
      setExporting(false);
    }
  };

  const copyFormula = async (kind: string, formula: string) => {
    setCopyError(undefined);
    try {
      await navigator.clipboard.writeText(formula);
      setCopiedKind(kind);
    } catch {
      setCopyError(tr("excelLookup.formula.copyFailed"));
    }
  };

  const referenceColumns = useMemo<SheetPreviewColumn[]>(() => {
    if (!referenceTable) return [];
    const width = referenceTable.headers.length;
    return Array.from({ length: width }, (_, index) => {
      const keyOrder = referenceKeyColumns.indexOf(index);
      const isReturn = returnColumnIndices.includes(index);
      return {
        index,
        letter: columnIndexToLetter(index),
        label: referenceTable.headers[index] ?? columnIndexToLetter(index),
        width: 148,
        highlight: keyOrder >= 0 ? "key" : isReturn ? "value" : "none",
        badgeText: keyOrder >= 0 ? String(keyOrder + 1) : isReturn ? "✓" : undefined,
      };
    });
  }, [referenceTable, referenceKeyColumns, returnColumnIndices]);

  const targetColumns = useMemo<SheetPreviewColumn[]>(() => {
    if (!targetTable) return [];
    const width = targetTable.headers.length;
    return Array.from({ length: width }, (_, index) => {
      const keyOrder = targetKeyColumns.indexOf(index);
      return {
        index,
        letter: columnIndexToLetter(index),
        label: targetTable.headers[index] ?? columnIndexToLetter(index),
        width: 148,
        highlight: keyOrder >= 0 ? "key" : "none",
        badgeText: keyOrder >= 0 ? String(keyOrder + 1) : undefined,
      };
    });
  }, [targetTable, targetKeyColumns]);

  const resultColumns = useMemo<SheetPreviewColumn[]>(() => {
    if (!result) return [];
    const existingWidth = targetTable?.headers.length ?? 0;
    const existingReturnTargets = new Set<number>();
    if (writeMode !== "append-columns") {
      for (const mapping of returnMappings) {
        if (typeof mapping.targetColIndex === "number") existingReturnTargets.add(mapping.targetColIndex);
      }
    }
    const duplicateCol = includeDuplicateCandidatesColumn ? result.outputHeaders.length - 1 : -1;
    return result.outputHeaders.map((label, index) => {
      const keyOrder = targetKeyColumns.indexOf(index);
      let highlight: SheetPreviewColumn["highlight"] = "none";
      if (index === duplicateCol) highlight = "value";
      else if (keyOrder >= 0) highlight = "key";
      else if (existingReturnTargets.has(index)) highlight = "value";
      else if (index >= existingWidth) highlight = "added";
      return {
        index,
        letter: columnIndexToLetter(index),
        label,
        width: 132,
        highlight,
        badgeText: keyOrder >= 0 ? String(keyOrder + 1) : undefined,
      };
    });
  }, [result, targetTable, targetKeyColumns, writeMode, returnMappings, includeDuplicateCandidatesColumn]);

  const previewRowIndices = useMemo(() => {
    if (!result) return [];
    if (unmatchedFilter === "unmatched") return result.unmatchedRowIndices;
    return result.outputRows.map((_, index) => index);
  }, [result, unmatchedFilter]);

  const previewRows = useMemo(() => {
    if (!result) return [];
    return previewRowIndices.map((rowIndex) => result.outputRows[rowIndex] ?? []);
  }, [result, previewRowIndices]);

  const previewRowNumbers = useMemo(
    () => previewRowIndices.map((index) => (targetTable ? targetTable.headerRow + 1 : 1) + index),
    [previewRowIndices, targetTable],
  );

  const previewCellMeta = useCallback((rowIndex: number, colIndex: number): SheetCellMeta | undefined => {
    if (!result) return undefined;
    const originalRowIndex = previewRowIndices[rowIndex];
    if (originalRowIndex === undefined) return undefined;
    return result.cellMetas[`${originalRowIndex}:${colIndex}`];
  }, [result, previewRowIndices]);

  const formulaBundle = useMemo(() => {
    if (!referenceTable || !targetTable) return undefined;
    if (referenceKeyColumns.length === 0 || referenceKeyColumns.length !== targetKeyColumns.length) return undefined;
    if (returnColumnIndices.length === 0) return undefined;
    return buildLookupFormulas({
      referenceSheetName: referenceTable.sheetName,
      referenceKeyColumns,
      targetKeyColumns,
      returnColumn: returnColumnIndices[0],
      referenceDataStartRow: referenceTable.headerRow + 1,
      referenceDataEndRow: Math.max(referenceTable.headerRow + 1, referenceTable.rows.length),
      targetDataStartRow: targetTable.headerRow + 1,
    });
  }, [referenceTable, targetTable, referenceKeyColumns, targetKeyColumns, returnColumnIndices]);

  const ooxmlLossText = useMemo(() => {
    const loss = targetTable?.ooxmlLoss;
    if (!loss?.hasPotentialLoss) return undefined;
    const items = loss.items.map((item) => `${tr(`excelLookup.ooxmlLoss.${item.category}`)} ${item.count}`);
    return items.join(", ");
  }, [targetTable, language]);

  const completedKey = result
    ? `${result.totalTargetRows}:${result.matchedRows}:${result.filledCells}:${result.unmatchedRows}:${result.overwrittenCells}`
    : undefined;

  const headerRowOptions = (book: LoadedWorkbook | undefined) => {
    const sheetName = book === referenceBook ? referenceSheetName : targetSheetName;
    const sheet = book?.sheets.find((candidate) => candidate.name === sheetName);
    const rowCount = Math.max(1, sheet?.rowCount ?? 1);
    const limit = Math.min(rowCount, 100);
    return Array.from({ length: limit }, (_, index) => index + 1);
  };

  const renderSourcePanel = (side: "reference" | "target") => {
    const isReference = side === "reference";
    const book = isReference ? referenceBook : targetBook;
    const sheetName = isReference ? referenceSheetName : targetSheetName;
    const headerRow = isReference ? referenceHeaderRow : targetHeaderRow;
    const table = isReference ? referenceTable : targetTable;
    const columns = isReference ? referenceColumns : targetColumns;
    const keyColumns = isReference ? referenceKeyColumns : targetKeyColumns;
    const title = tr(isReference ? "excelLookup.reference.title" : "excelLookup.target.title");
    const description = tr(isReference ? "excelLookup.reference.description" : "excelLookup.target.description");
    const setHeaderRow = isReference ? setReferenceHeaderRow : setTargetHeaderRow;
    const sideParsing = parseBusy[side];
    const sideParseError = parseErrors[side];
    return (
      <UtilitySectionCard title={title} description={description} className="min-w-0" data-testid={`excel-lookup-${side}-panel`}>
        <div className="flex flex-col gap-3">
          <UtilityField>
            <span>{tr(isReference ? "excelLookup.reference.fileLabel" : "excelLookup.target.fileLabel")}</span>
            <input
              type="file"
              accept={ACCEPT}
              className="min-h-[40px] w-full rounded-lg border px-2 py-1 text-sm"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void loadFile(side, file);
              }}
            />
          </UtilityField>
          {sideParsing && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <LoaderCircle size={14} className="animate-spin" />
              {tr("excelLookup.parsing")}
            </p>
          )}
          {sideParseError && (
            <UtilityNotice kind="error">{sideParseError}</UtilityNotice>
          )}
          {book && (
            <div className="grid gap-2 sm:grid-cols-2">
              <UtilityField>
                <span>{tr("excelLookup.sheetLabel")}</span>
                <UtilitySelect value={sheetName} onChange={(event) => selectSheet(side, event.target.value)}>
                  {book.sheets.map((sheet) => (
                    <option key={sheet.name} value={sheet.name}>{sheet.name}</option>
                  ))}
                </UtilitySelect>
              </UtilityField>
              <UtilityField>
                <span>{tr("excelLookup.headerRowLabel")}</span>
                <UtilitySelect value={headerRow} onChange={(event) => setHeaderRow(Number(event.target.value))}>
                  {headerRowOptions(book).map((row) => (
                    <option key={row} value={row}>
                      {row === detectHeaderRow(book.sheets.find((s) => s.name === sheetName)?.rows ?? [])
                        ? tr("excelLookup.headerRowAuto", { row })
                        : String(row)}
                    </option>
                  ))}
                </UtilitySelect>
              </UtilityField>
            </div>
          )}
          <SheetPreviewGrid
            columns={columns}
            rows={table?.rows ?? []}
            rowNumberOffset={1}
            headerHeight={isReference ? 164 : 116}
            height={300}
            showPasteArea
            onPasteTable={(parsed) => applyPaste(side, parsed)}
            ariaLabel={title}
            renderColumnHeaderAction={(column) => (
              <div className="flex w-full flex-col gap-1">
                <Button
                  type="button"
                  variant="outline"
                  aria-pressed={keyColumns.includes(column.index)}
                  size="sm"
                  className={`h-auto min-h-10 w-full px-2 py-1.5 text-xs ${keyColumns.includes(column.index) ? SELECTED_TOGGLE_CLASS : ""}`.trim()}
                  data-testid={`excel-lookup-${side}-key-btn-${column.index}`}
                  onClick={() => toggleKeyColumn(side, column.index)}
                >
                  {keyColumns.includes(column.index)
                    ? tr("excelLookup.keySelected", { order: keyColumns.indexOf(column.index) + 1 })
                    : tr("excelLookup.keyPick")}
                </Button>
                {isReference && (
                  <Button
                    type="button"
                    variant="outline"
                    aria-pressed={returnColumnIndices.includes(column.index)}
                    size="sm"
                    className={`h-auto min-h-10 w-full px-2 py-1.5 text-xs ${returnColumnIndices.includes(column.index) ? SELECTED_TOGGLE_CLASS : ""}`.trim()}
                    data-testid={`excel-lookup-return-btn-${column.index}`}
                    onClick={() => toggleReturnColumn(column.index)}
                  >
                    {returnColumnIndices.includes(column.index)
                      ? tr("excelLookup.returnSelected")
                      : tr("excelLookup.returnPick")}
                  </Button>
                )}
              </div>
            )}
          />
        </div>
      </UtilitySectionCard>
    );
  };

  const formulaKindLabels: Record<string, string> = {
    xlookup: tr("excelLookup.formula.xlookup"),
    indexMatch: tr("excelLookup.formula.indexMatch"),
    vlookup: tr("excelLookup.formula.vlookup"),
  };

  return (
    <UtilityPage toolId="excel-lookup">
      {handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0) ? (
        <UtilityNotice kind="warning" role="status" className="mb-4 flex-col items-start gap-2" data-handoff-recovery>
          <p>{ht(handoff.recoveryFiles.length ? "handoff.partial" : "handoff.notReceived", { count: handoff.recoveryFiles.length })}</p>
          <ul className="max-w-full break-all">{handoff.recoveryFiles.map((file, index) => <li key={index}>{file.name}</li>)}</ul>
          <div className="flex flex-wrap gap-2">
            {handoff.recoveryFiles.length > 0 && (
              <Button variant="outline" onClick={() => {
                for (const file of handoff.recoveryFiles) { const url = URL.createObjectURL(file); const a = document.createElement("a"); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
                handoff.dismiss();
              }}>{ht("handoff.downloadReceived")}</Button>
            )}
            <Button variant="ghost" onClick={handoff.dismiss}>{ht("handoff.close")}</Button>
          </div>
        </UtilityNotice>
      ) : null}
      <PageHeader
        eyebrow={tr("excelLookup.eyebrow")}
        title={tr("excelLookup.title")}
        description={tr("excelLookup.description")}
        intro={<ToolIntro toolId="excel-lookup" guideSlug="excelLookup" />}
      >
        <PrivacyBanner compact />
      </PageHeader>

      {configError && referenceBook && targetBook && (
        <UtilityNotice kind="warning" className="mb-4">{configError}</UtilityNotice>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {renderSourcePanel("reference")}
        {renderSourcePanel("target")}
      </div>

      <UtilitySectionCard title={tr("excelLookup.normalization.title")} className="mt-4">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {NORMALIZATION_OPTIONS.map((key) => (
              <Button
                key={key}
                type="button"
                variant="outline"
                aria-pressed={normalization[key]}
                size="sm"
                className={normalization[key] ? SELECTED_TOGGLE_CLASS : undefined}
                onClick={() => toggleNormalization(key)}
              >
                {tr(`excelLookup.normalization.${key}`)}
              </Button>
            ))}
          </div>
          {result && result.normalizedExtraMatchCount > 0 && (
            <div className="rounded-lg border p-2 text-xs">
              <p className="font-semibold">
                {tr("excelLookup.normalization.extraMatches", { count: result.normalizedExtraMatchCount })}
              </p>
              <ul className="mt-1 space-y-1">
                {result.normalizedExtraMatchExamples.map((example, index) => (
                  <li key={`${example.targetRowNumber}-${index}`}>
                    {tr("excelLookup.normalization.examplePair", {
                      target: example.targetKey,
                      row: example.targetRowNumber,
                      reference: example.referenceKey,
                    })}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <UtilityField>
              <span>{tr("excelLookup.duplicate.title")}</span>
              <UtilitySelect value={duplicatePolicy} onChange={(event) => setDuplicatePolicy(event.target.value as DuplicateKeyPolicy)}>
                {DUPLICATE_POLICIES.map((policy) => (
                  <option key={policy} value={policy}>{tr(`excelLookup.duplicate.${policy}`)}</option>
                ))}
              </UtilitySelect>
            </UtilityField>
            <UtilityField>
              <span>{tr("excelLookup.writeMode.title")}</span>
              <UtilitySelect value={writeMode} onChange={(event) => setWriteMode(event.target.value as LookupWriteMode)}>
                {WRITE_MODES.map((mode) => (
                  <option key={mode} value={mode}>{tr(`excelLookup.writeMode.${mode}`)}</option>
                ))}
              </UtilitySelect>
            </UtilityField>
            <UtilityField>
              <span>{tr("excelLookup.writeMode.joinSeparator")}</span>
              <input
                value={joinSeparator}
                onChange={(event) => setJoinSeparator(event.target.value)}
                className="min-h-[40px] w-full rounded-lg border px-2 text-sm"
              />
            </UtilityField>
            {writeMode !== "append-columns" && returnMappings.length > 0 && targetTable && (
              <div className="sm:col-span-2 lg:col-span-3 flex flex-col gap-2">
                {returnMappings.map((mapping) => (
                  <UtilityField key={mapping.referenceColIndex}>
                    <span>
                      {tr("excelLookup.writeMode.targetColumnFor", {
                        column: referenceTable?.headers[mapping.referenceColIndex] ?? "",
                      })}
                    </span>
                    <UtilitySelect
                      value={mappingTargets[mapping.referenceColIndex] ?? ""}
                      onChange={(event) => {
                        const value = event.target.value;
                        setMappingTargets((current) => ({
                          ...current,
                          [mapping.referenceColIndex]: value === "" ? "" : Number(value),
                        }));
                      }}
                    >
                      <option value="">{tr("excelLookup.writeMode.newColumn")}</option>
                      {targetColumns.map((column) => (
                        <option key={column.index} value={column.index}>{column.label}</option>
                      ))}
                    </UtilitySelect>
                  </UtilityField>
                ))}
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-3 text-sm">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={includeDuplicateCandidatesColumn}
                onChange={(event) => setIncludeDuplicateCandidatesColumn(event.target.checked)}
              />
              <span>{tr("excelLookup.duplicate.candidates")}</span>
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={includeUnmatchedSheet}
                onChange={(event) => setIncludeUnmatchedSheet(event.target.checked)}
              />
              <span>{tr("excelLookup.unmatched.includeSheet")}</span>
            </label>
          </div>
        </div>
      </UtilitySectionCard>

      <UtilitySectionCard title={tr("excelLookup.result.title")} className="mt-4" data-testid="excel-lookup-result-panel">
        <div className="flex flex-col gap-3">
          {running && (
            <p className="flex items-center gap-2 text-sm">
              <LoaderCircle size={14} className="animate-spin" />
              {tr("excelLookup.result.running")}
            </p>
          )}
          {resultError && <UtilityNotice kind="error">{resultError}</UtilityNotice>}
          {!result && !running && !resultError && (
            <p className="text-sm text-muted-foreground">{tr("excelLookup.result.empty")}</p>
          )}
          {result && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  aria-pressed={unmatchedFilter === "all"}
                  size="sm"
                  className={unmatchedFilter === "all" ? SELECTED_TOGGLE_CLASS : undefined}
                  onClick={() => setUnmatchedFilter("all")}
                >
                  {tr("excelLookup.unmatched.filterAll")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  aria-pressed={unmatchedFilter === "unmatched"}
                  size="sm"
                  className={unmatchedFilter === "unmatched" ? SELECTED_TOGGLE_CLASS : undefined}
                  onClick={() => setUnmatchedFilter("unmatched")}
                >
                  {tr("excelLookup.unmatched.filterUnmatched")}
                </Button>
                <label className="hidden md:inline-flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={showInlineDiff}
                    onChange={(event) => setShowInlineDiff(event.target.checked)}
                  />
                  <span>{tr("sheetPreviewGrid.inlineDiffToggle")}</span>
                </label>
              </div>
              <div className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
                <span>{tr("excelLookup.result.totalTargetRows")}: {result.totalTargetRows}</span>
                <span>{tr("excelLookup.result.matchedRows")}: {result.matchedRows}</span>
                <span>{tr("excelLookup.result.filledCells")}: {result.filledCells}</span>
                <span>{tr("excelLookup.result.unmatchedRows")}: {result.unmatchedRows}</span>
                <span>{tr("excelLookup.result.duplicateSkippedRows")}: {result.duplicateSkippedRows}</span>
                <span>{tr("excelLookup.result.duplicateResolvedRows")}: {result.duplicateResolvedRows}</span>
                <span>{tr("excelLookup.result.overwrittenCells")}: {result.overwrittenCells}</span>
                <span>{tr("excelLookup.result.sumNonNumericWarnings")}: {result.sumNonNumericWarnings}</span>
              </div>
              <SheetPreviewGrid
                columns={resultColumns}
                rows={previewRows}
                getCellMeta={previewCellMeta}
                rowNumbers={previewRowNumbers}
                rowNumberOffset={targetTable ? targetTable.headerRow + 1 : 1}
                height={360}
                showInlineDiff={showInlineDiff}
                ariaLabel={tr("excelLookup.result.title")}
              />
            </>
          )}
          {targetTable?.ooxmlLoss?.hasPotentialLoss && (
            <UtilityNotice kind="warning" title={tr("excelLookup.ooxmlLoss.title")} data-testid="excel-lookup-ooxml-notice">
              <p>{tr("excelLookup.ooxmlLoss.description")}</p>
              {ooxmlLossText && <p>{ooxmlLossText}</p>}
              {(targetTable.ooxmlLoss.isMacroEnabled || targetTable.format === "xlsm") && (
                <p>{tr("excelLookup.ooxmlLoss.xlsmNotice")}</p>
              )}
            </UtilityNotice>
          )}
          {result && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                data-testid="excel-lookup-export-btn"
                className="bg-[var(--brand-strong)] text-primary-foreground hover:bg-[color-mix(in_srgb,var(--brand-strong)_90%,var(--foreground))]"
                onClick={() => void exportResult()}
                disabled={exporting}
              >
                {exporting ? (
                  <LoaderCircle size={14} className="animate-spin" />
                ) : (
                  <Download size={14} />
                )}
                {exporting ? tr("excelLookup.result.saving") : tr("excelLookup.result.saveXlsx")}
              </Button>
              {exportedFile && targetSourceFile && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => sender.send({
                    receiverId: "excel-compare",
                    entryPath: "/tools/excel-compare",
                    files: [targetSourceFile, exportedFile],
                    roles: ["before", "after"],
                    origin: "generated",
                    source: "excel-lookup",
                  })}
                >
                  {tr("excelLookup.handoff.sendToCompare")}
                </Button>
              )}
              {exportError && <span className="text-xs text-destructive">{exportError}</span>}
              {sender.reason && <span role="alert" className="text-xs text-destructive">{tr("excelLookup.handoff.handoffFailed")}</span>}
              <p className="w-full text-xs text-muted-foreground">{tr("excelLookup.result.exportNotice")}</p>
            </div>
          )}
        </div>
      </UtilitySectionCard>

      <UtilitySectionCard title={tr("excelLookup.formula.title")} description={tr("excelLookup.formula.description")} className="mt-4" data-testid="excel-lookup-formula-panel">
        <div className="flex flex-col gap-3">
          {formulaBundle ? (
            <div className="grid gap-3 md:grid-cols-3">
              {formulaBundle.items.map((item) => (
                <div key={item.kind} className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">{formulaKindLabels[item.kind]}</span>
                    {item.supported && item.formula && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void copyFormula(item.kind, item.formula ?? "")}
                      >
                        {copiedKind === item.kind ? <Check size={13} /> : <Copy size={13} />}
                        {copiedKind === item.kind ? tr("excelLookup.formula.copied") : tr("excelLookup.formula.copy")}
                      </Button>
                    )}
                  </div>
                  {item.supported && item.formula ? (
                    <code
                      tabIndex={0}
                      aria-label={`${formulaKindLabels[item.kind]} ${tr("excelLookup.formula.title")}`}
                      className="block overflow-x-auto rounded bg-muted p-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {item.formula}
                    </code>
                  ) : (
                    <p className="text-xs text-destructive">
                      {tr(`excelLookup.formula.unsupported.${item.unsupportedReason ?? "left-of-key"}`)}
                    </p>
                  )}
                  {item.supported && item.requiresDynamicArrayNote && (
                    <p className="text-xs text-muted-foreground">{tr("excelLookup.formula.dynamicArrayNote")}</p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{tr("excelLookup.formula.empty")}</p>
          )}
          {copyError && <p className="text-xs text-destructive">{copyError}</p>}
          <ul className="m-0 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            <li>{tr("excelLookup.formula.noticeNormalization")}</li>
            <li>{tr("excelLookup.formula.noticeDuplicateAlwaysFirst")}</li>
          </ul>
        </div>
      </UtilitySectionCard>

      {result && (
        <PostActionRetentionBar
          toolId="excel-lookup"
          completedKey={completedKey}
          outputFiles={exportedFile ? [exportedFile] : undefined}
          nextTargets={[{ label: tr("excelLookup.handoff.sendToCleaner"), entryPath: "/tools/excel-cleaner", receiverId: "excel-cleaner" }]}
          omitReceivers={["excel-lookup"]}
          icsReminder={{ toolPath: "/tools/excel-lookup", defaultFrequency: "monthly" }}
        />
      )}

      <ToolGuideWrapper slug="excelLookup" />
    </UtilityPage>
  );
}

export default ExcelLookupPage;
