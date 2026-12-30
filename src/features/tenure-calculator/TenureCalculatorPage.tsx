import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { preloadFormHandoffTarget, writeFormHandoff } from "../../app/formHandoff";
import { useWorkDesk } from "../../app/workDeskStore";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { ToolIntro } from "../../components/ToolIntro";
import { PageHeader, SegmentedControl } from "../../components/ui";
import { Button } from "../../components/ui/button";
import {
  UtilityField,
  UtilityInput,
  UtilityPage,
  UtilitySectionCard,
  UtilitySelect,
} from "../../components/UtilitySurface";
import { seoulToday } from "../work-calculator/workDate";
import {
  calculateTenure,
  isValidTenureDate,
  TENURE_MAX_EXCLUSIONS_PER_ROW,
  TENURE_MAX_DATE,
  TENURE_MAX_ROWS,
  TENURE_MIN_DATE,
  type TenureDurationMode,
  type TenureRemainderMode,
  type TenureRowErrorCode,
} from "./tenureEngine";
import {
  buildTenurePayrollHandoffData,
  buildTenureWorkHandoffData,
  formatTenureDuration,
  formatTenureResumeEn,
  formatTenureResumeKo,
  formatTenureRowShortEn,
  formatTenureRowShortKo,
  formatTenureTsv,
  tenureText,
  type TenureCopy,
  type TenureCopyRow,
  type TenureLanguage,
} from "./tenureCopy";
import { buildTenureTimelineLayout, type TenureTimelineSegmentKind } from "./tenureTimeline";

type RecognitionChoice = "100" | "80" | "50" | "custom";
type IncludeEndChoice = "include" | "exclude";

const TIMELINE_SEGMENT_STYLES: Record<TenureTimelineSegmentKind, CSSProperties> = {
  employment: { backgroundColor: "var(--brand-soft)" },
  gap: { backgroundColor: "var(--muted)" },
  overlap: { backgroundImage: "repeating-linear-gradient(45deg, var(--orange-soft) 0 4px, var(--card) 4px 8px)" },
  exclusion: { backgroundImage: "repeating-linear-gradient(-45deg, var(--muted-foreground) 0 2px, transparent 2px 6px)" },
};

const TIMELINE_LEGEND_KINDS: readonly TenureTimelineSegmentKind[] = ["employment", "gap", "overlap", "exclusion"];

interface ExclusionDraft {
  id: number;
  start: string;
  end: string;
}

interface RowDraft {
  id: number;
  company: string;
  start: string;
  end: string;
  current: boolean;
  recognition: RecognitionChoice;
  customPercent: string;
  exclusions: ExclusionDraft[];
  touched: boolean;
}

function createRow(id: number): RowDraft {
  return {
    id,
    company: "",
    start: "",
    end: "",
    current: false,
    recognition: "100",
    customPercent: "80",
    exclusions: [],
    touched: false,
  };
}

function recognitionPercent(row: RowDraft): number {
  if (row.recognition !== "custom") return Number(row.recognition);
  return row.customPercent.trim() === "" ? Number.NaN : Number(row.customPercent);
}

function rowErrorText(code: TenureRowErrorCode | undefined, copy: TenureCopy): string {
  switch (code) {
    case "invalid-date":
      return copy.errorInvalidDate;
    case "out-of-range":
      return copy.errorOutOfRange;
    case "end-before-start":
      return copy.errorEndBeforeStart;
    case "invalid-recognition":
      return copy.errorInvalidRecognition;
    case "too-many-exclusions":
      return copy.errorTooManyExclusions;
    case "invalid-exclusion-date":
      return copy.errorInvalidExclusionDate;
    default:
      return "";
  }
}

async function copyText(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (typeof document === "undefined") throw new Error("Clipboard unavailable");
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(area);
  if (!ok) throw new Error("Copy command failed");
}

export function TenureCalculatorPage() {
  const { i18n } = useTranslation("features");
  const language: TenureLanguage = i18n.resolvedLanguage?.startsWith("en") ? "en" : "ko";
  const copy = tenureText(language);
  const navigate = useNavigate();
  const profile = useWorkDesk().profile;
  const profileHireDate = isValidTenureDate(profile?.hireDate) ? profile.hireDate : undefined;

  const idCounter = useRef(1);
  const [rows, setRows] = useState<RowDraft[]>(() => [createRow(0)]);
  const [includeEnd, setIncludeEnd] = useState(true);
  const [durationMode, setDurationMode] = useState<TenureDurationMode>("calendar-intervals");
  const [remainderMode, setRemainderMode] = useState<TenureRemainderMode>("exact");
  const [completedKey, setCompletedKey] = useState(0);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [actionError, setActionError] = useState("");
  const lastCompletionKey = useRef("");

  const tenureInputs = useMemo(() => rows.map((row) => ({
    start: row.start,
    end: row.end,
    recognitionPercent: recognitionPercent(row),
    exclusions: row.exclusions.map((exclusion) => ({ start: exclusion.start, end: exclusion.end })),
  })), [rows]);
  const result = useMemo(() => calculateTenure(tenureInputs, { includeEnd, durationMode, remainderMode }),
    [tenureInputs, includeEnd, durationMode, remainderMode]);
  const timeline = useMemo(() => buildTenureTimelineLayout(tenureInputs, includeEnd), [tenureInputs, includeEnd]);

  const completionKey = result.valid
    ? JSON.stringify([
      result.duration,
      result.recognizedDays,
      result.calendarUnionDays,
      result.rowResults.filter((row) => row.valid).length,
    ])
    : "";
  useEffect(() => {
    if (!completionKey) {
      lastCompletionKey.current = "";
      return;
    }
    if (lastCompletionKey.current === completionKey) return;
    lastCompletionKey.current = completionKey;
    setCompletedKey((value) => value + 1);
  }, [completionKey]);

  const numberFormat = useMemo(
    () => new Intl.NumberFormat(language === "en" ? "en-US" : "ko-KR", { maximumFractionDigits: 4 }),
    [language],
  );

  const updateRow = (rowId: number, patch: Partial<RowDraft>) => {
    setRows((current) => current.map((row) => row.id === rowId ? { ...row, ...patch, touched: true } : row));
  };
  const updateExclusion = (rowId: number, exclusionId: number, patch: Partial<ExclusionDraft>) => {
    setRows((current) => current.map((row) => row.id === rowId
      ? { ...row, touched: true, exclusions: row.exclusions.map((exclusion) => exclusion.id === exclusionId ? { ...exclusion, ...patch } : exclusion) }
      : row));
  };
  const addRow = () => {
    if (rows.length >= TENURE_MAX_ROWS) return;
    const id = idCounter.current++;
    setRows((current) => current.length >= TENURE_MAX_ROWS ? current : [...current, createRow(id)]);
  };
  const removeRow = (rowId: number) => {
    setRows((current) => current.length <= 1 ? current : current.filter((row) => row.id !== rowId));
  };
  const addExclusion = (rowId: number) => {
    const id = idCounter.current++;
    setRows((current) => current.map((row) => row.id === rowId && row.exclusions.length < TENURE_MAX_EXCLUSIONS_PER_ROW
      ? { ...row, touched: true, exclusions: [...row.exclusions, { id, start: "", end: "" }] }
      : row));
  };
  const removeExclusion = (rowId: number, exclusionId: number) => {
    setRows((current) => current.map((row) => row.id === rowId
      ? { ...row, touched: true, exclusions: row.exclusions.filter((exclusion) => exclusion.id !== exclusionId) }
      : row));
  };

  const copyRows = useMemo<TenureCopyRow[]>(() => result.rowResults
    .filter((rowResult) => rowResult.valid)
    .map((rowResult) => {
      const row = rows[rowResult.index];
      return {
        company: row?.company ?? "",
        start: row?.start ?? "",
        end: row?.end ?? "",
        current: row?.current ?? false,
        recognitionPercent: row ? recognitionPercent(row) : 0,
        calendarDays: rowResult.calendarDays,
        recognizedDays: rowResult.recognizedDays,
        qualifiesOneYearAtCompany: rowResult.qualifiesOneYearAtCompany,
      };
    }), [result, rows]);

  const summaryForCopy = {
    duration: result.duration,
    recognizedDays: result.recognizedDays,
    calendarUnionDays: result.calendarUnionDays,
  };

  const handleCopyText = async (text: string) => {
    try {
      await copyText(text);
      setCopyStatus("copied");
      setCompletedKey((value) => value + 1);
    } catch {
      setCopyStatus("failed");
    }
  };

  const handleCopy = async (kind: "ko" | "en" | "tsv") => {
    if (!result.valid) return;
    const text = kind === "ko"
      ? formatTenureResumeKo(copyRows, summaryForCopy)
      : kind === "en"
        ? formatTenureResumeEn(copyRows, summaryForCopy)
        : formatTenureTsv(copyRows, language);
    await handleCopyText(text);
  };

  const sendToPayroll = async (row: RowDraft) => {
    setActionError("");
    try {
      await preloadFormHandoffTarget("payroll-calculator");
      const written = writeFormHandoff({
        sourceTool: "tenure-calculator",
        targetTool: "payroll-calculator",
        data: buildTenurePayrollHandoffData({ start: row.start, end: row.end, company: row.company }),
      });
      if (!written) throw new Error("Form handoff was rejected");
      navigate(`/${language}/tools/payroll-calculator`);
    } catch {
      setActionError(copy.handoffFailed);
    }
  };

  const sendToWork = async (row: RowDraft) => {
    setActionError("");
    try {
      await preloadFormHandoffTarget("work-calculator");
      const written = writeFormHandoff({
        sourceTool: "tenure-calculator",
        targetTool: "work-calculator",
        data: buildTenureWorkHandoffData({ start: row.start, end: row.end, company: row.company }),
      });
      if (!written) throw new Error("Form handoff was rejected");
      navigate(`/${language}/tools/work-calculator`);
    } catch {
      setActionError(copy.handoffFailed);
    }
  };

  return <UtilityPage toolId="tenure-calculator" className="tenure-calculator-page">
    <PageHeader
      intro={<ToolIntro toolId="tenure-calculator" guideSlug="tenure-calculator" />}
      eyebrow={copy.eyebrow}
      title={copy.title}
      description={copy.description}
    />
    <p className="mb-3 text-xs text-muted-foreground" data-testid="tenure-privacy-note">{copy.privacyNote}</p>

    <UtilitySectionCard title={copy.rowsTitle} description={copy.rowsDescription}>
      <div className="flex flex-col gap-4">
        {rows.map((row, rowIndex) => {
          const rowResult = result.rowResults[rowIndex];
          const showError = Boolean(
            rowResult
            && !rowResult.valid
            && (row.touched || Boolean(row.start) || Boolean(row.end)),
          );
          return <div key={row.id} className="rounded-2xl border border-border p-4" data-testid={`tenure-row-${rowIndex}`}>
            <div className="mb-3 flex items-center justify-between gap-2">
              <strong className="text-sm">{rowIndex + 1}.</strong>
              <Button
                variant="ghost"
                size="sm"
                disabled={rows.length <= 1}
                onClick={() => removeRow(row.id)}
                data-testid={`tenure-remove-row-${rowIndex}`}
              >
                {copy.removeRow}
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <UtilityField htmlFor={`tenure-company-${row.id}`}>
                <span>{copy.companyLabel}</span>
                <UtilityInput
                  id={`tenure-company-${row.id}`}
                  data-testid={`tenure-company-${rowIndex}`}
                  value={row.company}
                  placeholder={copy.companyPlaceholder}
                  onChange={(event) => updateRow(row.id, { company: event.target.value })}
                />
              </UtilityField>
              <UtilityField htmlFor={`tenure-start-${row.id}`}>
                <span>{copy.startLabel}</span>
                <UtilityInput
                  id={`tenure-start-${row.id}`}
                  data-testid={`tenure-start-${rowIndex}`}
                  type="date"
                  min={TENURE_MIN_DATE}
                  max={TENURE_MAX_DATE}
                  value={row.start}
                  onChange={(event) => updateRow(row.id, { start: event.target.value })}
                />
              </UtilityField>
              <UtilityField htmlFor={`tenure-end-${row.id}`}>
                <span>{copy.endLabel}</span>
                <UtilityInput
                  id={`tenure-end-${row.id}`}
                  data-testid={`tenure-end-${rowIndex}`}
                  type="date"
                  min={TENURE_MIN_DATE}
                  max={TENURE_MAX_DATE}
                  value={row.end}
                  onChange={(event) => updateRow(row.id, { end: event.target.value })}
                />
              </UtilityField>
              <UtilityField htmlFor={`tenure-recognition-${row.id}`}>
                <span>{copy.recognitionLabel}</span>
                <UtilitySelect
                  id={`tenure-recognition-${row.id}`}
                  data-testid={`tenure-recognition-${rowIndex}`}
                  value={row.recognition}
                  onChange={(event) => updateRow(row.id, { recognition: event.target.value as RecognitionChoice })}
                >
                  <option value="100">{copy.recognition100}</option>
                  <option value="80">{copy.recognition80}</option>
                  <option value="50">{copy.recognition50}</option>
                  <option value="custom">{copy.recognitionCustom}</option>
                </UtilitySelect>
              </UtilityField>
              {row.recognition === "custom" && <UtilityField htmlFor={`tenure-custom-${row.id}`}>
                <span>{copy.customPercentLabel}</span>
                <UtilityInput
                  id={`tenure-custom-${row.id}`}
                  data-testid={`tenure-custom-${rowIndex}`}
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  value={row.customPercent}
                  onChange={(event) => updateRow(row.id, { customPercent: event.target.value })}
                />
              </UtilityField>}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label htmlFor={`tenure-current-${row.id}`} className="flex min-h-11 items-center gap-2 text-sm font-medium">
                <input
                  id={`tenure-current-${row.id}`}
                  data-testid={`tenure-current-${rowIndex}`}
                  type="checkbox"
                  className="h-5 w-5 shrink-0 accent-orange-600"
                  checked={row.current}
                  onChange={(event) => updateRow(row.id, {
                    current: event.target.checked,
                    ...(event.target.checked ? { end: seoulToday() } : {}),
                  })}
                />
                <span>{copy.currentLabel}</span>
              </label>
              {row.current && profileHireDate && <Button
                variant="secondary"
                size="sm"
                onClick={() => updateRow(row.id, { start: profileHireDate })}
                data-testid={`tenure-profile-hire-${rowIndex}`}
              >
                {copy.profileHireChip}
              </Button>}
            </div>

            <div className="mt-4 border-t border-border pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="text-sm">{copy.exclusionsLabel}</strong>
                  <p className="text-xs text-muted-foreground">{copy.exclusionsNote}</p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={row.exclusions.length >= TENURE_MAX_EXCLUSIONS_PER_ROW}
                  onClick={() => addExclusion(row.id)}
                  data-testid={`tenure-add-exclusion-${rowIndex}`}
                >
                  {copy.addExclusion}
                </Button>
              </div>
              {row.exclusions.length > 0 && <div className="mt-2 flex flex-col gap-2">
                {row.exclusions.map((exclusion, exclusionIndex) => <div key={exclusion.id} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                  <UtilityField htmlFor={`tenure-exclusion-start-${exclusion.id}`}>
                    <span>{copy.exclusionStartLabel}</span>
                    <UtilityInput
                      id={`tenure-exclusion-start-${exclusion.id}`}
                      data-testid={`tenure-exclusion-start-${rowIndex}-${exclusionIndex}`}
                      type="date"
                      min={TENURE_MIN_DATE}
                      max={TENURE_MAX_DATE}
                      value={exclusion.start}
                      onChange={(event) => updateExclusion(row.id, exclusion.id, { start: event.target.value })}
                    />
                  </UtilityField>
                  <UtilityField htmlFor={`tenure-exclusion-end-${exclusion.id}`}>
                    <span>{copy.exclusionEndLabel}</span>
                    <UtilityInput
                      id={`tenure-exclusion-end-${exclusion.id}`}
                      data-testid={`tenure-exclusion-end-${rowIndex}-${exclusionIndex}`}
                      type="date"
                      min={TENURE_MIN_DATE}
                      max={TENURE_MAX_DATE}
                      value={exclusion.end}
                      onChange={(event) => updateExclusion(row.id, exclusion.id, { end: event.target.value })}
                    />
                  </UtilityField>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={copy.removeExclusion}
                    onClick={() => removeExclusion(row.id, exclusion.id)}
                    data-testid={`tenure-remove-exclusion-${rowIndex}-${exclusionIndex}`}
                  >
                    ×
                  </Button>
                </div>)}
              </div>}
              {row.exclusions.length >= TENURE_MAX_EXCLUSIONS_PER_ROW && <p className="mt-1 text-xs text-muted-foreground">{copy.exclusionLimit}</p>}
            </div>
            {showError && <p
              className="mt-2 text-xs font-medium text-destructive"
              role="alert"
              data-testid={`tenure-row-error-${rowIndex}`}
              data-error-code={rowResult.errorCode}
            >
              {rowErrorText(rowResult.errorCode, copy)}
            </p>}
          </div>;
        })}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={rows.length >= TENURE_MAX_ROWS} onClick={addRow} data-testid="tenure-add-row">
          {copy.addRow}
        </Button>
        {rows.length >= TENURE_MAX_ROWS && <span className="text-xs text-muted-foreground">{copy.rowLimit}</span>}
      </div>
    </UtilitySectionCard>

    <UtilitySectionCard title={copy.optionsTitle}>
      <div className="grid gap-4 md:grid-cols-3">
        <div>
          <SegmentedControl<IncludeEndChoice>
            value={includeEnd ? "include" : "exclude"}
            onChange={(value) => setIncludeEnd(value === "include")}
            label={copy.optionsTitle}
            options={[
              { value: "include", label: copy.includeEndLabel },
              { value: "exclude", label: copy.excludeEndLabel },
            ]}
          />
        </div>
        <div>
          <SegmentedControl<TenureDurationMode>
            value={durationMode}
            onChange={setDurationMode}
            label={copy.durationModeLabel}
            options={[
              { value: "calendar-intervals", label: copy.durationCalendar },
              { value: "fixed-30", label: copy.durationFixed30 },
            ]}
          />
        </div>
        <UtilityField htmlFor="tenure-remainder">
          <span>{copy.remainderLabel}</span>
          <UtilitySelect
            id="tenure-remainder"
            data-testid="tenure-remainder"
            value={remainderMode}
            onChange={(event) => setRemainderMode(event.target.value as TenureRemainderMode)}
          >
            <option value="exact">{copy.remainderExact}</option>
            <option value="round-up-15">{copy.remainderRoundUp15}</option>
            <option value="floor">{copy.remainderFloor}</option>
          </UtilitySelect>
        </UtilityField>
      </div>
    </UtilitySectionCard>

    <UtilitySectionCard title={copy.summaryTitle} data-testid="tenure-summary">
      {!result.valid ? <p className="text-sm text-muted-foreground">{copy.summaryEmpty}</p> : <>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl border border-border bg-muted/40 p-4">
            <strong className="block text-2xl tracking-tight" data-testid="tenure-duration">{formatTenureDuration(result.duration, language)}</strong>
          </div>
          <dl className="m-0 grid gap-2 rounded-2xl border border-border p-4 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{copy.recognizedDaysLabel}</dt>
              <dd className="m-0 font-bold" data-testid="tenure-recognized-days">{numberFormat.format(result.recognizedDays)}{copy.dayUnit}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{copy.calendarUnionDaysLabel}</dt>
              <dd className="m-0 font-bold" data-testid="tenure-calendar-union-days">{numberFormat.format(result.calendarUnionDays)}{copy.dayUnit}</dd>
            </div>
          </dl>
        </div>
        {timeline && <div className="mt-3 min-w-0" data-testid="tenure-timeline">
          <p className="text-xs font-bold text-muted-foreground">{copy.timelineTitle} · {timeline.start} ~ {timeline.end}</p>
          <div
            className="mt-2 flex w-full min-w-0 overflow-hidden rounded-lg border border-border"
            role="img"
            aria-label={copy.timelineAriaLabel
              .replace("{employment}", numberFormat.format(timeline.daysByKind.employment))
              .replace("{gap}", numberFormat.format(timeline.daysByKind.gap))
              .replace("{overlap}", numberFormat.format(timeline.daysByKind.overlap))
              .replace("{exclusion}", numberFormat.format(timeline.daysByKind.exclusion))}
          >
            {timeline.segments.map((segment) => (
              <span
                className="block h-5 min-w-0"
                key={`${segment.kind}-${segment.start}`}
                style={{ ...TIMELINE_SEGMENT_STYLES[segment.kind], width: `${segment.ratio * 100}%` }}
              />
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" role="group" aria-label={copy.timelineTitle}>
            {TIMELINE_LEGEND_KINDS.map((kind) => (
              <span className="inline-flex items-center gap-1.5" key={kind}>
                <i className="block size-3 shrink-0 rounded-[3px] border border-border" style={TIMELINE_SEGMENT_STYLES[kind]} />
                {kind === "employment" ? copy.timelineEmployment
                  : kind === "gap" ? copy.timelineGap
                    : kind === "overlap" ? copy.timelineOverlap : copy.timelineExclusion}
              </span>
            ))}
          </div>
        </div>}
        {result.overlapRanges.length > 0 && <div className="mt-3" data-testid="tenure-overlap-ranges">
          <p className="text-xs font-bold text-muted-foreground">{copy.overlapTitle}</p>
          <ul className="mt-1 list-disc pl-5 text-sm">
            {result.overlapRanges.map((range) => <li key={`${range.start}-${range.end}`}>
              {range.start} ~ {range.end} ({numberFormat.format(range.days)}{copy.dayUnit})
            </li>)}
          </ul>
        </div>}
        {result.hasClampedExclusion && <p className="mt-3 text-xs text-muted-foreground" role="status" data-testid="tenure-clamped-notice">
          {copy.clampedNotice.replace("{count}", numberFormat.format(result.clampedExclusionCount))}
        </p>}
        <p className="mt-3 text-xs text-muted-foreground" data-testid="tenure-severance-scope">{copy.severanceScopeNote}</p>
      </>}
    </UtilitySectionCard>

    <UtilitySectionCard title={copy.rowResultTitle}>
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {result.rowResults.filter((rowResult) => rowResult.valid).map((rowResult, visibleIndex) => {
          const row = rows[rowResult.index];
          if (!row) return null;
          const company = row.company.trim();
          const shortKo = formatTenureRowShortKo(copyRows[visibleIndex]);
          const shortEn = formatTenureRowShortEn(copyRows[visibleIndex]);
          return <li key={row.id} className="rounded-2xl border border-border p-4" data-testid={`tenure-row-result-${rowResult.index}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-sm">{company || `${rowResult.index + 1}.`}</strong>
                {rowResult.qualifiesOneYearAtCompany && <span
                  className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-700 dark:bg-orange-950/50 dark:text-orange-300"
                  data-testid={`tenure-row-badge-${rowResult.index}`}
                >
                  {copy.badgeOneYear}
                </span>}
              </div>
              <span className="text-xs text-muted-foreground">{row.start} ~ {row.end}</span>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {`${copy.calendarDaysLabel}: ${numberFormat.format(rowResult.calendarDays)}${copy.dayUnit} · ${copy.rowRecognizedDaysLabel}: ${numberFormat.format(rowResult.recognizedDays)}${copy.dayUnit}`}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => void handleCopyText(shortKo)} data-testid={`tenure-row-copy-ko-${rowResult.index}`}>
                {copy.copyRowShortKo}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void handleCopyText(shortEn)} data-testid={`tenure-row-copy-en-${rowResult.index}`}>
                {copy.copyRowShortEn}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void sendToPayroll(row)} data-testid={`tenure-row-payroll-${rowResult.index}`}>
                {copy.payrollButton}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void sendToWork(row)} data-testid={`tenure-row-work-${rowResult.index}`}>
                {copy.workButton}
              </Button>
            </div>
          </li>;
        })}
      </ol>
      {actionError && <p className="mt-3 text-xs font-medium text-destructive" role="alert" data-testid="tenure-handoff-error">{actionError}</p>}
    </UtilitySectionCard>

    <UtilitySectionCard title={copy.copyTitle}>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={!result.valid} onClick={() => void handleCopy("ko")} data-testid="tenure-copy-ko">
          {copy.copyKo}
        </Button>
        <Button variant="secondary" size="sm" disabled={!result.valid} onClick={() => void handleCopy("en")} data-testid="tenure-copy-en">
          {copy.copyEn}
        </Button>
        <Button variant="secondary" size="sm" disabled={!result.valid} onClick={() => void handleCopy("tsv")} data-testid="tenure-copy-tsv">
          {copy.copyTsv}
        </Button>
      </div>
      {copyStatus !== "idle" && <p className="mt-2 text-xs text-muted-foreground" role="status" data-testid="tenure-copy-status">
        {copyStatus === "copied" ? copy.copied : copy.copyFailed}
      </p>}
    </UtilitySectionCard>

    {completedKey > 0 && <PostActionRetentionBar toolId="tenure-calculator" completedKey={completedKey} />}
    <ToolGuideWrapper slug="tenure-calculator" />
  </UtilityPage>;
}
