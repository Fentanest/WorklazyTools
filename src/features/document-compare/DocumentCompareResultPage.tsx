import { useNavigate, useSearchParams } from "react-router-dom";
import { navigateWithDocumentHandoff, stageDocumentHandoff } from "../../app/documentHandoff";
import { navigateAcrossIsolation, setIsolatedBackHandler, setIsolatedReturnHandler } from "../../app/redactorIsolation";
import { stripSiteBasePath, withSiteBasePath } from "../../app/siteBasePath";
import { useFileDropTarget } from "../../components/FileDropProvider";
import { useDocumentPairFiles } from "./useDocumentPairFiles";
import { isSupportedDocumentName } from "./filePairs";
import { startTransition, useCallback, useEffect, useRef, useState } from "react";

import { useUnsavedWorkGuard } from "../../app/toolState";
import { RhwpVersionNotice } from "../../components/RhwpVersionNotice";
import { stripLanguagePrefix } from "../../i18n/languages";
import { useAppLanguage, useLocalizedPath } from "../../i18n/routing";
import { DocumentCompareResultPage as SharedDocumentCompareResultPage } from "../word-compare/WordCompareResultPage";
import { createDocumentCompareSnapshot } from "./documentCompareHandoff";
import { useDocumentCompareSession } from "./documentCompareSession";
import { getDocumentPairFamilies } from "./documentFormat";
import { createComparisonReportArtifact } from "./comparisonResults";
import { callExcelReportWithOptions } from "./excelReportOptions";
import type { WordExcelTableSheetScope } from "../word-compare/types";

export function DocumentCompareResultPage({ isolatedPageView = false }: { isolatedPageView?: boolean } = {}) {
  const language = useAppLanguage();
  const session = useDocumentCompareSession();
  const latestSession = useRef(session);
  latestSession.current = session;
  const { results, beforeFiles, afterFiles } = session;
  const dropRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const inputPath = useLocalizedPath("/tools/document-compare");
  const stagingPageView = useRef(false);
  const returningRef = useRef(false);
  const initialHistoryIdxRef = useRef<number | null>(null);
  if (isolatedPageView && initialHistoryIdxRef.current === null && typeof window !== "undefined") {
    initialHistoryIdxRef.current = typeof window.history.state?.idx === "number" ? window.history.state.idx : 0;
  }
  const [openingIsolatedPageView, setOpeningIsolatedPageView] = useState(false);
  const [isolatedPageViewError, setIsolatedPageViewError] = useState<string | null>(null);
  const pairFiles = useDocumentPairFiles({ beforeFiles, afterFiles,
    setBeforeFiles: session.setBeforeFiles, setAfterFiles: session.setAfterFiles,
    accepts: isSupportedDocumentName, onReset: session.clearResults });
  const receive = (files: File[], side: "before" | "after") => {
    // Commit result invalidation and the route change together. Otherwise the
    // old route briefly renders an expired result and its ad guard reloads the document.
    startTransition(() => {
      pairFiles.updateFiles([...(side === "before" ? beforeFiles : afterFiles), ...files], side);
      navigate(inputPath);
    });
  };
  useFileDropTarget({ element: () => dropRef.current, label: () => language === "en" ? "Before" : "수정 전",
    accept: ".docx,.doc,.hwp,.hwpx", disabled: false, scopeSelector: '[data-document-side="before"]', receive: files => receive(files, "before") });
  useFileDropTarget({ element: () => dropRef.current, label: () => language === "en" ? "After" : "수정 후",
    accept: ".docx,.doc,.hwp,.hwpx", disabled: false, scopeSelector: '[data-document-side="after"]', receive: files => receive(files, "after") });
  // Unsaved-work guard: leaving this page drops the in-memory session
  // files. Report downloads (rendered by the shared page below) mark the
  // work saved; the guard clears itself when the session is empty.
  const [saved, setSaved] = useState(false);
  useUnsavedWorkGuard("document-compare", (beforeFiles.length > 0 || afterFiles.length > 0) && !saved, {
    kind: "files",
    scopePath: "/tools/document-compare",
  });
  useEffect(() => {
    setSaved(false);
    setIsolatedPageViewError(null);
  }, [beforeFiles, afterFiles, results]);
  useEffect(() => {
    const onDownloadClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.("a[download]");
      if (anchor && !anchor.hasAttribute("data-original-file")) setSaved(true);
    };
    document.addEventListener("click", onDownloadClick, true);
    return () => document.removeEventListener("click", onDownloadClick, true);
  }, []);
  const refreshExcelReport = useCallback(async (pairNumber: number, scope: WordExcelTableSheetScope) => {
    const current = session.results.find(item => item.pairNumber === pairNumber);
    if (!current) return;
    const [buffer] = await callExcelReportWithOptions([current.result], undefined, language, undefined, { tableSheetScope: scope });
    if (!buffer) throw new Error("The Excel report was not produced.");
    const previousUrl = current.reportUrl;
    session.updateResult(pairNumber, item => ({
      ...item,
      ...createComparisonReportArtifact(buffer, pairNumber, item.result.beforeName, item.result.afterName, language),
      reportUnavailable: false,
    }));
    if (previousUrl) URL.revokeObjectURL(previousUrl);
  }, [language, session]);
  const requestIsolatedPageView = useCallback(async (pairNumber: number) => {
    if (window.crossOriginIsolated || stagingPageView.current) return;
    const currentSession = latestSession.current;
    const pair = currentSession.results.find(item => item.pairNumber === pairNumber);
    const beforeFile = currentSession.beforeFiles[pairNumber - 1];
    const afterFile = currentSession.afterFiles[pairNumber - 1];
    if (!pair || !beforeFile || !afterFile) return;
    const { beforeFamily, afterFamily } = await getDocumentPairFamilies(beforeFile, afterFile);
    if (beforeFamily !== "word" || afterFamily !== "word") return;
    const source = window.location.href;
    const snapshot = createDocumentCompareSnapshot(currentSession, { returnUrl: source });
    stagingPageView.current = true;
    setOpeningIsolatedPageView(true);
    setIsolatedPageViewError(null);
    try {
      const destinationUrl = new URL(
        withSiteBasePath(`${inputPath.replace(/\/+$/, "")}/page-view/`, import.meta.env.BASE_URL),
        source,
      );
      destinationUrl.searchParams.set("pair", String(pairNumber));
      const destination = destinationUrl.href;
      const staged = await stageDocumentHandoff("document-compare", destination, snapshot, () =>
        window.location.href === source && latestSession.current.results.some(item => item.originalBeforeUrl === pair.originalBeforeUrl));
      if (!staged) throw new Error("Comparison changed during transfer");
      navigateWithDocumentHandoff("document-compare", () => navigateAcrossIsolation(destination, "assign", { skipBeforeUnload: true }));
    } catch {
      setIsolatedPageViewError(language === "en"
        ? "Could not open Original Page View in this browser. Check site storage and try again."
        : "원본 쪽 보기 화면을 준비하지 못했습니다. 브라우저 저장 공간을 확인한 뒤 다시 시도해 주세요.");
    } finally {
      stagingPageView.current = false;
      setOpeningIsolatedPageView(false);
    }
  }, [inputPath, language]);

  const returnToCompare = useCallback(async (destinationHref: string, perform: () => void) => {
    if (returningRef.current) return;
    const currentSession = latestSession.current;
    const firstPair = currentSession.results[0];
    if (!firstPair) {
      perform();
      return;
    }
    const source = window.location.href;
    const snapshot = createDocumentCompareSnapshot(currentSession);
    returningRef.current = true;
    setIsolatedPageViewError(null);
    try {
      const staged = await stageDocumentHandoff("document-compare", destinationHref, snapshot, () =>
        window.location.href === source && latestSession.current.results.some(item => item.originalBeforeUrl === firstPair.originalBeforeUrl));
      if (!staged) throw new Error("Comparison changed during transfer");
      navigateWithDocumentHandoff("document-compare", perform);
    } catch {
      returningRef.current = false;
      setIsolatedPageViewError(language === "en"
        ? "Could not preserve comparison results while leaving this page. Check site storage and try again."
        : "비교 결과를 유지한 채 이동하지 못했습니다. 브라우저 저장 공간을 확인한 뒤 다시 시도해 주세요.");
    }
  }, [language]);

  useEffect(() => {
    if (!isolatedPageView || results.length === 0) {
      setIsolatedReturnHandler(undefined);
      return;
    }
    const handler = (target: URL) => {
      const route = stripSiteBasePath(target.pathname, import.meta.env.BASE_URL);
      if (route === null) return false;
      const stripped = stripLanguagePrefix(route).replace(/\/+$/, "") || "/";
      if (stripped === "/tools/document-compare" || /^\/tools\/document-compare\/results\/\d+$/.test(stripped)) {
        void returnToCompare(target.href, () => navigateAcrossIsolation(target.href, "assign", { skipBeforeUnload: true }));
        return true;
      }
      return false;
    };
    setIsolatedReturnHandler(handler);
    return () => setIsolatedReturnHandler(undefined);
  }, [isolatedPageView, results.length, returnToCompare]);

  useEffect(() => {
    const returnUrl = session.isolatedReturnUrl;
    if (!isolatedPageView || results.length === 0 || !returnUrl) {
      setIsolatedBackHandler(undefined);
      return;
    }
    const handler = () => {
      const currentIdx = typeof window.history.state?.idx === "number"
        ? window.history.state.idx
        : (initialHistoryIdxRef.current ?? 0);
      if (currentIdx > (initialHistoryIdxRef.current ?? 0)) {
        window.history.back();
        return true;
      }
      void returnToCompare(returnUrl, () => window.history.back());
      return true;
    };
    setIsolatedBackHandler(handler);
    return () => setIsolatedBackHandler(undefined);
  }, [isolatedPageView, results.length, returnToCompare, session.isolatedReturnUrl]);

  const rawPairQuery = searchParams.get("pair");
  const parsedPairQuery = rawPairQuery && /^\d+$/.test(rawPairQuery) ? Number(rawPairQuery) : NaN;
  const pairNumberOverride = isolatedPageView
    ? (Number.isInteger(parsedPairQuery) && parsedPairQuery >= 1 && results.some(item => item.pairNumber === parsedPairQuery)
      ? parsedPairQuery
      : (results[0]?.pairNumber ?? 1))
    : undefined;

  return <div ref={dropRef}><SharedDocumentCompareResultPage
    results={results}
    basePath="/tools/document-compare"
    toolLabel={language === "en" ? "document comparison" : "문서 비교"}
    eyebrow="DOCUMENT COMPARE"
    accentClass="accent-context-blue"
    trackedLabel={language === "en" ? "Tracked Word file" : "Word 변경 추적"}
    showCommentLegend
    excelTableSheetScope={session.excelTableSheetScope}
    excelScopeAvailable={session.excelOutput}
    onExcelTableSheetScopeChange={session.setExcelTableSheetScope}
    onRegenerateExcelReport={refreshExcelReport}
    wideTableLayoutMode={session.wideTableLayoutMode}
    onWideTableLayoutModeChange={session.setWideTableLayoutMode}
    sourceFiles={{ beforeFiles, afterFiles, passwords: session.passwords }}
    initialViewMode={isolatedPageView ? "page" : "table"}
    pairNumberOverride={pairNumberOverride}
    isolatedPageView={isolatedPageView}
    onRequestIsolatedPageView={isolatedPageView ? undefined : requestIsolatedPageView}
    isolatedPageViewBusy={openingIsolatedPageView}
    isolatedPageViewError={isolatedPageViewError}
    footer={<RhwpVersionNotice mode="compare" />}
  /></div>;
}
