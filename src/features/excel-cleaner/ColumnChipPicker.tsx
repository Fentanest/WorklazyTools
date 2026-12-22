import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "../../lib/utils";
import { columnDisplayParts, type ColumnOption } from "./ruleForm.ts";

export interface ColumnChipPickerProps {
  columns: readonly ColumnOption[];
  value: string[] | undefined;
  onChange: (next: string[] | undefined) => void;
  label: string;
  multiple?: boolean;
  allowAll?: boolean;
  disabled?: boolean;
  testId?: string;
}

export function ColumnChipPicker({ columns, value, onChange, label, multiple = true, allowAll = false, disabled = false, testId }: ColumnChipPickerProps) {
  const { t } = useTranslation(["features", "common"]);
  const chipRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const allSelected = allowAll && value === undefined;
  const selectedIds = multiple ? (allSelected ? columns.map((column) => column.id) : value ?? []) : value ?? [];
  const selected = new Set(selectedIds);
  const labelFor = (column: ColumnOption) => {
    const parts = columnDisplayParts(column);
    if (parts.letter) return t("features:excelCleaner.picker.column", { letter: parts.letter, name: parts.name || t("features:excelCleaner.picker.blank") });
    return parts.name || t("features:excelCleaner.picker.derived");
  };
  const moveFocus = (from: number, direction: -1 | 1) => {
    if (!columns.length) return;
    const next = (from + direction + columns.length) % columns.length;
    chipRefs.current[next]?.focus();
  };
  const toggle = (column: ColumnOption) => {
    if (disabled) return;
    if (!multiple) { onChange([column.id]); return; }
    if (allSelected) {
      onChange(columns.map((item) => item.id).filter((id) => id !== column.id));
      return;
    }
    const current = new Set(selectedIds);
    if (current.has(column.id)) current.delete(column.id);
    else current.add(column.id);
    onChange(columns.filter((item) => current.has(item.id)).map((item) => item.id));
  };
  return (
    <div className="min-w-0">
      {allowAll && (
        <button
          type="button"
          aria-pressed={allSelected}
          disabled={disabled}
          data-testid={testId ? `${testId}-all` : undefined}
          onClick={() => {
            if (disabled) return;
            onChange(allSelected ? columns.map((column) => column.id) : undefined);
          }}
          className={cn(
            "mb-2 inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-bold transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50",
            allSelected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-background text-foreground hover:bg-muted",
          )}
        >
          {t("features:excelCleaner.picker.allColumns")}
        </button>
      )}
      {!columns.length ? (
        <p className="text-sm font-normal text-muted-foreground">{t("features:excelCleaner.picker.noColumns")}</p>
      ) : (
        <div role="group" aria-label={label} className="flex flex-wrap gap-2" data-testid={testId}>
          {columns.map((column, index) => {
            const pressed = selected.has(column.id);
            return (
              <button
                key={column.id}
                ref={(element) => { chipRefs.current[index] = element; }}
                type="button"
                aria-pressed={pressed}
                aria-label={`${labelFor(column)} ${pressed ? t("features:excelCleaner.picker.selected") : t("features:excelCleaner.picker.unselected")}`}
                disabled={disabled}
                data-column-id={column.id}
                onClick={() => toggle(column)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); moveFocus(index, -1); }
                  else if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); moveFocus(index, 1); }
                }}
                className={cn(
                  "inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-left text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50",
                  pressed
                    ? "border-primary bg-[var(--brand-soft)] font-bold text-[var(--brand-on-bg)]"
                    : "border-border bg-background text-foreground hover:bg-muted",
                )}
              >
                <span className="break-keep">{labelFor(column)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
