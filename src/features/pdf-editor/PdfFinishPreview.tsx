import { useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import type { AppLanguage } from "../../i18n/languages";
import { PdfStampOverlay } from "./PdfStampOverlay";
import { renderPdfThumbnail } from "./pdfPreview";
import { displayNumber } from "./finish/selection.ts";
import { applyFilenameLimit, expandTokens } from "./finish/tokens.ts";
import { createWatermarkPlacements, type PdfWatermarkSettings } from "./finish/watermark.ts";
import type { NormalizedStamp } from "./finish/stamp.ts";
import type { FinishCopy, FinishPreviewFormState } from "./pdfFinishHelpers.ts";

export interface FinishPreviewBottomMask {
  unit: "percent" | "pt";
  value: number;
}

export function FinishPreview({ file, pageIndex, language, form, startNumber, startPage, excludeCover, pageCount, copy, lifecycleSignal, onRenderingChange, onStatusChange, watermark, stamp, locked, bottomMask, testId = "pdf-finish-preview" }: {
  file: File;
  pageIndex: number;
  language: AppLanguage;
  form: FinishPreviewFormState;
  startNumber: number;
  startPage: number;
  excludeCover: boolean;
  pageCount: number;
  copy: FinishCopy;
  lifecycleSignal?: AbortSignal;
  onRenderingChange: (rendering: boolean, owner: object) => void;
  onStatusChange?: (status: "rendering" | "ready" | "failed") => void;
  watermark?: Omit<PdfWatermarkSettings, "region">;
  stamp?: { image: File; placement: NormalizedStamp; onCommit: (placement: NormalizedStamp) => void };
  locked: boolean;
  bottomMask?: FinishPreviewBottomMask;
  testId?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const [settled, setSettled] = useState<{
    file: File;
    pageIndex: number;
    language: AppLanguage;
    lifecycleSignal?: AbortSignal;
    status: "ready" | "failed";
    dimensions: { width: number; height: number; sourceWidth: number; sourceHeight: number } | null;
  } | null>(null);
  const isSettledForCurrent =
    settled !== null
    && settled.file === file
    && settled.pageIndex === pageIndex
    && settled.language === language
    && settled.lifecycleSignal === lifecycleSignal;
  const status: "rendering" | "ready" | "failed" = isSettledForCurrent ? settled.status : "rendering";
  const rendering = status === "rendering";
  const failed = status === "failed";
  const dimensions = isSettledForCurrent ? settled.dimensions : null;
  const [imageUrl, setImageUrl] = useState("");
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const controller = new AbortController();
    const owner = {};
    const cancelFromLifecycle = () => controller.abort();
    lifecycleSignal?.addEventListener("abort", cancelFromLifecycle, { once: true });
    if (lifecycleSignal?.aborted) controller.abort();
    onRenderingChange(true, owner);
    onStatusChangeRef.current?.("rendering");
    void renderPdfThumbnail(file, pageIndex, canvas, 520, language, controller.signal)
      .then((nextDimensions) => {
        canvas.style.width = "100%";
        canvas.style.height = "auto";
        if (!controller.signal.aborted) {
          setSettled({ file, pageIndex, language, lifecycleSignal, status: "ready", dimensions: nextDimensions });
          onRenderingChange(false, owner);
          onStatusChangeRef.current?.("ready");
        }
      })
      .catch((reason) => {
        if (!(reason instanceof DOMException && reason.name === "AbortError")) {
          if (!controller.signal.aborted) {
            setSettled({ file, pageIndex, language, lifecycleSignal, status: "failed", dimensions: null });
            onRenderingChange(false, owner);
            onStatusChangeRef.current?.("failed");
          }
        }
      });
    return () => {
      lifecycleSignal?.removeEventListener("abort", cancelFromLifecycle);
      controller.abort();
      onRenderingChange(false, owner);
    };
  }, [file, language, lifecycleSignal, onRenderingChange, pageIndex]);
  useEffect(() => {
    onStatusChange?.(status);
  }, [onStatusChange, status]);
  useEffect(() => {
    const overlayImage = watermark?.image ?? stamp?.image;
    if (!overlayImage) {
      setImageUrl("");
      setImageDimensions(null);
      return;
    }
    const nextUrl = URL.createObjectURL(overlayImage);
    setImageUrl(nextUrl);
    return () => URL.revokeObjectURL(nextUrl);
  }, [stamp?.image, watermark?.image]);
  useEffect(() => {
    if (!imageUrl) return;
    const image = new Image();
    image.onload = () => setImageDimensions({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => setImageDimensions(null);
    image.src = imageUrl;
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [imageUrl]);

  const physicalPage = pageIndex + 1;
  let page = physicalPage;
  try { page = displayNumber(physicalPage, startNumber, { startPage, excludeCover }); } catch { /* Invalid fields are reported by the form. */ }
  const filenameBase = file.name.replace(/\.pdf$/iu, "");
  const previewFilename = form.filenamePolicy && form.filenamePolicy.limit !== null
    ? (applyFilenameLimit(filenameBase, form.filenamePolicy.limit) ?? filenameBase)
    : filenameBase;
  const overlay = expandTokens(form.template, {
    page,
    pages: pageCount,
    filename: previewFilename,
    date: new Date(),
    locale: language === "ko" ? "ko-KR" : "en-US",
  }).text;
  const [vertical, horizontal] = form.region === "center" ? ["center", "center"] as const : form.region.split("-") as ["top" | "bottom", "left" | "center" | "right"];
  const inset = `${Math.min(22, Math.max(3, form.margin / 4))}px`;
  const positionStyle = {
    [vertical]: inset,
    ...(horizontal === "center" ? { left: "50%" } : { [horizontal]: inset }),
    transform: horizontal === "center" ? "translateX(-50%)" : undefined,
    color: form.color,
    fontSize: `${Math.min(24, Math.max(8, form.fontSize))}px`,
    textAlign: horizontal,
  } as const;
  let watermarkPlan: ReturnType<typeof createWatermarkPlacements> | null = null;
  if (watermark && dimensions) {
    const { sourceWidth, sourceHeight } = dimensions;
    const sizePercent = Number.isFinite(watermark.sizePercent) ? Math.min(100, Math.max(1, watermark.sizePercent)) : 60;
    let objectWidth = Math.max(0, sourceWidth - form.margin * 2) * sizePercent / 100;
    let objectHeight = 0;
    if (watermark.content === "image") {
      if (imageDimensions) {
        const scale = Math.min(
          sourceWidth * sizePercent / 100 / imageDimensions.width,
          sourceHeight * sizePercent / 100 / imageDimensions.height,
        );
        objectWidth = imageDimensions.width * scale;
        objectHeight = imageDimensions.height * scale;
      }
    } else {
      const lineHeight = form.fontSize * 1.2;
      const regionHeight = form.region === "center" ? sourceHeight - form.margin * 2 : (sourceHeight - form.margin * 2) / 2;
      const visibleLineCount = Math.min(overlay.split("\n").length, Math.max(0, Math.floor(regionHeight / lineHeight)));
      if (visibleLineCount > 0) objectHeight = Math.max(lineHeight, (visibleLineCount - 1) * lineHeight + form.fontSize);
    }
    if (objectWidth > 0 && objectHeight > 0) {
      watermarkPlan = createWatermarkPlacements({
        viewport: { width: sourceWidth, height: sourceHeight, rotation: 0, transform: [1, 0, 0, -1, 0, sourceHeight] },
        width: objectWidth,
        height: objectHeight,
        settings: {
          ...watermark,
          region: form.region,
          rotation: Number.isFinite(watermark.rotation) ? watermark.rotation : 0,
          gap: Number.isFinite(watermark.gap) ? watermark.gap : 72,
          offsetX: Number.isFinite(watermark.offsetX) ? watermark.offsetX : 24,
          offsetY: Number.isFinite(watermark.offsetY) ? watermark.offsetY : 24,
        },
        margin: form.margin,
      });
    }
  }
  const previewPlacements = watermarkPlan?.ok ? watermarkPlan.placements : [];
  const maskHeightPercent = bottomMask && dimensions && dimensions.sourceHeight > 0
    ? bottomMask.unit === "percent"
      ? bottomMask.value
      : bottomMask.value / dimensions.sourceHeight * 100
    : 0;
  const clampedMaskHeightPercent = Math.max(0, Math.min(100, maskHeightPercent));
  return <div className="relative min-h-72 overflow-hidden rounded-2xl bg-[#e9e9ed] p-2 dark:bg-[#202023]" data-testid={testId} data-preview-status={rendering ? "rendering" : failed ? "failed" : "ready"}>
    {(rendering || failed) && <span className="absolute inset-0 grid place-items-center p-4 text-center text-sm font-bold text-muted-foreground">{failed ? copy.previewFailed : copy.previewWaiting}</span>}
    <div className={cn("relative mx-auto max-w-full", rendering && "invisible")} data-testid="pdf-finish-canvas-area" style={dimensions ? { width: `${dimensions.width}px`, aspectRatio: `${dimensions.width} / ${dimensions.height}`, containerType: "inline-size" } : undefined}>
      <canvas ref={canvasRef} className="block h-auto w-full bg-white shadow-md" style={{ width: "100%", height: "auto" }} />
      {!failed && !rendering && stamp && imageUrl && dimensions && <PdfStampOverlay imageUrl={imageUrl} placement={stamp.placement} sourceWidth={dimensions.sourceWidth} sourceHeight={dimensions.sourceHeight} moveLabel={copy.stamp.move} resizeLabel={copy.stamp.resize} disabled={locked} onCommit={stamp.onCommit} />}
      {!failed && !rendering && watermark && <div className="pointer-events-none absolute inset-0 overflow-hidden" data-testid="pdf-finish-overlay" data-watermark-pattern={watermark.pattern} data-watermark-layer={watermark.layer} data-placement-count={previewPlacements.length} aria-hidden="true">{dimensions && previewPlacements.map((placement, index) => <div key={`${placement.centerX}-${placement.centerY}-${index}`} className="absolute flex items-end overflow-hidden" data-watermark-placement style={{ left: `${placement.centerX / dimensions.sourceWidth * 100}%`, top: `${placement.centerY / dimensions.sourceHeight * 100}%`, width: `${placement.width / dimensions.sourceWidth * 100}%`, height: `${placement.height / dimensions.sourceHeight * 100}%`, color: form.color, fontSize: `${form.fontSize / dimensions.sourceWidth * 100}cqw`, opacity: Number.isFinite(watermark.opacity) ? watermark.opacity : 0.2, textAlign: horizontal, transform: `translate(-50%, -50%) rotate(${placement.rotation}deg)`, transformOrigin: "center" }}>{watermark.content === "image" ? imageUrl && <img src={imageUrl} alt="" className="block h-full w-full object-contain" /> : <span className="block w-full min-w-0 font-semibold leading-[1.2]">{overlay.split("\n").map((line, lineIndex) => <span key={lineIndex} className="block min-h-[1.2em] overflow-hidden text-ellipsis whitespace-pre">{line || "\u00a0"}</span>)}</span>}</div>)}</div>}
      {!failed && !rendering && bottomMask && dimensions && clampedMaskHeightPercent > 0 && <div className="pointer-events-none absolute inset-x-0 bottom-0 border-t-2 border-dashed border-amber-500 bg-white" data-testid="pdf-finish-mask-preview-rect" data-mask-height-percent={clampedMaskHeightPercent.toFixed(3)} style={{ height: `${clampedMaskHeightPercent}%` }} aria-hidden="true" />}
      {!failed && !rendering && !watermark && !stamp && <span className="pointer-events-none absolute max-w-[60%] whitespace-pre-wrap break-words font-medium leading-[1.2] opacity-90" data-testid="pdf-finish-overlay" aria-hidden="true" style={positionStyle}>{overlay}</span>}
    </div>
  </div>;
}
