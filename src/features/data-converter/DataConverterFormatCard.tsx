import { ArrowRightLeft, FileJson, FileUp, Table2 } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { FileInput } from "../../components/FileDropProvider";
import { ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { UtilityField, UtilityInput, UtilityNotice, UtilitySectionCard, UtilitySelect } from "../../components/UtilitySurface";
import type { SpreadsheetBookData } from "../spreadsheet-core/inputAdapter";
import type { MarkdownAlign, SqlDialect, TableInputFormat, TableOutputFormat } from "./dataConverterCore.ts";
import { INPUT_FORMATS, OUTPUT_FORMATS, type TextEncoding } from "./dataConverterHelpers.ts";

const FILE_ACCEPT = ".csv,.tsv,.json,.jsonl,.ndjson,.html,.htm,.md,.yaml,.yml,.xlsx,.xls";

interface DataConverterFormatCardProps {
  source: TableInputFormat;
  target: TableOutputFormat;
  encoding: TextEncoding;
  flatten: boolean;
  markdownAlign: MarkdownAlign;
  sqlTable: string;
  sqlDialect: SqlDialect;
  book: SpreadsheetBookData | null;
  activeSheet: string;
  tsvDetected: boolean;
  onSourceChange: (value: TableInputFormat) => void;
  onTargetChange: (value: TableOutputFormat) => void;
  onEncodingChange: (value: TextEncoding) => void;
  onFlattenChange: (checked: boolean) => void;
  onMarkdownAlignChange: (value: MarkdownAlign) => void;
  onSqlTableChange: (value: string) => void;
  onSqlDialectChange: (value: SqlDialect) => void;
  onFiles: (files: File[]) => void;
  onSheetSelect: (currentBook: SpreadsheetBookData, sheetName: string) => void;
  onLoadSample: () => void;
}

export function formatLabel(value: string, t: (key: string) => string): string {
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

export function FormatSelect({ label, value, options, onChange, labelFor }: { label: string; value: string; options: readonly string[]; onChange: (value: string) => void; labelFor: (value: string) => string }) {
  return <label className="flex min-w-0 items-center gap-2 text-[13px] font-bold text-muted-foreground"><span className="shrink-0">{label}</span><span className="relative min-w-[140px] flex-1 max-[620px]:min-w-0"><UtilitySelect className="appearance-none pr-9" value={value} onChange={(event) => onChange(event.target.value)}>{options.map((option) => <option key={option} value={option}>{labelFor(option)}</option>)}</UtilitySelect>{value === "json" || value === "jsonl" ? <FileJson className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-green-700 dark:text-green-400" size={17} /> : <Table2 className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-green-700 dark:text-green-400" size={17} />}</span></label>;
}

export function DataConverterFormatCard({
  source,
  target,
  encoding,
  flatten,
  markdownAlign,
  sqlTable,
  sqlDialect,
  book,
  activeSheet,
  tsvDetected,
  onSourceChange,
  onTargetChange,
  onEncodingChange,
  onFlattenChange,
  onMarkdownAlignChange,
  onSqlTableChange,
  onSqlDialectChange,
  onFiles,
  onSheetSelect,
  onLoadSample,
}: DataConverterFormatCardProps) {
  const { t } = useTranslation(["features", "common"]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const labelFor = (value: string) => formatLabel(value, t as unknown as (key: string) => string);
  return (
    <UtilitySectionCard title={t("features:converter.formats")} className="p-2 [&_.ui-section-heading]:sr-only">
      <div className="grid gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="grid min-w-[min(100%,460px)] flex-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 max-[620px]:min-w-0 max-[620px]:grid-cols-1" data-testid="converter-route">
            <FormatSelect label={t("features:converter.source")} value={source} options={INPUT_FORMATS} onChange={(value) => onSourceChange(value as TableInputFormat)} labelFor={labelFor} />
            <ArrowRightLeft className="max-[620px]:mx-auto max-[620px]:rotate-90" size={20} />
            <FormatSelect label={t("features:converter.target")} value={target} options={OUTPUT_FORMATS} onChange={(value) => onTargetChange(value as TableOutputFormat)} labelFor={labelFor} />
          </div>
          <div className="flex shrink-0 items-center gap-2 max-[620px]:w-full max-[620px]:flex-col max-[620px]:items-stretch" data-ui-component="file-drop-zone">
            <FileInput ref={fileInputRef} tabIndex={-1} className="sr-only" type="file" accept={FILE_ACCEPT} onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; if (files.length) onFiles(files); }} />
            <Button type="button" variant="secondary" size="lg" className="h-10 rounded-2xl font-bold max-[620px]:w-full" onClick={() => fileInputRef.current?.click()}><FileUp size={16} /> {t("features:converter.loadFile")}</Button>
            <Button type="button" variant="secondary" size="lg" className="h-10 rounded-2xl font-bold max-[620px]:w-full" onClick={onLoadSample}><Table2 size={16} /> {t("features:converter.sample")}</Button>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {(source === "csv" || source === "tsv") && <UtilityField className="w-auto max-w-full flex-row items-center gap-2 max-[620px]:w-full max-[620px]:flex-col max-[620px]:items-stretch"><span className="shrink-0">{t("features:converter.encoding")}</span><UtilitySelect className="w-auto max-w-full max-[620px]:w-full" value={encoding} onChange={(event) => onEncodingChange(event.target.value as TextEncoding)}><option value="auto">{t("features:converter.encodingAuto")}</option><option value="utf-8">UTF-8</option><option value="euc-kr">CP949 / EUC-KR</option></UtilitySelect></UtilityField>}
          <div className="min-w-[220px] flex-1 overflow-hidden rounded-xl border border-border bg-background [&_[data-ui-component=toggle-row]]:min-h-10 [&_[data-ui-component=toggle-row]]:px-3 [&_[data-ui-component=toggle-row]]:py-1">
            <ToggleRow label={t("features:converter.flatten")} checked={flatten} onChange={onFlattenChange} />
          </div>
          {target === "markdown" && <UtilityField className="w-[min(100%,220px)]"><span>{t("features:converter.alignLabel")}</span><UtilitySelect value={markdownAlign} onChange={(event) => onMarkdownAlignChange(event.target.value as MarkdownAlign)}><option value="left">{t("features:converter.alignLeft")}</option><option value="center">{t("features:converter.alignCenter")}</option><option value="right">{t("features:converter.alignRight")}</option></UtilitySelect></UtilityField>}
          {target === "sql" && <div className="grid min-w-[240px] flex-1 gap-2 sm:grid-cols-2"><UtilityField><span>{t("features:converter.sqlTable")}</span><UtilityInput value={sqlTable} onChange={(event) => onSqlTableChange(event.target.value)} placeholder="table_name" /></UtilityField><UtilityField><span>{t("features:converter.sqlDialect")}</span><UtilitySelect value={sqlDialect} onChange={(event) => onSqlDialectChange(event.target.value as SqlDialect)}><option value="postgresql">{t("features:converter.dialectPostgresql")}</option><option value="mysql">{t("features:converter.dialectMysql")}</option><option value="sqlite">{t("features:converter.dialectSqlite")}</option></UtilitySelect></UtilityField></div>}
        </div>
      </div>
      {book && book.sheets.length > 1 && <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label={t("features:converter.sheetSelect")}>
        <span className="text-[13px] font-bold text-muted-foreground">{t("features:converter.sheetSelect")}</span>
        {book.sheets.map((sheet) => <Button key={sheet.name} type="button" variant={sheet.name === activeSheet ? "default" : "secondary"} size="sm" className="min-h-9 rounded-xl font-bold" aria-pressed={sheet.name === activeSheet} onClick={() => onSheetSelect(book, sheet.name)}>{sheet.name}</Button>)}
      </div>}
      {tsvDetected && <UtilityNotice kind="success" role="status" data-testid="tsv-detected" className="mt-2"><span>{t("features:converter.tsvDetected")}</span></UtilityNotice>}
    </UtilitySectionCard>
  );
}
