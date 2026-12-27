import { useEffect } from "react";
import { Footprints, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import { findRoutineById, routineSessionStore, useActiveRoutine } from "../app/routineSession.ts";
import { useWorkDesk } from "../app/workDeskStore.ts";
import { localizedPath, stripLanguagePrefix } from "../i18n/languages.ts";
import { useAppLanguage } from "../i18n/routing.tsx";
import { useToolCatalog } from "../i18n/useToolCatalog.ts";
import { useGuardedNavigate } from "./AppShell.tsx";
import { trackToolOpen } from "./AnalyticsLoader";
import { Button } from "./ui/button";

export function RoutineStepperBar() {
  const { t } = useTranslation("common");
  const language = useAppLanguage();
  const workDesk = useWorkDesk();
  const activeRoutine = useActiveRoutine();
  const guardedNavigate = useGuardedNavigate();
  const location = useLocation();
  const navigate = useNavigate();
  const { tools } = useToolCatalog();
  const routine = activeRoutine
    ? findRoutineById(activeRoutine.routineId, workDesk.customRoutines)
    : undefined;
  const normalizedPath = stripLanguagePrefix(location.pathname).replace(/\/+$/, "") || "/";

  // Crossing a COOP-isolated document boundary reverts sessionStorage to the pre-isolation group; reconcile the active step with the current route.
  useEffect(() => {
    if (!activeRoutine || !routine) return;
    const matches = routine.steps
      .map((step, index) => ({ index, path: step.entryPath.replace(/\/+$/, "") }))
      .filter(entry => entry.path === normalizedPath);
    if (matches.length === 1 && matches[0].index !== activeRoutine.stepIndex) {
      routineSessionStore.advanceRoutineStep(matches[0].index);
    }
  }, [activeRoutine, routine, normalizedPath]);

  if (!activeRoutine || !routine) return null;

  const routineName = routine.nameKey
    ? t(routine.nameKey as never, { defaultValue: routine.name })
    : routine.name;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-secondary px-4 py-2 text-xs text-muted-foreground" data-testid="routine-stepper-bar">
      <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
        <Footprints size={14} />
        {routineName}
      </span>
      <ol className="flex flex-wrap items-center gap-1" aria-label={t("workdesk.stepper.stepsLabel" as never, { defaultValue: "Routine steps" })}>
        {routine.steps.map((step, index) => {
          const current = index === activeRoutine.stepIndex;
          const targetPath = localizedPath(language, step.entryPath);
          const toolName = tools.find(item => item.id === step.toolId)?.shortTitle ?? step.toolId;
          return (
            <li key={`${routine.id}-${index}`} className="flex items-center gap-1">
              {index > 0 && <span aria-hidden="true">─</span>}
              <button
                type="button"
                aria-current={current ? "step" : undefined}
                onClick={() => guardedNavigate(targetPath, () => {
                  routineSessionStore.advanceRoutineStep(index);
                  trackToolOpen(step.toolId, "routine", language);
                  navigate(targetPath);
                })}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 ${current ? "bg-card font-bold text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {index + 1}. {toolName}
                {!step.autoHandoff && (
                  <span className="rounded-md border border-border bg-card px-1 py-0.5 text-[10px] font-medium text-foreground">
                    {t("workdesk.stepper.manualStep" as never, { defaultValue: "Manual step" })}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
      <Button variant="ghost" size="xs" className="ml-auto" onClick={() => routineSessionStore.clearRoutine()}>
        <X size={13} />
        {t("workdesk.stepper.endRoutine" as never, { defaultValue: "End routine" })}
      </Button>
    </div>
  );
}
