import { hasDocumentHandoff, takeDocumentHandoff } from "../../app/documentHandoff";
import { useAppLanguage } from "../../i18n/routing";
import { restoreDocumentCompareResults, resumePendingTrackedResults, type DocumentCompareSnapshot } from "./documentCompareHandoff";
import { defaultFormattingMask, type FormattingMask } from "./formattingMask";
import { createContext, type Dispatch, type SetStateAction, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Outlet } from "react-router-dom";

import type { WordCompareResult, WordExcelTableSheetScope } from "../word-compare/types";
import { readStoredWideTableLayoutMode, writeStoredWideTableLayoutMode, type WideTableLayoutMode } from "../word-compare/tableViewConfig";
import { documentFileKey } from "./filePairs";
import { useComparisonResults } from "./useComparisonResults";

export interface DocumentPairResult {
  pairNumber: number;
  result: WordCompareResult;
  reportUrl?: string;
  reportBlob?: Blob;
  reportFileName?: string;
  reportUnavailable?: boolean;
  originalBeforeUrl?: string;
  originalAfterUrl?: string;
  trackedUrl?: string;
  trackedBlob?: Blob;
  trackedFileName?: string;
  /** The tracked file's human label ("Word 변경 추적" or "한글 변경 표시 문서"). */
  trackedLabel?: string;
  trackedFormat?: "docx" | "hwp" | "hwpx";
  /** The tracked file follows the screen result: pending until it arrives or is unavailable. */
  trackedStatus?: "pending" | "ready" | "unavailable";
}

export interface DocumentCompareSessionValue {
  beforeFiles: File[];
  setBeforeFiles: Dispatch<SetStateAction<File[]>>;
  afterFiles: File[];
  setAfterFiles: Dispatch<SetStateAction<File[]>>;
  passwords: Record<string, string>;
  setPassword: (file: File, password: string) => void;
  webOutput: boolean;
  setWebOutput: Dispatch<SetStateAction<boolean>>;
  excelOutput: boolean;
  setExcelOutput: Dispatch<SetStateAction<boolean>>;
  trackedOutput: boolean;
  setTrackedOutput: Dispatch<SetStateAction<boolean>>;
  excelTableSheetScope: WordExcelTableSheetScope;
  setExcelTableSheetScope: Dispatch<SetStateAction<WordExcelTableSheetScope>>;
  wideTableLayoutMode: WideTableLayoutMode;
  setWideTableLayoutMode: (mode: WideTableLayoutMode) => void;
  rewriteRevisionAuthor: boolean;
  setRewriteRevisionAuthor: Dispatch<SetStateAction<boolean>>;
  revisionAuthor: string;
  setRevisionAuthor: Dispatch<SetStateAction<string>>;
  formattingMask: FormattingMask;
  setFormattingMask: Dispatch<SetStateAction<FormattingMask>>;
  formatting: boolean;
  setFormatting: Dispatch<SetStateAction<boolean>>;
  ignoreAutoNumbering: boolean;
  setIgnoreAutoNumbering: Dispatch<SetStateAction<boolean>>;
  tables: boolean;
  setTables: Dispatch<SetStateAction<boolean>>;
  metadata: boolean;
  setMetadata: Dispatch<SetStateAction<boolean>>;
  results: DocumentPairResult[];
  replaceResults: (results: DocumentPairResult[]) => void;
  updateResult: (pairNumber: number, update: (current: DocumentPairResult) => DocumentPairResult) => void;
  clearResults: () => void;
  /** Originating result URL carried across the isolated page-view handoff for Back navigation. */
  isolatedReturnUrl?: string;
  /** Work that continues after the results are shown (tracked DOCX files); aborted when a new
   * comparison starts, the results are cleared or the tool is left. */
  adoptBackground: (controller: AbortController | undefined) => void;
  /** Lets go of `controller` (finished work) only if it is still the adopted one. */
  releaseBackground: (controller: AbortController) => void;
}

const DocumentCompareSessionContext = createContext<DocumentCompareSessionValue | null>(null);

const OFFICE_ISOLATION_WAIT_TIMEOUT_MS = 4_000;

function isOfficeIsolationReloadExhausted(): boolean {
  try {
    const navEntry = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (navEntry?.type !== "reload") return false;
    const script = document.querySelector<HTMLScriptElement>('script[data-worklazy-office-isolation][src]');
    if (!script) return false;
    const reloadKey = `worklazy_coi_reload:${new URL(script.src, window.location.href).pathname}`;
    const reloadTarget = `${window.location.pathname}${window.location.search}`;
    const used = sessionStorage.getItem(reloadKey);
    return used === reloadTarget || used === `chunk:${reloadTarget}`;
  } catch {
    return false;
  }
}

export function DocumentCompareSessionProvider() {
  const language = useAppLanguage();
  const [restoring, setRestoring] = useState(() => hasDocumentHandoff("document-compare"));
  const [isolationWaitElapsed, setIsolationWaitElapsed] = useState(false);
  const restoreRequest = useRef<Promise<DocumentCompareSnapshot | undefined>>(undefined);
  const [beforeFiles, setBeforeFiles] = useState<File[]>([]);
  const [afterFiles, setAfterFiles] = useState<File[]>([]);
  const [passwords, setPasswords] = useState<Record<string, string>>({});
  const [webOutput, setWebOutput] = useState(true);
  const [excelOutput, setExcelOutput] = useState(true);
  const [trackedOutput, setTrackedOutput] = useState(true);
  const [excelTableSheetScope, setExcelTableSheetScope] = useState<WordExcelTableSheetScope>("changed-only");
  // Display-only preference remembered in this browser; never invalidates computed results.
  const [wideTableLayoutMode, setWideTableLayoutModeState] = useState<WideTableLayoutMode>(() => readStoredWideTableLayoutMode());
  const setWideTableLayoutMode = useCallback((mode: WideTableLayoutMode) => {
    setWideTableLayoutModeState(mode);
    writeStoredWideTableLayoutMode(mode);
  }, []);
  // On by default: existing revisions are accepted first, so reject-all in Word returns
  // the original and the web view compares clean versions. The user's own files are never changed.
  const [rewriteRevisionAuthor, setRewriteRevisionAuthor] = useState(true);
  const [revisionAuthor, setRevisionAuthor] = useState("Worklazy Tools");
  const [formattingMask, setFormattingMask] = useState<FormattingMask>({...defaultFormattingMask});
  const [formatting, setFormatting] = useState(true);
  const [ignoreAutoNumbering, setIgnoreAutoNumbering] = useState(true);
  const [tables, setTables] = useState(true);
  const [metadata, setMetadata] = useState(true);
  const [isolatedReturnUrl, setIsolatedReturnUrl] = useState<string | undefined>(undefined);
  const { results, replaceResults, clearResults: clearComparisonResults } = useComparisonResults<DocumentPairResult>();
  const background = useRef<AbortController | undefined>(undefined);
  const adoptBackground = useCallback((controller: AbortController | undefined) => { if (background.current !== controller) background.current?.abort(); background.current = controller; }, []);
  const releaseBackground = useCallback((controller: AbortController) => { if (background.current === controller) background.current = undefined; }, []);
  useEffect(() => () => background.current?.abort(), []);
  const updateResult = useCallback((pairNumber: number, update: (current: DocumentPairResult) => DocumentPairResult) => replaceResults((current) => current.map((item) => item.pairNumber === pairNumber ? update(item) : item)), [replaceResults]);
  const clearResults = useCallback(() => { adoptBackground(undefined); clearComparisonResults(); setIsolatedReturnUrl(undefined); }, [adoptBackground, clearComparisonResults]);
  useEffect(() => {
    if (!restoring) return;
    // Wait until the document-scoped COI bootstrap finishes reloading so the
    // one-shot IndexedDB handoff token is not consumed before isolation is ready.
    // Fall back after a bounded timeout (or immediately when SW/reload is unavailable)
    // so blocked-SW environments never hang on the restoring placeholder.
    const shouldWaitForIsolation = !isolationWaitElapsed
      && Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'))
      && !window.crossOriginIsolated
      && window.isSecureContext
      && "serviceWorker" in navigator
      && !isOfficeIsolationReloadExhausted();
    if (shouldWaitForIsolation) {
      const timer = window.setTimeout(() => setIsolationWaitElapsed(true), OFFICE_ISOLATION_WAIT_TIMEOUT_MS);
      return () => window.clearTimeout(timer);
    }
    let active = true;
    restoreRequest.current ??= takeDocumentHandoff<DocumentCompareSnapshot>("document-compare");
    void restoreRequest.current.then(snapshot => {
      if (!active || !snapshot) return;
      const restored = restoreDocumentCompareResults(snapshot);
      setBeforeFiles(snapshot.beforeFiles);
      setAfterFiles(snapshot.afterFiles);
      setPasswords(snapshot.passwords);
      setWebOutput(snapshot.webOutput);
      setExcelOutput(snapshot.excelOutput);
      setTrackedOutput(snapshot.trackedOutput);
      setExcelTableSheetScope(snapshot.excelTableSheetScope ?? "changed-only");
      if (snapshot.wideTableLayoutMode) setWideTableLayoutMode(snapshot.wideTableLayoutMode);
      setRewriteRevisionAuthor(snapshot.rewriteRevisionAuthor);
      setRevisionAuthor(snapshot.revisionAuthor);
      setFormattingMask(snapshot.formattingMask);
      setFormatting(snapshot.formatting);
      setIgnoreAutoNumbering(snapshot.ignoreAutoNumbering ?? true);
      setTables(snapshot.tables);
      setMetadata(snapshot.metadata);
      setIsolatedReturnUrl(snapshot.returnUrl);
      replaceResults(restored);
      if (restored.some(pair => pair.trackedStatus === "pending")) {
        const controller = new AbortController();
        adoptBackground(controller);
        void resumePendingTrackedResults(snapshot, language, controller.signal, updateResult)
          .catch(() => { /* The resume function marks pending files unavailable while preserving screen results. */ })
          .finally(() => releaseBackground(controller));
      }
    }).catch(() => { /* An absent or unreadable transfer displays the existing expired-result state. */ })
      .finally(() => {
        if (!active) return;
        restoreRequest.current = undefined;
        setRestoring(false);
      });
    return () => { active = false; };
  }, [adoptBackground, isolationWaitElapsed, language, releaseBackground, replaceResults, restoring, setWideTableLayoutMode, updateResult]);

  if (restoring) return <div data-ad-unavailable="true" className="tool-route-loading" role="status">
    {language === "ko" ? "비교 결과를 여는 중입니다." : "Opening comparison results."}
  </div>;

  return <DocumentCompareSessionContext.Provider value={{
    beforeFiles,
    setBeforeFiles,
    afterFiles,
    setAfterFiles,
    passwords,
    setPassword: (file, password) => setPasswords((current) => ({ ...current, [documentFileKey(file)]: password })),
    webOutput,
    setWebOutput,
    excelOutput,
    setExcelOutput,
    trackedOutput,
    setTrackedOutput,
    excelTableSheetScope,
    setExcelTableSheetScope,
    wideTableLayoutMode,
    setWideTableLayoutMode,
    rewriteRevisionAuthor,
    setRewriteRevisionAuthor,
    revisionAuthor,
    setRevisionAuthor,
    formattingMask,
    setFormattingMask,
    formatting,
    setFormatting,
    ignoreAutoNumbering,
    setIgnoreAutoNumbering,
    tables,
    setTables,
    metadata,
    setMetadata,
    results,
    replaceResults,
    updateResult,
    clearResults,
    isolatedReturnUrl,
    adoptBackground,
    releaseBackground,
  }}><Outlet /></DocumentCompareSessionContext.Provider>;
}

export function useDocumentCompareSession() {
  const context = useContext(DocumentCompareSessionContext);
  if (!context) throw new Error("문서 비교 화면을 준비하지 못했습니다.");
  return context;
}

export { documentFileKey as fileKey } from "./filePairs";
