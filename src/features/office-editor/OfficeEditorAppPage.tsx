import { purgeExpired, PersistentHandoffError } from "../../app/persistentHandoff";
import { useUnsavedWorkGuard } from "../../app/toolState";
import { FileEdit, FileSpreadsheet, FileUp, Presentation } from "lucide-react";
import { useEffect, useRef, useState, useCallback } from "react";

import { OperationProgress } from "../../components/OperationProgress";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { FileDropZone, FileList } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { UtilityNotice } from "../../components/UtilitySurface";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { useAppLanguage, useLocalizedPath } from "../../i18n/routing";
import { localizedPath } from "../../i18n/languages";
import { cn } from "../../lib/utils";
import { prepareOfficeAssets } from "./officeAssetLoader";
import { OFFICE_EDITOR_FONT_ASSETS } from "./officeAssets";
import { editorError, officeDropzoneHint } from "./OfficeEditorCopy.tsx";
import {
  computeAssetDownloadPercent,
  formatOfficeBytes,
  isOfficeFocusMode,
  isSupportedOfficeFile,
  OFFICE_ACCEPT,
  type EditorState,
} from "./officeEditorHelpers.ts";
import { OfficeEditorToolbar } from "./OfficeEditorToolbar.tsx";
import { launchOfficeRuntime, type OfficeRuntime } from "./officeRuntime";
import { takePendingOfficeFile } from "./pendingOfficeFile";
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

type AppView = "landing" | "track1" | "legacy" | "mobile-legacy";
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

interface LegacyRequest {
  id: number;
  file: File;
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
  if (extension === "ppt") {
    return [{ path: "/tools/pdf-converter/document-to-pdf", ko: "문서 → PDF", en: "Document → PDF" }];
  }
  return [];
}

export function OfficeEditorAppPage() {
  const language = useAppLanguage();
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
  const [error, setError] = useState<string>();
  const [elapsed, setElapsed] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [track1Dirty, setTrack1Dirty] = useState(false);
  const track1DirtyRef = useRef(false);
  const track1ModifiedSinceOpenRef = useRef(false);
  const [legacyHasUnsavedEdits, setLegacyHasUnsavedEdits] = useState(false);
  const switchedFromTrack1Ref = useRef<SwitchedFromTrack1Snapshot | undefined>(undefined);
  const [switchedFromTrack1, setSwitchedFromTrack1] = useState<SwitchedFromTrack1Snapshot | undefined>(undefined);
  const [track1LossItems, setTrack1LossItems] = useState<Track1LossItemId[]>([]);
  const [track1CsvMeta, setTrack1CsvMeta] = useState<Track1CsvMeta | undefined>(undefined);
  const [track1Engine, setTrack1Engine] = useState<Track1Engine>();
  const [track1Request, setTrack1Request] = useState<Track1Request>();
  const [legacyRequest, setLegacyRequest] = useState<LegacyRequest>();
  const [mobileLegacyExtension, setMobileLegacyExtension] = useState<string>();
  const sessionRef = useRef<OfficeTrack1Session | undefined>(undefined);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const sequenceRef = useRef(0);
  const dragDepth = useRef(0);
  const savingLockRef = useRef(false);
  const switchingLockRef = useRef(false);
  const saveRef = useRef<() => void>(() => {});
  const openPickerRef = useRef<() => void>(() => {});

  const updateDirty = useCallback((dirty: boolean) => {
    track1DirtyRef.current = dirty;
    setTrack1Dirty(dirty);
  }, []);

  const clearSwitchedFromTrack1 = useCallback(() => {
    switchedFromTrack1Ref.current = undefined;
    setSwitchedFromTrack1(undefined);
  }, []);

  useUnsavedWorkGuard("office-editor", track1Dirty || legacyHasUnsavedEdits, {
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

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<OfficeRuntime | undefined>(undefined);
  const runtimeTaintedRef = useRef(false);
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const assetUiRef = useRef({ fileNumber: 0, percent: -1 });
  const pendingFileCheckedRef = useRef(false);
  const operation = useOperationProgress();

  useEffect(() => {
    if (state !== "preparing" && state !== "opening" && state !== "downloading") return;
    const started = Date.now();
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - started) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [state]);
  useEffect(() => () => controllerRef.current?.abort(), []);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const preventPageMovement = (event: KeyboardEvent | WheelEvent) =>
      event.preventDefault();
    canvas.addEventListener("keydown", preventPageMovement);
    canvas.addEventListener("wheel", preventPageMovement, { passive: false });
    return () => {
      canvas.removeEventListener("keydown", preventPageMovement);
      canvas.removeEventListener("wheel", preventPageMovement);
    };
  }, []);
  useEffect(() => {
    const canvas = canvasRef.current;
    const shell = canvas?.parentElement;
    if (!canvas || !shell || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    let lastWidth = 0;
    let lastHeight = 0;
    const notifyEditor = (entries: ResizeObserverEntry[]) => {
      const { width, height } = entries[0]?.contentRect ?? {
        width: 0,
        height: 0,
      };
      if (Math.abs(width - lastWidth) < 1 && Math.abs(height - lastHeight) < 1)
        return;
      lastWidth = width;
      lastHeight = height;
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() =>
        window.dispatchEvent(new Event("resize")),
      );
    };
    const observer = new ResizeObserver(notifyEditor);
    observer.observe(shell);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, []);

  const stopTrack1 = useCallback(() => {
    sessionRef.current?.close();
    sessionRef.current = undefined;
    setTrack1Request(undefined);
    setTrack1LossItems([]);
    setTrack1CsvMeta(undefined);
  }, []);

  const startTrack1File = useCallback((
    nextFile: File,
    extension: string,
    options?: { restoreDirty?: boolean; restoreModified?: boolean },
  ) => {
    stopTrack1();
    const activeController = controllerRef.current;
    controllerRef.current = undefined;
    activeController?.abort();
    setLegacyRequest(undefined);
    track1ModifiedSinceOpenRef.current = Boolean(options?.restoreModified || options?.restoreDirty);
    if (!options?.restoreModified && !options?.restoreDirty) {
      lastSavedTrack1FileRef.current = undefined;
    }
    updateDirty(false);
    setError(undefined);
    setExportingPdf(false);
    fileRef.current = nextFile;
    latestFileRef.current = nextFile;
    setFile(nextFile);
    const engine = track1EngineFor(extension as "docx" | "xlsx" | "csv" | "pptx");
    const src = track1PathFor(engine, import.meta.env.BASE_URL, language);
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
  }, [language, stopTrack1, updateDirty]);

  const startTrack1Blank = useCallback((format: BlankFormat) => {
    stopTrack1();
    const activeController = controllerRef.current;
    controllerRef.current = undefined;
    activeController?.abort();
    setLegacyRequest(undefined);
    clearSwitchedFromTrack1();
    setLegacyHasUnsavedEdits(false);
    track1ModifiedSinceOpenRef.current = true;
    lastSavedTrack1FileRef.current = undefined;
    updateDirty(false);
    setError(undefined);
    setExportingPdf(false);
    const names: Record<"ko" | "en", Record<BlankFormat, string>> = {
      ko: { docx: "새 워드 문서.docx", xlsx: "새 엑셀 시트.xlsx", pptx: "새 프레젠테이션.pptx" },
      en: { docx: "New Word document.docx", xlsx: "New Excel sheet.xlsx", pptx: "New presentation.pptx" },
    };
    const fileName = names[language][format];
    const synthetic = new File([], fileName, { type: mimeTypeForExtension(format) });
    originalFileRef.current = undefined;
    lastBlankRef.current = { format, fileName };
    fileRef.current = synthetic;
    latestFileRef.current = synthetic;
    setFile(synthetic);
    const engine = track1EngineFor(format);
    const src = track1PathFor(engine, import.meta.env.BASE_URL, language);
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
  }, [clearSwitchedFromTrack1, language, stopTrack1, updateDirty]);

  const returnToTrack1FromLegacy = useCallback(() => {
    const snapshot = switchedFromTrack1Ref.current;
    if (!snapshot) return;
    const activeController = controllerRef.current;
    controllerRef.current = undefined;
    activeController?.abort();
    setLegacyRequest(undefined);
    clearSwitchedFromTrack1();
    const ext = fileExtension(snapshot.file.name);
    const resolvedExt = isTrack1Extension(ext) ? ext : "xlsx";
    startTrack1File(snapshot.file, resolvedExt, {
      restoreDirty: snapshot.hadUnsavedEdits,
      restoreModified: snapshot.modifiedSinceOpen,
    });
  }, [clearSwitchedFromTrack1, startTrack1File]);

  const openFile = async (nextFile: File, runtime: OfficeRuntime) => {
    setFile(nextFile);
    fileRef.current = nextFile;
    latestFileRef.current = nextFile;
    setError(undefined);
    setState("opening");
    setElapsed(0);
    operation.update(
      94,
      L(`${nextFile.name} 문서를 여는 중…`, `Opening ${nextFile.name}…`),
    );
    try {
      await runtime.open(nextFile);
      clearSwitchedFromTrack1();
      setState("editing");
      window.requestAnimationFrame?.(() => window.dispatchEvent(new Event("resize")));
      operation.succeed(
        L(`${nextFile.name} 문서를 열었습니다.`, `${nextFile.name} is open.`),
      );
    } catch (reason) {
      const message = editorError(reason, language);
      setError(message);
      setState("error");
      operation.fail(message);
    }
  };

  const openFileFlow = useCallback((nextFile: File) => {
    if (!isSupportedOfficeFile(nextFile)) {
      const message = L(
        "DOCX, DOC, ODT, XLSX, CSV, XLS, ODS, PPTX, PPT 또는 ODP 파일 한 개를 선택해 주세요.",
        "Choose one DOCX, DOC, ODT, XLSX, CSV, XLS, ODS, PPTX, PPT or ODP file.",
      );
      setError(message);
      operation.fail(message);
      return;
    }
    const busy = view === "track1"
      ? track1DirtyRef.current
      : view === "legacy" && (state === "editing" || legacyHasUnsavedEdits);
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
    const extension = fileExtension(nextFile.name);
    if (!isTrack1Extension(extension) && view === "legacy" && state === "error" && runtimeTaintedRef.current && !runtimeRef.current) {
      const message = L(
        "페이지 새로고침이 필요합니다. 아래 버튼을 눌러 다시 시도해 주세요.",
        "A page reload is required. Please click the button below to retry.",
      );
      setError(message);
      operation.fail(message);
      return;
    }
    clearSwitchedFromTrack1();
    setLegacyHasUnsavedEdits(false);
    originalFileRef.current = nextFile;
    lastSavedTrack1FileRef.current = undefined;
    latestFileRef.current = nextFile;
    fileRef.current = nextFile;
    setFile(nextFile);
    setMobileLegacyExtension(undefined);
    lastBlankRef.current = undefined;
    if (isTrack1Extension(extension)) {
      startTrack1File(nextFile, extension);
      return;
    }
    if (isLegacyOfficeExtension(extension) && isMobileOrTouchViewport()) {
      stopTrack1();
      const activeController = controllerRef.current;
      controllerRef.current = undefined;
      activeController?.abort();
      setLegacyRequest(undefined);
      updateDirty(false);
      setExportingPdf(false);
      setTrack1Engine(undefined);
      setView("mobile-legacy");
      setMobileLegacyExtension(extension);
      setState("idle");
      setError(undefined);
      operation.reset();
      return;
    }
    if (isLegacyOfficeExtension(extension)) {
      stopTrack1();
      setTrack1Engine(undefined);
      updateDirty(false);
      setExportingPdf(false);
      setError(undefined);
      setView("legacy");
      const runtime = runtimeRef.current;
      if (runtime) {
        setLegacyRequest(undefined);
        void openFile(nextFile, runtime);
        window.dispatchEvent(new Event("resize"));
      } else {
        setLegacyRequest({ id: ++sequenceRef.current, file: nextFile });
      }
    }
  }, [L, clearSwitchedFromTrack1, legacyHasUnsavedEdits, operation, startTrack1File, state, stopTrack1, updateDirty, view]);

  const startLegacy = async (requestedFile: File) => {
    if (runtimeRef.current) {
      await openFile(requestedFile, runtimeRef.current);
      window.dispatchEvent(new Event("resize"));
      return;
    }
    if (!canvasRef.current) return;
    setFile(requestedFile);
    fileRef.current = requestedFile;
    latestFileRef.current = requestedFile;
    setError(undefined);
    setState("downloading");
    const controller = new AbortController();
    controllerRef.current = controller;
    assetUiRef.current = { fileNumber: 0, percent: -1 };
    operation.start(
      L(
        "편집에 필요한 파일을 확인하고 있습니다.",
        "Checking files required for editing.",
      ),
    );
    try {
      if (!window.isSecureContext) throw new Error("insecure-context");
      if (!window.crossOriginIsolated || typeof SharedArrayBuffer === "undefined")
        throw new Error("isolation-required");
      const assetBaseUrl = await prepareOfficeAssets(
        ({ loaded, total, fileNumber, fileCount, cached }) => {
          if (controllerRef.current !== controller) return;
          const percent = computeAssetDownloadPercent(loaded, total);
          if (
            assetUiRef.current.fileNumber === fileNumber &&
            assetUiRef.current.percent === percent
          )
            return;
          const nextMessage = cached
            ? L(
                `저장된 편집 파일 확인 중 · ${fileNumber}/${fileCount}`,
                `Checking saved editor files · ${fileNumber}/${fileCount}`,
              )
            : L(
                `편집 파일 내려받는 중 · ${formatOfficeBytes(loaded)} / ${formatOfficeBytes(total)} · ${fileNumber}/${fileCount}`,
                `Downloading editor files · ${formatOfficeBytes(loaded)} / ${formatOfficeBytes(total)} · ${fileNumber}/${fileCount}`,
              );
          if (assetUiRef.current.fileNumber !== fileNumber)
            operation.update(percent, nextMessage);
          else operation.updateCurrent(percent, nextMessage);
          assetUiRef.current = { fileNumber, percent };
        },
        controller.signal,
      );
      if (controllerRef.current !== controller) return;
      setState("preparing");
      setElapsed(0);
      operation.update(
        84,
        L(
          "편집 화면을 준비하고 있습니다. 잠시만 기다려 주세요.",
          "Preparing the editor. Please wait.",
        ),
      );
      runtimeTaintedRef.current = true;
      if (!canvasRef.current) throw new Error("canvas-unavailable");
      const runtime = await launchOfficeRuntime(
        canvasRef.current,
        assetBaseUrl,
        OFFICE_EDITOR_FONT_ASSETS.map((asset) => asset.name),
      );
      runtimeRef.current = runtime;
      if (controllerRef.current !== controller) return;
      setState("ready");
      operation.update(
        92,
        L(
          "편집 화면을 준비했습니다. 문서를 선택해 주세요.",
          "The editor is ready. Choose a document.",
        ),
      );
      if (latestFileRef.current) await openFile(latestFileRef.current, runtime);
      else
        operation.succeed(
          L("편집 화면을 사용할 수 있습니다.", "The editor is ready to use."),
        );
    } catch (reason) {
      if (controllerRef.current !== controller) return;
      const message = editorError(reason, language);
      setError(message);
      setState("error");
      operation.fail(message);
    } finally {
      if (controllerRef.current === controller)
        controllerRef.current = undefined;
    }
  };

  useEffect(() => {
    if (view !== "legacy" || !legacyRequest) return;
    void startLegacy(legacyRequest.file);
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = undefined;
    };
  }, [legacyRequest, view]);

  useEffect(() => {
    if (view !== "track1" || !track1Request) return;
    const frame = iframeRef.current;
    if (!frame) return;
    let active = true;
    const abort = new AbortController();
    updateDirty(false);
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
      language: language === "en" ? "en" : "ko",
      signal: abort.signal,
      onDirty: (dirty) => {
        if (!active) return;
        if (dirty) track1ModifiedSinceOpenRef.current = true;
        updateDirty(dirty);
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
          updateDirty(Boolean(track1Request.restoreDirty));
          setLegacyHasUnsavedEdits(false);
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
    sessionRef.current.setLanguage(language === "en" ? "en" : "ko");
  }, [language, view]);

  useEffect(() => {
    if (pendingFileCheckedRef.current) return;
    const consumeBootFile = () => {
      if (pendingFileCheckedRef.current) return;
      pendingFileCheckedRef.current = true;
      void Promise.resolve().then(() => purgeExpired()).catch(() => undefined);
      void Promise.resolve()
        .then(() => takePendingOfficeFile())
        .then((pendingFile) => {
          if (pendingFile) openFileFlow(pendingFile);
          else {
            setView("landing");
            setState("idle");
          }
        })
        .catch((reason) => {
          const message = reason instanceof PersistentHandoffError && reason.code === "blocked"
            ? L("다른 탭의 오피스 편집 화면을 닫은 뒤 아래에서 파일을 다시 선택하세요.", "Close the Office editor in other tabs, then choose your file again below.")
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
      return () => window.clearTimeout(fallbackTimer);
    }

    consumeBootFile();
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
        const outputExtension: "docx" | "xlsx" | "pptx" = extension === "docx" ? "docx" : extension === "pptx" ? "pptx" : "xlsx";
        const outputName = outputFileNameFor(currentName, extension);
        const mimeType = mimeTypeForExtension(outputExtension);
        const savedFile = new File([bytes], outputName, { type: mimeType });
        lastSavedTrack1FileRef.current = savedFile;
        track1ModifiedSinceOpenRef.current = true;
        session.markSaved();
        downloadBlob(new Blob([bytes], { type: mimeType }), outputName);
        updateDirty(false);
        const message = extension === "csv"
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
    const runtime = runtimeRef.current;
    if (!runtime || view !== "legacy" || state !== "editing") return;
    savingLockRef.current = true;
    setError(undefined);
    setState("saving");
    operation.start(
      L(
        "변경 내용을 저장하고 파일을 확인하는 중…",
        "Saving changes and checking the file…",
      ),
    );
    try {
      const output = await runtime.save();
      downloadBlob(new Blob([output.bytes], { type: "application/octet-stream" }), output.fileName);
      setLegacyHasUnsavedEdits(false);
      clearSwitchedFromTrack1();
      setState("editing");
      operation.succeed(
        L("저장한 파일을 내려받았습니다.", "The saved file was downloaded."),
      );
    } catch (reason) {
      const message = editorError(reason, language);
      setError(message);
      setState("editing");
      operation.fail(message);
    } finally {
      savingLockRef.current = false;
    }
  };

  const exportPdf = async () => {
    const runtime = runtimeRef.current;
    if (!runtime || view !== "legacy" || state !== "editing" || exportingPdf) return;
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
      const saved = await runtime.save();
      const savedFile = new File([saved.bytes], saved.fileName);
      const pdf = await runtime.convertToPdf(savedFile);
      downloadBlob(new Blob([pdf.bytes], { type: "application/pdf" }), pdf.fileName);
      operation.succeed(L("PDF를 내려받았습니다.", "The PDF was downloaded."));
    } catch (reason) {
      const message = editorError(reason, language);
      setError(message);
      operation.fail(message);
    } finally {
      setState("editing");
      setExportingPdf(false);
    }
  };

  const switchToLegacy = async () => {
    if (switchingLockRef.current || view !== "track1" || state !== "editing" || isMobileOrTouchViewport()) return;
    const currentFile = fileRef.current;
    if (!currentFile) return;
    switchingLockRef.current = true;
    try {
      setError(undefined);
      const flushed = sessionRef.current
        ? await sessionRef.current.flushState().catch(() => ({ dirty: track1DirtyRef.current }))
        : { dirty: track1DirtyRef.current };
      if (flushed.dirty) {
        updateDirty(true);
        track1ModifiedSinceOpenRef.current = true;
      }
      const wasDirty = track1DirtyRef.current || flushed.dirty;
      const currentExtension = fileExtension(currentFile.name);
      const mustExportCurrent =
        wasDirty ||
        track1ModifiedSinceOpenRef.current ||
        !originalFileRef.current ||
        currentExtension === "csv";

      let fileToOpen = !mustExportCurrent ? originalFileRef.current : undefined;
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
            "현재 문서를 정밀 편집 형식으로 준비하지 못했습니다. 다시 시도해 주세요.",
            "Could not prepare the current document for the precision editor. Please try again.",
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
        modifiedSinceOpen: wasDirty || track1ModifiedSinceOpenRef.current,
      };
      switchedFromTrack1Ref.current = snapshot;
      setSwitchedFromTrack1(snapshot);
      setLegacyHasUnsavedEdits(wasDirty);

      stopTrack1();
      updateDirty(false);
      setTrack1Engine(undefined);
      setFile(fileToOpen);
      fileRef.current = fileToOpen;
      latestFileRef.current = fileToOpen;
      setView("legacy");
      if (runtimeRef.current) {
        setLegacyRequest(undefined);
        void openFile(fileToOpen, runtimeRef.current);
        window.dispatchEvent(new Event("resize"));
        window.requestAnimationFrame?.(() => window.dispatchEvent(new Event("resize")));
      } else {
        setLegacyRequest({ id: ++sequenceRef.current, file: fileToOpen });
      }
    } finally {
      switchingLockRef.current = false;
    }
  };

  const handleCancelDownload = () => {
    if (switchedFromTrack1Ref.current) {
      returnToTrack1FromLegacy();
      return;
    }
    controllerRef.current?.abort();
  };

  const downloadRecoveryCopy = () => {
    const snapshot = switchedFromTrack1Ref.current;
    if (!snapshot) return;
    downloadBlob(snapshot.file, snapshot.file.name);
  };

  const chooseFile = (nextFile: File) => openFileFlow(nextFile);

  const dropDisabled = state === "opening" ||
    state === "saving" ||
    (view === "legacy" && state === "error" && runtimeTaintedRef.current && !runtimeRef.current);

  saveRef.current = () => {
    void save();
  };
  openPickerRef.current = () => {
    if (dropDisabled) return;
    document.querySelector<HTMLInputElement>('[data-testid="office-file-picker"]')?.click();
  };

  useEffect(() => {
    if ((view !== "track1" && view !== "legacy") || state !== "editing") return;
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
          startTrack1File(lastSavedTrack1FileRef.current, extension, { restoreModified: true });
        }
      } else if (originalFileRef.current) {
        const extension = fileExtension(originalFileRef.current.name);
        if (isTrack1Extension(extension)) startTrack1File(originalFileRef.current, extension);
      }
      return;
    }
    if (view === "mobile-legacy") return;
    const runtime = runtimeRef.current;
    if (runtime && file) void openFile(file, runtime);
    else if (runtimeTaintedRef.current) window.location.reload();
    else if (file) setLegacyRequest({ id: ++sequenceRef.current, file });
  };
  useEffect(() => {
    if (dropDisabled) resetDrag();
  }, [dropDisabled, resetDrag]);
  const focusMode = isOfficeFocusMode(state) && (view === "legacy" || view === "track1");
  const setAppFocusMode = useCallback(
    (mode: string) => window.dispatchEvent(new CustomEvent("worklazy-focus", { detail: mode })),
    [],
  );
  useEffect(() => {
    setAppFocusMode(focusMode ? "editor" : "standard");
    return () => { setAppFocusMode("standard"); };
  }, [focusMode, setAppFocusMode]);

  const mobileGuideTools = mobileLegacyExtension ? mobileLegacyTools(mobileLegacyExtension) : [];
  const isDesktop = !isMobileOrTouchViewport();
  const showSwitchLegacy = view === "track1" && state === "editing" && isDesktop;
  const showCanvasShell = view === "legacy" || view === "track1";
  const formattedLossItems = track1LossItems.length > 0
    ? formatTrack1LossItems(track1LossItems, language === "en" ? "en" : "ko")
    : "";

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
        file={file}
        state={state}
        operationMessage={operation.message}
        dropDisabled={dropDisabled}
        focusMode={focusMode}
        exportingPdf={exportingPdf}
        runtimeTainted={runtimeTaintedRef.current}
        hasRuntime={Boolean(runtimeRef.current)}
        mode={view}
        track1Dirty={track1Dirty}
        legacyDirty={legacyHasUnsavedEdits}
        showSwitchLegacy={showSwitchLegacy}
        onSwitchLegacy={() => void switchToLegacy()}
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
              {L("파일을 놓거나 새 문서를 만들어 바로 편집하세요.", "Drop a file or create a new document to start editing.")}
            </strong>
            <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
              {L(
                "DOCX·XLSX·CSV·PPTX는 대용량 프로그램 내려받기 없이 브라우저에서 바로 열립니다. 다른 형식은 이 PC에서 정밀 편집 화면으로 열 수 있습니다.",
                "DOCX, XLSX, CSV and PPTX open instantly in your browser without a large download. Other formats can open in the precision editor on this computer.",
              )}
            </p>
            <div className="mt-3 flex flex-wrap gap-2" data-testid="office-app-new-doc-actions">
              <Button className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90" type="button" disabled={dropDisabled} data-testid="office-app-new-docx" onClick={() => startTrack1Blank("docx")}>
                <FileEdit size={16} /> {L("새 워드 문서 (DOCX)", "New Word document (DOCX)")}
              </Button>
              <Button className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90" type="button" disabled={dropDisabled} data-testid="office-app-new-xlsx" onClick={() => startTrack1Blank("xlsx")}>
                <FileSpreadsheet size={16} /> {L("새 엑셀 시트 (XLSX)", "New Excel sheet (XLSX)")}
              </Button>
              <Button className="min-h-10 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90" type="button" disabled={dropDisabled} data-testid="office-app-new-pptx" onClick={() => startTrack1Blank("pptx")}>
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
              hint={officeDropzoneHint(state, language)}
              accent="coral"
              disabled={dropDisabled}
            />
          </div>
        </div>
      )}

      {view === "mobile-legacy" && mobileLegacyExtension && (
        <Card
          className="mt-3 rounded-2xl p-4"
          data-testid="office-mobile-legacy-guide"
        >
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
              "PC 브라우저에서는 이 형식을 정밀 편집 화면에서 열 수 있으며, 첫 실행 시 약 264MB를 내려받습니다.",
              "In a desktop browser this format opens in the precision editor, which downloads about 264 MB on first use.",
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

      {view === "legacy" && state !== "editing" && state !== "saving" && (
        <div
          className={cn("mb-[13px] shrink-0", focusMode && "mb-2")}
          data-testid="office-app-dropzone"
        >
          <FileDropZone
            files={[]}
            onFiles={(files) => {
              const selected = files.at(-1);
              if (selected) chooseFile(selected);
            }}
            accept={OFFICE_ACCEPT}
            hint={officeDropzoneHint(state, language)}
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
            {isDesktop && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="shrink-0 rounded-lg font-bold"
                data-testid="office-loss-switch-legacy"
                disabled={state !== "editing"}
                onClick={() => void switchToLegacy()}
              >
                {L("기존 정밀 편집으로 열기", "Open in legacy precision editor")}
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
          className={cn("mb-2 shrink-0", !focusMode && "mb-0")}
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
            {view === "legacy" && state === "error" && switchedFromTrack1 && (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="rounded-lg bg-primary font-bold text-primary-foreground hover:bg-primary/90"
                  data-testid="office-return-track1"
                  onClick={returnToTrack1FromLegacy}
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
        <canvas
          ref={canvasRef}
          id="qtcanvas"
          hidden={view !== "legacy"}
          contentEditable
          tabIndex={0}
          className={cn(
            "h-full min-h-[inherit] w-full border-0 p-0 outline-0 focus-visible:ring-3 focus-visible:ring-primary/50",
            view === "legacy" ? "block" : "hidden",
          )}
          data-testid="office-canvas"
          onPointerDown={(event) => event.currentTarget.focus()}
          onContextMenu={(event) => event.preventDefault()}
        />
        {view === "track1" && (
          <iframe
            ref={iframeRef}
            key={track1Request?.id ?? 0}
            title={L("오피스 편집 화면", "Office editor workspace")}
            className="block h-full min-h-[inherit] w-full border-0 bg-white"
            data-testid="office-track1-frame"
            data-engine={track1Engine}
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
