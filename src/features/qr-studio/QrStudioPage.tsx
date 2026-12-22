import { ToolIntro } from "../../components/ToolIntro";
import { FileInput } from "../../components/FileDropProvider";
import { AlertTriangle, Camera, CameraOff, Copy, Download, ExternalLink, FileArchive, FileSpreadsheet, FileText, ImagePlus, QrCode, ScanLine, Share2, ShieldCheck, X } from "lucide-react";
import { lazy, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { UtilityField, UtilityInput, UtilityNotice, UtilityPage, UtilitySectionCard, UtilitySelect, UtilityTextarea } from "../../components/UtilitySurface";
import { PageHeader, PrimaryButton, SegmentedControl } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { ToolGuideWrapper } from "../../components/ToolGuideWrapper";
import { resolveFeatureMessage } from "../../i18n/featureMessages";
import {
  buildQrSvg,
  buildSingleQrPayload,
  contrastRatio,
  DEFAULT_QR_SINGLE_FIELDS,
  effectiveSingleDesign,
  QR_SINGLE_TYPES,
  qrCardSuggestion,
  qrSingleErrorKey,
  qrVerificationStatus,
  verifyQrImageData,
  type QrCardContent,
  type QrCardCopy,
  type QrCardPreset,
  type QrSingleFields,
  type QrSingleType,
} from "./qrSingle.ts";
import { createQrCanvas, paintQrCanvas, renderQrCardCanvas } from "./qrSingleCard.ts";

const QrBulkPanel = lazy(() => import("./QrBulkPanel").then((module) => ({ default: module.QrBulkPanel })));

export type QrMode = "create" | "scan" | "bulk";

const CHECKERBOARD_STYLE = {
  backgroundColor: "#ffffff",
  backgroundImage: "linear-gradient(45deg, #e5e7eb 25%, transparent 25%), linear-gradient(-45deg, #e5e7eb 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e5e7eb 75%), linear-gradient(-45deg, transparent 75%, #e5e7eb 75%)",
  backgroundSize: "20px 20px",
  backgroundPosition: "0 0, 0 10px, 10px -10px, -10px 0",
};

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

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement>(null);
  const scanResultRef = useRef<HTMLDivElement>(null);
  const typeTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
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

  const handleTypeTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | undefined;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % QR_SINGLE_TYPES.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + QR_SINGLE_TYPES.length) % QR_SINGLE_TYPES.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = QR_SINGLE_TYPES.length - 1;
    if (nextIndex === undefined) return;
    event.preventDefault();
    chooseType(QR_SINGLE_TYPES[nextIndex]);
    typeTabRefs.current[nextIndex]?.focus();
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
  }, "image/png");

  const downloadSvg = async () => {
    if (!qrReady) return;
    try {
      const payload = buildSingleQrPayload(selectedType, fields);
      const design = effectiveSingleDesign({ size, dark, light, transparent, margin, errorCorrection }, Boolean(logo));
      const logoDataUrl = logo ? await fileToDataUrl(logo) : undefined;
      const svg = await buildQrSvg(payload, design, Boolean(logo), logoDataUrl);
      downloadBlob(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), "worklazy-qr.svg");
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
    void navigator.share({ title: t("qr.shareTitle"), files: [file] }).catch((reason) => {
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
          const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
          canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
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
  };

  return (
    <UtilityPage toolId="qr-studio">
      <div className="contents" data-testid="qr-studio-page">
      <PageHeader intro={<ToolIntro toolId="qr-studio" guideSlug="qr" />} eyebrow="QR STUDIO" title={t("qr.title")} description={t("qr.description")} />
      <div className="mb-4" data-testid="qr-mode"><SegmentedControl value={mode} onChange={changeMode} label={t("qr.modeLabel")} options={[{ value: "create", label: t("qr.create") }, { value: "bulk", label: t("qr.bulk.mode") }, { value: "scan", label: t("qr.scan") }]} /></div>

      {mode === "create" ? (
        <>
          <form noValidate className="grid grid-cols-[minmax(0,1fr)_minmax(300px,.8fr)] items-start gap-4 max-[820px]:grid-cols-1" data-testid="qr-create-layout" onSubmit={(event) => event.preventDefault()} onKeyDown={handleFormKeyDown}>
            <UtilitySectionCard title={t("qr.contentStyle")}>
              <div role="tablist" aria-label={t("qr.single.typesLabel")} className="grid grid-cols-4 gap-2 min-[620px]:grid-cols-7">
                {QR_SINGLE_TYPES.map((item, index) => (
                  <button
                    key={item}
                    ref={(node) => { typeTabRefs.current[index] = node; }}
                    id={`qr-type-tab-${item}`}
                    type="button"
                    role="tab"
                    aria-selected={selectedType === item}
                    aria-controls="qr-type-panel"
                    tabIndex={selectedType === item ? 0 : -1}
                    data-testid={`qr-type-${item}`}
                    onClick={() => chooseType(item)}
                    onKeyDown={(event) => handleTypeTabKeyDown(event, index)}
                    className={`min-h-11 rounded-xl border px-2 text-sm font-bold outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 ${selectedType === item ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-border bg-background text-muted-foreground hover:bg-muted"}`}
                  >
                    {t(`qr.single.types.${item}`)}
                  </button>
                ))}
              </div>
              <div id="qr-type-panel" role="tabpanel" aria-labelledby={`qr-type-tab-${selectedType}`} className="mt-4 grid gap-3">
                {selectedType === "url" && (
                  <UtilityField>
                    <span>{t("qr.single.fields.url")}</span>
                    <UtilityInput className="min-h-11" data-testid="qr-content" type="text" inputMode="url" value={fields.url} onChange={(event) => setField("url", event.target.value)} />
                  </UtilityField>
                )}
                {selectedType === "text" && (
                  <UtilityField>
                    <span>{t("qr.single.fields.text")}</span>
                    <UtilityTextarea className="min-h-32 rounded-xl" data-testid="qr-content" value={fields.text} onChange={(event) => setField("text", event.target.value)} />
                  </UtilityField>
                )}
                {selectedType === "wifi" && (
                  <>
                    <UtilityField>
                      <span>{t("qr.single.fields.wifiSsid")}</span>
                      <UtilityInput className="min-h-11" value={fields.wifiSsid} onChange={(event) => setField("wifiSsid", event.target.value)} />
                    </UtilityField>
                    <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
                      <UtilityField>
                        <span>{t("qr.single.fields.wifiSecurity")}</span>
                        <UtilitySelect value={fields.wifiSecurity} onChange={(event) => setField("wifiSecurity", event.target.value as QrSingleFields["wifiSecurity"])}>
                          <option value="WPA">{t("qr.single.fields.wifiSecurityWpa")}</option>
                          <option value="WEP">{t("qr.single.fields.wifiSecurityWep")}</option>
                          <option value="nopass">{t("qr.single.fields.wifiSecurityNone")}</option>
                        </UtilitySelect>
                      </UtilityField>
                      <UtilityField>
                        <span>{t("qr.single.fields.wifiPassword")}</span>
                        <UtilityInput className="min-h-11" type="text" autoComplete="off" value={fields.wifiPassword} onChange={(event) => setField("wifiPassword", event.target.value)} />
                      </UtilityField>
                    </div>
                    <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-foreground">
                      <input type="checkbox" checked={fields.wifiHidden} onChange={(event) => setField("wifiHidden", event.target.checked)} />
                      <span>{t("qr.single.fields.wifiHidden")}</span>
                    </label>
                  </>
                )}
                {selectedType === "vcard" && (
                  <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
                    <UtilityField>
                      <span>{t("qr.single.fields.vcardFormattedName")}</span>
                      <UtilityInput className="min-h-11" value={fields.vcardFormattedName} onChange={(event) => setField("vcardFormattedName", event.target.value)} />
                    </UtilityField>
                    <UtilityField>
                      <span>{t("qr.single.fields.vcardTitle")}</span>
                      <UtilityInput className="min-h-11" value={fields.vcardTitle} onChange={(event) => setField("vcardTitle", event.target.value)} />
                    </UtilityField>
                    <UtilityField>
                      <span>{t("qr.single.fields.vcardFamilyName")}</span>
                      <UtilityInput className="min-h-11" value={fields.vcardFamilyName} onChange={(event) => setField("vcardFamilyName", event.target.value)} />
                    </UtilityField>
                    <UtilityField>
                      <span>{t("qr.single.fields.vcardGivenName")}</span>
                      <UtilityInput className="min-h-11" value={fields.vcardGivenName} onChange={(event) => setField("vcardGivenName", event.target.value)} />
                    </UtilityField>
                    <UtilityField>
                      <span>{t("qr.single.fields.vcardOrganization")}</span>
                      <UtilityInput className="min-h-11" value={fields.vcardOrganization} onChange={(event) => setField("vcardOrganization", event.target.value)} />
                    </UtilityField>
                    <UtilityField>
                      <span>{t("qr.single.fields.vcardPhone")}</span>
                      <UtilityInput className="min-h-11" type="tel" value={fields.vcardPhone} onChange={(event) => setField("vcardPhone", event.target.value)} />
                    </UtilityField>
                    <UtilityField>
                      <span>{t("qr.single.fields.vcardEmail")}</span>
                      <UtilityInput className="min-h-11" type="email" value={fields.vcardEmail} onChange={(event) => setField("vcardEmail", event.target.value)} />
                    </UtilityField>
                    <UtilityField>
                      <span>{t("qr.single.fields.vcardUrl")}</span>
                      <UtilityInput className="min-h-11" inputMode="url" value={fields.vcardUrl} onChange={(event) => setField("vcardUrl", event.target.value)} />
                    </UtilityField>
                  </div>
                )}
                {selectedType === "tel" && (
                  <UtilityField>
                    <span>{t("qr.single.fields.telNumber")}</span>
                    <UtilityInput className="min-h-11" type="tel" value={fields.telNumber} onChange={(event) => setField("telNumber", event.target.value)} />
                  </UtilityField>
                )}
                {selectedType === "sms" && (
                  <>
                    <UtilityField>
                      <span>{t("qr.single.fields.smsNumber")}</span>
                      <UtilityInput className="min-h-11" type="tel" value={fields.smsNumber} onChange={(event) => setField("smsNumber", event.target.value)} />
                    </UtilityField>
                    <UtilityField>
                      <span>{t("qr.single.fields.smsMessage")}</span>
                      <UtilityTextarea className="min-h-24 rounded-xl" value={fields.smsMessage} onChange={(event) => setField("smsMessage", event.target.value)} />
                    </UtilityField>
                  </>
                )}
                {selectedType === "email" && (
                  <>
                    <div className="grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
                      <UtilityField>
                        <span>{t("qr.single.fields.emailAddress")}</span>
                        <UtilityInput className="min-h-11" type="email" value={fields.emailAddress} onChange={(event) => setField("emailAddress", event.target.value)} />
                      </UtilityField>
                      <UtilityField>
                        <span>{t("qr.single.fields.emailSubject")}</span>
                        <UtilityInput className="min-h-11" value={fields.emailSubject} onChange={(event) => setField("emailSubject", event.target.value)} />
                      </UtilityField>
                    </div>
                    <UtilityField>
                      <span>{t("qr.single.fields.emailBody")}</span>
                      <UtilityTextarea className="min-h-24 rounded-xl" value={fields.emailBody} onChange={(event) => setField("emailBody", event.target.value)} />
                    </UtilityField>
                  </>
                )}
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-4 max-[620px]:grid-cols-1">
                <UtilityField><span>{t("qr.size")}</span><UtilitySelect value={size} onChange={(event) => setSize(Number(event.target.value))}><option value={320}>320px</option><option value={640}>640px</option><option value={1024}>1024px</option></UtilitySelect></UtilityField>
                <UtilityField><span>{t("qr.single.design.errorCorrection")}</span><UtilitySelect value={errorCorrection} onChange={(event) => setErrorCorrection(event.target.value as "L" | "M" | "Q" | "H")}><option value="L">L</option><option value="M">M</option><option value="Q">Q</option><option value="H">H</option></UtilitySelect></UtilityField>
                <UtilityField><span>{t("qr.color")}</span><UtilityInput className="cursor-pointer p-1" type="color" value={dark} onChange={(event) => setDark(event.target.value)} /></UtilityField>
                <UtilityField><span>{t("qr.single.design.background")}</span><UtilityInput className="cursor-pointer p-1" type="color" value={light} onChange={(event) => setLight(event.target.value)} /></UtilityField>
                <UtilityField><span>{t("qr.single.design.quietZone")}</span><UtilitySelect value={margin} onChange={(event) => setMargin(Number(event.target.value))}>{Array.from({ length: 9 }, (_, value) => <option key={value} value={value}>{value}</option>)}</UtilitySelect></UtilityField>
                <label className="flex min-h-11 items-center gap-2 self-end rounded-xl border border-border px-3 py-2 text-sm font-medium text-foreground">
                  <input type="checkbox" checked={transparent} onChange={(event) => setTransparent(event.target.checked)} />
                  <span>{t("qr.single.design.transparent")}</span>
                </label>
                <UtilityField className="col-span-full">
                  <span>{t("qr.logo")}</span>
                  <UtilityInput key={logo ? "logo-set" : "logo-clear"} className="h-auto min-h-10 py-1.5 file:mr-3 file:rounded-lg file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-bold" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => setLogo(event.target.files?.[0])} />
                  {logo && (
                    <span className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
                      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{logo.name}</span>
                      <Button type="button" variant="ghost" size="icon-sm" className="rounded-lg" aria-label={t("qr.single.design.logoRemove")} onClick={() => setLogo(undefined)}><X size={16} /></Button>
                    </span>
                  )}
                </UtilityField>
                {transparent && <p className="col-span-full text-xs text-muted-foreground">{t("qr.single.design.transparentHint")}</p>}
                {logo && <p className="col-span-full text-xs text-muted-foreground" data-testid="qr-logo-rules">{t("qr.single.design.logoRules", { level: logoDesign.errorCorrection, margin: logoDesign.margin })}</p>}
              </div>
            </UtilitySectionCard>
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
          <UtilitySectionCard className="mt-4" title={t("qr.card.title")} description={t("qr.card.description")} data-testid="qr-card-template">
            <details open>
              <summary className="min-h-11 cursor-pointer select-none py-2 text-sm font-bold text-foreground">{t("qr.card.toggle")}</summary>
              <div className="mt-2 grid gap-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-[13px] font-bold text-muted-foreground">{t("qr.card.styleLabel")}</span>
                  <div className="w-full max-w-xs"><SegmentedControl value={cardPreset} onChange={setCardPreset} label={t("qr.card.styleLabel")} options={[{ value: "light", label: t("qr.card.styleLight") }, { value: "dark", label: t("qr.card.styleDark") }]} /></div>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <UtilityField><span>{t("qr.card.titleLabel")}</span><UtilityInput className="min-h-11" value={cardContent.title} onChange={(event) => setCardEdits((current) => ({ ...current, title: event.target.value }))} /></UtilityField>
                  <UtilityField><span>{t("qr.card.subtitleLabel")}</span><UtilityInput className="min-h-11" value={cardContent.subtitle} onChange={(event) => setCardEdits((current) => ({ ...current, subtitle: event.target.value }))} /></UtilityField>
                  <UtilityField><span>{t("qr.card.footerLabel")}</span><UtilityInput className="min-h-11" value={cardContent.footer} onChange={(event) => setCardEdits((current) => ({ ...current, footer: event.target.value }))} /></UtilityField>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" className="min-h-11 rounded-xl" disabled={!qrReady || Boolean(cardBusy)} busy={cardBusy === "png"} onClick={() => void downloadCardPng()}><Download size={17} /> {cardBusy === "png" ? t("qr.card.busyPng") : t("qr.card.downloadPng")}</Button>
                  <Button type="button" className="min-h-11 rounded-xl" variant="secondary" disabled={!qrReady || Boolean(cardBusy)} busy={cardBusy === "pdf"} onClick={() => void downloadCardPdf()}><Download size={17} /> {cardBusy === "pdf" ? t("qr.card.busyPdf") : t("qr.card.downloadPdf")}</Button>
                </div>
                {cardError && <p className="text-sm font-bold text-destructive" data-testid="qr-card-error" role="alert">{cardError}</p>}
              </div>
            </details>
          </UtilitySectionCard>
        </>
      ) : mode === "scan" ? (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(280px,.8fr)] items-start gap-4 max-[820px]:grid-cols-1" data-testid="qr-scan-layout">
            <UtilitySectionCard className="overflow-visible" data-testid="qr-camera-scan-card" title={t("qr.scanTitle")} description={t("qr.scanHelp")}>
              <div className="relative grid aspect-video min-h-[260px] place-items-center overflow-hidden rounded-2xl bg-slate-950 text-white max-[620px]:min-h-[220px]" data-testid="qr-camera-stage" data-active={cameraActive || undefined}>
                <video className="absolute inset-0 size-full object-cover" ref={videoRef} autoPlay muted playsInline aria-label={t("qr.cameraLabel")} />
                {!cameraActive && <div className="relative z-10 grid justify-items-center gap-2 px-4 text-center"><Camera size={30} /><strong className="text-sm">{t("qr.cameraOffTitle")}</strong><span className="text-xs text-slate-300">{t("qr.cameraPrivate")}</span></div>}
                {cameraActive && <div className="pointer-events-none relative z-10 aspect-square h-[68%] rounded-2xl border-2 border-white/90 shadow-[0_0_0_999px_rgba(0,0,0,.28)]" aria-hidden="true" />}
              </div>
              <canvas ref={captureCanvasRef} className="sr-only" aria-hidden="true" />
              <div className="mt-3 flex flex-wrap gap-2" data-testid="qr-scan-actions">
                {cameraActive
                  ? <PrimaryButton accent="blue" onClick={stopCamera}><CameraOff size={18} /> {t("qr.turnOff")}</PrimaryButton>
                  : <PrimaryButton accent="blue" loading={cameraStarting} onClick={() => void startCamera()}><Camera size={18} /> {t("qr.cameraScan")}</PrimaryButton>}
                <label className={`inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-secondary px-4 text-sm font-bold text-secondary-foreground outline-none transition-colors hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30 ${busy ? "pointer-events-none opacity-50" : ""}`} data-testid="qr-photo-picker" aria-disabled={busy}>
                  {busy ? <><ScanLine size={18} /> {t("qr.analyzing")}</> : <><ImagePlus size={18} /> {t("qr.choosePhoto")}</>}
                  <FileInput
                    className="sr-only"
                    type="file"
                    accept="image/*"
                    disabled={busy}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      if (!file) return;
                      const input = event.currentTarget;
                      setScanFiles([file]);
                      void scanFile(file).finally(() => { input.value = ""; });
                    }}
                  />
                </label>
              </div>
              {scanFiles[0] && <p className="mt-2 flex min-w-0 items-center gap-1.5 text-sm" data-testid="qr-selected-photo"><ImagePlus className="shrink-0" size={15} /><span className="overflow-hidden text-ellipsis whitespace-nowrap">{scanFiles[0].name}</span><small className="ml-auto shrink-0 text-xs text-muted-foreground">{t("qr.instant")}</small></p>}
            </UtilitySectionCard>
            {(scanned || error) && (
              <div ref={scanResultRef} role="status" aria-live="polite" data-testid="qr-scan-result-slot">
                <UtilitySectionCard title={t("qr.scanResult")}>
                  <Card className={`flex-row items-center gap-2 overflow-visible rounded-2xl border p-3 shadow-sm ${error ? "border-destructive/40 bg-destructive/5 text-destructive" : "border-green-700/30 bg-green-500/5"}`} data-testid="qr-scan-result" data-error={Boolean(error) || undefined}>
                    <QrCode className="shrink-0" size={21} />
                    <p className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{error || scanned}</p>
                    {scanned && <Button variant="ghost" size="icon-sm" className="rounded-lg" type="button" aria-label={t("qr.copyResult")} onClick={() => void navigator.clipboard.writeText(scanned).then(() => setCopyFeedback(t("qr.copied"))).catch(() => setCopyFeedback(t("qr.copyFailed")))}><Copy size={17} /></Button>}
                    {scanned && safeHttpUrl(scanned) && <Button render={<a href={safeHttpUrl(scanned)} target="_blank" rel="noopener noreferrer" />} className="rounded-xl" variant="secondary"><ExternalLink size={16} /> {t("qr.openLink")}</Button>}
                  </Card>
                  {copyFeedback && <small className="mt-2 block text-xs text-muted-foreground" role="status">{copyFeedback}</small>}
                </UtilitySectionCard>
              </div>
            )}
          </div>
          <UtilityNotice className="mt-3">{t("qr.compatibility")}</UtilityNotice>
        </>
      ) : <QrBulkPanel />}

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

function verifyCanvasQr(source: HTMLCanvasElement, payload: string) {
  const width = source.width;
  const height = source.height;
  if (!width || !height) return { decoded: "", matches: false };
  const scale = Math.min(1, 512 / Math.max(width, height));
  const scanWidth = Math.max(1, Math.round(width * scale));
  const scanHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = scanWidth;
  canvas.height = scanHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return { decoded: "", matches: false };
  context.clearRect(0, 0, scanWidth, scanHeight);
  context.drawImage(source, 0, 0, scanWidth, scanHeight);
  return verifyQrImageData(context.getImageData(0, 0, scanWidth, scanHeight), payload);
}

function clearCanvas(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  canvas.width = 1;
  canvas.height = 1;
  canvas.getContext("2d")?.clearRect(0, 0, 1, 1);
}

function safeHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function loadImage(url: string, errorMessage: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(errorMessage));
    image.src = url;
  });
}

async function loadLogo(file: File, errorMessage: string) {
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url, errorMessage);
    return { image, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("LOGO"));
    reader.readAsDataURL(file);
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number, errorMessage: string) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error(errorMessage));
  }, type, quality));
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

function dataUrlToBlob(dataUrl: string) {
  const [header, encoded] = dataUrl.split(",");
  const mimeType = header.match(/^data:([^;]+)/)?.[1] || "application/octet-stream";
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mimeType });
}

function cameraErrorMessage(reason: unknown, messages: { start: string; permission: string; notFound: string; busy: string }) {
  if (!(reason instanceof DOMException)) return reason instanceof Error ? reason.message : messages.start;
  if (reason.name === "NotAllowedError" || reason.name === "SecurityError") return messages.permission;
  if (reason.name === "NotFoundError" || reason.name === "OverconstrainedError") return messages.notFound;
  if (reason.name === "NotReadableError" || reason.name === "AbortError") return messages.busy;
  return reason.message || messages.start;
}
