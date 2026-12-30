import { ArrowLeft, ArrowRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { UtilityField, UtilityInput, UtilitySelect } from "../../components/UtilitySurface";
import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { ColumnChipPicker } from "./ColumnChipPicker.tsx";
import { EXCEL_CLEANER_COMPANY_STYLE_VALUES, excelCleanerExtraCopy } from "./excelCleanerExtraCopy.ts";
import { syncSplitOutputs, type ColumnOption, type RuleFieldLabels } from "./ruleForm.ts";
import { KOREAN_DATE_FORMAT, type ExcelCleanerDateFormat, type ExcelCleanerRule, type FilterOperator } from "./types.ts";

const DATE_FORMATS: ExcelCleanerDateFormat[] = ["yyyy-mm-dd", "yyyy.mm.dd", "yyyy/mm/dd", "yyyymmdd", "mm/dd/yyyy", "dd/mm/yyyy", KOREAN_DATE_FORMAT, "yyyy-mm-dd hh:mm", "yyyy-mm-dd hh:mm:ss"];
const FILTER_OPERATORS: FilterOperator[] = ["equals", "contains", "regex", "empty", "number-gt", "number-gte", "number-lt", "number-lte", "number-eq"];
const OPTIONLESS_RULES = new Set(["remove-empty-rows", "remove-empty-columns", "unmerge-cells", "unmerge-fill-down", "dedupe-rows"]);
const COLUMN_TARGET_RULES = new Set(["trim-whitespace", "collapse-spaces", "normalize-newlines", "remove-invisible-chars", "normalize-unicode", "find-replace", "regex-replace", "fill-empty-cells", "convert-numeric-strings"]);

export interface ExcelCleanerRuleFieldsProps {
  rule: ExcelCleanerRule;
  columns: readonly ColumnOption[];
  onChange: (rule: ExcelCleanerRule) => void;
  disabled?: boolean;
}

export function ExcelCleanerRuleFields({ rule, columns, onChange, disabled = false }: ExcelCleanerRuleFieldsProps) {
  const { t, i18n } = useTranslation(["features", "common"]);
  const copy = excelCleanerExtraCopy(i18n.language.startsWith("en") ? "en" : "ko");
  const labels: RuleFieldLabels = {
    combined: t("features:excelCleaner.defaults.combined"),
    newColumn: t("features:excelCleaner.defaults.newColumn"),
    rowNumber: t("features:excelCleaner.defaults.rowNumber"),
    part: (number) => t("features:excelCleaner.defaults.part", { number }),
    statusColumn: copy.defaults.statusColumn,
    compareColumn: copy.defaults.compareColumn,
    koreanAmountColumn: copy.defaults.koreanAmountColumn,
  };
  const update = (patch: Record<string, unknown>) => onChange({ ...rule, ...patch } as ExcelCleanerRule);
  const updateWithout = (keys: string[], patch: Record<string, unknown>) => {
    const next = { ...rule } as Record<string, unknown>;
    keys.forEach((key) => { delete next[key]; });
    onChange({ ...next, ...patch } as ExcelCleanerRule);
  };
  const columnPicker = (value: string[] | undefined, onPick: (next: string[] | undefined) => void, options: { multiple?: boolean; allowAll?: boolean; testId?: string; label?: string } = {}) => (
    <ColumnChipPicker
      columns={columns}
      value={value}
      onChange={onPick}
      label={options.label ?? t("features:excelCleaner.picker.targetLabel")}
      multiple={options.multiple ?? true}
      allowAll={options.allowAll ?? false}
      disabled={disabled}
      testId={options.testId}
    />
  );
  const checkToggle = (label: string, checked: boolean, onToggle: (next: boolean) => void) => (
    <div className="flex min-h-10 items-center justify-between gap-3 rounded-xl border border-border px-3 py-2">
      <span className="text-sm font-bold">{label}</span>
      <Switch aria-label={label} checked={checked} onCheckedChange={onToggle} disabled={disabled} render={<button type="button" />} />
    </div>
  );

  if (OPTIONLESS_RULES.has(rule.type)) {
    return <p className="rounded-xl border border-dashed border-border p-3 text-sm text-muted-foreground">{t("features:excelCleaner.fields.fullSheetNotice")}</p>;
  }

  if (COLUMN_TARGET_RULES.has(rule.type)) {
    switch (rule.type) {
      case "trim-whitespace":
      case "collapse-spaces":
      case "remove-invisible-chars":
      case "normalize-unicode":
      case "convert-numeric-strings":
        return <div className="grid gap-3">{columnPicker(rule.columnIds, (next) => update({ columnIds: next }), { allowAll: true, testId: "excel-cleaner-rule-columns" })}</div>;
      case "normalize-newlines":
        return <div className="grid gap-3">
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next }), { allowAll: true, testId: "excel-cleaner-rule-columns" })}
          <UtilityField><span>{t("features:excelCleaner.fields.replaceWith")}</span>
            <UtilitySelect disabled={disabled} value={rule.replaceWith ?? "space"} onChange={(event) => update({ replaceWith: event.target.value })}>
              <option value="space">{t("features:excelCleaner.options.replaceWith.space")}</option>
              <option value="lf">{t("features:excelCleaner.options.replaceWith.lf")}</option>
              <option value="remove">{t("features:excelCleaner.options.replaceWith.remove")}</option>
            </UtilitySelect>
          </UtilityField>
        </div>;
      case "find-replace":
        return <div className="grid gap-3">
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next }), { allowAll: true, testId: "excel-cleaner-rule-columns" })}
          <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
            <UtilityField><span>{t("features:excelCleaner.fields.find")}</span><UtilityInput data-testid="excel-cleaner-field-find" disabled={disabled} value={rule.find} onChange={(event) => update({ find: event.target.value })} /></UtilityField>
            <UtilityField><span>{t("features:excelCleaner.fields.replace")}</span><UtilityInput disabled={disabled} value={rule.replace ?? ""} onChange={(event) => update({ replace: event.target.value })} /></UtilityField>
          </div>
          {checkToggle(t("features:excelCleaner.fields.caseSensitive"), rule.caseSensitive ?? true, (next) => update({ caseSensitive: next }))}
        </div>;
      case "regex-replace":
        return <div className="grid gap-3">
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next }), { allowAll: true, testId: "excel-cleaner-rule-columns" })}
          <div className="grid grid-cols-[minmax(0,1fr)_110px] gap-3 max-[620px]:grid-cols-1">
            <UtilityField><span>{t("features:excelCleaner.fields.pattern")}</span><UtilityInput data-testid="excel-cleaner-field-pattern" className="font-mono" disabled={disabled} value={rule.pattern} onChange={(event) => update({ pattern: event.target.value })} /></UtilityField>
            <UtilityField><span>{t("features:excelCleaner.fields.flags")}</span><UtilityInput data-testid="excel-cleaner-field-flags" className="font-mono" disabled={disabled} value={rule.flags ?? "g"} onChange={(event) => update({ flags: event.target.value })} /></UtilityField>
          </div>
          <UtilityField><span>{t("features:excelCleaner.fields.replace")}</span><UtilityInput disabled={disabled} value={rule.replace ?? ""} onChange={(event) => update({ replace: event.target.value })} /></UtilityField>
        </div>;
      case "fill-empty-cells":
        return <div className="grid gap-3">
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next }), { allowAll: true, testId: "excel-cleaner-rule-columns" })}
          <UtilityField><span>{t("features:excelCleaner.fields.source")}</span>
            <UtilitySelect disabled={disabled} value={rule.source} onChange={(event) => {
              const source = event.target.value as "above" | "constant";
              if (source === "constant") update({ source, value: rule.value ?? "" });
              else updateWithout(["value"], { source });
            }}>
              <option value="above">{t("features:excelCleaner.options.fillSource.above")}</option>
              <option value="constant">{t("features:excelCleaner.options.fillSource.constant")}</option>
            </UtilitySelect>
          </UtilityField>
          {rule.source === "constant" && <UtilityField><span>{t("features:excelCleaner.fields.value")}</span><UtilityInput disabled={disabled} value={String(rule.value ?? "")} onChange={(event) => update({ value: event.target.value })} /></UtilityField>}
        </div>;
      default:
        break;
    }
  }

  switch (rule.type) {
    case "trim-edge-empty":
      return <UtilityField><span>{t("features:excelCleaner.fields.axis")}</span>
        <UtilitySelect disabled={disabled} value={rule.axis ?? "both"} onChange={(event) => update({ axis: event.target.value })}>
          <option value="rows">{t("features:excelCleaner.options.axis.rows")}</option>
          <option value="columns">{t("features:excelCleaner.options.axis.columns")}</option>
          <option value="both">{t("features:excelCleaner.options.axis.both")}</option>
        </UtilitySelect>
      </UtilityField>;
    case "collapse-consecutive-empty":
      return <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
        <UtilityField><span>{t("features:excelCleaner.fields.axis")}</span>
          <UtilitySelect disabled={disabled} value={rule.axis} onChange={(event) => update({ axis: event.target.value })}>
            <option value="rows">{t("features:excelCleaner.options.axis.rows")}</option>
            <option value="columns">{t("features:excelCleaner.options.axis.columns")}</option>
          </UtilitySelect>
        </UtilityField>
        <UtilityField><span>{t("features:excelCleaner.fields.minRun")}</span><UtilityInput disabled={disabled} type="number" min={1} max={1000} value={rule.minRun} onChange={(event) => update({ minRun: Math.max(1, Math.min(1000, Math.floor(Number(event.target.value)) || 1)) })} /></UtilityField>
      </div>;
    case "rename-column": {
      const selected = rule.columnId && columns.some((column) => column.id === rule.columnId) ? [rule.columnId] : [];
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.column")}</p>
          {columnPicker(selected, (next) => { if (next?.[0]) update({ columnId: next[0] }); }, { multiple: false, testId: "excel-cleaner-rule-column" })}
        </div>
        <UtilityField><span>{t("features:excelCleaner.fields.newName")}</span><UtilityInput disabled={disabled} value={rule.newName} onChange={(event) => update({ newName: event.target.value })} /></UtilityField>
      </div>;
    }
    case "reorder-columns": {
      const known = rule.order.filter((id) => columns.some((column) => column.id === id));
      const matches = known.length === columns.length && known.length === rule.order.length && columns.every((column) => known.includes(column.id));
      const move = (index: number, direction: -1 | 1) => {
        const nextIndex = index + direction;
        if (nextIndex < 0 || nextIndex >= rule.order.length) return;
        const next = [...rule.order];
        [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
        update({ order: next });
      };
      return <div className="grid gap-2">
        <p className="text-sm text-muted-foreground">{t("features:excelCleaner.fields.reorderHint")}</p>
        {!matches && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-2">
          <span className="text-sm font-bold text-destructive">{t("features:excelCleaner.fields.reorderSyncNeeded")}</span>
          <Button type="button" variant="outline" size="sm" className="min-h-9 rounded-xl" disabled={disabled} onClick={() => update({ order: columns.map((column) => column.id) })}>{t("features:excelCleaner.fields.reorderSync")}</Button>
        </div>}
        <ol className="grid gap-2">
          {rule.order.map((id, index) => {
            const column = columns.find((candidate) => candidate.id === id);
            return <li key={id} className="flex min-h-10 flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/30 px-2 py-1.5">
              <span className="min-w-0 flex-1 break-all text-sm font-bold">{column?.name ?? t("features:excelCleaner.fields.missingColumn", { id })}</span>
              <Button type="button" variant="ghost" size="icon-sm" className="size-9 rounded-lg" disabled={disabled || index === 0} aria-label={t("features:excelCleaner.fields.moveColumnLeft", { name: column?.name ?? id })} onClick={() => move(index, -1)}><ArrowLeft size={15} /></Button>
              <Button type="button" variant="ghost" size="icon-sm" className="size-9 rounded-lg" disabled={disabled || index === rule.order.length - 1} aria-label={t("features:excelCleaner.fields.moveColumnRight", { name: column?.name ?? id })} onClick={() => move(index, 1)}><ArrowRight size={15} /></Button>
            </li>;
          })}
        </ol>
      </div>;
    }
    case "delete-columns":
      return <div className="grid gap-2">
        <p className="text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.columnsToDelete")}</p>
        {columnPicker(rule.columnIds, (next) => update({ columnIds: next ?? [] }), { testId: "excel-cleaner-rule-columns" })}
      </div>;
    case "combine-columns":
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.columnsToCombine")}</p>
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next ?? [] }), { testId: "excel-cleaner-rule-columns" })}
          <p className="mt-1 text-xs text-muted-foreground">{t("features:excelCleaner.fields.combineMinHint")}</p>
        </div>
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField><span>{t("features:excelCleaner.fields.separator")}</span><UtilityInput disabled={disabled} value={rule.separator ?? ""} onChange={(event) => update({ separator: event.target.value })} /></UtilityField>
          <UtilityField><span>{t("features:excelCleaner.fields.outputName")}</span><UtilityInput disabled={disabled} value={rule.outputName} onChange={(event) => update({ outputName: event.target.value })} /></UtilityField>
        </div>
        {checkToggle(t("features:excelCleaner.fields.removeSources"), rule.removeSources ?? true, (next) => update({ removeSources: next }))}
      </div>;
    case "split-column": {
      const selected = columns.some((column) => column.id === rule.columnId) ? [rule.columnId] : [];
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.column")}</p>
          {columnPicker(selected, (next) => { if (next?.[0]) update({ columnId: next[0] }); }, { multiple: false, testId: "excel-cleaner-rule-column" })}
        </div>
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField><span>{t("features:excelCleaner.fields.mode")}</span>
            <UtilitySelect disabled={disabled} value={rule.mode} onChange={(event) => update({ mode: event.target.value })}>
              <option value="delimiter">{t("features:excelCleaner.options.splitMode.delimiter")}</option>
              <option value="regex">{t("features:excelCleaner.options.splitMode.regex")}</option>
            </UtilitySelect>
          </UtilityField>
          <UtilityField><span>{t("features:excelCleaner.fields.pattern")}</span><UtilityInput data-testid="excel-cleaner-field-pattern" className="font-mono" disabled={disabled} value={rule.pattern} onChange={(event) => update({ pattern: event.target.value })} /></UtilityField>
        </div>
        <UtilityField><span>{t("features:excelCleaner.fields.maxParts")}</span><UtilityInput disabled={disabled} type="number" min={1} max={50} value={rule.maxParts} onChange={(event) => onChange(syncSplitOutputs(rule, Number(event.target.value), labels))} /></UtilityField>
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.outputNames")}</p>
          <div className="grid gap-2">
            {rule.outputNames.map((name, index) => <UtilityField key={`${rule.outputColumnIds[index] ?? index}:${index}`}>
              <span>{t("features:excelCleaner.fields.outputNameNumber", { number: index + 1 })}</span>
              <UtilityInput disabled={disabled} value={name} onChange={(event) => {
                const outputNames = rule.outputNames.map((value, position) => position === index ? event.target.value : value);
                update({ outputNames });
              }} />
            </UtilityField>)}
          </div>
        </div>
        {checkToggle(t("features:excelCleaner.fields.removeSource"), rule.removeSource ?? true, (next) => update({ removeSource: next }))}
      </div>;
    }
    case "add-constant-column":
      return <div className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField><span>{t("features:excelCleaner.fields.outputName")}</span><UtilityInput disabled={disabled} value={rule.outputName} onChange={(event) => update({ outputName: event.target.value })} /></UtilityField>
          <UtilityField><span>{t("features:excelCleaner.fields.value")}</span><UtilityInput disabled={disabled} value={String(rule.value ?? "")} onChange={(event) => update({ value: event.target.value })} /></UtilityField>
        </div>
        <UtilityField><span>{t("features:excelCleaner.fields.position")}</span>
          <UtilitySelect disabled={disabled} value={rule.position ?? "end"} onChange={(event) => update({ position: event.target.value })}>
            <option value="start">{t("features:excelCleaner.options.position.start")}</option>
            <option value="end">{t("features:excelCleaner.options.position.end")}</option>
          </UtilitySelect>
        </UtilityField>
      </div>;
    case "add-row-number-column":
      return <div className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField><span>{t("features:excelCleaner.fields.outputName")}</span><UtilityInput disabled={disabled} value={rule.outputName} onChange={(event) => update({ outputName: event.target.value })} /></UtilityField>
          <UtilityField><span>{t("features:excelCleaner.fields.startAt")}</span><UtilityInput disabled={disabled} type="number" min={0} value={rule.startAt ?? 1} onChange={(event) => update({ startAt: Math.max(0, Math.floor(Number(event.target.value)) || 0) })} /></UtilityField>
        </div>
        <UtilityField><span>{t("features:excelCleaner.fields.position")}</span>
          <UtilitySelect disabled={disabled} value={rule.position ?? "start"} onChange={(event) => update({ position: event.target.value })}>
            <option value="start">{t("features:excelCleaner.options.position.start")}</option>
            <option value="end">{t("features:excelCleaner.options.position.end")}</option>
          </UtilitySelect>
        </UtilityField>
      </div>;
    case "dedupe-by-columns":
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.duplicateKeys")}</p>
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next ?? [] }), { testId: "excel-cleaner-rule-columns" })}
        </div>
        <UtilityField><span>{t("features:excelCleaner.fields.keep")}</span>
          <UtilitySelect disabled={disabled} value={rule.keep} onChange={(event) => {
            const keep = event.target.value as "first" | "last" | "latest";
            if (keep === "latest") update({ keep, dateColumnId: rule.dateColumnId ?? columns[0]?.id });
            else updateWithout(["dateColumnId"], { keep });
          }}>
            <option value="first">{t("features:excelCleaner.options.keep.first")}</option>
            <option value="last">{t("features:excelCleaner.options.keep.last")}</option>
            <option value="latest">{t("features:excelCleaner.options.keep.latest")}</option>
          </UtilitySelect>
        </UtilityField>
        {rule.keep === "latest" && <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.dateColumn")}</p>
          {columnPicker(rule.dateColumnId ? [rule.dateColumnId] : [], (next) => { if (next?.[0]) update({ dateColumnId: next[0] }); }, { multiple: false, testId: "excel-cleaner-rule-date-column" })}
        </div>}
      </div>;
    case "filter-rows":
      return <div className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField><span>{t("features:excelCleaner.fields.filterMode")}</span>
            <UtilitySelect disabled={disabled} value={rule.mode} onChange={(event) => update({ mode: event.target.value })}>
              <option value="keep">{t("features:excelCleaner.options.filterMode.keep")}</option>
              <option value="delete">{t("features:excelCleaner.options.filterMode.delete")}</option>
            </UtilitySelect>
          </UtilityField>
          <UtilityField><span>{t("features:excelCleaner.fields.operator")}</span>
            <UtilitySelect disabled={disabled} value={rule.operator} onChange={(event) => {
              const operator = event.target.value as FilterOperator;
              if (operator === "empty") updateWithout(["value"], { operator });
              else update({ operator, value: rule.value ?? "" });
            }}>
              {FILTER_OPERATORS.map((operator) => <option key={operator} value={operator}>{t(`features:excelCleaner.options.operator.${operator}`)}</option>)}
            </UtilitySelect>
          </UtilityField>
        </div>
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.column")}</p>
          {columnPicker(rule.columnId && columns.some((column) => column.id === rule.columnId) ? [rule.columnId] : [], (next) => { if (next?.[0]) update({ columnId: next[0] }); }, { multiple: false, testId: "excel-cleaner-rule-column" })}
        </div>
        {rule.operator !== "empty" && <UtilityField><span>{t("features:excelCleaner.fields.value")}</span><UtilityInput disabled={disabled} value={String(rule.value ?? "")} onChange={(event) => update({ value: event.target.value })} /></UtilityField>}
        {rule.operator !== "empty" && checkToggle(t("features:excelCleaner.fields.caseSensitive"), rule.caseSensitive ?? true, (next) => update({ caseSensitive: next }))}
      </div>;
    case "unify-date-format":
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.columns")}</p>
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next ?? [] }), { testId: "excel-cleaner-rule-columns" })}
        </div>
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField><span>{t("features:excelCleaner.fields.outputFormat")}</span>
            <UtilitySelect disabled={disabled} value={rule.outputFormat} onChange={(event) => update({ outputFormat: event.target.value })}>
              {DATE_FORMATS.map((format) => <option key={format} value={format}>{format}</option>)}
            </UtilitySelect>
          </UtilityField>
          <UtilityField><span>{t("features:excelCleaner.fields.inputHint")}</span>
            <UtilitySelect disabled={disabled} value={rule.inputHint ?? "auto"} onChange={(event) => update({ inputHint: event.target.value })}>
              <option value="auto">{t("features:excelCleaner.options.inputHint.auto")}</option>
              <option value="serial">{t("features:excelCleaner.options.inputHint.serial")}</option>
              <option value="text">{t("features:excelCleaner.options.inputHint.text")}</option>
            </UtilitySelect>
          </UtilityField>
        </div>
      </div>;
    case "format-phone-number":
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.columns")}</p>
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next ?? [] }), { testId: "excel-cleaner-rule-columns" })}
        </div>
        <UtilityField><span>{t("features:excelCleaner.fields.style")}</span>
          <UtilitySelect disabled={disabled} value={rule.style ?? "dash"} onChange={(event) => update({ style: event.target.value })}>
            <option value="dash">{t("features:excelCleaner.options.style.dash")}</option>
            <option value="none">{t("features:excelCleaner.options.style.none")}</option>
          </UtilitySelect>
        </UtilityField>
        {checkToggle(copy.fields.recoverDroppedZero, rule.recoverDroppedZero ?? false, (next) => update({ recoverDroppedZero: next }))}
      </div>;
    case "format-business-number":
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.columns")}</p>
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next ?? [] }), { testId: "excel-cleaner-rule-columns" })}
        </div>
        <UtilityField><span>{t("features:excelCleaner.fields.style")}</span>
          <UtilitySelect disabled={disabled} value={rule.style ?? "dash"} onChange={(event) => update({ style: event.target.value })}>
            <option value="dash">{t("features:excelCleaner.options.style.dash")}</option>
            <option value="none">{t("features:excelCleaner.options.style.none")}</option>
          </UtilitySelect>
        </UtilityField>
        {checkToggle(copy.fields.addStatusColumn, rule.addStatusColumn ?? false, (next) => update({ addStatusColumn: next }))}
        {rule.addStatusColumn && <UtilityField><span>{copy.fields.statusColumnName}</span>
          <UtilityInput disabled={disabled} value={rule.statusColumnName ?? copy.defaults.statusColumn} onChange={(event) => update({ statusColumnName: event.target.value })} />
        </UtilityField>}
      </div>;
    case "pad-leading-zeros":
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.columns")}</p>
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next ?? [] }), { testId: "excel-cleaner-rule-columns" })}
        </div>
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField><span>{t("features:excelCleaner.fields.mode")}</span>
            <UtilitySelect disabled={disabled} value={rule.mode} onChange={(event) => update({ mode: event.target.value, length: event.target.value === "postal5" ? 5 : (rule.length ?? 5) })}>
              <option value="postal5">{copy.options.padPostal5}</option>
              <option value="custom">{copy.options.padCustom}</option>
            </UtilitySelect>
          </UtilityField>
          {rule.mode === "custom" && <UtilityField><span>{copy.fields.length}</span>
            <UtilityInput disabled={disabled} type="number" min={2} max={20} value={rule.length ?? 5} onChange={(event) => update({ length: Math.max(2, Math.min(20, Math.floor(Number(event.target.value)) || 2)) })} />
          </UtilityField>}
        </div>
      </div>;
    case "normalize-company-name":
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.columns")}</p>
          {columnPicker(rule.columnIds, (next) => update({ columnIds: next ?? [] }), { testId: "excel-cleaner-rule-columns" })}
        </div>
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField><span>{copy.fields.compareMode}</span>
            <UtilitySelect disabled={disabled} value={rule.mode ?? "compare-column"} onChange={(event) => update({ mode: event.target.value })}>
              <option value="compare-column">{copy.options.companyCompare}</option>
              <option value="in-place">{copy.options.companyInPlace}</option>
            </UtilitySelect>
          </UtilityField>
          <UtilityField><span>{copy.fields.style}</span>
            <UtilitySelect disabled={disabled} value={rule.style ?? EXCEL_CLEANER_COMPANY_STYLE_VALUES.short} onChange={(event) => update({ style: event.target.value })}>
              <option value={EXCEL_CLEANER_COMPANY_STYLE_VALUES.short}>{copy.options.companyStyleShort}</option>
              <option value={EXCEL_CLEANER_COMPANY_STYLE_VALUES.full}>{copy.options.companyStyleFull}</option>
            </UtilitySelect>
          </UtilityField>
        </div>
        {(rule.mode ?? "compare-column") === "compare-column" && <UtilityField><span>{copy.fields.outputName}</span>
          <UtilityInput disabled={disabled} value={rule.outputName ?? copy.defaults.compareColumn} onChange={(event) => update({ outputName: event.target.value })} />
        </UtilityField>}
      </div>;
    case "add-korean-amount-column": {
      const selected = columns.some((column) => column.id === rule.columnId) ? [rule.columnId] : [];
      return <div className="grid gap-3">
        <div>
          <p className="mb-1.5 text-[13px] font-bold text-muted-foreground">{t("features:excelCleaner.fields.column")}</p>
          {columnPicker(selected, (next) => { if (next?.[0]) update({ columnId: next[0] }); }, { multiple: false, testId: "excel-cleaner-rule-column" })}
        </div>
        <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
          <UtilityField><span>{copy.fields.koreanAmountStyle}</span>
            <UtilitySelect disabled={disabled} value={rule.style ?? "formal"} onChange={(event) => update({ style: event.target.value })}>
              <option value="formal">{copy.options.amountFormal}</option>
              <option value="plain">{copy.options.amountPlain}</option>
              <option value="formal-hanja">{copy.options.amountFormalHanja}</option>
            </UtilitySelect>
          </UtilityField>
          <UtilityField><span>{copy.fields.outputName}</span><UtilityInput disabled={disabled} value={rule.outputName} onChange={(event) => update({ outputName: event.target.value })} /></UtilityField>
        </div>
      </div>;
    }
    default:
      return null;
  }
}
