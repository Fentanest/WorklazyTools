import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { ToolGuideLink } from "../../components/ToolGuideLink";
import { DocumentFieldNotes } from "../document-compare/DocumentFieldNotes";
import { collectDocumentChangeTargets, type DocumentChangeTarget } from "../document-compare/documentChangeTargets";
import { isWordDocumentFile } from "../document-compare/documentFormat";
import { documentFileKey } from "../document-compare/filePairs";
import { buildPageOverlayTargets } from "../document-compare/pageView/changeTargets";
import { PageView } from "../document-compare/pageView/PageView";
import type { PageNumberMap } from "../document-compare/pageView/types";
import { usePageViewSession } from "../document-compare/pageView/usePageViewSession";
import type { ScreenManifest } from "../document-compare/screenResult";
import { ArrowLeft, ArrowRight, Download, LoaderCircle, MessageSquare, Minus, Plus, TextSearch } from "lucide-react";
import { Link, Navigate, useParams } from "react-router-dom";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PrivacyBanner } from "../../components/PrivacyBanner";
import { FileShareButton } from "../../components/FileShareButton";
import { PageHeader, SegmentedControl } from "../../components/ui";
import { UtilityNotice, UtilityPage } from "../../components/UtilitySurface";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Switch } from "../../components/ui/switch";
import { cn } from "../../lib/utils";
import type {
  WordCompareResult,
  WordCommentViewItem,
  WordDocumentViewItem,
  WordExcelTableSheetScope,
  WordTableComparison,
} from "../excel-merger/types";
import { useLocalizedPath } from "../../i18n/routing";
import { useAppLanguage } from "../../i18n/routing";

import { ChangeList } from "./ChangeList";
import { OriginalTable, SideDiffText } from "./OriginalTable";
import { WideTableSplit } from "./WideTableSplit";
import { computeHalfFitScale, shouldStackWideTable, tableNaturalWidthPx } from "./tableFold";
import {
  DOCUMENT_COLUMN_GAP_PX,
  DOCUMENT_SIDE_PADDING_PX,
  LARGE_TABLE_AUTO_FOLD_CELL_THRESHOLD,
  MOBILE_BREAKPOINT_PX,
  MOBILE_MIN_TABLE_SCALE,
  readStoredWideTableLayoutMode,
  writeStoredWideTableLayoutMode,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
  type WideTableLayoutMode,
} from "./tableViewConfig";
import { useChangeNavigation } from "./useChangeNavigation";

import "./word-result-mobile.css";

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
  const pageViewAvailable = Boolean(pairBeforeFile && pairAfterFile);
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
        const isWord = await isWordDocumentFile(pairBeforeFile) || await isWordDocumentFile(pairAfterFile);
        if (viewModeRequestRef.current !== requestId) return;
        if (isWord) {
          await onRequestIsolatedPageView(targetPairNumber);
        } else {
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

  return (
    <UtilityPage toolId="document-compare-result" adState="unavailable" className="min-[821px]:max-w-[1480px]">
      <div className="mb-4"><Button render={<Link to={localizedBasePath} data-testid="document-result-back" />} variant="ghost" className="rounded-xl px-0 font-bold text-primary hover:bg-primary/10"><ArrowLeft size={16} /> {L("전체 비교 결과", "All comparison results")}</Button></div>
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

      <nav className="mt-3.5 flex flex-wrap items-center justify-between gap-y-2" aria-label={L("다른 문서 쌍 비교 결과", "Other document-pair results")}>
        {previous ? <Button render={<Link to={isolatedPageView ? `${localizedBasePath}/page-view/?pair=${previous.pairNumber}` : `${localizedBasePath}/results/${previous.pairNumber}`} />} variant="secondary" className="min-w-0 rounded-xl font-bold text-primary max-[720px]:whitespace-normal"><ArrowLeft size={15} /> {L(`${previous.pairNumber}번 비교`, `Comparison ${previous.pairNumber}`)}</Button> : <span />}
        {next && <Button render={<Link to={isolatedPageView ? `${localizedBasePath}/page-view/?pair=${next.pairNumber}` : `${localizedBasePath}/results/${next.pairNumber}`} />} variant="secondary" className="min-w-0 rounded-xl font-bold text-primary max-[720px]:whitespace-normal">{L(`${next.pairNumber}번 비교`, `Comparison ${next.pairNumber}`)} <ArrowRight size={15} /></Button>}
      </nav>
      {footer}
    </UtilityPage>
  );
}

function ExcelTableSheetScopeSelect({ visible, value, language, onSelect }: {
  visible: boolean;
  value: WordExcelTableSheetScope;
  language: "ko" | "en";
  onSelect: (scope: WordExcelTableSheetScope) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!visible) return null;
  return (
    <label className="inline-flex items-center gap-2 rounded-xl bg-muted px-2.5 py-1 text-[13px] font-bold" data-testid="document-result-excel-scope">
      <span className="whitespace-nowrap">{language === "en" ? "Excel tables" : "Excel 표"}</span>
      <select
        className="h-8 rounded-lg border border-border bg-card px-1.5 text-[13px] font-bold"
        value={value}
        disabled={busy}
        aria-label={language === "en" ? "Excel table-sheet scope" : "Excel 표 시트 범위"}
        onChange={(event) => {
          const scope = event.target.value as WordExcelTableSheetScope;
          setBusy(true);
          setFailed(false);
          void onSelect(scope).catch(() => setFailed(true)).finally(() => setBusy(false));
        }}
      >
        <option value="changed-only">{language === "en" ? "Tables with changes" : "바뀐 칸 있는 표만"}</option>
        <option value="all">{language === "en" ? "All tables" : "전체 표"}</option>
      </select>
      {busy && <LoaderCircle className="animate-spin" size={14} aria-hidden="true" />}
      {failed && <span className="text-red-700 dark:text-red-300" role="status">{language === "en" ? "Report update failed" : "보고서 갱신 실패"}</span>}
    </label>
  );
}

function WideTableLayoutSelect({ visible, value, language, onSelect }: {
  visible: boolean;
  value: WideTableLayoutMode;
  language: "ko" | "en";
  onSelect: (mode: WideTableLayoutMode) => void;
}) {
  if (!visible) return null;
  return (
    <label className="inline-flex items-center gap-2 rounded-xl bg-muted px-2.5 py-1 text-[13px] font-bold" data-testid="document-result-wide-table-layout">
      <span className="whitespace-nowrap">{language === "en" ? "Wide tables" : "넓은 표 배치"}</span>
      <select
        className="h-8 rounded-lg border border-border bg-card px-1.5 text-[13px] font-bold"
        value={value}
        aria-label={language === "en" ? "Wide table layout" : "넓은 표 배치"}
        onChange={(event) => onSelect(event.target.value as WideTableLayoutMode)}
      >
        <option value="auto">{language === "en" ? "Auto (<70% stacked)" : "자동 (70% 미만 위아래)"}</option>
        <option value="side-by-side">{language === "en" ? "Always side-by-side" : "항상 좌우"}</option>
        <option value="stacked">{language === "en" ? "Always stacked" : "항상 위아래"}</option>
      </select>
    </label>
  );
}

function ComparisonSummary({ result }: { result: WordCompareResult }) {
  const language = useAppLanguage();
  const items = [
    { id: "added", label: language === "en" ? "Added" : "추가", value: result.summary.added, tone: "text-green-700 dark:text-green-300" },
    { id: "deleted", label: language === "en" ? "Deleted" : "삭제", value: result.summary.deleted, tone: "text-red-700 dark:text-red-300" },
    { id: "changed", label: language === "en" ? "Content changed" : "내용 변경", value: result.summary.changed, tone: "text-blue-700 dark:text-blue-300" },
    { id: "format", label: language === "en" ? "Formatting changed" : "서식 변경", value: result.summary.format, tone: "text-violet-700 dark:text-violet-300" },
    ...(result.summary.moved ? [{ id: "moved", label: language === "en" ? "Moved" : "이동", value: result.summary.moved, tone: "text-teal-700 dark:text-teal-300" }] : []),
  ];
  return <div className="mb-4 grid grid-cols-5 gap-2 max-[720px]:grid-cols-2" data-testid="document-result-summary">{items.map((item) => <div className="flex min-h-[72px] flex-col items-center justify-center rounded-xl bg-muted" data-summary-kind={item.id} key={item.label}><strong className={cn("text-[22px] tracking-[-.04em]", item.tone)}>{item.value}</strong><span className="mt-1 text-[13px] font-bold text-muted-foreground">{item.label}</span></div>)}</div>;
}

function DiffLegend({ showComments }: { showComments: boolean }) {
  const language = useAppLanguage();
  return (
      <div className="mt-3 flex items-center justify-end gap-3.5 overflow-x-auto text-xs text-muted-foreground max-[720px]:justify-start" role="region" aria-label={language === "en" ? "Change legend" : "변경 표시 안내"} tabIndex={0}>
      <span className="inline-flex items-center"><i className="rounded-md bg-blue-500/10 px-1.5 py-1 text-blue-800 line-through not-italic dark:text-blue-300">{language === "en" ? "Deleted content" : "삭제된 내용"}</i></span>
      <span className="inline-flex items-center"><i className="rounded-md bg-red-500/10 px-1.5 py-1 font-extrabold text-red-700 not-italic dark:text-red-300">{language === "en" ? "Added content" : "추가된 내용"}</i></span>
      <span className="inline-flex items-center"><i className="rounded-md bg-violet-500/10 px-1.5 py-1 text-violet-700 not-italic dark:text-violet-300">{language === "en" ? "Formatting changed" : "서식 변경"}</i></span>
      {showComments && <span className="inline-flex items-center"><i className="rounded-md bg-amber-500/10 px-1.5 py-1 font-bold text-amber-800 not-italic dark:text-amber-300">{language === "en" ? "Comment changed" : "메모 변경"}</i></span>}
    </div>
  );
}

function ContentToggle({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const language = useAppLanguage();
  return (
    <div className="flex items-center gap-2 rounded-xl bg-muted py-1 pr-1.5 pl-2.5">
      <strong className="whitespace-nowrap text-[13px]">{language === "en" ? "Show changes only" : "바뀐 곳만 보기"}</strong>
      <Switch
        size="sm"
        checked={checked}
        onCheckedChange={onChange}
        aria-label={language === "en" ? "Show changes only" : "바뀐 곳만 보기"}
        nativeButton
        render={<button type="button" />}
      />
    </div>
  );
}

function ZoomControls({ zoom, onChange }: { zoom: number; onChange: (zoom: number) => void }) {
  const language = useAppLanguage();
  const round = (value: number) => Math.round(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, value)) * 100) / 100;
  return (
    <div className="flex items-center gap-1 rounded-xl bg-muted p-1" data-testid="document-zoom-controls" role="group" aria-label={language === "en" ? "Table zoom" : "표 확대·축소"}>
      <button type="button" className="doc-cmp-zoom-btn" aria-label={language === "en" ? "Zoom out" : "축소"} onClick={() => onChange(round(zoom - ZOOM_STEP))}><Minus size={14} /></button>
      <output className="min-w-12 text-center text-[13px] font-extrabold" aria-live="polite">{Math.round(zoom * 100)}%</output>
      <button type="button" className="doc-cmp-zoom-btn" aria-label={language === "en" ? "Zoom in" : "확대"} onClick={() => onChange(round(zoom + ZOOM_STEP))}><Plus size={14} /></button>
      <button type="button" className="doc-cmp-zoom-btn doc-cmp-zoom-fit" onClick={() => onChange(1)}>{language === "en" ? "Fit" : "맞춤"}</button>
    </div>
  );
}

type DocumentRenderRow =
  | { type: "item"; item: WordDocumentViewItem; index: number }
  | { type: "fold"; from: number; to: number; paragraphs: number; tables: number };

/** Fold unchanged paragraphs/table blocks into one band when "바뀐 곳만 보기" is on.
 *  The original indices stay on the item rows so change targets can still find them. */
export function buildDocumentRows(
  items: WordDocumentViewItem[],
  foldUnchanged: boolean,
  expandedRanges: readonly (readonly [number, number])[],
): DocumentRenderRow[] {
  if (!foldUnchanged) return items.map((item, index) => ({ type: "item", item, index }));
  const expanded = new Set<number>();
  for (const [from, to] of expandedRanges) {
    const start = Math.max(0, Math.min(from, to));
    const end = Math.min(items.length - 1, Math.max(from, to));
    for (let index = start; index <= end; index += 1) expanded.add(index);
  }
  const hidden = (item: WordDocumentViewItem, index: number) => (item.kind === "unchanged" && !item.moved) && !expanded.has(index);
  const rows: DocumentRenderRow[] = [];
  let index = 0;
  while (index < items.length) {
    if (!hidden(items[index], index)) {
      rows.push({ type: "item", item: items[index], index });
      index += 1;
      continue;
    }
    const from = index;
    let paragraphs = 0;
    let tables = 0;
    while (index < items.length && hidden(items[index], index)) {
      if (items[index].blockType === "table") tables += 1;
      else paragraphs += 1;
      index += 1;
    }
    rows.push({ type: "fold", from, to: index - 1, paragraphs, tables });
  }
  return rows;
}

function OriginalPageComparison({
  beforeName,
  afterName,
  mobileSide,
  targets,
  overlayTargets,
  activeTarget,
  currentIndex,
  onPrev,
  onNext,
  onSelectTargetIndex,
  onlyChanges,
  zoom,
  language,
  session,
}: {
  beforeName: string;
  afterName: string;
  mobileSide: "before" | "after";
  targets: DocumentChangeTarget[];
  overlayTargets: ReturnType<typeof buildPageOverlayTargets>;
  activeTarget?: DocumentChangeTarget;
  currentIndex: number;
  onPrev: () => void;
  onNext: () => void;
  onSelectTargetIndex: (index: number) => void;
  onlyChanges: boolean;
  zoom: number;
  language: "ko" | "en";
  session: ReturnType<typeof usePageViewSession>;
}) {
  const activeLabel = activeTarget
    ? `${activeTarget.label}${activeTarget.columnHeader ? ` · ${activeTarget.columnHeader}` : ""}`
    : "";
  return (
    <>
      <div className="mt-2.5 grid grid-cols-[minmax(0,1fr)_156px] items-start gap-x-3 max-[1599px]:grid-cols-[minmax(0,1fr)_52px] max-[1599px]:gap-x-2 max-[820px]:grid-cols-1" data-testid="document-original-page-scroll">
        {!!targets.length && <nav className="sticky top-[80px] col-start-2 row-start-1 flex flex-col items-stretch gap-2 self-start max-[820px]:hidden" data-testid="document-change-rail" aria-label={language === "en" ? "Navigate changes" : "변경 내용 이동"}>
          <Button variant="secondary" className="min-w-0 justify-center rounded-xl max-[1599px]:whitespace-normal max-[1599px]:leading-[1.3]" type="button" onClick={onPrev} disabled={currentIndex === 0} aria-label={language === "en" ? "Previous change" : "이전 변경"} title={language === "en" ? "Previous change" : "이전 변경"}><ArrowLeft size={14} aria-hidden="true" /> <span className="min-[1600px]:inline max-[1599px]:hidden">{language === "en" ? "Previous" : "이전"}</span></Button>
          <span className="min-w-0 text-center text-[13px] font-extrabold text-muted-foreground">{currentIndex < 0 ? `– / ${targets.length}` : `${currentIndex + 1} / ${targets.length}`}</span>
          <Button variant="secondary" className="min-w-0 justify-center rounded-xl max-[1599px]:whitespace-normal max-[1599px]:leading-[1.3]" type="button" onClick={onNext} disabled={currentIndex === targets.length - 1} aria-label={language === "en" ? "Next change" : "다음 변경"} title={language === "en" ? "Next change" : "다음 변경"}><span className="min-[1600px]:inline max-[1599px]:hidden">{language === "en" ? "Next" : "다음"}</span> <ArrowRight size={14} aria-hidden="true" /></Button>
        </nav>}
        <div className="col-start-1 row-start-1 min-w-0 rounded-2xl border border-border bg-slate-200 p-4 max-[820px]:col-start-1 max-[820px]:row-start-2 max-[820px]:p-2.5 dark:bg-slate-800" data-testid="document-original-page-view">
          <PageView
            beforeName={beforeName}
            afterName={afterName}
            targets={overlayTargets}
            data={session.data}
            loading={session.loading}
            cancelled={session.cancelled}
            progress={session.progress}
            error={session.error}
            onCancel={session.cancel}
            onRetry={session.retry}
            onlyChanges={onlyChanges}
            zoom={zoom}
            mobileSide={mobileSide}
            activeChangeIndex={currentIndex}
            onSelectChange={onSelectTargetIndex}
            language={language}
          />
        </div>
      </div>
      {!!targets.length && <div className="doc-cmp-mobile-nav" data-testid="document-mobile-nav">
        <Button variant="secondary" type="button" className="justify-center rounded-xl" onClick={onPrev} disabled={currentIndex === 0} aria-label={language === "en" ? "Previous change" : "이전 변경"}><ArrowLeft size={14} aria-hidden="true" /> {language === "en" ? "Previous" : "이전"}</Button>
        <span className="text-center text-[13px] font-extrabold text-muted-foreground">{currentIndex < 0 ? `– / ${targets.length}` : `${currentIndex + 1} / ${targets.length}`}</span>
        <Button variant="secondary" type="button" className="justify-center rounded-xl" onClick={onNext} disabled={currentIndex === targets.length - 1} aria-label={language === "en" ? "Next change" : "다음 변경"}>{language === "en" ? "Next" : "다음"} <ArrowRight size={14} aria-hidden="true" /></Button>
        <span className="doc-cmp-mobile-current">{activeLabel || (language === "en" ? "Press next to jump to a change" : "다음 변경을 누르면 그 위치로 이동합니다")}</span>
      </div>}
    </>
  );
}

function DocumentPageComparison({
  beforeName,
  afterName,
  mobileSide,
  rows,
  tables,
  targets,
  activeTarget,
  currentIndex,
  onPrev,
  onNext,
  onExpandItems,
  onSelectTargetIndex,
  showOnlyChanges,
  zoom,
  wideTableLayoutMode,
}: {
  mobileSide: "before" | "after";
  beforeName: string;
  afterName: string;
  rows: DocumentRenderRow[];
  tables: WordTableComparison[];
  targets: DocumentChangeTarget[];
  activeTarget?: DocumentChangeTarget;
  currentIndex: number;
  onPrev: () => void;
  onNext: () => void;
  onExpandItems: (from: number, to: number) => void;
  onSelectTargetIndex: (index: number) => void;
  showOnlyChanges: boolean;
  zoom: number;
  wideTableLayoutMode: WideTableLayoutMode;
}) {
  const language = useAppLanguage();
  const [deskRef, deskWidth] = useElementWidth<HTMLDivElement>();
  const measuredWidth = deskWidth || 1024;
  const isMobile = measuredWidth <= MOBILE_BREAKPOINT_PX;
  const halfAvailable = Math.max(0, (measuredWidth - DOCUMENT_COLUMN_GAP_PX) / 2 - DOCUMENT_SIDE_PADDING_PX);
  const activeLabel = activeTarget
    ? `${activeTarget.label}${activeTarget.columnHeader ? ` · ${activeTarget.columnHeader}` : ""}`
    : "";
  const lastItemIndex = rows.reduce((last, row) => row.type === "item" ? Math.max(last, row.index) : last, 0);
  if (!rows.length) return <div className="mt-3 grid min-h-32 place-items-center content-center gap-2 rounded-2xl border border-dashed border-border text-muted-foreground" data-testid="document-empty-result"><TextSearch size={22} /><strong className="text-sm">{language === "en" ? "There is no content to compare in this area." : "이 영역에는 비교할 내용이 없습니다."}</strong></div>;

  return (
    <>
      <div className="mt-2.5 grid grid-cols-[minmax(0,1fr)_156px] items-start gap-x-3 max-[1599px]:grid-cols-[minmax(0,1fr)_52px] max-[1599px]:gap-x-2 max-[820px]:grid-cols-1" data-testid="document-page-scroll">
        {!!targets.length && <nav className="sticky top-[80px] col-start-2 row-start-1 flex flex-col items-stretch gap-2 self-start max-[820px]:hidden" data-testid="document-change-rail" aria-label={language === "en" ? "Navigate changes" : "변경 내용 이동"}>
          <Button variant="secondary" className="min-w-0 justify-center rounded-xl max-[1599px]:whitespace-normal max-[1599px]:leading-[1.3]" type="button" onClick={onPrev} disabled={currentIndex === 0} aria-label={language === "en" ? "Previous change" : "이전 변경"} title={language === "en" ? "Previous change" : "이전 변경"}><ArrowLeft size={14} aria-hidden="true" /> <span className="min-[1600px]:inline max-[1599px]:hidden">{language === "en" ? "Previous" : "이전"}</span></Button>
          <span className="min-w-0 text-center text-[13px] font-extrabold text-muted-foreground">{currentIndex < 0 ? `– / ${targets.length}` : `${currentIndex + 1} / ${targets.length}`}</span>
          <Button variant="secondary" className="min-w-0 justify-center rounded-xl max-[1599px]:whitespace-normal max-[1599px]:leading-[1.3]" type="button" onClick={onNext} disabled={currentIndex === targets.length - 1} aria-label={language === "en" ? "Next change" : "다음 변경"} title={language === "en" ? "Next change" : "다음 변경"}><span className="min-[1600px]:inline max-[1599px]:hidden">{language === "en" ? "Next" : "다음"}</span> <ArrowRight size={14} aria-hidden="true" /></Button>
        </nav>}
        <div ref={deskRef} className="doc-cmp-desk col-start-1 row-start-1 min-w-0 overflow-x-auto overscroll-x-contain rounded-2xl border border-border bg-slate-200 focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[var(--wl-focus)] max-[820px]:col-start-1 max-[820px]:row-start-2 dark:bg-slate-800" role="region" aria-label={language === "en" ? "Side-by-side document scroll area" : "수정 전후 문서 가로 스크롤 영역"} tabIndex={0}>
        <div className="grid min-w-0 grid-cols-2 gap-x-[22px] p-5 text-[#1d1d1f] max-[820px]:min-w-0" role="table" data-testid="document-page-view" data-mobile-side={mobileSide} aria-label={language === "en" ? "Full before-and-after document comparison" : "수정 전후 문서 전체 비교"}>
          <div role="row" className="col-span-full grid grid-cols-2 gap-x-[22px] max-[820px]:grid-cols-1">
          <div className="sticky top-0 z-[3] flex min-w-0 items-center gap-2 rounded-t-lg border border-b-0 border-[#d5d5da] bg-white/[.97] px-9 py-3 shadow-[0_-3px_14px_rgba(35,38,45,.08)]" role="columnheader" data-document-side="before"><span className="shrink-0 rounded-md bg-[#efeff2] px-1.5 py-1 text-xs font-extrabold text-[#606066]">{language === "en" ? "Before" : "수정 전"}</span><strong className="overflow-hidden text-ellipsis whitespace-nowrap text-sm">{beforeName}</strong></div>
          <div className="sticky top-0 z-[3] flex min-w-0 items-center gap-2 rounded-t-lg border border-b-0 border-[#d5d5da] bg-white/[.97] px-9 py-3 shadow-[0_-3px_14px_rgba(35,38,45,.08)]" role="columnheader" data-document-side="after"><span className="shrink-0 rounded-md bg-[#efeff2] px-1.5 py-1 text-xs font-extrabold text-[#606066]">{language === "en" ? "After" : "수정 후"}</span><strong className="overflow-hidden text-ellipsis whitespace-nowrap text-sm">{afterName}</strong></div>
          </div>
          {rows.map((row) => {
            if (row.type === "fold") {
              const parts = [
                row.paragraphs ? (language === "en" ? `${row.paragraphs} paragraphs` : `문단 ${row.paragraphs}개`) : "",
                row.tables ? (language === "en" ? `${row.tables} tables` : `표 ${row.tables}개`) : "",
              ].filter(Boolean).join(" · ");
              return (
                <div className="col-span-full" role="row" data-document-kind="fold" key={`fold-${row.from}-${row.to}`}>
                  <div role="cell" className="col-span-full">
                    <button type="button" className="doc-cmp-parafold" onClick={() => onExpandItems(row.from, row.to)}>
                      {language === "en" ? `⋯ ${parts} unchanged folded · press to expand` : `⋯ 바뀌지 않은 ${parts} 접힘 · 눌러서 펼치기`}
                    </button>
                  </div>
                </div>
              );
            }
            const { item, index } = row;
            const table = item.blockType === "table" && item.tableIndex !== undefined
              ? tables.find((candidate) => candidate.index === item.tableIndex)
              : undefined;
            if (table) {
              const layout = table.layout?.after ?? table.layout?.before;
              const columnCount = Math.max(table.after[0]?.length ?? 0, table.before[0]?.length ?? 0, layout?.colWidths.length ?? 0, 1);
              const naturalWidth = tableNaturalWidthPx(layout, columnCount);
              const wide = shouldStackWideTable(computeHalfFitScale(naturalWidth, halfAvailable), isMobile, wideTableLayoutMode);
              if (wide) {
                return (
                  <WideTableSplit
                    key={`wide-${index}`}
                    table={table}
                    itemIndex={index}
                    itemKind={item.kind}
                    beforeName={beforeName}
                    afterName={afterName}
                    zoom={zoom}
                    foldUnchanged={showOnlyChanges}
                    availableWidthPx={measuredWidth}
                    halfAvailablePx={halfAvailable}
                    targets={targets}
                    activeTarget={activeTarget}
                    onSelectTargetIndex={onSelectTargetIndex}
                    elementId={item.kind === "unchanged" ? undefined : `comparison-change-${index}`}
                    activeBlock={activeTarget?.kind === "block" && activeTarget.itemIndex === index}
                    layoutMode={wideTableLayoutMode}
                  />
                );
              }
              const fit = isMobile
                ? Math.max(MOBILE_MIN_TABLE_SCALE, Math.min(1, (measuredWidth - 60) / Math.max(1, naturalWidth)))
                : computeHalfFitScale(naturalWidth, halfAvailable);
              return (
                <div id={item.kind === "unchanged" ? undefined : `comparison-change-${index}`} data-active-change={activeTarget?.kind === "block" && activeTarget.itemIndex === index ? "true" : undefined} className={cn("col-span-full grid grid-cols-2 gap-x-[22px] max-[820px]:grid-cols-1", activeTarget?.kind === "block" && activeTarget.itemIndex === index && "doc-cmp-focus-pulse")} data-document-kind={item.kind} data-table-block="true" role="row" key={`${item.section}-${item.beforeLocation}-${item.afterLocation}-${index}`}>
                  <DocumentBlock item={item} itemIndex={index} side="before" table={table} scale={fit * zoom} foldUnchanged={showOnlyChanges} targets={targets} activeTarget={activeTarget} onSelectTargetIndex={onSelectTargetIndex} first={index === 0} last={index === lastItemIndex} />
                  <DocumentBlock item={item} itemIndex={index} side="after" table={table} scale={fit * zoom} foldUnchanged={showOnlyChanges} targets={targets} activeTarget={activeTarget} onSelectTargetIndex={onSelectTargetIndex} first={index === 0} last={index === lastItemIndex} />
                </div>
              );
            }
            return (
              <div id={item.kind === "unchanged" ? undefined : `comparison-change-${index}`} data-active-change={activeTarget?.kind === "block" && activeTarget.itemIndex === index ? "true" : undefined} className={cn("col-span-full grid grid-cols-2 gap-x-[22px] max-[820px]:grid-cols-1", activeTarget?.kind === "block" && activeTarget.itemIndex === index && "doc-cmp-focus-pulse")} data-document-kind={item.kind} role="row" key={`${item.section}-${item.beforeLocation}-${item.afterLocation}-${index}`}>
                <DocumentBlock item={item} itemIndex={index} side="before" scale={1} foldUnchanged={showOnlyChanges} targets={targets} activeTarget={activeTarget} onSelectTargetIndex={onSelectTargetIndex} first={index === 0} last={index === lastItemIndex} />
                <DocumentBlock item={item} itemIndex={index} side="after" scale={1} foldUnchanged={showOnlyChanges} targets={targets} activeTarget={activeTarget} onSelectTargetIndex={onSelectTargetIndex} first={index === 0} last={index === lastItemIndex} />
              </div>
            );
          })}
        </div>
        </div>
      </div>
      {!!targets.length && <div className="doc-cmp-mobile-nav" data-testid="document-mobile-nav">
        <Button variant="secondary" type="button" className="justify-center rounded-xl" onClick={onPrev} disabled={currentIndex === 0} aria-label={language === "en" ? "Previous change" : "이전 변경"}><ArrowLeft size={14} aria-hidden="true" /> {language === "en" ? "Previous" : "이전"}</Button>
        <span className="text-center text-[13px] font-extrabold text-muted-foreground">{currentIndex < 0 ? `– / ${targets.length}` : `${currentIndex + 1} / ${targets.length}`}</span>
        <Button variant="secondary" type="button" className="justify-center rounded-xl" onClick={onNext} disabled={currentIndex === targets.length - 1} aria-label={language === "en" ? "Next change" : "다음 변경"}>{language === "en" ? "Next" : "다음"} <ArrowRight size={14} aria-hidden="true" /></Button>
        <span className="doc-cmp-mobile-current">{activeLabel || (language === "en" ? "Press next to jump to a change" : "다음 변경을 누르면 그 위치로 이동합니다")}</span>
      </div>}
    </>
  );
}

function DocumentBlock({ item, itemIndex, side, table, scale, foldUnchanged, targets, activeTarget, onSelectTargetIndex, first, last }: {
  item: WordDocumentViewItem;
  itemIndex: number;
  side: "before" | "after";
  table?: WordTableComparison;
  scale: number;
  foldUnchanged: boolean;
  targets: DocumentChangeTarget[];
  activeTarget?: DocumentChangeTarget;
  onSelectTargetIndex?: (index: number) => void;
  first: boolean;
  last: boolean;
}) {
  const language = useAppLanguage();
  const location = side === "before" ? item.beforeLocation : item.afterLocation;
  const text = side === "before" ? item.before : item.after;
  const objectLabels = (item as WordDocumentViewItem & {objectLabels?:string[]}).objectLabels ?? [];
  const formattingLabels = (item as WordDocumentViewItem & { formattingLabels?: string[] }).formattingLabels ?? [];
  if (table) {
    const tableMissing = side === "before" ? table.beforeIndex === null : table.afterIndex === null;
    return (
      <div className={documentBlockClasses(item, side, tableMissing, first, last, true)} data-document-side={side} data-document-kind={item.kind} data-missing={tableMissing || undefined} role="cell">
        <div className={documentMetadataClasses(item, true)} data-testid="document-block-meta">
          <small className="sr-only">{location || (side === "before" ? (language === "en" ? "Not in before" : "수정 전에는 없음") : (language === "en" ? "Not in after" : "수정 후에는 없음"))}</small>
          {(item.kind !== "unchanged" || item.moved) && <span className="rounded-md bg-[#f0f0f3]/90 px-1.5 py-1 text-xs font-extrabold text-[#57575e]">{changeKindLabel(item.kind, language)}{item.moved && item.kind !== "moved" ? ` · ${language === "en" ? "Moved" : "이동"}` : ""}</span>}
        </div>
        {objectLabels.length > 0 && <p className="my-1 text-xs text-blue-700">{objectLabels.join(" · ")}</p>}
        {formattingLabels.length > 0 && <p className="my-1 text-xs text-violet-700" data-testid="document-formatting-labels">{formattingLabels.join(" · ")}</p>}
        {tableMissing
          ? <p className="m-0 text-center font-sans text-[13px] text-[#99999f]">{side === "before" ? (language === "en" ? "Table added" : "추가된 표") : (language === "en" ? "Table deleted" : "삭제된 표")}</p>
          : <OriginalTable
              table={table}
              side={side}
              itemIndex={itemIndex}
              scale={scale}
              foldUnchanged={foldUnchanged}
              targets={targets}
              activeTarget={activeTarget}
              onSelectTargetIndex={onSelectTargetIndex}
            />}
      </div>
    );
  }
  const isMissing = !location && !text;
  const isChangedSide = (side === "before" && (item.kind === "deleted" || item.kind === "changed"))
    || (side === "after" && (item.kind === "added" || item.kind === "changed"));

  return (
    <div className={documentBlockClasses(item, side, isMissing, first, last, false)} data-document-side={side} data-document-kind={item.kind} data-document-section={item.section} data-missing={isMissing || undefined} role="cell">
      <div className={documentMetadataClasses(item, false)} data-testid="document-block-meta">
        <small className="sr-only">{location || (side === "before" ? (language === "en" ? "Not in before" : "수정 전에는 없음") : (language === "en" ? "Not in after" : "수정 후에는 없음"))}</small>
        {(item.kind !== "unchanged" || item.moved) && <span className="rounded-md bg-[#f0f0f3]/90 px-1.5 py-1 text-xs font-extrabold text-[#57575e]">{changeKindLabel(item.kind, language)}{item.moved && item.kind !== "moved" ? ` · ${language === "en" ? "Moved" : "이동"}` : ""}</span>}
      </div>
      {isMissing
        ? <p className="m-0 text-center font-sans text-[13px] text-[#99999f]">{item.kind === "added" ? (language === "en" ? "Added item" : "추가된 항목") : (language === "en" ? "Deleted item" : "삭제된 항목")}</p>
        : <p className={documentParagraphClasses(item.kind)}>
          {isChangedSide || item.kind === "added" || item.kind === "deleted"
            ? <SideDiffText segments={item.segments} side={side} fallback={text} />
            : text || "\u00a0"}
        </p>}
      {objectLabels.length > 0 && <p className="my-1 text-xs text-blue-700">{objectLabels.join(" · ")}</p>}
        {formattingLabels.length > 0 && <p className="my-1 text-xs text-violet-700" data-testid="document-formatting-labels">{formattingLabels.join(" · ")}</p>}
      <InlineComments comments={item.comments ?? []} side={side} />
    </div>
  );
}

function documentBlockClasses(item: WordDocumentViewItem, side: "before" | "after", missing: boolean, first: boolean, last: boolean, table: boolean) {
  const changedBefore = side === "before" && (item.kind === "changed" || item.kind === "deleted");
  const changedAfter = side === "after" && (item.kind === "changed" || item.kind === "added");
  return cn(
    "relative min-h-0 min-w-0 border-x border-[#dddde1] bg-white px-9 py-px",
    first && "pt-7",
    last && "min-h-20 rounded-b-lg border-b pb-12 shadow-[0_9px_15px_rgba(35,38,45,.08)]",
    table && "py-2",
    missing && "flex flex-col justify-center bg-[repeating-linear-gradient(-45deg,#fafafa,#fafafa_9px,#f6f6f8_9px,#f6f6f8_18px)]",
    changedBefore && "shadow-[inset_3px_0_#0000ff]",
    changedAfter && "shadow-[inset_3px_0_#ff2d2d]",
    item.kind === "format" && "shadow-[inset_3px_0_#7c3aed]",
    item.kind === "comment" && "shadow-[inset_3px_0_#ff9f0a]",
    item.kind === "moved" && "shadow-[inset_3px_0_#0f8b8d]",
  );
}

function documentMetadataClasses(item: WordDocumentViewItem, inTable: boolean) {
  return cn(
    "pointer-events-none z-[2] flex justify-end",
    // The kind badge lives in the text flow so it can never cover document
    // text: paragraphs float it into the top-right corner and wrap the first
    // lines beside it; table blocks keep it on its own line above the table.
    // Narrow viewports flow it above the text on its own line as well
    // (a11y-contrast-20260921 C2, compare-badge-20261214).
    inTable ? "mb-1" : "float-right ml-2",
    "max-[820px]:float-none max-[820px]:static max-[820px]:mb-1",
    item.kind === "unchanged" && !item.moved && "hidden",
  );
}

function documentParagraphClasses(kind: WordDocumentViewItem["kind"]) {
  return cn(
    "m-0 whitespace-pre-wrap break-anywhere font-serif text-[15px] leading-relaxed text-justify",
    kind === "format" && "rounded-md bg-violet-500/10 px-1.5 py-1",
  );
}

function inlineCommentClasses(kind: WordCommentViewItem["kind"]) {
  return cn(
    "rounded-lg border border-amber-300 bg-amber-50 p-2.5",
    kind === "changed" && "border-l-[3px] border-l-amber-500",
    kind === "deleted" && "border-l-[3px] border-l-blue-700",
    kind === "added" && "border-l-[3px] border-l-red-600",
  );
}

function InlineComments({ comments, side }: { comments: WordCommentViewItem[]; side: "before" | "after" }) {
  const language = useAppLanguage();
  const visibleComments = comments.filter((comment) => side === "before" ? comment.before : comment.after);
  if (!visibleComments.length) return null;

  return (
    <div className="mt-3 flex flex-col gap-1.5 border-t border-dashed border-amber-300 pt-2.5">
      {visibleComments.map((comment, index) => {
        const author = side === "before" ? comment.beforeAuthor : comment.afterAuthor;
        const commentId = side === "before" ? comment.beforeId : comment.afterId;
        const text = side === "before" ? comment.before : comment.after;
        return (
          <aside className={inlineCommentClasses(comment.kind)} data-comment-kind={comment.kind} key={`${commentId}-${index}`}>
            <div className="flex items-center gap-1.5 text-amber-800 [&_svg]:shrink-0"><MessageSquare size={11} /><strong className="text-xs">{language === "en" ? "Comment" : "메모"}{author ? ` · ${author}` : ""}</strong></div>
            <p className="mt-1.5 font-sans text-[13px] leading-relaxed text-amber-950"><SideDiffText segments={comment.segments} side={side} fallback={text} /></p>
          </aside>
        );
      })}
    </div>
  );
}

function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setWidth(element.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

function changeKindLabel(kind: WordDocumentViewItem["kind"], language: "ko" | "en") {
  if (language === "en") return kind === "added" ? "Added" : kind === "deleted" ? "Deleted" : kind === "format" ? "Formatting changed" : kind === "comment" ? "Comment changed" : kind === "changed" ? "Content changed" : kind === "moved" ? "Moved" : "Unchanged";
  return kind === "added" ? "추가" : kind === "deleted" ? "삭제" : kind === "format" ? "서식 변경" : kind === "comment" ? "메모 변경" : kind === "changed" ? "내용 변경" : kind === "moved" ? "이동" : "변경 없음";
}
