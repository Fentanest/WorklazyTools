import { useCallback, useEffect, useRef, useState } from "react";

import type { AppLanguage } from "../../../i18n/languages";
import { documentFamily, sniffDocumentFormat } from "../documentFormat";
import { openHwpPageView } from "../../hwp-compare/hwpPageViewClient";
import type {
  PageNumberMap,
  PageOverlayTarget,
  PageViewDocumentData,
  PageViewProgress,
} from "./types";
import { openWordPageView } from "./wordPageViewClient";

export interface UsePageViewSessionOptions {
  /** Only starts loading once true (when user opens Original Page View). */
  enabled: boolean;
  beforeFile?: File;
  afterFile?: File;
  beforePassword?: string;
  afterPassword?: string;
  targets: PageOverlayTarget[];
  language: AppLanguage;
  onPageNumbersReady?: (pageNumbers: PageNumberMap) => void;
}

export interface PageViewSessionState {
  data: PageViewDocumentData | null;
  loading: boolean;
  cancelled: boolean;
  progress: PageViewProgress | null;
  error: string | null;
  cancel: () => void;
  retry: () => void;
}

/**
 * Manages the lifecycle of Original Page View for a single compared document pair.
 * Starts lazily when `enabled` becomes true, routes HWP/HWPX to the rhwp page-view worker
 * and DOCX/DOC to the LibreOffice + pdf.js pipeline, preserves the loaded pages while
 * toggling between Table View and Original Page View on the same pair, and disposes
 * all worker/PDF/blob resources when the pair changes or the page unmounts.
 */
export function usePageViewSession({
  enabled,
  beforeFile,
  afterFile,
  beforePassword,
  afterPassword,
  targets,
  language,
  onPageNumbersReady,
}: UsePageViewSessionOptions): PageViewSessionState {
  const [data, setData] = useState<PageViewDocumentData | null>(null);
  const [loading, setLoading] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [progress, setProgress] = useState<PageViewProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const dataRef = useRef<PageViewDocumentData | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const loadedPairKeyRef = useRef<string | null>(null);
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const onPageNumbersRef = useRef(onPageNumbersReady);
  onPageNumbersRef.current = onPageNumbersReady;

  const pairKey = beforeFile && afterFile
    ? `${beforeFile.name}:${beforeFile.size}:${beforeFile.lastModified}|${afterFile.name}:${afterFile.size}:${afterFile.lastModified}|${beforePassword ?? ""}|${afterPassword ?? ""}`
    : null;

  const disposeCurrent = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    if (dataRef.current) {
      dataRef.current.dispose();
      dataRef.current = null;
    }
    loadedPairKeyRef.current = null;
  }, []);

  useEffect(() => {
    if (loadedPairKeyRef.current && loadedPairKeyRef.current !== pairKey) {
      disposeCurrent();
      setData(null);
      setLoading(false);
      setCancelled(false);
      setProgress(null);
      setError(null);
    }
  }, [disposeCurrent, pairKey]);

  useEffect(() => () => disposeCurrent(), [disposeCurrent]);

  // Trigger lazy loading when enabled and not yet loaded for this pair
  useEffect(() => {
    if (!enabled) return;
    if (!beforeFile || !afterFile || !pairKey) {
      setError(
        language === "en"
          ? "Original files are unavailable in this session. Please run the comparison again."
          : "이 세션에서 원본 파일을 찾을 수 없습니다. 문서 비교를 다시 실행해 주세요.",
      );
      return;
    }
    if (dataRef.current && loadedPairKeyRef.current === pairKey) return;

    const controller = new AbortController();
    controllerRef.current?.abort();
    controllerRef.current = controller;
    let active = true;

    setLoading(true);
    setCancelled(false);
    setError(null);
    setProgress({
      phase: "opening",
      percent: 5,
      message: language === "en" ? "Opening original documents…" : "원본 문서를 여는 중…",
    });

    void (async () => {
      try {
        const [beforeBuffer, afterBuffer] = await Promise.all([beforeFile.arrayBuffer(), afterFile.arrayBuffer()]);
        if (!active || controller.signal.aborted) return;
        const format = sniffDocumentFormat(beforeBuffer);
        const beforeFamily = documentFamily(format);
        const afterFamily = documentFamily(sniffDocumentFormat(afterBuffer));
        if (!beforeFamily || !afterFamily || beforeFamily !== afterFamily) {
          throw new Error(language === "en"
            ? "Original Page View is unavailable for this document combination. Use Table view instead."
            : "이 문서 조합에서는 원본 쪽 보기를 제공하지 않습니다. 표 보기를 이용해 주세요.");
        }

        let loaded: PageViewDocumentData;
        if (format === "hwp" || format === "hwpx") {
          setProgress({
            phase: "opening",
            percent: 25,
            message: language === "en"
              ? "Reading Hangul page layout and changed boxes…"
              : "한글 원본 쪽 배치와 바뀐 위치를 읽는 중…",
          });
          loaded = await openHwpPageView({
            beforeFile,
            afterFile,
            beforePassword,
            afterPassword,
            targets: targetsRef.current,
            language,
            signal: controller.signal,
          });
        } else {
          loaded = await openWordPageView({
            beforeFile,
            afterFile,
            targets: targetsRef.current,
            language,
            signal: controller.signal,
            onProgress: (nextProgress) => {
              if (active && !controller.signal.aborted) setProgress(nextProgress);
            },
          });
        }

        if (!active || controller.signal.aborted) {
          loaded.dispose();
          return;
        }
        if (dataRef.current) dataRef.current.dispose();
        dataRef.current = loaded;
        loadedPairKeyRef.current = pairKey;
        setData(loaded);
        setLoading(false);
        setProgress(null);
        setError(null);
        onPageNumbersRef.current?.(loaded.pageNumbers);
      } catch (reason) {
        if (!active || controller.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError")) {
          if (active) {
            setLoading(false);
            setProgress(null);
          }
          return;
        }
        const message = reason instanceof Error && reason.message
          ? reason.message
          : (language === "en"
            ? "Could not prepare Original Page View."
            : "원본 쪽 보기를 준비하지 못했습니다.");
        setLoading(false);
        setProgress(null);
        setError(message);
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
        }
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, [enabled, beforeFile, afterFile, beforePassword, afterPassword, pairKey, language, attempt]);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setLoading(false);
    setProgress(null);
    setCancelled(true);
  }, []);

  const retry = useCallback(() => {
    disposeCurrent();
    setData(null);
    setError(null);
    setCancelled(false);
    setAttempt((current) => current + 1);
  }, [disposeCurrent]);

  return { data, loading, cancelled, progress, error, cancel, retry };
}
