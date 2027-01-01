import { ToolIntro } from "../../components/ToolIntro";
import { FileInput } from "../../components/FileDropProvider";
import {
  ArrowDownAZ,
  ArrowDownZA,
  CheckCheck,
  Copy,
  Download,
  Eraser,
  FileSearch2,
  FileUp,
  LetterText,
  ListOrdered,
  Replace,
  ScanText,
  Undo2,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { useMemoryHandoff } from "../../components/AppShell";
import { acceptsFile } from "../../app/fileAccepts";
import { selectHandoffFiles } from "../../app/memoryHandoff";
import { useHandoffReceiver, useTextHandoffReceiver } from "../../app/useHandoffReceiver";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { PageHeader, PrimaryButton, SegmentedControl, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import {
  pairedEditorClassName,
  UtilityField,
  UtilityInput,
  UtilityNotice,
  UtilityPage,
  UtilitySectionCard,
  UtilitySelect,
  UtilityTextarea,
} from "../../components/UtilitySurface";

import { TextMergerPanel } from "../text-merger/TextMergerPanel";
import { CLEAN_FILE_ACCEPT, decodeTextBuffer, hasAllowedExtension } from "./textDecode.ts";
import { applyAllFindings, applyFinding, inspectText, type Finding } from "./textInspection.ts";
import { computeTextMetrics, goalProgress, type ByteMode } from "./textMetrics.ts";
import {
  applyLineAffix,
  findReplaceMatches,
  isValidRegex,
  LINE_TEXT_ACTIONS,
  QUICK_TEXT_ACTIONS,
  replaceText,
  transformText,
  type FindReplaceOptions,
  type NumberingFormat,
  type TextAction,
} from "./textTransforms.ts";

type TextToolTab = "clean" | "merge";
type LastRequest =
  | { type: "transform"; action: TextAction }
  | { type: "replace"; options: FindReplaceOptions }
  | null;

const HISTORY_LIMIT = 30;
const GOAL_PRESETS = [500, 700, 1000] as const;

export interface IncomingTextToken { id: number; text: string }
export interface IncomingFileToken { id: number; file: File }
export interface IncomingMergeToken { id: number; files: File[] }

export function TextToolsPage({ incomingText: initialIncomingText, incomingFile: initialIncomingFile, incomingMergeFiles: initialIncomingMergeFiles }: {
  incomingText?: IncomingTextToken;
  incomingFile?: IncomingFileToken;
  incomingMergeFiles?: IncomingMergeToken;
} = {}) {
  const { t } = useTranslation("features");
  const [parameters, setParameters] = useSearchParams();
  const tab: TextToolTab = parameters.get("tab") === "merge" ? "merge" : "clean";
  const [incomingText, setIncomingText] = useState<IncomingTextToken | undefined>(initialIncomingText);
  const [incomingFile, setIncomingFile] = useState<IncomingFileToken | undefined>(initialIncomingFile);
  const [incomingMergeFiles, setIncomingMergeFiles] = useState<IncomingMergeToken | undefined>(initialIncomingMergeFiles);
  const [handoffReset, setHandoffReset] = useState(0);
  const handoffEpoch = useRef(0);
  const incomingSequence = useRef(0);

  const selectTab = (next: TextToolTab) => setParameters(next === "merge" ? { tab: "merge" } : {}, { replace: true });

  useHandoffReceiver("text-tools", {
    kind: "inspection",
    invalidate: () => {
      handoffEpoch.current++;
      setIncomingText(undefined);
      setIncomingFile(undefined);
      setHandoffReset((value) => value + 1);
    },
    receive: async (entry, context) => {
      const epoch = ++handoffEpoch.current;
      const file = entry.files[0];
      if (entry.files.length !== 1 || !acceptsFile("text-tools", file)) {
        return { status: "rejected", accepted: [], rejected: entry.files.map((item) => ({ file: item, reasonCode: "inspection" })) };
      }
      try {
        decodeTextBuffer(await file.arrayBuffer());
      } catch {
        if (context.signal.aborted || epoch !== handoffEpoch.current) return { status: "cancelled", accepted: [], rejected: [] };
        return { status: "rejected", accepted: [], rejected: [{ file, reasonCode: "read" }] };
      }
      if (context.signal.aborted || epoch !== handoffEpoch.current) return { status: "cancelled", accepted: [], rejected: [] };
      selectTab("clean");
      setIncomingText(undefined);
      setIncomingFile({ id: ++incomingSequence.current, file });
      return { status: "accepted", accepted: [file], rejected: [] };
    },
  });

  useTextHandoffReceiver("text-tools-text", {
    kind: "selection",
    receiveText: (text) => {
      selectTab("clean");
      setIncomingFile(undefined);
      setIncomingText({ id: ++incomingSequence.current, text });
      return true;
    },
  });

  useHandoffReceiver("text-merger", {
    kind: "selection",
    receive: (entry) => {
      const selected = selectHandoffFiles("text-merger", entry.files);
      if (selected.accepted.length) {
        selectTab("merge");
        setIncomingMergeFiles({ id: ++incomingSequence.current, files: selected.accepted });
      }
      return selected;
    },
  });

  return (
    <UtilityPage toolId="text-tools">
      <PageHeader
        intro={<ToolIntro toolId="text-tools" guideSlug="textTools" />}
        eyebrow="TEXT TOOLS"
        title={t("textTools.title")}
        description={t("textTools.description")}
      ><PrivacyBanner compact /></PageHeader>
      <div className="mb-[15px]">
        <SegmentedControl<TextToolTab>
          label={t("textTools.tabs.label")}
          value={tab}
          options={[
            { value: "clean", label: t("textTools.tabs.clean") },
            { value: "merge", label: t("textTools.tabs.merge") },
          ]}
          onChange={(next) => selectTab(next as TextToolTab)}
        />
      </div>
      <div hidden={tab !== "clean"}><TextCleanupPanel active={tab === "clean"} incomingText={incomingText} incomingFile={incomingFile} resetSignal={handoffReset} /></div>
      <div hidden={tab !== "merge"}><TextMergerPanel active={tab === "merge"} incomingMergeFiles={incomingMergeFiles} /></div>
      <ToolGuideWrapper slug="textTools" />
    </UtilityPage>
  );
}

function TextCleanupPanel({ active, incomingText, incomingFile, resetSignal }: {
  active: boolean;
  incomingText?: IncomingTextToken;
  incomingFile?: IncomingFileToken;
  resetSignal?: number;
}) {
  const { t, i18n } = useTranslation(["features", "common"]);
  const sender = useMemoryHandoff();
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [findings, setFindings] = useState<Finding[]>([]);
  const [ruleCount, setRuleCount] = useState(0);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [completedKey, setCompletedKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [initializationError, setInitializationError] = useState<unknown>();
  const [byteMode, setByteMode] = useState<ByteMode>("utf8");
  const [goal, setGoal] = useState<number | null>(null);
  const [customGoal, setCustomGoal] = useState("");
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const [numbering, setNumbering] = useState(false);
  const [numberingFormat, setNumberingFormat] = useState<NumberingFormat>("1.");
  const [find, setFind] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [replaceError, setReplaceError] = useState("");
  const [historyCount, setHistoryCount] = useState(0);

  const workerRef = useRef<Worker | undefined>(undefined);
  const historyRef = useRef<string[]>([]);
  const redoRef = useRef<string[]>([]);
  const editKindRef = useRef<"type" | "action">("action");
  const lastRequestRef = useRef<LastRequest>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastIncomingTextId = useRef(0);
  const lastIncomingFileId = useRef(0);
  const lastResetSignal = useRef(resetSignal ?? 0);

  useEffect(() => () => workerRef.current?.terminate(), []);

  const pushHistory = (previous: string) => {
    historyRef.current = [...historyRef.current, previous].slice(-HISTORY_LIMIT);
    setHistoryCount(historyRef.current.length);
  };

  const commitInput = (next: string) => {
    if (next !== input) {
      pushHistory(input);
      redoRef.current = [];
    }
    setInput(next);
    editKindRef.current = "action";
    setFindings([]);
    setRuleCount(0);
    setError("");
  };

  const handleInputChange = (next: string) => {
    editKindRef.current = "type";
    redoRef.current = [];
    setInput(next);
    setFindings([]);
    setRuleCount(0);
  };

  const undo = () => {
    const stack = historyRef.current;
    if (!stack.length) { setFeedback(t("features:textTools.undoUnavailable")); return; }
    const previous = stack[stack.length - 1] ?? "";
    historyRef.current = stack.slice(0, -1);
    redoRef.current = [...redoRef.current, input].slice(-HISTORY_LIMIT);
    setHistoryCount(historyRef.current.length);
    setInput(previous);
    editKindRef.current = "action";
    setFindings([]);
    setRuleCount(0);
    setFeedback(t("features:textTools.undone"));
  };

  const redo = () => {
    const stack = redoRef.current;
    if (!stack.length) return;
    const next = stack[stack.length - 1] ?? "";
    redoRef.current = stack.slice(0, -1);
    pushHistory(input);
    setInput(next);
    editKindRef.current = "action";
    setFindings([]);
    setRuleCount(0);
    setFeedback("");
  };

  const loadFile = async (file: File) => {
    if (!hasAllowedExtension(file.name, CLEAN_FILE_ACCEPT)) {
      setFeedback(t("features:textTools.fileRejected"));
      return;
    }
    try {
      const text = decodeTextBuffer(await file.arrayBuffer());
      commitInput(text);
      setFeedback(t("features:textTools.fileOpened", { name: file.name }));
    } catch {
      setFeedback(t("features:textTools.fileReadFailed"));
    }
  };

  useEffect(() => {
    if (!incomingText || incomingText.id === lastIncomingTextId.current) return;
    lastIncomingTextId.current = incomingText.id;
    commitInput(incomingText.text);
  }, [incomingText]);
  useEffect(() => {
    if (!incomingFile || incomingFile.id === lastIncomingFileId.current) return;
    lastIncomingFileId.current = incomingFile.id;
    void loadFile(incomingFile.file);
  }, [incomingFile]);
  useEffect(() => {
    if (resetSignal === undefined || resetSignal === lastResetSignal.current) return;
    lastResetSignal.current = resetSignal;
    workerRef.current?.terminate();
    workerRef.current = undefined;
    historyRef.current = [];
    redoRef.current = [];
    setHistoryCount(0);
    setInput("");
    setOutput("");
    setFindings([]);
    setRuleCount(0);
    setError("");
    setFeedback("");
    setBusy(false);
    editKindRef.current = "action";
  }, [resetSignal]);

  const run = (message: object, request?: LastRequest) => {
    setError("");
    if (request !== undefined) lastRequestRef.current = request;
    workerRef.current?.terminate();
    let worker: Worker;
    try {
      worker = new Worker(new URL("./text-tools.worker.ts", import.meta.url), { type: "module" });
    } catch (reason) {
      setBusy(false);
      setInitializationError(reason);
      return;
    }
    workerRef.current = worker;
    setBusy(true);
    worker.onmessage = (event) => {
      if (event.data.type === "result") setOutput(event.data.text);
      if (event.data.type === "inspection") { setFindings(event.data.findings); setRuleCount(event.data.ruleCount); }
      if (event.data.type === "error") setError(t("common:recovery.operationFailed"));
      setBusy(false);
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = undefined;
    };
    worker.onerror = worker.onmessageerror = () => { setError(t("common:recovery.operationFailed")); setBusy(false); worker.terminate(); if (workerRef.current === worker) workerRef.current = undefined; };
    try { worker.postMessage({ ...message, language: i18n.language }); } catch (reason) {
      worker.terminate(); workerRef.current = undefined; setBusy(false); setInitializationError(reason);
    }
  };

  const onTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "enter" && !event.shiftKey) {
      event.preventDefault();
      const request = lastRequestRef.current;
      if (request?.type === "replace") { applyReplace(); return; }
      run({ type: "transform", text: input, action: request?.type === "transform" ? request.action : "trim-lines" }, request ?? { type: "transform", action: "trim-lines" });
      return;
    }
    if (editKindRef.current !== "action") return;
    if (key === "z" && !event.shiftKey && historyRef.current.length > 0) {
      event.preventDefault();
      undo();
      return;
    }
    if (((key === "z" && event.shiftKey) || (key === "y" && !event.shiftKey)) && redoRef.current.length > 0) {
      event.preventDefault();
      redo();
    }
  };

  const metrics = useMemo(() => computeTextMetrics(input, byteMode), [input, byteMode]);
  const progress = goalProgress(metrics.charsWithSpaces, goal);

  const applyToInput = () => {
    if (!output) return;
    commitInput(output);
    setOutput("");
    setFeedback(t("features:textTools.appliedToInput"));
  };

  const sendToCompare = () => {
    const text = output || input;
    if (!text) return;
    sender.send({
      receiverId: "text-compare-text",
      entryPath: "/tools/text-compare",
      files: [],
      text,
      origin: output ? "generated" : "user-input",
      source: "text-tools",
    });
  };

  const clearAll = () => {
    commitInput("");
    setOutput("");
    setFeedback("");
    setCompletedKey(0);
  };

  const copyOutput = async () => {
    try {
      await navigator.clipboard.writeText(output);
      setFeedback(t("features:textTools.copied"));
      setCompletedKey((key) => key + 1);
    } catch {
      setFeedback(t("features:textTools.copyFailed"));
    }
  };

  const downloadOutput = () => {
    const url = URL.createObjectURL(new Blob([output], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = t("features:textTools.downloadName");
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    setCompletedKey((key) => key + 1);
  };

  const applyCorrection = (finding: Finding) => {
    const corrected = applyFinding(input, finding);
    commitInput(corrected);
    setOutput(corrected);
    const next = inspectText(corrected, i18n.language);
    setFindings(next.findings);
    setRuleCount(next.ruleCount);
    setFeedback(t("features:textTools.correctionApplied", { count: 1 }));
  };

  const applyAllCorrections = () => {
    if (!findings.length) return;
    const corrected = applyAllFindings(input, findings);
    const count = findings.length;
    commitInput(corrected);
    setOutput(corrected);
    const next = inspectText(corrected, i18n.language);
    setFindings(next.findings);
    setRuleCount(next.ruleCount);
    setFeedback(t("features:textTools.correctionApplied", { count }));
  };

  const applyAffix = () => {
    const next = applyLineAffix(input, { prefix, suffix, numbering, numberingFormat });
    commitInput(next);
    setOutput(next);
    setFeedback(t("features:textTools.affix.applied"));
  };

  const applyReplace = () => {
    const options: FindReplaceOptions = { find, replacement, caseSensitive, useRegex };
    if (useRegex && !isValidRegex(find)) {
      setReplaceError(t("features:textTools.replace.invalidRegex"));
      return;
    }
    setReplaceError("");
    const count = findReplaceMatches(input, options);
    if (!count) { setFeedback(t("features:textTools.replace.noMatch")); return; }
    const next = replaceText(input, options);
    commitInput(next);
    setOutput(next);
    lastRequestRef.current = { type: "replace", options };
    setFeedback(t("features:textTools.replace.replaced", { count }));
  };

  if (initializationError !== undefined) throw initializationError;

  return (
    <>
      {error && <UtilityNotice kind="error" role="alert">{error}</UtilityNotice>}

      <div className="grid grid-cols-2 items-stretch gap-[15px] max-[620px]:grid-cols-1" data-testid="text-tools-editors">
        <UtilitySectionCard title={t("features:textTools.original")} description={t("features:textTools.originalDescription")} className="flex min-w-0 flex-col p-2 [&_.ui-section-heading]:mb-1 [&_.ui-section-heading>div]:flex [&_.ui-section-heading>div]:flex-wrap [&_.ui-section-heading>div]:items-baseline [&_.ui-section-heading>div]:gap-2 [&_.ui-section-heading_p]:mt-0"><UtilityTextarea data-testid="text-tools-input" className={pairedEditorClassName} aria-label={t("features:textTools.original")} value={input} onChange={(event) => handleInputChange(event.target.value)} onKeyDown={onTextareaKeyDown} placeholder={t("features:textTools.inputPlaceholder")} /><div className="mt-[11px] flex min-h-[40px] flex-wrap items-center gap-2">{active && <><FileInput disabled={busy} tabIndex={-1} aria-label={t("features:textTools.openFile")} ref={fileInputRef} className="sr-only" type="file" accept={CLEAN_FILE_ACCEPT} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void loadFile(file);
        }} /><Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={() => fileInputRef.current?.click()}><FileUp size={16} /> {t("features:textTools.openFile")}</Button></>}<Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!historyCount} onClick={undo}><Undo2 size={16} /> {t("features:textTools.undo")}</Button></div></UtilitySectionCard>
        <UtilitySectionCard title={t("features:textTools.result")} description={t("common:format.characters", { count: output.length })} className="flex min-w-0 flex-col p-2 [&_.ui-section-heading]:mb-1 [&_.ui-section-heading>div]:flex [&_.ui-section-heading>div]:flex-wrap [&_.ui-section-heading>div]:items-baseline [&_.ui-section-heading>div]:gap-2 [&_.ui-section-heading_p]:mt-0"><UtilityTextarea data-testid="text-tools-output" className={pairedEditorClassName} aria-label={t("features:textTools.result")} value={output} onChange={(event) => setOutput(event.target.value)} placeholder={t("features:textTools.resultPlaceholder")} /><div className="mt-[11px] flex min-h-[40px] flex-wrap items-center gap-2"><Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!output} onClick={() => void copyOutput()}><Copy size={16} /> {t("common:actions.copy")}</Button><Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!output} onClick={downloadOutput}><Download size={16} /> {t("features:textTools.downloadResult")}</Button><Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={clearAll}><Eraser size={16} /> {t("features:textTools.clear")}</Button></div></UtilitySectionCard>
      </div>
      <p className="mb-2 min-h-[20px] text-[13px] font-bold leading-5 text-green-700 dark:text-green-300" role="status" aria-live="polite">{feedback}</p>

      <UtilitySectionCard title={t("features:textTools.metrics.title")} data-testid="text-metrics-bar">
        <div className="grid grid-cols-6 gap-2 max-[900px]:grid-cols-3 max-[620px]:grid-cols-2">
          <Metric label={t("features:textTools.metrics.charsWithSpaces")} value={metrics.charsWithSpaces} />
          <Metric label={t("features:textTools.metrics.charsWithoutSpaces")} value={metrics.charsWithoutSpaces} />
          <Metric label={t("features:textTools.metrics.bytes")} value={metrics.bytes} />
          <Metric label={t("features:textTools.metrics.words")} value={metrics.words} />
          <Metric label={t("features:textTools.metrics.lines")} value={metrics.lines} />
          <Metric label={t("features:textTools.metrics.sheets")} value={t("features:textTools.metrics.sheetsValue", { count: metrics.manuscriptSheets })} />
        </div>
        <div className="mt-[15px] grid gap-2.5 max-[620px]:grid-cols-1">
          <SegmentedControl<ByteMode>
            label={t("features:textTools.metrics.byteModeLabel")}
            value={byteMode}
            options={[
              { value: "utf8", label: t("features:textTools.metrics.byteUtf8") },
              { value: "euckr", label: t("features:textTools.metrics.byteEuckr") },
            ]}
            onChange={setByteMode}
          />
          <p className="text-[13px] leading-relaxed text-muted-foreground">{t(byteMode === "utf8" ? "features:textTools.metrics.byteNoteUtf8" : "features:textTools.metrics.byteNoteEuckr")}</p>
        </div>
        <div className="mt-[15px] rounded-2xl border border-border bg-background p-3" data-testid="text-goal-panel">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-bold text-muted-foreground">{t("features:textTools.goal.title")}</span>
            {GOAL_PRESETS.map((preset) => <Button key={preset} variant={goal === preset ? "default" : "secondary"} size="lg" className="min-h-[40px] rounded-xl font-bold" type="button" aria-pressed={goal === preset} onClick={() => { setGoal(preset); setCustomGoal(String(preset)); }}>{preset}</Button>)}
            <UtilityInput aria-label={t("features:textTools.goal.custom")} className="h-[40px] w-24" type="number" min={1} value={customGoal} placeholder={t("features:textTools.goal.custom")} onChange={(event) => {
              setCustomGoal(event.target.value);
              const parsed = Number(event.target.value);
              setGoal(Number.isFinite(parsed) && parsed > 0 ? parsed : null);
            }} />
            <Button variant="ghost" size="lg" className="min-h-[40px] rounded-xl font-bold" type="button" onClick={() => { setGoal(null); setCustomGoal(""); }}>{t("features:textTools.goal.clear")}</Button>
          </div>
          {goal && <div className="mt-3" aria-live="polite">
            <div className="mb-1.5 flex flex-wrap justify-between gap-2 text-[13px] font-bold">
              <span>{t("features:textTools.goal.progress", { current: metrics.charsWithSpaces, goal, percent: progress.percent })}</span>
              <span className={progress.exceeded ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}>{progress.exceeded ? t("features:textTools.goal.exceeded", { count: metrics.charsWithSpaces - goal }) : t("features:textTools.goal.remaining", { count: progress.remaining })}</span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={t("features:textTools.goal.ariaLabel")} aria-valuemin={0} aria-valuemax={goal} aria-valuenow={metrics.charsWithSpaces}>
              <div className={`h-full rounded-full transition-[width] ${progress.exceeded ? "bg-amber-500" : "bg-primary"}`} style={{ width: `${progress.percent}%` }} />
            </div>
          </div>}
        </div>
      </UtilitySectionCard>
      {completedKey > 0 && <PostActionRetentionBar toolId="text-tools" completedKey={completedKey} className="mb-[15px] rounded-xl border border-border" />}

      <UtilitySectionCard title={t("features:textTools.actionsTitle")} description={t("features:textTools.actionsDescription")}>
        <div className="grid grid-cols-4 gap-2 max-[620px]:grid-cols-2" data-testid="text-actions">{QUICK_TEXT_ACTIONS.map((action) => <Button variant="secondary" className="h-auto min-h-[58px] justify-start whitespace-normal rounded-xl p-2.5 text-left font-bold text-primary hover:-translate-y-px" type="button" key={action} disabled={!input || busy} onClick={() => { const request: LastRequest = { type: "transform", action }; run({ type: "transform", text: input, action }, request); }}><LetterText size={17} /><span>{t(`features:textTools.actions.${action}` as never)}</span></Button>)}</div>
        <div className="mt-2 grid grid-cols-3 gap-2 max-[620px]:grid-cols-1" data-testid="text-line-actions">{LINE_TEXT_ACTIONS.map((action) => <Button variant="secondary" className="min-h-[46px] justify-start whitespace-normal rounded-xl p-2.5 text-left font-bold text-primary hover:-translate-y-px" type="button" key={action} disabled={!input || busy} onClick={() => { const request: LastRequest = { type: "transform", action }; run({ type: "transform", text: input, action }, request); }}>{action === "sort-asc" ? <ArrowDownAZ size={17} /> : action === "sort-desc" ? <ArrowDownZA size={17} /> : <ListOrdered size={17} />}<span>{t(`features:textTools.actions.${action}` as never)}</span></Button>)}</div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!output} data-testid="text-tools-apply-to-input" onClick={applyToInput}><CheckCheck size={16} /> {t("features:textTools.applyToInput")}</Button>
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!input && !output} data-testid="text-tools-send-compare" onClick={sendToCompare}><FileSearch2 size={16} /> {t("features:textTools.sendToCompare")}</Button>
        </div>
        <p className="mt-3 text-[13px] font-medium leading-relaxed text-muted-foreground">{t("features:textTools.caseHelp")} {t("features:textTools.shortcutHint")}</p>
      </UtilitySectionCard>

      <UtilitySectionCard title={t("features:textTools.affix.title")} description={t("features:textTools.affix.description")}>
        <div className="grid grid-cols-2 gap-2.5 max-[620px]:grid-cols-1">
          <UtilityField><span>{t("features:textTools.affix.prefix")}</span><UtilityInput value={prefix} onChange={(event) => setPrefix(event.target.value)} /></UtilityField>
          <UtilityField><span>{t("features:textTools.affix.suffix")}</span><UtilityInput value={suffix} onChange={(event) => setSuffix(event.target.value)} /></UtilityField>
          <UtilityField><span>{t("features:textTools.affix.numberingFormat")}</span><UtilitySelect value={numberingFormat} onChange={(event) => setNumberingFormat(event.target.value as NumberingFormat)}><option value="1.">1.</option><option value="01.">01.</option></UtilitySelect></UtilityField>
        </div>
        <div className="mt-2.5 overflow-hidden rounded-xl border border-border bg-background">
          <ToggleRow label={t("features:textTools.affix.numbering")} checked={numbering} onChange={setNumbering} />
        </div>
        <div className="mt-3"><Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!input} onClick={applyAffix}><ListOrdered size={16} /> {t("features:textTools.affix.apply")}</Button></div>
      </UtilitySectionCard>

      <UtilitySectionCard title={t("features:textTools.replace.title")} description={t("features:textTools.replace.description")}>
        <div className="grid grid-cols-2 gap-2.5 max-[620px]:grid-cols-1">
          <UtilityField><span>{t("features:textTools.replace.find")}</span><UtilityInput value={find} onChange={(event) => { setFind(event.target.value); setReplaceError(""); }} /></UtilityField>
          <UtilityField><span>{t("features:textTools.replace.replacement")}</span><UtilityInput value={replacement} onChange={(event) => setReplacement(event.target.value)} /></UtilityField>
        </div>
        <div className="mt-2.5 overflow-hidden rounded-xl border border-border bg-background">
          <ToggleRow label={t("features:textTools.replace.caseSensitive")} checked={caseSensitive} onChange={setCaseSensitive} />
          <ToggleRow label={t("features:textTools.replace.useRegex")} checked={useRegex} onChange={setUseRegex} />
        </div>
        {replaceError && <p className="mt-2 text-[13px] font-bold text-destructive" role="alert">{replaceError}</p>}
        <div className="mt-3"><Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!input || !find} onClick={applyReplace}><Replace size={16} /> {t("features:textTools.replace.replaceAll")}</Button></div>
      </UtilitySectionCard>

      <UtilitySectionCard title={t("features:textTools.koreanTitle")} description={t("features:textTools.koreanDescription")}>
        <div className="flex flex-wrap items-center gap-2">
          <PrimaryButton accent="blue" disabled={!input} loading={busy} onClick={() => run({ type: "inspect", text: input })}><ScanText size={18} /> {t("features:textTools.inspect")}</PrimaryButton>
          {findings.length > 0 && <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={applyAllCorrections}><CheckCheck size={16} /> {t("features:textTools.applyAll")}</Button>}
        </div>
        {ruleCount > 0 && <p className="mt-3.5 flex items-center gap-2 text-sm font-bold text-green-700 dark:text-green-300" data-testid="text-inspection-summary"><CheckCheck size={16} /> {t("features:textTools.summary", { rules: ruleCount, findings: findings.length })}</p>}
        <div className="mt-3 grid grid-cols-2 gap-2 max-[620px]:grid-cols-1" data-testid="text-findings">{findings.map((finding) => <article className="rounded-xl border border-border bg-muted p-3" key={finding.id}><div className="flex items-center gap-2 text-sm"><strong className="text-red-700 line-through dark:text-red-300">{finding.before}</strong><span>→</span><b className="text-green-700 dark:text-green-300">{finding.after}</b></div><p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{finding.label} · {t("features:textTools.places", { count: finding.count })}</p><Button variant="secondary" size="lg" className="mt-2 min-h-[40px] rounded-xl font-bold" type="button" onClick={() => applyCorrection(finding)}><CheckCheck size={15} /> {t("features:textTools.applyFinding")}</Button></article>)}{ruleCount > 0 && !findings.length && <p className="col-span-full rounded-xl bg-muted p-5 text-center text-sm text-muted-foreground">{t("features:textTools.empty")}</p>}</div>
      </UtilitySectionCard>
    </>
  );
}

function Metric({ label, value }: { label: string; value: number | string }) {
  return <div className="rounded-xl bg-muted px-3 py-2"><span className="block text-xs font-bold text-muted-foreground">{label}</span><strong className="block text-lg font-extrabold tracking-tight text-foreground">{value}</strong></div>;
}
