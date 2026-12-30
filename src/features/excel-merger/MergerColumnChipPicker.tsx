import { useRef } from "react";

import { cn } from "../../lib/utils";

export interface MergerColumnOption {
  id: string;
  name: string;
}

export interface MergerColumnChipPickerProps {
  columns: readonly MergerColumnOption[];
  selected: string[] | undefined;
  onChange: (next: string[] | undefined) => void;
  label: string;
  allLabel: string;
  clearLabel: string;
  emptyLabel: string;
  selectedLabel: string;
  unselectedLabel: string;
  testId: string;
  disabled?: boolean;
}

export function MergerColumnChipPicker({
  columns,
  selected,
  onChange,
  label,
  allLabel,
  clearLabel,
  emptyLabel,
  selectedLabel,
  unselectedLabel,
  testId,
  disabled = false,
}: MergerColumnChipPickerProps) {
  const chipRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIds = selected === undefined ? columns.map((column) => column.id) : selected;
  const selectedSet = new Set(selectedIds);
  const moveFocus = (from: number, direction: -1 | 1) => {
    if (!columns.length) return;
    const next = (from + direction + columns.length) % columns.length;
    chipRefs.current[next]?.focus();
  };
  const toggle = (columnId: string) => {
    if (disabled) return;
    const current = new Set(selected === undefined ? columns.map((column) => column.id) : selected);
    if (current.has(columnId)) current.delete(columnId);
    else current.add(columnId);
    onChange(columns.filter((column) => current.has(column.id)).map((column) => column.id));
  };

  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testId}-all`}
          onClick={() => { if (!disabled) onChange(undefined); }}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-sm font-bold text-foreground transition-colors outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {allLabel}
        </button>
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testId}-clear`}
          onClick={() => { if (!disabled) onChange([]); }}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-sm font-bold text-foreground transition-colors outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {clearLabel}
        </button>
      </div>
      {!columns.length ? (
        <p className="text-sm font-normal text-muted-foreground">{emptyLabel}</p>
      ) : (
        <div role="group" aria-label={label} className="flex flex-wrap gap-2" data-testid={testId}>
          {columns.map((column, index) => {
            const pressed = selectedSet.has(column.id);
            return (
              <button
                key={column.id}
                ref={(element) => { chipRefs.current[index] = element; }}
                type="button"
                aria-pressed={pressed}
                aria-label={`${column.name} ${pressed ? selectedLabel : unselectedLabel}`}
                disabled={disabled}
                data-column-id={column.id}
                onClick={() => toggle(column.id)}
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
                <span className="break-keep">{column.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
