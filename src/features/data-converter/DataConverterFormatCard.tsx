import { ArrowRightLeft, FileJson, Table2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { FileDropZone, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { UtilityField, UtilityInput, UtilityNotice, UtilitySectionCard, UtilitySelect } from "../../components/UtilitySurface";
import type { SpreadsheetBookData } from "../spreadsheet-core/inputAdapter";
import type { MarkdownAlign, SqlDialect, TableInputFormat, TableOutputFormat } from "./dataConverterCore.ts";
import { INPUT_FORMATS, OUTPUT_FORMATS, type TextEncoding } from "./dataConverterHelpers.ts";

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
  dropFiles: File[];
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
  return <UtilityField className="relative"><span>{label}</span><UtilitySelect className="appearance-none pr-10" value={value} onChange={(event) => onChange(event.target.value)}>{options.map((option) => <option key={option} value={option}>{labelFor(option)}</option>)}</UtilitySelect>{value === "json" || value === "jsonl" ? <FileJson className="pointer-events-none absolute right-[11px] bottom-[11px] text-green-700 dark:text-green-400" size={18} /> : <Table2 className="pointer-events-none absolute right-[11px] bottom-[11px] text-green-700 dark:text-green-400" size={18} />}</UtilityField>;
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
  dropFiles,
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
  const labelFor = (value: string) => formatLabel(value, t as unknown as (key: string) => string);
  return (
    <UtilitySectionCard title={t("features:converter.formats")}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-3 max-[620px]:grid-cols-1" data-testid="converter-route">
        <FormatSelect label={t("features:converter.source")} value={source} options={INPUT_FORMATS} onChange={(value) => onSourceChange(value as TableInputFormat)} labelFor={labelFor} />
        <ArrowRightLeft className="max-[620px]:mx-auto max-[620px]:rotate-90" size={22} />
        <FormatSelect label={t("features:converter.target")} value={target} options={OUTPUT_FORMATS} onChange={(value) => onTargetChange(value as TableOutputFormat)} labelFor={labelFor} />
      </div>
      <div className="mt-3 flex items-end gap-3 max-[620px]:flex-col max-[620px]:items-stretch">
        <div className="min-w-0 flex-1">
          <FileDropZone
            label={t("features:converter.loadFile")}
            hint={t("features:converter.dropHint")}
            accept=".csv,.tsv,.json,.jsonl,.ndjson,.html,.htm,.md,.yaml,.yml,.xlsx,.xls"
            files={dropFiles}
            accent="green"
            onFiles={onFiles}
          />
        </div>
        <Button type="button" variant="secondary" size="lg" className="h-10 shrink-0 rounded-2xl font-bold max-[620px]:w-full" onClick={onLoadSample}><Table2 size={16} /> {t("features:converter.sample")}</Button>
      </div>
      {book && book.sheets.length > 1 && <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label={t("features:converter.sheetSelect")}>
        <span className="text-[13px] font-bold text-muted-foreground">{t("features:converter.sheetSelect")}</span>
        {book.sheets.map((sheet) => <Button key={sheet.name} type="button" variant={sheet.name === activeSheet ? "default" : "secondary"} size="sm" className="min-h-9 rounded-xl font-bold" aria-pressed={sheet.name === activeSheet} onClick={() => onSheetSelect(book, sheet.name)}>{sheet.name}</Button>)}
      </div>}
      {(source === "csv" || source === "tsv") && <UtilityField className="mt-3 max-w-[320px]"><span>{t("features:converter.encoding")}</span><UtilitySelect value={encoding} onChange={(event) => onEncodingChange(event.target.value as TextEncoding)}><option value="auto">{t("features:converter.encodingAuto")}</option><option value="utf-8">UTF-8</option><option value="euc-kr">CP949 / EUC-KR</option></UtilitySelect></UtilityField>}
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <ToggleRow label={t("features:converter.flatten")} checked={flatten} onChange={onFlattenChange} />
        {target === "markdown" && <UtilityField><span>{t("features:converter.alignLabel")}</span><UtilitySelect value={markdownAlign} onChange={(event) => onMarkdownAlignChange(event.target.value as MarkdownAlign)}><option value="left">{t("features:converter.alignLeft")}</option><option value="center">{t("features:converter.alignCenter")}</option><option value="right">{t("features:converter.alignRight")}</option></UtilitySelect></UtilityField>}
        {target === "sql" && <div className="grid gap-3 sm:grid-cols-2"><UtilityField><span>{t("features:converter.sqlTable")}</span><UtilityInput value={sqlTable} onChange={(event) => onSqlTableChange(event.target.value)} placeholder="table_name" /></UtilityField><UtilityField><span>{t("features:converter.sqlDialect")}</span><UtilitySelect value={sqlDialect} onChange={(event) => onSqlDialectChange(event.target.value as SqlDialect)}><option value="postgresql">{t("features:converter.dialectPostgresql")}</option><option value="mysql">{t("features:converter.dialectMysql")}</option><option value="sqlite">{t("features:converter.dialectSqlite")}</option></UtilitySelect></UtilityField></div>}
      </div>
      {tsvDetected && <UtilityNotice kind="success" role="status" data-testid="tsv-detected" className="mt-3"><span>{t("features:converter.tsvDetected")}</span></UtilityNotice>}
    </UtilitySectionCard>
  );
}
