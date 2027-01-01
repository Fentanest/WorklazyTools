import { ToolIntro } from "../../components/ToolIntro";
import { Copy, Download, Send, Table2 } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { PageHeader, PrimaryButton } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { useMemoryHandoff } from "../../components/AppShell";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import {
  pairedEditorClassName,
  UtilityPage,
  UtilitySectionCard,
  UtilityTextarea,
} from "../../components/UtilitySurface";
import type { SpreadsheetBookData } from "../spreadsheet-core/inputAdapter";
import {
  detectTabDelimited,
  type MarkdownAlign,
  type SqlDialect,
  type TableInputFormat,
  type TableOutputFormat,
} from "./dataConverterCore";
import type { DataConverterWorkerRequest, TablePreviewPayload } from "./data-converter.worker";
import {
  buildSelectionArgs,
  decodeText,
  defaultAlternateTarget,
  fitsHandoffLimit,
  formatFromExtension,
  nextSortState,
  PREVIEW_DEBOUNCE_MS,
  resolveDownloadSpec,
  SAMPLE_CSV,
  selectedIndicesFrom,
  sheetToTsv,
  type SortDirection,
  type SortState,
  type TextEncoding,
} from "./dataConverterHelpers.ts";
import { DataConverterFormatCard } from "./DataConverterFormatCard.tsx";
import { DataConverterPreviewCard } from "./DataConverterPreviewCard.tsx";

export function DataConverterPage() {
  const { t, i18n } = useTranslation(["features", "common"]);
  const [source, setSource] = useState<TableInputFormat>("csv");
  const [target, setTarget] = useState<TableOutputFormat>("json");
  const [encoding, setEncoding] = useState<TextEncoding>("auto");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [summary, setSummary] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [flatten, setFlatten] = useState(false);
  const [markdownAlign, setMarkdownAlign] = useState<MarkdownAlign>("left");
  const [sqlTable, setSqlTable] = useState("table_name");
  const [sqlDialect, setSqlDialect] = useState<SqlDialect>("postgresql");
  const [preview, setPreview] = useState<TablePreviewPayload | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [hiddenColumns, setHiddenColumns] = useState<Set<number>>(() => new Set());
  const [sort, setSort] = useState<SortState>({ column: null, direction: null });
  const [converted, setConverted] = useState(false);
  const [completedKey, setCompletedKey] = useState<number | null>(null);
  const [xlsxBytes, setXlsxBytes] = useState<Uint8Array | null>(null);
  const [tsvDetected, setTsvDetected] = useState(false);
  const [shortcut, setShortcut] = useState("Ctrl + Enter");
  const [book, setBook] = useState<SpreadsheetBookData | null>(null);
  const [activeSheet, setActiveSheet] = useState("");
  const [initializationError, setInitializationError] = useState<unknown>();

  const workerRef = useRef<Worker | undefined>(undefined);
  const previewEpochRef = useRef(0);
  const convertEpochRef = useRef(0);
  const previewInFlightRef = useRef(false);
  const convertInFlightRef = useRef(false);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const skipPreviewKeyRef = useRef<string | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const languageRef = useRef(i18n.language);
  languageRef.current = i18n.language;
  const sender = useMemoryHandoff();

  const terminateWorker = useCallback(() => {
    workerRef.current?.terminate();
    workerRef.current = undefined;
    previewInFlightRef.current = false;
    convertInFlightRef.current = false;
  }, []);

  useEffect(() => () => {
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    terminateWorker();
  }, [terminateWorker]);

  useEffect(() => {
    if (/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) setShortcut("⌘ + Enter");
  }, []);

  const ensureWorker = useCallback((abortIfBusy: boolean, fatalOnInitError: boolean): Worker | null => {
    if (abortIfBusy && (previewInFlightRef.current || convertInFlightRef.current)) {
      terminateWorker();
    }
    if (workerRef.current) return workerRef.current;

    let worker: Worker;
    try {
      worker = new Worker(new URL("./data-converter.worker.ts", import.meta.url), { type: "module" });
    } catch (reason) {
      if (fatalOnInitError) {
        setBusy(false);
        setInitializationError(reason);
      } else {
        setPreviewError(tRef.current("common:recovery.operationFailed"));
      }
      return null;
    }
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent) => {
      const data = event.data;
      if (data.action === "preview") {
        if (data.requestId !== previewEpochRef.current) return;
        previewInFlightRef.current = false;
        if (data.type === "error") {
          setPreview(null);
          setPreviewError(data.message || tRef.current("features:converter.previewError"));
        } else {
          setPreview({
            headers: data.headers,
            previewHeaders: data.previewHeaders,
            previewRows: data.previewRows,
            totalRows: data.totalRows,
            warnings: data.warnings || [],
          });
          setPreviewError("");
        }
        return;
      }

      if (data.requestId !== undefined && data.requestId !== convertEpochRef.current) return;
      convertInFlightRef.current = false;
      setBusy(false);
      if (data.type === "error") {
        setError(data.message);
        setOutput("");
        setXlsxBytes(null);
        setConverted(false);
        return;
      }
      if (data.bytes) {
        setXlsxBytes(new Uint8Array(data.bytes as ArrayBuffer));
        setOutput("");
      } else {
        setXlsxBytes(null);
        setOutput(data.result);
      }
      const warnings = (data.warnings || []) as string[];
      const base = tRef.current("features:converter.summary", {
        rows: data.rows.toLocaleString(languageRef.current),
        columns: data.columns.toLocaleString(languageRef.current),
      });
      setSummary([base, ...warnings].join(" · "));
      setError("");
      setConverted(true);
      if (data.preview) {
        previewEpochRef.current += 1;
        previewInFlightRef.current = false;
        setPreview(data.preview as TablePreviewPayload);
        setPreviewError("");
      }
    };

    worker.onerror = worker.onmessageerror = () => {
      const hadConvert = convertInFlightRef.current;
      const hadPreview = previewInFlightRef.current;
      terminateWorker();
      if (hadConvert) {
        setBusy(false);
        setError(tRef.current("common:recovery.operationFailed"));
        setOutput("");
        setXlsxBytes(null);
        setConverted(false);
      }
      if (hadPreview) {
        setPreviewError(tRef.current("common:recovery.operationFailed"));
      }
    };

    return worker;
  }, [terminateWorker]);

  const postToWorker = useCallback((request: DataConverterWorkerRequest, abortIfBusy: boolean) => {
    const isPreview = request.action === "preview";
    const worker = ensureWorker(abortIfBusy, !isPreview);
    if (!worker) return;
    if (isPreview) previewInFlightRef.current = true;
    else convertInFlightRef.current = true;
    try {
      worker.postMessage(request);
    } catch (reason) {
      terminateWorker();
      if (isPreview) {
        setPreviewError(tRef.current("common:recovery.operationFailed"));
      } else {
        setBusy(false);
        setInitializationError(reason);
      }
    }
  }, [ensureWorker, terminateWorker]);

  const dispatchPreview = useCallback((params: {
    source: TableInputFormat;
    text: string;
    flatten: boolean;
    selectedColumns?: number[];
    sort?: { column: number | null; direction: SortDirection };
    abortIfBusy?: boolean;
  }) => {
    const requestId = ++previewEpochRef.current;
    postToWorker({
      action: "preview",
      requestId,
      source: params.source,
      text: params.text,
      language: languageRef.current,
      options: { flatten: params.flatten },
      selectedColumns: params.selectedColumns,
      sort: params.sort,
    }, Boolean(params.abortIfBusy));
  }, [postToWorker]);

  const dispatchConvert = useCallback((params: {
    source: TableInputFormat;
    target: TableOutputFormat;
    text: string;
    flatten: boolean;
    markdownAlign: MarkdownAlign;
    sqlTable: string;
    sqlDialect: SqlDialect;
    selectedColumns?: number[];
    sort?: { column: number | null; direction: SortDirection };
    includePreview?: boolean;
    abortIfBusy?: boolean;
  }) => {
    if (previewTimerRef.current) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = undefined;
    }
    const requestId = ++convertEpochRef.current;
    setBusy(true);
    setError("");
    postToWorker({
      action: "convert",
      requestId,
      source: params.source,
      target: params.target,
      text: params.text,
      language: languageRef.current,
      options: { flatten: params.flatten },
      serializeOptions: { align: params.markdownAlign, sqlTable: params.sqlTable, sqlDialect: params.sqlDialect },
      selectedColumns: params.selectedColumns,
      sort: params.sort,
      includePreview: params.includePreview,
    }, Boolean(params.abortIfBusy));
  }, [postToWorker]);

  useEffect(() => {
    if (previewTimerRef.current) {
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = undefined;
    }
    const key = `${source}\0${flatten}\0${input}`;
    if (skipPreviewKeyRef.current === key) {
      skipPreviewKeyRef.current = null;
      return;
    }
    setHiddenColumns(new Set());
    setSort({ column: null, direction: null });
    if (!input.trim()) {
      previewEpochRef.current += 1;
      if (previewInFlightRef.current) terminateWorker();
      setPreview(null);
      setPreviewError("");
      return;
    }
    previewTimerRef.current = setTimeout(() => {
      previewTimerRef.current = undefined;
      dispatchPreview({ source, text: input, flatten, abortIfBusy: true });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      if (previewTimerRef.current) {
        clearTimeout(previewTimerRef.current);
        previewTimerRef.current = undefined;
      }
    };
  }, [input, source, flatten, i18n.language, dispatchPreview, terminateWorker]);

  const resetOutput = () => {
    convertEpochRef.current += 1;
    convertInFlightRef.current = false;
    setBusy(false);
    setConverted(false);
    setOutput("");
    setXlsxBytes(null);
    setSummary("");
    setError("");
  };

  const loadTableFromSheet = (currentBook: SpreadsheetBookData, sheetName: string) => {
    const sheet = currentBook.sheets.find((item) => item.name === sheetName) ?? currentBook.sheets[0];
    if (!sheet) return;
    const text = sheetToTsv(sheet);
    setActiveSheet(sheet.name);
    setSource("tsv");
    setTarget((previous) => previous === "tsv" || previous === "xlsx" ? "json" : previous);
    setInput(text);
    resetOutput();
    setTsvDetected(false);
  };

  const loadFile = async (file: File, current: () => boolean = () => true) => {
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    try {
      if (extension === "xlsx" || extension === "xls") {
        const { parseSpreadsheetInput } = await import("../spreadsheet-core/inputAdapter");
        const buffer = await file.arrayBuffer();
        if (!current()) return false;
        const parsedBook = await parseSpreadsheetInput(file.name, buffer, { csvEncoding: encoding });
        if (!current()) return false;
        setBook(parsedBook);
        const first = parsedBook.sheets[0];
        if (first) {
          const text = sheetToTsv(first);
          setActiveSheet(first.name);
          setSource("tsv");
          setTarget((previous) => previous === "tsv" || previous === "xlsx" ? "json" : previous);
          setInput(text);
          resetOutput();
          setTsvDetected(false);
        }
        return true;
      }
      const decoded = decodeText(await file.arrayBuffer(), encoding);
      if (!current()) return false;
      const nextSource = formatFromExtension(file.name);
      setBook(null);
      setActiveSheet("");
      setSource(nextSource);
      setTarget((previous) => previous === nextSource ? defaultAlternateTarget(nextSource) : previous);
      setInput(decoded);
      setTsvDetected(false);
      resetOutput();
      return true;
    } catch (reason) {
      if (current()) setError(reason instanceof Error ? reason.message : t("features:converter.readError"));
      return false;
    }
  };

  const resetForInputChange = () => {
    resetOutput();
    setPreviewError("");
  };

  const handleInputChange = (value: string) => {
    setInput(value);
    resetForInputChange();
    if (source === "csv" && detectTabDelimited(value)) {
      setSource("tsv");
      if (target === "tsv") setTarget("json");
      setTsvDetected(true);
    } else if (tsvDetected && !detectTabDelimited(value)) {
      setTsvDetected(false);
    }
  };

  const convert = () => {
    const { selectedColumns, sortPayload } = buildSelectionArgs(preview, hiddenColumns, sort);
    dispatchConvert({
      source,
      target,
      text: input,
      flatten,
      markdownAlign,
      sqlTable,
      sqlDialect,
      selectedColumns,
      sort: sortPayload,
      includePreview: true,
      abortIfBusy: true,
    });
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === "Enter") {
      event.preventDefault();
      if (input && source !== target && !busy) convert();
    }
  };

  const loadSample = () => {
    skipPreviewKeyRef.current = `csv\0false\0${SAMPLE_CSV}`;
    setBook(null);
    setActiveSheet("");
    setFlatten(false);
    setHiddenColumns(new Set());
    setSort({ column: null, direction: null });
    setTsvDetected(false);
    setInput(SAMPLE_CSV);
    setSource("csv");
    setTarget("json");
    setPreviewError("");
    dispatchConvert({
      source: "csv",
      target: "json",
      text: SAMPLE_CSV,
      flatten: false,
      markdownAlign,
      sqlTable,
      sqlDialect,
      selectedColumns: undefined,
      sort: undefined,
      includePreview: true,
      abortIfBusy: true,
    });
  };

  const toggleColumn = (index: number) => {
    const nextHidden = new Set(hiddenColumns);
    if (nextHidden.has(index)) nextHidden.delete(index);
    else nextHidden.add(index);
    setHiddenColumns(nextHidden);
    if (!input.trim()) return;
    const { selectedColumns, sortPayload } = buildSelectionArgs(preview, nextHidden, sort);
    if (converted && source !== target) {
      dispatchConvert({
        source,
        target,
        text: input,
        flatten,
        markdownAlign,
        sqlTable,
        sqlDialect,
        selectedColumns,
        sort: sortPayload,
        includePreview: true,
      });
    } else {
      dispatchPreview({
        source,
        text: input,
        flatten,
        selectedColumns,
        sort: sortPayload,
      });
    }
  };

  const toggleSort = (index: number) => {
    const nextSort = nextSortState(sort, index);
    setSort(nextSort);
    if (!input.trim()) return;
    const { selectedColumns, sortPayload } = buildSelectionArgs(preview, hiddenColumns, nextSort);
    if (converted && source !== target) {
      dispatchConvert({
        source,
        target,
        text: input,
        flatten,
        markdownAlign,
        sqlTable,
        sqlDialect,
        selectedColumns,
        sort: sortPayload,
        includePreview: true,
      });
    } else {
      dispatchPreview({
        source,
        text: input,
        flatten,
        selectedColumns,
        sort: sortPayload,
      });
    }
  };

  const reserializeIfConverted = (overrides: {
    target?: TableOutputFormat;
    markdownAlign?: MarkdownAlign;
    sqlTable?: string;
    sqlDialect?: SqlDialect;
  }) => {
    const nextTarget = overrides.target ?? target;
    if (!converted || !input.trim() || source === nextTarget) return;
    const { selectedColumns, sortPayload } = buildSelectionArgs(preview, hiddenColumns, sort);
    dispatchConvert({
      source,
      target: nextTarget,
      text: input,
      flatten,
      markdownAlign: overrides.markdownAlign ?? markdownAlign,
      sqlTable: overrides.sqlTable ?? sqlTable,
      sqlDialect: overrides.sqlDialect ?? sqlDialect,
      selectedColumns,
      sort: sortPayload,
      includePreview: false,
    });
  };

  const download = () => {
    const spec = resolveDownloadSpec(target, output, xlsxBytes);
    const url = URL.createObjectURL(spec.blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = spec.fileName;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
    setCompletedKey(value => (value ?? 0) + 1);
  };

  const sendFormatter = () => {
    if (!output) return;
    const extension = target === "sql" ? "sql" : target === "yaml" ? "yaml" : "json";
    const mime = extension === "sql" ? "text/plain" : extension === "yaml" ? "text/yaml" : "application/json";
    sender.send({
      receiverId: "text-formatter",
      entryPath: "/tools/text-formatter",
      files: [new File([output], `table.${extension}`, { type: mime })],
      origin: "generated",
      source: "data-converter",
    });
  };

  const sendCompare = () => {
    if (!fitsHandoffLimit(output)) return;
    sender.send({
      receiverId: "text-compare-text",
      entryPath: "/tools/text-compare",
      files: [],
      text: output,
      origin: "generated",
      source: "data-converter:left",
    });
  };

  const handoffEpoch = useRef(0);
  useHandoffReceiver("data-converter", {
    kind: "inspection",
    invalidate: () => {
      handoffEpoch.current++;
      if (previewTimerRef.current) { clearTimeout(previewTimerRef.current); previewTimerRef.current = undefined; }
      previewEpochRef.current += 1;
      convertEpochRef.current += 1;
      terminateWorker();
      setBusy(false); setInput(""); setOutput(""); setSummary(""); setError("");
      setPreview(null); setPreviewError(""); setConverted(false); setXlsxBytes(null); setBook(null);
    },
    receive: async (entry, context) => {
      const epoch = ++handoffEpoch.current;
      const file = entry.files[0];
      if (entry.files.length !== 1 || !acceptsFile("data-converter", file)) {
        return { status: "rejected", accepted: [], rejected: entry.files.map(item => ({ file: item, reasonCode: "inspection" })) };
      }
      const current = () => !context.signal.aborted && epoch === handoffEpoch.current;
      const nextSource = formatFromExtension(file.name);
      setSource(nextSource);
      setTarget(previous => previous === nextSource ? defaultAlternateTarget(nextSource) : previous);
      setOutput(""); setSummary(""); setError(""); setConverted(false); setXlsxBytes(null);
      const loaded = await loadFile(file, current);
      if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
      return loaded
        ? { status: "accepted", accepted: [file], rejected: [] }
        : { status: "rejected", accepted: [], rejected: [{ file, reasonCode: "read" }] };
    },
  });

  if (initializationError !== undefined) throw initializationError;

  const selectedIndices = preview ? selectedIndicesFrom(preview.headers, hiddenColumns) : [];
  const previewRows = preview ? preview.previewRows : [];
  const previewTotal = preview?.totalRows ?? 0;
  const canSave = Boolean(xlsxBytes || output) && !error;
  const canCopy = Boolean(output) && !error;
  const canSendFormatter = Boolean(output) && !error && (target === "json" || target === "sql" || target === "yaml");
  const canSendCompare = Boolean(output) && !error && fitsHandoffLimit(output);

  return <UtilityPage toolId="data-converter" className="min-[1021px]:pt-2 [&_.ui-page-header]:mb-1">
    <PageHeader intro={<ToolIntro toolId="data-converter" guideSlug="converter" />} eyebrow="DATA CONVERTER" title={t("features:converter.title")} description={t("features:converter.description")} />
    <DataConverterFormatCard
      source={source}
      target={target}
      encoding={encoding}
      flatten={flatten}
      markdownAlign={markdownAlign}
      sqlTable={sqlTable}
      sqlDialect={sqlDialect}
      book={book}
      activeSheet={activeSheet}
      tsvDetected={tsvDetected}
      onSourceChange={(next) => { setSource(next); setTsvDetected(false); if (next === target) setTarget(defaultAlternateTarget(next)); resetForInputChange(); }}
      onTargetChange={(next) => { setTarget(next); setError(""); reserializeIfConverted({ target: next }); }}
      onEncodingChange={setEncoding}
      onFlattenChange={(checked) => { setFlatten(checked); resetForInputChange(); }}
      onMarkdownAlignChange={(next) => { setMarkdownAlign(next); reserializeIfConverted({ markdownAlign: next }); }}
      onSqlTableChange={(next) => { setSqlTable(next); reserializeIfConverted({ sqlTable: next }); }}
      onSqlDialectChange={(next) => { setSqlDialect(next); reserializeIfConverted({ sqlDialect: next }); }}
      onFiles={(files) => { const file = files[0]; if (file) void loadFile(file); }}
      onSheetSelect={loadTableFromSheet}
      onLoadSample={loadSample}
    />
    <div className="grid grid-cols-2 items-stretch gap-[15px] max-[620px]:grid-cols-1" data-testid="data-converter-editors">
      <UtilitySectionCard title={t("features:converter.input")} description={t("common:format.characters", { count: input.length })} className="flex min-w-0 flex-col p-2 [&_.ui-section-heading]:mb-1 [&_.ui-section-heading>div]:flex [&_.ui-section-heading>div]:flex-wrap [&_.ui-section-heading>div]:items-baseline [&_.ui-section-heading>div]:gap-2 [&_.ui-section-heading_p]:mt-0">
        <UtilityTextarea className={`${pairedEditorClassName} font-mono text-sm [tab-size:2]`} data-testid="data-converter-input" aria-label={t("features:converter.input")} spellCheck={false} value={input} onChange={(event) => handleInputChange(event.target.value)} onKeyDown={onInputKeyDown} placeholder={t("features:converter.placeholder")} />
        <div className="invisible mt-[11px] min-h-[40px]" aria-hidden="true" />
      </UtilitySectionCard>
      <UtilitySectionCard title={t("features:converter.result")} description={error || summary} className="flex min-w-0 flex-col p-2 [&_.ui-section-heading]:mb-1 [&_.ui-section-heading>div]:flex [&_.ui-section-heading>div]:flex-wrap [&_.ui-section-heading>div]:items-baseline [&_.ui-section-heading>div]:gap-2 [&_.ui-section-heading_p]:mt-0">
        <UtilityTextarea className={`${pairedEditorClassName} font-mono text-sm [tab-size:2]`} data-testid="data-converter-output" aria-label={t("features:converter.result")} aria-invalid={Boolean(error)} spellCheck={false} readOnly value={error || output || (xlsxBytes ? t("features:converter.xlsxReady") : "")} />
        <div className="mt-[11px] flex min-h-[40px] flex-wrap items-center gap-2">
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!canCopy} onClick={() => void navigator.clipboard.writeText(output).then(() => setCompletedKey(value => (value ?? 0) + 1)).catch(() => {})}><Copy size={16} /> {t("features:converter.copy")}</Button>
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!canSave} onClick={download}><Download size={16} /> {t("features:converter.save")}</Button>
        </div>
      </UtilitySectionCard>
    </div>
    <div className="mt-[11px] flex flex-wrap items-center gap-2">
      <div className="w-[220px] max-w-full shrink-0"><PrimaryButton accent="green" disabled={!input || source === target} loading={busy} onClick={convert}><Table2 size={18} /> {t("features:converter.convert")}</PrimaryButton></div>
      <span className="text-[13px] font-medium text-muted-foreground">{t("features:converter.shortcutHint", { shortcut })}</span>
    </div>
    {completedKey !== null && <PostActionRetentionBar toolId="data-converter" completedKey={completedKey} className="mt-[11px] mb-[11px] rounded-xl border border-border" />}
    <DataConverterPreviewCard
      preview={preview}
      previewError={previewError}
      hiddenColumns={hiddenColumns}
      sort={sort}
      selectedIndices={selectedIndices}
      previewRows={previewRows}
      previewTotal={previewTotal}
      onToggleColumn={toggleColumn}
      onToggleSort={toggleSort}
    />
    {canSendFormatter || canSendCompare ? <UtilitySectionCard title={t("features:converter.handoffTitle")}>
      <div className="flex flex-wrap items-center gap-2">
        {canSendFormatter && <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={sendFormatter}><Send size={16} /> {t("features:converter.sendFormatter")}</Button>}
        {canSendCompare && <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={sendCompare}><Send size={16} /> {t("features:converter.sendCompare")}</Button>}
      </div>
    </UtilitySectionCard> : null}
    <ToolGuideWrapper slug="converter" />
  </UtilityPage>;
}


