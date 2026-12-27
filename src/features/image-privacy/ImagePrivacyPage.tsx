import { ToolIntro } from "../../components/ToolIntro";
import { useMemoryHandoff } from "../../components/AppShell";
import { acceptsFile } from "../../app/fileAccepts";
import { openInIsolatedTool } from "../../app/openInIsolatedTool";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import { isHeicFile } from "../../utils/heicDecode.ts";
import { AlertTriangle, Camera, ChevronDown, ChevronRight, Download, MapPin, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PrivacyBanner } from "../../components/PrivacyBanner";
import { FileShareButton } from "../../components/FileShareButton";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { FileDropZone, PageHeader, PrimaryButton, formatBytes } from "../../components/ui";
import { Button, buttonVariants } from "../../components/ui/button";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { UtilityNotice, UtilityPage, UtilitySectionCard } from "../../components/UtilitySurface";

interface PrivacyMetadata {
  make: string;
  model: string;
  lensModel?: string;
  software: string;
  dateTime: string;
  latitude: string;
  longitude: string;
  orientation: string;
  orientationValue?: number | null;
  foundCount: number;
  hasGps?: boolean;
}
interface DiagnosticTag { group: string; name: string; value: string }
interface DiagnosticItem {
  name: string;
  type: string;
  size: number;
  format: "jpeg" | "png" | "webp" | "heic" | "unknown";
  isHeic: boolean;
  metadata: PrivacyMetadata;
  tags: DiagnosticTag[];
  inspectError?: string;
}
interface PrivacyResultItem {
  sourceName: string;
  outputName?: string;
  metadata: PrivacyMetadata;
  foundCount?: number;
  removedCount?: number;
  lossless?: boolean;
  keptIcc?: boolean;
  orientationKept?: boolean;
  format?: string;
  outputFormat?: string;
}
interface PrivacyResult {
  url: string;
  fileName: string;
  mimeType: string;
  metadata: PrivacyMetadata;
  items: PrivacyResultItem[];
  cleanedFiles: File[];
  allLossless: boolean;
}
type OrientationMode = "keep-orientation" | "bake-orientation";

const PRIVACY_ACCEPT = ".jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif";
const REDACTOR_MAX_FILES = 20;
const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 focus-visible:ring-offset-2 dark:focus-visible:ring-sky-400 dark:focus-visible:ring-offset-background";

function isPrivacyInput(file: File) {
  return acceptsFile("image-privacy", file) || isHeicFile(file);
}

function isRotatedMetadata(metadata: PrivacyMetadata) {
  const value = metadata.orientationValue;
  return typeof value === "number" && value >= 2 && value <= 8;
}

export function ImagePrivacyPage() {
  const sender = useMemoryHandoff();
  const [sendError, setSendError] = useState(false);
  const [redactorError, setRedactorError] = useState(false);
  const { t: ht } = useTranslation("common");
  const intakeRoot = useRef<HTMLDivElement>(null);
  const intakeGeneration = useRef(0);
  const intakeMount = useRef(0);
  useEffect(() => { const mount = ++intakeMount.current; return () => { queueMicrotask(() => { if (mount === intakeMount.current) intakeGeneration.current++; }); }; }, []);
  const { t, i18n } = useTranslation("features");
  const language = i18n.language === "en" ? "en" : "ko";
  const [files, setFiles] = useState<File[]>([]);
  const [diagnostics, setDiagnostics] = useState<DiagnosticItem[]>([]);
  const [inspectBusy, setInspectBusy] = useState(false);
  const [inspectError, setInspectError] = useState("");
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [anonymizeNames, setAnonymizeNames] = useState(false);
  const [orientationMode, setOrientationMode] = useState<OrientationMode>("keep-orientation");
  const [result, setResult] = useState<PrivacyResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [liveMessage, setLiveMessage] = useState("");
  const currentResult = useRef(result); currentResult.current = result;
  const cleanWorkerRef = useRef<Worker | undefined>(undefined);
  const inspectWorkerRef = useRef<Worker | undefined>(undefined);
  useEffect(() => () => {
    cleanWorkerRef.current?.terminate();
    inspectWorkerRef.current?.terminate();
    if (currentResult.current) URL.revokeObjectURL(currentResult.current.url);
  }, []);
  const clearResult = () => {
    if (currentResult.current) {
      URL.revokeObjectURL(currentResult.current.url);
      setResult(undefined);
    }
    setSendError(false);
    setRedactorError(false);
  };
  const selectFiles = (next: File[], received = false) => {
    intakeGeneration.current++;
    const accepted = (received ? next.filter(file => acceptsFile("image-privacy", file)) : next.filter(isPrivacyInput)).slice(0, 50);
    setFiles(accepted);
    setExpanded(new Set());
    setError("");
    setInspectError("");
    clearResult();
    if (!received && handoff.notReceived && next.some(isPrivacyInput)) handoff.dismiss();
  };
  const handoff = useHandoffReceiver("image-privacy", { kind: "selection", receive: entry => {
    const accepted = entry.files.filter(file => acceptsFile("image-privacy", file)).slice(0, 50);
    selectFiles(accepted, true);
    if (accepted.length) setUnsavedWork("image-privacy", { hasWork: true, kind: "files", scopePath: "/tools/image-privacy" });
    return { status: accepted.length === entry.files.length ? "accepted" : accepted.length ? "partial" : "rejected", accepted, rejected: entry.files.filter(file => !accepted.includes(file)).map(file => ({ file, reasonCode: "format" })) };
  } });
  useUnsavedWorkGuard("image-privacy", files.length > 0 || !!result || handoff.recoveryFiles.length > 0, { kind: "files", scopePath: "/tools/image-privacy" });

  useEffect(() => {
    let cancelled = false;
    inspectWorkerRef.current?.terminate();
    inspectWorkerRef.current = undefined;
    if (!files.length) {
      setDiagnostics([]);
      setInspectBusy(false);
      setInspectError("");
      return () => { cancelled = true; };
    }
    setInspectBusy(true);
    setInspectError("");
    setDiagnostics([]);
    const generation = intakeGeneration.current;
    void (async () => {
      try {
        const inputs = await Promise.all(files.map(async (file) => ({ name: file.name, type: file.type, buffer: await file.arrayBuffer() })));
        if (cancelled || generation !== intakeGeneration.current) return;
        const worker = new Worker(new URL("./image-privacy.worker.ts", import.meta.url), { type: "module" });
        inspectWorkerRef.current = worker;
        worker.onmessage = (event) => {
          if (cancelled || generation !== intakeGeneration.current) { worker.terminate(); return; }
          if (event.data.type === "inspection") {
            const items = event.data.items as DiagnosticItem[];
            setDiagnostics(items);
            setInspectBusy(false);
            setLiveMessage(t("imagePrivacy.diagnosticDone", { count: items.length }));
          } else {
            setInspectError(event.data.message || t("imagePrivacy.readError"));
            setInspectBusy(false);
            setLiveMessage(event.data.message || t("imagePrivacy.readError"));
          }
          worker.terminate();
          if (inspectWorkerRef.current === worker) inspectWorkerRef.current = undefined;
        };
        worker.onerror = () => {
          if (!cancelled && generation === intakeGeneration.current) {
            setInspectError(t("imagePrivacy.readError"));
            setInspectBusy(false);
            setLiveMessage(t("imagePrivacy.readError"));
          }
          worker.terminate();
          if (inspectWorkerRef.current === worker) inspectWorkerRef.current = undefined;
        };
        worker.postMessage({ type: "inspect", files: inputs, language }, inputs.map(input => input.buffer));
      } catch {
        if (!cancelled && generation === intakeGeneration.current) {
          setInspectError(t("imagePrivacy.readError"));
          setInspectBusy(false);
          setLiveMessage(t("imagePrivacy.readError"));
        }
      }
    })();
    return () => {
      cancelled = true;
      inspectWorkerRef.current?.terminate();
      inspectWorkerRef.current = undefined;
    };
  }, [files, language]);

  const removeFile = (index: number) => {
    const file = files[index];
    if (!file || busy) return;
    intakeGeneration.current++;
    setFiles(current => current.filter((_, itemIndex) => itemIndex !== index));
    setExpanded(new Set());
    setError("");
    clearResult();
    setLiveMessage(t("imagePrivacy.fileRemoved", { name: file.name }));
  };
  const clearAllFiles = () => {
    if (busy) return;
    intakeGeneration.current++;
    setFiles([]);
    setExpanded(new Set());
    setError("");
    setInspectError("");
    clearResult();
    setLiveMessage(t("imagePrivacy.cleared"));
  };

  const execute = async () => {
    if (!files.length) return;
    cleanWorkerRef.current?.terminate();
    setBusy(true); setError("");
    try {
      const inputs = await Promise.all(files.map(async (file) => ({ name: file.name, type: file.type, buffer: await file.arrayBuffer() })));
      const worker = new Worker(new URL("./image-privacy.worker.ts", import.meta.url), { type: "module" });
      cleanWorkerRef.current = worker;
      worker.onmessage = (event) => {
        setBusy(false);
        if (event.data.type === "error") {
          const message = event.data.message || t("imagePrivacy.readError");
          setError(message);
          setLiveMessage(message);
        } else if (event.data.type === "result") {
          if (currentResult.current) URL.revokeObjectURL(currentResult.current.url);
          const cleanedFiles = (event.data.cleanedFiles as Array<{ fileName: string; mimeType: string; buffer: ArrayBuffer }>).map((file) =>
            new File([file.buffer], file.fileName, { type: file.mimeType }));
          const url = URL.createObjectURL(new Blob([event.data.buffer], { type: event.data.mimeType }));
          const items = event.data.items as PrivacyResultItem[];
          setResult({
            url,
            fileName: event.data.fileName,
            mimeType: event.data.mimeType,
            metadata: event.data.metadata,
            items,
            cleanedFiles,
            allLossless: event.data.allLossless === true,
          });
          setLiveMessage(t("imagePrivacy.cleanDone", { count: items.length }));
        }
        worker.terminate();
        if (cleanWorkerRef.current === worker) cleanWorkerRef.current = undefined;
      };
      worker.onerror = () => {
        setBusy(false);
        setError(t("imagePrivacy.readError"));
        setLiveMessage(t("imagePrivacy.readError"));
        worker.terminate();
        if (cleanWorkerRef.current === worker) cleanWorkerRef.current = undefined;
      };
      worker.postMessage({
        type: "clean",
        files: inputs,
        language,
        anonymizeNames,
        orientationMode,
      }, inputs.map(input => input.buffer));
    } catch {
      setBusy(false);
      setError(t("imagePrivacy.readError"));
      setLiveMessage(t("imagePrivacy.readError"));
    }
  };

  const sendToImageStudio = () => {
    if (!result || busy) return;
    const generation = intakeGeneration.current;
    setSendError(false);
    try {
      const sendFiles = result.cleanedFiles;
      const receiverId = sendFiles.length === 1 ? "image-edit" : "image-batch";
      if (!sendFiles.length || sendFiles.length !== result.items.length || sendFiles.some(file => !acceptsFile(receiverId, file))) throw new Error("format");
      if (generation !== intakeGeneration.current || currentResult.current !== result) return;
      sender.send({
        receiverId,
        entryPath: "/tools/image-studio",
        tab: sendFiles.length === 1 ? "edit" : "batch",
        files: sendFiles,
        origin: "generated",
        source: "image-privacy",
      });
    } catch {
      if (generation === intakeGeneration.current) {
        setSendError(true);
        setLiveMessage(t("imagePrivacy.sendFailed"));
      }
    }
  };

  const sendToRedactor = async () => {
    if (!result || busy || result.cleanedFiles.length > REDACTOR_MAX_FILES) return;
    setRedactorError(false);
    try {
      await openInIsolatedTool("document-redactor", result.cleanedFiles, `/${language}/tools/document-redactor/`);
    } catch {
      setRedactorError(true);
      setLiveMessage(t("imagePrivacy.redactorFailed"));
    }
  };

  const hasRotated = (diagnostics.length ? diagnostics : []).some(item => isRotatedMetadata(item.metadata));
  const redactorTooMany = !!result && result.cleanedFiles.length > REDACTOR_MAX_FILES;
  const totalFound = result?.items?.reduce((sum, item) => sum + (item.foundCount ?? item.metadata.foundCount), 0) ?? 0;

  return <UtilityPage toolId="image-privacy"><div ref={intakeRoot} className="contents">
      {(handoff.notReceived || (handoff.result && handoff.recoveryFiles.length > 0)) && <UtilityNotice kind="warning" role="status" className="mb-4 flex-col items-start gap-2" data-handoff-recovery>
        <p>{ht(handoff.recoveryFiles.length ? "handoff.partial" : "handoff.notReceived", { count: handoff.recoveryFiles.length })}</p>
        <ul className="max-w-full break-all">{handoff.recoveryFiles.map((file, index) => <li key={index}>{file.name}</li>)}</ul>
        <div className="flex flex-wrap gap-2">
          {!!handoff.recoveryFiles.length && <Button type="button" variant="outline" onClick={() => {
            for (const file of handoff.recoveryFiles) { const url = URL.createObjectURL(file); const a = document.createElement("a"); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
            setTimeout(() => handoff.dismiss(), 0);
          }}>{ht("handoff.downloadReceived")}</Button>}
          <Button type="button" variant="outline" disabled={busy} onClick={() => intakeRoot.current?.querySelector<HTMLInputElement>('input[type="file"]')?.click()}>{ht("handoff.selectAgain")}</Button>
          <Button type="button" variant="ghost" onClick={() => handoff.dismiss()}>{ht("handoff.close")}</Button>
        </div>
      </UtilityNotice>}

    <PageHeader intro={<ToolIntro toolId="image-privacy" guideSlug="imagePrivacy" />} eyebrow="IMAGE PRIVACY" title={t("imagePrivacy.title")} description={t("imagePrivacy.description")}><PrivacyBanner compact /></PageHeader>
    <p role="status" aria-live="polite" className={liveMessage ? "mb-2 text-sm text-muted-foreground" : "sr-only"}>{liveMessage}</p>
    <UtilitySectionCard title={t("imagePrivacy.select")} description={t("imagePrivacy.selectHelp")}>
      <FileDropZone disabled={busy} files={files} onFiles={next => selectFiles(next)} accept={PRIVACY_ACCEPT} multiple hint={t("imagePrivacy.hint")} accent="sky" />
      <div className="mt-3"><UtilityNotice>{t("imagePrivacy.compatibility")}</UtilityNotice></div>

      {files.length > 0 && <section className="mt-4 rounded-2xl border border-border bg-card p-3" data-testid="image-privacy-diagnostic" aria-label={t("imagePrivacy.diagnosticTitle")} aria-busy={inspectBusy}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-bold">{t("imagePrivacy.diagnosticTitle")}</h3>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{inspectBusy ? t("imagePrivacy.diagnosticLoading") : t("imagePrivacy.diagnosticCount", { count: diagnostics.length || files.length })}</p>
          </div>
          <Button type="button" variant="outline" className={`min-h-11 min-w-11 rounded-xl ${focusRing}`} data-testid="image-privacy-clear-all" disabled={busy} onClick={clearAllFiles}>
            <Trash2 size={16} aria-hidden="true" /> {t("imagePrivacy.clearAll")}
          </Button>
        </div>
        {inspectError && <UtilityNotice kind="error" role="alert" className="mb-2">{inspectError}</UtilityNotice>}
        {(diagnostics.length > 0 ? diagnostics : files.map(file => ({ pendingName: file.name, size: file.size }))).map((rawItem, index) => {
          const item = "metadata" in rawItem ? rawItem as DiagnosticItem : undefined;
          const pendingName = item ? item.name : (rawItem as { pendingName: string }).pendingName;
          const fileSize = item ? item.size : (rawItem as { size: number }).size;
          const isOpen = expanded.has(index);
          const detailId = `privacy-detail-${index}`;
          return <article className="mt-2 rounded-xl border border-border bg-muted/40 p-2.5" key={`${pendingName}-${index}`}>
            <div className="flex min-w-0 items-start gap-2">
              <button
                type="button"
                className={`flex min-h-11 min-w-0 flex-1 items-start gap-2 rounded-xl border-0 bg-transparent px-1 text-left text-foreground ${focusRing}`}
                aria-expanded={isOpen}
                aria-controls={detailId}
                data-testid={`privacy-diagnostic-toggle-${index}`}
                onClick={() => setExpanded(current => {
                  const next = new Set(current);
                  if (next.has(index)) next.delete(index);
                  else next.add(index);
                  return next;
                })}
              >
                <span className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true">{isOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}</span>
                <span className="min-w-0 flex-1">
                  <strong className="block break-all text-sm">{pendingName}</strong>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {item ? `${t(`imagePrivacy.format.${item.format}`)} · ` : ""}{formatBytes(fileSize)}
                  </span>
                  {item && <span className="mt-1.5 flex flex-wrap gap-1.5">
                    {item.metadata.hasGps && <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-1 text-xs font-bold text-red-800 dark:bg-red-950/60 dark:text-red-200"><AlertTriangle size={13} aria-hidden="true" />{t("imagePrivacy.gpsBadge")}{item.metadata.latitude || item.metadata.longitude ? ` ${item.metadata.latitude || "?"}, ${item.metadata.longitude || "?"}` : ""}</span>}
                    {isRotatedMetadata(item.metadata) && <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-1 text-xs font-bold text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">{t("imagePrivacy.rotatedBadge", { orientation: item.metadata.orientationValue })}</span>}
                    {item.isHeic && <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-1 text-xs font-bold text-sky-800 dark:bg-sky-950/60 dark:text-sky-200">{t("imagePrivacy.heicBadge")}</span>}
                  </span>}
                  {item && <span className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground max-[620px]:grid-cols-1">
                    <span>{t("imagePrivacy.device")}: {[item.metadata.make, item.metadata.model, item.metadata.lensModel].filter(Boolean).join(" ") || t("imagePrivacy.noDevice")}</span>
                    <span>{t("imagePrivacy.date")}: {item.metadata.dateTime || t("imagePrivacy.noDate")}</span>
                    <span>{t("imagePrivacy.software")}: {item.metadata.software || t("imagePrivacy.noSoftware")}</span>
                    <span>{t("imagePrivacy.fileFound", { count: item.metadata.foundCount })}</span>
                  </span>}
                  {item?.isHeic && <span className="mt-1.5 block text-xs leading-relaxed text-muted-foreground">{t("imagePrivacy.heicHint")}</span>}
                  {item?.inspectError && <span className="mt-1.5 block text-xs text-destructive">{t("imagePrivacy.readError")}</span>}
                </span>
              </button>
              <Button type="button" variant="ghost" size="icon" className={`size-11 shrink-0 rounded-xl ${focusRing}`} aria-label={t("imagePrivacy.removeFile", { name: pendingName })} data-testid={`privacy-remove-${index}`} disabled={busy} onClick={() => removeFile(index)}>
                <Trash2 size={17} aria-hidden="true" />
              </Button>
            </div>
            {isOpen && <div id={detailId} className="mt-2 rounded-xl border border-border bg-background p-2.5" data-testid={`privacy-diagnostic-details-${index}`}>
              {item ? (item.tags.length > 0
                ? <ul className="grid gap-1.5 text-xs">{item.tags.map((tag, tagIndex) => <li className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5" key={`${tag.group}-${tag.name}-${tagIndex}`}><span className="shrink-0 font-bold">{tag.name}</span><span className="min-w-0 break-all text-muted-foreground">{tag.value}</span></li>)}</ul>
                : <p className="text-xs text-muted-foreground">{t("imagePrivacy.noTags")}</p>)
                : <p className="text-xs text-muted-foreground">{t("imagePrivacy.diagnosticLoading")}</p>}
            </div>}
          </article>;
        })}
      </section>}

      {files.length > 0 && <div className="mt-3 grid gap-2">
        <label className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-muted/30 p-3 text-sm">
          <input type="checkbox" className={`mt-0.5 size-5 shrink-0 ${focusRing}`} data-testid="image-privacy-anonymize" checked={anonymizeNames} disabled={busy} onChange={event => setAnonymizeNames(event.target.checked)} />
          <span><strong className="block">{t("imagePrivacy.anonymizeLabel")}</strong><span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{t("imagePrivacy.anonymizeHelp")}</span></span>
        </label>
        {hasRotated && <fieldset className="rounded-xl border border-border bg-muted/30 p-3" data-testid="image-privacy-orientation">
          <legend className="px-1 text-sm font-bold">{t("imagePrivacy.orientationTitle")}</legend>
          <p className="mb-2 text-xs leading-relaxed text-muted-foreground">{t("imagePrivacy.orientationHelp")}</p>
          <div className="grid gap-2">
            <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm">
              <input type="radio" name="privacy-orientation" className={`mt-0.5 size-5 shrink-0 ${focusRing}`} data-testid="image-privacy-orientation-keep" checked={orientationMode === "keep-orientation"} disabled={busy} onChange={() => setOrientationMode("keep-orientation")} />
              <span><strong className="block">{t("imagePrivacy.orientationKeep")}</strong><span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{t("imagePrivacy.orientationKeepHelp")}</span></span>
            </label>
            <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm">
              <input type="radio" name="privacy-orientation" className={`mt-0.5 size-5 shrink-0 ${focusRing}`} data-testid="image-privacy-orientation-bake" checked={orientationMode === "bake-orientation"} disabled={busy} onChange={() => setOrientationMode("bake-orientation")} />
              <span><strong className="block">{t("imagePrivacy.orientationBake")}</strong><span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{t("imagePrivacy.orientationBakeHelp")}</span></span>
            </label>
          </div>
        </fieldset>}
      </div>}

      <div className="mt-4 flex justify-end max-[620px]:[&_[data-ui-component=primary-button]]:w-full"><PrimaryButton accent="sky" disabled={!files.length} loading={busy} onClick={() => void execute()}><ShieldCheck size={18} /> {t("imagePrivacy.execute")}</PrimaryButton></div>
    </UtilitySectionCard>
    {error && <UtilityNotice className="mb-3.5" kind="error" role="alert">{error}</UtilityNotice>}
    {result && <UtilitySectionCard
      title={t("imagePrivacy.result")}
      description={t("imagePrivacy.found", { count: totalFound })}
    >
      <div className="mb-3 flex flex-wrap gap-2">
        <Button type="button" className={`h-auto min-h-11 min-w-11 whitespace-normal rounded-xl ${focusRing}`} data-testid="privacy-send-to-image" disabled={busy} onClick={() => sendToImageStudio()}>{t("imagePrivacy.sendToImage")}</Button>
        <Button type="button" variant="outline" className={`h-auto min-h-11 min-w-11 whitespace-normal rounded-xl ${focusRing}`} data-testid="privacy-send-to-redactor" disabled={busy || redactorTooMany} aria-describedby={redactorTooMany ? "privacy-redactor-limit" : undefined} onClick={() => void sendToRedactor()}>{t("imagePrivacy.sendToRedactor")}</Button>
      </div>
      {redactorTooMany && <p id="privacy-redactor-limit" className="mb-3 text-xs leading-relaxed text-muted-foreground">{t("imagePrivacy.redactorLimit", { max: REDACTOR_MAX_FILES })}</p>}
      {(sender.reason || sendError) && <p role="alert" className="mb-3 text-sm text-destructive">{ht("sendTo.failed")}</p>}
      {redactorError && <p role="alert" className="mb-3 text-sm text-destructive">{t("imagePrivacy.redactorFailed")}</p>}
      {result.items.length === 1
        ? <div className="grid grid-cols-3 gap-2.5 max-[620px]:grid-cols-1"><Meta icon={<MapPin />} label={t("imagePrivacy.gps")} value={result.metadata.latitude || result.metadata.longitude ? `${result.metadata.latitude}, ${result.metadata.longitude}` : t("imagePrivacy.noLocation")} /><Meta icon={<Smartphone />} label={t("imagePrivacy.device")} value={[result.metadata.make, result.metadata.model, result.metadata.lensModel].filter(Boolean).join(" ") || t("imagePrivacy.noDevice")} /><Meta icon={<Camera />} label={t("imagePrivacy.date")} value={result.metadata.dateTime || t("imagePrivacy.noDate")} /></div>
        : null}
      <div className="my-2.5 grid gap-2" data-testid="image-privacy-result-items">
        {result.items.map((item, index) => <div className="rounded-xl border border-border bg-muted p-3" key={`${item.sourceName}-${index}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="min-w-0 break-all text-sm">{item.outputName && item.outputName !== item.sourceName ? `${item.sourceName} → ${item.outputName}` : (item.outputName || item.sourceName)}</strong>
            <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-1 text-xs font-bold ${item.lossless === false ? "bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200" : "bg-green-100 text-green-800 dark:bg-green-950/60 dark:text-green-200"}`}>{item.lossless === false ? t("imagePrivacy.reencodedBadge") : t("imagePrivacy.losslessBadge")}</span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t("imagePrivacy.beforeAfter", { before: item.foundCount ?? item.metadata.foundCount, after: item.orientationKept ? 1 : 0 })}{item.orientationKept ? ` · ${t("imagePrivacy.orientationKeptBadge")}` : ""}{item.keptIcc ? ` · ${t("imagePrivacy.iccKeptBadge")}` : ""}</p>
        </div>)}
      </div>
      <div className="mt-3 flex items-start gap-2.5 rounded-xl bg-green-500/10 p-3 text-green-700 dark:text-green-300" data-testid="image-privacy-result"><ShieldCheck className="shrink-0" size={22} /><div><strong className="text-sm text-foreground">{t(result.allLossless ? "imagePrivacy.cleanTitle" : "imagePrivacy.transcodedTitle")}</strong><p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t(result.allLossless ? "imagePrivacy.cleanDescription" : "imagePrivacy.transcodedDescription")}</p></div></div>
      <div className="mt-3 flex flex-wrap items-stretch gap-2"><a className={buttonVariants({ size: "lg", className: "h-10 flex-1 basis-[260px] rounded-xl bg-primary font-bold text-primary-foreground hover:bg-primary/90" })} href={result.url} download={result.fileName}><Download size={17} /> {result.items.length > 1 ? t("imagePrivacy.downloadZip") : t("imagePrivacy.download")}</a>{result.items.length === 1 && <FileShareButton shadcn className="rounded-xl font-bold" url={result.url} fileName={result.fileName} mimeType={result.mimeType} />}</div>
      <PostActionRetentionBar
        toolId="image-privacy"
        completedKey={result.url}
        statsDelta={{ completedRuns: 1, metadataScrubbed: result.items.length }}
        outputFiles={result.cleanedFiles}
        omitReceivers={["image-edit", "image-batch", "document-redactor"]}
      />
    </UtilitySectionCard>}
    <ToolGuideWrapper slug="imagePrivacy" />
  </div></UtilityPage>;
}
function Meta({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) { return <article className="min-w-0 rounded-xl bg-muted p-3.5 text-primary">{icon}<span className="mt-2.5 block text-xs text-muted-foreground">{label}</span><strong className="mt-1 block [overflow-wrap:anywhere] text-sm text-foreground">{value}</strong></article>; }
