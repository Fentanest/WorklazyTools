import { ToolIntro } from "../../components/ToolIntro";
import { Braces, CodeXml, Copy, Database, Download, FileCode2, Minimize2, RefreshCw, Send, UploadCloud, WandSparkles } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SqlLanguage } from "sql-formatter";

import { FileInput } from "../../components/FileDropProvider";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { PageHeader, PrimaryButton, SegmentedControl } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { useMemoryHandoff } from "../../components/AppShell";
import { acceptsFile } from "../../app/fileAccepts";
import { MAX_HANDOFF_TEXT_BYTES } from "../../app/memoryHandoff";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import {
  pairedEditorClassName,
  UtilityField,
  UtilityNotice,
  UtilityPage,
  UtilitySectionCard,
  UtilitySelect,
  UtilityTextarea,
} from "../../components/UtilitySurface";
import { escapeJsonString, jsonErrorPosition, sortJsonKeysDeep, unescapeJsonString } from "./formatterCore";
import { JsonTreeView } from "./JsonTreeView";

type FormatKind = "json" | "sql" | "xml" | "yaml";
type Mode = "pretty" | "minify";
interface SyntaxErrorInfo { message: string; line?: number; column?: number; }

const SAMPLES: Record<FormatKind, string> = {
  json: '{"name":"Worklazy","items":[{"id":1,"tags":["fast","local"]}],"active":true}',
  sql: "select id, name from tools where enabled = true order by name;",
  xml: '<tools><tool id="1"><name>Worklazy</name></tool></tools>',
  yaml: "name: Worklazy\nversion: 1\nitems:\n  - id: 1\n    label: local\n  - id: 2\n    label: private\n",
};

const LARGE_JSON_TREE_CHARS = 250 * 1024;

function fitsHandoffLimit(text: string): boolean {
  if (!text) return false;
  if (text.length > MAX_HANDOFF_TEXT_BYTES) return false;
  if (text.length * 3 <= MAX_HANDOFF_TEXT_BYTES) return true;
  return new TextEncoder().encode(text).byteLength <= MAX_HANDOFF_TEXT_BYTES;
}

function kindFromName(name: string): FormatKind {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "sql") return "sql";
  if (extension === "xml") return "xml";
  if (extension === "yaml" || extension === "yml") return "yaml";
  return "json";
}

export function TextFormatterPage() {
  const { t, i18n } = useTranslation(["features", "common"]);
  const [kind, setKind] = useState<FormatKind>("json");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [indent, setIndent] = useState(2);
  const [dialect, setDialect] = useState<SqlLanguage>("sql");
  const [warning, setWarning] = useState("");
  const [error, setError] = useState<SyntaxErrorInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [treeForcedOpen, setTreeForcedOpen] = useState(false);
  const [shortcut, setShortcut] = useState("Ctrl + Enter");
  const [completedKey, setCompletedKey] = useState<number | null>(null);
  const [initializationError, setInitializationError] = useState<unknown>();
  const workerRef = useRef<Worker | undefined>(undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sender = useMemoryHandoff();
  useEffect(() => () => workerRef.current?.terminate(), []);
  useEffect(() => {
    if (/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) setShortcut("⌘ + Enter");
  }, []);

  const execute = (mode: Mode, source = input, nextKind = kind) => {
    workerRef.current?.terminate(); setBusy(true); setError(null); setWarning("");
    let worker: Worker;
    try {
      worker = new Worker(new URL("./text-formatter.worker.ts", import.meta.url), { type: "module" });
    } catch (reason) {
      setBusy(false);
      setInitializationError(reason);
      return;
    }
    workerRef.current = worker;
    worker.onmessage = (event) => {
      if (event.data.type === "result") { setOutput(event.data.result); setWarning(event.data.warning || ""); }
      else setError({ message: event.data.message, line: event.data.line, column: event.data.column });
      setBusy(false); worker.terminate(); if (workerRef.current === worker) workerRef.current = undefined;
    };
    worker.onerror = worker.onmessageerror = () => { setBusy(false); setError({ message: t("common:recovery.operationFailed") }); worker.terminate(); if (workerRef.current === worker) workerRef.current = undefined; };
    try { worker.postMessage({ kind: nextKind, mode, text: source, indent, dialect, language: i18n.language }); } catch (reason) {
      worker.terminate(); workerRef.current = undefined; setBusy(false); setInitializationError(reason);
    }
  };

  const loadTextFile = async (file: File) => {
    try {
      const text = await file.text();
      const nextKind = kindFromName(file.name);
      setKind(nextKind);
      setInput(text);
      setTreeForcedOpen(false);
      setOutput(""); setWarning(""); setError(null);
    } catch {
      setError({ message: t("features:formatter.workerError") });
    }
  };

  const loadSample = () => {
    setInput(SAMPLES[kind]);
    setTreeForcedOpen(false);
    setOutput(""); setWarning(""); setError(null);
  };

  const download = (extension: string) => {
    const mime = extension === "json" ? "application/json" : extension === "xml" ? "application/xml" : extension === "yaml" ? "text/yaml" : "text/plain";
    const url = URL.createObjectURL(new Blob([output], { type: `${mime};charset=utf-8` }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `worklazy.${extension}`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setCompletedKey(value => (value ?? 0) + 1);
  };

  const jumpToError = () => {
    const element = document.querySelector('[data-testid="formatter-input"]') as HTMLTextAreaElement | null;
    if (!element || error?.line === undefined) return;
    const line = Math.max(1, error.line);
    const column = Math.max(1, error.column ?? 1);
    const lines = input.split("\n");
    let offset = 0;
    for (let index = 0; index < Math.min(line - 1, lines.length); index += 1) offset += lines[index].length + 1;
    offset += Math.min(column - 1, lines[line - 1]?.length ?? 0);
    element.focus();
    element.setSelectionRange(offset, offset);
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || 24;
    element.scrollTop = Math.max(0, (line - 3) * lineHeight);
  };

  const treeDeferred = kind === "json" && input.length > LARGE_JSON_TREE_CHARS && !treeForcedOpen;

  const jsonTree = useMemo<{ valid: boolean; data?: unknown }>(() => {
    if (kind !== "json" || !input.trim() || treeDeferred) return { valid: false };
    try { return { valid: true, data: JSON.parse(input) }; }
    catch { return { valid: false }; }
  }, [kind, input, treeDeferred]);

  const sortJsonKeys = () => {
    try {
      const sorted = sortJsonKeysDeep(JSON.parse(input));
      const formatted = JSON.stringify(sorted, null, indent);
      setInput(formatted); setOutput(formatted); setWarning(""); setError(null);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      const position = jsonErrorPosition(input, reason);
      setError({ message, line: position.line, column: position.column });
    }
  };

  const applyJsonText = (transform: (text: string) => string) => {
    setInput((previous) => transform(previous));
    setOutput(""); setWarning(""); setError(null);
  };

  const sendCompare = (side: "left" | "right") => {
    const text = output || input;
    if (!fitsHandoffLimit(text)) return;
    sender.send({
      receiverId: "text-compare-text",
      entryPath: "/tools/text-compare",
      files: [],
      text,
      origin: output ? "generated" : "user-input",
      source: `text-formatter:${side}`,
    });
  };

  const sendToConverter = () => {
    const jsonText = output || input;
    if (treeDeferred) {
      try {
        const parsed: unknown = JSON.parse(jsonText);
        if (parsed === null || typeof parsed !== "object") return;
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : String(reason);
        const position = jsonErrorPosition(jsonText, reason);
        setError({ message, line: position.line, column: position.column });
        return;
      }
    } else if (!jsonTree.valid || jsonTree.data === null || typeof jsonTree.data !== "object") {
      return;
    }
    sender.send({
      receiverId: "data-converter",
      entryPath: "/tools/data-converter",
      files: [new File([jsonText], "formatted.json", { type: "application/json" })],
      origin: "generated",
      source: "text-formatter",
    });
  };

  const handoffEpoch = useRef(0);
  useHandoffReceiver("text-formatter", {
    kind: "inspection",
    invalidate: () => {
      handoffEpoch.current++;
      workerRef.current?.terminate(); workerRef.current = undefined;
      setBusy(false); setOutput(""); setWarning(""); setError(null); setInput("");
    },
    receive: async (entry, context) => {
      const epoch = ++handoffEpoch.current;
      const file = entry.files[0];
      if (entry.files.length !== 1 || !acceptsFile("text-formatter", file)) {
        return { status: "rejected", accepted: [], rejected: entry.files.map(item => ({ file: item, reasonCode: "inspection" })) };
      }
      try {
        const text = await file.text();
        if (context.signal.aborted || epoch !== handoffEpoch.current) return { status: "cancelled", accepted: [], rejected: [] };
        setKind(kindFromName(file.name));
        setInput(text); setTreeForcedOpen(false); setOutput(""); setWarning(""); setError(null);
        return { status: "accepted", accepted: [file], rejected: [] };
      } catch {
        if (context.signal.aborted || epoch !== handoffEpoch.current) return { status: "cancelled", accepted: [], rejected: [] };
        return { status: "rejected", accepted: [], rejected: entry.files.map(item => ({ file: item, reasonCode: "read" })) };
      }
    },
  });

  const onInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === "Enter") {
      event.preventDefault();
      if (input && !busy) execute("pretty");
    }
  };

  if (initializationError !== undefined) throw initializationError;

  const placeholder = kind === "json" ? t("features:formatter.unescapePlaceholder") : kind === "sql" ? t("features:formatter.sqlPlaceholder") : kind === "xml" ? t("features:formatter.xmlPlaceholder") : t("features:formatter.yamlPlaceholder");
  const canSendConverter = kind === "json" && (treeDeferred ? /^\s*[\[{]/.test(output || input) : (jsonTree.valid && jsonTree.data !== null && typeof jsonTree.data === "object"));
  const hasText = fitsHandoffLimit(output || input);

  return (
    <UtilityPage toolId="text-formatter" className="min-[1021px]:pt-2 [&_.ui-page-header]:mb-1">
      <PageHeader intro={<ToolIntro toolId="text-formatter" guideSlug="formatter" />} eyebrow="FORMATTER" title={t("features:formatter.title")} description={t("features:formatter.description")}><PrivacyBanner compact /></PageHeader>
      <UtilitySectionCard title={t("features:formatter.settings")} className="p-2 [&_.ui-section-heading]:sr-only">
        <div data-testid="formatter-settings">
        <div className="flex flex-wrap items-center gap-2 max-[620px]:flex-col max-[620px]:items-stretch">
          <div className="w-full min-w-[240px] max-w-[340px] flex-1 max-[620px]:min-w-0 max-[620px]:max-w-none"><SegmentedControl value={kind} onChange={(value) => { setKind(value); setTreeForcedOpen(false); setError(null); setWarning(""); setOutput(""); }} label={t("features:formatter.formatLabel")} options={[{ value: "json", label: "JSON" }, { value: "sql", label: "SQL" }, { value: "xml", label: "XML" }, { value: "yaml", label: "YAML" }]} /></div>
          {kind === "sql" && <UtilityField className="w-auto max-w-full flex-row items-center gap-2 max-[620px]:w-full max-[620px]:flex-col max-[620px]:items-stretch"><span className="shrink-0">{t("features:formatter.dialect")}</span><UtilitySelect className="w-auto max-w-full max-[620px]:w-full" value={dialect} onChange={(event) => setDialect(event.target.value as SqlLanguage)}><option value="sql">Standard SQL</option><option value="mysql">MySQL</option><option value="postgresql">PostgreSQL</option><option value="transactsql">SQL Server (T-SQL)</option><option value="sqlite">SQLite</option><option value="bigquery">BigQuery</option></UtilitySelect></UtilityField>}
          <UtilityField className="w-auto max-w-full flex-row items-center gap-2 max-[620px]:w-full max-[620px]:flex-col max-[620px]:items-stretch"><span className="shrink-0">{t("features:formatter.indent")}</span><UtilitySelect className="w-auto max-w-full max-[620px]:w-full" value={indent} onChange={(event) => setIndent(Number(event.target.value))}><option value={2}>{t("features:formatter.spaces", { count: 2 })}</option><option value={4}>{t("features:formatter.spaces", { count: 4 })}</option></UtilitySelect></UtilityField>
          <div className="flex shrink-0 items-center gap-2 max-[620px]:w-full max-[620px]:flex-col max-[620px]:items-stretch" data-ui-component="file-drop-zone">
            <FileInput ref={fileInputRef} tabIndex={-1} className="sr-only" type="file" accept=".json,.sql,.xml,.yaml,.yml" onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void loadTextFile(file); }} />
            <Button type="button" variant="secondary" size="lg" className="h-10 rounded-2xl font-bold max-[620px]:w-full" onClick={() => fileInputRef.current?.click()}><UploadCloud size={16} /> {t("features:formatter.loadFile")}</Button>
          </div>
          <Button type="button" variant="secondary" size="lg" className="h-10 shrink-0 rounded-2xl font-bold max-[620px]:w-full" onClick={loadSample}><RefreshCw size={16} /> {t("features:formatter.sample")}</Button>
        </div>
        </div>
      </UtilitySectionCard>
      {warning && <UtilityNotice kind="warning" role="status" data-testid="formatter-warning" className="mb-3.5"><span>{warning}</span></UtilityNotice>}
      {error && <UtilityNotice kind="error" role="alert" className="mb-3.5"><div className="flex flex-wrap items-center gap-2"><span>{error.message}</span>{error.line !== undefined && <><span className="rounded-full bg-destructive/10 px-2 py-1 text-xs font-bold text-destructive">{t("features:formatter.errorLocation", { line: error.line, column: error.column ?? 1 })}</span><Button type="button" variant="secondary" size="sm" className="rounded-xl font-bold" onClick={jumpToError}>{t("features:formatter.jumpToError")}</Button></>}</div></UtilityNotice>}
      <div className="grid grid-cols-2 items-stretch gap-[15px] max-[620px]:grid-cols-1" data-testid="formatter-editors">
        <UtilitySectionCard title={t("features:formatter.input")} description={t("common:format.characters", { count: input.length })} className="flex min-w-0 flex-col p-2 [&_.ui-section-heading]:mb-1 [&_.ui-section-heading>div]:flex [&_.ui-section-heading>div]:flex-wrap [&_.ui-section-heading>div]:items-baseline [&_.ui-section-heading>div]:gap-2 [&_.ui-section-heading_p]:mt-0">
          <UtilityTextarea data-testid="formatter-input" className={`${pairedEditorClassName} font-mono text-sm [tab-size:2]`} aria-label={t("features:formatter.input")} spellCheck={false} value={input} onChange={(event) => { setInput(event.target.value); setTreeForcedOpen(false); }} onKeyDown={onInputKeyDown} placeholder={placeholder} />
          <div className="invisible mt-[11px] min-h-[38px]" aria-hidden="true" />
        </UtilitySectionCard>
        <UtilitySectionCard title={t("features:formatter.result")} description={error ? t("features:formatter.syntaxError") : t("common:format.characters", { count: output.length })} className="flex min-w-0 flex-col p-2 [&_.ui-section-heading]:mb-1 [&_.ui-section-heading>div]:flex [&_.ui-section-heading>div]:flex-wrap [&_.ui-section-heading>div]:items-baseline [&_.ui-section-heading>div]:gap-2 [&_.ui-section-heading_p]:mt-0">
          <UtilityTextarea data-testid="formatter-output" className={`${pairedEditorClassName} font-mono text-sm [tab-size:2]`} aria-label={t("features:formatter.result")} aria-invalid={Boolean(error)} readOnly value={error?.message || output} placeholder={t("features:formatter.resultPlaceholder")} />
          <div className="mt-[11px] flex min-h-[38px] flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="lg" className="rounded-xl font-bold" disabled={!output || Boolean(error)} onClick={() => void navigator.clipboard.writeText(output).then(() => setCompletedKey(value => (value ?? 0) + 1)).catch(() => {})}><Copy size={16} /> {t("common:actions.copy")}</Button>
            <Button type="button" variant="secondary" size="lg" className="rounded-xl font-bold" disabled={!output || Boolean(error)} onClick={() => download(kind)}><Download size={16} /> {t("features:formatter.saveExt", { ext: `.${kind}` })}</Button>
          </div>
        </UtilitySectionCard>
      </div>
      <div className="mt-[11px] flex flex-wrap items-center gap-2" data-testid="formatter-actions">
        <PrimaryButton accent="violet" loading={busy} disabled={!input} onClick={() => execute("pretty")}><WandSparkles size={18} /> {t("features:formatter.pretty")}</PrimaryButton>
        <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!input || busy} onClick={() => execute("minify")}><Minimize2 size={17} /> {t("features:formatter.minify")}</Button>
        {kind === "json" && <>
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!input} onClick={sortJsonKeys}><Braces size={16} /> {t("features:formatter.sortKeys")}</Button>
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!input} onClick={() => applyJsonText(unescapeJsonString)}><FileCode2 size={16} /> {t("features:formatter.unescape")}</Button>
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!input} onClick={() => applyJsonText(escapeJsonString)}><Braces size={16} /> {t("features:formatter.escape")}</Button>
        </>}
        <span className="text-[13px] font-medium text-muted-foreground">{t("features:formatter.shortcutHint", { shortcut })}</span>
      </div>
      {completedKey !== null && <PostActionRetentionBar toolId="text-formatter" completedKey={completedKey} className="mt-[11px] rounded-xl border border-border" />}
      <UtilitySectionCard className="mt-[15px]" title={t("features:formatter.handoffTitle")}>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!hasText} onClick={() => sendCompare("left")}><Send size={16} /> {t("features:formatter.sendCompareLeft")}</Button>
          <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" disabled={!hasText} onClick={() => sendCompare("right")}><Send size={16} /> {t("features:formatter.sendCompareRight")}</Button>
          {canSendConverter && <Button variant="secondary" size="lg" className="rounded-xl font-bold" type="button" onClick={sendToConverter}><Database size={16} /> {t("features:formatter.sendConverter")}</Button>}
        </div>
      </UtilitySectionCard>
      {kind === "json" && <UtilitySectionCard title={t("features:formatter.jsonTreeTitle")}>
        {treeDeferred ? (
          <UtilityNotice kind="warning" role="status" data-testid="json-tree-deferred">
            <div className="flex flex-wrap items-center gap-3">
              <span>{t("features:formatter.jsonTreeLargeNotice", { size: Math.max(1, Math.round(input.length / 1024)).toLocaleString(i18n.language) })}</span>
              <Button type="button" variant="secondary" size="sm" className="rounded-xl font-bold" data-testid="open-json-tree" onClick={() => setTreeForcedOpen(true)}>{t("features:formatter.openJsonTree")}</Button>
            </div>
          </UtilityNotice>
        ) : <JsonTreeView value={jsonTree} />}
      </UtilitySectionCard>}
      <div className="my-3.5 flex flex-wrap items-center gap-2" aria-label={t("features:formatter.settings")}><span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-2 text-[13px] font-bold text-muted-foreground"><Braces size={17} /> {t("features:formatter.jsonCheck")}</span><span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-2 text-[13px] font-bold text-muted-foreground"><Database size={17} /> {t("features:formatter.sqlSort")}</span><span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-2 text-[13px] font-bold text-muted-foreground"><CodeXml size={17} /> {t("features:formatter.xmlCheck")}</span></div>
      <ToolGuideWrapper slug="formatter" />
    </UtilityPage>
  );
}
