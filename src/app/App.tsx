import { isToolPublished } from "./publicService";
import type { PdfOrganizePreset } from "../features/pdf-editor/pdfOrganizeDirect";
import type { PdfConvertPreset } from "../features/pdf-editor/pdfConvertDirect";
import { lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createRoutesFromElements, matchRoutes, Outlet, Route, Routes, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { ToolReady } from "../components/RouteErrorBoundary";
import { LocaleSwitchErrorAlert } from "../components/LanguageSwitcher";
import { Button } from "../components/ui/button";
import { setAdIneligible } from "./adEligibility";
import { holdAutoReload, recoverChunkError, release } from "./chunkRecovery";
import { withSiteBasePath } from "./siteBasePath";
import { AppShell } from "../components/AppShell";
import { ExcelMergerPage } from "../features/excel-merger/ExcelMergerPage";
import { DocumentCompareSessionProvider } from "../features/document-compare/documentCompareSession";
import { AboutPage } from "../pages/AboutPage";
import { ChangelogPage } from "../pages/ChangelogPage";
import { ContactPage } from "../pages/ContactPage";
import { HomePage } from "../pages/HomePage";
import { NotFoundPage } from "../pages/NotFoundPage";
import { LicensesPage } from "../pages/LicensesPage";
import { PrivacyPage } from "../pages/PrivacyPage";
import { TermsPage } from "../pages/TermsPage";
import { ToolsPage } from "../pages/ToolsPage";
import { LanguageLandingPage } from "../pages/LanguageLandingPage";
import { RouteErrorPage } from "../pages/RouteErrorPage";
import { UnavailableToolPage } from "../pages/UnavailableToolPage";
import type { PdfFinishPreset, PdfToolMode } from "../features/pdf-editor/types";
import type { QrMode } from "../features/qr-studio/QrStudioPage";
import { ActiveLanguageContext, InvalidLanguageRedirect, LocalizedNavigate } from "../i18n/routing";
import { ensureLanguageLoaded, isLanguageReady } from "../i18n/config";
import { isAppLanguage, type AppLanguage } from "../i18n/languages";

const DocumentMarkdownPage = lazy(() => import("../features/document-markdown/DocumentMarkdownPage").then(module => ({ default: module.DocumentMarkdownPage })));
const PdfConverterPage = lazy(() => import("../features/pdf-converter/PdfConverterPage").then((module) => ({ default: module.PdfConverterPage })));
const PdfEditorPage = lazy(() => import("../features/pdf-editor/PdfEditorPage").then((module) => ({ default: module.PdfEditorPage })));
const HwpEditorPage = lazy(() => import("../features/hwp-editor/HwpEditorPage").then((module) => ({ default: module.HwpEditorPage })));
const DocumentComparePage = lazy(() => import("../features/document-compare/DocumentComparePage").then((module) => ({ default: module.DocumentComparePage })));
const PreSendCheckPage = lazy(() => import("../features/pre-send-check/PreSendCheckPage").then((module) => ({ default: module.PreSendCheckPage })));
const DocumentCompareResultPage = lazy(() => import("../features/document-compare/DocumentCompareResultPage").then((module) => ({ default: module.DocumentCompareResultPage })));
const PdfComparePage = lazy(() => import("../features/pdf-compare/PdfComparePage").then((module) => ({ default: module.PdfComparePage })));
const ExcelComparePage = lazy(() => import("../features/excel-compare/ExcelComparePage").then((module) => ({ default: module.ExcelComparePage })));
const ExcelCleanerPage = lazy(() => import("../features/excel-cleaner/ExcelCleanerPage").then((module) => ({ default: module.ExcelCleanerPage })));
const ExcelLookupPage = lazy(() => import("../features/excel-lookup/ExcelLookupPage").then((module) => ({ default: module.ExcelLookupPage })));
const DocumentGeneratorPage = lazy(() => import("../features/document-generator/DocumentGeneratorPage").then((module) => ({ default: module.DocumentGeneratorPage })));
const TableExtractorPage = lazy(() => import("../features/table-extractor/TableExtractorPage").then((module) => ({ default: module.TableExtractorPage })));
const DocumentCompressorPage = lazy(() => import("../features/document-compressor/DocumentCompressorPage").then((module) => ({ default: module.DocumentCompressorPage })));
const ProductBannerPage = lazy(() => import("../features/product-banner/ProductBannerPage").then((module) => ({ default: module.ProductBannerPage })));
const AudioStudioPage = lazy(() => import("../features/audio-studio/AudioStudioPage").then((module) => ({ default: module.AudioStudioPage })));
const ImageStudioPage = lazy(() => import("../features/image-studio/ImageStudioPage").then((module) => ({ default: module.ImageStudioPage })));
const TextToolsPage = lazy(() => import("../features/text-tools/TextToolsPage").then((module) => ({ default: module.TextToolsPage })));
const TextComparePage = lazy(() => import("../features/text-compare/TextComparePage").then((module) => ({ default: module.TextComparePage })));
const ImageComparePage = lazy(() => import("../features/image-compare/ImageComparePage").then((module) => ({ default: module.ImageComparePage })));
const FolderComparePage = lazy(() => import("../features/folder-compare/FolderComparePage").then((module) => ({ default: module.FolderComparePage })));
const TextFormatterPage = lazy(() => import("../features/text-formatter/TextFormatterPage").then((module) => ({ default: module.TextFormatterPage })));
const WorkCalculatorPage = lazy(() => import("../features/work-calculator/WorkCalculatorPage").then((module) => ({ default: module.WorkCalculatorPage })));
const TimezoneCalculatorPage = lazy(() => import("../features/timezone-calculator/TimezoneCalculatorPage").then((module) => ({ default: module.TimezoneCalculatorPage })));
const PayrollCalculatorPage = lazy(() => import("../features/payroll-calculator/PayrollCalculatorPage").then((module) => ({ default: module.PayrollCalculatorPage })));
const TenureCalculatorPage = lazy(() => import("../features/tenure-calculator/TenureCalculatorPage").then((module) => ({ default: module.TenureCalculatorPage })));
const DocumentRedactorPage = lazy(() => import("../features/document-redactor/DocumentRedactorPage").then(module => ({default: module.DocumentRedactorPage})));
const ImagePrivacyPage = lazy(() => import("../features/image-privacy/ImagePrivacyPage").then((module) => ({ default: module.ImagePrivacyPage })));
const SecurityToolsPage = lazy(() => import("../features/security-tools/SecurityToolsPage").then((module) => ({ default: module.SecurityToolsPage })));
const QrStudioPage = lazy(() => import("../features/qr-studio/QrStudioPage").then((module) => ({ default: module.QrStudioPage })));
const DataConverterPage = lazy(() => import("../features/data-converter/DataConverterPage").then((module) => ({ default: module.DataConverterPage })));
const OfficeEditorPage = lazy(() => import("../features/office-editor/OfficeEditorPage").then((module) => ({ default: module.OfficeEditorPage })));
const OfficeEditorAppPage = lazy(() => import("../features/office-editor/OfficeEditorAppPage").then((module) => ({ default: module.OfficeEditorAppPage })));
const PhotoEditorLandingPage = lazy(() => import("../features/photo-editor/PhotoEditorLandingPage").then((module) => ({ default: module.PhotoEditorLandingPage })));
const PhotoEditorAppPage = lazy(() => import("../features/photo-editor/PhotoEditorAppPage").then((module) => ({ default: module.PhotoEditorAppPage })));
const MarketCalendarPage = lazy(() => import("../features/market-calendar/MarketCalendarPage").then(module => ({ default: module.MarketCalendarPage })));
const FolioTraceRoute = lazy(() => import("../features/foliotrace/FolioTraceRoute").then((module) => ({ default: module.FolioTraceRoute })));
const VideoStudioPage = __VIDEO_STUDIO_PUBLIC__ ? lazy(() => import("../features/video-studio/VideoStudioPage").then((module) => ({ default: module.VideoStudioPage }))) : null;

const localizedAliasRoutes = (
  <>
    <Route path="tools/pdf-editor/image-to-pdf" element={<LocalizedNavigate to="/tools/pdf-converter/image-to-pdf" />} />
    <Route path="tools/pdf-editor/pdf-to-image" element={<LocalizedNavigate to="/tools/pdf-converter/pdf-to-image" />} />
    <Route path="tools/pdf-editor/convert" element={<LocalizedNavigate to="/tools/pdf-converter/pdf-to-document" />} />
    <Route path="tools/pdf-editor/ocr" element={<LocalizedNavigate to="/tools/pdf-converter/pdf-to-document/ocr" />} />
    <Route path="tools/word-compare/*" element={<LocalizedNavigate to="/tools/document-compare" />} />
    <Route path="tools/hwp-compare/*" element={<LocalizedNavigate to="/tools/document-compare" />} />
    <Route path="hwp-editor" element={<LocalizedNavigate to="/tools/hwp-editor" />} />
    <Route path="audio-studio" element={<LocalizedNavigate to="/tools/audio-studio" />} />
    <Route path="image-studio" element={<LocalizedNavigate to="/tools/image-studio" />} />
    <Route path="tools/text-merger" element={<LocalizedNavigate to="/tools/text-tools?tab=merge" />} />
    <Route path="text-merger" element={<LocalizedNavigate to="/tools/text-tools?tab=merge" />} />
    <Route path="text-tools" element={<LocalizedNavigate to="/tools/text-tools" />} />
    <Route path="text-formatter" element={<LocalizedNavigate to="/tools/text-formatter" />} />
    <Route path="work-calculator" element={<LocalizedNavigate to="/tools/work-calculator" />} />
    <Route path="timezone-calculator" element={<LocalizedNavigate to="/tools/timezone-calculator" />} />
    <Route path="payroll-calculator" element={<LocalizedNavigate to="/tools/payroll-calculator" />} />
    <Route path="tenure-calculator" element={<LocalizedNavigate to="/tools/tenure-calculator" />} />
    <Route path="document-redactor" element={<LocalizedNavigate to="/tools/document-redactor" />} />
    <Route path="document-generator" element={<LocalizedNavigate to="/tools/document-generator" />} />
    <Route path="image-privacy" element={<LocalizedNavigate to="/tools/image-privacy" />} />
    <Route path="security-tools" element={<LocalizedNavigate to="/tools/security-tools" />} />
    <Route path="qr-studio" element={<LocalizedNavigate to="/tools/qr-studio" />} />
    <Route path="data-converter" element={<LocalizedNavigate to="/tools/data-converter" />} />
    {__VIDEO_STUDIO_PUBLIC__ && <Route path="video-studio/*" element={<LocalizedNavigate to="/tools/video-studio/" />} />}
  </>
);
const aliasMatches = createRoutesFromElements(localizedAliasRoutes);
const isAliasPath = (path: string) => matchRoutes(aliasMatches, path) !== null || /^\/video-studio(?:\/|$)/i.test(path);

export function App() {
  return (
    <Routes>
      <Route index element={<LanguageLandingPage />} />
      <Route path=":lang" element={<LanguageLayout />}>
        <Route path="error" element={<RouteErrorPage />} />
        {localizedAliasRoutes}
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="tools" element={<ToolsPage />} />
          <Route path="tools/market-calendar" element={<LazyToolRoute label="Market calendar"><MarketCalendarPage /></LazyToolRoute>} />
          <Route path="tools/foliotrace" element={<LazyToolRoute label="FolioTrace"><FolioTraceRoute /></LazyToolRoute>} />
          <Route path="tools/excel-merger" element={<ToolReady><ExcelMergerPage /></ToolReady>} />
          <Route path="tools/excel-merger/xls-preserve" element={<ToolReady><ExcelMergerPage /></ToolReady>} />
          <Route path="tools/excel-compare" element={<PublishedComparison id="excel-compare"><LazyToolRoute label="Excel compare"><ExcelComparePage /></LazyToolRoute></PublishedComparison>} />
          <Route path="tools/excel-cleaner" element={<LazyToolRoute label="Excel data cleaner"><ExcelCleanerPage /></LazyToolRoute>} />
          <Route path="tools/excel-lookup" element={<LazyToolRoute label="Excel Lookup & Fill"><ExcelLookupPage /></LazyToolRoute>} />
          <Route path="tools/table-extractor" element={<LazyToolRoute label="Table extractor"><TableExtractorPage /></LazyToolRoute>} />
          <Route path="tools/document-compressor" element={<LazyToolRoute label="Document compressor"><DocumentCompressorPage /></LazyToolRoute>} />
          <Route path="tools/document-generator" element={<LazyToolRoute label="Document generator"><DocumentGeneratorPage /></LazyToolRoute>} />
          <Route path="tools/pdf-editor" element={<PdfRoute mode="organize" />} />
          <Route path="tools/pdf-editor/merge" element={<PdfRoute mode="organize" organizePreset={{ purpose: "merge", outputMode: "merged", quickSplit: false }} />} />
<Route path="tools/pdf-editor/split" element={<PdfRoute mode="organize" organizePreset={{ purpose: "split", outputMode: "ranges", quickSplit: true }} />} />
<Route path="tools/pdf-editor/delete" element={<PdfRoute mode="organize" organizePreset={{ purpose: "delete", outputMode: "merged", quickSplit: false, postLoadFocus: "delete" }} />} />
<Route path="tools/pdf-editor/rotate" element={<PdfRoute mode="organize" organizePreset={{ purpose: "rotate", outputMode: "merged", quickSplit: false, postLoadFocus: "rotate" }} />} />
          <Route path="tools/document-markdown" element={<LazyToolRoute label="Document to Markdown"><DocumentMarkdownPage /></LazyToolRoute>} />
          <Route path="tools/pdf-converter" element={<LazyToolRoute label="PDF converter"><PdfConverterPage mode="image-to-pdf" /></LazyToolRoute>} />
          <Route path="tools/pdf-converter/image-to-pdf" element={<LazyToolRoute label="Image to PDF"><PdfConverterPage mode="image-to-pdf" /></LazyToolRoute>} />
          <Route path="tools/pdf-converter/document-to-pdf" element={<LazyToolRoute label="Document to PDF"><PdfConverterPage mode="document-to-pdf" /></LazyToolRoute>} />
          <Route path="tools/pdf-converter/pdf-to-document/ocr" element={<LazyToolRoute label="PDF OCR"><PdfConverterPage mode="pdf-to-document" convertPreset={{ purpose: "ocr", format: "searchable-pdf", pageRange: "" }} /></LazyToolRoute>} />
          <Route path="tools/pdf-converter/pdf-to-document" element={<LazyToolRoute label="PDF to document"><PdfConverterPage mode="pdf-to-document" /></LazyToolRoute>} />
          <Route path="tools/pdf-converter/pdf-to-image" element={<LazyToolRoute label="PDF to image"><PdfConverterPage mode="pdf-to-image" /></LazyToolRoute>} />
          <Route path="tools/pdf-editor/finish" element={<PdfRoute mode="finish" finishPreset={{ initialTab: "page-numbers" }} />} />
          <Route path="tools/pdf-editor/page-numbers" element={<PdfRoute mode="finish" finishPreset={{ initialTab: "page-numbers" }} />} />
          <Route path="tools/pdf-editor/header-footer" element={<PdfRoute mode="finish" finishPreset={{ initialTab: "header-footer" }} />} />
          <Route path="tools/pdf-editor/watermark" element={<PdfRoute mode="finish" finishPreset={{ initialTab: "watermark" }} />} />
          <Route path="tools/pdf-editor/stamp" element={<PdfRoute mode="finish" finishPreset={{ initialTab: "stamp" }} />} />
          <Route path="tools/document-compare" element={<PublishedComparison id="document-compare"><DocumentCompareSessionProvider /></PublishedComparison>}>
            <Route index element={<LazyToolRoute label="Document compare"><DocumentComparePage /></LazyToolRoute>} />
            <Route path="results/:pairNumber" element={<LazyToolRoute label="Document comparison results"><DocumentCompareResultPage /></LazyToolRoute>} />
            <Route path="page-view" element={<LazyToolRoute label="Document comparison results"><DocumentCompareResultPage isolatedPageView /></LazyToolRoute>} />
          </Route>
          <Route path="tools/pre-send-check" element={<LazyToolRoute label="Pre-send document check"><PreSendCheckPage /></LazyToolRoute>} />
          <Route path="tools/pdf-compare" element={<PublishedComparison id="pdf-compare"><LazyToolRoute label="PDF compare"><PdfComparePage /></LazyToolRoute></PublishedComparison>} />
          <Route path="tools/hwp-editor" element={<LazyToolRoute label="HWP editor"><HwpEditorPage /></LazyToolRoute>} />
          <Route path="tools/office-editor" element={<LazyToolRoute label="Office editor"><OfficeEditorPage /></LazyToolRoute>} />
          <Route path="tools/office-editor/app" element={<LazyToolRoute label="Office editor workspace"><OfficeEditorAppPage /></LazyToolRoute>} />
          <Route path="tools/photo-editor" element={<LazyToolRoute label="Layered Photo Editor"><PhotoEditorLandingPage /></LazyToolRoute>} />
          <Route path="tools/photo-editor/app" element={<LazyToolRoute label="Layered Photo Editor Workspace"><PhotoEditorAppPage /></LazyToolRoute>} />
          {__VIDEO_STUDIO_PUBLIC__ && VideoStudioPage ? <>
            <Route path="tools/video-studio" element={<LazyToolRoute label="Video Studio"><VideoStudioPage /></LazyToolRoute>} />
            <Route path="tools/video-studio/trim" element={<LazyToolRoute label="Video Studio"><VideoStudioPage preset={{ purpose: "trim", allGroupsOneFile: false, outputMode: "individual", outputFormat: "mp4", audioMode: "copy" }} /></LazyToolRoute>} />
            <Route path="tools/video-studio/merge" element={<LazyToolRoute label="Video Studio"><VideoStudioPage preset={{ purpose: "merge", allGroupsOneFile: true, outputMode: "individual", outputFormat: "mp4", audioMode: "copy" }} /></LazyToolRoute>} />
            <Route path="tools/video-studio/extract-audio" element={<LazyToolRoute label="Video Studio"><VideoStudioPage preset={{ purpose: "extract-audio", allGroupsOneFile: false, outputMode: "individual", outputFormat: "mp3", audioMode: "copy" }} /></LazyToolRoute>} />
          </> : <Route path="tools/video-studio/*" element={<UnavailableToolPage />} />}
          <Route path="tools/product-banner" element={<LazyToolRoute label="AliExpress Ad Banner Builder"><ProductBannerPage /></LazyToolRoute>} />
          <Route path="tools/audio-studio" element={<LazyToolRoute label="Audio Studio"><AudioStudioPage /></LazyToolRoute>} />
          <Route path="tools/audio-studio/trim" element={<LazyToolRoute label="Audio Studio"><AudioStudioPage preset={{ purpose: "trim" }} /></LazyToolRoute>} />
          <Route path="tools/image-studio" element={<LazyToolRoute label="Image Editor"><ImageStudioPage /></LazyToolRoute>} />
          <Route path="tools/image-studio/resize" element={<LazyToolRoute label="Image Editor"><ImageStudioPage preset={{ purpose: "resize", tab: "editor", panel: "size", interactionMode: "select" }} /></LazyToolRoute>} />
          <Route path="tools/image-studio/mosaic" element={<LazyToolRoute label="Image Editor"><ImageStudioPage preset={{ purpose: "mosaic", tab: "editor", panel: "effect", interactionMode: "effect", regionEffect: "mosaic" }} /></LazyToolRoute>} />
          <Route path="tools/image-studio/watermark" element={<LazyToolRoute label="Image Editor"><ImageStudioPage preset={{ purpose: "watermark", tab: "editor", panel: "text", interactionMode: "select", text: "" }} /></LazyToolRoute>} />
          <Route path="tools/text-tools" element={<LazyToolRoute label="Text Tools"><TextToolsPage /></LazyToolRoute>} />
          <Route path="tools/text-compare" element={<PublishedComparison id="text-compare"><LazyToolRoute label="Text compare"><TextComparePage /></LazyToolRoute></PublishedComparison>} />
          <Route path="tools/image-compare" element={<PublishedComparison id="image-compare"><LazyToolRoute label="Image compare"><ImageComparePage /></LazyToolRoute></PublishedComparison>} />
          <Route path="tools/folder-compare" element={<PublishedComparison id="folder-compare"><LazyToolRoute label="Folder compare"><FolderComparePage /></LazyToolRoute></PublishedComparison>} />
          <Route path="tools/text-formatter" element={<LazyToolRoute label="Formatter"><TextFormatterPage /></LazyToolRoute>} />
          <Route path="tools/work-calculator" element={<LazyToolRoute label="Workday Calculator"><WorkCalculatorPage /></LazyToolRoute>} />
          <Route path="tools/timezone-calculator" element={<LazyToolRoute label="World Time Planner"><TimezoneCalculatorPage /></LazyToolRoute>} />
          <Route path="tools/payroll-calculator" element={<LazyToolRoute label="Payroll Calculator"><PayrollCalculatorPage /></LazyToolRoute>} />
          <Route path="tools/tenure-calculator" element={<LazyToolRoute label="Tenure Calculator"><TenureCalculatorPage /></LazyToolRoute>} />
          <Route path="tools/document-redactor" element={<LazyToolRoute label="Document redaction"><DocumentRedactorPage /></LazyToolRoute>} />
          <Route path="tools/image-privacy" element={<LazyToolRoute label="Photo Metadata Remover"><ImagePrivacyPage /></LazyToolRoute>} />
          <Route path="tools/security-tools" element={<LazyToolRoute label="Password Generator"><SecurityToolsPage /></LazyToolRoute>} />
          <Route path="tools/qr-studio" element={<QrRoute mode="create" />} />
          <Route path="tools/qr-studio/bulk" element={<QrRoute mode="bulk" />} />
          <Route path="tools/data-converter" element={<LazyToolRoute label="Table Data Converter"><DataConverterPage /></LazyToolRoute>} />
          {!__VIDEO_STUDIO_PUBLIC__ && <Route path="video-studio/*" element={<UnavailableToolPage />} />}
          <Route path="about" element={<div data-ad-content-ready="true"><AboutPage /></div>} />
          <Route path="changelog" element={<div data-ad-content-ready="true"><ChangelogPage /></div>} />
          <Route path="privacy" element={<div data-ad-unavailable="true"><PrivacyPage /></div>} />
          <Route path="terms" element={<div data-ad-unavailable="true"><TermsPage /></div>} />
          <Route path="contact" element={<div data-ad-unavailable="true"><ContactPage /></div>} />
          <Route path="licenses" element={<div data-ad-unavailable="true"><LicensesPage /></div>} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
      <Route path="*" element={<InvalidLanguageRedirect isAliasPath={isAliasPath} />} />
    </Routes>
  );
}

function LanguageLayout() {
  const { lang } = useParams();
  const { t, i18n } = useTranslation("common");
  const validLanguage = isAppLanguage(lang) ? lang : null;
  const [committedLanguage, setCommittedLanguage] = useState<AppLanguage | null>(() => (
    validLanguage && isLanguageReady(validLanguage) ? validLanguage : null
  ));
  const [failure, setFailure] = useState<{ language: AppLanguage; kind: "recovering" | "failed" | "inline" } | null>(null);
  const requestIdRef = useRef(0);
  const hasMountedRef = useRef(committedLanguage !== null);
  if (committedLanguage !== null) hasMountedRef.current = true;

  const isTargetReady = validLanguage !== null && isLanguageReady(validLanguage);
  const displayLanguage: AppLanguage | null = isTargetReady ? validLanguage : committedLanguage;
  const activeFailure = !isTargetReady && failure?.language === validLanguage ? failure.kind : null;

  useLayoutEffect(() => {
    const requestId = ++requestIdRef.current;
    if (!validLanguage) return;
    const clearFlags = () => {
      setAdIneligible("routePending", false);
      setAdIneligible("routeError", false);
    };
    if (isLanguageReady(validLanguage)) {
      clearFlags();
      if (i18n.resolvedLanguage !== validLanguage) void i18n.changeLanguage(validLanguage);
      document.documentElement.lang = validLanguage;
      setFailure((current) => (current === null ? current : null));
      setCommittedLanguage((current) => (current === validLanguage ? current : validLanguage));
      return clearFlags;
    }
    setAdIneligible("routeError", false);
    setAdIneligible("routePending", true);
    setFailure((current) => (current === null ? current : null));
    const mounted = hasMountedRef.current;
    if (mounted) holdAutoReload();
    ensureLanguageLoaded(validLanguage).then(async () => {
      if (mounted) release();
      if (requestIdRef.current !== requestId) return;
      await i18n.changeLanguage(validLanguage);
      if (requestIdRef.current !== requestId) return;
      document.documentElement.lang = validLanguage;
      setCommittedLanguage(validLanguage);
      setFailure(null);
      setAdIneligible("routePending", false);
    }).catch(async (error: unknown) => {
      if (mounted) {
        release();
        if (requestIdRef.current !== requestId) return;
        setAdIneligible("routePending", false);
        setFailure({ language: validLanguage, kind: "inline" });
        return;
      }
      if (requestIdRef.current !== requestId) return;
      const recovered = await Promise.resolve(recoverChunkError(error));
      if (requestIdRef.current !== requestId) return;
      setAdIneligible("routePending", false);
      if (recovered) {
        setAdIneligible("routePending", true);
        setFailure({ language: validLanguage, kind: "recovering" });
      } else {
        setAdIneligible("routeError", true);
        setFailure({ language: validLanguage, kind: "failed" });
      }
    });
    return () => {
      if (requestIdRef.current === requestId) requestIdRef.current += 1;
      clearFlags();
    };
  }, [i18n, isTargetReady, validLanguage]);

  if (!validLanguage) return <InvalidLanguageRedirect isAliasPath={isAliasPath} />;
  if (activeFailure === "recovering") return <LanguageLoadFailure language={validLanguage} recovering />;
  if (activeFailure === "failed") return <LanguageLoadFailure language={validLanguage} recovering={false} />;
  if (!displayLanguage) {
    return <div className="page tool-page page-enter tool-route-loading min-h-screen" role="status">{t("status.preparing")}</div>;
  }
  return (
    <ActiveLanguageContext.Provider value={displayLanguage}>
      <Outlet />
      {activeFailure === "inline" && <LocaleSwitchErrorAlert onDismiss={() => setFailure(null)} />}
    </ActiveLanguageContext.Provider>
  );
}

function LanguageLoadFailure({ language, recovering }: { language: AppLanguage; recovering: boolean }) {
  const { t } = useTranslation("common");
  const goHome = () => window.location.assign(withSiteBasePath(`/${language}/`, import.meta.env.BASE_URL));
  return (
    <div
      className="page tool-page tool-route-loading min-h-screen outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      role={recovering ? "status" : "alert"}
      data-route-recovering={recovering ? true : undefined}
      data-route-error={recovering ? undefined : true}
    >
      <div className="grid max-w-lg gap-4 px-4 text-center text-foreground">
        <p>{t(recovering ? "recovery.reloading" : "recovery.toolFailed")}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="button" onClick={goHome}>{t("recovery.goHome")}</Button>
          {!recovering && <Button type="button" variant="outline" onClick={() => window.location.reload()}>{t("recovery.retry")}</Button>}
        </div>
      </div>
    </div>
  );
}

type PdfRouteProps =
  | { mode: "organize"; organizePreset?: PdfOrganizePreset; finishPreset?: never }
  | { mode: "convert"; convertPreset?: PdfConvertPreset; finishPreset?: never }
  | { mode: "finish"; finishPreset: PdfFinishPreset };

function ToolRouteLoading({ tool }: { tool: string }) {
  const { t, i18n } = useTranslation("common");
  useLayoutEffect(() => {
    setAdIneligible("routePending", true);
    return () => setAdIneligible("routePending", false);
  }, []);
  const koreanToolNames: Record<string, string> = { "Image Editor": "이미지 편집", "PDF converter": "PDF 변환", "Image to PDF": "이미지 → PDF", "PDF to image": "PDF → 이미지", "Document to PDF": "문서 → PDF", "PDF to document": "PDF → 문서", "PDF OCR": "PDF 문자 인식", "Document to Markdown": "문서 → Markdown", "PDF Tools": "PDF 도구", "Pre-send document check": "발송 전 문서 점검", "Layered Photo Editor": "레이어 사진 편집기", "Layered Photo Editor Workspace": "레이어 사진 편집기 작업 화면", "Excel Lookup & Fill": "엑셀 값 찾아 채우기" };
  const localizedTool = i18n.resolvedLanguage?.startsWith("ko") ? koreanToolNames[tool] ?? tool : tool;
  return <div className="page tool-page page-enter tool-route-loading min-h-screen" role="status">{t("status.loadingTool", { tool: localizedTool })}</div>;
}

function PdfRoute(props: PdfRouteProps) {

  const { t } = useTranslation("common");
  return <Suspense fallback={<ToolRouteLoading tool="PDF Tools" />}><ToolReady><PdfEditorPage {...props} /></ToolReady></Suspense>;
}

function QrRoute({ mode }: { mode: QrMode }) {
  const { t } = useTranslation("common");
  return <Suspense fallback={<ToolRouteLoading tool="QR Studio" />}><ToolReady><QrStudioPage initialMode={mode} /></ToolReady></Suspense>;
}

function LazyToolRoute({ label, children }: { label: string; children: React.ReactNode }) {
  const { t } = useTranslation("common");
  return <Suspense fallback={<ToolRouteLoading tool={label} />}><ToolReady>{children}</ToolReady></Suspense>;
}

function PublishedComparison({id,children}:{id:string;children:ReactNode}){return isToolPublished(id)?children:<UnavailableToolPage comparison/>;}
