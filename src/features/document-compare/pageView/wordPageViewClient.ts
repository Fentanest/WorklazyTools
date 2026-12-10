import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";

import type { AppLanguage } from "../../../i18n/languages";
import { sniffDocumentFormat } from "../documentFormat";
import { convertOfficePdf } from "../../pdf-converter/officePdfClient";
import { openOwnedPdfDocument } from "../../pdf-editor/pdfPreview";
import { scanImageDataForColorBoxes } from "./pdfColorScan";
import type {
  PageDimension,
  PageNumberMap,
  PageOverlayBoxes,
  PageOverlayTarget,
  PageViewDocumentData,
  PageViewProgress,
  PageViewSide,
  RenderedPageAsset,
} from "./types";
import { createMarkedDocxCopy } from "./wordMarkedDocx";

const SCAN_SCALE = 96 / 72; // 96 DPI: fast scanning with exact layout geometry
const DISPLAY_BASE_SCALE = 144 / 72; // 144 DPI: crisp text display
const DISPLAY_MAX_EDGE = 2200;
const MAX_CACHED_PAGES = 24;

export type WordPageViewErrorCode =
  | "isolation-required"
  | "encrypted-document"
  | "unsupported-format"
  | "timeout"
  | "conversion-failed";

export class WordPageViewError extends Error {
  readonly code: WordPageViewErrorCode;
  constructor(code: WordPageViewErrorCode, message: string) {
    super(message);
    this.name = "WordPageViewError";
    this.code = code;
  }
}

export interface OpenWordPageViewOptions {
  beforeFile: File;
  afterFile: File;
  targets: PageOverlayTarget[];
  language: AppLanguage;
  signal?: AbortSignal;
  onProgress?: (progress: PageViewProgress) => void;
}

interface OwnedPdfHandle {
  document: PDFDocumentProxy;
  loadingTask: PDFDocumentLoadingTask;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException("Word page view loading cancelled.", "AbortError");
  }
}

function mapOfficeError(error: unknown, language: AppLanguage): Error {
  if (error instanceof DOMException && error.name === "AbortError") return error;
  if (error instanceof WordPageViewError) return error;
  const code = error instanceof Error ? error.message : "";
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  if (code === "isolation-required") {
    return new WordPageViewError(
      "isolation-required",
      L(
        "이 브라우저 환경에서는 문서 변환기를 실행할 수 없습니다(브라우저 격리 필요). 페이지를 새로고침하거나 최신 데스크톱 브라우저에서 다시 열어 주세요.",
        "The document converter cannot start in this browser environment (cross-origin isolation required). Reload the page or reopen in a current desktop browser.",
      ),
    );
  }
  if (code === "encrypted-document") {
    return new WordPageViewError(
      "encrypted-document",
      L(
        "암호로 보호된 Word 파일은 원본 쪽 보기를 만들 수 없습니다. 암호를 해제한 사본으로 비교해 주세요.",
        "Password-protected Word files cannot be rendered in Original Page View. Compare unlocked copies instead.",
      ),
    );
  }
  if (code === "office-operation-timeout") {
    return new WordPageViewError(
      "timeout",
      L(
        "문서 변환 시간이 초과되었습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.",
        "Document conversion timed out. Reload the page and try again.",
      ),
    );
  }
  return new WordPageViewError(
    "conversion-failed",
    L(
      "워드 원본 쪽 그림을 만들지 못했습니다. 손상되지 않은 파일인지 확인한 뒤 다시 시도해 주세요.",
      "Could not render original Word pages. Check that the file is intact and try again.",
    ),
  );
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode rendered PDF page image."));
    }, mimeType, quality);
  });
}

async function scanPdfPages(
  pdfDoc: PDFDocumentProxy,
  colorMap: Record<string, string>,
  signal: AbortSignal | undefined,
  onPageDone: (pageIndex: number, totalPages: number) => void,
): Promise<{
  pages: PageDimension[];
  boxesByTarget: Record<string, Array<{ page: number; x: number; y: number; w: number; h: number }>>;
}> {
  const numPages = pdfDoc.numPages;
  const pages: PageDimension[] = [];
  const boxesByTarget: Record<string, Array<{ page: number; x: number; y: number; w: number; h: number }>> = {};
  const hasColors = Object.keys(colorMap).length > 0;
  const canvas = hasColors ? document.createElement("canvas") : null;
  const ctx = canvas ? canvas.getContext("2d", { willReadFrequently: true }) : null;

  try {
    for (let pageIndex = 0; pageIndex < numPages; pageIndex += 1) {
      throwIfAborted(signal);
      const page = await pdfDoc.getPage(pageIndex + 1);
      try {
        const viewport = page.getViewport({ scale: SCAN_SCALE });
        const width = Math.max(1, Math.round(viewport.width));
        const height = Math.max(1, Math.round(viewport.height));
        pages.push({ page: pageIndex, width, height });

        if (hasColors && canvas && ctx) {
          canvas.width = width;
          canvas.height = height;
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, width, height);
          const renderTask = page.render({ canvas, canvasContext: ctx, viewport });
          const onAbort = () => {
            try { renderTask.cancel(); } catch { /* ignore cancel race */ }
          };
          signal?.addEventListener("abort", onAbort, { once: true });
          try {
            await renderTask.promise;
          } finally {
            signal?.removeEventListener("abort", onAbort);
          }
          throwIfAborted(signal);
          const imageData = ctx.getImageData(0, 0, width, height);
          const detected = scanImageDataForColorBoxes(imageData.data, width, height, colorMap);
          for (const [targetId, box] of Object.entries(detected)) {
            (boxesByTarget[targetId] ??= []).push({
              page: pageIndex,
              x: box.x,
              y: box.y,
              w: box.w,
              h: box.h,
            });
          }
        }
      } finally {
        page.cleanup();
      }
      onPageDone(pageIndex + 1, numPages);
    }
  } finally {
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
    }
  }

  return { pages, boxesByTarget };
}

/**
 * Opens Word Original Page View (C2):
 * 1. Creates temporary display-copy DOCX files with unique pastel shading on each changed paragraph/cell.
 * 2. Converts both copies to PDF via the existing in-browser LibreOffice converter (`officePdfClient`).
 * 3. Scans the rendered PDF pages via `pdf.js` to recover exact per-change bounding boxes & page numbers.
 * 4. Serves high-DPI page images lazily on demand with a bounded LRU cache.
 */
export async function openWordPageView({
  beforeFile,
  afterFile,
  targets,
  language,
  signal,
  onProgress,
}: OpenWordPageViewOptions): Promise<PageViewDocumentData> {
  const L = (ko: string, en: string) => (language === "en" ? en : ko);
  throwIfAborted(signal);

  if (!crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
    throw mapOfficeError(new Error("isolation-required"), language);
  }

  const internalController = new AbortController();
  const forwardAbort = () => internalController.abort();
  signal?.addEventListener("abort", forwardAbort, { once: true });
  const activeSignal = internalController.signal;

  let beforePdfHandle: OwnedPdfHandle | undefined;
  let afterPdfHandle: OwnedPdfHandle | undefined;

  const destroyHandles = () => {
    void beforePdfHandle?.loadingTask.destroy().catch(() => undefined);
    void afterPdfHandle?.loadingTask.destroy().catch(() => undefined);
    beforePdfHandle = undefined;
    afterPdfHandle = undefined;
  };

  try {
    onProgress?.({
      phase: "preparing",
      percent: 2,
      message: L("표시용 문서 사본을 준비하는 중…", "Preparing marked document copies…"),
    });

    const [beforeBytes, afterBytes] = await Promise.all([
      beforeFile.arrayBuffer(),
      afterFile.arrayBuffer(),
    ]);
    throwIfAborted(activeSignal);

    const beforeFmt = sniffDocumentFormat(beforeBytes);
    const afterFmt = sniffDocumentFormat(afterBytes);
    const isDocxPair = beforeFmt === "docx" && afterFmt === "docx";
    const isWordPair = (beforeFmt === "docx" || beforeFmt === "doc") && (afterFmt === "docx" || afterFmt === "doc");
    if (!isWordPair) {
      throw new WordPageViewError(
        "unsupported-format",
        L("DOCX 또는 DOC 파일만 워드 원본 쪽 보기를 지원합니다.", "Original Page View supports DOCX or DOC files only."),
      );
    }

    let beforeFileToConvert = beforeFile;
    let afterFileToConvert = afterFile;
    let beforeColorMap: Record<string, string> = {};
    let afterColorMap: Record<string, string> = {};

    if (isDocxPair) {
      const [markedBefore, markedAfter] = await Promise.all([
        createMarkedDocxCopy(beforeBytes, "before", targets),
        createMarkedDocxCopy(afterBytes, "after", targets),
      ]);
      throwIfAborted(activeSignal);
      beforeColorMap = markedBefore.colorMap;
      afterColorMap = markedAfter.colorMap;
      const beforeCopyBuf = markedBefore.markedBytes.slice().buffer;
      const afterCopyBuf = markedAfter.markedBytes.slice().buffer;
      beforeFileToConvert = new File([beforeCopyBuf], beforeFile.name.endsWith(".docx") ? beforeFile.name : "before.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
      afterFileToConvert = new File([afterCopyBuf], afterFile.name.endsWith(".docx") ? afterFile.name : "after.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
    }

    onProgress?.({
      phase: "loading-converter",
      percent: 5,
      message: L(
        "문서 변환기를 처음 불러오는 중(한 번만)…",
        "Loading the document converter (first time only)…",
      ),
    });

    const beforePdfResult = await convertOfficePdf(beforeFileToConvert, activeSignal, (pct) => {
      if (activeSignal.aborted) return;
      if (pct < 90) {
        onProgress?.({
          phase: "loading-converter",
          percent: 5 + Math.round((pct / 90) * 30),
          message: L(
            "문서 변환기를 처음 불러오는 중(한 번만)…",
            "Loading the document converter (first time only)…",
          ),
        });
      } else {
        onProgress?.({
          phase: "converting-before",
          percent: 35 + Math.round(((pct - 90) / 10) * 15),
          message: L("수정 전 문서 쪽 그림을 만드는 중…", "Converting original before document…"),
        });
      }
    });
    throwIfAborted(activeSignal);

    onProgress?.({
      phase: "converting-after",
      percent: 52,
      message: L("수정 후 문서 쪽 그림을 만드는 중…", "Converting revised after document…"),
    });

    const afterPdfResult = await convertOfficePdf(afterFileToConvert, activeSignal, (pct) => {
      if (activeSignal.aborted) return;
      onProgress?.({
        phase: "converting-after",
        percent: 52 + Math.round((pct / 100) * 28),
        message: L("수정 후 문서 쪽 그림을 만드는 중…", "Converting revised after document…"),
      });
    });
    throwIfAborted(activeSignal);

    onProgress?.({
      phase: "scanning",
      percent: 82,
      message: L("쪽 그림에서 바뀐 위치를 찾는 중…", "Locating changed regions on rendered pages…"),
    });

    beforePdfHandle = await openOwnedPdfDocument(beforePdfResult.bytes, language, activeSignal);
    throwIfAborted(activeSignal);
    afterPdfHandle = await openOwnedPdfDocument(afterPdfResult.bytes, language, activeSignal);
    throwIfAborted(activeSignal);

    const beforeScan = await scanPdfPages(beforePdfHandle.document, beforeColorMap, activeSignal, (done, total) => {
      onProgress?.({
        phase: "scanning",
        percent: 82 + Math.round((done / Math.max(1, total)) * 9),
        message: L(
          `수정 전 쪽 위치 확인 중 (${done}/${total}쪽)…`,
          `Scanning before pages (${done}/${total})…`,
        ),
      });
    });
    throwIfAborted(activeSignal);

    const afterScan = await scanPdfPages(afterPdfHandle.document, afterColorMap, activeSignal, (done, total) => {
      onProgress?.({
        phase: "scanning",
        percent: 91 + Math.round((done / Math.max(1, total)) * 9),
        message: L(
          `수정 후 쪽 위치 확인 중 (${done}/${total}쪽)…`,
          `Scanning after pages (${done}/${total})…`,
        ),
      });
    });
    throwIfAborted(activeSignal);

    const boxes: PageOverlayBoxes = {
      before: beforeScan.boxesByTarget,
      after: afterScan.boxesByTarget,
    };

    const pageNumbers: PageNumberMap = {};
    for (const target of targets) {
      const bPage = boxes.before[target.id]?.[0]?.page;
      const aPage = boxes.after[target.id]?.[0]?.page;
      if (bPage !== undefined || aPage !== undefined) {
        pageNumbers[target.id] = {
          ...(bPage !== undefined ? { before: bPage } : {}),
          ...(aPage !== undefined ? { after: aPage } : {}),
        };
      }
    }

    // Bounded LRU cache for rendered high-DPI page images
    let disposed = false;
    const cache = new Map<string, RenderedPageAsset>();
    const inFlight = new Map<string, Promise<RenderedPageAsset>>();
    const ownBeforeHandle = beforePdfHandle;
    const ownAfterHandle = afterPdfHandle;

    const touchCache = (key: string, asset: RenderedPageAsset) => {
      if (cache.has(key)) cache.delete(key);
      cache.set(key, asset);
      while (cache.size > MAX_CACHED_PAGES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = cache.get(oldestKey);
        cache.delete(oldestKey);
        if (oldest) URL.revokeObjectURL(oldest.url);
      }
    };

    const renderPage = (
      side: PageViewSide,
      pageIndex: number,
      renderSignal?: AbortSignal,
    ): Promise<RenderedPageAsset> => {
      if (disposed) return Promise.reject(new DOMException("Page view disposed.", "AbortError"));
      const key = `${side}:${pageIndex}`;
      const cached = cache.get(key);
      if (cached) {
        touchCache(key, cached);
        return Promise.resolve(cached);
      }
      const existing = inFlight.get(key);
      if (existing) return existing;

      const handle = side === "before" ? ownBeforeHandle : ownAfterHandle;
      const dim = (side === "before" ? beforeScan.pages : afterScan.pages)[pageIndex];
      if (!dim) {
        return Promise.reject(new Error(`Page ${pageIndex + 1} does not exist on ${side} document.`));
      }

      const promise = (async () => {
        throwIfAborted(renderSignal);
        const page = await handle.document.getPage(pageIndex + 1);
        const canvas = document.createElement("canvas");
        try {
          const baseViewport = page.getViewport({ scale: 1 });
          const maxEdge = Math.max(baseViewport.width, baseViewport.height, 1);
          const scale = Math.min(DISPLAY_BASE_SCALE, DISPLAY_MAX_EDGE / maxEdge);
          const viewport = page.getViewport({ scale });
          canvas.width = Math.max(1, Math.round(viewport.width));
          canvas.height = Math.max(1, Math.round(viewport.height));
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("Could not acquire 2D canvas context for PDF page.");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const renderTask = page.render({ canvas, canvasContext: ctx, viewport });
          const onAbort = () => {
            try { renderTask.cancel(); } catch { /* ignore */ }
          };
          renderSignal?.addEventListener("abort", onAbort, { once: true });
          try {
            await renderTask.promise;
          } finally {
            renderSignal?.removeEventListener("abort", onAbort);
          }

          if (disposed || renderSignal?.aborted) {
            throw new DOMException("Page render cancelled.", "AbortError");
          }

          const blob = await canvasToBlob(canvas, "image/png");
          if (disposed || renderSignal?.aborted) {
            throw new DOMException("Page render cancelled.", "AbortError");
          }
          const url = URL.createObjectURL(blob);
          const asset: RenderedPageAsset = { url, width: dim.width, height: dim.height };
          touchCache(key, asset);
          return asset;
        } finally {
          canvas.width = 1;
          canvas.height = 1;
          page.cleanup();
        }
      })().finally(() => {
        inFlight.delete(key);
      });

      inFlight.set(key, promise);
      return promise;
    };

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      for (const asset of cache.values()) {
        URL.revokeObjectURL(asset.url);
      }
      cache.clear();
      inFlight.clear();
      void ownBeforeHandle.loadingTask.destroy().catch(() => undefined);
      void ownAfterHandle.loadingTask.destroy().catch(() => undefined);
    };

    return {
      kind: isDocxPair ? "docx" : "doc",
      beforePages: beforeScan.pages,
      afterPages: afterScan.pages,
      boxes,
      pageNumbers,
      overlaysUnavailableReason: isDocxPair
        ? undefined
        : L(
          "구형 DOC 형식은 원본 쪽 그림만 보여 주며, 바뀐 위치 상자 표시는 DOCX 형식에서 지원합니다.",
          "Legacy DOC files show original pages only; change overlay boxes are available for DOCX files.",
        ),
      renderPage,
      dispose,
    };
  } catch (error) {
    destroyHandles();
    throw mapOfficeError(error, language);
  } finally {
    signal?.removeEventListener("abort", forwardAbort);
  }
}
