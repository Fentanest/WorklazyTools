import { AlertOctagon, AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, ClipboardCheck, Info } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../../components/ui/button";
import { Card } from "../../../components/ui/card";
import { UtilityNotice } from "../../../components/UtilitySurface";
import { HOLIDAY_CHECKED_AT, HOLIDAY_RECORDED_THROUGH } from "../../work-calculator/holidayData.ts";
import { pickLocalized, type PreflightLanguage, type PreflightResult, type PreSendGateResult } from "../types.ts";

export interface PreSendGateBannerProps {
  language: PreflightLanguage;
  result: PreflightResult;
  gate: PreSendGateResult;
}

export function PreSendGateBanner({ language, result, gate }: PreSendGateBannerProps) {
  const { t } = useTranslation("features");
  const tf = (key: string, defaultValue: string, options?: Record<string, unknown>) =>
    String(t(`preSendCheck.${key}` as never, { defaultValue, ...(options ?? {}) } as never));
  const [uninspectedOpen, setUninspectedOpen] = useState(false);

  const totalActionable = gate.totalCritical + gate.totalWarning;
  const resolvedActionable = (gate.totalCritical - gate.unresolvedCritical) + (gate.totalWarning - gate.unresolvedWarning);
  const progressPercent = totalActionable === 0 ? 100 : Math.round((resolvedActionable / totalActionable) * 100);
  const capabilities = result.document.capabilities;
  const noticeText = gate.unreviewedWarningNotice ? pickLocalized(gate.unreviewedWarningNotice, language) : undefined;

  return (
    <Card as="section" className="mb-4 gap-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-xl border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-sm font-semibold text-destructive">
          <AlertOctagon size={15} aria-hidden="true" />
          {tf("gate.criticalCount", "Critical {{unresolved}}/{{total}}", {
            unresolved: gate.unresolvedCritical,
            total: gate.totalCritical,
          })}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-sm font-semibold text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle size={15} aria-hidden="true" />
          {tf("gate.warningCount", "Needs review {{unresolved}}/{{total}}", {
            unresolved: gate.unresolvedWarning,
            total: gate.totalWarning,
          })}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-secondary px-2.5 py-1.5 text-sm font-semibold text-foreground">
          <Info size={15} aria-hidden="true" />
          {tf("gate.infoCount", "Info {{count}}", { count: gate.totalInfo })}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-secondary px-2.5 py-1.5 text-sm font-semibold text-foreground">
          <ClipboardCheck size={15} aria-hidden="true" />
          {tf("gate.manualCount", "Manual check {{count}}", { count: gate.totalManual })}
        </span>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            {tf("gate.progressLabel", "Resolved {{resolved}} of {{total}} actionable items", {
              resolved: resolvedActionable,
              total: totalActionable,
            })}
          </span>
          <span>{progressPercent}%</span>
        </div>
        <div
          role="progressbar"
          aria-label={tf("gate.progressLabel", "Resolved {{resolved}} of {{total}} actionable items", {
            resolved: resolvedActionable,
            total: totalActionable,
          })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPercent}
          className="h-2 w-full overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${progressPercent}%` }} />
        </div>
      </div>

      {gate.ready && (
        <UtilityNotice kind="success" role="status" announce="polite">
          <p className="font-semibold text-foreground">
            {tf("gate.readyMessage", "Ready to send based on the items checked.")}
          </p>
          {noticeText && <p className="mt-1 font-semibold">{noticeText}</p>}
        </UtilityNotice>
      )}

      {!gate.ready && gate.unresolvedCritical > 0 && (
        <UtilityNotice kind="error" role="alert">
          <p>
            {tf(
              "gate.criticalHint",
              "Critical items must be fixed or marked as intended citations (ignored). If you edited the file directly, add it again to verify.",
            )}
          </p>
        </UtilityNotice>
      )}

      {!gate.ready && noticeText && (
        <UtilityNotice kind="warning" density="compact">
          <p>{noticeText}</p>
        </UtilityNotice>
      )}

      <div className="border-t border-border pt-3">
        <Button variant="ghost" size="sm" aria-expanded={uninspectedOpen} onClick={() => setUninspectedOpen((current) => !current)}>
          {uninspectedOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          {tf("gate.uninspectedToggle", "Items not inspected for this format")}
        </Button>
        {uninspectedOpen && (
          <div className="mt-3 space-y-3 text-sm">
            {capabilities.uninspectedItems.length === 0 && capabilities.unreadableLocations.length === 0 && (
              <p className="text-muted-foreground">
                {tf("gate.uninspectedNone", "No uninspected items were reported for this format.")}
              </p>
            )}
            {capabilities.uninspectedItems.length > 0 && (
              <div>
                <h3 className="text-xs font-bold text-muted-foreground">{tf("gate.uninspectedItems", "Not inspected")}</h3>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {capabilities.uninspectedItems.map((item, index) => (
                    <li key={`${index}-${item.en}`}>{pickLocalized(item, language)}</li>
                  ))}
                </ul>
              </div>
            )}
            {capabilities.unreadableLocations.length > 0 && (
              <div>
                <h3 className="text-xs font-bold text-muted-foreground">{tf("gate.unreadableLocations", "Locations that could not be read")}</h3>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {capabilities.unreadableLocations.map((item, index) => (
                    <li key={`${index}-${item.en}`}>{pickLocalized(item, language)}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="space-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
              <p>
                {tf("gate.holidayData", "Korean holiday data checked {{checked}} · recorded through {{through}}", {
                  checked: HOLIDAY_CHECKED_AT,
                  through: HOLIDAY_RECORDED_THROUGH,
                })}
              </p>
              {result.holidayNotice && <p>{pickLocalized(result.holidayNotice, language)}</p>}
            </div>
          </div>
        )}
      </div>

      {gate.ready && gate.fixedCount + gate.confirmedCount + gate.ignoredCount > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CheckCircle2 size={13} aria-hidden="true" />
          {tf("gate.resolvedSummary", "Closed {{fixed}} fixed · {{confirmed}} confirmed · {{ignored}} ignored", {
            fixed: gate.fixedCount,
            confirmed: gate.confirmedCount,
            ignored: gate.ignoredCount,
          })}
        </p>
      )}
    </Card>
  );
}
