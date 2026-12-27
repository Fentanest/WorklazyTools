import { CalendarPlus, Check, Copy, Link2, Save, Star, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { fileAccepts, type ReceiverId } from "../app/fileAccepts.ts";
import { personalization, toolIdForPersonalization, usePersonalization } from "../app/personalization.ts";
import { findRoutineById, routineSessionStore, useActiveRoutine } from "../app/routineSession.ts";
import { withSiteBasePath } from "../app/siteBasePath.ts";
import { dismissRetentionForTool, recordCompletedWork, useWorkDesk } from "../app/workDeskStore.ts";
import type { RetentionNextTarget, UtilityStatsDelta } from "../app/workDeskTypes.ts";
import { openInIsolatedTool } from "../app/openInIsolatedTool.ts";
import { navigateAcrossIsolation } from "../app/redactorIsolation.ts";
import { usePwaInstall } from "../pwa/pwaInstallStore.ts";
import { localizedPath, stripLanguagePrefix } from "../i18n/languages.ts";
import { useAppLanguage } from "../i18n/routing.tsx";
import { useToolCatalog } from "../i18n/useToolCatalog.ts";
import { escapeIcsText } from "../features/work-calculator/workIcs.ts";
import { useGuardedNavigate, useMemoryHandoff } from "./AppShell.tsx";
import { trackToolOpen } from "./AnalyticsLoader";
import { AppInstallControl } from "./AppInstallControl.tsx";
import { Button } from "./ui/button";

export interface PostActionRetentionBarProps {
  toolId: string;
  completedKey: string | number | null | undefined;
  statsDelta?: UtilityStatsDelta;
  outputFiles?: File[];
  outputRoles?: ("template" | "data" | "before" | "after")[];
  nextTargets?: RetentionNextTarget[];
  omitReceivers?: string[];
  onSavePreset?: () => void;
  presetSaved?: boolean;
  shareRuleUrl?: string;
  icsReminder?: {
    summary?: string;
    toolPath: string;
    defaultFrequency?: "weekly" | "monthly" | "quarterly";
  };
  className?: string;
}

const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

type IcsFrequency = "weekly" | "monthly" | "quarterly";

function formatIcsDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${pad(date.getHours())}${pad(date.getMinutes())}00`;
}

function nextOccurrence(frequency: IcsFrequency, weekday: number, monthDay: number, time: string, now: Date): Date {
  const [hourText, minuteText] = time.split(":");
  const hours = Number(hourText);
  const minutes = Number(minuteText);
  const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
  if (frequency === "weekly") {
    const daysAhead = (weekday - now.getDay() + 7) % 7;
    candidate.setDate(candidate.getDate() + daysAhead);
    if (candidate.getTime() < now.getTime()) candidate.setDate(candidate.getDate() + 7);
    return candidate;
  }
  const stepMonths = frequency === "quarterly" ? 3 : 1;
  for (let attempt = 0; attempt < 3; attempt++) {
    const year = now.getFullYear();
    const month = now.getMonth() + attempt * stepMonths;
    const lastDay = new Date(year, month + 1, 0).getDate();
    candidate.setFullYear(year, month, Math.min(monthDay, lastDay));
    candidate.setHours(hours, minutes, 0, 0);
    if (candidate.getTime() >= now.getTime()) return candidate;
  }
  return candidate;
}

function buildReminderIcs(
  summary: string,
  description: string,
  toolId: string,
  frequency: IcsFrequency,
  weekday: number,
  monthDay: number,
  time: string,
  now: Date,
): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const start = formatIcsDate(nextOccurrence(frequency, weekday, monthDay, time, now));
  const rrule = frequency === "weekly"
    ? `FREQ=WEEKLY;BYDAY=${WEEKDAY_CODES[weekday]}`
    : frequency === "quarterly"
      ? `FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=${monthDay}`
      : `FREQ=MONTHLY;BYMONTHDAY=${monthDay}`;
  const safeToolId = toolId.replace(/[^a-z0-9-]/gi, "") || "tool";
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//WorklazyTools//WorkDesk//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:worklazytools-reminder-${safeToolId}-${stamp}@worklazytools.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${start}`,
    "DURATION:PT30M",
    `RRULE:${rrule}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

export function PostActionRetentionBar({
  toolId,
  completedKey,
  statsDelta,
  outputFiles,
  outputRoles,
  nextTargets,
  omitReceivers,
  onSavePreset,
  presetSaved,
  shareRuleUrl,
  icsReminder,
  className,
}: PostActionRetentionBarProps) {
  const { t } = useTranslation("common");
  const language = useAppLanguage();
  const { tools } = useToolCatalog();
  const workDesk = useWorkDesk();
  const personalizationState = usePersonalization();
  const activeRoutine = useActiveRoutine();
  const { installed } = usePwaInstall();
  const guardedNavigate = useGuardedNavigate();
  const navigate = useNavigate();
  const handoff = useMemoryHandoff();
  const [mobileViewport, setMobileViewport] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [icsOpen, setIcsOpen] = useState(false);
  const [icsFrequency, setIcsFrequency] = useState<IcsFrequency>(icsReminder?.defaultFrequency ?? "monthly");
  const [icsWeekday, setIcsWeekday] = useState(1);
  const [icsMonthDay, setIcsMonthDay] = useState(1);
  const [icsTime, setIcsTime] = useState("09:00");
  const recordedKeyRef = useRef<string | number | null | undefined>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 820px)");
    const sync = (event: MediaQueryList | MediaQueryListEvent) => setMobileViewport(event.matches);
    sync(query);
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (completedKey === null || completedKey === undefined || completedKey === "") return;
    if (recordedKeyRef.current === completedKey) return;
    recordedKeyRef.current = completedKey;
    recordCompletedWork(statsDelta);
  }, [completedKey, statsDelta]);

  useEffect(() => () => clearTimeout(copiedTimerRef.current), []);

  const isFavorite = personalizationState.favorites.includes(toolId);
  const routine = activeRoutine
    ? findRoutineById(activeRoutine.routineId, workDesk.customRoutines)
    : undefined;
  const currentStepToolId = routine && activeRoutine ? routine.steps[activeRoutine.stepIndex]?.toolId : undefined;
  const nextStep = currentStepToolId === toolId && routine && activeRoutine
    ? routine.steps[activeRoutine.stepIndex + 1]
    : undefined;
  const toolName = tools.find(tool => tool.id === toolId)?.shortTitle ?? toolId;
  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const visibleTargets = nextTargets?.filter(target =>
    !omitReceivers?.includes(target.receiverId ?? "") && !omitReceivers?.includes(target.isolatedReceiverId ?? ""),
  ) ?? [];
  const handoffTargets = outputFiles?.length ? visibleTargets : [];

  if (workDesk.retentionDismissed.includes(toolId)) return null;

  const showError = (message: string) => {
    setError(message);
    setCopied(false);
  };

  const handoffFailedMessage = () => t("workdesk.retention.handoffFailed" as never, { defaultValue: "Could not pass files to the next tool." });

  const handleRoutineNextStep = () => {
    if (!nextStep || !activeRoutine || !routine) return;
    const stepIndex = activeRoutine.stepIndex + 1;
    setError(null);
    if (nextStep.autoHandoff && outputFiles?.length) {
      const isolatedReceiverId = nextStep.isolatedReceiverId;
      if (isolatedReceiverId) {
        const documentPath = withSiteBasePath(localizedPath(language, nextStep.entryPath), import.meta.env.BASE_URL);
        guardedNavigate(documentPath, async () => {
          const previousStep = activeRoutine.stepIndex;
          routineSessionStore.advanceRoutineStep(stepIndex);
          try {
            await openInIsolatedTool(isolatedReceiverId, outputFiles, documentPath);
            trackToolOpen(nextStep.toolId, "retention_bar", language);
            return true;
          } catch {
            routineSessionStore.advanceRoutineStep(previousStep);
            showError(handoffFailedMessage());
            return false;
          }
        });
        return;
      }
      if (nextStep.receiverId && nextStep.receiverId in fileAccepts) {
        handoff.send({
          receiverId: nextStep.receiverId as ReceiverId,
          entryPath: nextStep.entryPath,
          files: outputFiles,
          ...(outputRoles ? { roles: outputRoles } : {}),
          origin: "generated",
          source: "workdesk-routine",
        }, { onDispatched: () => {
          routineSessionStore.advanceRoutineStep(stepIndex);
          trackToolOpen(nextStep.toolId, "retention_bar", language);
        } });
        return;
      }
    }
    const targetPath = localizedPath(language, nextStep.entryPath);
    guardedNavigate(targetPath, (isolationMode) => {
      routineSessionStore.advanceRoutineStep(stepIndex);
      trackToolOpen(nextStep.toolId, "retention_bar", language);
      if (isolationMode) {
        navigateAcrossIsolation(withSiteBasePath(targetPath, import.meta.env.BASE_URL), isolationMode, { skipBeforeUnload: true });
        return;
      }
      navigate(targetPath);
    });
  };

  const handleTargetHandoff = (target: RetentionNextTarget) => {
    if (!outputFiles?.length) return;
    setError(null);
    const targetToolId = toolIdForPersonalization(stripLanguagePrefix(target.entryPath));
    const isolatedReceiverId = target.isolatedReceiverId;
    if (isolatedReceiverId) {
      const documentPath = withSiteBasePath(localizedPath(language, target.entryPath), import.meta.env.BASE_URL);
      guardedNavigate(documentPath, async () => {
        try {
          await openInIsolatedTool(isolatedReceiverId, outputFiles, documentPath);
          if (targetToolId) trackToolOpen(targetToolId, "retention_bar", language);
          return true;
        } catch {
          showError(handoffFailedMessage());
          return false;
        }
      });
      return;
    }
    if (target.receiverId && target.receiverId in fileAccepts) {
      const roles = target.roles ?? outputRoles;
      handoff.send({
        receiverId: target.receiverId as ReceiverId,
        entryPath: target.entryPath,
        files: outputFiles,
        ...(roles ? { roles } : {}),
        ...(target.tab ? { tab: target.tab } : {}),
        origin: "generated",
        source: "workdesk-retention",
      }, { onDispatched: () => { if (targetToolId) trackToolOpen(targetToolId, "retention_bar", language); } });
      return;
    }
    showError(handoffFailedMessage());
  };

  const handleCopyRule = async () => {
    if (!shareRuleUrl) return;
    try {
      await navigator.clipboard.writeText(shareRuleUrl);
      setError(null);
      setCopied(true);
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      showError(t("workdesk.retention.copyFailed" as never, { defaultValue: "Could not copy the rule link." }));
    }
  };

  const handleDownloadIcs = () => {
    if (!icsReminder) return;
    const normalizedToolPath = stripLanguagePrefix(icsReminder.toolPath).replace(/\/+$/, "") || "/";
    const normalizedUrl = `https://worklazy.net/${language}${normalizedToolPath === "/" ? "/" : `${normalizedToolPath}/`}`;
    const catalogTool = tools.find(tool => tool.id === toolId);
    const catalogNames = catalogTool ? [catalogTool.title, catalogTool.shortTitle] : [];
    const summary = icsReminder.summary && catalogNames.includes(icsReminder.summary)
      ? icsReminder.summary
      : (catalogTool?.shortTitle ?? toolName);
    const description = `${summary} ${normalizedUrl}`;
    const content = buildReminderIcs(summary, description, toolId, icsFrequency, icsWeekday, icsMonthDay, icsTime, new Date());
    const blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = "worklazy-reminder.ics";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  };

  return (
    <div
      className={`flex flex-col gap-2 border-t border-border bg-card px-3 py-2 text-xs text-muted-foreground ${className ?? ""}`.trim()}
      data-testid="post-action-retention-bar"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {nextStep && (
          <Button variant="default" size="xs" onClick={handleRoutineNextStep}>
            {t("workdesk.retention.nextStep" as never, { defaultValue: "Next step →" })}
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          aria-pressed={isFavorite}
          onClick={() => personalization.toggle(toolId)}
        >
          <Star size={13} fill={isFavorite ? "currentColor" : "none"} />
          {isFavorite
            ? t("workdesk.retention.unpin" as never, { defaultValue: "★ Pinned" })
            : t("workdesk.retention.pin" as never, { defaultValue: "★ Pin this tool" })}
        </Button>
        {!mobileViewport && !isFavorite && !installed && (
          <span className="text-muted-foreground">
            {isMac ? "⌘+D" : "Ctrl+D"}
          </span>
        )}
        <AppInstallControl variant="inline" />
        {onSavePreset && (
          <Button variant="outline" size="xs" onClick={onSavePreset} disabled={presetSaved}>
            <Save size={13} />
            {presetSaved
              ? t("workdesk.retention.presetSaved" as never, { defaultValue: "Preset saved" })
              : t("workdesk.retention.savePreset" as never, { defaultValue: "Save preset" })}
          </Button>
        )}
        {shareRuleUrl && (
          <Button variant="outline" size="xs" onClick={() => void handleCopyRule()}>
            {copied ? <Check size={13} /> : <Link2 size={13} />}
            {copied
              ? t("workdesk.retention.linkCopied" as never, { defaultValue: "Link copied" })
              : t("workdesk.retention.copyRuleLink" as never, { defaultValue: "Copy rule link" })}
          </Button>
        )}
        {icsReminder && (
          <Button
            variant="outline"
            size="xs"
            aria-expanded={icsOpen}
            onClick={() => { setIcsOpen(open => !open); setError(null); }}
          >
            <CalendarPlus size={13} />
            {t("workdesk.retention.icsToggle" as never, { defaultValue: "Repeat reminder (.ics)" })}
          </Button>
        )}
        {handoffTargets.map((target, index) => (
          <Button
            key={`${target.entryPath}-${target.receiverId ?? target.isolatedReceiverId ?? index}`}
            variant="outline"
            size="xs"
            onClick={() => handleTargetHandoff(target)}
          >
            <Copy size={13} />
            {target.label}
          </Button>
        ))}
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto"
          onClick={() => dismissRetentionForTool(toolId)}
        >
          <X size={13} />
          {t("workdesk.retention.dismiss" as never, { defaultValue: "Hide for this tool" })}
        </Button>
      </div>
      {handoff.reason && (
        <p className="text-destructive">{handoffFailedMessage()}</p>
      )}
      {error && <p className="text-destructive">{error}</p>}
      {icsOpen && icsReminder && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-background p-2">
          <select
            aria-label={t("workdesk.retention.icsFrequency" as never, { defaultValue: "Repeat frequency" })}
            className="h-7 rounded-lg border border-border bg-card px-2 text-xs text-foreground"
            value={icsFrequency}
            onChange={event => setIcsFrequency(event.target.value as IcsFrequency)}
          >
            <option value="weekly">{t("workdesk.retention.icsWeekly" as never, { defaultValue: "Weekly" })}</option>
            <option value="monthly">{t("workdesk.retention.icsMonthly" as never, { defaultValue: "Monthly" })}</option>
            <option value="quarterly">{t("workdesk.retention.icsQuarterly" as never, { defaultValue: "Quarterly" })}</option>
          </select>
          {icsFrequency === "weekly" ? (
            <select
              aria-label={t("workdesk.retention.icsWeekday" as never, { defaultValue: "Day of week" })}
              className="h-7 rounded-lg border border-border bg-card px-2 text-xs text-foreground"
              value={icsWeekday}
              onChange={event => setIcsWeekday(Number(event.target.value))}
            >
              {WEEKDAY_CODES.map((code, index) => (
                <option key={code} value={index}>
                  {t(`workdesk.retention.icsDay.${code}` as never, { defaultValue: code })}
                </option>
              ))}
            </select>
          ) : (
            <select
              aria-label={t("workdesk.retention.icsMonthDay" as never, { defaultValue: "Day of month" })}
              className="h-7 rounded-lg border border-border bg-card px-2 text-xs text-foreground"
              value={icsMonthDay}
              onChange={event => setIcsMonthDay(Number(event.target.value))}
            >
              {Array.from({ length: 28 }, (_, index) => index + 1).map(day => (
                <option key={day} value={day}>{day}</option>
              ))}
            </select>
          )}
          <input
            type="time"
            aria-label={t("workdesk.retention.icsTime" as never, { defaultValue: "Time" })}
            className="h-7 rounded-lg border border-border bg-card px-2 text-xs text-foreground"
            value={icsTime}
            onChange={event => setIcsTime(event.target.value)}
          />
          <Button variant="default" size="xs" onClick={handleDownloadIcs}>
            <CalendarPlus size={13} />
            {t("workdesk.retention.icsDownload" as never, { defaultValue: "Download .ics" })}
          </Button>
        </div>
      )}
    </div>
  );
}

