import { Briefcase, Download, Plus, RotateCcw, Star, Trash2, Upload } from "lucide-react";
import { useEffect, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import { personalization, toolIdForPersonalization, usePersonalization } from "../app/personalization.ts";
import { navigateAcrossIsolation } from "../app/redactorIsolation.ts";
import { withSiteBasePath } from "../app/siteBasePath.ts";
import { BUILT_IN_ROUTINES, findRoutineById, routineSessionStore, useActiveRoutine } from "../app/routineSession.ts";
import {
  clearAllWorkDeskData,
  exportWorkDeskBackup,
  importWorkDeskBackup,
  useWorkDesk,
  validateWorkDeskBackup,
  workDeskStore,
} from "../app/workDeskStore.ts";
import { WORK_DESK_LIMITS } from "../app/workDeskTypes.ts";
import type { WorkDeskBackupValidationResult, WorkProfile, WorkProfileInput } from "../app/workDeskTypes.ts";
import { localizedPath, stripLanguagePrefix } from "../i18n/languages.ts";
import { useAppLanguage } from "../i18n/routing.tsx";
import { useToolCatalog } from "../i18n/useToolCatalog.ts";
import { cityName, WORLD_CITIES } from "../features/timezone-calculator/cities.ts";
import { useGuardedNavigate } from "./AppShell.tsx";
import { trackToolOpen } from "./AnalyticsLoader";
import { AppInstallControl } from "./AppInstallControl.tsx";
import { ConfirmationDialog } from "./ConfirmationDialog.tsx";
import { Button } from "./ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./ui/sheet";

export interface WorkDeskDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type DrawerTab = "profile" | "routines" | "saved" | "backup";
type LeaveBasis = "hire" | "fiscal";

interface ProfileForm {
  name: string;
  englishName: string;
  title: string;
  department: string;
  company: string;
  phone: string;
  extension: string;
  email: string;
  watermarkText: string;
  hireDate: string;
  leaveBasis: LeaveBasis;
  fiscalStartMonth: number;
  companyHolidays: string[];
  homeCityId: string;
  frequentCityIds: string[];
}

const PROFILE_TEXT_FIELDS = [
  "name", "englishName", "title", "department", "company",
  "phone", "extension", "email", "watermarkText", "hireDate",
] as const;

function profileToForm(profile: WorkProfile): ProfileForm {
  return {
    name: profile.name ?? "",
    englishName: profile.englishName ?? "",
    title: profile.title ?? "",
    department: profile.department ?? "",
    company: profile.company ?? "",
    phone: profile.phone ?? "",
    extension: profile.extension ?? "",
    email: profile.email ?? "",
    watermarkText: profile.watermarkText ?? "",
    hireDate: profile.hireDate ?? "",
    leaveBasis: profile.leaveBasis ?? "hire",
    fiscalStartMonth: profile.fiscalStartMonth ?? 1,
    companyHolidays: [...(profile.companyHolidays ?? [])],
    homeCityId: profile.homeCityId ?? "",
    frequentCityIds: [...(profile.frequentCityIds ?? [])],
  };
}

function formToProfileInput(form: ProfileForm): WorkProfileInput {
  const input: WorkProfileInput = {
    leaveBasis: form.leaveBasis,
    fiscalStartMonth: form.fiscalStartMonth,
  };
  for (const field of PROFILE_TEXT_FIELDS) {
    const value = form[field].trim();
    if (value) input[field] = value;
  }
  if (form.companyHolidays.length) input.companyHolidays = [...form.companyHolidays];
  if (form.homeCityId) input.homeCityId = form.homeCityId;
  if (form.frequentCityIds.length) input.frequentCityIds = [...form.frequentCityIds];
  return input;
}

function cityLabel(cityId: string, language: "ko" | "en"): string {
  const city = WORLD_CITIES.find(item => item.id === cityId);
  return city ? cityName(city, language) : cityId;
}

export function WorkDeskDrawer({ open, onOpenChange }: WorkDeskDrawerProps) {
  const { t } = useTranslation("common");
  const language = useAppLanguage();
  const location = useLocation();
  const { tools } = useToolCatalog();
  const workDesk = useWorkDesk();
  const personalizationState = usePersonalization();
  const activeRoutine = useActiveRoutine();
  const guardedNavigate = useGuardedNavigate();
  const navigate = useNavigate();

  const [tab, setTab] = useState<DrawerTab>("profile");
  const [profileForm, setProfileForm] = useState<ProfileForm>(() => profileToForm(workDesk.profile));
  const [holidayInput, setHolidayInput] = useState("");
  const [cityInput, setCityInput] = useState(WORLD_CITIES[0]?.id ?? "");
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [routineName, setRoutineName] = useState("");
  const [routineStepTools, setRoutineStepTools] = useState<string[]>(() => tools.slice(0, 2).map(tool => tool.id));
  const [routineMessage, setRoutineMessage] = useState<string | null>(null);
  const [restoration, setRestoration] = useState<{ raw: string; validation: WorkDeskBackupValidationResult } | null>(null);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  useEffect(() => {
    if (open) setProfileForm(profileToForm(workDesk.profile));
  }, [open, workDesk.profile]);

  const currentToolId = toolIdForPersonalization(stripLanguagePrefix(location.pathname));
  const currentTool = tools.find(tool => tool.id === currentToolId);
  const currentToolName = currentTool?.shortTitle ?? currentToolId ?? "";
  const currentToolPinned = Boolean(currentToolId && personalizationState.favorites.includes(currentToolId));
  const currentRoutine = activeRoutine
    ? findRoutineById(activeRoutine.routineId, workDesk.customRoutines)
    : undefined;
  const allRoutines = [...BUILT_IN_ROUTINES, ...workDesk.customRoutines];

  const updateProfile = (patch: Partial<ProfileForm>) => {
    setProfileForm(current => ({ ...current, ...patch }));
    setProfileMessage(null);
  };

  const addHoliday = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(holidayInput)) return;
    if (profileForm.companyHolidays.length >= WORK_DESK_LIMITS.companyHolidaysMaxCount) return;
    if (profileForm.companyHolidays.includes(holidayInput)) return;
    updateProfile({ companyHolidays: [...profileForm.companyHolidays, holidayInput] });
    setHolidayInput("");
  };

  const addFrequentCity = () => {
    if (!cityInput) return;
    if (profileForm.frequentCityIds.length >= WORK_DESK_LIMITS.frequentCitiesMaxCount) return;
    if (profileForm.frequentCityIds.includes(cityInput)) return;
    updateProfile({ frequentCityIds: [...profileForm.frequentCityIds, cityInput] });
  };

  const saveProfile = () => {
    const ok = workDeskStore.saveProfile(formToProfileInput(profileForm));
    setProfileMessage(ok
      ? t("workdesk.drawer.profileSaved" as never, { defaultValue: "Profile saved." })
      : t("workdesk.drawer.profileSaveFailed" as never, { defaultValue: "Could not save the profile." }));
  };

  const resetProfile = () => {
    const ok = workDeskStore.clearProfile();
    setProfileMessage(ok
      ? t("workdesk.drawer.profileCleared" as never, { defaultValue: "Profile cleared." })
      : t("workdesk.drawer.profileSaveFailed" as never, { defaultValue: "Could not save the profile." }));
  };

  const startRoutineById = (routineId: string, toolId: string, entryPath: string) => {
    const targetPath = localizedPath(language, entryPath);
    guardedNavigate(targetPath, (isolationMode) => {
      const started = routineSessionStore.startRoutine(routineId, 0);
      if (started) {
        onOpenChange(false);
        trackToolOpen(toolId, "workdesk", language);
        if (isolationMode) {
          navigateAcrossIsolation(withSiteBasePath(targetPath, import.meta.env.BASE_URL), isolationMode, { skipBeforeUnload: true });
          return;
        }
        navigate(targetPath);
      }
    });
  };

  const createCustomRoutine = () => {
    const steps = routineStepTools.map(toolId => {
      const tool = tools.find(item => item.id === toolId);
      const receiverId = tool?.receiverIds[0];
      return {
        toolId,
        entryPath: stripLanguagePrefix(tool?.path ?? ""),
        ...(receiverId ? { receiverId, autoHandoff: true as const } : { autoHandoff: false as const }),
      };
    });
    const created = workDeskStore.saveCustomRoutine({ name: routineName, steps });
    setRoutineMessage(created
      ? t("workdesk.drawer.routineCreated" as never, { defaultValue: "Custom routine saved." })
      : t("workdesk.drawer.routineCreateFailed" as never, { defaultValue: "Could not save the custom routine." }));
    if (created) {
      setRoutineName("");
      setRoutineStepTools(tools.slice(0, 2).map(tool => tool.id));
    }
  };

  const downloadBackup = () => {
    const raw = exportWorkDeskBackup();
    const blob = new Blob([raw], { type: "application/json;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = "worklazy-workdesk-backup.json";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  };

  const readBackupFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const raw = await file.text();
      setRestoration({ raw, validation: validateWorkDeskBackup(raw) });
      setBackupMessage(null);
    } catch {
      setBackupMessage(t("workdesk.drawer.backupInvalid" as never, { defaultValue: "Backup file is not valid." }));
    }
  };

  const applyRestoration = () => {
    if (!restoration?.validation.valid) return;
    const result = importWorkDeskBackup(restoration.raw);
    setBackupMessage(result.valid
      ? t("workdesk.drawer.backupRestored" as never, { defaultValue: "Backup restored." })
      : t("workdesk.drawer.backupInvalid" as never, { defaultValue: "Backup file is not valid." }));
  };

  const confirmClear = () => {
    routineSessionStore.clearRoutine();
    clearAllWorkDeskData();
    setClearConfirmOpen(false);
    setRestoration(null);
  };

  const tabLabels: Record<DrawerTab, string> = {
    profile: t("workdesk.drawer.tabProfile" as never, { defaultValue: "Profile" }),
    routines: t("workdesk.drawer.tabRoutines" as never, { defaultValue: "Routines" }),
    saved: t("workdesk.drawer.tabSaved" as never, { defaultValue: "Saved items" }),
    backup: t("workdesk.drawer.tabBackup" as never, { defaultValue: "Backup" }),
  };

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="flex w-[min(480px,100vw)] flex-col overflow-hidden p-0">
          <SheetHeader className="border-b border-border pb-4">
            <SheetTitle className="flex items-center gap-2">
              <Briefcase size={18} />
              {t("workdesk.drawer.title" as never, { defaultValue: "My Work Desk" })}
            </SheetTitle>
            <SheetDescription>
              {t("workdesk.drawer.description" as never, { defaultValue: "Local profile, routines and saved work on this device." })}
            </SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
            {currentToolId && (
              <section
                data-testid="workdesk-pin-current-tool"
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t("workdesk.drawer.pinCurrentTool" as never, { defaultValue: "Pin current tool" })}
                  </p>
                  <p className="truncate text-sm font-semibold text-foreground">{currentToolName}</p>
                </div>
                <Button
                  variant={currentToolPinned ? "secondary" : "outline"}
                  size="sm"
                  aria-pressed={currentToolPinned}
                  onClick={() => personalization.toggle(currentToolId)}
                >
                  <Star size={14} fill={currentToolPinned ? "currentColor" : "none"} />
                  {currentToolPinned
                    ? t("workdesk.drawer.pinned" as never, { defaultValue: "★ Pinned" })
                    : t("workdesk.drawer.pin" as never, { defaultValue: "★ Pin" })}
                </Button>
              </section>
            )}

            <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-secondary px-3 py-2 text-xs text-muted-foreground">
              <span>
                {t("workdesk.drawer.completedRuns" as never, {
                  defaultValue: "Completed work: {{count}}",
                  count: workDesk.utilityStats.completedRuns,
                })}
              </span>
              <AppInstallControl variant="inline" />
            </section>

            <div role="tablist" aria-label={t("workdesk.drawer.tabsLabel" as never, { defaultValue: "Work desk sections" })} className="grid grid-cols-4 gap-1 rounded-xl border border-border bg-secondary p-1">
              {(Object.keys(tabLabels) as DrawerTab[]).map(item => (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={tab === item}
                  onClick={() => setTab(item)}
                  className={`rounded-lg px-2 py-1.5 text-xs font-medium ${tab === item ? "bg-card text-foreground" : "text-muted-foreground"}`}
                >
                  {tabLabels[item]}
                </button>
              ))}
            </div>

            {tab === "profile" && (
              <div role="tabpanel" className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {PROFILE_TEXT_FIELDS.map(field => (
                    <label key={field} className="flex flex-col gap-1 text-xs text-muted-foreground">
                      {t(`workdesk.drawer.profile.${field}` as never, { defaultValue: field })}
                      <input
                        type={field === "hireDate" ? "date" : "text"}
                        value={profileForm[field]}
                        onChange={event => updateProfile({ [field]: event.target.value })}
                        className="h-8 rounded-lg border border-border bg-card px-2 text-sm text-foreground"
                      />
                    </label>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    {t("workdesk.drawer.profile.leaveBasis" as never, { defaultValue: "Leave basis" })}
                    <select
                      value={profileForm.leaveBasis}
                      onChange={event => updateProfile({ leaveBasis: event.target.value as LeaveBasis })}
                      className="h-8 rounded-lg border border-border bg-card px-2 text-sm text-foreground"
                    >
                      <option value="hire">{t("workdesk.drawer.profile.leaveHire" as never, { defaultValue: "Hire date" })}</option>
                      <option value="fiscal">{t("workdesk.drawer.profile.leaveFiscal" as never, { defaultValue: "Fiscal year" })}</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    {t("workdesk.drawer.profile.fiscalStartMonth" as never, { defaultValue: "Fiscal start month" })}
                    <select
                      value={profileForm.fiscalStartMonth}
                      onChange={event => updateProfile({ fiscalStartMonth: Number(event.target.value) })}
                      className="h-8 rounded-lg border border-border bg-card px-2 text-sm text-foreground"
                    >
                      {Array.from({ length: 12 }, (_, index) => index + 1).map(month => (
                        <option key={month} value={month}>{month}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
                  <p className="text-xs font-semibold text-foreground">
                    {t("workdesk.drawer.profile.companyHolidays" as never, {
                      defaultValue: "Company holidays ({{count}}/{{max}})",
                      count: profileForm.companyHolidays.length,
                      max: WORK_DESK_LIMITS.companyHolidaysMaxCount,
                    })}
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="date"
                      aria-label={t("workdesk.drawer.profile.addHoliday" as never, { defaultValue: "Add holiday" })}
                      value={holidayInput}
                      onChange={event => setHolidayInput(event.target.value)}
                      className="h-8 flex-1 rounded-lg border border-border bg-background px-2 text-sm text-foreground"
                    />
                    <Button variant="outline" size="sm" onClick={addHoliday}><Plus size={14} /></Button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {profileForm.companyHolidays.map(holiday => (
                      <span key={holiday} className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2 py-0.5 text-xs text-foreground">
                        {holiday}
                        <button type="button" aria-label={t("workdesk.drawer.profile.removeHoliday" as never, { defaultValue: "Remove holiday" })} onClick={() => updateProfile({ companyHolidays: profileForm.companyHolidays.filter(item => item !== holiday) })}>
                          <Trash2 size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
                  <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    {t("workdesk.drawer.profile.homeCity" as never, { defaultValue: "Home city" })}
                    <select
                      value={profileForm.homeCityId}
                      onChange={event => updateProfile({ homeCityId: event.target.value })}
                      className="h-8 rounded-lg border border-border bg-background px-2 text-sm text-foreground"
                    >
                      <option value="">{t("workdesk.drawer.profile.cityNone" as never, { defaultValue: "Not set" })}</option>
                      {WORLD_CITIES.map(city => (
                        <option key={city.id} value={city.id}>{cityLabel(city.id, language)}</option>
                      ))}
                    </select>
                  </label>
                  <p className="text-xs font-semibold text-foreground">
                    {t("workdesk.drawer.profile.frequentCities" as never, {
                      defaultValue: "Frequent cities ({{count}}/{{max}})",
                      count: profileForm.frequentCityIds.length,
                      max: WORK_DESK_LIMITS.frequentCitiesMaxCount,
                    })}
                  </p>
                  <div className="flex gap-2">
                    <select
                      aria-label={t("workdesk.drawer.profile.addFrequentCity" as never, { defaultValue: "Add frequent city" })}
                      value={cityInput}
                      onChange={event => setCityInput(event.target.value)}
                      className="h-8 flex-1 rounded-lg border border-border bg-background px-2 text-sm text-foreground"
                    >
                      {WORLD_CITIES.map(city => (
                        <option key={city.id} value={city.id}>{cityLabel(city.id, language)}</option>
                      ))}
                    </select>
                    <Button variant="outline" size="sm" onClick={addFrequentCity}><Plus size={14} /></Button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {profileForm.frequentCityIds.map(cityId => (
                      <span key={cityId} className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2 py-0.5 text-xs text-foreground">
                        {cityLabel(cityId, language)}
                        <button type="button" aria-label={t("workdesk.drawer.profile.removeCity" as never, { defaultValue: "Remove city" })} onClick={() => updateProfile({ frequentCityIds: profileForm.frequentCityIds.filter(item => item !== cityId) })}>
                          <Trash2 size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button variant="default" size="sm" onClick={saveProfile}>{t("workdesk.drawer.save" as never, { defaultValue: "Save" })}</Button>
                  <Button variant="outline" size="sm" onClick={resetProfile}><RotateCcw size={14} />{t("workdesk.drawer.reset" as never, { defaultValue: "Clear profile" })}</Button>
                </div>
                {profileMessage && <p className="text-xs text-muted-foreground">{profileMessage}</p>}
                <p className="rounded-xl border border-border bg-secondary p-3 text-xs leading-relaxed text-muted-foreground">
                  {t("workdesk.drawer.sharedPcWarning" as never, { defaultValue: "On a shared PC, clear your profile and saved data when you are done." })}
                </p>
              </div>
            )}

            {tab === "routines" && (
              <div role="tabpanel" className="flex flex-col gap-3">
                {currentRoutine && activeRoutine && (
                  <section className="rounded-xl border border-border bg-card p-3">
                    <p className="text-xs font-semibold text-foreground">
                      {t("workdesk.drawer.activeRoutine" as never, {
                        defaultValue: "Active routine: {{name}}",
                        name: currentRoutine.nameKey
                          ? t(currentRoutine.nameKey as never, { defaultValue: currentRoutine.name })
                          : currentRoutine.name,
                      })}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("workdesk.drawer.activeStep" as never, {
                        defaultValue: "Step {{current}} of {{total}}",
                        current: activeRoutine.stepIndex + 1,
                        total: currentRoutine.steps.length,
                      })}
                    </p>
                    <div className="mt-2 flex gap-2">
                      <Button variant="default" size="xs" onClick={() => {
                        const step = currentRoutine.steps[activeRoutine.stepIndex];
                        if (!step) return;
                        const targetPath = localizedPath(language, step.entryPath);
                        guardedNavigate(targetPath, (isolationMode) => {
                          onOpenChange(false);
                          trackToolOpen(step.toolId, "workdesk", language);
                          if (isolationMode) {
                            navigateAcrossIsolation(withSiteBasePath(targetPath, import.meta.env.BASE_URL), isolationMode, { skipBeforeUnload: true });
                            return;
                          }
                          navigate(targetPath);
                        });
                      }}>
                        {t("workdesk.drawer.continueRoutine" as never, { defaultValue: "Continue" })}
                      </Button>
                      <Button variant="outline" size="xs" onClick={() => routineSessionStore.clearRoutine()}>
                        {t("workdesk.drawer.endRoutine" as never, { defaultValue: "End routine" })}
                      </Button>
                    </div>
                  </section>
                )}
                <div className="flex flex-col gap-2">
                  {allRoutines.map(routine => (
                    <div key={routine.id} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-foreground">
                          {routine.nameKey
                            ? t(routine.nameKey as never, { defaultValue: routine.name })
                            : routine.name}
                        </p>
                        <div className="flex gap-1">
                          <Button variant="default" size="xs" onClick={() => startRoutineById(routine.id, routine.steps[0].toolId, routine.steps[0].entryPath)}>
                            {t("workdesk.drawer.startRoutine" as never, { defaultValue: "Start" })}
                          </Button>
                          {!routine.builtIn && (
                            <Button variant="ghost" size="icon-xs" aria-label={t("workdesk.drawer.deleteRoutine" as never, { defaultValue: "Delete routine" })} onClick={() => workDeskStore.deleteCustomRoutine(routine.id)}>
                              <Trash2 size={13} />
                            </Button>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {routine.steps.map((step, index) => (
                          <span key={`${routine.id}-${index}`} className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
                            {index + 1}. {tools.find(item => item.id === step.toolId)?.shortTitle ?? step.toolId}
                            {!step.autoHandoff && (
                              <span className="font-medium text-foreground">
                                {t("workdesk.drawer.manualStep" as never, { defaultValue: "Manual step" })}
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
                  <p className="text-xs font-semibold text-foreground">
                    {t("workdesk.drawer.createRoutine" as never, { defaultValue: "Create custom routine" })}
                  </p>
                  <input
                    type="text"
                    value={routineName}
                    placeholder={t("workdesk.drawer.routineNamePlaceholder" as never, { defaultValue: "Routine name" })}
                    onChange={event => { setRoutineName(event.target.value); setRoutineMessage(null); }}
                    className="h-8 rounded-lg border border-border bg-background px-2 text-sm text-foreground"
                  />
                  {routineStepTools.map((toolId, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <span className="w-5 text-xs text-muted-foreground">{index + 1}</span>
                      <select
                        value={toolId}
                        onChange={event => setRoutineStepTools(current => current.map((item, position) => position === index ? event.target.value : item))}
                        className="h-8 flex-1 rounded-lg border border-border bg-background px-2 text-sm text-foreground"
                      >
                        {tools.map(tool => (
                          <option key={tool.id} value={tool.id}>{tool.shortTitle}</option>
                        ))}
                      </select>
                      {routineStepTools.length > WORK_DESK_LIMITS.routineMinSteps && (
                        <Button variant="ghost" size="icon-xs" aria-label={t("workdesk.drawer.removeStep" as never, { defaultValue: "Remove step" })} onClick={() => setRoutineStepTools(current => current.filter((_, position) => position !== index))}>
                          <Trash2 size={13} />
                        </Button>
                      )}
                    </div>
                  ))}
                  <div className="flex items-center gap-2">
                    {routineStepTools.length < WORK_DESK_LIMITS.routineMaxSteps && (
                      <Button variant="outline" size="xs" onClick={() => setRoutineStepTools(current => [...current, tools[0]?.id ?? ""])}>
                        <Plus size={13} />{t("workdesk.drawer.addStep" as never, { defaultValue: "Add step" })}
                      </Button>
                    )}
                    <Button variant="default" size="xs" onClick={createCustomRoutine}>
                      {t("workdesk.drawer.saveRoutine" as never, { defaultValue: "Save routine" })}
                    </Button>
                  </div>
                  {routineMessage && <p className="text-xs text-muted-foreground">{routineMessage}</p>}
                </section>
              </div>
            )}

            {tab === "saved" && (
              <div role="tabpanel" className="flex flex-col gap-3">
                <section className="flex flex-col gap-2">
                  <p className="text-xs font-semibold text-foreground">
                    {t("workdesk.drawer.savedPresets" as never, { defaultValue: "Saved presets" })}
                  </p>
                  {workDesk.presets.length === 0 && (
                    <p className="text-xs text-muted-foreground">{t("workdesk.drawer.emptyPresets" as never, { defaultValue: "No saved presets." })}</p>
                  )}
                  {workDesk.presets.map(preset => (
                    <div key={preset.id} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">{preset.name}</p>
                        <p className="text-xs text-muted-foreground">{tools.find(item => item.id === preset.toolId)?.shortTitle ?? preset.toolId}</p>
                      </div>
                      <Button variant="ghost" size="icon-xs" aria-label={t("workdesk.drawer.deletePreset" as never, { defaultValue: "Delete preset" })} onClick={() => workDeskStore.deletePreset(preset.id)}>
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  ))}
                </section>
                <section className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-foreground">
                      {t("workdesk.drawer.hiddenBars" as never, { defaultValue: "Hidden completion bars" })}
                    </p>
                    {workDesk.retentionDismissed.length > 0 && (
                      <Button variant="outline" size="xs" onClick={() => workDeskStore.restoreAllRetention()}>
                        {t("workdesk.drawer.restoreAll" as never, { defaultValue: "Restore all" })}
                      </Button>
                    )}
                  </div>
                  {workDesk.retentionDismissed.length === 0 && (
                    <p className="text-xs text-muted-foreground">{t("workdesk.drawer.emptyHiddenBars" as never, { defaultValue: "No hidden completion bars." })}</p>
                  )}
                  {workDesk.retentionDismissed.map(toolId => (
                    <div key={toolId} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
                      <span className="text-sm text-foreground">{tools.find(item => item.id === toolId)?.shortTitle ?? toolId}</span>
                      <Button variant="outline" size="xs" onClick={() => workDeskStore.restoreRetentionForTool(toolId)}>
                        {t("workdesk.drawer.restore" as never, { defaultValue: "Restore" })}
                      </Button>
                    </div>
                  ))}
                </section>
              </div>
            )}

            {tab === "backup" && (
              <div role="tabpanel" className="flex flex-col gap-3">
                <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
                  <p className="text-xs font-semibold text-foreground">{t("workdesk.drawer.exportBackup" as never, { defaultValue: "Export backup" })}</p>
                  <Button variant="outline" size="sm" onClick={downloadBackup}><Download size={14} />{t("workdesk.drawer.downloadJson" as never, { defaultValue: "Download JSON" })}</Button>
                </section>
                <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
                  <p className="text-xs font-semibold text-foreground">{t("workdesk.drawer.importBackup" as never, { defaultValue: "Restore from backup" })}</p>
                  <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-foreground">
                    <Upload size={14} />
                    {t("workdesk.drawer.chooseJson" as never, { defaultValue: "Choose JSON file" })}
                    <input type="file" accept=".json,application/json" className="sr-only" onChange={event => void readBackupFile(event)} />
                  </label>
                  {restoration && (
                    <div className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3 text-xs text-muted-foreground">
                      {restoration.validation.valid && restoration.validation.preview ? (
                        <>
                          <p className="font-semibold text-foreground">{t("workdesk.drawer.backupPreview" as never, { defaultValue: "Backup preview" })}</p>
                          <p>{t("workdesk.drawer.previewProfile" as never, { defaultValue: "Profile fields: {{count}}", count: restoration.validation.preview.profileFieldCount })}</p>
                          <p>{t("workdesk.drawer.previewPresets" as never, { defaultValue: "Presets: {{count}}", count: restoration.validation.preview.presetCount })}</p>
                          <p>{t("workdesk.drawer.previewRoutines" as never, { defaultValue: "Custom routines: {{count}}", count: restoration.validation.preview.customRoutineCount })}</p>
                          <p>{t("workdesk.drawer.previewHiddenBars" as never, { defaultValue: "Hidden bars: {{count}}", count: restoration.validation.preview.dismissedToolCount })}</p>
                          <p>{t("workdesk.drawer.previewCompleted" as never, { defaultValue: "Completed work: {{count}}", count: restoration.validation.preview.completedRuns })}</p>
                          <p>{t("workdesk.drawer.previewSkipped" as never, { defaultValue: "Skipped items: {{count}}", count: restoration.validation.preview.skippedItems })}</p>
                          <Button variant="default" size="xs" onClick={applyRestoration}>
                            {t("workdesk.drawer.applyRestore" as never, { defaultValue: "Apply restore" })}
                          </Button>
                        </>
                      ) : (
                        <p className="text-destructive">
                          {t("workdesk.drawer.backupInvalid" as never, { defaultValue: "Backup file is not valid." })}
                          {restoration.validation.errorCode ? ` (${restoration.validation.errorCode})` : ""}
                        </p>
                      )}
                    </div>
                  )}
                  {backupMessage && <p className="text-xs text-muted-foreground">{backupMessage}</p>}
                </section>
                <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
                  <p className="text-xs font-semibold text-foreground">{t("workdesk.drawer.clearAll" as never, { defaultValue: "Clear all work desk data" })}</p>
                  <Button variant="destructive" size="sm" onClick={() => setClearConfirmOpen(true)}>
                    <Trash2 size={14} />{t("workdesk.drawer.clearAll" as never, { defaultValue: "Clear all work desk data" })}
                  </Button>
                </section>
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
      <ConfirmationDialog
        open={clearConfirmOpen}
        title={t("workdesk.drawer.clearConfirmTitle" as never, { defaultValue: "Clear all work desk data?" })}
        message={t("workdesk.drawer.clearConfirmMessage" as never, { defaultValue: "This removes your profile, presets, routines and saved counters on this device." })}
        cancelLabel={t("workdesk.drawer.clearCancel" as never, { defaultValue: "Cancel" })}
        confirmLabel={t("workdesk.drawer.clearConfirm" as never, { defaultValue: "Clear everything" })}
        onCancel={() => setClearConfirmOpen(false)}
        onConfirm={confirmClear}
      />
    </>
  );
}
