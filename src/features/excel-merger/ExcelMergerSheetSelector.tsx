import { AlertCircle, FileLock2, LoaderCircle } from "lucide-react";
import type { TFunction } from "i18next";

import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import type { ExcelFileEntry } from "./excelMergerHelpers.ts";
import type { SheetSelectionMode } from "./types";

export function ExcelSheetSelector({ entries, mode, resolveNames, onToggle, onSetAll, t }: {
  entries: ExcelFileEntry[];
  mode: SheetSelectionMode;
  resolveNames: (entry: ExcelFileEntry) => readonly string[];
  onToggle: (id: string, sheetName: string) => void;
  onSetAll: (id: string, selected: boolean) => void;
  t: TFunction<"features">;
}) {
  if (!entries.length) return <div className="mt-3 rounded-2xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground" data-testid="excel-sheet-selector-empty">{t("excel.sheetList.empty")}</div>;

  return (
    <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] items-start gap-[9px] max-[900px]:grid-cols-1" data-testid="excel-sheet-selector">
      {entries.map((entry) => {
        const selectedNames = new Set(resolveNames(entry));
        const headingId = `sheet-file-heading-${entry.id}`;
        return (
          <Card as="section" className="gap-0 overflow-visible rounded-2xl border border-border p-3 shadow-sm" data-testid="excel-sheet-file-group" key={entry.id} aria-labelledby={headingId}>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2" data-testid="excel-sheet-file-heading">
              <span className="min-w-0"><h3 className="overflow-hidden text-ellipsis whitespace-nowrap text-sm font-bold" id={headingId} title={entry.file.name} aria-label={entry.file.name}>{entry.file.name}</h3><small className="mt-0.5 block text-xs text-muted-foreground">{entry.sheetNames.length ? t("excel.sheetList.included", { selected: selectedNames.size, total: entry.sheetNames.length }) : t("excel.sheetList.needsCheck")}</small></span>
              {mode === "custom" && entry.sheetNames.length > 0 && (
                <span className="flex items-center gap-1" data-testid="excel-sheet-select-actions">
                  <Button size="xs" variant="ghost" type="button" onClick={() => onSetAll(entry.id, true)}>{t("excel.sheetList.all")}</Button>
                  <Button size="xs" variant="ghost" type="button" onClick={() => onSetAll(entry.id, false)}>{t("excel.sheetList.clear")}</Button>
                </span>
              )}
            </div>
            {entry.inspection === "checking" ? (
              <div className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground"><LoaderCircle className="animate-spin" size={14} /> {t("excel.sheetList.loading")}</div>
            ) : entry.encrypted && !entry.sheetNames.length && !entry.error ? (
              <div className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground"><FileLock2 size={14} /> {t("excel.sheetList.password")}</div>
            ) : entry.error ? (
              <div className="mt-3 flex items-center gap-1.5 text-sm font-bold text-destructive"><AlertCircle size={14} /> {entry.error}</div>
            ) : (
              <ol className="mt-3 flex max-h-[204px] flex-wrap content-start gap-1.5 overflow-y-auto overscroll-contain rounded-xl bg-muted/35 p-2" data-testid="excel-sheet-name-list" data-mode={mode}>
                {entry.sheetNames.map((sheetName, index) => {
                  const selected = selectedNames.has(sheetName);
                  return (
                    <li className="min-w-0 max-w-full" data-selected={selected || undefined} key={sheetName} aria-label={mode === "custom" ? undefined : sheetName}>
                      {mode === "custom" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className={`min-h-9 max-w-[180px] justify-start rounded-lg px-2 max-[620px]:min-h-11 ${selected ? "border-green-700 bg-green-500/10 dark:border-green-300" : "opacity-65"}`}
                          data-testid="excel-sheet-name-chip"
                          aria-pressed={selected}
                          aria-label={sheetName}
                          title={sheetName}
                          onClick={() => onToggle(entry.id, sheetName)}
                        >
                          <b className="grid size-5 shrink-0 place-items-center rounded bg-green-500/15 text-[11px]" aria-hidden="true">{index + 1}</b><span className="min-w-0 overflow-hidden text-ellipsis">{sheetName}</span>
                        </Button>
                      ) : (
                        <span className={`inline-flex min-h-9 max-w-[180px] items-center gap-1.5 rounded-lg border px-2 text-xs max-[620px]:min-h-11 ${selected ? "border-green-700/50 bg-green-500/10" : "border-border opacity-55"}`} data-testid="excel-sheet-name-chip" title={sheetName}>
                          <b className="grid size-5 shrink-0 place-items-center rounded bg-green-500/15 text-[11px]" aria-hidden="true">{index + 1}</b><span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{sheetName}</span>{selected && <small className="shrink-0 font-bold text-green-800 dark:text-green-300">{t("excel.sheetList.include")}</small>}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </Card>
        );
      })}
    </div>
  );
}
