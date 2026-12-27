import { ToolIntro } from "../../components/ToolIntro";
import { AlertTriangle, Camera, Download, FileArchive, FileSpreadsheet, FileText, ImagePlus, QrCode, ScanLine, Share2, ShieldCheck } from "lucide-react";
import { lazy, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { UtilityPage, UtilitySectionCard } from "../../components/UtilitySurface";
import { PageHeader, PrimaryButton, SegmentedControl } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { downloadBlob } from "../../utils/blobDownload.ts";
import { resolveFeatureMessage } from "../../i18n/featureMessages";
import {
  buildQrSvg,
  buildSingleQrPayload,
  contrastRatio,
  DEFAULT_QR_SINGLE_FIELDS,
  effectiveSingleDesign,
  qrCardSuggestion,
  qrSingleErrorKey,
  qrVerificationStatus,
  type QrCardContent,
  type QrCardCopy,
  type QrCardPreset,
  type QrSingleFields,
  type QrSingleType,
} from "./qrSingle.ts";
import { createQrCanvas, paintQrCanvas, renderQrCardCanvas } from "./qrSingleCard.ts";
import { cameraErrorMessage, canvasToBlob, CHECKERBOARD_STYLE, clearCanvas, computeScanCaptureDimensions, dataUrlToBlob, fileToDataUrl, loadLogo, safeHttpUrl, verifyCanvasQr } from "./qrStudioHelpers.ts";
import { QrCardTemplateSection } from "./QrCardTemplateSection.tsx";
import { QrScanSection } from "./QrScanSection.tsx";
import { QrSingleTypeFields } from "./QrSingleTypeFields.tsx";

const QrBulkPanel = lazy(() => import("./QrBulkPanel").then((module) => ({ default: module.QrBulkPanel })));

export type QrMode = "create" | "scan" | "bulk";

export function QrStudioPage({ initialMode = "create" }: { initialMode?: QrMode }) {
  const { t, i18n } = useTranslation("features");
  const [mode, setMode] = useState<QrMode>(initialMode);
  const [selectedType, setSelectedType] = useState<QrSingleType>("url");
  const [fields, setFields] = useState<QrSingleFields>(() => ({ ...DEFAULT_QR_SINGLE_FIELDS }));
  const [size, setSize] = useState(640);
  const [dark, setDark] = useState("#111118");
  const [light, setLight] = useState("#ffffff");
  const [transparent, setTransparent] = useState(false);
  const [margin, setMargin] = useState(3);
  const [errorCorrection, setErrorCorrection] = useState<"L" | "M" | "Q" | "H">("H");
  const [logo, setLogo] = useState<File>();
  const [verify, setVerify] = useState<{ status: "idle" | "verified" | "warning"; ratio: number }>({ status: "idle", ratio: 0 });
  const [scanFiles, setScanFiles] = useState<File[]>([]);
  const [scanned, setScanned] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [qrReady, setQrReady] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState("");
  const [cardPreset, setCardPreset] = useState<QrCardPreset>("light");
  const [cardEdits, setCardEdits] = useState<Partial<QrCardContent>>({});
  const [cardBusy, setCardBusy] = useState<"" | "png" | "pdf">("");
  const [cardError, setCardError] = useState("");
  const [completedKey, setCompletedKey] = useState<number | null>(null);
  const markCompleted = () => setCompletedKey(value => (value ?? 0) + 1);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement>(null);
  const scanResultRef = useRef<HTMLDivElement>(null);
  const fileWorkerRef = useRef<Worker | undefined>(undefined);
  const cameraWorkerRef = useRef<Worker | undefined>(undefined);
  const cameraStreamRef = useRef<MediaStream | undefined>(undefined);
  const cameraTimerRef = useRef<number | undefined>(undefined);
  const captureInFlightRef = useRef(false);
  const captureFrameRef = useRef<(() => void) | undefined>(undefined);
  const qrGenerationRef = useRef(0);
  const fontLoaderRef = useRef<ReturnType<typeof import("./qrLabelFont.ts").createQrLabelFontLoader> | undefined>(undefined);

  useEffect(() => {
    setMode(initialMode);
    setCompletedKey(null);
  }, [initialMode]);

  const releaseCameraResources = useCallback(() => {
    window.clearTimeout(cameraTimerRef.current);
    cameraTimerRef.current = undefined;
    captureFrameRef.current = undefined;
    captureInFlightRef.current = false;
    cameraWorkerRef.current?.terminate();
    cameraWorkerRef.current = undefined;
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = undefined;
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    releaseCameraResources();
    setCameraActive(false);
    setCameraStarting(false);
  }, [releaseCameraResources]);

  useEffect(() => () => {
    fileWorkerRef.current?.terminate();
    releaseCameraResources();
    fontLoaderRef.current?.dispose();
    fontLoaderRef.current = undefined;
  }, [releaseCameraResources]);

  const setField = <K extends keyof QrSingleFields,>(key: K, value: QrSingleFields[K]) => {
    setFields((current) => ({ ...current, [key]: value }));
  };

  const chooseType = (next: QrSingleType) => {
    if (next === selectedType) return;
    setSelectedType(next);
    setCardEdits({});
    setCardError("");
  };

  useEffect(() => {
    const generation = ++qrGenerationRef.current;
    setQrReady(false);
    setVerify({ status: "idle", ratio: 0 });
    clearCanvas(canvasRef.current);
    if (mode !== "create") return () => { qrGenerationRef.current += 1; };
    let releaseLogo: (() => void) | undefined;
    const run = async () => {
      let payload: string;
      try {
        payload = buildSingleQrPayload(selectedType, fields);
      } catch (reason) {
        if (generation === qrGenerationRef.current) setError(t(`qr.single.errors.${qrSingleErrorKey(reason)}`));
        return;
      }
      const design = effectiveSingleDesign({ size, dark, light, transparent, margin, errorCorrection }, Boolean(logo));
      try {
        let logoImage: HTMLImageElement | undefined;
        if (logo) {
          const loaded = await loadLogo(logo, t("qr.errors.logo"));
          releaseLogo = loaded.release;
          logoImage = loaded.image;
        }
        if (generation !== qrGenerationRef.current) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        await paintQrCanvas(canvas, payload, design, logoImage);
        if (generation !== qrGenerationRef.current) return;
        setError("");
        setQrReady(true);
        const background = design.transparent ? "#ffffff" : design.light;
        setVerify({
          status: qrVerificationStatus(verifyCanvasQr(canvas, payload).matches, design.dark, background),
          ratio: contrastRatio(design.dark, background),
        });
      } catch (reason) {
        if (generation !== qrGenerationRef.current) return;
        clearCanvas(canvasRef.current);
        setQrReady(false);
        const message = reason instanceof Error && reason.message === t("qr.errors.logo")
          ? t("qr.errors.logo")
          : t(`qr.single.errors.${qrSingleErrorKey(reason)}`);
        setError(message);
      } finally {
        releaseLogo?.();
      }
    };
    void run();
    return () => { qrGenerationRef.current += 1; };
  }, [mode, selectedType, fields, size, dark, light, transparent, margin, errorCorrection, logo, i18n.language, t]);

  useEffect(() => {
    if (mode !== "scan" || (!scanned && !error) || !window.matchMedia("(max-width: 620px)").matches) return;
    const frame = window.requestAnimationFrame(() => scanResultRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
    return () => window.cancelAnimationFrame(frame);
  }, [mode, scanned, error]);

  const download = () => qrReady && canvasRef.current?.toBlob((blob) => {
    if (!blob) return;
    downloadBlob(blob, "worklazy-qr.png");
    markCompleted();
  }, "image/png");

  const downloadSvg = async () => {
    if (!qrReady) return;
    try {
      const payload = buildSingleQrPayload(selectedType, fields);
      const design = effectiveSingleDesign({ size, dark, light, transparent, margin, errorCorrection }, Boolean(logo));
      const logoDataUrl = logo ? await fileToDataUrl(logo) : undefined;
      const svg = await buildQrSvg(payload, design, Boolean(logo), logoDataUrl);
      downloadBlob(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), "worklazy-qr.svg");
      markCompleted();
    } catch (reason) {
      setError(t(`qr.single.errors.${qrSingleErrorKey(reason)}`));
    }
  };

  const shareQr = () => {
    const canvas = canvasRef.current;
    if (!qrReady || !canvas || typeof navigator.share !== "function") return download();
    const blob = dataUrlToBlob(canvas.toDataURL("image/png"));
    const file = new File([blob], "worklazy-qr.png", { type: "image/png" });
    if (typeof navigator.canShare === "function" && !navigator.canShare({ files: [file] })) return download();
    void navigator.share({ title: t("qr.shareTitle"), files: [file] }).then(markCompleted).catch((reason) => {
      if (!(reason instanceof DOMException && reason.name === "AbortError")) download();
    });
  };

  const cardCopy: QrCardCopy = {
    wifiTitle: t("qr.card.defaults.wifiTitle"),
    wifiFooter: t("qr.card.defaults.wifiFooter"),
    vcardFooter: t("qr.card.defaults.vcardFooter"),
    urlTitle: t("qr.card.defaults.urlTitle"),
    urlFooter: t("qr.card.defaults.urlFooter"),
    telTitle: t("qr.card.defaults.telTitle"),
    smsTitle: t("qr.card.defaults.smsTitle"),
    emailTitle: t("qr.card.defaults.emailTitle"),
    textTitle: t("qr.card.defaults.textTitle"),
    genericFooter: t("qr.card.defaults.genericFooter"),
    genericTitle: t("qr.card.defaults.genericTitle"),
    ssidLabel: t("qr.card.defaults.ssidLabel"),
    passwordLabel: t("qr.card.defaults.passwordLabel"),
  };
  const cardSuggestion = qrCardSuggestion(selectedType, fields, cardCopy);
  const cardContent: QrCardContent = {
    title: cardEdits.title ?? cardSuggestion.title,
    subtitle: cardEdits.subtitle ?? cardSuggestion.subtitle,
    footer: cardEdits.footer ?? cardSuggestion.footer,
  };
  const logoDesign = effectiveSingleDesign({ size, dark, light, transparent, margin, errorCorrection }, Boolean(logo));

  const downloadCardPng = async () => {
    if (!qrReady || cardBusy) return;
    setCardBusy("png");
    setCardError("");
    let releaseLogo: (() => void) | undefined;
    try {
      const payload = buildSingleQrPayload(selectedType, fields);
      let logoImage: HTMLImageElement | undefined;
      if (logo) {
        const loaded = await loadLogo(logo, t("qr.errors.logo"));
        releaseLogo = loaded.release;
        logoImage = loaded.image;
      }
      const cardDesign = effectiveSingleDesign({ size: 1024, dark, light, transparent, margin, errorCorrection }, Boolean(logo));
      const qrCanvas = await createQrCanvas(payload, cardDesign, logoImage);
      const cardCanvas = renderQrCardCanvas(cardContent, cardPreset, qrCanvas);
      const blob = await canvasToBlob(cardCanvas, "image/png", 1, t("qr.card.pngError"));
      downloadBlob(blob, "worklazy-qr-card.png");
      markCompleted();
    } catch {
      setCardError(t("qr.card.pngError"));
    } finally {
      releaseLogo?.();
      setCardBusy("");
    }
  };

  const downloadCardPdf = async () => {
    if (!qrReady || cardBusy) return;
    setCardBusy("pdf");
    setCardError("");
    let releaseLogo: (() => void) | undefined;
    try {
      const payload = buildSingleQrPayload(selectedType, fields);
      let logoImage: HTMLImageElement | undefined;
      if (logo) {
        const loaded = await loadLogo(logo, t("qr.errors.logo"));
        releaseLogo = loaded.release;
        logoImage = loaded.image;
      }
      const cardDesign = effectiveSingleDesign({ size: 1024, dark, light, transparent, margin, errorCorrection }, Boolean(logo));
      const qrCanvas = await createQrCanvas(payload, cardDesign, logoImage);
      const qrBlob = await canvasToBlob(qrCanvas, "image/png", 1, t("qr.card.pdfError"));
      const qrPng = new Uint8Array(await qrBlob.arrayBuffer());
      const [{ createQrLabelFontLoader, selectQrLabelFont }, { createQrSingleCardPdf, QrSingleCardFontError }] = await Promise.all([
        import("./qrLabelFont.ts"), import("./qrSingleCardPdf.ts"),
      ]);
      const loader = fontLoaderRef.current ?? createQrLabelFontLoader(import.meta.env.BASE_URL, window.location.origin);
      fontLoaderRef.current = loader;
      const entries = [{ title: cardContent.title, description: `${cardContent.subtitle} ${cardContent.footer}`.trim() }];
      const kind = await selectQrLabelFont(entries);
      const selected = await loader.acquire(kind);
      let pdf: Blob;
      try {
        pdf = await createQrSingleCardPdf({ content: cardContent, preset: cardPreset, qrPng, fontBytes: selected.bytes });
      } catch (error) {
        if (selected.kind !== "subset" || !(error instanceof QrSingleCardFontError)) throw error;
        loader.evict("subset");
        const full = await loader.load("full");
        pdf = await createQrSingleCardPdf({ content: cardContent, preset: cardPreset, qrPng, fontBytes: full.bytes });
      }
      downloadBlob(pdf, "worklazy-qr-card.pdf");
      markCompleted();
    } catch {
      setCardError(t("qr.card.pdfError"));
    } finally {
      releaseLogo?.();
      setCardBusy("");
    }
  };

  const handleFormKeyDown = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Enter") return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      download();
      return;
    }
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      if (!["button", "submit", "reset", "file", "color"].includes(target.type)) {
        event.preventDefault();
      }
      return;
    }
    if (target instanceof HTMLSelectElement) {
      event.preventDefault();
    }
  };

  const scanFile = async (file: File) => {
    stopCamera();
    fileWorkerRef.current?.terminate();
    setBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      setError("");
      setScanned("");
      const worker = new Worker(new URL("./qr-scan.worker.ts", import.meta.url), { type: "module" });
      fileWorkerRef.current = worker;
      worker.onmessage = (event) => {
        setBusy(false);
        if (event.data.type === "error") setError(resolveFeatureMessage(i18n.language === "en" ? "en" : "ko", event.data.message));
        else if (!event.data.data) setError(t("qr.notFound"));
        else { setError(""); setScanned(event.data.data); }
        worker.terminate();
        if (fileWorkerRef.current === worker) fileWorkerRef.current = undefined;
      };
      worker.onerror = (event) => {
        setBusy(false);
        setError(t("qr.fileError"));
        worker.terminate();
        if (fileWorkerRef.current === worker) fileWorkerRef.current = undefined;
      };
      worker.postMessage({ buffer, type: file.type }, [buffer]);
    } catch {
      setBusy(false);
      setError(t("qr.fileError"));
    }
  };

  const startCamera = async () => {
    releaseCameraResources();
    setCameraStarting(true);
    setCameraActive(false);
    setError("");
    setScanned("");
    setCopyFeedback("");
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error(t("qr.errors.secure"));
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      cameraStreamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error(t("qr.errors.preview"));
      video.srcObject = stream;
      await video.play();

      const worker = new Worker(new URL("./qr-scan.worker.ts", import.meta.url), { type: "module" });
      cameraWorkerRef.current = worker;
      const scheduleNext = (delay = 180) => {
        if (cameraWorkerRef.current !== worker) return;
        window.clearTimeout(cameraTimerRef.current);
        cameraTimerRef.current = window.setTimeout(() => captureFrameRef.current?.(), delay);
      };
      const captureFrame = async () => {
        if (cameraWorkerRef.current !== worker || captureInFlightRef.current || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
          scheduleNext(120);
          return;
        }
        const canvas = captureCanvasRef.current;
        if (!canvas || !video.videoWidth || !video.videoHeight) {
          scheduleNext(120);
          return;
        }
        captureInFlightRef.current = true;
        try {
          const dimensions = computeScanCaptureDimensions(video.videoWidth, video.videoHeight);
          canvas.width = dimensions.width;
          canvas.height = dimensions.height;
          const context = canvas.getContext("2d", { alpha: false });
          if (!context) throw new Error(t("qr.errors.frame"));
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          const blob = await canvasToBlob(canvas, "image/jpeg", 0.86, t("qr.errors.image"));
          const buffer = await blob.arrayBuffer();
          if (cameraWorkerRef.current === worker) worker.postMessage({ buffer, type: blob.type }, [buffer]);
        } catch {
          captureInFlightRef.current = false;
          setError(t("qr.errors.scan"));
          stopCamera();
        }
      };
      captureFrameRef.current = () => { void captureFrame(); };
      worker.onmessage = (event) => {
        captureInFlightRef.current = false;
        if (event.data.type === "error") {
          setError(event.data.message ? resolveFeatureMessage(i18n.language === "en" ? "en" : "ko", event.data.message) : t("qr.errors.frameQr"));
          stopCamera();
          return;
        }
        if (event.data.data) {
          setScanned(event.data.data);
          setError("");
          stopCamera();
          return;
        }
        scheduleNext();
      };
      worker.onerror = () => {
        setError(t("qr.errors.scanner"));
        stopCamera();
      };
      setCameraActive(true);
      scheduleNext(80);
    } catch (reason) {
      releaseCameraResources();
      setCameraActive(false);
      setError(cameraErrorMessage(reason, {
        start: t("qr.errors.start"), permission: t("qr.errors.permission"), notFound: t("qr.errors.notFound"), busy: t("qr.errors.busy"),
      }));
    } finally {
      setCameraStarting(false);
    }
  };

  const changeMode = (next: QrMode) => {
    if (next !== "scan") stopCamera();
    setMode(next);
    setError("");
    setScanned("");
    setCompletedKey(null);
  };

  return (
    <UtilityPage toolId="qr-studio">
      <div className="contents" data-testid="qr-studio-page">
      <PageHeader intro={<ToolIntro toolId="qr-studio" guideSlug="qr" />} eyebrow="QR STUDIO" title={t("qr.title")} description={t("qr.description")} />
      <div className="mb-4" data-testid="qr-mode"><SegmentedControl value={mode} onChange={changeMode} label={t("qr.modeLabel")} options={[{ value: "create", label: t("qr.create") }, { value: "bulk", label: t("qr.bulk.mode") }, { value: "scan", label: t("qr.scan") }]} /></div>

      {mode === "create" ? (
        <>
          <form noValidate className="grid grid-cols-[minmax(0,1fr)_minmax(300px,.8fr)] items-start gap-4 max-[820px]:grid-cols-1" data-testid="qr-create-layout" onSubmit={(event) => event.preventDefault()} onKeyDown={handleFormKeyDown}>
            <QrSingleTypeFields
              selectedType={selectedType}
              fields={fields}
              size={size}
              dark={dark}
              light={light}
              transparent={transparent}
              margin={margin}
              errorCorrection={errorCorrection}
              logo={logo}
              logoDesign={logoDesign}
              onFieldChange={setField}
              onChooseType={chooseType}
              onSizeChange={setSize}
              onDarkChange={setDark}
              onLightChange={setLight}
              onTransparentChange={setTransparent}
              onMarginChange={setMargin}
              onErrorCorrectionChange={setErrorCorrection}
              onLogoChange={setLogo}
            />
            <UtilitySectionCard title={t("qr.preview")}>
              <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded-2xl border border-border bg-muted/45 p-4" data-testid="qr-preview" data-ready={qrReady} style={transparent ? CHECKERBOARD_STYLE : undefined}>
                <canvas className={`block aspect-square h-auto w-full max-w-full rounded-xl object-contain shadow-sm ${transparent ? "" : "bg-white"}`} ref={canvasRef} />
              </div>
              <div className="mt-3" data-testid="qr-verify-badge" aria-live="polite" data-status={qrReady ? verify.status : "idle"} role="status">
                {qrReady && verify.status === "verified" && (
                  <span className="inline-flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 rounded-full border border-green-700/30 bg-green-500/10 px-3 py-1.5 text-xs font-bold text-green-800 dark:text-green-300">
                    <ShieldCheck size={16} />
                    {t("qr.single.verified")}
                    <span className="font-medium opacity-80">{t("qr.single.contrastRatio", { ratio: verify.ratio.toFixed(2) })}</span>
                  </span>
                )}
                {qrReady && verify.status === "warning" && (
                  <span className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-amber-600/40 bg-amber-500/10 px-3 py-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">
                    <AlertTriangle size={16} />
                    {t("qr.single.verifyWarning")}
                  </span>
                )}
              </div>
              {error && <p className="mt-2 text-sm font-bold text-destructive" data-testid="qr-error" role="alert">{error}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                <PrimaryButton accent="blue" disabled={!qrReady} onClick={download}><Download size={18} /> {t("qr.download")}</PrimaryButton>
                <Button className="min-h-11 rounded-xl" type="button" variant="secondary" disabled={!qrReady} onClick={() => void downloadSvg()}><Download size={17} /> {t("qr.single.svgDownload")}</Button>
                {typeof navigator.share === "function" && <Button className="min-h-11 rounded-xl" type="button" variant="secondary" disabled={!qrReady} onClick={shareQr}><Share2 size={17} /> {t("qr.share")}</Button>}
              </div>
            </UtilitySectionCard>
          </form>
          <QrCardTemplateSection
            cardPreset={cardPreset}
            cardContent={cardContent}
            qrReady={qrReady}
            cardBusy={cardBusy}
            cardError={cardError}
            onCardPresetChange={setCardPreset}
            onCardEditsChange={(edits) => setCardEdits((current) => ({ ...current, ...edits }))}
            onDownloadPng={() => void downloadCardPng()}
            onDownloadPdf={() => void downloadCardPdf()}
          />
        </>
      ) : mode === "scan" ? (
        <QrScanSection
          videoRef={videoRef}
          captureCanvasRef={captureCanvasRef}
          scanResultRef={scanResultRef}
          cameraActive={cameraActive}
          cameraStarting={cameraStarting}
          busy={busy}
          scanFiles={scanFiles}
          scanned={scanned}
          error={error}
          copyFeedback={copyFeedback}
          onStopCamera={stopCamera}
          onStartCamera={startCamera}
          onScanFile={scanFile}
          onSelectScanFile={setScanFiles}
          onCopyFeedback={setCopyFeedback}
        />
      ) : <QrBulkPanel onCompleted={markCompleted} />}

      {completedKey !== null && <PostActionRetentionBar toolId="qr-studio" completedKey={completedKey} />}

      {mode === "bulk"
        ? <div className="flex flex-wrap gap-2">{[
          { Icon: FileSpreadsheet, label: t("qr.bulkCapabilities.table") },
          { Icon: ShieldCheck, label: t("qr.bulkCapabilities.verify") },
          { Icon: FileArchive, label: t("qr.bulkCapabilities.zip") },
          { Icon: FileText, label: t("qr.bulkCapabilities.labels") },
        ].map(({ Icon, label }) => <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-2 text-xs font-semibold text-muted-foreground" key={label}><Icon size={17} />{label}</span>)}</div>
        : <div className="mt-4 flex flex-wrap gap-2">{[{ Icon: QrCode, label: t("qr.capabilities.recovery") }, { Icon: ImagePlus, label: t("qr.capabilities.logo") }, { Icon: Camera, label: t("qr.capabilities.camera") }, { Icon: ScanLine, label: t("qr.capabilities.photo") }].map(({ Icon, label }) => <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-2 text-xs font-semibold text-muted-foreground" key={label}><Icon size={17} />{label}</span>)}</div>}
      <ToolGuideWrapper slug="qr" />
      </div>
    </UtilityPage>
  );
}

