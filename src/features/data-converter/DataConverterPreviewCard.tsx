import { ArrowUpDown } from "lucide-react";
import { useTranslation } from "react-i18next";

import { UtilityNotice, UtilitySectionCard } from "../../components/UtilitySurface";
import type { TablePreviewPayload } from "./data-converter.worker.ts";
import type { SortState } from "./dataConverterHelpers.ts";

interface DataConverterPreviewCardProps {
  preview: TablePreviewPayload | null;
  previewError: string;
  hiddenColumns: Set<number>;
  sort: SortState;
  selectedIndices: number[];
  previewRows: string[][];
  previewTotal: number;
  onToggleColumn: (index: number) => void;
  onToggleSort: (index: number) => void;
}

export function DataConverterPreviewCard({
  preview,
  previewError,
  hiddenColumns,
  sort,
  selectedIndices,
  previewRows,
  previewTotal,
  onToggleColumn,
  onToggleSort,
}: DataConverterPreviewCardProps) {
  const { t, i18n } = useTranslation(["features", "common"]);
  return (
    <UtilitySectionCard className="mt-[15px]" title={t("features:converter.previewTitle")}>
      {previewError ? <UtilityNotice kind="error" role="alert"><span>{previewError}</span></UtilityNotice>
        : !preview ? <p className="text-sm text-muted-foreground">{t("features:converter.previewEmpty")}</p>
          : <>
            <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label={t("features:converter.columnsLabel")}>
              {preview.headers.map((header, index) => <label key={`${header}-${index}`} className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-xl border border-border bg-background px-3 text-sm font-semibold">
                <input type="checkbox" className="size-4" style={{ accentColor: "var(--brand-on-bg)" }} checked={!hiddenColumns.has(index)} onChange={() => onToggleColumn(index)} aria-label={t("features:converter.includeColumn", { name: header || `${index + 1}` })} />
                <span className="max-w-[180px] truncate">{header || `${index + 1}`}</span>
              </label>)}
            </div>
            {previewRows.length === 0 ? <p className="text-sm text-muted-foreground">{t("features:converter.noRows")}</p>
              : <div className="min-w-0 overflow-x-auto">
                <table className="w-full min-w-max border-collapse text-left text-sm">
                  <thead>
                    <tr>
                      {preview.previewHeaders.map((header, index) => {
                        const originalIndex = selectedIndices[index];
                        const activeSort = sort.column === originalIndex ? sort.direction : null;
                        return <th key={`${header}-${index}`} scope="col" aria-sort={activeSort ?? "none"} className="border-b border-border bg-muted/50 p-0">
                          <button type="button" className="flex min-h-10 w-full items-center gap-1.5 px-3 py-2 text-left font-bold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onToggleSort(originalIndex)} aria-label={t("features:converter.sortColumn", { name: header })}>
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
            <p className="mt-2 text-xs font-semibold text-muted-foreground">{t("features:converter.previewRows", { shown: previewRows.length.toLocaleString(i18n.language), total: previewTotal.toLocaleString(i18n.language) })}</p>
          </>}
    </UtilitySectionCard>
  );
}
