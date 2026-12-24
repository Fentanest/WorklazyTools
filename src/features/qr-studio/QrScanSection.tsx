import { Camera, CameraOff, Copy, ExternalLink, ImagePlus, QrCode, ScanLine } from "lucide-react";
import type { RefObject } from "react";
import { useTranslation } from "react-i18next";

import { FileInput } from "../../components/FileDropProvider";
import { UtilityNotice, UtilitySectionCard } from "../../components/UtilitySurface";
import { PrimaryButton } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { safeHttpUrl } from "./qrStudioHelpers.ts";

interface QrScanSectionProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  captureCanvasRef: RefObject<HTMLCanvasElement | null>;
  scanResultRef: RefObject<HTMLDivElement | null>;
  cameraActive: boolean;
  cameraStarting: boolean;
  busy: boolean;
  scanFiles: File[];
  scanned: string;
  error: string;
  copyFeedback: string;
  onStopCamera: () => void;
  onStartCamera: () => void;
  onScanFile: (file: File) => Promise<void>;
  onSelectScanFile: (files: File[]) => void;
  onCopyFeedback: (feedback: string) => void;
}

export function QrScanSection({
  videoRef,
  captureCanvasRef,
  scanResultRef,
  cameraActive,
  cameraStarting,
  busy,
  scanFiles,
  scanned,
  error,
  copyFeedback,
  onStopCamera,
  onStartCamera,
  onScanFile,
  onSelectScanFile,
  onCopyFeedback,
}: QrScanSectionProps) {
  const { t } = useTranslation("features");
  return (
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
              ? <PrimaryButton accent="blue" onClick={onStopCamera}><CameraOff size={18} /> {t("qr.turnOff")}</PrimaryButton>
              : <PrimaryButton accent="blue" loading={cameraStarting} onClick={() => void onStartCamera()}><Camera size={18} /> {t("qr.cameraScan")}</PrimaryButton>}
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
                  onSelectScanFile([file]);
                  void onScanFile(file).finally(() => { input.value = ""; });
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
                {scanned && <Button variant="ghost" size="icon-sm" className="rounded-lg" type="button" aria-label={t("qr.copyResult")} onClick={() => void navigator.clipboard.writeText(scanned).then(() => onCopyFeedback(t("qr.copied"))).catch(() => onCopyFeedback(t("qr.copyFailed")))}><Copy size={17} /></Button>}
                {scanned && safeHttpUrl(scanned) && <Button render={<a href={safeHttpUrl(scanned)} target="_blank" rel="noopener noreferrer" />} className="rounded-xl" variant="secondary"><ExternalLink size={16} /> {t("qr.openLink")}</Button>}
              </Card>
              {copyFeedback && <small className="mt-2 block text-xs text-muted-foreground" role="status">{copyFeedback}</small>}
            </UtilitySectionCard>
          </div>
        )}
      </div>
      <UtilityNotice className="mt-3">{t("qr.compatibility")}</UtilityNotice>
    </>
  );
}
