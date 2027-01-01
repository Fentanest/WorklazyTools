import { FileEdit, FileSpreadsheet, FileUp, Presentation } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  hasDocumentHandoff,
  purgeExpiredDocumentHandoffs,
  takeDocumentHandoff,
} from "../../app/documentHandoff";
import { PersistentHandoffError, purgeExpired } from "../../app/persistentHandoff";
import { useUnsavedWorkGuard } from "../../app/toolState";
import { OperationProgress } from "../../components/OperationProgress";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { FileDropZone, FileList } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { UtilityNotice } from "../../components/UtilitySurface";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { localizedPath } from "../../i18n/languages";
import { useAppLanguage, useLocalizedPath } from "../../i18n/routing";
import { cn } from "../../lib/utils";
import {
  connectCraftOfficeFrame,
  CRAFT_OFFICE_APPS,
  craftAppForExtension,
  craftIframeUrl,
  isCraftDesktopSupported,
  purgeLegacyOfficeCaches,
  syncWordCraftLanguagePreference,
  type CraftOfficeApp,
  type CraftOfficeSession,
  type CraftSavePayload,
} from "./craftOfficeBridge";
import { verifySavedCraftOoxmlBytes } from "./craftFileValidation";
import { editorError, officeDropzoneHint } from "./OfficeEditorCopy.tsx";
import {
  computeAssetDownloadPercent,
  formatOfficeBytes,
  isOfficeFocusMode,
  isSupportedOfficeFile,
  OFFICE_ACCEPT,
  unsupportedOfficeFileMessage,
  type EditorState,
} from "./officeEditorHelpers.ts";
import { OfficeEditorToolbar } from "./OfficeEditorToolbar.tsx";
import {
  connectOfficeTrack1Frame,
  fileExtension,
  isLegacyOfficeExtension,
  isMobileOrTouchViewport,
  isTrack1Extension,
  mimeTypeForExtension,
  outputFileNameFor,
  track1EngineFor,
  track1PathFor,
  type OfficeTrack1Session,
  type Track1CsvMeta,
  type Track1Engine,
} from "./officeTrack1Bridge";
import {
  formatTrack1LossItems,
  scanOfficeTrack1Loss,
  type Track1LossItemId,
} from "./officeTrack1LossScanner";
import { takePendingOfficeFile } from "./pendingOfficeFile";
import { useOfficeHandoffReceiver } from "./useOfficeHandoffReceiver";

type AppView = "landing" | "track1" | "craft" | "mobile-legacy";
type BlankFormat = "docx" | "xlsx" | "pptx";

interface Track1Request {
  id: number;
  engine: Track1Engine;
  src: string;
  fileName: string;
  file?: File;
  blank: boolean;
  restoreDirty?: boolean;
  restoreModified?: boolean;
}

interface CraftRequest {
  id: number;
  app: CraftOfficeApp;
  src: string;
  language: "ko" | "en";
  file: File;
  initialDirty?: boolean;
}

interface SwitchedFromTrack1Snapshot {
  file: File;
  hadUnsavedEdits: boolean;
  modifiedSinceOpen: boolean;
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function isAwaitingOfficeIsolationReload(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  if (window.crossOriginIsolated !== false) return false;
  if (!document.querySelector('meta[name="worklazy-office-isolation"]')) return false;
  if (!window.isSecureContext || !("serviceWorker" in navigator)) return false;
  try {
    const script = document.querySelector<HTMLScriptElement>('script[data-worklazy-office-isolation][src]');
    if (script) {
      const reloadKey = `worklazy_coi_reload:${new URL(script.src, window.location.href).pathname}`;
      const reloadTarget = `${window.location.pathname}${window.location.search}`;
      const used = sessionStorage.getItem(reloadKey);
      if (used === reloadTarget || used === `chunk:${reloadTarget}`) return false;
    }
  } catch {
    return false;
  }
  return true;
}

function formatCsvEncodingLabel(encoding: string): string {
  if (/^euc-kr$/i.test(encoding)) return "CP949";
  return encoding.toUpperCase();
}

function mimeTypeForSavedFileName(fileName: string): string {
  const ext = fileExtension(fileName);
  if (ext === "docx") return mimeTypeForExtension("docx");
  if (ext === "xlsx") return mimeTypeForExtension("xlsx");
  if (ext === "pptx") return mimeTypeForExtension("pptx");
  if (ext === "pdf") return "application/pdf";
  return "application/octet-stream";
}

function replaceFileNameExtension(fileName: string, nextExt: string): string {
  const base = fileName.replace(/\s*\(imported\)(?=\.[^.]+$|$)/i, "").replace(/\.[^.]+$/, "") || "document";
  return `${base}.${nextExt}`;
}

function craftSwitchToolbarLabel(app: CraftOfficeApp, language: "ko" | "en"): string {
  const meta = CRAFT_OFFICE_APPS[app];
  return language === "en"
    ? `Switch to desktop advanced editor (charts, pivots, exact layout · ~${meta.approxDownloadMb} MB${meta.betaEnglishMenu ? " · Beta" : ""})`
    : `PC 고급 편집으로 전환 (차트·피벗·정밀 레이아웃 · 약 ${meta.approxDownloadMb} MB)${meta.betaEnglishMenu ? " (베타 · 영문 메뉴 · 한글 본문 지원)" : ""}`;
}

function craftLossSwitchLabel(app: CraftOfficeApp, language: "ko" | "en"): string {
  const meta = CRAFT_OFFICE_APPS[app];
  return language === "en"
    ? `Switch to desktop advanced editor (~${meta.approxDownloadMb} MB${meta.betaEnglishMenu ? " · Beta" : ""})`
    : `PC 고급 편집으로 전환 (약 ${meta.approxDownloadMb} MB${meta.betaEnglishMenu ? " · 베타 · 영문 메뉴 · 한글 본문 지원" : ""})`;
}

function gridcraftCompatibilityNotice(extension: string, language: "ko" | "en"): string | undefined {
  if (extension === "xls") {
    return language === "en"
      ? "Legacy Excel (.xls) compatibility — Values, formulas, cell formatting, merges, and data validation are imported, while charts, pictures, comments, and some objects may be omitted. Saves and downloads in .xlsx format."
      : "구형 엑셀(.xls) 호환 안내 — 값·수식·셀 서식·병합·데이터 유효성 검사를 불러오며 차트·그림·메모 등 일부 개체는 제외될 수 있습니다. 저장 시 .xlsx 형식으로 내려받습니다.";
  }
  if (extension === "ods") {
    return language === "en"
      ? "ODS compatibility — Imports saved result values only; formulas are converted to their cached values and formatting, charts, and images are omitted. Saves and downloads in .xlsx format."
      : "ODS 호환 안내 — 저장된 계산 결과값 위주로 불러오며 수식(결과값으로 변환)·셀 서식·차트·이미지는 제외됩니다. 저장 시 .xlsx 형식으로 내려받습니다.";
  }
  if (extension === "xlsb") {
    return language === "en"
      ? "Excel binary (.xlsb) compatibility — Some advanced objects, macros, and format-specific features may be omitted. Saves and downloads in .xlsx format."
      : "바이너리 엑셀(.xlsb) 호환 안내 — 일부 고급 개체·매크로·전용 서식은 제외될 수 있으며, 저장 시 .xlsx 형식으로 내려받습니다.";
  }
  return undefined;
}

function mobileLegacyTools(extension: string): Array<{ path: string; ko: string; en: string }> {
  if (extension === "doc") {
    return [
      { path: "/tools/table-extractor", ko: "표 엑셀 추출기", en: "Table extractor" },
      { path: "/tools/pdf-converter/document-to-pdf", ko: "문서 → PDF", en: "Document → PDF" },
      { path: "/tools/document-compare", ko: "문서 비교", en: "Document compare" },
    ];
  }
  if (extension === "xls") {
    return [
      { path: "/tools/excel-merger", ko: "엑셀 합치기", en: "Excel merger" },
      { path: "/tools/excel-cleaner", ko: "엑셀 클리너", en: "Excel cleaner" },
      { path: "/tools/document-markdown", ko: "문서 → Markdown", en: "Document → Markdown" },
      { path: "/tools/pdf-converter/document-to-pdf", ko: "문서 → PDF", en: "Document → PDF" },
    ];
  }
  if (extension === "xlsb") {
    return [
      { path: "/tools/excel-merger", ko: "엑셀 합치기", en: "Excel merger" },
      { path: "/tools/excel-cleaner", ko: "엑셀 클리너", en: "Excel cleaner" },
    ];
  }
  if (extension === "ppt") {
    return [{ path: "/tools/pdf-converter/document-to-pdf", ko: "문서 → PDF", en: "Document → PDF" }];
  }
  return [];
}

export function OfficeEditorAppPage() {
  const language = useAppLanguage();
  const normalizedLang: "ko" | "en" = language === "en" ? "en" : "ko";
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  const landingPath = useLocalizedPath("/tools/office-editor");
  const [view, setView] = useState<AppView>("landing");
  const [file, setFile] = useState<File>();
  const fileRef = useRef<File | undefined>(undefined);
  const originalFileRef = useRef<File | undefined>(undefined);
  const lastSavedTrack1FileRef = useRef<File | undefined>(undefined);
  const lastBlankRef = useRef<{ format: BlankFormat; fileName: string } | undefined>(undefined);
  const latestFileRef = useRef<File | undefined>(undefined);
  const [state, setState] = useState<EditorState>("idle");
  const stateRef = useRef<EditorState>("idle");
  const [error, setError] = useState<string>();
  const [elapsed, setElapsed] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [track1Dirty, setTrack1Dirty] = useState(false);
  const track1DirtyRef = useRef(false);
  const track1ModifiedSinceOpenRef = useRef(false);
  const track1DirectFromOriginalRef = useRef(false);
  const [craftDirty, setCraftDirty] = useState(false);
  const craftDirtyRef = useRef(false);
  const craftDirtyMutationSeqRef = useRef(0);
  const activeCraftSaveSeqRef = useRef<number | null>(null);
  const switchedFromTrack1Ref = useRef<SwitchedFromTrack1Snapshot | undefined>(undefined);
  const [switchedFromTrack1, setSwitchedFromTrack1] = useState<SwitchedFromTrack1Snapshot | undefined>(undefined);
  const [track1LossItems, setTrack1LossItems] = useState<Track1LossItemId[]>([]);
  const [track1CsvMeta, setTrack1CsvMeta] = useState<Track1CsvMeta | undefined>(undefined);
  const [track1Engine, setTrack1Engine] = useState<Track1Engine>();
  const [craftApp, setCraftApp] = useState<CraftOfficeApp>();
  const [track1Request, setTrack1Request] = useState<Track1Request>();
  const [craftRequest, setCraftRequest] = useState<CraftRequest>();
  const [mobileLegacyExtension, setMobileLegacyExtension] = useState<string>();

  const sessionRef = useRef<OfficeTrack1Session | undefined>(undefined);
  const craftSessionRef = useRef<CraftOfficeSession | undefined>(undefined);
  const craftControllerRef = useRef<AbortController | undefined>(undefined);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const craftIframeRef = useRef<HTMLIFrameElement>(null);
  const escapeTargetRef = useRef<HTMLAnchorElement>(null);
  const sequenceRef = useRef(0);
  const dragDepth = useRef(0);
  const savingLockRef = useRef(false);
  const switchingLockRef = useRef(false);
  const wordcraftReloadingLangRef = useRef(false);
  const saveRef = useRef<() => void>(() => {});
  const openPickerRef = useRef<() => void>(() => {});
  const openFileFlowRef = useRef<(nextFile: File) => void>(() => {});
  const bootFileReceivedRef = useRef(false);
  const pendingFileCheckedRef = useRef(false);
  const legacyCachePurgedRef = useRef(false);
  const progressUiRef = useRef(-1);
  const operation = useOperationProgress();

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const updateTrack1Dirty = useCallback((dirty: boolean) => {
    track1DirtyRef.current = dirty;
    setTrack1Dirty(dirty);
  }, []);

  const updateCraftDirty = useCallback((dirty: boolean) => {
    craftDirtyRef.current = dirty;
    setCraftDirty(dirty);
  }, []);

  const clearSwitchedFromTrack1 = useCallback(() => {
    switchedFromTrack1Ref.current = undefined;
    setSwitchedFromTrack1(undefined);
  }, []);

  useUnsavedWorkGuard("office-editor", track1Dirty || craftDirty, {
    kind: "edits",
    scopePath: "/tools/office-editor/app",
  });

  const resetDrag = useCallback(() => {
    dragDepth.current = 0;
    setDragging(false);
  }, []);

  useEffect(() => {
    const onWindowLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) resetDrag();
    };
    window.addEventListener("dragleave", onWindowLeave);
    window.addEventListener("drop", resetDrag);
    return () => {
      window.removeEventListener("dragleave", onWindowLeave);
      window.removeEventListener("drop", resetDrag);
    };
  }, [resetDrag]);

  useEffect(() => {
    if (state !== "preparing" && state !== "opening" && state !== "downloading") return;
    const started = Date.now();
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - started) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [state]);

  useEffect(() => () => {
    craftControllerRef.current?.abort();
    craftSessionRef.current?.close();
    sessionRef.current?.close();
  }, []);

  const stopTrack1 = useCallback(() => {
    sessionRef.current?.close();
    sessionRef.current = undefined;
    setTrack1Request(undefined);
    setTrack1LossItems([]);
    setTrack1CsvMeta(undefined);
  }, []);

  const stopCraft = useCallback(() => {
    activeCraftSaveSeqRef.current = null;
    const activeController = craftControllerRef.current;
    craftControllerRef.current = undefined;
    activeController?.abort();
    craftSessionRef.current?.close();
    craftSessionRef.current = undefined;
    setCraftRequest(undefined);
  }, []);

  const startTrack1File = useCallback((
    nextFile: File,
    extension: string,
    options?: { restoreDirty?: boolean; restoreModified?: boolean; directFromOriginal?: boolean },
  ) => {
    bootFileReceivedRef.current = true;
    stopTrack1();
    stopCraft();
    setCraftApp(undefined);
    track1DirectFromOriginalRef.current = Boolean(
      options?.directFromOriginal
      && extension !== "csv"
      && !options?.restoreDirty
      && !options?.restoreModified
      && nextFile === originalFileRef.current,
    );
    track1ModifiedSinceOpenRef.current = Boolean(options?.restoreModified || options?.restoreDirty);
    if (!options?.restoreModified && !options?.restoreDirty) {
      lastSavedTrack1FileRef.current = undefined;
    }
    updateTrack1Dirty(false);
    updateCraftDirty(false);
    setError(undefined);
    setExportingPdf(false);
    fileRef.current = nextFile;
    latestFileRef.current = nextFile;
    setFile(nextFile);
    const engine = track1EngineFor(extension as "docx" | "xlsx" | "csv" | "pptx");
    const src = track1PathFor(engine, import.meta.env.BASE_URL, normalizedLang);
    setTrack1Engine(engine);
    setView("track1");
    setState("opening");
    setTrack1Request({
      id: ++sequenceRef.current,
      engine,
      src,
      fileName: nextFile.name,
      file: nextFile,
      blank: false,
      restoreDirty: options?.restoreDirty,
      restoreModified: options?.restoreModified,
    });
  }, [normalizedLang, stopCraft, stopTrack1, updateCraftDirty, updateTrack1Dirty]);

  const startTrack1Blank = useCallback((format: BlankFormat) => {
    bootFileReceivedRef.current = true;
    stopTrack1();
    stopCraft();
    setCraftApp(undefined);
    clearSwitchedFromTrack1();
    track1DirectFromOriginalRef.current = false;
    track1ModifiedSinceOpenRef.current = true;
    lastSavedTrack1FileRef.current = undefined;
    updateTrack1Dirty(false);
    updateCraftDirty(false);
    setError(undefined);
    setExportingPdf(false);
    const names: Record<"ko" | "en", Record<BlankFormat, string>> = {
      ko: { docx: "새 워드 문서.docx", xlsx: "새 엑셀 시트.xlsx", pptx: "새 프레젠테이션.pptx" },
      en: { docx: "New Word document.docx", xlsx: "New Excel sheet.xlsx", pptx: "New presentation.pptx" },
    };
    const fileName = names[normalizedLang][format];
    const synthetic = new File([], fileName, { type: mimeTypeForExtension(format) });
    originalFileRef.current = undefined;
    lastBlankRef.current = { format, fileName };
    fileRef.current = synthetic;
    latestFileRef.current = synthetic;
    setFile(synthetic);
    const engine = track1EngineFor(format);
    const src = track1PathFor(engine, import.meta.env.BASE_URL, normalizedLang);
    setTrack1Engine(engine);
    setView("track1");
    setState("opening");
    setTrack1Request({
      id: ++sequenceRef.current,
      engine,
      src,
      fileName,
      blank: true,
    });
  }, [clearSwitchedFromTrack1, normalizedLang, stopCraft, stopTrack1, updateCraftDirty, updateTrack1Dirty]);

  const startCraftFile = useCallback((
    nextFile: File,
    app: CraftOfficeApp,
    options?: { initialDirty?: boolean; langOverride?: "ko" | "en" },
  ) => {
    bootFileReceivedRef.current = true;
    activeCraftSaveSeqRef.current = null;
    stopTrack1();
    stopCraft();
    setTrack1Engine(undefined);
    track1DirectFromOriginalRef.current = false;
    updateTrack1Dirty(false);
    updateCraftDirty(Boolean(options?.initialDirty));
    setError(undefined);
    setExportingPdf(false);
    fileRef.current = nextFile;
    latestFileRef.current = nextFile;
    setFile(nextFile);
    const targetLang = options?.langOverride ?? normalizedLang;
    const src = craftIframeUrl(app, import.meta.env.BASE_URL, targetLang);
    setCraftApp(app);
    setView("craft");
    setState("downloading");
    setElapsed(0);
    setCraftRequest({
      id: ++sequenceRef.current,
      app,
      src,
      language: targetLang,
      file: nextFile,
      initialDirty: options?.initialDirty,
    });
  }, [normalizedLang, stopCraft, stopTrack1, updateCraftDirty, updateTrack1Dirty]);

  const returnToTrack1FromCraft = useCallback(() => {
    const snapshot = switchedFromTrack1Ref.current;
    if (!snapshot) return;
    stopCraft();
    setCraftApp(undefined);
    clearSwitchedFromTrack1();
    const ext = fileExtension(snapshot.file.name);
    const resolvedExt = isTrack1Extension(ext) ? ext : "xlsx";
    startTrack1File(snapshot.file, resolvedExt, {
      restoreDirty: snapshot.hadUnsavedEdits,
      restoreModified: snapshot.modifiedSinceOpen,
      directFromOriginal: false,
    });
  }, [clearSwitchedFromTrack1, startTrack1File, stopCraft]);

  const openFileFlow = useCallback((nextFile: File) => {
    if (!isSupportedOfficeFile(nextFile)) {
      const message = unsupportedOfficeFileMessage(nextFile, normalizedLang);
      setError(message);
      operation.fail(message);
      return;
    }
    const busy = view === "track1"
      ? track1DirtyRef.current
      : view === "craft" && craftDirtyRef.current;
    if (
      busy &&
      !window.confirm(
        L(
          "현재 문서의 변경 내용을 저장했는지 확인해 주세요. 다른 문서를 여시겠어요?",
          "Make sure you saved changes to the current document. Open another document?",
        ),
      )
    ) {
      return;
    }
    bootFileReceivedRef.current = true;
    const extension = fileExtension(nextFile.name);
    clearSwitchedFromTrack1();
    updateCraftDirty(false);
    originalFileRef.current = nextFile;
    lastSavedTrack1FileRef.current = undefined;
    latestFileRef.current = nextFile;
    fileRef.current = nextFile;
    setFile(nextFile);
    setMobileLegacyExtension(undefined);
    lastBlankRef.current = undefined;

    if (isTrack1Extension(extension)) {
      startTrack1File(nextFile, extension, { directFromOriginal: extension !== "csv" });
      return;
    }

    if (isLegacyOfficeExtension(extension) && isMobileOrTouchViewport()) {
      stopTrack1();
      stopCraft();
      setCraftApp(undefined);
      setTrack1Engine(undefined);
      updateTrack1Dirty(false);
      updateCraftDirty(false);
      setExportingPdf(false);
      setView("mobile-legacy");
      setMobileLegacyExtension(extension);
      setState("idle");
      setError(undefined);
      operation.reset();
      return;
    }

    const app = craftAppForExtension(extension);
    if (app) {
      if (!isCraftDesktopSupported()) {
        stopTrack1();
        stopCraft();
        setTrack1Engine(undefined);
        setCraftApp(app);
        setView("craft");
        const message = L(
          "현재 브라우저에서 그래픽 가속(WebGPU 또는 WebGL2)을 사용할 수 없어 PC 고급 편집기를 시작할 수 없습니다. 최신 데스크톱 브라우저에서 하드웨어 가속을 켠 뒤 다시 시도해 주세요.",
          "Graphics acceleration (WebGPU or WebGL2) is unavailable in this browser, so the desktop advanced editor cannot start. Enable hardware acceleration in a modern desktop browser and try again.",
        );
        setError(message);
        setState("error");
        operation.fail(message);
        return;
      }
      startCraftFile(nextFile, app);
    }
  }, [
    L,
    clearSwitchedFromTrack1,
    normalizedLang,
    operation,
    startCraftFile,
    startTrack1File,
    stopCraft,
    stopTrack1,
    updateCraftDirty,
    updateTrack1Dirty,
    view,
  ]);

  openFileFlowRef.current = openFileFlow;

  const handleExternalCraftSave = useCallback((payload: CraftSavePayload) => {
    if (payload.name.toLowerCase().endsWith(".pdf")) {
      const mimeType = mimeTypeForSavedFileName(payload.name);
      downloadBlob(new Blob([payload.bytes], { type: mimeType }), payload.name);
      operation.succeed(L("PDF를 내려받았습니다.", "The PDF was downloaded."));
      return;
    }
    const activeApp = craftSessionRef.current?.app ?? craftApp;
    if (!activeApp) return;
    const seqAtArrival = craftDirtyMutationSeqRef.current;
    void (async () => {
      try {
        if (!payload.verified) {
          await verifySavedCraftOoxmlBytes(activeApp, payload.name, payload.bytes);
        }
        const targetFormat = CRAFT_OFFICE_APPS[activeApp].track1Format;
        const outputName = replaceFileNameExtension(payload.name, targetFormat);
        if (payload.verified && payload.name !== outputName) {
          await verifySavedCraftOoxmlBytes(activeApp, outputName, payload.bytes);
        }
        const mimeType = mimeTypeForSavedFileName(outputName);
        downloadBlob(new Blob([payload.bytes], { type: mimeType }), outputName);
        const updatedFile = new File([payload.bytes], outputName, { type: mimeType });
        fileRef.current = updatedFile;
        latestFileRef.current = updatedFile;
        setFile(updatedFile);
        lastSavedTrack1FileRef.current = updatedFile;
        track1DirectFromOriginalRef.current = false;
        track1ModifiedSinceOpenRef.current = true;
        const hasPostSnapshotEdit =
          Boolean(payload.dirtyAfterSnapshot) || craftDirtyMutationSeqRef.current !== seqAtArrival;
        updateCraftDirty(hasPostSnapshotEdit);
        clearSwitchedFromTrack1();
        operation.succeed(L("저장한 파일을 내려받았습니다.", "The saved file was downloaded."));
      } catch (reason) {
        const message = editorError(reason, normalizedLang);
        setError(message);
        operation.fail(message);
      }
    })();
  }, [L, clearSwitchedFromTrack1, craftApp, normalizedLang, operation, updateCraftDirty]);

  useEffect(() => {
    if (view !== "craft" || !craftRequest) return;
    const frame = craftIframeRef.current;
    if (!frame) return;

    let active = true;
    const controller = new AbortController();
    craftControllerRef.current = controller;
    progressUiRef.current = -1;
    setError(undefined);
    setState("downloading");
    const meta = CRAFT_OFFICE_APPS[craftRequest.app];
    operation.start(
      L(
        `PC 고급 편집 화면을 준비하고 있습니다 (첫 실행 약 ${meta.approxDownloadMb} MB)…`,
        `Preparing the desktop advanced editor (~${meta.approxDownloadMb} MB on first use)…`,
      ),
    );

    let session: CraftOfficeSession | undefined;
    void (async () => {
      try {
        const connected = await connectCraftOfficeFrame(frame, {
          app: craftRequest.app,
          baseUrl: import.meta.env.BASE_URL,
          src: craftRequest.src,
          language: craftRequest.language,
          signal: controller.signal,
          onDirty: (dirty) => {
            if (!active) return;
            if (dirty) {
              craftDirtyMutationSeqRef.current += 1;
              updateCraftDirty(true);
              return;
            }
            if (
              activeCraftSaveSeqRef.current !== null
              && craftDirtyMutationSeqRef.current > activeCraftSaveSeqRef.current
            ) {
              return;
            }
            updateCraftDirty(false);
          },
          onRequestSave: () => {
            if (!active) return;
            saveRef.current();
          },
          onExternalSave: (payload) => {
            if (!active) return;
            handleExternalCraftSave(payload);
          },
          onFailed: (detail) => {
            if (!active) return;
            const msg = editorError(new Error(detail), normalizedLang);
            setError(msg);
            if (
              (detail !== "save-failed" && detail !== "office-save-verification-failed")
              || stateRef.current !== "editing"
            ) {
              setState("error");
            }
            operation.fail(msg);
          },
          onProgress: ({ loadedBytes, totalBytes }) => {
            if (!active || stateRef.current !== "downloading") return;
            const percent = computeAssetDownloadPercent(loadedBytes, totalBytes);
            if (progressUiRef.current === percent) return;
            progressUiRef.current = percent;
            operation.updateCurrent(
              percent,
              L(
                `편집기 파일 내려받는 중 · ${formatOfficeBytes(loadedBytes)} / ${formatOfficeBytes(totalBytes)}`,
                `Downloading editor files · ${formatOfficeBytes(loadedBytes)} / ${formatOfficeBytes(totalBytes)}`,
              ),
            );
          },
          onEscapeFocus: () => {
            escapeTargetRef.current?.focus();
          },
          onUnexpectedNavigate: () => {
            if (!active) return;
            operation.updateCurrent(
              operation.progress,
              L("외부 페이지 이동을 차단하고 편집 화면을 유지했습니다.", "Blocked external navigation and kept the editor active."),
            );
          },
        });

        if (!active || controller.signal.aborted) {
          connected.close();
          return;
        }
        session = connected;
        craftSessionRef.current = connected;
        setState("opening");
        setElapsed(0);
        operation.update(
          92,
          L(`${craftRequest.file.name} 문서를 여는 중…`, `Opening ${craftRequest.file.name}…`),
        );
        await connected.openFile(craftRequest.file);
        if (!active) return;
        updateCraftDirty(Boolean(craftRequest.initialDirty));
        clearSwitchedFromTrack1();
        setState("editing");
        operation.succeed(
          L(`${craftRequest.file.name} 문서를 열었습니다.`, `${craftRequest.file.name} is open.`),
        );
      } catch (reason) {
        if (!active || controller.signal.aborted) return;
        const msg = editorError(reason, normalizedLang);
        setError(msg);
        setState("error");
        operation.fail(msg);
      } finally {
        if (craftControllerRef.current === controller) {
          craftControllerRef.current = undefined;
        }
      }
    })();

    return () => {
      active = false;
      activeCraftSaveSeqRef.current = null;
      controller.abort();
      if (craftControllerRef.current === controller) {
        craftControllerRef.current = undefined;
      }
      session?.close();
      if (craftSessionRef.current) {
        craftSessionRef.current.close();
        craftSessionRef.current = undefined;
      }
    };
  }, [craftRequest, view]);

  useEffect(() => {
    if (view !== "craft" || !craftRequest) return;
    if (craftRequest.language === normalizedLang) return;

    if (craftRequest.app === "gridcraft") {
      craftSessionRef.current?.setLanguage(normalizedLang);
      return;
    }

    if (craftRequest.app === "wordcraft") {
      syncWordCraftLanguagePreference(normalizedLang);
      if (wordcraftReloadingLangRef.current) return;
      if (state === "editing" && craftSessionRef.current) {
        wordcraftReloadingLangRef.current = true;
        const activeSession = craftSessionRef.current;
        const currentFile = fileRef.current ?? craftRequest.file;
        const wasDirty = craftDirtyRef.current;
        void (async () => {
          let nextFile = currentFile;
          try {
            const saved = await activeSession.saveBytes({ format: "docx", fileName: currentFile.name });
            const outputName = replaceFileNameExtension(currentFile.name, "docx");
            nextFile = new File([saved.bytes], outputName, {
              type: mimeTypeForSavedFileName(outputName),
            });
            lastSavedTrack1FileRef.current = nextFile;
            track1DirectFromOriginalRef.current = false;
            track1ModifiedSinceOpenRef.current = true;
          } catch {
            nextFile = currentFile;
          }
          startCraftFile(nextFile, "wordcraft", {
            initialDirty: wasDirty,
            langOverride: normalizedLang,
          });
        })().finally(() => {
          wordcraftReloadingLangRef.current = false;
        });
        return;
      }
      if (state === "downloading" || state === "preparing" || state === "opening") {
        startCraftFile(fileRef.current ?? craftRequest.file, "wordcraft", {
          initialDirty: craftRequest.initialDirty,
          langOverride: normalizedLang,
        });
      }
    }
  }, [craftRequest, normalizedLang, startCraftFile, state, view]);

  useEffect(() => {
    if (view !== "track1" || !track1Request) return;
    const frame = iframeRef.current;
    if (!frame) return;
    let active = true;
    const abort = new AbortController();
    updateTrack1Dirty(false);
    setTrack1LossItems([]);
    setTrack1CsvMeta(undefined);
    setError(undefined);
    setState("opening");
    operation.start(L("편집 화면을 준비하고 있습니다.", "Preparing the editor."));

    if (!track1Request.blank && track1Request.file) {
      const ext = fileExtension(track1Request.fileName);
      if (ext === "xlsx" || ext === "pptx") {
        void scanOfficeTrack1Loss(track1Request.file)
          .then((items) => {
            if (active) setTrack1LossItems(items);
          })
          .catch(() => undefined);
      }
    }

    const sessionPromise = connectOfficeTrack1Frame(frame, {
      engine: track1Request.engine,
      src: track1Request.src,
      language: normalizedLang,
      signal: abort.signal,
      onDirty: (dirty) => {
        if (!active) return;
        if (dirty) {
          track1DirectFromOriginalRef.current = false;
          track1ModifiedSinceOpenRef.current = true;
        }
        updateTrack1Dirty(dirty);
      },
      onRequestSave: () => saveRef.current(),
      onRequestOpen: () => openPickerRef.current(),
    });
    sessionPromise
      .then(async (session) => {
        if (!active) {
          session.close();
          return;
        }
        sessionRef.current = session;
        try {
          if (track1Request.blank) {
            track1ModifiedSinceOpenRef.current = true;
            await session.createBlank(track1Request.fileName);
          } else if (track1Request.file) {
            const loaded = await session.loadFile(track1Request.file);
            if (!active) return;
            if (fileExtension(track1Request.fileName) === "csv" && loaded?.csvMeta) {
              setTrack1CsvMeta(loaded.csvMeta);
            }
          }
          if (!active) return;
          if (track1Request.restoreModified || track1Request.restoreDirty) {
            track1ModifiedSinceOpenRef.current = true;
          }
          updateTrack1Dirty(Boolean(track1Request.restoreDirty));
          updateCraftDirty(false);
          setState("editing");
          operation.succeed(
            L(`${track1Request.fileName} 문서를 열었습니다.`, `${track1Request.fileName} is open.`),
          );
        } catch {
          if (!active) return;
          setTrack1LossItems([]);
          setTrack1CsvMeta(undefined);
          const message = L(
            "문서를 열지 못했습니다. 지원 형식인지, 파일이 손상되지 않았는지 확인해 주세요.",
            "The document could not be opened. Check that the format is supported and the file is not damaged.",
          );
          setError(message);
          setState("error");
          operation.fail(message);
        }
      })
      .catch(() => {
        if (!active) return;
        const message = L(
          "편집 화면을 열지 못했습니다. 다시 시도해 주세요.",
          "Could not open the editor. Please try again.",
        );
        setError(message);
        setState("error");
        operation.fail(message);
      });
    return () => {
      active = false;
      abort.abort();
      sessionPromise.then((session) => session.close()).catch(() => undefined);
      if (sessionRef.current) {
        sessionRef.current.close();
        sessionRef.current = undefined;
      }
    };
  }, [track1Request]);

  useEffect(() => {
    if (view !== "track1" || !sessionRef.current) return;
    sessionRef.current.setLanguage(normalizedLang);
  }, [normalizedLang, view]);

  useOfficeHandoffReceiver("office-editor", {
    kind: "inspection",
    invalidate: () => {},
    receive: (entry, context) => {
      const incoming = entry.files[0];
      if (!incoming || context.signal.aborted) {
        return {
          status: "rejected",
          accepted: [],
          rejected: incoming ? [{ file: incoming, reasonCode: "closed" }] : [],
        };
      }
      if (!isSupportedOfficeFile(incoming)) {
        const message = unsupportedOfficeFileMessage(incoming, normalizedLang);
        setError(message);
        operation.fail(message);
        return {
          status: "rejected",
          accepted: [],
          rejected: [{ file: incoming, reasonCode: "unsupported" }],
        };
      }
      bootFileReceivedRef.current = true;
      openFileFlowRef.current(incoming);
      return { status: "accepted", accepted: [incoming], rejected: [] };
    },
  });

  useEffect(() => {
    if (!legacyCachePurgedRef.current) {
      legacyCachePurgedRef.current = true;
      void purgeLegacyOfficeCaches();
    }
  }, []);

  useEffect(() => {
    if (pendingFileCheckedRef.current) return;
    let cancelled = false;
    const consumeBootFile = () => {
      if (pendingFileCheckedRef.current) return;
      pendingFileCheckedRef.current = true;
      void Promise.resolve().then(() => purgeExpired()).catch(() => undefined);
      void Promise.resolve().then(() => purgeExpiredDocumentHandoffs()).catch(() => undefined);

      if (hasDocumentHandoff("office-editor")) {
        void takeDocumentHandoff<{ file: File }>("office-editor")
          .then((payload) => {
            if (cancelled || bootFileReceivedRef.current) return;
            if (payload?.file) {
              bootFileReceivedRef.current = true;
              openFileFlowRef.current(payload.file);
            }
          })
          .catch(() => {
            if (cancelled || bootFileReceivedRef.current) return;
            const message = L(
              "이전에 선택한 파일을 가져오지 못했습니다. 아래 영역에서 파일을 다시 선택해 주세요.",
              "The previously selected file could not be retrieved. Choose it again below.",
            );
            setError(message);
            setView("landing");
            setState("error");
            operation.fail(message);
          });
        return;
      }

      void Promise.resolve()
        .then(() => takePendingOfficeFile())
        .then((pendingFile) => {
          if (cancelled || bootFileReceivedRef.current) return;
          if (pendingFile) {
            bootFileReceivedRef.current = true;
            openFileFlowRef.current(pendingFile);
          }
        })
        .catch((reason) => {
          if (cancelled || bootFileReceivedRef.current) return;
          const message =
            reason instanceof PersistentHandoffError && reason.code === "blocked"
              ? L(
                  "다른 탭의 오피스 편집 화면을 닫은 뒤 아래에서 파일을 다시 선택하세요.",
                  "Close the Office editor in other tabs, then choose your file again below.",
                )
              : L(
                  "이전에 선택한 파일을 가져오지 못했습니다. 아래 영역에서 파일을 다시 선택해 주세요.",
                  "The previously selected file could not be retrieved. Choose it again below.",
                );
          setError(message);
          setView("landing");
          setState("error");
          operation.fail(message);
        });
    };

    if (isAwaitingOfficeIsolationReload()) {
      const fallbackTimer = window.setTimeout(consumeBootFile, 3_000);
      return () => {
        cancelled = true;
        window.clearTimeout(fallbackTimer);
      };
    }

    consumeBootFile();
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async () => {
    if (savingLockRef.current) return;
    if (view === "track1") {
      const session = sessionRef.current;
      if (!session || state !== "editing") return;
      savingLockRef.current = true;
      setError(undefined);
      setState("saving");
      operation.start(L("변경 내용을 저장하는 중…", "Saving changes…"));
      try {
        const bytes = await session.exportBytes();
        const currentName = fileRef.current?.name ?? "document.docx";
        const extension = fileExtension(currentName);
        const outputExtension: "docx" | "xlsx" | "pptx" =
          extension === "docx" ? "docx" : extension === "pptx" ? "pptx" : "xlsx";
        const outputName = outputFileNameFor(currentName, extension);
        const mimeType = mimeTypeForExtension(outputExtension);
        const savedFile = new File([bytes], outputName, { type: mimeType });
        lastSavedTrack1FileRef.current = savedFile;
        track1DirectFromOriginalRef.current = false;
        track1ModifiedSinceOpenRef.current = true;
        session.markSaved();
        downloadBlob(new Blob([bytes], { type: mimeType }), outputName);
        updateTrack1Dirty(false);
        const message =
          extension === "csv"
            ? L("CSV 내용을 XLSX 파일로 저장해 내려받았습니다.", "Saved the CSV content as an XLSX file.")
            : L("저장한 파일을 내려받았습니다.", "The saved file was downloaded.");
        setState("editing");
        operation.succeed(message);
      } catch {
        const message = L(
          "변경 내용을 저장하지 못했습니다. 현재 페이지를 닫지 말고 다시 시도해 주세요.",
          "The changes could not be saved. Keep this page open and try again.",
        );
        setError(message);
        setState("editing");
        operation.fail(message);
      } finally {
        savingLockRef.current = false;
      }
      return;
    }

    const craftSession = craftSessionRef.current;
    if (!craftSession || view !== "craft" || state !== "editing") return;
    savingLockRef.current = true;
    const seqBeforeSave = craftDirtyMutationSeqRef.current;
    activeCraftSaveSeqRef.current = seqBeforeSave;
    setError(undefined);
    setState("saving");
    operation.start(L("변경 내용을 저장하는 중…", "Saving changes…"));
    try {
      const targetFormat = CRAFT_OFFICE_APPS[craftSession.app].track1Format;
      const currentName = fileRef.current?.name ?? `document.${targetFormat}`;
      const origExt = fileExtension(currentName);
      const saved = await craftSession.saveBytes({
        format: targetFormat,
        fileName: currentName,
      });
      const outputName = replaceFileNameExtension(currentName, targetFormat);
      if (!saved.verified || saved.name !== outputName) {
        await verifySavedCraftOoxmlBytes(craftSession.app, outputName, saved.bytes);
      }
      const savedExt = targetFormat;
      const mimeType = mimeTypeForSavedFileName(outputName);
      const savedFile = new File([saved.bytes], outputName, { type: mimeType });
      fileRef.current = savedFile;
      latestFileRef.current = savedFile;
      setFile(savedFile);
      lastSavedTrack1FileRef.current = savedFile;
      track1DirectFromOriginalRef.current = false;
      track1ModifiedSinceOpenRef.current = true;
      downloadBlob(new Blob([saved.bytes], { type: mimeType }), outputName);
      const hasPostSnapshotEdit =
        Boolean(saved.dirtyAfterSnapshot) || craftDirtyMutationSeqRef.current !== seqBeforeSave;
      updateCraftDirty(hasPostSnapshotEdit);
      clearSwitchedFromTrack1();
      setState("editing");
      const converted = Boolean(origExt && origExt !== savedExt);
      operation.succeed(
        converted
          ? L(
              `원본 .${origExt.toUpperCase()} 문서를 ${savedExt.toUpperCase()} 형식(${outputName})으로 변환해 저장하고 내려받았습니다.`,
              `Converted and saved the .${origExt.toUpperCase()} document as ${savedExt.toUpperCase()} (${outputName}).`,
            )
          : L("저장한 파일을 내려받았습니다.", "The saved file was downloaded."),
      );
    } catch (reason) {
      const message = editorError(reason, normalizedLang);
      setError(message);
      setState("editing");
      operation.fail(message);
    } finally {
      activeCraftSaveSeqRef.current = null;
      savingLockRef.current = false;
    }
  };

  const exportPdf = async () => {
    const craftSession = craftSessionRef.current;
    if (!craftSession || view !== "craft" || state !== "editing" || exportingPdf) return;
    setError(undefined);
    setExportingPdf(true);
    setState("saving");
    operation.start(
      L(
        "최신 변경 내용을 반영해 PDF를 만드는 중…",
        "Creating a PDF with the latest changes…",
      ),
    );
    try {
      const currentName = fileRef.current?.name ?? "document";
      const pdfName = replaceFileNameExtension(currentName, "pdf");
      const pdf = await craftSession.exportPdf(pdfName);
      downloadBlob(new Blob([pdf.bytes], { type: "application/pdf" }), pdf.name || pdfName);
      operation.succeed(L("PDF를 내려받았습니다.", "The PDF was downloaded."));
    } catch (reason) {
      const message = editorError(reason, normalizedLang);
      setError(message);
      operation.fail(message);
    } finally {
      setState("editing");
      setExportingPdf(false);
    }
  };

  const switchToCraft = async () => {
    if (switchingLockRef.current || view !== "track1" || state !== "editing" || !isCraftDesktopSupported()) return;
    const currentFile = fileRef.current;
    if (!currentFile) return;
    const targetApp = craftAppForExtension(currentFile.name);
    if (!targetApp) return;

    switchingLockRef.current = true;
    try {
      setError(undefined);
      const flushed = sessionRef.current
        ? await sessionRef.current.flushState().catch(() => ({ dirty: track1DirtyRef.current }))
        : { dirty: track1DirtyRef.current };
      if (flushed.dirty) {
        updateTrack1Dirty(true);
        track1ModifiedSinceOpenRef.current = true;
      }
      const wasDirty = track1DirtyRef.current || flushed.dirty;
      const currentExtension = fileExtension(currentFile.name);
      const canReuseOriginalBytes =
        track1DirectFromOriginalRef.current
        && !wasDirty
        && !track1ModifiedSinceOpenRef.current
        && Boolean(originalFileRef.current)
        && currentFile === originalFileRef.current
        && currentExtension !== "csv";

      let fileToOpen = canReuseOriginalBytes ? originalFileRef.current : undefined;
      if (!fileToOpen) {
        const session = sessionRef.current;
        if (!session) return;
        setState("saving");
        operation.start(L("현재 편집 내용을 준비하는 중…", "Preparing the current edits…"));
        try {
          const bytes = await session.exportBytes();
          const outputExtension: "docx" | "xlsx" | "pptx" =
            currentExtension === "docx" ? "docx" : currentExtension === "pptx" ? "pptx" : "xlsx";
          const outputName = outputFileNameFor(currentFile.name, currentExtension);
          fileToOpen = new File([bytes], outputName, { type: mimeTypeForExtension(outputExtension) });
          lastSavedTrack1FileRef.current = fileToOpen;
        } catch {
          const message = L(
            "현재 문서를 고급 편집 형식으로 준비하지 못했습니다. 다시 시도해 주세요.",
            "Could not prepare the current document for the advanced editor. Please try again.",
          );
          setError(message);
          setState("editing");
          operation.fail(message);
          return;
        }
      }

      const snapshot: SwitchedFromTrack1Snapshot = {
        file: fileToOpen,
        hadUnsavedEdits: wasDirty,
        modifiedSinceOpen: !canReuseOriginalBytes || wasDirty || track1ModifiedSinceOpenRef.current,
      };
      switchedFromTrack1Ref.current = snapshot;
      setSwitchedFromTrack1(snapshot);

      startCraftFile(fileToOpen, targetApp, { initialDirty: wasDirty });
    } finally {
      switchingLockRef.current = false;
    }
  };

  const switchToTrack1 = async () => {
    if (switchingLockRef.current || view !== "craft" || state !== "editing") return;
    const craftSession = craftSessionRef.current;
    if (!craftSession) return;
    const confirmed = window.confirm(
      L(
        "빠른 편집으로 전환하면 차트·피벗·고급 서식 등 일부 요소가 단순화되거나 제외될 수 있습니다. 현재 편집 내용을 빠른 편집으로 가져오시겠어요?",
        "Switching to the quick editor may simplify or omit some elements such as charts, pivot tables, and advanced formatting. Bring your current edits into the quick editor?",
      ),
    );
    if (!confirmed) return;

    switchingLockRef.current = true;
    setError(undefined);
    setState("saving");
    operation.start(
      L(
        "현재 편집 내용을 빠른 편집 형식으로 가져오는 중…",
        "Bringing current edits into the quick editor…",
      ),
    );
    try {
      const targetFormat = CRAFT_OFFICE_APPS[craftSession.app].track1Format;
      const currentName = fileRef.current?.name ?? `document.${targetFormat}`;
      const saved = await craftSession.saveBytes({
        format: targetFormat,
        fileName: currentName,
      });
      const nextName = replaceFileNameExtension(currentName, targetFormat);
      const nextFile = new File([saved.bytes], nextName, {
        type: mimeTypeForExtension(targetFormat),
      });
      const wasDirty = craftDirtyRef.current;
      lastSavedTrack1FileRef.current = nextFile;
      clearSwitchedFromTrack1();
      startTrack1File(nextFile, targetFormat, {
        restoreDirty: wasDirty,
        restoreModified: true,
        directFromOriginal: false,
      });
    } catch {
      const message = L(
        "현재 편집 내용을 빠른 편집 형식으로 가져오지 못했습니다. 현재 화면에서 편집을 계속하거나 먼저 저장해 주세요.",
        "Could not bring the current edits into the quick editor. Continue editing here or save the file first.",
      );
      setError(message);
      setState("editing");
      operation.fail(message);
    } finally {
      switchingLockRef.current = false;
    }
  };

  const handleCancelDownload = () => {
    if (switchedFromTrack1Ref.current) {
      returnToTrack1FromCraft();
      return;
    }
    stopCraft();
    setCraftApp(undefined);
    updateCraftDirty(false);
    setError(undefined);
    setView("landing");
    setState("idle");
    operation.reset();
  };

  const downloadRecoveryCopy = () => {
    const snapshot = switchedFromTrack1Ref.current;
    if (!snapshot) return;
    downloadBlob(snapshot.file, snapshot.file.name);
  };

  const chooseFile = (nextFile: File) => openFileFlow(nextFile);

  const dropDisabled = state === "opening" || state === "saving";

  saveRef.current = () => {
    void save();
  };
  openPickerRef.current = () => {
    if (dropDisabled) return;
    document.querySelector<HTMLInputElement>('[data-testid="office-file-picker"]')?.click();
  };

  useEffect(() => {
    if ((view !== "track1" && view !== "craft") || state !== "editing") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state, view]);

  const retry = () => {
    if (view === "track1") {
      if (lastBlankRef.current) {
        startTrack1Blank(lastBlankRef.current.format);
      } else if (lastSavedTrack1FileRef.current) {
        const extension = fileExtension(lastSavedTrack1FileRef.current.name);
        if (isTrack1Extension(extension)) {
          startTrack1File(lastSavedTrack1FileRef.current, extension, {
            restoreModified: true,
            directFromOriginal: false,
          });
        }
      } else if (originalFileRef.current) {
        const extension = fileExtension(originalFileRef.current.name);
        if (isTrack1Extension(extension)) {
          startTrack1File(originalFileRef.current, extension, {
            directFromOriginal: extension !== "csv",
          });
        }
      }
      return;
    }
    if (view === "mobile-legacy") return;
    const retryFile = fileRef.current ?? originalFileRef.current;
    const targetApp = craftApp ?? (retryFile ? craftAppForExtension(retryFile.name) : undefined);
    if (retryFile && targetApp && isCraftDesktopSupported()) {
      startCraftFile(retryFile, targetApp, { initialDirty: craftDirtyRef.current });
    }
  };

  useEffect(() => {
    if (dropDisabled) resetDrag();
  }, [dropDisabled, resetDrag]);

  const focusMode = isOfficeFocusMode(state) && (view === "craft" || view === "track1");
  const setAppFocusMode = useCallback(
    (mode: string) => window.dispatchEvent(new CustomEvent("worklazy-focus", { detail: mode })),
    [],
  );
  useEffect(() => {
    setAppFocusMode(focusMode ? "editor" : "standard");
    return () => {
      setAppFocusMode("standard");
    };
  }, [focusMode, setAppFocusMode]);

  const mobileGuideTools = mobileLegacyExtension ? mobileLegacyTools(mobileLegacyExtension) : [];
  const craftDesktopSupported = isCraftDesktopSupported();
  const targetCraftAppForCurrentFile = file ? craftAppForExtension(file.name) : undefined;
  const showSwitchToCraft =
    view === "track1" && state === "editing" && craftDesktopSupported && Boolean(targetCraftAppForCurrentFile);
  const switchToCraftLabel = targetCraftAppForCurrentFile
    ? craftSwitchToolbarLabel(targetCraftAppForCurrentFile, normalizedLang)
    : "";
  const showSwitchToTrack1 = view === "craft" && state === "editing" && Boolean(craftApp);
  const showCancelLoading =
    view === "craft" && (state === "downloading" || state === "preparing" || state === "opening");
  const showCanvasShell = view === "craft" || view === "track1";
  const formattedLossItems =
    track1LossItems.length > 0 ? formatTrack1LossItems(track1LossItems, normalizedLang) : "";
  const activeCraftBetaEnglishMenu = Boolean(craftApp && CRAFT_OFFICE_APPS[craftApp].betaEnglishMenu);
  const craftSourceExtension = craftRequest ? fileExtension(craftRequest.file.name) : "";
  const gridcraftCompatMessage =
    view === "craft" && craftApp === "gridcraft" && state !== "error"
      ? gridcraftCompatibilityNotice(craftSourceExtension, normalizedLang)
      : undefined;

  return (
    <div
      data-tool-page="office-editor-app"
      data-ad-unavailable="true"
      data-focus-mode={focusMode ? "true" : "false"}
      className={cn(
        "mx-auto w-full max-w-[1440px] relative",
        focusMode
          ? "fixed inset-y-0 right-0 left-[280px] z-20 m-0 flex h-dvh w-auto max-w-none flex-col overflow-hidden bg-background p-2 [animation:none] max-[1020px]:left-[250px] max-[820px]:inset-0 max-[820px]:z-[60] max-[820px]:p-0"
          : "pt-[61px] pb-[52px] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-500 max-[820px]:pt-[calc(104px+env(safe-area-inset-top))] max-[820px]:pb-[calc(92px+env(safe-area-inset-bottom))]",
      )}
      data-file-drop-frame-scope
      onDragEnterCapture={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        dragDepth.current++;
        if (!dropDisabled) setDragging(true);
      }}
      onDragLeaveCapture={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        dragDepth.current--;
        if (dragDepth.current <= 0 || !event.relatedTarget) resetDrag();
      }}
      onDragOverCapture={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        if (dragDepth.current === 0) {
          dragDepth.current = 1;
          if (!dropDisabled) setDragging(true);
        }
      }}
      onDropCapture={(event) => {
        if (event.dataTransfer.types.includes("Files")) resetDrag();
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = dropDisabled ? "none" : "copy";
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        if ((event.target as Element).closest('[data-ui-part="drop-target"]')) return;
        event.preventDefault();
        if (!dropDisabled && event.dataTransfer.files[0]) chooseFile(event.dataTransfer.files[0]);
      }}
    >
      <OfficeEditorToolbar
        landingPath={landingPath}
        escapeTargetRef={escapeTargetRef}
        file={file}
        state={state}
        operationMessage={operation.message}
        dropDisabled={dropDisabled}
        focusMode={focusMode}
        exportingPdf={exportingPdf}
        mode={view}
        track1Dirty={track1Dirty}
        craftDirty={craftDirty}
        craftBetaEnglishMenu={activeCraftBetaEnglishMenu}
        showSwitchToCraft={showSwitchToCraft}
        switchToCraftLabel={switchToCraftLabel}
        onSwitchToCraft={() => void switchToCraft()}
        showSwitchToTrack1={showSwitchToTrack1}
        onSwitchToTrack1={() => void switchToTrack1()}
        showCancelLoading={showCancelLoading}
        onChooseFile={chooseFile}
        onRetry={retry}
        onSave={() => void save()}
        onExportPdf={() => void exportPdf()}
        onCancelDownload={handleCancelDownload}
      />

      {view === "landing" && (
        <div data-testid="office-app-landing" className="mt-3 grid gap-3">
          <Card className="rounded-2xl p-4">
            <strong className="text-base text-foreground">
              {L(
                "파일을 놓거나 새 문서를 만들어 바로 편집하세요.",
                "Drop a file or create a new document to start editing.",
              )}
            </strong>
            <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
              {L(
                "DOCX · XLSX · CSV · PPTX는 대용량 프로그램 내려받기 없이 브라우저에서 바로 열립니다. DOC · ODT · RTF · XLS · XLSB · ODS · PPT · POTX · PPSX 형식은 이 PC에서 고급 편집 화면(약 14~46MB)으로 열 수 있습니다.",
                "DOCX, XLSX, CSV and PPTX open without a large download in your browser. DOC, ODT, RTF, XLS, XLSB, ODS, PPT, POTX and PPSX open in the desktop advanced editor (~14–46 MB) on this computer.",
              )}
            </p>
            <div className="mt-3 flex flex-wrap gap-2" data-testid="office-app-new-doc-actions">
              <Button
                className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90"
                type="button"
                disabled={dropDisabled}
                data-testid="office-app-new-docx"
                onClick={() => startTrack1Blank("docx")}
              >
                <FileEdit size={16} /> {L("새 워드 문서 (DOCX)", "New Word document (DOCX)")}
              </Button>
              <Button
                className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90"
                type="button"
                disabled={dropDisabled}
                data-testid="office-app-new-xlsx"
                onClick={() => startTrack1Blank("xlsx")}
              >
                <FileSpreadsheet size={16} /> {L("새 엑셀 시트 (XLSX)", "New Excel sheet (XLSX)")}
              </Button>
              <Button
                className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90"
                type="button"
                disabled={dropDisabled}
                data-testid="office-app-new-pptx"
                onClick={() => startTrack1Blank("pptx")}
              >
                <Presentation size={16} /> {L("새 프레젠테이션 (PPTX)", "New presentation (PPTX)")}
              </Button>
            </div>
          </Card>
          <div data-testid="office-app-dropzone">
            <FileDropZone
              files={[]}
              onFiles={(files) => {
                const selected = files.at(-1);
                if (selected) chooseFile(selected);
              }}
              accept={OFFICE_ACCEPT}
              hint={officeDropzoneHint(state, normalizedLang)}
              accent="coral"
              disabled={dropDisabled}
            />
          </div>
        </div>
      )}

      {view === "mobile-legacy" && mobileLegacyExtension && (
        <Card className="mt-3 rounded-2xl p-4" data-testid="office-mobile-legacy-guide">
          <strong className="text-base text-foreground">
            {L(
              `.${mobileLegacyExtension} 형식은 모바일에서 직접 편집할 수 없습니다.`,
              `.${mobileLegacyExtension} files cannot be edited directly on mobile.`,
            )}
          </strong>
          {mobileGuideTools.length > 0 ? (
            <>
              <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
                {L(
                  "모바일에서는 아래 전용 도구를 이용해 주세요. 이 형식을 지원하는 도구만 표시했습니다.",
                  "Use one of the dedicated tools below on mobile. Only tools that support this format are listed.",
                )}
              </p>
              <div className="mt-3 grid gap-2 max-[620px]:grid-cols-1 sm:grid-cols-2">
                {mobileGuideTools.map((tool) => (
                  <a
                    key={tool.path}
                    href={localizedPath(language, tool.path)}
                    className="inline-flex min-h-10 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 px-3 text-sm font-bold text-primary underline-offset-4 hover:underline"
                    data-testid={`office-mobile-legacy-link-${tool.path.split("/").filter(Boolean).join("-")}`}
                  >
                    {L(tool.ko, tool.en)}
                  </a>
                ))}
              </div>
            </>
          ) : (
            <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
              {L(
                "이 형식은 모바일 도구가 없습니다. PC 브라우저에서 열어 주세요.",
                "No mobile tool supports this format. Please open it in a desktop browser.",
              )}
            </p>
          )}
          <p className="mt-3 text-[12px] leading-relaxed text-muted-foreground">
            {L(
              "PC 브라우저에서는 이 형식을 약 14~46MB 고급 편집기로 열 수 있습니다.",
              "In a desktop browser this format opens in the advanced editor (about 14–46 MB download on first use).",
            )}
          </p>
        </Card>
      )}

      {view === "mobile-legacy" && file && (
        <div className="mt-3" data-testid="office-mobile-legacy-file">
          <FileList
            files={[file]}
            onRemove={() => {
              setFile(undefined);
              fileRef.current = undefined;
              latestFileRef.current = undefined;
              setMobileLegacyExtension(undefined);
              setView("landing");
              setState("idle");
            }}
            accent="coral"
          />
        </div>
      )}

      {view === "craft" && state !== "editing" && state !== "saving" && (
        <div className={cn("mb-[13px] shrink-0", focusMode && "mb-2")} data-testid="office-app-dropzone">
          <FileDropZone
            files={[]}
            onFiles={(files) => {
              const selected = files.at(-1);
              if (selected) chooseFile(selected);
            }}
            accept={OFFICE_ACCEPT}
            hint={officeDropzoneHint(state, normalizedLang)}
            accent="coral"
            disabled={dropDisabled}
          />
          {file && (
            <FileList
              files={[file]}
              onRemove={() => {
                if (!dropDisabled) {
                  setFile(undefined);
                  fileRef.current = undefined;
                  latestFileRef.current = undefined;
                }
              }}
              accent="coral"
            />
          )}
        </div>
      )}

      {view === "craft" && activeCraftBetaEnglishMenu && (
        <UtilityNotice className="mb-2 shrink-0" kind="info" data-testid="office-craft-beta-notice">
          <span className="text-[13px] leading-snug">
            {L(
              "고급 프레젠테이션 편집기 (베타 · 영문 메뉴 · 한글 본문 지원) — 상단 메뉴는 영문으로 표시되며 슬라이드 한글 입력·편집·저장과 PDF 내보내기를 지원합니다. 기존 글상자를 클릭해 편집을 시작할 때 첫 글자 입력 전까지 한글이 임시 기호로 보일 수 있으나 입력 및 저장 결과에는 영향이 없습니다.",
              "Advanced presentation editor (Beta) — English menus with full Korean slide editing, saving, and PDF export. When clicking an existing text box to edit, Korean text may briefly appear as placeholder glyphs before the first keystroke, without affecting input or saved files.",
            )}
          </span>
        </UtilityNotice>
      )}

      {gridcraftCompatMessage && (
        <UtilityNotice className="mb-2 shrink-0" kind="info" data-testid="office-craft-compat-notice">
          <span className="text-[13px] leading-snug">{gridcraftCompatMessage}</span>
        </UtilityNotice>
      )}

      {view === "track1" && track1LossItems.length > 0 && (
        <UtilityNotice
          className="mb-2 shrink-0"
          kind="warning"
          data-testid="office-track1-loss-notice"
        >
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] leading-snug">
              {L(
                `감지된 항목(${formattedLossItems}): 빠른 편집기에서 저장하면 위 항목이 제외되거나 단순화됩니다.`,
                `Detected items (${formattedLossItems}): Saving in the quick editor removes or simplifies the items above.`,
              )}
            </span>
            {craftDesktopSupported && targetCraftAppForCurrentFile && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="shrink-0 rounded-lg font-bold"
                data-testid="office-loss-switch-legacy"
                disabled={state !== "editing"}
                onClick={() => void switchToCraft()}
              >
                {craftLossSwitchLabel(targetCraftAppForCurrentFile, normalizedLang)}
              </Button>
            )}
          </div>
        </UtilityNotice>
      )}

      {view === "track1" && track1CsvMeta && (
        <UtilityNotice
          className="mb-2 shrink-0"
          kind="info"
          data-testid="office-track1-csv-notice"
        >
          <span className="text-[13px] leading-snug">
            {L(
              `CSV 열기 (${formatCsvEncodingLabel(track1CsvMeta.encoding)} · ${track1CsvMeta.rowCount.toLocaleString()}행 × ${track1CsvMeta.colCount.toLocaleString()}열) · ${
                track1CsvMeta.leadingZeroCount > 0
                  ? `앞자리 0 값 ${track1CsvMeta.leadingZeroCount.toLocaleString()}건을 텍스트로 보존했습니다.`
                  : "앞자리 0 값은 텍스트로 보존합니다."
              } 저장 시 XLSX 형식으로 내려받습니다.`,
              `CSV loaded (${formatCsvEncodingLabel(track1CsvMeta.encoding)} · ${track1CsvMeta.rowCount.toLocaleString()} rows × ${track1CsvMeta.colCount.toLocaleString()} columns) · ${
                track1CsvMeta.leadingZeroCount > 0
                  ? `Preserved ${track1CsvMeta.leadingZeroCount.toLocaleString()} leading-zero values as text.`
                  : "Leading-zero values are preserved as text."
              } Saves and downloads in XLSX format.`,
            )}
          </span>
        </UtilityNotice>
      )}

      {showCanvasShell && (
        <div
          className={cn(focusMode && "mb-2 shrink-0")}
          hidden={focusMode && state === "editing"}
          data-testid="office-progress-region"
        >
          <OperationProgress
            status={operation.status}
            progress={operation.progress}
            message={
              state === "preparing" || state === "opening" || state === "downloading"
                ? `${operation.message} · ${L(`${elapsed}초 경과`, `${elapsed}s elapsed`)}`
                : operation.message
            }
            logs={operation.logs}
            accent="coral"
            title={L("오피스 편집기 준비 상태", "Office editor preparation")}
          />
        </div>
      )}

      {error && (
        <UtilityNotice
          className={cn("mb-2 shrink-0", !focusMode && "mt-2 mb-0")}
          kind="error"
          role="alert"
        >
          <div className="flex w-full flex-col gap-2">
            <div className="flex flex-col">
              <strong>
                {L(
                  "편집기를 준비하지 못했습니다.",
                  "Could not prepare the editor.",
                )}
              </strong>
              <span>{error}</span>
            </div>
            {view === "craft" && state === "error" && switchedFromTrack1 && (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="rounded-lg bg-primary font-bold text-primary-foreground hover:bg-primary/90"
                  data-testid="office-return-track1"
                  onClick={returnToTrack1FromCraft}
                >
                  {L("빠른 편집으로 돌아가기", "Return to quick editor")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="rounded-lg font-bold"
                  data-testid="office-download-recovery"
                  onClick={downloadRecoveryCopy}
                >
                  {L("현재 편집본 내려받기", "Download current edits")}
                </Button>
              </div>
            )}
          </div>
        </UtilityNotice>
      )}

      <div
        hidden={!showCanvasShell}
        className={cn(
          "relative mt-[13px] min-h-[680px] overflow-hidden rounded-2xl border border-border bg-[#303035] shadow-lg max-[820px]:min-h-[max(560px,calc(100vh-260px))] max-[820px]:rounded-xl max-[620px]:min-h-[max(500px,calc(100vh-330px))]",
          state === "editing" && "min-h-[max(680px,calc(100vh-230px))]",
          focusMode &&
            "mt-0 h-auto min-h-0 flex-1 rounded-[14px] max-[820px]:rounded-none",
          !showCanvasShell && "hidden",
        )}
        data-active={showCanvasShell && state === "editing" ? "true" : "false"}
        data-testid="office-canvas-shell"
      >
        {view === "track1" && (
          <iframe
            ref={iframeRef}
            key={track1Request?.id ?? 0}
            title={L("오피스 빠른 편집 화면", "Office quick editor workspace")}
            className="block h-full min-h-[inherit] w-full border-0 bg-white"
            data-testid="office-track1-frame"
            data-engine={track1Engine}
            referrerPolicy="no-referrer"
          />
        )}
        {view === "craft" && (
          <iframe
            ref={craftIframeRef}
            key={craftRequest?.id ?? 0}
            title={L("PC 고급 문서 편집 화면", "Desktop advanced document editor workspace")}
            className="block h-full min-h-[inherit] w-full border-0 bg-[#e6e6e6]"
            data-testid="office-craft-frame"
            data-app={craftApp}
            allow="fullscreen; clipboard-read; clipboard-write"
            allowFullScreen
            referrerPolicy="no-referrer"
          />
        )}
      </div>

      {view === "track1" && track1Engine === "pptist" && (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/95 px-3 py-2 text-[12px] text-muted-foreground"
          data-testid="office-pptist-license"
        >
          <span>
            {L(
              "이 프레젠테이션 편집기는 PPTist (AGPL-3.0)를 사용합니다.",
              "This presentation editor uses PPTist (AGPL-3.0).",
            )}
          </span>
          <a
            className="font-bold text-primary underline"
            href="https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay"
            target="_blank"
            rel="noopener noreferrer"
          >
            {L("공개 대응 소스", "Public source")}
          </a>
        </div>
      )}

      {!focusMode && view !== "landing" && <ToolGuideWrapper slug="officeEditor" />}

      {dragging && !dropDisabled && (
        <div
          className="pointer-events-none absolute inset-2 z-80 grid place-items-center content-center gap-2.5 rounded-3xl border-3 border-dashed border-primary/50 bg-background/90 text-foreground shadow-2xl backdrop-blur-sm"
          data-testid="office-drop-overlay"
        >
          <FileUp size={36} className="text-primary" />
          <strong className="text-lg">
            {L("여기에 놓아 문서 열기", "Drop to open the document")}
          </strong>
        </div>
      )}
    </div>
  );
}
