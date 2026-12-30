import { downloadBlob } from "../../utils/blobDownload.ts";
import { ToolIntro } from "../../components/ToolIntro";
import { hasDocumentHandoff, navigateWithDocumentHandoff, stageDocumentHandoff, takeDocumentHandoff } from "../../app/documentHandoff";
import { hasAdScriptPresent } from "../../app/adEligibility";
import { acceptsFile } from "../../app/fileAccepts";
import { useHandoffReceiver } from "../../app/useHandoffReceiver";
import type { IntakeContext } from "../../app/memoryHandoff";
import { setUnsavedWork, useUnsavedWorkGuard } from "../../app/toolState";
import { FileInput } from "../../components/FileDropProvider";
import { Download, FileCheck2, FilePlus2, FileText, FolderOpen, Printer, RefreshCw, X } from "lucide-react";
import { createEditor, type HmlSaveState, type RhwpEditor } from "@rhwp/editor";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppLanguage } from "../../i18n/routing";
import type { TranslationResources } from "../../i18n/resources";

import { OperationProgress } from "../../components/OperationProgress";
import { PrivacyBanner } from "../../components/PrivacyBanner";
import { RhwpVersionNotice } from "../../components/RhwpVersionNotice";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { FileDropZone, FileList, PageHeader, PrimaryButton, SectionCard } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { UtilityNotice, UtilityPage } from "../../components/UtilitySurface";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { getRhwpStudioUrl } from "../../config/rhwp";
import { cn } from "../../lib/utils";
import { useFocusMode } from "../../components/AppShell";
import { focusEditorDialog, parseRhwpUserInputWaitMessage, scrollEditorIntoViewIfNeeded, waitingMessageKeyForKind } from "./editorInputWait";
import { createHmlQuickConvertClient, type HmlQuickConvertClient, type HmlQuickConvertProgress } from "./hmlQuickConvertClient.ts";
import type { ContentLossReport, HmlConvertFormat } from "./hmlQuickConvert.ts";

interface HwpOpenRecovery {
  files: File[];
}

type HwpWorkspaceHandoff = { file: File; recovery?: HwpOpenRecovery; autoPrintPdf?: boolean } | { blank: true };

type ExportFormat = "hwp" | "hwpx" | "hml";

type ProgressMessageKey = `hwpEditor.${keyof TranslationResources["features"]["hwpEditor"]}`;
type ProgressTranslate = (key: ProgressMessageKey, options?: Record<string, string | number>) => string;
type HmlQuickMessage = { key: ProgressMessageKey; values?: Record<string, string | number> };

type HmlQuickState =
  | { kind: "running"; format: HmlConvertFormat; progress: number; message: HmlQuickMessage }
  | { kind: "success"; format: HmlConvertFormat; outputName: string; contentLoss?: ContentLossReport; verified: boolean }
  | { kind: "error"; format: HmlConvertFormat; code: string; message: HmlQuickMessage };

const CONTENT_LOSS_TERM_KEYS: Readonly<Record<string, ProgressMessageKey>> = {
  binaryData: "hwpEditor.contentLossTermBinaryData",
  control: "hwpEditor.contentLossTermControl",
  fieldParameters: "hwpEditor.contentLossTermFieldParameters",
  resourceReadFailedOrLimitExceeded: "hwpEditor.contentLossTermResourceReadFailedOrLimitExceeded",
  storedCompressionMismatch: "hwpEditor.contentLossTermStoredCompressionMismatch",
  rawPassthroughUnavailable: "hwpEditor.contentLossTermRawPassthroughUnavailable",
  unsupportedByOutputFormat: "hwpEditor.contentLossTermUnsupportedByOutputFormat",
};

export function HwpEditorPage() {
  const { t, i18n } = useTranslation("features");
  const language = useAppLanguage();
  const { t: ht } = useTranslation("common");
  const [files, setFiles] = useState<File[]>([]);
  const [editorReady, setEditorReady] = useState(false);
  const [initializationFailed, setInitializationFailed] = useState(false);
  const [focusWorkspace, setFocusWorkspace] = useState(() => hasDocumentHandoff("hwp-editor"));
  const restoreRequest = useRef<Promise<HwpWorkspaceHandoff | undefined>>(undefined);
  const [restoredRecovery, setRestoredRecovery] = useState<HwpOpenRecovery>();
  const recoveryRef = useRef<HwpOpenRecovery | undefined>(undefined);
  const [documentOpen, setDocumentOpen] = useState(false);
  const [documentName, setDocumentName] = useState("");
  const [pageCount, setPageCount] = useState(0);
  const [hmlSaveState, setHmlSaveState] = useState<HmlSaveState>();
  const [exporting, setExporting] = useState<ExportFormat>();
  const [creatingBlank, setCreatingBlank] = useState(false);
  const [printingPdf, setPrintingPdf] = useState(false);
  const [openingDocument, setOpeningDocument] = useState(false);
  const [printError, setPrintError] = useState(false);
  const [hmlQuick, setHmlQuick] = useState<HmlQuickState>();
  const [hmlConverting, setHmlConverting] = useState(false);
  const hmlConvertingRef = useRef(false);
  const hmlAbortRef = useRef<AbortController | undefined>(undefined);
  const hmlClientRef = useRef<HmlQuickConvertClient | undefined>(undefined);
  const hmlRunRef = useRef(0);
  const loadedStudioFileRef = useRef<File | undefined>(undefined);
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<RhwpEditor | undefined>(undefined);
  const editorPromiseRef = useRef<Promise<RhwpEditor> | undefined>(undefined);
  const openGeneration = useRef(0);
  const pendingOpen = useRef(false);
  const openingFileNameRef = useRef<string | undefined>(undefined);
  const waitFrameRef = useRef<number | undefined>(undefined);
  const pendingHandoff = useRef<number | undefined>(undefined);
  const restartEditorRef = useRef<(() => void) | undefined>(undefined);
  const progress = useOperationProgress();
  const file = files[0];
  // Retain translation inputs for the current operation when the locale changes.
  const progressCopyRef = useRef(new Map<string, { key: ProgressMessageKey; options?: Record<string, string | number> }>());
  const progressT: ProgressTranslate = (key, options) => {
    const message = i18n.t(key, { ...options, ns: "features" });
    progressCopyRef.current.set(message, { key, options });
    return message;
  };
  const localizeProgress = (message: string) => {
    const copy = progressCopyRef.current.get(message);
    if (!copy) return message;
    const options = copy.key === "hwpEditor.downloadStarted"
      ? { ...copy.options, verification: copy.options?.verification ? t("hwpEditor.verified") : "" }
      : copy.options;
    return t(copy.key, options);
  };
  // Locale changes update labels without destroying the open document.
  const initializationRef = useRef({ t, i18n, progress, progressT, language });
  initializationRef.current = { t, i18n, progress, progressT, language };

  const getHmlClient = () => {
    hmlClientRef.current ??= createHmlQuickConvertClient();
    return hmlClientRef.current;
  };
  const resetHmlQuickState = () => {
    hmlRunRef.current++;
    hmlConvertingRef.current = false;
    const controller = hmlAbortRef.current;
    hmlAbortRef.current = undefined;
    controller?.abort();
    setHmlConverting(false);
    setHmlQuick(undefined);
    progress.reset();
  };
  useEffect(() => () => {
    hmlRunRef.current++;
    hmlConvertingRef.current = false;
    hmlAbortRef.current?.abort();
    hmlAbortRef.current = undefined;
    hmlClientRef.current?.dispose();
    hmlClientRef.current = undefined;
    loadedStudioFileRef.current = undefined;
  }, []);

  const setFocusMode = useFocusMode();
  useEffect(() => {
    setFocusMode(documentOpen ? "editor" : "standard");
    return () => setFocusMode("standard");
  }, [documentOpen, setFocusMode]);

  // 편집기(Studio)가 사용자 입력을 기다리면 화면을 편집기로 옮기고 진행 표시를
  // 대기 상태로 바꾼다. 응답이 끝나면 원래 여는 중 문구로 되돌린다.
  const inputWaitHandlerRef = useRef<(event: MessageEvent) => void>(() => {});
  inputWaitHandlerRef.current = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    const frame = editorRef.current?.element ?? containerRef.current?.querySelector("iframe");
    if (!frame || event.source !== frame.contentWindow) return;
    const message = parseRhwpUserInputWaitMessage(event.data);
    if (!message) return;
    if (message.payload.waiting) {
      if (pendingOpen.current) progress.wait(progressT(waitingMessageKeyForKind(message.payload.kind)), "input-wait");
      if (containerRef.current) scrollEditorIntoViewIfNeeded(containerRef.current);
      if (waitFrameRef.current !== undefined) window.cancelAnimationFrame(waitFrameRef.current);
      waitFrameRef.current = window.requestAnimationFrame(() => {
        waitFrameRef.current = undefined;
        const target = editorRef.current?.element ?? containerRef.current?.querySelector("iframe");
        if (target instanceof HTMLIFrameElement) focusEditorDialog(target);
      });
      return;
    }
    if (waitFrameRef.current !== undefined) {
      window.cancelAnimationFrame(waitFrameRef.current);
      waitFrameRef.current = undefined;
    }
    if (pendingOpen.current && openingFileNameRef.current) {
      progress.resume(progressT("hwpEditor.opening", { name: openingFileNameRef.current }));
    }
  };
  useEffect(() => {
    const listener = (event: MessageEvent) => inputWaitHandlerRef.current(event);
    window.addEventListener("message", listener);
    return () => {
      window.removeEventListener("message", listener);
      if (waitFrameRef.current !== undefined) {
        window.cancelAnimationFrame(waitFrameRef.current);
        waitFrameRef.current = undefined;
      }
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let instance = 0;
    const restart = () => {
      const attempt = ++instance;
      loadedStudioFileRef.current = undefined;
      editorRef.current?.destroy();
      editorRef.current = undefined;
      containerRef.current?.replaceChildren();
      setEditorReady(false);
      setInitializationFailed(false);
      if (!pendingOpen.current && !hmlConvertingRef.current) {
        progressCopyRef.current.clear();
        initializationRef.current.progress.start(initializationRef.current.progressT("hwpEditor.preparing"));
      }
      const initialize = async () => {
        if (!containerRef.current) throw new Error(initializationRef.current.t("hwpEditor.missingContainer"));
        const editor = await createEditor(containerRef.current, {
          studioUrl: getRhwpStudioUrl(initializationRef.current.language), renderer: "canvas2d", width: "100%", height: "100%",
          requestTimeoutMs: 120_000, handshakeTimeoutMs: 4_000,
        });
        if (disposed || attempt !== instance) {
          editor.destroy();
          throw new DOMException("Closed", "AbortError");
        }
        editor.element.title = initializationRef.current.t("hwpEditor.frameTitle");
        // Match the Studio IME input by its original Korean accessible name.
        // Localize that control only; document text, style names and fonts remain data.
        const originalInputLabel = initializationRef.current.i18n.t("features:hwpEditor.documentInputLabel", { lng: "ko" });
        editor.element.contentDocument?.querySelectorAll(`[aria-label="${originalInputLabel}"]`).forEach(input => {
          input.setAttribute("aria-label", initializationRef.current.t("hwpEditor.documentInputLabel"));
        });
        editorRef.current = editor;
        setEditorReady(true);
        if (!pendingOpen.current && !hmlConvertingRef.current) initializationRef.current.progress.succeed(initializationRef.current.progressT("hwpEditor.ready"));
        return editor;
      };
      editorPromiseRef.current = initialize();
      editorPromiseRef.current.catch((error) => {
        if (!disposed && attempt === instance && !(error instanceof DOMException && error.name === "AbortError")) {
          setInitializationFailed(true);
          if (!pendingOpen.current && !hmlConvertingRef.current) initializationRef.current.progress.fail(normalizeEditorError(error, initializationRef.current.progressT, initializationRef.current.i18n.resolvedLanguage === "en"));
        }
      });
    };
    restartEditorRef.current = restart;
    restart();
    return () => {
      disposed = true; instance++; openGeneration.current++; pendingOpen.current = false;
      loadedStudioFileRef.current = undefined;
      restartEditorRef.current = undefined;
      editorRef.current?.destroy();
      editorRef.current = undefined;
      editorPromiseRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (editorRef.current) editorRef.current.element.title = t("hwpEditor.frameTitle");
  }, [t]);

  const getEditor = async () => {
    const editor = editorRef.current ?? await editorPromiseRef.current;
    if (!editor) throw new Error(progressT("hwpEditor.notReady"));
    return editor;
  };

  // Destroying a cancelled instance also prevents late loadFile mutations inside
  // its iframe. Generation checks alone would protect only the React labels.
  const cancelOpen = () => {
    openGeneration.current++; pendingOpen.current = false;
    loadedStudioFileRef.current = undefined;
    openingFileNameRef.current = undefined;
    if (waitFrameRef.current !== undefined) {
      window.cancelAnimationFrame(waitFrameRef.current);
      waitFrameRef.current = undefined;
    }
    setOpeningDocument(false);
    setFiles([]); setDocumentOpen(false); setDocumentName(""); setPageCount(0); setHmlSaveState(undefined);
    progress.reset();
    restartEditorRef.current?.();
  };
  const openDocument = async (nextFile: File, context?: IntakeContext, restored = false, autoPrintPdf = false) => {
    if (pendingOpen.current) cancelOpen();
    loadedStudioFileRef.current = undefined;
    const generation = ++openGeneration.current;
    pendingOpen.current = true;
    setOpeningDocument(true);
    openingFileNameRef.current = nextFile.name;
    const current = () => generation === openGeneration.current && !context?.signal.aborted;
    progressCopyRef.current.clear();
    progress.start(progressT("hwpEditor.opening", { name: nextFile.name }));
    try {
      const editor = await getEditor();
      if (!current()) return false;
      const bytes = await nextFile.arrayBuffer();
      if (!current()) return false;
      const result = await editor.loadFile(bytes, nextFile.name, {
        skipUnsavedGuard: false, suppressDialogs: Boolean(context),
      });
      if (!current()) return false;
      let saveState: HmlSaveState | undefined;
      try { saveState = await editor.getHmlSaveState(); } catch { /* Optional capability. */ }
      if (!current()) return false;
      if (!restored && !documentOpen && hasAdScriptPresent()) {
        const destination = window.location.href;
        try {
          const staged = await stageDocumentHandoff<HwpWorkspaceHandoff>(
            "hwp-editor",
            destination,
            { file: nextFile, recovery: recoveryRef.current, ...(autoPrintPdf ? { autoPrintPdf: true } : {}) },
            () => current() && window.location.href === destination,
          );
          if (!staged) {
            if (current()) progress.fail(progressT("hwpEditor.operationError"));
            return false;
          }
          navigateWithDocumentHandoff("hwp-editor", () => window.location.replace(destination));
          return true;
        } catch {
          if (current()) progress.fail(progressT("hwpEditor.operationError"));
          return false;
        }
      }
      loadedStudioFileRef.current = nextFile;
      setFiles([nextFile]); setPageCount(result.pageCount); setDocumentOpen(true);
      setDocumentName(nextFile.name); setHmlSaveState(saveState);
      // Install ownership synchronously, before the delivery releases originals.
      setUnsavedWork("hwp-editor", { hasWork: true, kind: "files", scopePath: "/tools/hwp-editor" });
      progress.succeed(progressT("hwpEditor.opened", { count: result.pageCount }));
      if (autoPrintPdf) await printPdf(true);
      return true;
    } catch (error) {
      if (current()) progress.fail(context ? progressT("hwpEditor.operationError") : normalizeEditorError(error, progressT, i18n.resolvedLanguage === "en"));
      return false;
    } finally {
      if (generation === openGeneration.current) {
        pendingOpen.current = false;
        openingFileNameRef.current = undefined;
        setOpeningDocument(false);
      }
      if (pendingHandoff.current === generation) pendingHandoff.current = undefined;
    }
  };
  const openDocumentRef = useRef(openDocument);
  openDocumentRef.current = openDocument;

  const createBlankDocument = async (restored = false) => {
    if (!restored && (pendingOpen.current || creatingBlank)) return false;
    loadedStudioFileRef.current = undefined;
    const generation = ++openGeneration.current;
    const currentBlank = () => generation === openGeneration.current;
    pendingOpen.current = true;
    setCreatingBlank(true);
    progressCopyRef.current.clear();
    progress.start(progressT("hwpEditor.creatingBlankDocument"));
    try {
      const editor = await getEditor();
      if (generation !== openGeneration.current) return false;
      const result = await editor.commands.execute("file:new-doc", {}, { allowDialog: false });
      if (!result || !result.ok) {
        throw new Error(result?.message || result?.reason || progressT("hwpEditor.operationError"));
      }
      if (generation !== openGeneration.current) return false;
      const [count, saveState] = await Promise.all([
        editor.pageCount().catch(() => 1),
        editor.getHmlSaveState().catch(() => undefined),
      ]);
      if (generation !== openGeneration.current) return false;
      if (!restored && !documentOpen && hasAdScriptPresent()) {
        const destination = window.location.href;
        const staged = await stageDocumentHandoff<HwpWorkspaceHandoff>("hwp-editor", destination, { blank: true }, () =>
          currentBlank() && window.location.href === destination);
        if (!staged) {
          if (currentBlank()) progress.fail(progressT("hwpEditor.operationError"));
          return false;
        }
        navigateWithDocumentHandoff("hwp-editor", () => window.location.replace(destination));
        return true;
      }
      setFiles([]); setPageCount(count); setHmlSaveState(saveState);
      setDocumentOpen(true); setDocumentName(t("hwpEditor.newDocumentName"));
      setUnsavedWork("hwp-editor", { hasWork: true, kind: "files", scopePath: "/tools/hwp-editor" });
      progress.succeed(progressT("hwpEditor.opened", { count }));
      return true;
    } catch (error) {
      if (currentBlank()) progress.fail(normalizeEditorError(error, progressT, i18n.resolvedLanguage === "en"));
      return false;
    } finally {
      setCreatingBlank(false);
      if (generation === openGeneration.current) pendingOpen.current = false;
    }
  };
  const blankDocumentRef = useRef(createBlankDocument);
  blankDocumentRef.current = createBlankDocument;

  useEffect(() => {
    if (!focusWorkspace) return;
    let active = true;
    restoreRequest.current ??= takeDocumentHandoff<HwpWorkspaceHandoff>("hwp-editor");
    void restoreRequest.current.then(async transfer => {
      if (!active) return;
      if (!transfer) throw new Error("Missing editor transfer");
      if ("blank" in transfer) {
        await blankDocumentRef.current(true);
        return;
      }
      setRestoredRecovery(transfer.recovery);
      setFiles([transfer.file]);
      await openDocumentRef.current(transfer.file, undefined, true, Boolean(transfer.autoPrintPdf));
    }).catch(() => {
      if (active) initializationRef.current.progress.fail(initializationRef.current.progressT("hwpEditor.operationError"));
    }).finally(() => {
      if (!active) return;
      restoreRequest.current = undefined;
      setFocusWorkspace(false);
    });
    return () => { active = false; };
  }, [focusWorkspace]);

  const handoff = useHandoffReceiver("hwp-editor", {
    kind: "inspection",
    invalidate: () => { if (pendingHandoff.current === openGeneration.current) cancelOpen(); },
    receive: async (entry, context) => {
      const input = entry.files[0];
      if (context.signal.aborted || entry.files.length !== 1 || !acceptsFile("hwp-editor", input))
        return { status: "rejected", accepted: [], rejected: entry.files.map(file => ({ file, reasonCode: "format" })) };
      // A route handoff must never replace an existing document or an active
      // manual open. Keep the incoming original in the recovery notice instead.
      if (focusWorkspace || documentOpen || pendingOpen.current || exporting)
        return { status: "rejected", accepted: [], rejected: [{ file: input, reasonCode: "busy" }] };
      if (isHmlFile(input)) {
        resetHmlQuickState();
        loadedStudioFileRef.current = undefined;
        setFiles([input]);
        return { status: "accepted", accepted: [input], rejected: [] };
      }
      const opening = openDocument(input, context);
      pendingHandoff.current = openGeneration.current;
      const accepted = await opening;
      return { status: accepted ? "accepted" : "rejected", accepted: accepted ? [input] : [],
        rejected: accepted ? [] : [{ file: input, reasonCode: "inspection" }] };
    },
  });
  const hasIncomingRecovery = handoff.notReceived || Boolean(handoff.result && handoff.recoveryFiles.length);
  const recovery = hasIncomingRecovery ? { files: handoff.recoveryFiles } : restoredRecovery;
  recoveryRef.current = recovery;
  const dismissRecovery = () => {
    if (hasIncomingRecovery) handoff.dismiss();
    setRestoredRecovery(undefined);
  };

  useUnsavedWorkGuard("hwp-editor", files.length > 0 || documentOpen, { kind: "files", scopePath: "/tools/hwp-editor" });

  const selectFiles = (next: File[]) => {
    if (focusWorkspace) return;
    if (pendingOpen.current) cancelOpen();
    loadedStudioFileRef.current = undefined;
    // A manual selection supersedes the delivery even after its inspection ends.
    openGeneration.current++;
    const selected = next.slice(-1);
    resetHmlQuickState();
    setFiles(selected);
    const first = selected[0];
    if (!first) return;
    if (isHmlFile(first)) {
      if (documentOpen) {
        setDocumentOpen(false);
        setDocumentName("");
        setPageCount(0);
        setHmlSaveState(undefined);
      }
      return;
    }
    void openDocument(first);
  };

  const formatContentLossTerm = (value: string) => {
    const key = CONTENT_LOSS_TERM_KEYS[value];
    return key ? t(key) : value;
  };

  const formatHmlProgress = (update: HmlQuickConvertProgress): HmlQuickMessage => {
    if (update.phase === "runtime") {
      if (typeof update.loadedBytes === "number" && typeof update.totalBytes === "number" && update.totalBytes > 0) {
        const loaded = (update.loadedBytes / (1024 * 1024)).toFixed(1);
        const total = (update.totalBytes / (1024 * 1024)).toFixed(1);
        const percent = Math.min(100, Math.round((update.loadedBytes / update.totalBytes) * 100));
        return { key: "hwpEditor.hmlRuntimeProgress", values: { loaded, total, percent } };
      }
      return { key: "hwpEditor.hmlPreparing" };
    }
    if (update.phase === "verifying") return { key: "hwpEditor.hmlVerifying" };
    return { key: "hwpEditor.hmlExporting" };
  };

  const convertHml = async (format: HmlConvertFormat) => {
    if (!file || !isHmlFile(file) || hmlConverting || openingDocument || printingPdf) return;
    const run = ++hmlRunRef.current;
    const controller = new AbortController();
    hmlAbortRef.current?.abort();
    hmlAbortRef.current = controller;
    hmlConvertingRef.current = true;
    setHmlConverting(true);
    progressCopyRef.current.clear();
    const initialMessage = formatHmlProgress({ progress: 1, phase: "preparing" });
    setHmlQuick({ kind: "running", format, progress: 1, message: initialMessage });
    progress.start(progressT(initialMessage.key, initialMessage.values));
    try {
      const studioEditor = loadedStudioFileRef.current === file ? editorRef.current : undefined;
      if (studioEditor) {
        let verified = false;
        if (format === "hwp") {
          const verifyingMessage = formatHmlProgress({ progress: 100, phase: "verifying" });
          setHmlQuick({ kind: "running", format, progress: 100, message: verifyingMessage });
          progress.update(100, progressT(verifyingMessage.key, verifyingMessage.values), "verifying");
          const verification = await studioEditor.exportHwpVerify();
          if (controller.signal.aborted || run !== hmlRunRef.current) return;
          if (!verification.recovered || verification.pageCountBefore !== verification.pageCountAfter) {
            throw Object.assign(new Error("VERIFICATION_FAILED"), { code: "VERIFICATION_FAILED" });
          }
          verified = true;
        }
        const exportingMessage = formatHmlProgress({ progress: 100, phase: "exporting" });
        setHmlQuick({ kind: "running", format, progress: 100, message: exportingMessage });
        progress.update(100, progressT(exportingMessage.key, exportingMessage.values), "exporting");
        const bytes = format === "hwp" ? await studioEditor.exportHwp() : await studioEditor.exportHwpx();
        if (controller.signal.aborted || run !== hmlRunRef.current) return;
        const outputName = `${stripExtension(file.name)}-compat.${format}`;
        downloadBlob(new Blob([copyArrayBuffer(bytes)], { type: mimeTypeFor(format) }), outputName);
        try { await studioEditor.notifySaved(outputName); } catch {}
        setHmlQuick({ kind: "success", format, outputName, verified });
        progress.succeed(progressT("hwpEditor.downloadStarted", { name: outputName, verification: verified ? t("hwpEditor.verified") : "" }));
        return;
      }
      const buffer = await file.arrayBuffer();
      if (controller.signal.aborted || run !== hmlRunRef.current) return;
      const result = await getHmlClient().convert(buffer, format, {
        signal: controller.signal,
        onProgress: (update) => {
          if (controller.signal.aborted || run !== hmlRunRef.current) return;
          const message = formatHmlProgress(update);
          setHmlQuick({ kind: "running", format, progress: update.progress, message });
          progress.update(update.progress, progressT(message.key, message.values), update.phase);
        },
      });
      if (controller.signal.aborted || run !== hmlRunRef.current) return;
      const outputName = `${stripExtension(file.name)}-compat.${format}`;
      const verification = format === "hwp" && result.verification ? t("hwpEditor.verified") : "";
      downloadBlob(new Blob([copyArrayBuffer(result.bytes)], { type: mimeTypeFor(format) }), outputName);
      setHmlQuick({
        kind: "success",
        format,
        outputName,
        contentLoss: result.contentLoss,
        verified: Boolean(result.verification),
      });
      progress.succeed(progressT("hwpEditor.downloadStarted", { name: outputName, verification }));
    } catch (error) {
      if (controller.signal.aborted || run !== hmlRunRef.current) return;
      const code = error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string"
        ? (error as { code: string }).code
        : "";
      const messageKey: ProgressMessageKey = code === "ENCRYPTED"
        ? "hwpEditor.hmlEncrypted"
        : code === "PARSE_FAILED"
          ? "hwpEditor.hmlParseFailed"
          : code === "VERIFICATION_FAILED"
            ? "hwpEditor.verificationFailed"
            : code === "RUNTIME_UNAVAILABLE"
              ? "hwpEditor.hmlRuntimeUnavailable"
              : "hwpEditor.hmlExportFailed";
      const message: HmlQuickMessage = { key: messageKey };
      setHmlQuick({ kind: "error", format, code: code || "EXPORT_FAILED", message });
      progress.fail(progressT(messageKey));
    } finally {
      if (hmlAbortRef.current === controller) hmlAbortRef.current = undefined;
      if (run === hmlRunRef.current) {
        hmlConvertingRef.current = false;
        setHmlConverting(false);
      }
    }
  };

  const openHmlEditor = () => {
    if (!file || !isHmlFile(file) || hmlConverting || openingDocument || printingPdf) return;
    if (loadedStudioFileRef.current === file && editorRef.current) {
      setDocumentOpen(true);
      return;
    }
    void openDocument(file);
  };

  const saveHmlAsPdf = () => {
    if (!file || !isHmlFile(file) || hmlConverting || openingDocument || printingPdf) return;
    if (loadedStudioFileRef.current === file && editorRef.current) {
      setDocumentOpen(true);
      void printPdf(true);
      return;
    }
    void openDocument(file, undefined, false, true);
  };

  const exportDocument = async (format: ExportFormat) => {
    if (!documentOpen || exporting) return;
    setExporting(format);
    progressCopyRef.current.clear();
    progress.start(progressT("hwpEditor.exporting", { format: format.toUpperCase() }));
    try {
      const editor = await getEditor();
      if (format === "hml") {
        const state = await editor.getHmlSaveState();
        setHmlSaveState(state);
        if (!state.hmlSavable) {
          const reasons = state.blockers.map((item) => item.message).filter(Boolean).slice(0, 3).join(" · ");
          throw new Error(reasons || progressT("hwpEditor.hmlUnavailable"));
        }
      }

      let verificationMessage = "";
      if (format === "hwp") {
        const verification = await editor.exportHwpVerify();
        if (!verification.recovered || verification.pageCountBefore !== verification.pageCountAfter) {
          throw new Error(progressT("hwpEditor.verificationFailed"));
        }
        verificationMessage = t("hwpEditor.verified");
      }

      const bytes = format === "hwp"
        ? await editor.exportHwp()
        : format === "hwpx"
          ? await editor.exportHwpx()
          : await editor.exportHml();
      const outputName = `${stripExtension(documentName || "worklazy-document")}-${t("hwpEditor.editedSuffix")}.${format}`;
      downloadBlob(new Blob([copyArrayBuffer(bytes)], { type: mimeTypeFor(format) }), outputName);
      try {
        await editor.notifySaved(outputName);
      } catch {
        // 구버전 Studio는 저장 완료 통지를 지원하지 않을 수 있다. 다운로드 결과는 유효하다.
      }
      progress.succeed(progressT("hwpEditor.downloadStarted", { name: outputName, verification: verificationMessage }));
    } catch (error) {
      progress.fail(normalizeEditorError(error, progressT, i18n.resolvedLanguage === "en"));
    } finally {
      setExporting(undefined);
    }
  };

  const printPdf = async (documentAlreadyOpen = false) => {
    if ((!documentOpen && !documentAlreadyOpen) || printingPdf || exporting) return;
    setPrintingPdf(true); setPrintError(false);
    progressCopyRef.current.clear();
    progress.start(progressT("hwpEditor.printingPdf"));
    try {
      const editor = await getEditor();
      const result = await editor.commands.execute("file:print-to-pdf", {}, { allowDialog: true });
      if (!result?.ok) throw new Error("print-unavailable");
      progress.succeed(progressT("hwpEditor.pdfPrintStarted"));
    } catch {
      setPrintError(true);
      progress.fail(progressT("hwpEditor.pdfPrintUnavailable"));
    } finally {
      setPrintingPdf(false);
    }
  };

  const progressToneClass = progress.status === "error"
    ? "text-destructive"
    : progress.status === "running" || progress.status === "waiting"
      ? "text-orange-600 dark:text-orange-300"
      : undefined;
  const hmlQuickContentLoss = hmlQuick?.kind === "success" ? hmlQuick.contentLoss : undefined;

  return (
    <UtilityPage
      toolId="hwp-editor"
      adState={focusWorkspace || documentOpen || initializationFailed ? "unavailable" : !editorReady || hmlConverting || openingDocument || progress.status === "running" || progress.status === "waiting" ? "pending" : "ready"}
      flush={documentOpen}
      className={documentOpen ? "relative z-20 m-0 flex h-dvh w-full max-w-none flex-col overflow-hidden bg-background p-2 [animation:none] max-[820px]:p-0" : undefined}
    >
      {recovery && <UtilityNotice kind="warning" role="status" className="mb-4 shrink-0 flex-col items-start gap-2" data-handoff-recovery>
        <p>{ht(recovery.files.length ? "handoff.partial" : "handoff.notReceived", { count: recovery.files.length })}</p>
        <ul className="max-w-full break-all">{recovery.files.map((file, index) => <li key={index}>{file.name}</li>)}</ul>
        <div className="flex flex-wrap gap-2">
          {!!recovery.files.length && <Button type="button" variant="outline" onClick={() => {
            for (const file of recovery.files) downloadBlob(file, file.name);
            setTimeout(dismissRecovery, 0);
          }}>{ht("handoff.downloadReceived")}</Button>}
          <Button type="button" variant="ghost" onClick={dismissRecovery}>{ht("handoff.close")}</Button>
        </div>
      </UtilityNotice>}
      {!documentOpen && <>
        <PageHeader intro={!documentOpen && <ToolIntro toolId="hwp-editor" guideSlug="hwpEditor" />} eyebrow="HWP EDITOR" title={t("hwpEditor.title")} description={t("hwpEditor.description")}>
          <PrivacyBanner compact />
        </PageHeader>

        <SectionCard step={1} title={t("hwpEditor.openTitle")} description={t("hwpEditor.openDescription")}>
          <div className="mb-3 flex flex-wrap gap-2">
            <Button className="min-h-10 rounded-xl bg-orange-700 px-4 text-sm font-bold text-white shadow-md shadow-orange-700/20 hover:bg-orange-800 focus-visible:ring-3 focus-visible:ring-ring/40" data-testid="hwp-new-doc" type="button" disabled={creatingBlank || progress.status === "running" || openingDocument || hmlConverting} onClick={() => void createBlankDocument()}>
              <FilePlus2 size={17} className="shrink-0" /> {creatingBlank ? t("hwpEditor.creatingBlankDocument") : t("hwpEditor.newDocument")}
            </Button>
          </div>
          <FileDropZone files={files} onFiles={selectFiles} accept=".hwp,.hwpx,.hml,application/x-hwp,application/xml,text/xml" hint={t("hwpEditor.dropHint")} accent="orange" />
          <FileList files={files} onRemove={() => { loadedStudioFileRef.current = undefined; resetHmlQuickState(); if (pendingOpen.current) cancelOpen(); else setFiles([]); }} accent="orange" />
          {file && isHmlFile(file) && (
            <section data-testid="hml-quick-actions-card" className="mt-[11px] min-w-0 rounded-2xl border border-orange-500/25 bg-orange-500/5 p-4" aria-label={t("hwpEditor.hmlQuickTitle")}>
              <h3 className="m-0 text-sm font-bold text-foreground">{t("hwpEditor.hmlQuickTitle")}</h3>
              <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
                <Button data-testid="hml-quick-save-hwp" type="button" disabled={hmlConverting || openingDocument || printingPdf} className="h-auto max-w-full min-h-10 shrink rounded-xl bg-orange-700 px-4 py-2.5 text-left text-sm leading-snug font-bold whitespace-normal text-white shadow-md shadow-orange-700/20 hover:bg-orange-800 focus-visible:ring-3 focus-visible:ring-ring/40" onClick={() => void convertHml("hwp")}>
                  <Download size={16} className="shrink-0" /> {t("hwpEditor.hmlSaveHwp")}
                </Button>
                <Button data-testid="hml-quick-save-hwpx" type="button" variant="secondary" disabled={hmlConverting || openingDocument || printingPdf} className="h-auto max-w-full min-h-10 shrink rounded-xl px-4 py-2.5 text-left text-sm leading-snug font-bold whitespace-normal" onClick={() => void convertHml("hwpx")}>
                  <Download size={16} className="shrink-0" /> {t("hwpEditor.hmlSaveHwpx")}
                </Button>
              </div>
              <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
                <Button data-testid="hml-quick-save-pdf" type="button" variant="secondary" disabled={hmlConverting || openingDocument || printingPdf} className="h-auto max-w-full min-h-10 shrink rounded-xl px-4 py-2.5 text-left text-sm leading-snug font-bold whitespace-normal" onClick={saveHmlAsPdf}>
                  <Printer size={16} className="shrink-0" /> {t("hwpEditor.hmlSavePdf")}
                </Button>
                <Button data-testid="hml-quick-open-editor" type="button" variant="secondary" disabled={hmlConverting || openingDocument || printingPdf} className="h-auto max-w-full min-h-10 shrink rounded-xl px-4 py-2.5 text-left text-sm leading-snug font-bold whitespace-normal" onClick={openHmlEditor}>
                  <FolderOpen size={16} className="shrink-0" /> {t("hwpEditor.hmlOpenEditor")}
                </Button>
              </div>
              <p className="mt-2 mb-0 text-xs text-muted-foreground">{t("hwpEditor.hmlSavePdfNote")}</p>
              {hmlQuick?.kind === "running" && <p data-testid="hml-quick-status" role="status" aria-live="polite" className="mt-3 mb-0 text-sm font-medium text-orange-700 dark:text-orange-300">{t(hmlQuick.message.key, hmlQuick.message.values)}</p>}
              {hmlQuick?.kind === "error" && <p data-testid="hml-quick-error" role="alert" className="mt-3 mb-0 text-sm font-bold text-destructive">{t(hmlQuick.message.key, hmlQuick.message.values)}</p>}
              {hmlQuick?.kind === "success" && hmlQuickContentLoss && (
                <div className="mt-3 flex flex-col gap-2">
                  <span data-testid="hml-content-loss-badge" className={cn("inline-flex w-fit items-center rounded-full px-2.5 py-1 text-xs font-bold", hmlQuickContentLoss.count === 0 ? "bg-green-600/10 text-green-700 dark:text-green-300" : "bg-amber-500/15 text-amber-800 dark:text-amber-200")}>
                    {hmlQuickContentLoss.count === 0 ? t("hwpEditor.contentLossNone") : t("hwpEditor.contentLossNotices", { count: hmlQuickContentLoss.count })}
                  </span>
                  {hmlQuickContentLoss.count > 0 && (
                    <details className="rounded-xl border border-border bg-card px-3 py-2 text-sm">
                      <summary className="cursor-pointer font-semibold text-foreground">{t("hwpEditor.contentLossDetails")}</summary>
                      <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
                        {hmlQuickContentLoss.losses.map((loss, index) => (
                          <li key={`${loss.code}-${loss.path}-${index}`}>
                            <strong className="text-foreground">{formatContentLossTerm(loss.subject)}</strong>
                            {loss.path ? <span> · {loss.path}</span> : null}
                            <span> — {formatContentLossTerm(loss.reason)}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              )}
              {hmlQuick?.kind === "success" && !hmlQuickContentLoss && (
                <p data-testid="hml-quick-status" role="status" aria-live="polite" className="mt-3 mb-0 text-sm font-medium text-orange-700 dark:text-orange-300">
                  {t("hwpEditor.downloadStarted", { name: hmlQuick.outputName, verification: hmlQuick.verified ? t("hwpEditor.verified") : "" })}
                </p>
              )}
            </section>
          )}
          {file && !isHmlFile(file) && editorReady && (
            <div className="mt-[11px] flex flex-wrap items-center gap-2 max-[620px]:[&>*]:w-full">
              <PrimaryButton accent="orange" loading={progress.status === "running"} onClick={() => void openDocument(file)}><RefreshCw size={18} /> {t("hwpEditor.reopen")}</PrimaryButton>
            </div>
          )}
        </SectionCard>

        <OperationProgress {...progress} message={localizeProgress(progress.message)} logs={progress.logs.map((entry) => ({ ...entry, message: localizeProgress(entry.message) }))} accent="blue" title={t("hwpEditor.logTitle")} compact={!file} quietSuccess={!file && progress.status === "success"} />
      </>}

      <SectionCard step={2} title={t("hwpEditor.editorTitle")} description={documentOpen ? t("hwpEditor.documentSummary", { name: documentName || t("hwpEditor.document"), count: pageCount }) : t("hwpEditor.editorHint")} className={documentOpen ? "!m-0 flex h-full flex-col !gap-0 overflow-hidden !rounded-2xl !border-0 !bg-card !p-0 shadow-xl [backdrop-filter:none] [&>.ui-section-heading]:hidden max-[820px]:!rounded-none" : "!mt-0 mb-[15px]"}>
        {documentOpen && <div className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-3 bg-card py-[7px] pr-2.5 pl-[13px] min-[821px]:pr-[133px] max-[620px]:min-h-[94px] max-[620px]:flex-col max-[620px]:items-stretch max-[620px]:gap-1.5 max-[620px]:p-[7px]" data-testid="hwp-focus-toolbar">
          <div className="flex min-w-0 items-center gap-[9px] text-orange-600 max-[620px]:min-h-[31px] max-[620px]:px-1 dark:text-orange-300" data-testid="hwp-focus-document">
            <FileText size={18} />
            <span className="flex min-w-0 flex-col gap-0.5"><strong className="max-w-[360px] overflow-hidden text-ellipsis whitespace-nowrap text-sm text-foreground max-[620px]:max-w-60">{documentName || t("hwpEditor.hwpDocument")}</strong><small aria-live="polite" className={cn("text-xs tabular-nums text-muted-foreground", progressToneClass)}>{t("hwpEditor.pageCount", { count: pageCount })} · {progress.status === "running" || progress.status === "waiting" || progress.status === "error" ? localizeProgress(progress.message) : t("hwpEditor.editing")}</small></span>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-1.5" data-testid="hwp-focus-actions">
            <Button className="h-9 rounded-xl px-[11px] text-[13px] font-bold" variant="secondary" type="button" onClick={() => setDocumentOpen(false)}><X size={16} /> {t("hwpEditor.toolScreen")}</Button>
            <label className="relative inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-secondary px-[11px] text-[13px] font-bold whitespace-nowrap text-secondary-foreground transition-colors hover:bg-muted has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/40"><FolderOpen size={16} /> {t("hwpEditor.anotherDocument")}
              <FileInput className="sr-only" data-testid="hwp-focus-open" type="file" accept=".hwp,.hwpx,.hml,application/x-hwp,application/xml,text/xml" onChange={(event) => { const next = Array.from(event.currentTarget.files || []); event.currentTarget.value = ""; selectFiles(next); }} />
            </label>
            <Button className="h-9 rounded-xl bg-orange-700 px-[11px] text-[13px] font-bold text-white shadow-md shadow-orange-700/20 hover:bg-orange-800" data-testid="hwp-save" title={t("hwpEditor.saveHwpCompatHint")} aria-label={`${t("hwpEditor.saveHwp")} · ${t("hwpEditor.saveHwpCompatHint")}`} type="button" disabled={Boolean(exporting)} onClick={() => void exportDocument("hwp")}><Download size={16} /> {exporting === "hwp" ? t("hwpEditor.saving") : t("hwpEditor.saveHwp")}</Button>
            <Button className="h-9 rounded-xl px-[11px] text-[13px] font-bold" variant="secondary" type="button" disabled={Boolean(exporting)} onClick={() => void exportDocument("hwpx")}><Download size={16} /> HWPX</Button>
            <Button className="h-9 rounded-xl px-[11px] text-[13px] font-bold" variant="secondary" type="button" disabled={Boolean(exporting) || hmlSaveState?.hmlSavable === false} onClick={() => void exportDocument("hml")}><Download size={16} /> HML</Button>
            <Button className="h-9 rounded-xl px-[11px] text-[13px] font-bold" variant="secondary" type="button" data-testid="hwp-save-pdf" disabled={Boolean(exporting) || printingPdf} onClick={() => void printPdf()}><Printer size={16} /> {printingPdf ? t("hwpEditor.printingPdf") : t("hwpEditor.printPdf")}</Button>
          </div>
        </div>}
        {documentOpen && printError && <UtilityNotice className="mx-2.5 mb-2 shrink-0" kind="error" role="alert">{t("hwpEditor.pdfPrintUnavailable")}</UtilityNotice>}
        {!documentOpen && <div className="mb-[11px] flex items-start gap-[9px] rounded-xl bg-orange-500/10 px-3 py-2.5 text-orange-700 dark:text-orange-300">
          <FileCheck2 className="mt-px shrink-0" size={18} />
          <span className="flex flex-col gap-[3px]"><strong className="text-[13px] text-foreground">{t("hwpEditor.studioTitle")}</strong><small className="text-[13px] leading-5 text-muted-foreground">{t("hwpEditor.studioDescription")}</small></span>
        </div>}
        <div data-file-drop-frame-scope ref={containerRef} className={cn("h-[clamp(680px,78vh,980px)] w-full overflow-hidden rounded-2xl border border-border bg-[#f4f5f7] shadow-[0_16px_42px_rgba(30,35,50,.12)] empty:relative empty:bg-[linear-gradient(145deg,var(--muted),var(--card))] empty:after:absolute empty:after:inset-0 empty:after:grid empty:after:place-items-center empty:after:text-sm empty:after:font-bold empty:after:text-muted-foreground empty:after:content-[attr(data-loading-label)] [&>iframe]:block [&>iframe]:h-full [&>iframe]:w-full [&>iframe]:border-0 [&>iframe]:bg-white max-[620px]:h-[max(620px,78vh)] max-[620px]:rounded-lg dark:border-white/15 dark:shadow-[0_20px_50px_rgba(0,0,0,.38)]", documentOpen && "h-auto min-h-0 flex-1 rounded-none border-0 border-t border-border shadow-none max-[620px]:h-auto max-[620px]:rounded-none")} data-loading-label={t("hwpEditor.loading")} data-testid="hwp-editor-shell" role="group" aria-label={t("hwpEditor.editorLabel")} />
        {documentOpen && <RhwpVersionNotice mode="editor" compact />}
      </SectionCard>

      {!documentOpen && <ToolGuideWrapper slug="hwpEditor" />}
      {!documentOpen && <RhwpVersionNotice mode="editor" />}
    </UtilityPage>
  );
}

function isHmlFile(file: File) {
  return /\.hml$/i.test(file.name);
}

function stripExtension(name: string) {
  return name.replace(/\.[^.]+$/, "");
}

function mimeTypeFor(format: ExportFormat) {
  if (format === "hwp") return "application/x-hwp";
  if (format === "hwpx") return "application/vnd.hancom.hwpx";
  return "application/xml";
}

function copyArrayBuffer(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}


function normalizeEditorError(error: unknown, t: ProgressTranslate, english: boolean) {
  const message = error instanceof Error ? error.message : String(error);
  if (/timeout|initialization|connect/i.test(message)) return t("hwpEditor.connectionError");
  if (/password|비밀번호|암호/i.test(message)) return t("hwpEditor.passwordError");
  if (/unsaved|저장되지|cancel/i.test(message)) return t("hwpEditor.unsavedError");
  return message && !(english && /[가-힣]/.test(message)) ? message : t("hwpEditor.operationError");
}
