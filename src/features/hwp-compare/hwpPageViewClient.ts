import type {
  PageDimension,
  PageNumberMap,
  PageOverlayBoxes,
  PageOverlayTarget,
  PageViewDocumentData,
  PageViewSide,
  RenderedPageAsset,
} from "../document-compare/pageView/types";
import { isOutOfMemory, outOfMemoryMessage } from "../document-compare/memoryFailure";

export type HwpPageViewLanguage = "ko" | "en";

export interface HwpPageViewWorkerOpenRequest {
  type: "open";
  requestId: number;
  beforeBuffer: ArrayBuffer;
  afterBuffer: ArrayBuffer;
  beforePassword?: string;
  afterPassword?: string;
  targets: PageOverlayTarget[];
  language: HwpPageViewLanguage;
}

export interface HwpPageViewWorkerRenderRequest {
  type: "renderPage";
  requestId: number;
  side: PageViewSide;
  pageIndex: number;
}

export interface HwpPageViewWorkerCloseRequest {
  type: "close";
  requestId: number;
}

export type HwpPageViewWorkerRequest =
  | HwpPageViewWorkerOpenRequest
  | HwpPageViewWorkerRenderRequest
  | HwpPageViewWorkerCloseRequest;

type WithoutRequestId<T> = T extends unknown ? Omit<T, "requestId"> : never;
type HwpPageViewWorkerRequestBody = WithoutRequestId<HwpPageViewWorkerRequest>;

export interface HwpPageViewWorkerOpenedResponse {
  type: "opened";
  requestId: number;
  beforePages: PageDimension[];
  afterPages: PageDimension[];
  boxes: PageOverlayBoxes;
  pageNumbers: PageNumberMap;
}

export interface HwpPageViewWorkerRenderedResponse {
  type: "rendered";
  requestId: number;
  svg: string;
  width: number;
  height: number;
}

export interface HwpPageViewWorkerClosedResponse {
  type: "closed";
  requestId: number;
}

export interface HwpPageViewWorkerErrorResponse {
  type: "error";
  requestId: number;
  error: {
    message: string;
    stage?: "open" | "scan" | "render";
  };
}

export type HwpPageViewWorkerResponse =
  | HwpPageViewWorkerOpenedResponse
  | HwpPageViewWorkerRenderedResponse
  | HwpPageViewWorkerClosedResponse
  | HwpPageViewWorkerErrorResponse;

export interface OpenHwpPageViewOptions {
  beforeFile: File;
  afterFile: File;
  beforePassword?: string;
  afterPassword?: string;
  targets: PageOverlayTarget[];
  language?: HwpPageViewLanguage;
  signal?: AbortSignal;
}

/** Recent pages kept as object URLs; older pages are revoked and re-rendered on demand. */
export const HWP_PAGE_VIEW_CACHE_LIMIT = 24;

function abortError(language: HwpPageViewLanguage) {
  return new DOMException(language === "en" ? "Original Page View was cancelled." : "원본 쪽 보기를 취소했습니다.", "AbortError");
}

function workerFailureMessage(language: HwpPageViewLanguage) {
  return language === "en"
    ? "Could not load the original pages. Reload the page and try again."
    : "원본 쪽을 불러오지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.";
}

/**
 * Opens a dedicated HWP page-view worker for one before/after pair. The worker keeps
 * both `HwpDocument` instances; pages are rendered on demand and cached as SVG object
 * URLs, with in-flight requests shared per page.
 */
export async function openHwpPageView(options: OpenHwpPageViewOptions): Promise<PageViewDocumentData> {
  const { beforeFile, afterFile, beforePassword, afterPassword, targets } = options;
  const language = options.language === "en" ? "en" : "ko";
  const signal = options.signal;
  if (signal?.aborted) throw abortError(language);

  const beforeBuffer = await beforeFile.arrayBuffer();
  if (signal?.aborted) throw abortError(language);
  const afterBuffer = await afterFile.arrayBuffer();
  if (signal?.aborted) throw abortError(language);

  const worker = new Worker(new URL("./hwp-pageview.worker.ts", import.meta.url), { type: "module" });
  let requestSequence = 0;
  let disposed = false;
  const pending = new Map<number, { resolve: (value: HwpPageViewWorkerResponse) => void; reject: (error: Error) => void }>();
  const cache = new Map<string, Promise<RenderedPageAsset>>();

  const failPending = (error: Error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };

  const terminate = () => {
    for (const request of pending.values()) request.reject(abortError(language));
    pending.clear();
    if (!disposed) {
      disposed = true;
      try { worker.postMessage({ type: "close", requestId: ++requestSequence } satisfies HwpPageViewWorkerCloseRequest); } catch { /* worker already gone */ }
      worker.terminate();
    }
  };

  const request = (message: HwpPageViewWorkerRequestBody, transfer: Transferable[] = []) => new Promise<HwpPageViewWorkerResponse>((resolve, reject) => {
    const requestId = ++requestSequence;
    pending.set(requestId, { resolve, reject });
    try {
      worker.postMessage({ ...message, requestId }, transfer);
    } catch (error) {
      pending.delete(requestId);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });

  worker.onmessage = (event: MessageEvent<HwpPageViewWorkerResponse>) => {
    const data = event.data;
    if (!data || typeof data.requestId !== "number") return;
    const entry = pending.get(data.requestId);
    if (!entry) return;
    pending.delete(data.requestId);
    if (data.type === "error") {
      entry.reject(new Error(data.error?.message || workerFailureMessage(language)));
      return;
    }
    entry.resolve(data);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    const message = isOutOfMemory(event.message) ? outOfMemoryMessage(language) : workerFailureMessage(language);
    failPending(new Error(message));
    terminate();
  };
  worker.onmessageerror = () => {
    failPending(new Error(workerFailureMessage(language)));
    terminate();
  };

  const abort = () => terminate();
  signal?.addEventListener("abort", abort, { once: true });

  const revoke = (asset: Promise<RenderedPageAsset>) => {
    void asset.then((value) => value.revoke?.()).catch(() => undefined);
  };

  const trimCache = () => {
    while (cache.size > HWP_PAGE_VIEW_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      const asset = cache.get(oldest);
      cache.delete(oldest);
      if (asset) revoke(asset);
    }
  };

  const renderPage = (side: PageViewSide, pageIndex: number, pageSignal?: AbortSignal): Promise<RenderedPageAsset> => {
    if (disposed) return Promise.reject(abortError(language));
    if (pageSignal?.aborted) return Promise.reject(abortError(language));
    const key = `${side}:${pageIndex}`;
    const cached = cache.get(key);
    if (cached) {
      // Refresh LRU order without starting a second render.
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }
    const asset = (async () => {
      const response = await request({ type: "renderPage", side, pageIndex }) as HwpPageViewWorkerRenderedResponse;
      if (disposed || pageSignal?.aborted) throw abortError(language);
      const url = URL.createObjectURL(new Blob([response.svg], { type: "image/svg+xml;charset=utf-8" }));
      return { url, width: response.width, height: response.height, revoke: () => URL.revokeObjectURL(url) };
    })();
    cache.set(key, asset);
    trimCache();
    return asset.catch((error) => {
      cache.delete(key);
      throw error;
    });
  };

  try {
    const opened = await request({
      type: "open",
      beforeBuffer,
      afterBuffer,
      ...(beforePassword ? { beforePassword } : {}),
      ...(afterPassword ? { afterPassword } : {}),
      targets,
      language,
    }, [beforeBuffer, afterBuffer]) as HwpPageViewWorkerOpenedResponse;
    signal?.removeEventListener("abort", abort);
    if (signal?.aborted) {
      terminate();
      throw abortError(language);
    }
    return {
      kind: "hwp",
      beforePages: opened.beforePages,
      afterPages: opened.afterPages,
      boxes: opened.boxes,
      pageNumbers: opened.pageNumbers,
      renderPage,
      dispose: () => {
        signal?.removeEventListener("abort", abort);
        for (const asset of cache.values()) revoke(asset);
        cache.clear();
        terminate();
      },
    };
  } catch (error) {
    signal?.removeEventListener("abort", abort);
    terminate();
    if (signal?.aborted) throw abortError(language);
    throw error;
  }
}
