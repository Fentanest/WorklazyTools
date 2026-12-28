import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { ToolGuideLink } from "../../components/ToolGuideLink";
import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import type { RetentionNextTarget } from "../../app/workDeskTypes";
import { useTranslation } from "react-i18next";
import { DocumentFieldNotes } from "../document-compare/DocumentFieldNotes";
import { collectDocumentChangeTargets } from "../document-compare/documentChangeTargets";
import { familyByExtension, getDocumentPairFamilies } from "../document-compare/documentFormat";
import { documentFileKey } from "../document-compare/filePairs";
import { buildPageOverlayTargets } from "../document-compare/pageView/changeTargets";
import { usePageViewSession } from "../document-compare/pageView/usePageViewSession";
import type { PageNumberMap } from "../document-compare/pageView/types";
import type { ScreenManifest } from "../document-compare/screenResult";
import { ArrowLeft, ArrowRight, Download, LoaderCircle, TextSearch } from "lucide-react";
import { Link, Navigate, useParams } from "react-router-dom";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PrivacyBanner } from "../../components/PrivacyBanner";
import { FileShareButton } from "../../components/FileShareButton";
import { PageHeader, SegmentedControl } from "../../components/ui";
import { UtilityNotice, UtilityPage } from "../../components/UtilitySurface";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import type { WordCompareResult, WordExcelTableSheetScope } from "./types";
import { useLocalizedPath } from "../../i18n/routing";
import { useAppLanguage } from "../../i18n/routing";

import { ChangeList } from "./ChangeList";
import {
  LARGE_TABLE_AUTO_FOLD_CELL_THRESHOLD,
  readStoredWideTableLayoutMode,
  writeStoredWideTableLayoutMode,
  type WideTableLayoutMode,
} from "./tableViewConfig";
import { useChangeNavigation } from "./useChangeNavigation";
import {
  ComparisonSummary,
  ContentToggle,
  DiffLegend,
  ExcelTableSheetScopeSelect,
  WideTableLayoutSelect,
  ZoomControls,
} from "./WordCompareResultControls";
import { DocumentPageComparison, OriginalPageComparison } from "./WordCompareDocumentView";
import { buildDocumentRows, type DocumentRenderRow } from "./wordCompareResultHelpers";

import "./word-result-mobile.css";

export { buildDocumentRows } from "./wordCompareResultHelpers";

type ResultTab = "document" | "headerFooter" | "note";
type ResultViewMode = "table" | "page";

export interface DocumentCompareResultPair {
  pairNumber: number;
  result: WordCompareResult;
  reportUrl?: string;
  reportFileName?: string;
  originalBeforeUrl?: string;
  originalAfterUrl?: string;
  trackedUrl?: string;
  trackedFileName?: string;
  trackedLabel?: string;
  trackedFormat?: "docx" | "hwp" | "hwpx";
  trackedStatus?: "pending" | "ready" | "unavailable";
}

export interface DocumentCompareResultPageProps {
  results: DocumentCompareResultPair[];
  basePath: string;
  toolLabel: string;
  eyebrow: string;
  accentClass: string;
  trackedLabel?: string;
  showCommentLegend?: boolean;
  excelTableSheetScope?: WordExcelTableSheetScope;
  excelScopeAvailable?: boolean;
  onExcelTableSheetScopeChange?: (scope: WordExcelTableSheetScope) => void;
  onRegenerateExcelReport?: (pairNumber: number, scope: WordExcelTableSheetScope) => Promise<void>;
  wideTableLayoutMode?: WideTableLayoutMode;
  onWideTableLayoutModeChange?: (mode: WideTableLayoutMode) => void;
  sourceFiles?: {
    beforeFiles: File[];
    afterFiles: File[];
    passwords?: Record<string, string>;
  };
  initialViewMode?: ResultViewMode;
  pairNumberOverride?: number;
  isolatedPageView?: boolean;
  onRequestIsolatedPageView?: (pairNumber: number) => Promise<void>;
  isolatedPageViewBusy?: boolean;
  isolatedPageViewError?: string | null;
  extraActions?: (pair: DocumentCompareResultPair) => ReactNode;
  footer?: ReactNode;
}

export function DocumentCompareResultPage({
  results,
  basePath,
  toolLabel,
  eyebrow,
  trackedLabel,
  showCommentLegend = false,
  excelTableSheetScope = "changed-only",
  excelScopeAvailable = false,
  onExcelTableSheetScopeChange,
  onRegenerateExcelReport,
  wideTableLayoutMode,
  onWideTableLayoutModeChange,
  sourceFiles,
  initialViewMode = "table",
  pairNumberOverride,
  isolatedPageView = false,
  onRequestIsolatedPageView,
  isolatedPageViewBusy = false,
  isolatedPageViewError = null,
  extraActions,
  footer,
}: DocumentCompareResultPageProps) {
  const language = useAppLanguage();
  const { t: commonT } = useTranslation("common");
  const L = (ko: string, en: string) => language === "en" ? en : ko;
  const localizedBasePath = useLocalizedPath(basePath);
  const { pairNumber: pairNumberParam } = useParams();
  const pairNumber = pairNumberOverride ?? Number(pairNumberParam);
  const pair = results.find((item) => item.pairNumber === pairNumber);
  const [resultTab, setResultTab] = useState<ResultTab>("document");
  const [viewMode, setViewMode] = useState<ResultViewMode>(initialViewMode);
  const viewModeRequestRef = useRef(0);
  const previousPairNumberRef = useRef(pairNumber);
  const [discoveredPageNumbersByPair, setDiscoveredPageNumbersByPair] = useState<Record<number, PageNumberMap>>({});
  const [showOnlyChanges, setShowOnlyChanges] = useState(false);
  const [mobileSide, setMobileSide] = useState<"before" | "after">("before");
  const [zoom, setZoom] = useState(1);
  const [expandedItemRanges, setExpandedItemRanges] = useState<Array<readonly [number, number]>>([]);
  // Uncontrolled fallback: standalone result pages remember the wide-table choice per browser.
  const [localWideTableLayoutMode, setLocalWideTableLayoutMode] = useState<WideTableLayoutMode>(() => readStoredWideTableLayoutMode());
  const resolvedWideTableLayoutMode = wideTableLayoutMode ?? localWideTableLayoutMode;
  const changeWideTableLayoutMode = (mode: WideTableLayoutMode) => {
    if (onWideTableLayoutModeChange) {
      onWideTableLayoutModeChange(mode);
      return;
    }
    setLocalWideTableLayoutMode(mode);
    writeStoredWideTableLayoutMode(mode);
  };

  const tables = useMemo(() => pair?.result.tables ?? [], [pair]);
  const areaPages = useMemo(() => pair?.result.views?.[resultTab] ?? [], [pair, resultTab]);
  const documentPages = useMemo(() => pair?.result.views?.document ?? [], [pair]);
  const pairBeforeFile = pair && sourceFiles ? sourceFiles.beforeFiles[pair.pairNumber - 1] : undefined;
  const pairAfterFile = pair && sourceFiles ? sourceFiles.afterFiles[pair.pairNumber - 1] : undefined;
  const pairBeforePassword = pairBeforeFile && sourceFiles?.passwords ? sourceFiles.passwords[documentFileKey(pairBeforeFile)] || undefined : undefined;
  const pairAfterPassword = pairAfterFile && sourceFiles?.passwords ? sourceFiles.passwords[documentFileKey(pairAfterFile)] || undefined : undefined;
  const [pairFamilyInfo, setPairFamilyInfo] = useState(() => {
    const beforeFamily = pairBeforeFile ? familyByExtension(pairBeforeFile.name) : null;
    const afterFamily = pairAfterFile ? familyByExtension(pairAfterFile.name) : null;
    return {
      available: Boolean(beforeFamily && afterFamily && beforeFamily === afterFamily),
      cross: Boolean(beforeFamily && afterFamily && beforeFamily !== afterFamily),
    };
  });
  useEffect(() => {
    let active = true;
    if (!pairBeforeFile || !pairAfterFile) {
      setPairFamilyInfo({ available: false, cross: false });
      return;
    }
    void getDocumentPairFamilies(pairBeforeFile, pairAfterFile).then(({ beforeFamily, afterFamily }) => {
      if (active) setPairFamilyInfo({
        available: Boolean(beforeFamily && afterFamily && beforeFamily === afterFamily),
        cross: Boolean(beforeFamily && afterFamily && beforeFamily !== afterFamily),
      });
    });
    return () => { active = false; };
  }, [pairBeforeFile, pairAfterFile]);
  const pageViewAvailable = pairFamilyInfo.available;
  const effectiveViewMode: ResultViewMode = resultTab === "document" && pageViewAvailable ? viewMode : "table";

  const rawChangeTargets = useMemo(
    () => collectDocumentChangeTargets(areaPages, tables, pair?.result.changes, language),
    [areaPages, language, pair?.result.changes, tables],
  );
  const discoveredPageNumbers = pair ? discoveredPageNumbersByPair[pair.pairNumber] : undefined;
  const changeTargets = useMemo(() => {
    if (!discoveredPageNumbers || resultTab !== "document") return rawChangeTargets;
    return rawChangeTargets.map((target) => {
      if (target.pageNumber !== undefined) return target;
      const entry = discoveredPageNumbers[target.key];
      const discovered = entry?.after ?? entry?.before;
      return discovered !== undefined ? { ...target, pageNumber: discovered + 1 } : target;
    });
  }, [discoveredPageNumbers, rawChangeTargets, resultTab]);

  const pageOverlayTargets = useMemo(() => {
    const built = buildPageOverlayTargets(documentPages, tables);
    if (resultTab !== "document" || built.length !== changeTargets.length) return built;
    return built.map((overlay, index) => {
      const target = changeTargets[index];
      if (!target || target.key !== overlay.id) return overlay;
      return {
        ...overlay,
        label: target.label || overlay.label,
        ...(target.columnHeader ? { header: target.columnHeader } : {}),
      };
    });
  }, [changeTargets, documentPages, resultTab, tables]);

  const handlePageNumbersReady = useCallback((pageNumbers: PageNumberMap) => {
    if (!pair || !Object.keys(pageNumbers).length) return;
    setDiscoveredPageNumbersByPair((current) => ({ ...current, [pair.pairNumber]: pageNumbers }));
  }, [pair]);

  const pageViewSession = usePageViewSession({
    enabled: effectiveViewMode === "page",
    beforeFile: pairBeforeFile,
    afterFile: pairAfterFile,
    beforePassword: pairBeforePassword,
    afterPassword: pairAfterPassword,
    targets: pageOverlayTargets,
    language,
    onPageNumbersReady: handlePageNumbersReady,
  });

  const nav = useChangeNavigation(changeTargets, mobileSide, `${pairNumber}-${resultTab}`);

  useEffect(() => setExpandedItemRanges([]), [pairNumber, resultTab, showOnlyChanges]);
  useEffect(() => { setZoom(1); }, [pairNumber, resultTab]);
  useEffect(() => {
    if (previousPairNumberRef.current === pairNumber) return;
    previousPairNumberRef.current = pairNumber;
    viewModeRequestRef.current += 1;
    setViewMode(initialViewMode);
  }, [initialViewMode, pairNumber]);
  const handleViewModeChange = useCallback((nextMode: ResultViewMode) => {
    if (isolatedPageViewBusy) return;
    const requestId = ++viewModeRequestRef.current;
    if (nextMode === "page" && onRequestIsolatedPageView && !window.crossOriginIsolated && pair && pairBeforeFile && pairAfterFile) {
      const targetPairNumber = pair.pairNumber;
      void (async () => {
        const { beforeFamily, afterFamily } = await getDocumentPairFamilies(pairBeforeFile, pairAfterFile);
        if (viewModeRequestRef.current !== requestId) return;
        if (beforeFamily === "word" && afterFamily === "word") {
          await onRequestIsolatedPageView(targetPairNumber);
        } else if (beforeFamily === "hwp" && afterFamily === "hwp") {
          setViewMode("page");
        }
      })();
      return;
    }
    setViewMode(nextMode);
  }, [isolatedPageViewBusy, onRequestIsolatedPageView, pair, pairAfterFile, pairBeforeFile]);
  const autoFoldLargeTables = useMemo(() => {
    let cells = 0;
    for (const table of tables) {
      const beforeCells = table.before.length * (table.before[0]?.length ?? 0);
      const afterCells = table.after.length * (table.after[0]?.length ?? 0);
      cells += Math.max(beforeCells, afterCells);
      if (cells > LARGE_TABLE_AUTO_FOLD_CELL_THRESHOLD) return true;
    }
    return false;
  }, [tables]);
  useEffect(() => setShowOnlyChanges(autoFoldLargeTables), [autoFoldLargeTables, pairNumber]);

  const documentRows = useMemo(
    () => buildDocumentRows(areaPages, showOnlyChanges && resultTab === "document", expandedItemRanges),
    [areaPages, expandedItemRanges, resultTab, showOnlyChanges],
  );
  const visibleItemIndexes = useMemo(
    () => new Set(documentRows.filter((row): row is Extract<DocumentRenderRow, { type: "item" }> => row.type === "item").map((row) => row.index)),
    [documentRows],
  );

  const revealIndex = useCallback((index: number) => {
    const target = changeTargets[index];
    if (!target) return;
    if (effectiveViewMode === "table" && showOnlyChanges && !visibleItemIndexes.has(target.itemIndex)) {
      setExpandedItemRanges((current) => [...current, [target.itemIndex, target.itemIndex] as const]);
      requestAnimationFrame(() => requestAnimationFrame(() => nav.goTo(index)));
      return;
    }
    nav.goTo(index);
  }, [changeTargets, effectiveViewMode, nav, showOnlyChanges, visibleItemIndexes]);
  const goPrev = useCallback(() => {
    if (!changeTargets.length) return;
    revealIndex(nav.currentIndex < 0 ? changeTargets.length - 1 : Math.max(0, nav.currentIndex - 1));
  }, [changeTargets.length, nav.currentIndex, revealIndex]);
  const goNext = useCallback(() => {
    if (!changeTargets.length) return;
    revealIndex(nav.currentIndex < 0 ? 0 : Math.min(changeTargets.length - 1, nav.currentIndex + 1));
  }, [changeTargets.length, nav.currentIndex, revealIndex]);

  if (!Number.isInteger(pairNumber) || pairNumber < 1) return <Navigate to={localizedBasePath} replace />;

  if (!pair) {
    return (
      <UtilityPage toolId="document-compare-result" adState="unavailable">
        <PageHeader eyebrow={eyebrow} title={L("비교 결과를 다시 열 수 없어요.", "This comparison result is no longer available.")} description={L("비교 결과는 현재 브라우저 탭에서만 유지됩니다.", "Comparison results remain only in the current browser tab.")} />
        <Card as="section" className="min-h-72 place-items-center content-center gap-0 rounded-4xl border border-border p-8 text-center shadow-sm" data-testid="document-expired-result">
          <TextSearch className="text-primary" size={27} />
          <h2 className="mt-3 font-heading text-lg font-medium">{L("문서를 다시 선택해 주세요.", "Choose the documents again.")}</h2>
          <p className="mt-2 mb-4 max-w-lg text-sm leading-relaxed text-muted-foreground">{L("페이지를 새로고침했거나 탭을 다시 연 경우, 문서 보호를 위해 이전 비교 내용은 남아 있지 않습니다.", "After a reload or reopened tab, the previous comparison is discarded to protect your documents.")} <ToolGuideLink /></p>
          <Button render={<Link to={localizedBasePath} />} variant="secondary" className="rounded-xl font-bold"><ArrowLeft size={15} /> {L(`${toolLabel}로 돌아가기`, `Back to ${toolLabel}`)}</Button>
        </Card>
        <ToolGuideWrapper slug="documentCompare" />
      </UtilityPage>
    );
  }

  const previous = results.find((item) => item.pairNumber === pairNumber - 1);
  const next = results.find((item) => item.pairNumber === pairNumber + 1);
  const changedPages = changeTargets.length;
  const resolvedTrackedLabel = pair.trackedLabel ?? trackedLabel;
  const excelScopeSelectable = Boolean(onExcelTableSheetScopeChange && onRegenerateExcelReport)
    && excelScopeAvailable
    && pair.result.tables.length > 0;
  const nextTargets: RetentionNextTarget[] = [{
    label: commonT("workdesk.retention.sendToPreSendCheck" as never, { defaultValue: "Run Pre-Send Check" }),
    entryPath: "/tools/pre-send-check",
    receiverId: "pre-send-check",
    roles: ["before", "after"],
  }];
  const pairOutputFiles = pairBeforeFile && pairAfterFile ? [pairBeforeFile, pairAfterFile] : undefined;

  return (
    <UtilityPage toolId="document-compare-result" adState="unavailable" className="min-[821px]:max-w-[1480px]">
      <div className="mb-4"><Button render={<Link to={localizedBasePath} data-testid="document-result-back" />} variant="ghost" className="rounded-xl px-0 font-bold text-primary hover:bg-primary/10"><ArrowLeft size={16} /> {L("전체 비교 결과", "All comparison results")}</Button></div>
      {pairFamilyInfo.cross && <UtilityNotice className="mb-3" kind="info" data-testid="cross-format-compare-banner">{L("글자와 표 글자만 비교했습니다. 서식·그림·변경 추적 파일·원본 쪽 보기는 이 조합에서 제공하지 않습니다.", "Only body text and table text were compared. Formatting, images, tracked-change files, and Original Page View are unavailable for this combination.")}</UtilityNotice>}
      <PageHeader
        eyebrow={`PAIR ${pair.pairNumber} OF ${results.length}`}
        title={L(`${pair.pairNumber}번 문서 비교`, `Document comparison ${pair.pairNumber}`)}
        description={L(`${pair.result.beforeName}과 ${pair.result.afterName}의 변경 내용입니다.`, `Changes between ${pair.result.beforeName} and ${pair.result.afterName}.`)}
      >
        <div className="flex flex-wrap items-center gap-2" data-testid="document-result-actions">
          {pair.reportUrl && <Button render={<a href={pair.reportUrl} download={pair.reportFileName} data-testid="document-result-excel-download" />} variant="secondary" className="rounded-xl font-bold"><Download size={15} /> {L("Excel 보고서", "Excel report")}</Button>}
          {pair.reportUrl && <FileShareButton url={pair.reportUrl} fileName={pair.reportFileName || (language === "en" ? "worklazy-comparison-report.xlsx" : "worklazy-비교보고서.xlsx")} />}
          {extraActions?.(pair)}
          {pair.trackedStatus === "pending" && resolvedTrackedLabel && <Button type="button" variant="secondary" disabled className="rounded-xl font-bold" data-testid="document-result-tracked-pending"><LoaderCircle className="animate-spin" size={15} /> {L(`${resolvedTrackedLabel} 만드는 중`, `Creating ${resolvedTrackedLabel.toLowerCase()}`)}</Button>}
          {pair.trackedUrl && resolvedTrackedLabel && <Button render={<a href={pair.trackedUrl} download={pair.trackedFileName} data-testid="document-result-tracked-download" />} variant="secondary" className="rounded-xl font-bold"><Download size={15} /> {resolvedTrackedLabel}</Button>}
          {pair.trackedUrl && resolvedTrackedLabel && <FileShareButton url={pair.trackedUrl} fileName={pair.trackedFileName || (language === "en" ? "worklazy-tracked-changes.docx" : "worklazy-변경추적.docx")} />}
          <WideTableLayoutSelect
            visible={pair.result.tables.length > 0}
            value={resolvedWideTableLayoutMode}
            language={language}
            onSelect={changeWideTableLayoutMode}
          />
          <ExcelTableSheetScopeSelect
            visible={excelScopeSelectable}
            value={excelTableSheetScope}
            language={language}
            onSelect={async (scope) => {
              onExcelTableSheetScopeChange?.(scope);
              if (onRegenerateExcelReport) await onRegenerateExcelReport(pair.pairNumber, scope);
            }}
          />
        </div>
      </PageHeader>
      <PrivacyBanner compact />
      <DocumentFieldNotes manifest={(pair.result as WordCompareResult & {manifest?:ScreenManifest}).manifest} language={language} />
      {(pair.originalBeforeUrl || pair.originalAfterUrl) && <div className="mt-3 flex flex-wrap gap-4 text-sm">
        {pair.originalBeforeUrl && <a href={pair.originalBeforeUrl} download={pair.result.beforeName} data-original-file="before" className="underline">{L("수정 전 원본 파일", "Original before file")}</a>}
        {pair.originalAfterUrl && <a href={pair.originalAfterUrl} download={pair.result.afterName} data-original-file="after" className="underline">{L("수정 후 원본 파일", "Original revised file")}</a>}
      </div>}

      <Card as="section" className="mt-3 gap-0 overflow-visible rounded-4xl border border-border p-5 shadow-md" data-testid="document-result-view" key={`${pair.pairNumber}-${resultTab}`}>
        <ComparisonSummary result={pair.result} />
        <ChangeList targets={changeTargets} currentIndex={nav.currentIndex} onSelect={revealIndex} />
        <div className="flex flex-wrap items-center justify-between gap-3 max-[1200px]:flex-col max-[1200px]:items-stretch [&_[data-ui-component=segmented-control]]:min-w-[220px] max-[1200px]:[&_[data-ui-component=segmented-control]]:min-w-0 max-[1200px]:[&_[data-ui-component=segmented-control]_button]:min-w-0 max-[1200px]:[&_[data-ui-component=segmented-control]_button]:whitespace-normal max-[1200px]:[&_[data-ui-component=segmented-control]_button]:px-2 max-[1200px]:[&_[data-ui-component=segmented-control]_button]:leading-tight" data-testid="document-result-toolbar">
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              label={L("문서 영역", "Document area")}
              value={resultTab}
              onChange={setResultTab}
              options={[
                { value: "document", label: L("문서 전체", "Entire document") },
                { value: "headerFooter", label: L("머리말·꼬리말", "Headers & footers") },
                { value: "note", label: L("각주·미주", "Footnotes & endnotes") },
              ]}
            />
            {resultTab === "document" && pageViewAvailable && (
              <div className="inline-flex items-center gap-2" data-testid="document-view-mode">
                <SegmentedControl
                  label={L("보기 방식", "View mode")}
                  value={viewMode}
                  onChange={handleViewModeChange}
                  options={[
                    { value: "table", label: L("표 보기", "Table view") },
                    { value: "page", label: L("원본 쪽 보기", "Original page view") },
                  ]}
                />
                {isolatedPageViewBusy && <LoaderCircle className="animate-spin text-primary" size={16} aria-hidden="true" />}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 max-[720px]:justify-between">
            {resultTab === "document" && <ContentToggle checked={showOnlyChanges} onChange={setShowOnlyChanges} />}
            {resultTab === "document" && <ZoomControls zoom={zoom} onChange={setZoom} />}
            <small className="whitespace-nowrap text-xs text-muted-foreground">{L(`${visibleItemIndexes.size}개 표시 · ${changedPages}개 변경`, `${visibleItemIndexes.size} shown · ${changedPages} changed`)}</small>
          </div>
        </div>
        {isolatedPageViewError && <UtilityNotice className="mt-3" kind="error" role="alert">{isolatedPageViewError}</UtilityNotice>}

        <div className="word-result-mobile-switch mt-3" data-testid="document-mobile-side">
          <SegmentedControl label={L("표시할 문서", "Visible document")} value={mobileSide} onChange={setMobileSide} options={[
            { value: "before", label: L("수정 전", "Before") },
            { value: "after", label: L("수정 후", "After") },
          ]} />
        </div>
        <DiffLegend showComments={showCommentLegend} />
        {effectiveViewMode === "page" ? (
          <OriginalPageComparison
            beforeName={pair.result.beforeName}
            afterName={pair.result.afterName}
            mobileSide={mobileSide}
            targets={changeTargets}
            overlayTargets={pageOverlayTargets}
            activeTarget={nav.activeTarget}
            currentIndex={nav.currentIndex}
            onPrev={goPrev}
            onNext={goNext}
            onSelectTargetIndex={revealIndex}
            onlyChanges={showOnlyChanges}
            zoom={zoom}
            language={language}
            session={pageViewSession}
          />
        ) : (
          <DocumentPageComparison
            beforeName={pair.result.beforeName}
            afterName={pair.result.afterName}
            mobileSide={mobileSide}
            rows={documentRows}
            tables={tables}
            targets={changeTargets}
            activeTarget={nav.activeTarget}
            currentIndex={nav.currentIndex}
            onPrev={goPrev}
            onNext={goNext}
            onExpandItems={(from, to) => setExpandedItemRanges((current) => [...current, [from, to] as const])}
            onSelectTargetIndex={revealIndex}
            showOnlyChanges={showOnlyChanges}
            zoom={zoom}
            wideTableLayoutMode={resolvedWideTableLayoutMode}
          />
        )}

        {pair.result.warnings.map((warning) => <UtilityNotice className="mt-3" key={warning}>{warning}</UtilityNotice>)}
      </Card>

      {!isolatedPageView && <PostActionRetentionBar
        toolId="document-compare"
        completedKey={`${pair.pairNumber}:${pair.result.beforeName}:${pair.result.afterName}`}
        outputFiles={pairOutputFiles}
        outputRoles={pairOutputFiles ? ["before", "after"] : undefined}
        nextTargets={nextTargets}
      />}

      <nav className="mt-3.5 flex flex-wrap items-center justify-between gap-y-2" aria-label={L("다른 문서 쌍 비교 결과", "Other document-pair results")}>
        {previous ? <Button render={<Link to={isolatedPageView ? `${localizedBasePath}/page-view/?pair=${previous.pairNumber}` : `${localizedBasePath}/results/${previous.pairNumber}`} />} variant="secondary" className="min-w-0 rounded-xl font-bold text-primary max-[720px]:whitespace-normal"><ArrowLeft size={15} /> {L(`${previous.pairNumber}번 비교`, `Comparison ${previous.pairNumber}`)}</Button> : <span />}
        {next && <Button render={<Link to={isolatedPageView ? `${localizedBasePath}/page-view/?pair=${next.pairNumber}` : `${localizedBasePath}/results/${next.pairNumber}`} />} variant="secondary" className="min-w-0 rounded-xl font-bold text-primary max-[720px]:whitespace-normal">{L(`${next.pairNumber}번 비교`, `Comparison ${next.pairNumber}`)} <ArrowRight size={15} /></Button>}
      </nav>
      {footer}
    </UtilityPage>
  );
}
