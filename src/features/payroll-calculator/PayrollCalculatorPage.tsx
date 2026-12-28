import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Banknote, Calculator, Check, Copy, Landmark } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import { consumeFormHandoff, validatePayrollFormHandoffData, type FormHandoffSource } from "../../app/formHandoff";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { PageHeader, SegmentedControl } from "../../components/ui";
import { Button, buttonVariants } from "../../components/ui/button";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { ToolIntro } from "../../components/ToolIntro";
import {
  UtilityField,
  UtilityInput,
  UtilityNotice,
  UtilityPage,
  UtilitySectionCard,
} from "../../components/UtilitySurface";
import { localIsoDate } from "../../utils/date";
import {
  calculateNetPayDetailed,
  calculateSeveranceDetailed,
  calculateThreeMonthDays,
  calculateWeeklyPayDetailed,
  PAYROLL_SALARY_TABLE_BRACKETS,
  PAYROLL_STANDARD,
  parsePayrollQuery,
  salaryInBasis,
  monthlySalaryFromBasis,
  type PayBasis,
  type PayrollMode,
  type WorkplaceSize,
} from "./payroll";

const fieldGridClassName = "grid grid-cols-3 gap-[11px] max-[620px]:grid-cols-1";
const chipClassName = "min-h-9 rounded-full max-[620px]:min-h-11";

function formatRate(rate: number) { return Number((rate * 100).toFixed(3)).toString(); }

function handoffStatusCopy(language: "ko" | "en", sourceTool: FormHandoffSource) {
  if (language === "ko") {
    return {
      message: sourceTool === "tenure-calculator"
        ? "재직 기간 계산기에서 보낸 값을 적용했습니다."
        : "연차 계산기에서 보낸 값을 적용했습니다.",
      undo: "되돌리기",
      close: "닫기",
    };
  }
  return {
    message: sourceTool === "tenure-calculator"
      ? "Applied the values sent from the tenure calculator."
      : "Applied the values sent from the leave calculator.",
    undo: "Undo",
    close: "Close",
  };
}

interface PayrollHandoffNotice {
  sourceTool: FormHandoffSource;
  applied: { mode: boolean; annualLeavePay: boolean; hireDate: boolean; retirementDate: boolean };
}

function formatNumber(value: number, language: "ko" | "en", maximumFractionDigits = 0) {
  return new Intl.NumberFormat(language === "en" ? "en-US" : "ko-KR", { maximumFractionDigits }).format(value);
}

function formatInputValue(value: number, allowDecimal: boolean) {
  if (!Number.isFinite(value)) return "";
  if (allowDecimal) return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Math.round(value));
}

function amountWords(value: number, language: "ko" | "en", t: (key: string, options?: Record<string, unknown>) => string) {
  if (!Number.isFinite(value) || value <= 0) return "";
  if (language === "ko") {
    const eok = Math.floor(value / 100_000_000);
    const man = Math.floor((value % 100_000_000) / 10_000);
    const won = Math.floor(value % 10_000);
    const parts: string[] = [];
    if (eok > 0) parts.push(`${formatNumber(eok, language)}${t("payroll.amountWord.eok")}`);
    if (man > 0) parts.push(`${formatNumber(man, language)}${t("payroll.amountWord.man")}`);
    if (won > 0) parts.push(`${formatNumber(won, language)}${t("payroll.amountWord.won")}`);
    else if (eok > 0 || man > 0) parts.push(t("payroll.amountWord.won"));
    return parts.join(" ");
  }
  if (value >= 1_000_000) return t("payroll.amountHintMillion", { value: (value / 1_000_000).toFixed(1) });
  if (value >= 1_000) return t("payroll.amountHintThousand", { value: (value / 1_000).toFixed(1) });
  return t("payroll.amountHintWon", { value: formatNumber(value, language) });
}

function validIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function safeThreeMonthDays(value: string) {
  if (!validIsoDate(value)) return null;
  try { return calculateThreeMonthDays(value); }
  catch { return null; }
}

async function copyToClipboard(text: string) {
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

function AmountInput({ id, label, value, onChange, suffix, help, testId, allowDecimal = false }: {
  id?: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  suffix: string;
  help?: string;
  testId: string;
  allowDecimal?: boolean;
}) {
  const { t, i18n } = useTranslation("features");
  const language = i18n.resolvedLanguage?.startsWith("en") ? "en" : "ko";
  const generatedId = useId();
  const inputId = id ?? `payroll-amount-${generatedId.replaceAll(":", "")}`;
  const [draft, setDraft] = useState<{ base: number; text: string } | null>(null);
  const displayText = draft && draft.base === value ? draft.text : formatInputValue(value, allowDecimal);
  const handleChange = (raw: string) => {
    let cleaned = raw.replace(allowDecimal ? /[^\d.]/g : /[^\d]/g, "");
    if (allowDecimal) {
      const first = cleaned.indexOf(".");
      if (first !== -1) cleaned = `${cleaned.slice(0, first + 1)}${cleaned.slice(first + 1).replaceAll(".", "")}`;
    }
    if (cleaned === "") {
      setDraft({ base: 0, text: "" });
      onChange(0);
      return;
    }
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) return;
    const [integerPart, decimalPart] = cleaned.split(".");
    const formattedInteger = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Number(integerPart || "0"));
    const text = decimalPart !== undefined ? `${formattedInteger}.${decimalPart}` : formattedInteger;
    const next = Math.max(0, parsed);
    setDraft({ base: next, text });
    onChange(next);
  };
  const hint = amountWords(value, language, t as unknown as (key: string, options?: Record<string, unknown>) => string);
  return <UtilityField htmlFor={inputId}>
    <span>{label}</span>
    <div className="flex min-w-0 items-center overflow-hidden rounded-xl border border-input bg-background">
      <UtilityInput id={inputId} data-testid={testId} className="border-0 bg-transparent ring-0 focus-visible:ring-0" type="text" inputMode={allowDecimal ? "decimal" : "numeric"} value={displayText} onChange={(event) => handleChange(event.target.value)} />
      <b className="shrink-0 pr-3 text-xs text-muted-foreground">{suffix}</b>
    </div>
    {help && <small className="text-xs font-medium text-muted-foreground">{help}</small>}
    {hint && <small className="text-xs text-muted-foreground" data-testid={`${testId}-hint`}>{hint}</small>}
  </UtilityField>;
}

function PlainNumberInput({ id, label, value, onChange, suffix, help, testId, min = 0, step = "1", allowDecimal = false }: {
  id?: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  suffix: string;
  help?: string;
  testId: string;
  min?: number;
  step?: string;
  allowDecimal?: boolean;
}) {
  const generatedId = useId();
  const inputId = id ?? `payroll-number-${generatedId.replaceAll(":", "")}`;
  return <UtilityField htmlFor={inputId}>
    <span>{label}</span>
    <div className="flex min-w-0 items-center overflow-hidden rounded-xl border border-input bg-background">
      <UtilityInput id={inputId} data-testid={testId} className="border-0 bg-transparent ring-0 focus-visible:ring-0" type="number" inputMode={allowDecimal ? "decimal" : "numeric"} min={min} step={step} value={Number.isFinite(value) ? value : 0} onChange={(event) => {
        const parsed = event.target.value === "" ? 0 : Number(event.target.value);
        onChange(Number.isFinite(parsed) ? Math.max(min, parsed) : 0);
      }} />
      <b className="shrink-0 pr-3 text-xs text-muted-foreground">{suffix}</b>
    </div>
    {help && <small className="text-xs font-medium text-muted-foreground">{help}</small>}
  </UtilityField>;
}

function DateInput({ id, label, value, onChange, testId }: { id: string; label: string; value: string; onChange: (value: string) => void; testId: string }) {
  return <UtilityField htmlFor={id}>
    <span>{label}</span>
    <UtilityInput id={id} data-testid={testId} type="date" min="1900-01-01" max="2050-12-31" value={value} onChange={(event) => onChange(event.target.value)} />
  </UtilityField>;
}

function PayrollHero({ icon, value, label }: { icon: React.ReactNode; value: string; label: string }) {
  return <div className="mb-[15px] flex items-center gap-4 rounded-2xl border border-orange-200 bg-orange-50/70 p-5 text-orange-700 dark:border-orange-900 dark:bg-orange-950/40 dark:text-orange-300" data-testid="payroll-result">
    {icon}
    <div className="min-w-0">
      <strong className="block break-words text-3xl tracking-[-.045em] text-foreground">{value}</strong>
      <p className="mt-1 text-sm text-muted-foreground">{label}</p>
    </div>
  </div>;
}

function Row({ label, value, formatter, total = false }: { label: string; value: number; formatter: Intl.NumberFormat; total?: boolean }) {
  return <div className={`flex justify-between gap-5 px-1 py-2.5 text-sm ${total ? "mt-1 border-0 font-bold text-orange-700 dark:text-orange-300" : "border-b border-border"}`}>
    <dt className={total ? undefined : "text-muted-foreground"}>{label}</dt>
    <dd className="m-0 text-right font-bold">{formatter.format(value)}</dd>
  </div>;
}

function TextRow({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-5 border-b border-border px-1 py-2.5 text-sm">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="m-0 text-right font-bold">{value}</dd>
  </div>;
}

function CopySummaryButton({ testId, text, onCopied }: { testId: string; text: string; onCopied?: () => void }) {
  const { t } = useTranslation("features");
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const handleCopy = async () => {
    try { await copyToClipboard(text); setState("copied"); onCopied?.(); }
    catch { setState("failed"); }
  };
  return <div className="mt-3 flex flex-wrap items-center gap-2">
    <Button variant="secondary" size="sm" className={chipClassName} data-testid={testId} onClick={handleCopy}>
      {state === "copied" ? <Check size={14} /> : <Copy size={14} />}
      {t("payroll.copySummary")}
    </Button>
    <span className="text-xs text-muted-foreground" role="status" aria-live="polite" data-testid={`${testId}-status`}>
      {state === "copied" ? t("payroll.copied") : state === "failed" ? t("payroll.copyFailed") : ""}
    </span>
  </div>;
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-xl border border-border bg-background p-3">
    <p className="text-xs font-medium text-muted-foreground">{label}</p>
    <p className="mt-1 break-words text-lg font-bold tracking-tight">{value}</p>
  </div>;
}

export function PayrollCalculatorPage() {
  const { t, i18n } = useTranslation("features");
  const language = i18n.resolvedLanguage?.startsWith("en") ? "en" : "ko";
  const location = useLocation();
  const navigate = useNavigate();
  const handoffInitialized = useRef(false);
  const won = useMemo(() => new Intl.NumberFormat(language === "en" ? "en-US" : "ko-KR", { style: "currency", currency: "KRW", maximumFractionDigits: 0 }), [language]);
  const [defaults] = useState(() => ({
    mode: "weekly" as PayrollMode,
    hireDate: "2023-01-01",
    retirementDate: localIsoDate(),
    annualLeavePay: 0,
  }));
  const [mode, setMode] = useState<PayrollMode>(defaults.mode);
  const [completedKey, setCompletedKey] = useState<number | null>(null);
  const [handoffNotice, setHandoffNotice] = useState<PayrollHandoffNotice | null>(null);
  const handleCopied = () => setCompletedKey(value => (value ?? 0) + 1);

  const [hours, setHours] = useState(40);
  const [wage, setWage] = useState(10_500);
  const [workplaceSize, setWorkplaceSize] = useState<WorkplaceSize>("over5");
  const [overtimeHours, setOvertimeHours] = useState(0);

  const [basis, setBasis] = useState<PayBasis>("monthly");
  const [monthlySalary, setMonthlySalary] = useState(3_000_000);
  const [severanceIncluded, setSeveranceIncluded] = useState(false);
  const [dependents, setDependents] = useState(1);
  const [children, setChildren] = useState(0);
  const [nonTaxable, setNonTaxable] = useState(0);
  const [taxRatePercent, setTaxRatePercent] = useState(100);
  const [smeReduction, setSmeReduction] = useState(false);

  const [hireDate, setHireDate] = useState(defaults.hireDate);
  const [retirementDate, setRetirementDate] = useState(defaults.retirementDate);
  const [severanceWeeklyHours, setSeveranceWeeklyHours] = useState(40);
  const [threeMonthWages, setThreeMonthWages] = useState(9_000_000);
  const [annualBonus, setAnnualBonus] = useState(0);
  const [annualLeavePay, setAnnualLeavePay] = useState(defaults.annualLeavePay);
  const [periodManual, setPeriodManual] = useState(false);
  const [periodDays, setPeriodDays] = useState(() => safeThreeMonthDays(defaults.retirementDate) ?? 92);
  const [dailyOrdinaryWage, setDailyOrdinaryWage] = useState(0);

  useEffect(() => {
    if (handoffInitialized.current) return;
    handoffInitialized.current = true;
    const handoff = consumeFormHandoff("payroll-calculator", validatePayrollFormHandoffData);
    if (handoff) {
      const applied = { mode: false, annualLeavePay: false, hireDate: false, retirementDate: false };
      const data = handoff.data;
      if (data.mode === "weekly" || data.mode === "net" || data.mode === "severance") {
        setMode(data.mode);
        applied.mode = true;
      }
      if (typeof data.annualLeavePay === "number") {
        setAnnualLeavePay(data.annualLeavePay);
        applied.annualLeavePay = true;
      }
      if (typeof data.hireDate === "string") {
        setHireDate(data.hireDate);
        applied.hireDate = true;
      }
      if (typeof data.retirementDate === "string") {
        setRetirementDate(data.retirementDate);
        applied.retirementDate = true;
      }
      setHandoffNotice({ sourceTool: handoff.sourceTool, applied });
      return;
    }
    const query = parsePayrollQuery(location.search);
    const hasQuery = query.mode !== undefined
      || query.annualLeavePay !== undefined
      || query.hireDate !== undefined
      || query.retirementDate !== undefined;
    if (!hasQuery) return;
    const applied = { mode: false, annualLeavePay: false, hireDate: false, retirementDate: false };
    if (query.mode !== undefined) {
      setMode(query.mode);
      applied.mode = true;
    }
    if (query.annualLeavePay !== undefined) {
      setAnnualLeavePay(query.annualLeavePay);
      applied.annualLeavePay = true;
    }
    if (query.hireDate !== undefined) {
      setHireDate(query.hireDate);
      applied.hireDate = true;
    }
    if (query.retirementDate !== undefined) {
      setRetirementDate(query.retirementDate);
      applied.retirementDate = true;
    }
    setHandoffNotice({ sourceTool: "work-calculator", applied });
    navigate({ pathname: location.pathname, search: "" }, { replace: true, state: location.state });
  }, []);

  useEffect(() => {
    if (periodManual) return;
    const next = safeThreeMonthDays(retirementDate);
    if (next !== null) setPeriodDays(next);
  }, [retirementDate, periodManual]);

  const undoHandoff = () => {
    if (!handoffNotice) return;
    if (handoffNotice.applied.mode) setMode(defaults.mode);
    if (handoffNotice.applied.annualLeavePay) setAnnualLeavePay(defaults.annualLeavePay);
    if (handoffNotice.applied.hireDate) setHireDate(defaults.hireDate);
    if (handoffNotice.applied.retirementDate) setRetirementDate(defaults.retirementDate);
    setHandoffNotice(null);
  };

  const autoPeriodDays = useMemo(() => safeThreeMonthDays(retirementDate), [retirementDate]);
  const weekly = useMemo(() => calculateWeeklyPayDetailed({ weeklyHours: hours, hourlyWage: wage, overtimeHours, workplaceSize }), [hours, wage, overtimeHours, workplaceSize]);
  const net = useMemo(() => calculateNetPayDetailed({
    monthlySalary,
    dependents,
    children,
    nonTaxable,
    withholdingRatePercent: taxRatePercent,
    smeReduction,
  }), [monthlySalary, dependents, children, nonTaxable, taxRatePercent, smeReduction]);
  const severanceDatesValid = validIsoDate(hireDate) && validIsoDate(retirementDate) && hireDate <= retirementDate;
  const severance = useMemo(() => severanceDatesValid ? calculateSeveranceDetailed({
    hireDate,
    retirementDate,
    wagesThreeMonths: threeMonthWages,
    annualBonus,
    annualLeavePay,
    periodDays,
    weeklyHours: severanceWeeklyHours,
    dailyOrdinaryWage,
  }) : null, [severanceDatesValid, hireDate, retirementDate, threeMonthWages, annualBonus, annualLeavePay, periodDays, severanceWeeklyHours, dailyOrdinaryWage]);

  const displayedSalary = basis === "monthly" ? monthlySalary : salaryInBasis(monthlySalary, "annual", severanceIncluded);
  const handleSalaryChange = (value: number) => {
    if (basis === "monthly") setMonthlySalary(value);
    else setMonthlySalary(monthlySalaryFromBasis(value, "annual", severanceIncluded));
  };
  const handleSeveranceIncludedChange = (included: boolean) => {
    if (basis === "annual") {
      const annualValue = salaryInBasis(monthlySalary, "annual", severanceIncluded);
      setMonthlySalary(monthlySalaryFromBasis(annualValue, "annual", included));
    }
    setSeveranceIncluded(included);
  };
  const currentAnnual = salaryInBasis(monthlySalary, "annual", severanceIncluded);
  const closestBracket = PAYROLL_SALARY_TABLE_BRACKETS.reduce((best, annual) =>
    Math.abs(annual - currentAnnual) < Math.abs(best - currentAnnual) ? annual : best, PAYROLL_SALARY_TABLE_BRACKETS[0]);
  const salaryRows = useMemo(() => PAYROLL_SALARY_TABLE_BRACKETS.map((annual) => {
    const monthlyGross = monthlySalaryFromBasis(annual, "annual", severanceIncluded);
    const detail = calculateNetPayDetailed({
      monthlySalary: monthlyGross,
      dependents,
      children,
      nonTaxable,
      withholdingRatePercent: taxRatePercent,
      smeReduction,
    });
    return { annual, monthlyGross, deductions: detail.deductions, net: detail.net };
  }), [severanceIncluded, dependents, children, nonTaxable, taxRatePercent, smeReduction]);

  const summaryWeekly = [
    t("payroll.summaryTitleWeekly"),
    t("payroll.summaryLine", { label: t("payroll.weeklyHours"), value: `${hours}${t("payroll.hours")}` }),
    t("payroll.summaryLine", { label: t("payroll.hourlyWage"), value: won.format(wage) }),
    t("payroll.summaryLine", { label: t("payroll.workplaceSize"), value: t(workplaceSize === "over5" ? "payroll.over5" : "payroll.under5") }),
    t("payroll.summaryLine", { label: t("payroll.weeklyAllowanceRow"), value: won.format(weekly.allowance) }),
    t("payroll.summaryLine", { label: t("payroll.effectiveHourlyWage"), value: won.format(weekly.effectiveHourlyWage) }),
    t("payroll.summaryLine", { label: t("payroll.weeklyTotalPay"), value: won.format(weekly.weeklyTotal) }),
    t("payroll.summaryLine", { label: t("payroll.monthlyEstimatedPay"), value: won.format(weekly.monthlyEstimatedPay) }),
  ].join("\n");
  const summaryNet = [
    t("payroll.summaryTitleNet"),
    t("payroll.summaryLine", { label: t("payroll.salaryMonthly"), value: won.format(net.grossMonthly) }),
    t("payroll.summaryLine", { label: t("payroll.nonTaxableSalary"), value: won.format(net.nonTaxableMonthly) }),
    t("payroll.summaryLine", { label: t("payroll.breakdown.taxableMonthly"), value: won.format(net.taxableMonthly) }),
    t("payroll.summaryLine", { label: t("payroll.deductionTotal"), value: won.format(net.deductions) }),
    t("payroll.summaryLine", { label: t("payroll.estimatedNet"), value: won.format(net.net) }),
    t("payroll.summaryLine", { label: t("payroll.breakdown.annualNet"), value: won.format(net.net * 12) }),
  ].join("\n");
  const summarySeverance = severance ? [
    t("payroll.summaryTitleSeverance"),
    t("payroll.summaryLine", { label: t("payroll.hireDate"), value: hireDate }),
    t("payroll.summaryLine", { label: t("payroll.retirementDate"), value: retirementDate }),
    t("payroll.summaryLine", { label: t("payroll.periodDays"), value: `${periodDays}${t("payroll.days")}` }),
    t("payroll.summaryLine", { label: t("payroll.grossSeverance"), value: won.format(severance.severance) }),
    t("payroll.summaryLine", { label: t("payroll.retirementIncomeTax"), value: won.format(severance.tax.incomeTax) }),
    t("payroll.summaryLine", { label: t("payroll.retirementLocalTax"), value: won.format(severance.tax.localTax) }),
    t("payroll.summaryLine", { label: t("payroll.severanceNetPayLabel"), value: won.format(severance.tax.netSeverance) }),
  ].join("\n") : t("payroll.summaryTitleSeverance");

  const statusCopy = handoffNotice ? handoffStatusCopy(language, handoffNotice.sourceTool) : null;
  return <UtilityPage toolId="payroll-calculator">
    <PageHeader intro={<ToolIntro toolId="payroll-calculator" guideSlug="payroll" />} eyebrow="PAYROLL" title={t("payroll.title")} description={t("payroll.description")}><PrivacyBanner compact /></PageHeader>
    {handoffNotice && statusCopy && <div role="status" data-testid="payroll-handoff-status" className="mb-[15px] flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-muted/40 px-3 py-2 text-sm">
      <span>{statusCopy.message}</span>
      <Button variant="secondary" size="sm" className={chipClassName} onClick={undoHandoff} data-testid="payroll-handoff-undo">{statusCopy.undo}</Button>
      <Button variant="ghost" size="sm" className={chipClassName} onClick={() => setHandoffNotice(null)} data-testid="payroll-handoff-close">{statusCopy.close}</Button>
    </div>}
    <UtilityNotice className="mt-1 mb-[18px]" kind="success"><strong>{t("payroll.koreanNotice")}</strong></UtilityNotice>
    <div className="mb-4 mt-1 rounded-2xl bg-muted p-1" data-testid="payroll-mode">
      <SegmentedControl value={mode} onChange={(value) => { setMode(value); if (handoffNotice?.applied.mode) setHandoffNotice(null); }} label={t("payroll.modeLabel")} options={[
        { value: "weekly", label: t("payroll.weekly") },
        { value: "net", label: t("payroll.net") },
        { value: "severance", label: t("payroll.severance") },
      ]} />
    </div>

    {mode === "weekly" && <>
      <UtilitySectionCard title={t("payroll.conditions")}>
        <div className={fieldGridClassName}>
          <PlainNumberInput label={t("payroll.weeklyHours")} value={hours} onChange={setHours} suffix={t("payroll.hours")} testId="payroll-weekly-hours" step="0.01" allowDecimal />
          <AmountInput label={t("payroll.hourlyWage")} value={wage} onChange={setWage} suffix={t("payroll.won")} testId="payroll-weekly-wage" allowDecimal />
          <PlainNumberInput label={t("payroll.overtimeHours")} value={overtimeHours} onChange={setOvertimeHours} suffix={t("payroll.hours")} testId="payroll-overtime-hours" step="0.01" allowDecimal />
        </div>
        <p className="mt-3 text-xs text-muted-foreground" data-testid="payroll-minimum-wage-notice">{t("payroll.minimumWageNotice", { wage: formatNumber(PAYROLL_STANDARD.minimumWage2026, language), monthly: formatNumber(PAYROLL_STANDARD.minimumWage2026Monthly, language) })}</p>
        {wage < PAYROLL_STANDARD.minimumWage2026 && <UtilityNotice className="mt-3" kind="warning" data-testid="payroll-minimum-wage-warning" actions={
          <Button variant="secondary" size="sm" className={chipClassName} data-testid="payroll-apply-minimum-wage" onClick={() => setWage(PAYROLL_STANDARD.minimumWage2026)}>
            {t("payroll.applyMinimumWage", { wage: formatNumber(PAYROLL_STANDARD.minimumWage2026, language) })}
          </Button>
        }>{t("payroll.minimumWageWarning", { wage: formatNumber(wage, language, 2), minimum: formatNumber(PAYROLL_STANDARD.minimumWage2026, language) })}</UtilityNotice>}
        <div className="mt-4" data-testid="payroll-workplace-size">
          <p className="mb-1 text-xs font-bold text-muted-foreground">{t("payroll.workplaceSize")}</p>
          <SegmentedControl value={workplaceSize} onChange={setWorkplaceSize} label={t("payroll.workplaceSize")} options={[
            { value: "over5", label: t("payroll.over5") },
            { value: "under5", label: t("payroll.under5") },
          ]} />
          <small className="mt-1 block text-xs text-muted-foreground" data-testid="payroll-workplace-size-help">{t("payroll.workplaceSizeHelp")}</small>
        </div>
      </UtilitySectionCard>
      <PayrollHero icon={<Banknote />} value={won.format(weekly.allowance)} label={weekly.eligible ? t("payroll.weeklyEligible", { hours: weekly.paidHours.toFixed(1) }) : t("payroll.weeklyIneligible")} />
      <UtilitySectionCard title={t("payroll.weeklyBreakdownTitle")}>
        <div className="mb-3 grid grid-cols-3 gap-3 max-[620px]:grid-cols-1">
          <MetricCard label={t("payroll.effectiveHourlyWage")} value={won.format(weekly.effectiveHourlyWage)} />
          <MetricCard label={t("payroll.weeklyTotalPay")} value={won.format(weekly.weeklyTotal)} />
          <MetricCard label={t("payroll.monthlyEstimatedPay")} value={won.format(weekly.monthlyEstimatedPay)} />
        </div>
        <dl className="m-0" data-testid="payroll-weekly-breakdown">
          <Row label={t("payroll.baseWeeklyPay")} value={weekly.baseWeeklyPay} formatter={won} />
          <Row label={t("payroll.weeklyAllowanceRow")} value={weekly.allowance} formatter={won} />
          <Row label={`${t("payroll.overtimePay")} (${t("payroll.overtimeMultiplier", { multiplier: weekly.multiplier })})`} value={weekly.extraPay} formatter={won} />
          <Row label={t("payroll.weeklyTotalPay")} value={weekly.weeklyTotal} formatter={won} total />
        </dl>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t("payroll.monthlyFormulaNote")}</p>
        <CopySummaryButton testId="payroll-copy-weekly" text={summaryWeekly} onCopied={handleCopied} />
      </UtilitySectionCard>
    </>}

    {mode === "net" && <>
      <UtilitySectionCard title={t("payroll.payInfo")}>
        <div className="mb-3" data-testid="payroll-basis">
          <p className="mb-1 text-xs font-bold text-muted-foreground">{t("payroll.payBasisLabel")}</p>
          <SegmentedControl value={basis} onChange={setBasis} label={t("payroll.payBasisLabel")} options={[
            { value: "monthly", label: t("payroll.monthlyBasis") },
            { value: "annual", label: t("payroll.annualBasis") },
          ]} />
        </div>
        <div className="mb-3" data-testid="payroll-severance-included">
          <p className="mb-1 text-xs font-bold text-muted-foreground">{t("payroll.severanceOptionLabel")}</p>
          <SegmentedControl value={severanceIncluded ? "included" : "separate"} onChange={(value) => handleSeveranceIncludedChange(value === "included")} label={t("payroll.severanceOptionLabel")} options={[
            { value: "separate", label: t("payroll.severanceSeparate") },
            { value: "included", label: t("payroll.severanceIncluded") },
          ]} />
        </div>
        <div className="mb-3 flex flex-col gap-2">
          <p className="text-xs font-bold text-muted-foreground">{t("payroll.annualPresetsLabel")}</p>
          <div className="flex flex-wrap gap-2" data-testid="payroll-annual-presets">
            {([["payroll.presetAnnual30m", 30_000_000], ["payroll.presetAnnual40m", 40_000_000], ["payroll.presetAnnual50m", 50_000_000], ["payroll.presetAnnual70m", 70_000_000], ["payroll.presetAnnual100m", 100_000_000]] as const).map(([key, value]) => (
              <Button key={value} variant="secondary" size="sm" className={chipClassName} onClick={() => { setBasis("annual"); setMonthlySalary(monthlySalaryFromBasis(value, "annual", severanceIncluded)); }}>{t(key)}</Button>
            ))}
          </div>
          <p className="text-xs font-bold text-muted-foreground">{t("payroll.nonTaxablePresetsLabel")}</p>
          <div className="flex flex-wrap gap-2" data-testid="payroll-nontaxable-presets">
            <Button variant="secondary" size="sm" className={chipClassName} data-testid="payroll-nontaxable-none" onClick={() => setNonTaxable(0)}>{t("payroll.nonTaxableNone")}</Button>
            <Button variant="secondary" size="sm" className={chipClassName} data-testid="payroll-nontaxable-meal" onClick={() => setNonTaxable(200_000)}>{t("payroll.nonTaxableMeal")}</Button>
            <Button variant="secondary" size="sm" className={chipClassName} data-testid="payroll-nontaxable-meal-car" onClick={() => setNonTaxable(400_000)}>{t("payroll.nonTaxableMealCar")}</Button>
          </div>
        </div>
        <div className={fieldGridClassName}>
          <AmountInput label={basis === "monthly" ? t("payroll.salaryMonthly") : t("payroll.salaryAnnual")} value={displayedSalary} onChange={handleSalaryChange} suffix={t("payroll.won")} testId="payroll-salary" />
          <AmountInput label={t("payroll.nonTaxableSalary")} value={nonTaxable} onChange={setNonTaxable} suffix={t("payroll.won")} help={t("payroll.nonTaxableHelp")} testId="payroll-non-taxable" />
          <PlainNumberInput label={t("payroll.dependents")} value={dependents} onChange={setDependents} suffix={t("payroll.people")} testId="payroll-dependents" min={1} />
          <PlainNumberInput label={t("payroll.children")} value={children} onChange={setChildren} suffix={t("payroll.people")} testId="payroll-children" />
        </div>
      </UtilitySectionCard>
      <UtilitySectionCard title={t("payroll.withholdingRate")}>
        <div data-testid="payroll-withholding-rate">
          <SegmentedControl value={String(taxRatePercent)} onChange={(value) => setTaxRatePercent(Number(value))} label={t("payroll.withholdingRate")} options={[
            { value: "80", label: "80%" },
            { value: "100", label: "100%" },
            { value: "120", label: "120%" },
          ]} />
        </div>
        <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium" htmlFor="payroll-sme-reduction">
          <input id="payroll-sme-reduction" data-testid="payroll-sme-reduction" type="checkbox" className="h-5 w-5 shrink-0 accent-orange-600" checked={smeReduction} onChange={(event) => setSmeReduction(event.target.checked)} />
          <span>{t("payroll.smeReduction")}</span>
        </label>
        {smeReduction && <p className="mt-1 text-xs font-medium text-muted-foreground" data-testid="payroll-sme-reduction-info">{t("payroll.smeReductionApplied", { amount: won.format(net.smeReductionMonthly) })}</p>}
      </UtilitySectionCard>
      <PayrollHero icon={<Calculator />} value={won.format(net.net)} label={t("payroll.estimatedNet")} />
      <UtilitySectionCard title={t("payroll.deductions")}>
        <dl className="m-0" data-testid="payroll-breakdown">
          <Row label={t("payroll.breakdown.grossMonthly")} value={net.grossMonthly} formatter={won} />
          {net.nonTaxableMonthly > 0 && <Row label={t("payroll.breakdown.nonTaxable")} value={net.nonTaxableMonthly} formatter={won} />}
          <Row label={t("payroll.breakdown.taxableMonthly")} value={net.taxableMonthly} formatter={won} />
          <Row label={t("payroll.pension")} value={net.pension} formatter={won} />
          <Row label={t("payroll.health")} value={net.health} formatter={won} />
          <Row label={t("payroll.care")} value={net.longTermCare} formatter={won} />
          <Row label={t("payroll.employment")} value={net.employment} formatter={won} />
          <Row label={t("payroll.incomeTax")} value={net.incomeTax} formatter={won} />
          <Row label={t("payroll.localTax")} value={net.localTax} formatter={won} />
          <Row label={t("payroll.deductionTotal")} value={net.deductions} formatter={won} total />
          <Row label={t("payroll.breakdown.annualNet")} value={net.net * 12} formatter={won} />
        </dl>
        <CopySummaryButton testId="payroll-copy-net" text={summaryNet} onCopied={handleCopied} />
      </UtilitySectionCard>
      <details className="mb-[15px] rounded-2xl border border-border bg-background p-4" data-testid="payroll-salary-table">
        <summary className="min-h-9 cursor-pointer text-sm font-bold">{t("payroll.salaryTableTitle")}</summary>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t("payroll.salaryTableHelp")}</p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th scope="col" className="px-2 py-2 font-bold">{t("payroll.tableAnnual")}</th>
                <th scope="col" className="px-2 py-2 font-bold">{t("payroll.tableMonthlyGross")}</th>
                <th scope="col" className="px-2 py-2 font-bold">{t("payroll.tableDeductions")}</th>
                <th scope="col" className="px-2 py-2 font-bold">{t("payroll.tableMonthlyNet")}</th>
                <th scope="col" className="px-2 py-2 font-bold"><span className="sr-only">{t("payroll.tableApply")}</span></th>
              </tr>
            </thead>
            <tbody>
              {salaryRows.map((row) => {
                const current = row.annual === closestBracket;
                return <tr key={row.annual} className={`border-b border-border ${current ? "bg-orange-50/70 font-bold dark:bg-orange-950/30" : ""}`} data-testid={`payroll-salary-row-${row.annual}`}>
                  <th scope="row" className="px-2 py-2 font-bold">{won.format(row.annual)}{current && <span className="ml-1 text-[10px] font-medium text-orange-700 dark:text-orange-300">{t("payroll.tableCurrent")}</span>}</th>
                  <td className="px-2 py-2">{won.format(row.monthlyGross)}</td>
                  <td className="px-2 py-2">{won.format(row.deductions)}</td>
                  <td className="px-2 py-2 font-bold">{won.format(row.net)}</td>
                  <td className="px-2 py-2 text-right">
                    <Button variant="secondary" size="sm" className="min-h-9 max-[620px]:min-h-11" data-testid={`payroll-salary-apply-${row.annual}`} aria-label={t("payroll.tableApplyAria", { annual: won.format(row.annual) })} onClick={() => { setBasis("annual"); setMonthlySalary(monthlySalaryFromBasis(row.annual, "annual", severanceIncluded)); }}>{t("payroll.tableApply")}</Button>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      </details>
    </>}

    {mode === "severance" && <>
      <UtilitySectionCard title={t("payroll.servicePay")}>
        <div className={fieldGridClassName}>
          <DateInput id="payroll-hire-date" label={t("payroll.hireDate")} value={hireDate} onChange={(value) => { setHireDate(value); if (handoffNotice?.applied.hireDate) setHandoffNotice(null); }} testId="payroll-hire-date" />
          <DateInput id="payroll-retirement-date" label={t("payroll.retirementDate")} value={retirementDate} onChange={(value) => { setRetirementDate(value); if (handoffNotice?.applied.retirementDate) setHandoffNotice(null); }} testId="payroll-retirement-date" />
          <PlainNumberInput label={t("payroll.severanceWeeklyHours")} value={severanceWeeklyHours} onChange={setSeveranceWeeklyHours} suffix={t("payroll.hours")} help={t("payroll.severanceWeeklyHoursHelp")} testId="payroll-severance-weekly-hours" step="0.01" allowDecimal />
          <AmountInput label={t("payroll.wagesThreeMonths")} value={threeMonthWages} onChange={setThreeMonthWages} suffix={t("payroll.won")} testId="payroll-wages-three-months" />
          <AmountInput label={t("payroll.annualBonus")} value={annualBonus} onChange={setAnnualBonus} suffix={t("payroll.won")} testId="payroll-annual-bonus" />
          <AmountInput label={t("payroll.annualLeavePay")} value={annualLeavePay} onChange={(value) => { setAnnualLeavePay(value); if (handoffNotice?.applied.annualLeavePay) setHandoffNotice(null); }} suffix={t("payroll.won")} testId="payroll-annual-leave-pay" />
          <AmountInput label={t("payroll.dailyOrdinaryWage")} value={dailyOrdinaryWage} onChange={setDailyOrdinaryWage} suffix={t("payroll.won")} help={t("payroll.dailyOrdinaryWageHelp")} testId="payroll-daily-ordinary-wage" />
          <PlainNumberInput label={t("payroll.periodDays")} value={periodDays} onChange={(value) => { setPeriodManual(true); setPeriodDays(value); }} suffix={t("payroll.days")} help={t("payroll.periodDaysAutoHelp")} testId="payroll-period-days" />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {autoPeriodDays !== null && <span className="text-xs text-muted-foreground" data-testid="payroll-auto-period-days">{t("payroll.threeMonthDaysAuto", { days: autoPeriodDays })}</span>}
          {periodManual && autoPeriodDays !== null && <Button variant="secondary" size="sm" className={chipClassName} data-testid="payroll-period-reset" onClick={() => { setPeriodDays(autoPeriodDays); setPeriodManual(false); }}>{t("payroll.threeMonthDaysReset", { days: autoPeriodDays })}</Button>}
        </div>
      </UtilitySectionCard>
      {!severance ? <UtilityNotice kind="error" role="alert" data-testid="payroll-severance-date-error">{t("payroll.severanceDateError")}</UtilityNotice> : <>
        {severance.ordinaryWageApplied && <UtilityNotice className="mb-[15px]" kind="warning" data-testid="payroll-ordinary-wage-notice">{t("payroll.ordinaryWageApplied", { wage: won.format(severance.dailyOrdinaryWage) })}</UtilityNotice>}
        <PayrollHero icon={<Landmark />} value={won.format(severance.tax.netSeverance)} label={severance.eligible ? t("payroll.severanceNetPayLabel") : t("payroll.severanceIneligible")} />
        <UtilitySectionCard title={t("payroll.severanceDetailTitle")}>
          <div className="mb-3 grid grid-cols-3 gap-3 max-[620px]:grid-cols-1" data-testid="payroll-severance-summary">
            <MetricCard label={t("payroll.grossSeverance")} value={won.format(severance.severance)} />
            <MetricCard label={t("payroll.totalTax")} value={won.format(severance.tax.totalTax)} />
            <MetricCard label={t("payroll.severanceNetPayLabel")} value={won.format(severance.tax.netSeverance)} />
          </div>
          <dl className="m-0" data-testid="payroll-severance-detail">
            <Row label={t("payroll.grossSeverance")} value={severance.severance} formatter={won} />
            <Row label={t("payroll.averageDailyWage")} value={severance.averageDailyWage} formatter={won} />
            <Row label={t("payroll.appliedDailyWage")} value={severance.appliedDailyWage} formatter={won} />
            <TextRow label={t("payroll.serviceYears")} value={t("payroll.yearsUnit", { years: severance.tax.serviceYears })} />
            <Row label={t("payroll.serviceDeduction")} value={severance.tax.serviceDeduction} formatter={won} />
            <Row label={t("payroll.convertedSalary")} value={severance.tax.convertedSalary} formatter={won} />
            <Row label={t("payroll.convertedDeduction")} value={severance.tax.convertedDeduction} formatter={won} />
            <Row label={t("payroll.convertedTaxBase")} value={severance.tax.convertedTaxBase} formatter={won} />
            <Row label={t("payroll.convertedTax")} value={severance.tax.convertedTax} formatter={won} />
            <Row label={t("payroll.retirementIncomeTax")} value={severance.tax.incomeTax} formatter={won} />
            <Row label={t("payroll.retirementLocalTax")} value={severance.tax.localTax} formatter={won} />
            <Row label={t("payroll.totalTax")} value={severance.tax.totalTax} formatter={won} />
            <Row label={t("payroll.severanceNetPayLabel")} value={severance.tax.netSeverance} formatter={won} total />
          </dl>
          <CopySummaryButton testId="payroll-copy-severance" text={summarySeverance} onCopied={handleCopied} />
        </UtilitySectionCard>
      </>}
    </>}

    {completedKey !== null && <PostActionRetentionBar toolId="payroll-calculator" completedKey={completedKey} />}

    <UtilityNotice className="mb-[18px]" kind="success">
      <p>
        <strong className="block">{t("payroll.standard", { date: PAYROLL_STANDARD.effectiveDate })}</strong>
        <span className="mt-1 block text-xs text-muted-foreground">{t("payroll.rates", { pension: formatRate(PAYROLL_STANDARD.pensionEmployeeRate), health: formatRate(PAYROLL_STANDARD.healthEmployeeRate), care: formatRate(PAYROLL_STANDARD.longTermCareToHealthRate), employment: formatRate(PAYROLL_STANDARD.employmentEmployeeRate) })}</span>
        <span className="mt-1 block text-xs text-muted-foreground">{t("payroll.minimumWageNotice", { wage: formatNumber(PAYROLL_STANDARD.minimumWage2026, language), monthly: formatNumber(PAYROLL_STANDARD.minimumWage2026Monthly, language) })}</span>
        <span className="mt-1 block text-xs text-muted-foreground">{t("payroll.estimateNotice")}</span>
      </p>
    </UtilityNotice>
    <nav className="-mt-2 mb-[18px] flex flex-wrap gap-2" aria-label={t("payroll.sourcesLabel")}>
      <a className={buttonVariants({ variant: "secondary", size: "sm", className: "rounded-full text-xs font-bold text-amber-800 dark:text-amber-300" })} href="https://www.nps.or.kr/pnsinfo/ntpsklg/getOHAF0038M0.do?menuId=MN24001113&tab=tab5" target="_blank" rel="noreferrer">{t("payroll.pensionSource")}</a>
      <a className={buttonVariants({ variant: "secondary", size: "sm", className: "rounded-full text-xs font-bold text-amber-800 dark:text-amber-300" })} href="https://edi.nhis.or.kr/portal/images/popup/20251204_pop01longdesc.html" target="_blank" rel="noreferrer">{t("payroll.healthSource")}</a>
      <a className={buttonVariants({ variant: "secondary", size: "sm", className: "rounded-full text-xs font-bold text-amber-800 dark:text-amber-300" })} href="https://mob.tbht.hometax.go.kr/jsonAction.do?actionId=UTBSFAAM06F001" target="_blank" rel="noreferrer">{t("payroll.taxSource")}</a>
      <a className={buttonVariants({ variant: "secondary", size: "sm", className: "rounded-full text-xs font-bold text-amber-800 dark:text-amber-300" })} href="https://www.minimumwage.go.kr/" target="_blank" rel="noreferrer">{t("payroll.minimumWageSource")}</a>
    </nav>
    <ToolGuideWrapper slug="payroll" />
  </UtilityPage>;
}
