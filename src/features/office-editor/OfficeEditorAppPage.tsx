import { purgeExpired, PersistentHandoffError } from "../../app/persistentHandoff";
import { useFocusMode } from "../../components/AppShell";
import { FileUp } from "lucide-react";
import { useEffect, useRef, useState, useCallback } from "react";

import { OperationProgress } from "../../components/OperationProgress";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { FileDropZone, FileList } from "../../components/ui";
import { UtilityNotice } from "../../components/UtilitySurface";
import { useOperationProgress } from "../../hooks/useOperationProgress";
import { useAppLanguage, useLocalizedPath } from "../../i18n/routing";
import { cn } from "../../lib/utils";
import { prepareOfficeAssets } from "./officeAssetLoader";
import { OFFICE_EDITOR_FONT_ASSETS } from "./officeAssets";
import { editorError, officeDropzoneHint } from "./OfficeEditorCopy.tsx";
import {
  computeAssetDownloadPercent,
  formatOfficeBytes,
  isOfficeDropDisabled,
  isOfficeFocusMode,
  isSupportedOfficeFile,
  OFFICE_ACCEPT,
  type EditorState,
} from "./officeEditorHelpers.ts";
import { OfficeEditorToolbar } from "./OfficeEditorToolbar.tsx";
import { launchOfficeRuntime, type OfficeRuntime } from "./officeRuntime";
import { takePendingOfficeFile } from "./pendingOfficeFile";

export function OfficeEditorAppPage() {
  const language = useAppLanguage();
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  const landingPath = useLocalizedPath("/tools/office-editor");
  const [file, setFile] = useState<File>();
  const latestFileRef = useRef<File | undefined>(undefined);
  const [state, setState] = useState<EditorState>("idle");
  const [error, setError] = useState<string>();
  const [elapsed, setElapsed] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const dragDepth = useRef(0);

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
    if (state !== "preparing" && state !== "opening") return;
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

  const start = async (requestedFile = file) => {
    if (!canvasRef.current) return;
    if (requestedFile) {
      setFile(requestedFile);
      latestFileRef.current = requestedFile;
    }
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
      if (!crossOriginIsolated || typeof SharedArrayBuffer === "undefined")
        throw new Error("isolation-required");
      const assetBaseUrl = await prepareOfficeAssets(
        ({ loaded, total, fileNumber, fileCount, cached }) => {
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
      const runtime = await launchOfficeRuntime(
        canvasRef.current,
        assetBaseUrl,
        OFFICE_EDITOR_FONT_ASSETS.map((asset) => asset.name),
      );
      runtimeRef.current = runtime;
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
      const message = editorError(reason, language);
      setError(message);
      setState("error");
      operation.fail(message);
    } finally {
      if (controllerRef.current === controller)
        controllerRef.current = undefined;
    }
  };

  const openFile = async (nextFile: File, runtime = runtimeRef.current) => {
    setFile(nextFile);
    latestFileRef.current = nextFile;
    setError(undefined);
    if (!runtime) return;
    setState("opening");
    setElapsed(0);
    operation.update(
      94,
      L(`${nextFile.name} 문서를 여는 중…`, `Opening ${nextFile.name}…`),
    );
    try {
      await runtime.open(nextFile);
      setState("editing");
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

  const save = async () => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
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
      const url = URL.createObjectURL(
        new Blob([output.bytes], { type: "application/octet-stream" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = output.fileName;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setState("editing");
      operation.succeed(
        L("저장한 파일을 내려받았습니다.", "The saved file was downloaded."),
      );
    } catch (reason) {
      const message = editorError(reason, language);
      setError(message);
      setState("editing");
      operation.fail(message);
    }
  };

  const exportPdf = async () => {
    const runtime = runtimeRef.current;
    if (!runtime || state !== "editing" || exportingPdf) return;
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
      const url = URL.createObjectURL(new Blob([pdf.bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = pdf.fileName;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      operation.succeed(
        L("PDF를 내려받았습니다.", "The PDF was downloaded."),
      );
    } catch (reason) {
      const message = editorError(reason, language);
      setError(message);
      operation.fail(message);
    } finally {
      setState("editing");
      setExportingPdf(false);
    }
  };

  const chooseFile = (nextFile: File) => {
    if (!isSupportedOfficeFile(nextFile)) {
      const message = L(
        "DOCX, DOC, ODT, XLSX, XLS, ODS, PPTX, PPT 또는 ODP 파일 한 개를 선택해 주세요.",
        "Choose one DOCX, DOC, ODT, XLSX, XLS, ODS, PPTX, PPT or ODP file.",
      );
      setError(message);
      operation.fail(message);
      return;
    }
    if (
      state === "editing" &&
      !window.confirm(
        L(
          "현재 문서의 변경 내용을 저장했는지 확인해 주세요. 다른 문서를 여시겠어요?",
          "Make sure you saved changes to the current document. Open another document?",
        ),
      )
    )
      return;

    if (state === "error" && runtimeTaintedRef.current && !runtimeRef.current) {
      const message = L(
        "페이지 새로고침이 필요합니다. 아래 버튼을 눌러 다시 시도해 주세요.",
        "A page reload is required. Please click the button below to retry.",
      );
      setError(message);
      operation.fail(message);
      return;
    }

    setFile(nextFile);
    latestFileRef.current = nextFile;
    const runtime = runtimeRef.current;
    if (runtime) void openFile(nextFile, runtime);
    else if (state === "idle" || state === "error") void start(nextFile);
  };

  useEffect(() => {
    if (pendingFileCheckedRef.current) return;
    pendingFileCheckedRef.current = true;
    void purgeExpired().catch(() => undefined);
    void takePendingOfficeFile()
      .then((pendingFile) => {
        if (pendingFile) chooseFile(pendingFile);
        else void start(undefined);
      })
      .catch((error) => {
        const message = error instanceof PersistentHandoffError && error.code === "blocked"
          ? L("다른 탭의 오피스 편집 화면을 닫은 뒤 아래에서 파일을 다시 선택하세요.", "Close the Office editor in other tabs, then choose your file again below.")
          : L(
          "이전에 선택한 파일을 가져오지 못했습니다. 아래 영역에서 파일을 다시 선택해 주세요.",
          "The previously selected file could not be retrieved. Choose it again below.",
        );
        setError(message);
        operation.fail(message);
      });
  }, []);

  const dropDisabled = isOfficeDropDisabled(state, runtimeTaintedRef.current, Boolean(runtimeRef.current));
  const retry = () => {
    const runtime = runtimeRef.current;
    if (runtime && file) void openFile(file, runtime);
    else if (runtimeTaintedRef.current) window.location.reload();
    else void start(file);
  };
  useEffect(() => {
    if (dropDisabled) resetDrag();
  }, [dropDisabled, resetDrag]);
  const focusMode = isOfficeFocusMode(state);
  const setAppFocusMode = (mode: string) => window.dispatchEvent(new CustomEvent("worklazy-focus", { detail: mode }));
  useEffect(() => {
    setAppFocusMode(focusMode ? "editor" : "standard");
    return () => { setAppFocusMode("standard"); };
  }, [focusMode, setAppFocusMode]);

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
        onChooseFile={chooseFile}
        onRetry={retry}
        onSave={save}
        onExportPdf={exportPdf}
        onCancelDownload={() => controllerRef.current?.abort()}
      />

      {state !== "editing" && state !== "saving" && (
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
                  latestFileRef.current = undefined;
                }
              }}
              accent="coral"
            />
          )}
        </div>
      )}

      <div
        className={cn(focusMode && "mb-2 shrink-0")}
        hidden={focusMode && state === "editing"}
        data-testid="office-progress-region"
      >
        <OperationProgress
          status={operation.status}
          progress={operation.progress}
          message={
            state === "preparing" || state === "opening"
              ? `${operation.message} · ${L(`${elapsed}초 경과`, `${elapsed}s elapsed`)}`
              : operation.message
          }
          logs={operation.logs}
          accent="coral"
          title={L("오피스 편집기 준비 상태", "Office editor preparation")}
        />
      </div>
      {error && (
        <UtilityNotice
          className={cn("mb-2 shrink-0", !focusMode && "mb-0")}
          kind="error"
          role="alert"
        >
          <div className="flex flex-col">
            <strong>
              {L(
                "편집기를 준비하지 못했습니다.",
                "Could not prepare the editor.",
              )}
            </strong>
            <span>{error}</span>
          </div>
        </UtilityNotice>
      )}
      <div
        className={cn(
          "relative mt-[13px] min-h-[680px] overflow-hidden rounded-2xl border border-border bg-[#303035] shadow-lg max-[820px]:min-h-[max(560px,calc(100vh-260px))] max-[820px]:rounded-xl max-[620px]:min-h-[max(500px,calc(100vh-330px))]",
          state === "editing" && "min-h-[max(680px,calc(100vh-230px))]",
          focusMode &&
            "mt-0 h-auto min-h-0 flex-1 rounded-[14px] max-[820px]:rounded-none",
        )}
        data-active={state === "editing" ? "true" : "false"}
        data-testid="office-canvas-shell"
      >
        <canvas
          ref={canvasRef}
          id="qtcanvas"
          contentEditable
          tabIndex={0}
          className="block h-full min-h-[inherit] w-full border-0 p-0 outline-0 focus-visible:ring-3 focus-visible:ring-primary/50"
          data-testid="office-canvas"
          onPointerDown={(event) => event.currentTarget.focus()}
          onContextMenu={(event) => event.preventDefault()}
        />
      </div>
      {!focusMode && <ToolGuideWrapper slug="officeEditor" />}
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

