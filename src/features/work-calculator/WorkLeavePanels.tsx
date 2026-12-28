import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { preloadFormHandoffTarget, writeFormHandoff } from "../../app/formHandoff";
import { UtilityInput } from "../../components/UtilitySurface";
import { buildPayrollCalculatorLink, buildPayrollHandoffData, calculateLeaveBalance, calculateLeavePromotionDeadlines, type PromotionDeadlineId } from "./workLeave";
import type { WorkLanguage } from "./workCalculatorTypes";

const promotionLabelKeys = {
  generalFirst: "work.promotionGeneralFirst",
  generalSecond: "work.promotionGeneralSecond",
  firstYearNineFirst: "work.promotionFirstYearNineFirst",
  firstYearNineSecond: "work.promotionFirstYearNineSecond",
  firstYearTwoFirst: "work.promotionFirstYearTwoFirst",
  firstYearTwoSecond: "work.promotionFirstYearTwoSecond",
} as const satisfies Record<PromotionDeadlineId, string>;

function formatDays(value: number, language: WorkLanguage, t: (key: string, options?: Record<string, unknown>) => string) {
  const formatted = new Intl.NumberFormat(language === "en" ? "en-US" : "ko-KR", { maximumFractionDigits: 2 }).format(value);
  return t("work.dayValue", { count: value, value: formatted });
}

export function WorkLeaveBalance({ grantedDays, hire, language }: { grantedDays: number; hire: string; language: WorkLanguage }) {
  const { t } = useTranslation("features");
  const navigate = useNavigate();
  const [usedLeave, setUsedLeave] = useState(0);
  const [monthlyOrdinaryWage, setMonthlyOrdinaryWage] = useState(3_000_000);
  const [monthlyHours, setMonthlyHours] = useState(209);
  const [dailyHours, setDailyHours] = useState(8);
  const updateUsed = (next: number) => setUsedLeave(Math.max(0, Math.round((Number.isFinite(next) ? next : 0) * 100) / 100));
  const balance = useMemo(() => calculateLeaveBalance({
    grantedDays,
    usedDays: usedLeave,
    monthlyOrdinaryWage,
    monthlyHours,
    dailyHours,
  }), [grantedDays, usedLeave, monthlyOrdinaryWage, monthlyHours, dailyHours]);
  const won = useMemo(() => new Intl.NumberFormat(language === "en" ? "en-US" : "ko-KR", { style: "currency", currency: "KRW", maximumFractionDigits: 0 }), [language]);
  const wonPrecise = useMemo(() => new Intl.NumberFormat(language === "en" ? "en-US" : "ko-KR", { style: "currency", currency: "KRW", maximumFractionDigits: 2 }), [language]);
  const handleSendToPayroll = async () => {
    await preloadFormHandoffTarget("payroll-calculator");
    writeFormHandoff({
      sourceTool: "work-calculator",
      targetTool: "payroll-calculator",
      data: buildPayrollHandoffData({ annualLeavePay: balance.unusedLeavePay, hireDate: hire }),
    });
    navigate(buildPayrollCalculatorLink(language));
  };
  return <section className="work-panel work-leave-balance" data-testid="work-leave-balance">
    <h2>{t("work.leaveBalanceTitle")}</h2>
    <p className="work-help">{t("work.leaveBalanceHelp")}</p>
    <dl className="work-leave-stats">
      <div><dt>{t("work.grantedLeave")}</dt><dd data-testid="work-granted-leave">{formatDays(balance.grantedDays, language, t as unknown as (key: string, options?: Record<string, unknown>) => string)}</dd></div>
      <div><dt>{t("work.remainingLeave")}</dt><dd data-testid="work-remaining-leave">{formatDays(balance.remainingDays, language, t as unknown as (key: string, options?: Record<string, unknown>) => string)}</dd></div>
    </dl>
    {balance.excessDays > 0 && <p className="work-field-error" data-testid="work-excess-leave">{t("work.excessLeave", { days: new Intl.NumberFormat(language === "en" ? "en-US" : "ko-KR", { maximumFractionDigits: 2 }).format(balance.excessDays) })}</p>}
    <div className="work-leave-fields">
      <div className="work-date-field">
        <label htmlFor="work-used-leave">{t("work.usedLeave")}</label>
        <UtilityInput id="work-used-leave" data-testid="work-used-leave" type="number" min="0" step="0.25" value={usedLeave} onChange={(event) => updateUsed(Number(event.target.value))} />
        <p className="work-help">{t("work.usedLeaveHelp")}</p>
      </div>
      <div className="work-leave-quick" role="group" aria-label={t("work.usedLeave")}>
        <button type="button" className="work-quick-button" data-testid="work-used-add-quarter" onClick={() => updateUsed(usedLeave + 0.25)}>{t("work.quickAddQuarter")}</button>
        <button type="button" className="work-quick-button" data-testid="work-used-add-half" onClick={() => updateUsed(usedLeave + 0.5)}>{t("work.quickAddHalf")}</button>
        <button type="button" className="work-quick-button" data-testid="work-used-add-full" onClick={() => updateUsed(usedLeave + 1)}>{t("work.quickAddFull")}</button>
        <button type="button" className="work-quick-button" data-testid="work-used-subtract-half" onClick={() => updateUsed(usedLeave - 0.5)}>{t("work.quickSubtractHalf")}</button>
        <button type="button" className="work-quick-button" data-testid="work-used-reset" onClick={() => updateUsed(0)}>{t("work.resetUsed")}</button>
      </div>
      <div className="work-date-field">
        <label htmlFor="work-monthly-ordinary-wage">{t("work.monthlyOrdinaryWage")}</label>
        <UtilityInput id="work-monthly-ordinary-wage" data-testid="work-monthly-ordinary-wage" type="number" min="0" step="10000" value={monthlyOrdinaryWage} onChange={(event) => setMonthlyOrdinaryWage(Math.max(0, Number(event.target.value) || 0))} />
      </div>
      <div className="work-date-field">
        <label htmlFor="work-monthly-hours">{t("work.monthlyContractedHours")}</label>
        <UtilityInput id="work-monthly-hours" data-testid="work-monthly-hours" type="number" min="1" step="1" value={monthlyHours} onChange={(event) => setMonthlyHours(Math.max(1, Number(event.target.value) || 1))} />
      </div>
      <div className="work-date-field">
        <label htmlFor="work-daily-hours">{t("work.dailyContractedHours")}</label>
        <UtilityInput id="work-daily-hours" data-testid="work-daily-hours" type="number" min="0.1" step="0.5" value={dailyHours} onChange={(event) => setDailyHours(Math.max(0.1, Number(event.target.value) || 1))} />
      </div>
    </div>
    <dl className="work-evidence-values work-leave-result-values">
      <div><dt>{t("work.dailyOrdinaryWage")}</dt><dd data-testid="work-daily-ordinary-wage">{wonPrecise.format(balance.dailyOrdinaryWage)}</dd></div>
      <div><dt>{t("work.remainingLeave")}</dt><dd>{formatDays(balance.remainingDays, language, t as unknown as (key: string, options?: Record<string, unknown>) => string)}</dd></div>
      <div><dt>{t("work.estimatedUnusedLeavePay")}</dt><dd data-testid="work-unused-leave-pay"><strong>{won.format(balance.unusedLeavePay)}</strong></dd></div>
    </dl>
    <p className="work-help">{t("work.leaveBalanceFormulaHelp")}</p>
    <button type="button" className="work-link-button" onClick={() => void handleSendToPayroll()} data-testid="work-send-to-payroll">{t("work.sendToPayroll")}</button>
  </section>;
}

export function WorkLeavePromotion({ hire, asOf, method }: { hire: string; asOf: string; method: "hire" | "fiscal" }) {
  const { t } = useTranslation("features");
  const schedule = useMemo(() => calculateLeavePromotionDeadlines(hire, asOf, method), [hire, asOf, method]);
  return <section className="work-panel work-leave-promotion" data-testid="work-leave-promotion">
    <h2>{t("work.promotionTitle")}</h2>
    <p className="work-help">{t("work.promotionHelp")}</p>
    <p className="work-promotion-basis"><strong>{t("work.promotionBasisLaw")}</strong> · {t(schedule.type === "general" ? "work.promotionGeneral" : "work.promotionFirstYear")}</p>
    <p className="work-help"><strong>{t(schedule.type === "general" ? "work.promotionPeriod" : "work.promotionFirstYearPeriod")}</strong> {schedule.periodStart} – {schedule.useEnd}</p>
    <ul className="work-promotion-list">
      {schedule.items.map((item) => <li key={item.id} data-testid={`work-promotion-${item.id}`}>
        <div className="work-promotion-copy">
          <strong>{t(promotionLabelKeys[item.id])}</strong>
          <span>{item.windowStart === item.dueDate ? t("work.promotionDueOnly", { due: item.dueDate }) : t("work.promotionWindowRange", { start: item.windowStart, end: item.dueDate })}</span>
        </div>
        <span className={`work-status-badge work-status-${item.status}`}>{t(item.status === "upcoming" ? "work.promotionStatus.upcoming" : item.status === "active" ? "work.promotionStatus.active" : "work.promotionStatus.passed")}</span>
      </li>)}
    </ul>
    <p className="work-help">{t("work.promotionNote")}</p>
  </section>;
}
