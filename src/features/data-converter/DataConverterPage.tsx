import { ToolIntro } from "../../components/ToolIntro";
import { ArrowRightLeft, ArrowUpDown, Copy, Download, FileJson, Send, Table2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { FileDropZone, PageHeader, PrimaryButton, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { useMemoryHandoff } from "../../components/AppShell";
import { acceptsFile } from "../../app/fileAccepts";
import { MAX_HANDOFF_TEXT_BYTES } from "../../app/memoryHandoff";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import {
  pairedEditorClassName,
  UtilityField,
  UtilityInput,
  UtilityNotice,
  UtilityPage,
  UtilitySectionCard,
  UtilitySelect,
  UtilityTextarea,
} from "../../components/UtilitySurface";
import type { SpreadsheetBookData, SpreadsheetSheetData } from "../spreadsheet-core/inputAdapter";
import {
  applyColumnSelection,
  detectTabDelimited,
  parseTable,
  serializeTable,
  serializeXlsx,
  sortTableRows,
  type MarkdownAlign,
  type SqlDialect,
  type TableData,
  type TableInputFormat,
  type TableOutputFormat,
} from "./dataConverterCore";

type TextEncoding = "auto" | "utf-8" | "euc-kr";
type SortDirection = "ascending" | "descending" | null;
interface SortState { column: number | null; direction: SortDirection; }

const INPUT_FORMATS: TableInputFormat[] = ["csv", "tsv", "json", "jsonl", "html", "markdown", "yaml"];
const OUTPUT_FORMATS: TableOutputFormat[] = ["csv", "tsv", "json", "jsonl", "html", "markdown", "yaml", "sql", "xlsx"];
const SAMPLE_CSV = "order_id,product,quantity,amount\n1001,Notebook,2,24000\n1002,Keyboard,1,59000\n1003,Mouse,3,36000\n1004,Monitor,1,210000";

function formatFromExtension(name: string): TableInputFormat {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "tsv") return "tsv";
  if (extension === "json") return "json";
  if (extension === "jsonl" || extension === "ndjson") return "jsonl";
  if (extension === "html" || extension === "htm") return "html";
  if (extension === "md" || extension === "markdown") return "markdown";
  if (extension === "yaml" || extension === "yml") return "yaml";
  return "csv";
}

function defaultAlternateTarget(source: TableInputFormat): TableOutputFormat {
  return source === "csv" ? "json" : "csv";
}

function sheetToTable(sheet: SpreadsheetSheetData): TableData {
  const rowsCount = Math.max(1, sheet.rowCount);
  const columnsCount = Math.max(1, sheet.columnCount);
  const matrix: string[][] = Array.from({ length: rowsCount }, () => Array.from({ length: columnsCount }, () => ""));
  for (const cell of sheet.cells) {
    if (cell.row < 1 || cell.row > rowsCount || cell.column < 1 || cell.column > columnsCount) continue;
    matrix[cell.row - 1][cell.column - 1] = cell.displayValue ?? (cell.value === null || cell.value === undefined ? "" : String(cell.value));
  }
  const headers = matrix[0].map((value, index) => value || `Column ${index + 1}`);
  return { headers, rows: matrix.slice(1), warnings: [] };
}

function selectedIndicesFor(table: TableData, hidden: Set<number>): number[] {
  return table.headers.map((_, index) => index).filter((index) => !hidden.has(index));
}

function deriveTable(table: TableData, hidden: Set<number>, sort: SortState): TableData {
  const selected = selectedIndicesFor(table, hidden);
  const filtered = applyColumnSelection(table, selected);
  const sortIndex = sort.column === null ? -1 : selected.indexOf(sort.column);
  return sortTableRows(filtered, sortIndex >= 0 ? sortIndex : null, sort.direction);
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function DataConverterPage() {
  const { t, i18n } = useTranslation(["features", "common"]);
  const korean = i18n.language !== "en";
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
  const [table, setTable] = useState<TableData | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [hiddenColumns, setHiddenColumns] = useState<Set<number>>(() => new Set());
  const [sort, setSort] = useState<SortState>({ column: null, direction: null });
  const [converted, setConverted] = useState(false);
  const [convertedWarnings, setConvertedWarnings] = useState<string[]>([]);
  const [xlsxBytes, setXlsxBytes] = useState<Uint8Array | null>(null);
  const [tsvDetected, setTsvDetected] = useState(false);
  const [dropFiles, setDropFiles] = useState<File[]>([]);
  const [book, setBook] = useState<SpreadsheetBookData | null>(null);
  const [activeSheet, setActiveSheet] = useState("");
  const [initializationError, setInitializationError] = useState<unknown>();
  const workerRef = useRef<Worker | undefined>(undefined);
  const parseEpoch = useRef(0);
  const outputEpoch = useRef(0);
  const sender = useMemoryHandoff();

  useEffect(() => () => workerRef.current?.terminate(), []);

  useEffect(() => {
    const epoch = ++parseEpoch.current;
    if (!input.trim()) { setTable(null); setPreviewError(""); return; }
    void parseTable(source, input, { korean, flatten })
      .then((parsed) => {
        if (epoch !== parseEpoch.current) return;
        setTable(parsed);
        setHiddenColumns(new Set());
        setSort({ column: null, direction: null });
        setPreviewError("");
      })
      .catch((reason: unknown) => {
        if (epoch !== parseEpoch.current) return;
        setTable(null);
        setHiddenColumns(new Set());
        setSort({ column: null, direction: null });
        setPreviewError(reason instanceof Error ? reason.message : t("features:converter.previewError"));
      });
  }, [input, source, flatten, korean, t]);

  const derivedTable = useMemo(() => table ? deriveTable(table, hiddenColumns, sort) : null, [table, hiddenColumns, sort]);

  useEffect(() => {
    if (!converted || !derivedTable) return;
    const epoch = ++outputEpoch.current;
    const run = async () => {
      try {
        if (target === "xlsx") {
          const bytes = await serializeXlsx(derivedTable.headers, derivedTable.rows);
          if (epoch !== outputEpoch.current) return;
          setXlsxBytes(bytes);
          setOutput("");
        } else {
          const text = serializeTable(target, derivedTable.headers, derivedTable.rows, { align: markdownAlign, sqlTable, sqlDialect });
          if (epoch !== outputEpoch.current) return;
          setXlsxBytes(null);
          setOutput(text);
        }
        setError("");
        const base = t("features:converter.summary", { rows: derivedTable.rows.length.toLocaleString(i18n.language), columns: derivedTable.headers.length.toLocaleString(i18n.language) });
        setSummary([base, ...convertedWarnings].join(" · "));
      } catch (reason) {
        if (epoch !== outputEpoch.current) return;
        setError(reason instanceof Error ? reason.message : t("common:recovery.operationFailed"));
      }
    };
    void run();
  }, [converted, derivedTable, target, markdownAlign, sqlTable, sqlDialect, convertedWarnings, t, i18n.language]);

  const resetOutput = () => {
    setConverted(false);
    setOutput("");
    setXlsxBytes(null);
    setSummary("");
    setError("");
    setConvertedWarnings([]);
  };

  const loadTableFromSheet = (currentBook: SpreadsheetBookData, sheetName: string) => {
    const sheet = currentBook.sheets.find((item) => item.name === sheetName) ?? currentBook.sheets[0];
    if (!sheet) return;
    const sheetTable = sheetToTable(sheet);
    const text = serializeTable("tsv", sheetTable.headers, sheetTable.rows);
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
        setDropFiles([file]);
        const first = parsedBook.sheets[0];
        if (first) {
          const sheetTable = sheetToTable(first);
          const text = serializeTable("tsv", sheetTable.headers, sheetTable.rows);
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
      setDropFiles([file]);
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
    workerRef.current?.terminate();
    setBusy(true);
    setError("");
    let worker: Worker;
    try {
      worker = new Worker(new URL("./data-converter.worker.ts", import.meta.url), { type: "module" });
    } catch (reason) {
      setBusy(false);
      setInitializationError(reason);
      return;
    }
    workerRef.current = worker;
    const finish = () => {
      setBusy(false);
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = undefined;
    };
    worker.onmessage = (event) => {
      if (event.data.type === "error") {
        setError(event.data.message);
        setOutput("");
        setXlsxBytes(null);
        setConverted(false);
      } else {
        if (target === "xlsx" && event.data.bytes) {
          setXlsxBytes(new Uint8Array(event.data.bytes as ArrayBuffer));
          setOutput("");
        } else {
          setXlsxBytes(null);
          setOutput(event.data.result);
        }
        const warnings = (event.data.warnings || []) as string[];
        const base = t("features:converter.summary", { rows: event.data.rows.toLocaleString(i18n.language), columns: event.data.columns.toLocaleString(i18n.language) });
        setSummary([base, ...warnings].join(" · "));
        setConvertedWarnings(warnings);
        setConverted(true);
      }
      finish();
    };
    worker.onerror = worker.onmessageerror = () => {
      setError(t("common:recovery.operationFailed"));
      setOutput("");
      setXlsxBytes(null);
      setConverted(false);
      finish();
    };
    const selectedColumns = table ? selectedIndicesFor(table, hiddenColumns) : undefined;
    const sortIndex = table && sort.column !== null && selectedColumns ? selectedColumns.indexOf(sort.column) : -1;
    try {
      worker.postMessage({
        source,
        target,
        text: input,
        language: i18n.language,
        options: { flatten },
        serializeOptions: { align: markdownAlign, sqlTable, sqlDialect },
        selectedColumns,
        sort: sortIndex >= 0 ? { column: sortIndex, direction: sort.direction } : undefined,
      });
    } catch (reason) {
      worker.terminate();
      workerRef.current = undefined;
      setBusy(false);
      setInitializationError(reason);
    }
  };

  const loadSample = async () => {
    setBusy(true);
    resetOutput();
    setBook(null);
    setActiveSheet("");
    setDropFiles([]);
    setFlatten(false);
    setHiddenColumns(new Set());
    setSort({ column: null, direction: null });
    setTsvDetected(false);
    setInput(SAMPLE_CSV);
    setSource("csv");
    setTarget("json");
    try {
      const parsed = await parseTable("csv", SAMPLE_CSV, { korean, flatten: false });
      setTable(parsed);
      const derived = deriveTable(parsed, new Set(), { column: null, direction: null });
      const text = serializeTable("json", derived.headers, derived.rows);
      setOutput(text);
      setXlsxBytes(null);
      const base = t("features:converter.summary", { rows: derived.rows.length.toLocaleString(i18n.language), columns: derived.headers.length.toLocaleString(i18n.language) });
      setSummary([base, ...parsed.warnings].join(" · "));
      setConvertedWarnings(parsed.warnings);
      setConverted(true);
      setPreviewError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("features:converter.workerError"));
    } finally {
      setBusy(false);
    }
  };

  const toggleColumn = (index: number) => {
    setHiddenColumns((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const toggleSort = (index: number) => {
    setSort((previous) => {
      if (previous.column !== index) return { column: index, direction: "ascending" };
      if (previous.direction === "ascending") return { column: index, direction: "descending" };
      return { column: null, direction: null };
    });
  };

  const download = () => {
    if (target === "xlsx" && xlsxBytes) {
      const url = URL.createObjectURL(new Blob([xlsxBytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "worklazy-table.xlsx";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
      return;
    }
    const mime = target === "json" || target === "jsonl" ? "application/json" : target === "html" ? "text/html" : target === "markdown" ? "text/markdown" : target === "yaml" ? "text/yaml" : target === "sql" ? "text/plain" : "text/csv";
    const extension = target === "markdown" ? "md" : target;
    const url = URL.createObjectURL(new Blob([target === "csv" ? `\uFEFF${output}` : output], { type: `${mime};charset=utf-8` }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `worklazy-table.${extension}`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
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
    if (!output || utf8Bytes(output) > MAX_HANDOFF_TEXT_BYTES) return;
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
      workerRef.current?.terminate(); workerRef.current = undefined;
      setBusy(false); setInput(""); setOutput(""); setSummary(""); setError("");
      setTable(null); setPreviewError(""); setConverted(false); setXlsxBytes(null); setBook(null);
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

  const previewRows = derivedTable ? derivedTable.rows.slice(0, 100) : [];
  const previewTotal = derivedTable?.rows.length ?? 0;
  const canSave = Boolean(xlsxBytes || output) && !error;
  const canCopy = Boolean(output) && !error;
  const canSendFormatter = Boolean(output) && !error && (target === "json" || target === "sql" || target === "yaml");
  const canSendCompare = Boolean(output) && !error && utf8Bytes(output) <= MAX_HANDOFF_TEXT_BYTES;

  return <UtilityPage toolId="data-converter">
    <PageHeader intro={<ToolIntro toolId="data-converter" guideSlug="converter" />} eyebrow="DATA CONVERTER" title={t("features:converter.title")} description={t("features:converter.description")} />
    <UtilitySectionCard title={t("features:converter.formats")}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-3 max-[620px]:grid-cols-1" data-testid="converter-route">
        <FormatSelect label={t("features:converter.source")} value={source} options={INPUT_FORMATS} onChange={(value) => { const next = value as TableInputFormat; setSource(next); setTsvDetected(false); if (next === target) setTarget(defaultAlternateTarget(next)); resetForInputChange(); }} labelFor={(value) => formatLabel(value, t as unknown as (key: string) => string)} />
        <ArrowRightLeft className="max-[620px]:mx-auto max-[620px]:rotate-90" size={22} />
        <FormatSelect label={t("features:converter.target")} value={target} options={OUTPUT_FORMATS} onChange={(value) => { setTarget(value as TableOutputFormat); setError(""); }} labelFor={(value) => formatLabel(value, t as unknown as (key: string) => string)} />
      </div>
      <div className="mt-3 flex items-end gap-3 max-[620px]:flex-col max-[620px]:items-stretch">
        <div className="min-w-0 flex-1">
          <FileDropZone
            label={t("features:converter.loadFile")}
            hint={t("features:converter.dropHint")}
            accept=".csv,.tsv,.json,.jsonl,.ndjson,.html,.htm,.md,.yaml,.yml,.xlsx,.xls"
            files={dropFiles}
            accent="green"
            onFiles={(files) => { const file = files[0]; if (file) void loadFile(file); }}
          />
        </div>
        <Button type="button" variant="secondary" size="lg" className="h-10 shrink-0 rounded-2xl font-bold max-[620px]:w-full" onClick={() => void loadSample()}><Table2 size={16} /> {t("features:converter.sample")}</Button>
      </div>
      {book && book.sheets.length > 1 && <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label={t("features:converter.sheetSelect")}>
        <span className="text-[13px] font-bold text-muted-foreground">{t("features:converter.sheetSelect")}</span>
        {book.sheets.map((sheet) => <Button key={sheet.name} type="button" variant={sheet.name === activeSheet ? "default" : "secondary"} size="sm" className="min-h-9 rounded-xl font-bold" aria-pressed={sheet.name === activeSheet} onClick={() => loadTableFromSheet(book, sheet.name)}>{sheet.name}</Button>)}
      </div>}
      {(source === "csv" || source === "tsv") && <UtilityField className="mt-3 max-w-[320px]"><span>{t("features:converter.encoding")}</span><UtilitySelect value={encoding} onChange={(event) => setEncoding(event.target.value as TextEncoding)}><option value="auto">{t("features:converter.encodingAuto")}</option><option value="utf-8">UTF-8</option><option value="euc-kr">CP949 / EUC-KR</option></UtilitySelect></UtilityField>}
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <ToggleRow label={t("features:converter.flatten")} checked={flatten} onChange={(checked) => { setFlatten(checked); resetForInputChange(); }} />
        {target === "markdown" && <UtilityField><span>{t("features:converter.alignLabel")}</span><UtilitySelect value={markdownAlign} onChange={(event) => setMarkdownAlign(event.target.value as MarkdownAlign)}><option value="left">{t("features:converter.alignLeft")}</option><option value="center">{t("features:converter.alignCenter")}</option><option value="right">{t("features:converter.alignRight")}</option></UtilitySelect></UtilityField>}
        {target === "sql" && <div className="grid gap-3 sm:grid-cols-2"><UtilityField><span>{t("features:converter.sqlTable")}</span><UtilityInput value={sqlTable} onChange={(event) => setSqlTable(event.target.value)} placeholder="table_name" /></UtilityField><UtilityField><span>{t("features:converter.sqlDialect")}</span><UtilitySelect value={sqlDialect} onChange={(event) => setSqlDialect(event.target.value as SqlDialect)}><option value="postgresql">{t("features:converter.dialectPostgresql")}</option><option value="mysql">{t("features:converter.dialectMysql")}</option><option value="sqlite">{t("features:converter.dialectSqlite")}</option></UtilitySelect></UtilityField></div>}
      </div>
      {tsvDetected && <UtilityNotice kind="success" role="status" data-testid="tsv-detected" className="mt-3"><span>{t("features:converter.tsvDetected")}</span></UtilityNotice>}
    </UtilitySectionCard>
    <div className="grid grid-cols-2 items-stretch gap-[15px] max-[620px]:grid-cols-1" data-testid="data-converter-editors">
      <UtilitySectionCard title={t("features:converter.input")} description={t("common:format.characters", { count: input.length })} className="flex min-w-0 flex-col">
        <UtilityTextarea className={`${pairedEditorClassName} font-mono text-sm [tab-size:2]`} data-testid="data-converter-input" aria-label={t("features:converter.input")} value={input} onChange={(event) => handleInputChange(event.target.value)} placeholder={t("features:converter.placeholder")} />
        <div className="invisible mt-[11px] min-h-[40px]" aria-hidden="true" />
      </UtilitySectionCard>
      <UtilitySectionCard title={t("features:converter.result")} description={error || summary} className="flex min-w-0 flex-col">
        <UtilityTextarea className={`${pairedEditorClassName} font-mono text-sm [tab-size:2]`} data-testid="data-converter-output" aria-label={t("features:converter.result")} aria-invalid={Boolean(error)} readOnly value={error || output || (xlsxBytes ? t("features:converter.xlsxReady") : "")} />
        <div className="mt-[11px] flex min-h-[40px] flex-wrap items-center gap-2">
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!canCopy} onClick={() => void navigator.clipboard.writeText(output)}><Copy size={16} /> {t("features:converter.copy")}</Button>
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!canSave} onClick={download}><Download size={16} /> {t("features:converter.save")}</Button>
        </div>
      </UtilitySectionCard>
    </div>
    <div className="mt-[11px]"><PrimaryButton accent="green" disabled={!input || source === target} loading={busy} onClick={convert}><Table2 size={18} /> {t("features:converter.convert")}</PrimaryButton></div>
    <UtilitySectionCard className="mt-[15px]" title={t("features:converter.previewTitle")}>
      {previewError ? <UtilityNotice kind="error" role="alert"><span>{previewError}</span></UtilityNotice>
        : !table ? <p className="text-sm text-muted-foreground">{t("features:converter.previewEmpty")}</p>
          : <>
            <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label={t("features:converter.columnsLabel")}>
              {table.headers.map((header, index) => <label key={`${header}-${index}`} className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-xl border border-border bg-background px-3 text-sm font-semibold">
                <input type="checkbox" className="size-4" style={{ accentColor: "var(--brand-on-bg)" }} checked={!hiddenColumns.has(index)} onChange={() => toggleColumn(index)} aria-label={t("features:converter.includeColumn", { name: header || `${index + 1}` })} />
                <span className="max-w-[180px] truncate">{header || `${index + 1}`}</span>
              </label>)}
            </div>
            {previewRows.length === 0 ? <p className="text-sm text-muted-foreground">{t("features:converter.noRows")}</p>
              : <div className="min-w-0 overflow-x-auto">
                <table className="w-full min-w-max border-collapse text-left text-sm">
                  <thead>
                    <tr>
                      {derivedTable?.headers.map((header, index) => {
                        const originalIndex = selectedIndicesFor(table, hiddenColumns)[index];
                        const activeSort = sort.column === originalIndex ? sort.direction : null;
                        return <th key={`${header}-${index}`} scope="col" aria-sort={activeSort ?? "none"} className="border-b border-border bg-muted/50 p-0">
                          <button type="button" className="flex min-h-10 w-full items-center gap-1.5 px-3 py-2 text-left font-bold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => toggleSort(originalIndex)} aria-label={t("features:converter.sortColumn", { name: header })}>
                            <span>{header}</span>
                            <ArrowUpDown size={14} className={activeSort ? "text-primary" : "text-muted-foreground"} aria-hidden="true" />
                            {activeSort && <span className="sr-only">{activeSort === "ascending" ? t("features:converter.sortedAsc") : t("features:converter.sortedDesc")}</span>}
                          </button>
                        </th>;
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {previewRows.map((row, rowIndex) => <tr key={rowIndex} className="border-b border-border/60 last:border-b-0">
                      {row.map((cell, cellIndex) => <td key={cellIndex} className="max-w-[280px] truncate px-3 py-2 align-top">{cell}</td>)}
                    </tr>)}
                  </tbody>
                </table>
              </div>}
            <p className="mt-2 text-xs font-semibold text-muted-foreground">{t("features:converter.previewRows", { shown: Math.min(100, previewTotal).toLocaleString(i18n.language), total: previewTotal.toLocaleString(i18n.language) })}</p>
          </>}
    </UtilitySectionCard>
    {canSendFormatter || canSendCompare ? <UtilitySectionCard title={t("features:converter.handoffTitle")}>
      <div className="flex flex-wrap items-center gap-2">
        {canSendFormatter && <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={sendFormatter}><Send size={16} /> {t("features:converter.sendFormatter")}</Button>}
        {canSendCompare && <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={sendCompare}><Send size={16} /> {t("features:converter.sendCompare")}</Button>}
      </div>
    </UtilitySectionCard> : null}
    <ToolGuideWrapper slug="converter" />
  </UtilityPage>;
}

function formatLabel(value: string, t: (key: string) => string): string {
  if (value === "csv") return "CSV";
  if (value === "tsv") return "TSV";
  if (value === "json") return "JSON";
  if (value === "jsonl") return t("features:converter.jsonl");
  if (value === "html") return t("features:converter.html");
  if (value === "markdown") return t("features:converter.markdown");
  if (value === "yaml") return t("features:converter.yaml");
  if (value === "sql") return t("features:converter.sql");
  if (value === "xlsx") return t("features:converter.xlsx");
  return value;
}

function FormatSelect({ label, value, options, onChange, labelFor }: { label: string; value: string; options: readonly string[]; onChange: (value: string) => void; labelFor: (value: string) => string }) {
  return <UtilityField className="relative"><span>{label}</span><UtilitySelect className="appearance-none pr-10" value={value} onChange={(event) => onChange(event.target.value)}>{options.map((option) => <option key={option} value={option}>{labelFor(option)}</option>)}</UtilitySelect>{value === "json" || value === "jsonl" ? <FileJson className="pointer-events-none absolute right-[11px] bottom-[11px] text-green-700 dark:text-green-400" size={18} /> : <Table2 className="pointer-events-none absolute right-[11px] bottom-[11px] text-green-700 dark:text-green-400" size={18} />}</UtilityField>;
}

function decodeText(buffer: ArrayBuffer, encoding: TextEncoding) {
  if (encoding !== "auto") return new TextDecoder(encoding, { fatal: true }).decode(buffer);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
  catch { return new TextDecoder("euc-kr", { fatal: true }).decode(buffer); }
}

export {};
