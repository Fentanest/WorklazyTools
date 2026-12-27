import { Copy, FileSpreadsheet, GitCompareArrows, Wrench } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useGuardedNavigate, useMemoryHandoff } from "../../components/AppShell";
import { OperationProgress } from "../../components/OperationProgress";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { RoutineStepperBar } from "../../components/RoutineStepperBar";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { ToolIntro } from "../../components/ToolIntro";
import { PageHeader, SegmentedControl } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Switch } from "../../components/ui/switch";
import { UtilityNotice, UtilityPage } from "../../components/UtilitySurface";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { useUnsavedWorkGuard } from "../../app/toolState";
import type { ReceiverId } from "../../app/fileAccepts";
import {
  buildPreSendPresetUrl,
  DEFAULT_PRE_SEND_RULE_PRESET,
  useRulePresetQuery,
} from "../../app/presetShareCodec.ts";
import { withSiteBasePath } from "../../app/siteBasePath.ts";
import { useWorkDesk, workDeskStore } from "../../app/workDeskStore.ts";
import type {
  DecodedPreSendPreset,
  PreSendRulePreset,
  ToolPresetOptionValue,
} from "../../app/workDeskTypes.ts";
import { localizedPath } from "../../i18n/languages.ts";
import { useAppLanguage } from "../../i18n/routing.tsx";
import { openInOfficeEditor } from "../office-editor/openInOfficeEditor.ts";
import { seoulToday } from "../work-calculator/workDate.ts";
import { runPreflightAudit, computePreSendGate, carryOverResolutions } from "./detectors/runPreflightAudit.ts";
import { buildPreflightChecklistText } from "./export/preflightChecklistText.ts";
import { buildPreflightReportXlsx } from "./export/preflightReportXlsx.ts";
import { getDeclaredExtension, validateDocumentPairFamily } from "./parsers/formatSniffer.ts";
import { createPreflightClient, type PreflightClient } from "./preflightClient.ts";
import { createSampleDocx, createSampleHwpx } from "./sampleFixtures.ts";
import {
  PREFLIGHT_LIMITS,
  isPreflightError,
  pickLocalized,
  type AuditProfileInput,
  type FindingResolution,
  type PatchPlan,
  type PreflightDocument,
  type PreflightFinding,
  type PreflightLanguage,
  type PreflightOptions,
  type PreflightRuleToggles,
  type PreflightWorkerProgress,
} from "./types.ts";
import { PreSendCriteriaBar, type PreSendOldValueEntry } from "./components/PreSendCriteriaBar";
import { PreSendFindingList, type PreSendPatchSelection } from "./components/PreSendFindingList";
import { PreSendGateBanner } from "./components/PreSendGateBanner";
import { PreSendInventoryPanel } from "./components/PreSendInventoryPanel";
import { PreSendPatchDrawer } from "./components/PreSendPatchDrawer";
import { PreSendUploadSection, type PreSendPasswordPrompt } from "./components/PreSendUploadSection";

const MANDATORY_RULE_IDS = new Set(["D1", "D2", "D3", "D4", "D5", "X1", "X2", "X8", "H1", "H14"]);
const SUPPORTED_EXTENSIONS = new Set(["hwpx", "hwp", "docx", "doc"]);

function presetToAuditRules(preset: PreSendRulePreset): PreflightRuleToggles {
  return {
    checkProfile: preset.checkProfile,
    checkPredecessor: preset.checkOriginalAndSum,
    checkTableSum: preset.checkOriginalAndSum,
    checkPastDates: preset.checkPastDateZones,
    checkKoreanHolidays: preset.checkHolidaySchedule,
    checkOutliers: preset.checkOutliers,
    checkHiddenMetadata: true,
    checkSensitivePii: preset.checkPiiChecksum,
    checkDraftDebris: true,
  };
}

function filterFindingsForPreset(findings: PreflightFinding[], preset: PreSendRulePreset): PreflightFinding[] {
  return findings.filter((finding) => {
    if (MANDATORY_RULE_IDS.has(finding.ruleId)) return true;
    if (finding.ruleId === "H7" && finding.severity === "critical" && finding.meta?.mismatch === true) return true;
    if (finding.ruleId === "H2" && !preset.checkComments) return false;
    if (finding.ruleId === "H3" && !preset.checkHiddenText) return false;
    if (finding.ruleId === "H5" && !preset.checkPreviewCache) return false;
    if ((finding.ruleId === "H6" || (finding.ruleId === "H9" && finding.severity !== "critical")) && !preset.checkLocalPaths) return false;
    if (finding.ruleId === "H8" && !preset.checkExif) return false;
    if ((finding.ruleId === "X3" || finding.ruleId === "X4" || finding.ruleId === "X9" || finding.ruleId === "X10") && !preset.checkDraftSoft) return false;
    if ((finding.ruleId === "X5" || finding.ruleId === "X6" || finding.ruleId === "X7") && !preset.checkAttachments) return false;
    return true;
  });
}

function buildAuditProfile(
  profile: ReturnType<typeof useWorkDesk>["profile"],
  useProfile: boolean,
  fiscalStartMonth: number,
): AuditProfileInput | undefined {
  const effectiveFiscal = fiscalStartMonth > 0 ? fiscalStartMonth : (useProfile ? profile.fiscalStartMonth : undefined);
  const input: AuditProfileInput = {};
  if (useProfile) {
    if (profile.name?.trim()) input.name = profile.name;
    if (profile.englishName?.trim()) input.englishName = profile.englishName;
    if (profile.title?.trim()) input.title = profile.title;
    if (profile.department?.trim()) input.department = profile.department;
    if (profile.company?.trim()) input.organization = profile.company;
    if (profile.phone?.trim()) input.phone = profile.phone;
    if (profile.extension?.trim()) input.extension = profile.extension;
    if (profile.email?.trim()) input.email = profile.email;
    if (profile.companyHolidays && profile.companyHolidays.length > 0) input.companyHolidays = profile.companyHolidays;
  }
  if (effectiveFiscal !== undefined && effectiveFiscal > 0) input.fiscalStartMonth = effectiveFiscal;
  return Object.keys(input).length > 0 ? input : undefined;
}

function triggerDownload(fileName: string, bytes: Uint8Array, mimeType: string): void {
  const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

interface PageError {
  title: string;
  message: string;
}

export function PreSendCheckPage() {
  const { t } = useTranslation("features");
  const tf = (key: string, defaultValue: string, options?: Record<string, unknown>) =>
    String(t(`preSendCheck.${key}` as never, { defaultValue, ...(options ?? {}) } as never));
  const language = useAppLanguage() as PreflightLanguage;
  const languageRef = useRef<PreflightLanguage>(language);
  languageRef.current = language;
  const workDesk = useWorkDesk();
  const guardedNavigate = useGuardedNavigate();
  const hwpHandoff = useMemoryHandoff();
  const compareHandoff = useMemoryHandoff();

  const [mainFile, setMainFile] = useState<File>();
  const [mainDoc, setMainDoc] = useState<PreflightDocument>();
  const [predecessorFile, setPredecessorFile] = useState<File>();
  const [predecessorDoc, setPredecessorDoc] = useState<PreflightDocument>();
  const [patchedFile, setPatchedFile] = useState<File>();
  const [downloadedPatched, setDownloadedPatched] = useState(false);
  const [error, setError] = useState<PageError | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<PreSendPasswordPrompt | null>(null);
  const [busy, setBusy] = useState(false);

  const [referenceDate, setReferenceDate] = useState(() => seoulToday());
  const [useProfile, setUseProfile] = useState(true);
  const [oldValueEntries, setOldValueEntries] = useState<PreSendOldValueEntry[]>([]);
  const [rulePreset, setRulePreset] = useState<PreSendRulePreset>({ ...DEFAULT_PRE_SEND_RULE_PRESET });
  const [resolutions, setResolutions] = useState<Record<string, FindingResolution>>({});
  const [patchSelections, setPatchSelections] = useState<Record<string, PreSendPatchSelection>>({});
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [applyingPatch, setApplyingPatch] = useState(false);
  const [patchError, setPatchError] = useState<string | null>(null);
  const [patchNotice, setPatchNotice] = useState(false);
  const [patchSkippedMessages, setPatchSkippedMessages] = useState<string[]>([]);
  const [lastMetadataScrubbed, setLastMetadataScrubbed] = useState(0);
  const [viewMode, setViewMode] = useState<"findings" | "inventory">("findings");
  const [maskContent, setMaskContent] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [exportError, setExportError] = useState<string | null>(null);
  const [presetSaved, setPresetSaved] = useState(false);

  const operation = useOperationProgress();
  const clientRef = useRef<PreflightClient | null>(null);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const generationRef = useRef(0);
  const handoffGeneration = useRef(0);
  const pendingPasswordRef = useRef<{ target: "main" | "predecessor"; file: File } | null>(null);
  const mainPasswordRef = useRef<string | undefined>(undefined);
  const predecessorPasswordRef = useRef<string | undefined>(undefined);
  const resolutionHistoryRef = useRef<Map<string, FindingResolution>>(new Map());
  const effectiveFindingsRef = useRef<PreflightFinding[]>([]);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mainDocRef = useRef(mainDoc);
  mainDocRef.current = mainDoc;
  const predecessorDocRef = useRef(predecessorDoc);
  predecessorDocRef.current = predecessorDoc;
  const mainFileRef = useRef(mainFile);
  mainFileRef.current = mainFile;
  const predecessorFileRef = useRef(predecessorFile);
  predecessorFileRef.current = predecessorFile;

  useEffect(() => {
    const client = createPreflightClient();
    clientRef.current = client;
    return () => {
      generationRef.current++;
      abortRef.current?.abort();
      client.dispose();
      if (clientRef.current === client) clientRef.current = null;
      clearTimeout(copyTimerRef.current);
    };
  }, []);

  const getClient = () => {
    if (!clientRef.current) clientRef.current = createPreflightClient();
    return clientRef.current;
  };

  const handleApplyPreset = useCallback((decoded: DecodedPreSendPreset) => {
    setRulePreset(decoded.preset);
  }, []);
  const presetQuery = useRulePresetQuery("pre-send-check", handleApplyPreset);

  useEffect(() => {
    setPresetSaved(false);
  }, [rulePreset]);

  const auditOptions = useMemo<PreflightOptions>(() => ({
    language,
    referenceDate: referenceDate || undefined,
    profile: buildAuditProfile(workDesk.profile, useProfile, rulePreset.fiscalStartMonth),
    oldValues: oldValueEntries.map((entry) => entry.oldValue),
    replacements: Object.fromEntries(
      oldValueEntries
        .filter((entry) => entry.newValue.trim() !== "")
        .map((entry) => [entry.oldValue, entry.newValue]),
    ),
    rules: presetToAuditRules(rulePreset),
    strictWarningGate: rulePreset.strictWarningGate,
    scrubPreviewDefault: rulePreset.scrubPreviewDefault,
  }), [language, referenceDate, workDesk.profile, useProfile, rulePreset, oldValueEntries]);

  const result = useMemo(
    () => mainDoc ? runPreflightAudit(mainDoc, auditOptions, predecessorDoc) : undefined,
    [mainDoc, auditOptions, predecessorDoc],
  );
  const effectiveFindings = useMemo(
    () => result ? filterFindingsForPreset(result.findings, rulePreset) : [],
    [result, rulePreset],
  );
  effectiveFindingsRef.current = effectiveFindings;
  const liveGate = useMemo(
    () => result ? computePreSendGate(effectiveFindings, resolutions, { strictWarningGate: rulePreset.strictWarningGate }) : undefined,
    [result, effectiveFindings, resolutions, rulePreset.strictWarningGate],
  );
  const exportResult = useMemo(
    () => result && liveGate ? { ...result, findings: effectiveFindings, gate: liveGate } : undefined,
    [result, effectiveFindings, liveGate],
  );

  const previousInspectionRef = useRef<{
    findings: PreflightFinding[];
    resolutions: Record<string, FindingResolution>;
  }>({ findings: [], resolutions: {} });
  useEffect(() => {
    const previous = previousInspectionRef.current;
    if (previous.findings === effectiveFindings) {
      previous.resolutions = resolutions;
      return;
    }
    const carried = effectiveFindings.length === 0
      ? {}
      : carryOverResolutions(previous.findings, previous.resolutions, effectiveFindings);
    if (effectiveFindings.length > 0) {
      for (const finding of effectiveFindings) {
        if (finding.id in carried) continue;
        const remembered = resolutionHistoryRef.current.get(finding.carryOverKey);
        if (!remembered) continue;
        if (finding.severity === "critical" && remembered === "confirmed") continue;
        carried[finding.id] = remembered;
      }
    }
    previousInspectionRef.current = { findings: effectiveFindings, resolutions: carried };
    setResolutions(carried);
  }, [effectiveFindings, resolutions]);

  useEffect(() => {
    const next: Record<string, PreSendPatchSelection> = {};
    for (const finding of effectiveFindings) {
      if (finding.patch?.autoPatchable) {
        next[finding.id] = {
          selected: finding.patch.defaultSelected,
          replacementText: finding.patch.replacementText ?? "",
        };
      }
    }
    setPatchSelections(next);
  }, [effectiveFindings]);

  const handleParseFailure = (target: "main" | "predecessor", file: File, reason: unknown) => {
    if (isPreflightError(reason) && reason.code === "WORKER_CANCELLED") {
      operation.reset();
      return;
    }
    const message = isPreflightError(reason)
      ? pickLocalized(reason.localizedMessage, languageRef.current)
      : tf("errors.parseFailed", "Could not inspect the document.");
    if (isPreflightError(reason) && (reason.code === "ENCRYPTED_DOCUMENT" || reason.code === "WRONG_PASSWORD")) {
      pendingPasswordRef.current = { target, file };
      setPasswordPrompt({
        target,
        fileName: file.name,
        message,
        wrong: reason.code === "WRONG_PASSWORD",
      });
      operation.reset();
      return;
    }
    operation.fail(message);
    const familyMismatch = isPreflightError(reason) && reason.code === "PAIR_FAMILY_MISMATCH";
    setError({
      title: familyMismatch
        ? tf("errors.familyTitle", "Different document format families")
        : tf("errors.parseTitle", "Could not inspect the document"),
      message,
    });
  };

  const parseTarget = async (
    target: "main" | "predecessor",
    file: File,
    password?: string,
    externalSignal?: AbortSignal,
  ): Promise<PreflightDocument | null> => {
    setError(null);
    if (file.size > PREFLIGHT_LIMITS.maxFileBytes) {
      setError({
        title: tf("errors.tooLargeTitle", "File is too large"),
        message: tf("errors.fileTooLarge", "The file exceeds the 50 MiB limit."),
      });
      return null;
    }
    const generation = ++generationRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    abortRef.current = controller;
    setApplyingPatch(false);
    setBusy(true);
    operation.start(tf("progress.parseStart", "Inspecting the document"));
    try {
      const client = getClient();
      const buffer = await file.arrayBuffer();
      if (generation !== generationRef.current) return null;
      const doc = await client.parse(file.name, buffer, {
        ...(password ? { password } : {}),
        signal: controller.signal,
        onProgress: (progress: PreflightWorkerProgress) => {
          if (generation !== generationRef.current) return;
          const message = progress.phase === "runtime"
            ? tf("progress.runtimePrep", "Preparing the HWP engine for first use. This can take a moment.")
            : pickLocalized(progress.message, languageRef.current);
          operation.update(progress.percent, message, progress.phase);
        },
      });
      if (generation !== generationRef.current) return null;
      if (target === "main" && predecessorDocRef.current) {
        validateDocumentPairFamily(doc.actualFormat, predecessorDocRef.current.actualFormat);
      }
      if (target === "predecessor" && mainDocRef.current) {
        validateDocumentPairFamily(mainDocRef.current.actualFormat, doc.actualFormat);
      }
      setPasswordPrompt(null);
      pendingPasswordRef.current = null;
      if (target === "main") {
        mainFileRef.current = file;
        mainDocRef.current = doc;
        mainPasswordRef.current = password;
        setMainFile(file);
        setMainDoc(doc);
        setPatchedFile(undefined);
        setDownloadedPatched(false);
        setPatchNotice(false);
        setPatchSkippedMessages([]);
        setLastMetadataScrubbed(0);
        setPatchError(null);
        setDrawerOpen(false);
      } else {
        predecessorFileRef.current = file;
        predecessorDocRef.current = doc;
        predecessorPasswordRef.current = password;
        setPredecessorFile(file);
        setPredecessorDoc(doc);
        setPatchError(null);
      }
      operation.succeed(tf("progress.parseDone", "Inspection complete."));
      return doc;
    } catch (reason) {
      if (generation !== generationRef.current) return null;
      handleParseFailure(target, file, reason);
      return null;
    } finally {
      externalSignal?.removeEventListener("abort", onExternalAbort);
      if (abortRef.current === controller) abortRef.current = undefined;
      if (generation === generationRef.current) setBusy(false);
    }
  };

  const handleSelectMain = (file: File) => {
    void parseTarget("main", file);
  };
  const handleSelectPredecessor = (file: File) => {
    void parseTarget("predecessor", file);
  };

  const handleRemoveMain = () => {
    generationRef.current++;
    abortRef.current?.abort();
    handoffGeneration.current++;
    pendingPasswordRef.current = null;
    mainPasswordRef.current = undefined;
    mainFileRef.current = undefined;
    mainDocRef.current = undefined;
    setBusy(false);
    setApplyingPatch(false);
    setMainFile(undefined);
    setMainDoc(undefined);
    setPatchedFile(undefined);
    setDownloadedPatched(false);
    setError(null);
    setPasswordPrompt(null);
    setPatchNotice(false);
    setPatchSkippedMessages([]);
    setPatchError(null);
    setDrawerOpen(false);
    operation.reset();
  };

  const handleRemovePredecessor = () => {
    if (pendingPasswordRef.current?.target === "predecessor") {
      pendingPasswordRef.current = null;
      setPasswordPrompt(null);
    }
    predecessorFileRef.current = undefined;
    predecessorDocRef.current = undefined;
    predecessorPasswordRef.current = undefined;
    setPredecessorFile(undefined);
    setPredecessorDoc(undefined);
    setError(null);
  };

  const handleSwapOrder = () => {
    if (!mainFileRef.current || !predecessorFileRef.current || !mainDocRef.current || !predecessorDocRef.current) return;
    generationRef.current++;
    abortRef.current?.abort();
    handoffGeneration.current++;
    pendingPasswordRef.current = null;
    const nextMainFile = predecessorFileRef.current;
    const nextPredecessorFile = mainFileRef.current;
    const nextMainDoc = predecessorDocRef.current;
    const nextPredecessorDoc = mainDocRef.current;
    const nextMainPassword = predecessorPasswordRef.current;
    const nextPredecessorPassword = mainPasswordRef.current;
    mainFileRef.current = nextMainFile;
    predecessorFileRef.current = nextPredecessorFile;
    mainDocRef.current = nextMainDoc;
    predecessorDocRef.current = nextPredecessorDoc;
    mainPasswordRef.current = nextMainPassword;
    predecessorPasswordRef.current = nextPredecessorPassword;
    setMainFile(nextMainFile);
    setPredecessorFile(nextPredecessorFile);
    setMainDoc(nextMainDoc);
    setPredecessorDoc(nextPredecessorDoc);
    setBusy(false);
    setApplyingPatch(false);
    setPatchedFile(undefined);
    setDownloadedPatched(false);
    setError(null);
    setPasswordPrompt(null);
    setPatchNotice(false);
    setPatchSkippedMessages([]);
    setPatchError(null);
    setDrawerOpen(false);
    operation.reset();
  };

  const handleLoadSample = async () => {
    try {
      const isEnglish = language === "en";
      const bytes = isEnglish ? await createSampleDocx("en") : await createSampleHwpx("ko");
      const fileName = isEnglish
        ? tf("sample.fileNameEn", "pre-send-check-sample.docx")
        : tf("sample.fileNameKo", "pre-send-check-sample.hwpx");
      const mimeType = isEnglish
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "application/hwp+zip";
      const sampleFile = new File([bytes], fileName, { type: mimeType });
      await parseTarget("main", sampleFile);
    } catch {
      setError({
        title: tf("errors.sampleTitle", "Could not prepare the sample"),
        message: tf("errors.sampleFailed", "Could not prepare the sample document."),
      });
    }
  };

  const handleSubmitPassword = (password: string) => {
    const pending = pendingPasswordRef.current;
    if (!pending) return;
    void parseTarget(pending.target, pending.file, password);
  };
  const handleCancelPassword = () => {
    pendingPasswordRef.current = null;
    setPasswordPrompt(null);
    setError(null);
    operation.reset();
  };

  const handleAddOldValue = (oldValue: string, newValue: string) => {
    setOldValueEntries((current) => current.some((entry) => entry.oldValue === oldValue)
      ? current
      : [...current, { oldValue, newValue }]);
  };
  const handleRemoveOldValue = (oldValue: string) => {
    setOldValueEntries((current) => current.filter((entry) => entry.oldValue !== oldValue));
  };

  const handleResolutionChange = (findingId: string, resolution: FindingResolution) => {
    const finding = effectiveFindingsRef.current.find((item) => item.id === findingId);
    if (finding) {
      if (resolution === "confirmed" || resolution === "ignored") {
        if (!(finding.severity === "critical" && resolution === "confirmed")) {
          resolutionHistoryRef.current.set(finding.carryOverKey, resolution);
        }
      } else if (resolution === "unresolved") {
        resolutionHistoryRef.current.delete(finding.carryOverKey);
      }
    }
    setResolutions((current) => ({ ...current, [findingId]: resolution }));
  };
  const handleIgnoreGroup = (findingIds: string[]) => {
    for (const id of findingIds) {
      const finding = effectiveFindingsRef.current.find((item) => item.id === id);
      if (finding) resolutionHistoryRef.current.set(finding.carryOverKey, "ignored");
    }
    setResolutions((current) => {
      const next = { ...current };
      for (const id of findingIds) next[id] = "ignored";
      return next;
    });
  };

  const invalidateForHandoff = () => {
    handoffGeneration.current++;
    generationRef.current++;
    abortRef.current?.abort();
    pendingPasswordRef.current = null;
    mainPasswordRef.current = undefined;
    predecessorPasswordRef.current = undefined;
    mainFileRef.current = undefined;
    mainDocRef.current = undefined;
    predecessorFileRef.current = undefined;
    predecessorDocRef.current = undefined;
    setBusy(false);
    setApplyingPatch(false);
    setPasswordPrompt(null);
    setError(null);
    setMainFile(undefined);
    setMainDoc(undefined);
    setPredecessorFile(undefined);
    setPredecessorDoc(undefined);
    setPatchedFile(undefined);
    setDownloadedPatched(false);
    setPatchSelections({});
    setPatchNotice(false);
    setPatchSkippedMessages([]);
    setPatchError(null);
    setDrawerOpen(false);
    operation.reset();
  };

  const handoffReceiver = useHandoffReceiver("pre-send-check" as unknown as ReceiverId, {
    kind: "inspection",
    invalidate: invalidateForHandoff,
    receive: async (entry, context) => {
      const epoch = ++handoffGeneration.current;
      const current = () => !context.signal.aborted && epoch === handoffGeneration.current;
      const rejected = (file: File, reasonCode: string) => ({ file, reasonCode });
      let mainTarget: File | undefined;
      let predecessorTarget: File | undefined;
      if (entry.files.length === 1) {
        mainTarget = entry.files[0];
      } else if (entry.files.length === 2 && entry.roles?.length === 2 && entry.roles.includes("before") && entry.roles.includes("after")) {
        predecessorTarget = entry.files[entry.roles.indexOf("before")];
        mainTarget = entry.files[entry.roles.indexOf("after")];
      } else {
        return { status: "rejected", accepted: [], rejected: entry.files.map((file) => rejected(file, "roles")) };
      }
      const invalidFiles = [mainTarget, predecessorTarget]
        .filter((file): file is File => Boolean(file))
        .filter((file) => !SUPPORTED_EXTENSIONS.has(getDeclaredExtension(file.name)));
      if (invalidFiles.length > 0) {
        return {
          status: "rejected",
          accepted: [],
          rejected: entry.files.map((file) => rejected(file, invalidFiles.includes(file) ? "format" : "roles")),
        };
      }
      const accepted: File[] = [];
      const mainParsed = mainTarget ? await parseTarget("main", mainTarget, undefined, context.signal) : null;
      if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
      if (!mainParsed || !mainTarget) {
        return { status: "rejected", accepted: [], rejected: entry.files.map((file) => rejected(file, "parse")) };
      }
      accepted.push(mainTarget);
      if (predecessorTarget) {
        const predecessorParsed = await parseTarget("predecessor", predecessorTarget, undefined, context.signal);
        if (!current()) return { status: "cancelled", accepted: [], rejected: [] };
        if (!predecessorParsed) {
          return {
            status: "partial",
            accepted,
            rejected: [rejected(predecessorTarget, "parse")],
          };
        }
        accepted.push(predecessorTarget);
      }
      return {
        status: accepted.length === entry.files.length ? "accepted" : "partial",
        accepted,
        rejected: entry.files.filter((file) => !accepted.includes(file)).map((file) => rejected(file, "parse")),
      };
    },
  });

  useUnsavedWorkGuard("pre-send-check", Boolean(mainFile && !downloadedPatched), {
    kind: "files",
    scopePath: "/tools/pre-send-check",
  });

  const openDocumentInOfficeEditor = () => {
    const file = mainFileRef.current;
    if (!file) return;
    const targetPath = localizedPath(language, "/tools/office-editor/app");
    const documentPath = withSiteBasePath(targetPath, import.meta.env.BASE_URL);
    guardedNavigate(targetPath, async () => {
      try {
        await openInOfficeEditor(file, documentPath);
        return true;
      } catch {
        setError({
          title: tf("errors.openTitle", "Could not open the editor"),
          message: tf("errors.openOfficeFailed", "Could not open the document in the Office editor."),
        });
        return false;
      }
    });
  };

  const applyPatch = async (plan: PatchPlan) => {
    const file = mainFileRef.current;
    const doc = mainDocRef.current;
    if (!file || !doc) return;
    setPatchError(null);
    const generation = ++generationRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setApplyingPatch(true);
    operation.start(tf("progress.patchStart", "Applying patches and verifying the result"));
    try {
      const buffer = await file.arrayBuffer();
      if (generation !== generationRef.current) return;
      const outcome = await getClient().patch(doc.fileName, buffer, doc, plan, {
        ...(mainPasswordRef.current ? { password: mainPasswordRef.current } : {}),
        signal: controller.signal,
        onProgress: (progress: PreflightWorkerProgress) => {
          if (generation !== generationRef.current) return;
          operation.update(progress.percent, pickLocalized(progress.message, languageRef.current), progress.phase);
        },
      });
      if (generation !== generationRef.current) return;
      if (!outcome.verification.passed) {
        const detail = outcome.verification.errors.length > 0
          ? outcome.verification.errors.join(" ")
          : tf("patch.verifyNoDetail", "The verification report did not list a reason.");
        const message = `${tf("errors.patchVerifyTitle", "The patched file did not pass verification and was not downloaded.")} ${detail}`;
        setPatchError(message);
        operation.fail(message);
        return;
      }
      const suffix = tf("patch.fileSuffix", "-checked");
      const dot = file.name.lastIndexOf(".");
      const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
      const patchedName = `${stem}${suffix}.${outcome.reparsedDocument.actualFormat}`;
      const patched = new File([outcome.bytes], patchedName, { type: file.type || "application/octet-stream" });
      triggerDownload(patchedName, outcome.bytes, file.type || "application/octet-stream");
      setPatchedFile(patched);
      setDownloadedPatched(true);
      mainFileRef.current = patched;
      mainDocRef.current = outcome.reparsedDocument;
      mainPasswordRef.current = undefined;
      setMainFile(patched);
      setMainDoc(outcome.reparsedDocument);
      setLastMetadataScrubbed(outcome.metadataScrubbedFields.length);
      setPatchSkippedMessages(outcome.skippedPatches.map((item) => pickLocalized(item.message, languageRef.current)));
      setPatchNotice(true);
      setDrawerOpen(false);
      operation.succeed(tf("progress.patchDone", "Patched file verified and saved. Checked again automatically."));
    } catch (reason) {
      if (generation !== generationRef.current) return;
      if (isPreflightError(reason) && reason.code === "WORKER_CANCELLED") {
        operation.reset();
        return;
      }
      const message = isPreflightError(reason)
        ? pickLocalized(reason.localizedMessage, languageRef.current)
        : tf("errors.patchFailed", "Could not patch the document.");
      setPatchError(message);
      operation.fail(message);
    } finally {
      if (abortRef.current === controller) abortRef.current = undefined;
      if (generation === generationRef.current) setApplyingPatch(false);
    }
  };

  const handleCancelOperation = () => {
    abortRef.current?.abort();
  };

  const handleCopyChecklist = async () => {
    if (!exportResult) return;
    try {
      const text = buildPreflightChecklistText(exportResult, resolutions, { language, maskContent });
      await navigator.clipboard.writeText(text);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
    clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopyStatus("idle"), 2500);
  };

  const handleExportXlsx = async () => {
    if (!exportResult) return;
    setExportError(null);
    try {
      const bytes = await buildPreflightReportXlsx(exportResult, resolutions, { language, maskContent });
      const base = (mainFileRef.current?.name ?? "pre-send-check").replace(/\.[^.]+$/u, "");
      triggerDownload(`${base}-pre-send-check.xlsx`, bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    } catch {
      setExportError(tf("errors.exportFailed", "Could not save the Excel report."));
    }
  };

  const selectedPatchCount = effectiveFindings.filter(
    (finding) => finding.patch?.autoPatchable && patchSelections[finding.id]?.selected === true,
  ).length;

  const retentionTargets = result && mainFile && (result.document.actualFormat === "hwp" || result.document.actualFormat === "hwpx")
    ? [{
        label: tf("retention.openHwpEditor", "Open in Hangul editor"),
        entryPath: "/tools/hwp-editor",
        receiverId: "hwp-editor" as const,
      }]
    : undefined;

  const savePreset = () => {
    const options: Record<string, ToolPresetOptionValue> = {};
    for (const [key, value] of Object.entries(rulePreset)) {
      if (typeof value === "boolean" || typeof value === "number") options[key] = value;
    }
    const saved = workDeskStore.savePreset({
      toolId: "pre-send-check",
      name: tf("preset.name", "Pre-send check rules"),
      options,
    });
    setPresetSaved(saved !== null);
  };

  const isRunning = operation.status === "running" || operation.status === "waiting";
  const handoffReason = hwpHandoff.reason ?? compareHandoff.reason;
  const shareRuleUrl = typeof window !== "undefined" ? buildPreSendPresetUrl(window.location.href, rulePreset) : undefined;

  return (
    <UtilityPage toolId="pre-send-check" adState="ready">
      <PageHeader
        eyebrow={tf("page.eyebrow", "Pre-send check")}
        title={tf("page.title", "Check a document before sending")}
        description={tf("page.description", "Find leftover names, dates, hidden text, comments and file properties before you send. Files stay in this browser tab.")}
        intro={<ToolIntro toolId="pre-send-check" guideSlug="pre-send-check" />}
      />
      <RoutineStepperBar />

      <PreSendUploadSection
        mainFile={mainFile}
        mainDocument={mainDoc}
        predecessorFile={predecessorFile}
        predecessorDocument={predecessorDoc}
        orderPossiblyReversed={Boolean(result?.comparison?.orderPossiblyReversed)}
        passwordPrompt={passwordPrompt}
        busy={busy || applyingPatch}
        onSelectMain={handleSelectMain}
        onSelectPredecessor={handleSelectPredecessor}
        onRemoveMain={handleRemoveMain}
        onRemovePredecessor={handleRemovePredecessor}
        onSwapOrder={handleSwapOrder}
        onLoadSample={() => void handleLoadSample()}
        onSubmitPassword={handleSubmitPassword}
        onCancelPassword={handleCancelPassword}
      />

      <PreSendCriteriaBar
        language={language}
        profile={workDesk.profile}
        referenceDate={referenceDate}
        onReferenceDateChange={setReferenceDate}
        useProfile={useProfile}
        onUseProfileChange={setUseProfile}
        oldValues={oldValueEntries}
        onAddOldValue={handleAddOldValue}
        onRemoveOldValue={handleRemoveOldValue}
        rulePreset={rulePreset}
        onRulePresetChange={setRulePreset}
        presetQuery={presetQuery}
      />

      {handoffReceiver.notReceived && (
        <UtilityNotice kind="warning" className="mb-4">
          <p>{tf("handoff.notReceived", "The handed-off file could not be received. Add it manually.")}</p>
        </UtilityNotice>
      )}

      {(operation.status !== "idle" && operation.logs.length > 0) && (
        <div className="mb-4">
          <OperationProgress
            status={operation.status}
            progress={operation.progress}
            message={operation.message}
            logs={operation.logs}
            activeLogId={operation.activeLogId}
            activeStageKey={operation.activeStageKey}
            accent="blue"
            quietSuccess
          />
          {isRunning && (
            <div className="mt-2 flex justify-end">
              <Button variant="outline" size="sm" onClick={handleCancelOperation}>
                {tf("progress.cancel", "Cancel")}
              </Button>
            </div>
          )}
        </div>
      )}

      {error && (
        <UtilityNotice kind="error" title={error.title} role="alert" announce="assertive" className="mb-4">
          <p>{error.message}</p>
        </UtilityNotice>
      )}

      {handoffReason && (
        <UtilityNotice kind="error" role="alert" className="mb-4">
          <p>{tf("handoff.failed", "Could not pass the file to the next tool.")}</p>
        </UtilityNotice>
      )}

      {result && exportResult && liveGate && (
        <>
          <PreSendGateBanner language={language} result={exportResult} gate={liveGate} />

          {result.comparison && (
            <Card as="section" className="mb-4 gap-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">{pickLocalized(result.comparison.summaryText, language)}</p>
                {result.comparison.orderPossiblyReversed === true && (
                  <Button variant="outline" size="sm" onClick={handleSwapOrder}>
                    <GitCompareArrows size={15} />
                    {tf("comparison.swap", "Swap documents")}
                  </Button>
                )}
              </div>
            </Card>
          )}

          {result.document.patchable ? (
            <Card as="section" className="mb-4 flex flex-wrap items-center gap-2 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => setDrawerOpen(true)} disabled={busy || applyingPatch}>
                  <Wrench size={15} />
                  {tf("toolbar.patchButton", "Patch selected items ({{count}})", { count: selectedPatchCount })}
                </Button>
                {mainFile && predecessorFile && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => compareHandoff.send({
                      receiverId: "document-compare",
                      entryPath: "/tools/document-compare",
                      files: [predecessorFile, mainFile],
                      roles: ["before", "after"],
                      origin: "user-input",
                      source: "pre-send-check",
                    })}
                  >
                    <GitCompareArrows size={15} />
                    {tf("notPatchable.compareOriginal", "Compare with original")}
                  </Button>
                )}
                <label className="inline-flex items-center gap-2 text-sm font-semibold">
                  <Switch
                    checked={maskContent}
                    onCheckedChange={(checked) => setMaskContent(checked)}
                    aria-label={tf("toolbar.maskContent", "Mask content")}
                    nativeButton
                    render={<button type="button" />}
                  />
                  {tf("toolbar.maskContent", "Mask content")}
                </label>
                <Button variant="outline" size="sm" onClick={() => void handleCopyChecklist()}>
                  <Copy size={15} />
                  {tf("toolbar.copyChecklist", "Copy checklist")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void handleExportXlsx()}>
                  <FileSpreadsheet size={15} />
                  {tf("toolbar.exportXlsx", "Save as Excel")}
                </Button>
                {copyStatus !== "idle" && (
                  <span role="status" className="text-sm text-muted-foreground">
                    {copyStatus === "copied"
                      ? tf("toolbar.copied", "Checklist copied.")
                      : tf("toolbar.copyFailed", "Could not copy the checklist.")}
                  </span>
                )}
              </div>
            </Card>
          ) : (
            <Card as="section" className="mb-4 gap-3 p-4">
              <div>
                <h2 className="font-heading text-base font-medium">
                  {tf("notPatchable.title", "This format cannot be patched automatically")}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {tf("notPatchable.description", "HWP and DOC files are inspected only. Edit them in their editor, then add the file again to check.")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {mainFile && result.document.actualFormat === "hwp" && (
                  <Button
                    size="sm"
                    onClick={() => hwpHandoff.send({
                      receiverId: "hwp-editor",
                      entryPath: "/tools/hwp-editor",
                      files: [mainFile],
                      origin: "user-input",
                      source: "pre-send-check",
                    })}
                  >
                    {tf("notPatchable.openHwp", "Open in Hangul editor")}
                  </Button>
                )}
                {mainFile && result.document.actualFormat === "doc" && (
                  <Button size="sm" onClick={openDocumentInOfficeEditor}>
                    {tf("notPatchable.openOffice", "Open in Office editor")}
                  </Button>
                )}
                {mainFile && predecessorFile && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => compareHandoff.send({
                      receiverId: "document-compare",
                      entryPath: "/tools/document-compare",
                      files: [predecessorFile, mainFile],
                      roles: ["before", "after"],
                      origin: "user-input",
                      source: "pre-send-check",
                    })}
                  >
                    {tf("notPatchable.compareOriginal", "Compare with original")}
                  </Button>
                )}
                <label className="inline-flex items-center gap-2 text-sm font-semibold">
                  <Switch
                    checked={maskContent}
                    onCheckedChange={(checked) => setMaskContent(checked)}
                    aria-label={tf("toolbar.maskContent", "Mask content")}
                    nativeButton
                    render={<button type="button" />}
                  />
                  {tf("toolbar.maskContent", "Mask content")}
                </label>
                <Button variant="outline" size="sm" onClick={() => void handleCopyChecklist()}>
                  <Copy size={15} />
                  {tf("toolbar.copyChecklist", "Copy checklist")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void handleExportXlsx()}>
                  <FileSpreadsheet size={15} />
                  {tf("toolbar.exportXlsx", "Save as Excel")}
                </Button>
                {copyStatus !== "idle" && (
                  <span role="status" className="text-sm text-muted-foreground">
                    {copyStatus === "copied"
                      ? tf("toolbar.copied", "Checklist copied.")
                      : tf("toolbar.copyFailed", "Could not copy the checklist.")}
                  </span>
                )}
              </div>
              {result.document.actualFormat === "doc" && (
                <p className="text-xs text-muted-foreground">
                  {tf("notPatchable.officeHint", "Fonts and layout may look slightly different.")}
                </p>
              )}
            </Card>
          )}

          {exportError && (
            <UtilityNotice kind="error" density="compact" className="mb-4">
              <p>{exportError}</p>
            </UtilityNotice>
          )}

          {patchNotice && (
            <UtilityNotice kind="success" className="mb-4" role="status">
              <p>{tf("patch.recheckLayoutHint", "Open the file once in Hangul or Word and check the page layout.")}</p>
              {patchSkippedMessages.length > 0 && (
                <div className="mt-2">
                  <p className="font-semibold text-foreground">
                    {tf("patch.skippedSummary", "Some selected patches were skipped:")}
                  </p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {patchSkippedMessages.map((message, index) => (
                      <li key={`${index}-${message}`}>{message}</li>
                    ))}
                  </ul>
                </div>
              )}
            </UtilityNotice>
          )}

          <div className="mb-4">
            <SegmentedControl
              value={viewMode}
              options={[
                { value: "findings", label: tf("view.findings", "Findings") },
                { value: "inventory", label: tf("view.inventory", "Found values") },
              ]}
              onChange={setViewMode}
              label={tf("view.label", "Choose result view")}
            />
          </div>

          {viewMode === "findings" ? (
            <PreSendFindingList
              language={language}
              document={result.document}
              findings={effectiveFindings}
              resolutions={resolutions}
              patchSelections={patchSelections}
              profileName={useProfile ? workDesk.profile.name : undefined}
              onResolutionChange={handleResolutionChange}
              onPatchSelectionChange={(findingId, selection) => {
                setPatchSelections((current) => ({ ...current, [findingId]: selection }));
              }}
              onIgnoreGroup={handleIgnoreGroup}
            />
          ) : (
            <PreSendInventoryPanel language={language} document={result.document} inventory={result.inventory} />
          )}

          <div className="mt-4">
            <PostActionRetentionBar
              toolId="pre-send-check"
              completedKey={`${result.document.sha256}:${patchedFile ? "patched" : "original"}`}
              statsDelta={{
                preflightChecks: 1,
                issuesCaught: effectiveFindings.filter((finding) => finding.severity === "critical" || finding.severity === "warning").length,
                ...(lastMetadataScrubbed > 0 ? { metadataScrubbed: lastMetadataScrubbed } : {}),
              }}
              outputFiles={patchedFile ? [patchedFile] : mainFile ? [mainFile] : undefined}
              nextTargets={retentionTargets}
              onSavePreset={savePreset}
              presetSaved={presetSaved}
              shareRuleUrl={shareRuleUrl}
              icsReminder={{ toolPath: "/tools/pre-send-check", defaultFrequency: "monthly" }}
            />
          </div>

          {result.document.patchable && (
            <PreSendPatchDrawer
              open={drawerOpen}
              onOpenChange={setDrawerOpen}
              language={language}
              document={result.document}
              findings={effectiveFindings}
              patchSelections={patchSelections}
              applying={applyingPatch}
              error={patchError}
              profileName={useProfile ? workDesk.profile.name : undefined}
              scrubMetadataDefault={rulePreset.scrubMetadataDefault}
              scrubPreviewDefault={rulePreset.scrubPreviewDefault}
              onOpenOfficeEditor={openDocumentInOfficeEditor}
              onApplyPatch={applyPatch}
            />
          )}
        </>
      )}

      <ToolGuideWrapper slug="pre-send-check" />
    </UtilityPage>
  );
}
