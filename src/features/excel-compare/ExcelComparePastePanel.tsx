import { Check, Copy, Download, FileSpreadsheet } from "lucide-react";
import { useMemo, useState } from "react";

import { SheetPreviewGrid } from "../../components/spreadsheet/SheetPreviewGrid";
import {
  columnIndexToLetter,
  type ParsedClipboardTable,
  type SheetPreviewColumn,
  type SheetPreviewGridLabels,
} from "../../components/spreadsheet/types";
import { Button } from "../../components/ui/button";
import { UtilitySectionCard } from "../../components/UtilitySurface";
import { downloadBlob } from "../../utils/blobDownload";
import { writeStyledXlsxBuffer } from "../spreadsheet-core/xlsxExportWorkerHelper.ts";
import {
  buildPasteCompareSheets,
  buildPasteCompareTsv,
  comparePastedTables,
  EXCEL_PASTE_TABS,
  formatChangeRate,
  formatNumericDifference,
  type ExcelPasteCompareResult,
  type ExcelPasteCompareTab,
} from "./pasteCompareEngine.ts";

type LooseT = (key: string, options?: Record<string, unknown>) => string;

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface ExcelComparePastePanelProps {
  t: LooseT;
  language: "ko" | "en";
}

function columnsFor(table: ParsedClipboardTable | undefined): SheetPreviewColumn[] {
  const count = table?.columnCount ?? 0;
  return Array.from({ length: count }, (_, index) => ({
    index: index + 1,
    letter: columnIndexToLetter(index),
    label: columnIndexToLetter(index),
  }));
}

export function ExcelComparePastePanel({ t, language }: ExcelComparePastePanelProps) {
  const [leftTable, setLeftTable] = useState<ParsedClipboardTable>();
  const [rightTable, setRightTable] = useState<ParsedClipboardTable>();
  const [activeTab, setActiveTab] = useState<ExcelPasteCompareTab>("both");
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);

  const labels = useMemo<SheetPreviewGridLabels>(() => ({
    legendFilled: t("features:sheetPreviewGrid.legendFilled"),
    legendWarning: t("features:sheetPreviewGrid.legendWarning"),
    legendUnmatched: t("features:sheetPreviewGrid.legendUnmatched"),
    legendError: t("features:sheetPreviewGrid.legendError"),
    statusIdle: t("features:sheetPreviewGrid.statusIdle"),
    statusPrevious: t("features:sheetPreviewGrid.statusPrevious"),
    statusCurrent: t("features:sheetPreviewGrid.statusCurrent"),
    statusMerged: t("features:sheetPreviewGrid.statusMerged"),
    statusNote: t("features:sheetPreviewGrid.statusNote"),
    emptyTable: t("features:sheetPreviewGrid.emptyTable"),
    rowNumberHeader: t("features:sheetPreviewGrid.rowNumberHeader"),
    pasteLabel: t("features:sheetPreviewGrid.pasteLabel"),
    pastePlaceholder: t("features:sheetPreviewGrid.pastePlaceholder"),
    pasteApply: t("features:sheetPreviewGrid.pasteApply"),
    pasteClear: t("features:sheetPreviewGrid.pasteClear"),
    inlineDiffToggle: t("features:sheetPreviewGrid.inlineDiffToggle"),
  }), [t]);

  const result = useMemo<ExcelPasteCompareResult | undefined>(() => (
    leftTable && rightTable ? comparePastedTables(leftTable.rows, rightTable.rows) : undefined
  ), [leftTable, rightTable]);

  const copyTsv = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(buildPasteCompareTsv(result, activeTab, language));
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  };

  const exportXlsx = async () => {
    if (!result || exporting) return;
    setExporting(true);
    setExportFailed(false);
    try {
      const buffer = await writeStyledXlsxBuffer(buildPasteCompareSheets(result, language), { creator: "Worklazy Tools" });
      downloadBlob(new Blob([buffer], { type: XLSX_MIME }), `excel-paste-compare-${result.mode}.xlsx`);
    } catch {
      setExportFailed(true);
    } finally {
      setExporting(false);
    }
  };

  const activeRows = result?.tabs[activeTab] ?? [];
  const isSingleColumn = result?.mode === "single-column";

  return (
    <UtilitySectionCard title={t("features:excelCompare.paste.title")} description={t("features:excelCompare.paste.description")}>
      <div className="grid grid-cols-2 gap-4 max-[900px]:grid-cols-1">
        <div className="min-w-0" data-testid="excel-paste-side-left">
          <h3 className="mb-2 font-heading text-base font-medium">{t("features:excelCompare.paste.leftTitle")}</h3>
          <SheetPreviewGrid
            columns={columnsFor(leftTable)}
            rows={leftTable?.rows ?? []}
            rowCount={leftTable?.rowCount ?? 0}
            showPasteArea
            onPasteTable={(parsed) => { setLeftTable(parsed); setCopyStatus("idle"); }}
            labels={labels}
            ariaLabel={t("features:excelCompare.paste.leftTitle")}
            dataTestId="excel-paste-preview-left"
            height={260}
          />
        </div>
        <div className="min-w-0" data-testid="excel-paste-side-right">
          <h3 className="mb-2 font-heading text-base font-medium">{t("features:excelCompare.paste.rightTitle")}</h3>
          <SheetPreviewGrid
            columns={columnsFor(rightTable)}
            rows={rightTable?.rows ?? []}
            rowCount={rightTable?.rowCount ?? 0}
            showPasteArea
            onPasteTable={(parsed) => { setRightTable(parsed); setCopyStatus("idle"); }}
            labels={labels}
            ariaLabel={t("features:excelCompare.paste.rightTitle")}
            dataTestId="excel-paste-preview-right"
            height={260}
          />
        </div>
      </div>

      {!result ? (
        <p className="mt-3 text-sm text-muted-foreground" data-testid="excel-paste-empty">{t("features:excelCompare.paste.noTable")}</p>
      ) : (
        <div className="mt-4 grid gap-3" data-testid="excel-paste-result">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="rounded-full border border-primary/40 bg-primary/5 px-3 py-1 text-xs font-bold text-foreground" data-testid="excel-paste-detected-mode" data-mode={result.mode}>
              {t(isSingleColumn ? "features:excelCompare.paste.modeSingle" : "features:excelCompare.paste.modeKey")}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" className="rounded-xl" data-testid="excel-paste-copy" onClick={() => void copyTsv()}>
                {copyStatus === "copied" ? <Check size={15} /> : <Copy size={15} />}
                {t(copyStatus === "copied" ? "features:excelCompare.paste.copied" : "features:excelCompare.paste.copy")}
              </Button>
              <Button type="button" variant="secondary" size="sm" className="rounded-xl" data-testid="excel-paste-download" disabled={exporting} onClick={() => void exportXlsx()}>
                <Download size={15} />
                {t(exporting ? "features:excelCompare.paste.downloading" : "features:excelCompare.paste.download")}
              </Button>
            </div>
          </div>
          {copyStatus === "failed" && <p className="text-sm text-destructive" role="alert">{t("features:excelCompare.paste.copyFailed")}</p>}
          {exportFailed && <p className="text-sm text-destructive" role="alert" data-testid="excel-paste-download-error">{t("features:excelCompare.paste.downloadFailed")}</p>}

          <div className="flex flex-wrap gap-1.5" data-testid="excel-paste-tabs" role="tablist" aria-label={t("features:excelCompare.paste.tabsLabel")}>
            {EXCEL_PASTE_TABS.map((tab) => {
              const selected = activeTab === tab;
              return (
                <Button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`excel-paste-tab-${tab}`}
                  variant={selected ? "default" : "outline"}
                  size="sm"
                  className="rounded-xl"
                  onClick={() => { setActiveTab(tab); setCopyStatus("idle"); }}
                >
                  {t(`features:excelCompare.paste.tabs.${tab}`)} ({result.summary[tab]})
                </Button>
              );
            })}
          </div>

          <div className="max-h-[420px] overflow-auto rounded-xl border border-border focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50" role="region" aria-label={t("features:excelCompare.paste.tableRegion")} tabIndex={0}>
            {activeRows.length === 0 ? (
              <p className="p-4 text-center text-sm text-muted-foreground">{t("features:excelCompare.paste.empty")}</p>
            ) : (
              <table className="w-full min-w-[720px] border-collapse text-sm [&_td]:border-t [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_th]:bg-muted [&_th]:px-3 [&_th]:py-2 [&_th]:text-left" data-testid="excel-paste-table">
                <thead>
                  <tr>
                    {isSingleColumn ? (
                      <>
                        <th>{t("features:excelCompare.paste.header.value")}</th>
                        <th>{t("features:excelCompare.paste.header.leftRow")}</th>
                        <th>{t("features:excelCompare.paste.header.rightRow")}</th>
                      </>
                    ) : activeTab === "diff" ? (
                      <>
                        <th>{t("features:excelCompare.paste.header.key")}</th>
                        <th>{t("features:excelCompare.paste.header.column")}</th>
                        <th>{t("features:excelCompare.paste.header.leftValue")}</th>
                        <th>{t("features:excelCompare.paste.header.rightValue")}</th>
                        <th>{t("features:excelCompare.paste.header.difference")}</th>
                        <th>{t("features:excelCompare.paste.header.changeRate")}</th>
                        <th>{t("features:excelCompare.paste.header.leftRow")}</th>
                        <th>{t("features:excelCompare.paste.header.rightRow")}</th>
                      </>
                    ) : (
                      <>
                        <th>{t("features:excelCompare.paste.header.key")}</th>
                        <th>{t("features:excelCompare.paste.header.leftValue")}</th>
                        <th>{t("features:excelCompare.paste.header.rightValue")}</th>
                        <th>{t("features:excelCompare.paste.header.leftRow")}</th>
                        <th>{t("features:excelCompare.paste.header.rightRow")}</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {activeRows.map((row, index) => (
                    <tr key={`${activeTab}-${index}`} data-testid="excel-paste-row">
                      {isSingleColumn ? (
                        <>
                          <td className="[overflow-wrap:anywhere]">{row.key}</td>
                          <td>{row.leftRow ?? ""}</td>
                          <td>{row.rightRow ?? ""}</td>
                        </>
                      ) : activeTab === "diff" ? (
                        <>
                          <td className="[overflow-wrap:anywhere]">{row.key}</td>
                          <td>{columnIndexToLetter((row.column ?? 1) - 1)}</td>
                          <td className="[overflow-wrap:anywhere]">{row.leftValue}</td>
                          <td className="[overflow-wrap:anywhere]">{row.rightValue}</td>
                          <td>{row.numeric ? formatNumericDifference(row.numeric.difference) : "—"}</td>
                          <td data-testid="excel-paste-change-rate">{row.numeric ? formatChangeRate(row.numeric, language) : "—"}</td>
                          <td>{row.leftRow ?? ""}</td>
                          <td>{row.rightRow ?? ""}</td>
                        </>
                      ) : (
                        <>
                          <td className="[overflow-wrap:anywhere]">{row.key}</td>
                          <td className="[overflow-wrap:anywhere]">{row.leftValue}</td>
                          <td className="[overflow-wrap:anywhere]">{row.rightValue}</td>
                          <td>{row.leftRow ?? ""}</td>
                          <td>{row.rightRow ?? ""}</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <details className="rounded-xl border border-border bg-muted/30 p-3 text-sm" data-testid="excel-paste-numeric-guide">
            <summary className="cursor-pointer font-bold">{t("features:excelCompare.paste.numericGuide.title")}</summary>
            <ul className="mt-2 grid list-disc gap-1 pl-5 text-xs leading-relaxed text-muted-foreground">
              <li>{t("features:excelCompare.paste.numericGuide.symbols")}</li>
              <li>{t("features:excelCompare.paste.numericGuide.difference")}</li>
              <li>{t("features:excelCompare.paste.numericGuide.zeroIncrease")}</li>
              <li>{t("features:excelCompare.paste.numericGuide.zeroDecrease")}</li>
              <li>{t("features:excelCompare.paste.numericGuide.zeroBoth")}</li>
            </ul>
          </details>
        </div>
      )}
      <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><FileSpreadsheet size={15} /> {t("features:excelCompare.paste.privacyNote")}</p>
    </UtilitySectionCard>
  );
}
