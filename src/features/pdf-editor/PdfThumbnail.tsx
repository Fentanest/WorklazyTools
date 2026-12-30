import { Check, ChevronLeft, ChevronRight, GripVertical, Maximize2, RotateCw, Scissors, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { getCachedPdfThumbnail, renderPdfThumbnail, type CachedPdfThumbnail } from "./pdfPreview";
import { useAppLanguage } from "../../i18n/routing";
import { pdfConversionMessage } from "./pdfConversionMessages";
import type { PdfPageItem } from "./types";
import { featureMessage } from "../../i18n/featureMessages";

export interface PdfRangeTone {
  id: string;
  border: string;
  surface: string;
  bar: string;
  badge: string;
  soft: string;
  active: string;
}

export interface PdfRangeHighlight {
  number: number;
  fileName?: string;
  tone?: PdfRangeTone;
}

export interface PdfRangePreview {
  number: number;
  fileName: string;
  tone: PdfRangeTone;
}

/** Static Tailwind literals so the v4 build keeps every range palette class. */
export const PDF_RANGE_TONES: readonly PdfRangeTone[] = [
  { id: "sky", border: "border-sky-500/75 dark:border-sky-400/75", surface: "bg-sky-500/[.06] dark:bg-sky-400/[.10]", bar: "bg-sky-500 dark:bg-sky-400", badge: "border-sky-600/70 bg-sky-500 text-white dark:border-sky-300/60 dark:bg-sky-400 dark:text-sky-950", soft: "border-sky-500/40 bg-sky-500/10 text-sky-800 dark:border-sky-400/40 dark:bg-sky-400/15 dark:text-sky-200", active: "border-sky-600 ring-2 ring-sky-500/30 dark:border-sky-300" },
  { id: "violet", border: "border-violet-500/75 dark:border-violet-400/75", surface: "bg-violet-500/[.06] dark:bg-violet-400/[.10]", bar: "bg-violet-500 dark:bg-violet-400", badge: "border-violet-600/70 bg-violet-500 text-white dark:border-violet-300/60 dark:bg-violet-400 dark:text-violet-950", soft: "border-violet-500/40 bg-violet-500/10 text-violet-800 dark:border-violet-400/40 dark:bg-violet-400/15 dark:text-violet-200", active: "border-violet-600 ring-2 ring-violet-500/30 dark:border-violet-300" },
  { id: "emerald", border: "border-emerald-500/75 dark:border-emerald-400/75", surface: "bg-emerald-500/[.06] dark:bg-emerald-400/[.10]", bar: "bg-emerald-500 dark:bg-emerald-400", badge: "border-emerald-600/70 bg-emerald-600 text-white dark:border-emerald-300/60 dark:bg-emerald-400 dark:text-emerald-950", soft: "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/40 dark:bg-emerald-400/15 dark:text-emerald-200", active: "border-emerald-600 ring-2 ring-emerald-500/30 dark:border-emerald-300" },
  { id: "amber", border: "border-amber-500/80 dark:border-amber-400/80", surface: "bg-amber-400/[.10] dark:bg-amber-400/[.10]", bar: "bg-amber-500 dark:bg-amber-400", badge: "border-amber-600/70 bg-amber-500 text-amber-950 dark:border-amber-300/60 dark:bg-amber-400 dark:text-amber-950", soft: "border-amber-500/45 bg-amber-400/15 text-amber-900 dark:border-amber-400/45 dark:bg-amber-400/15 dark:text-amber-100", active: "border-amber-600 ring-2 ring-amber-500/30 dark:border-amber-300" },
  { id: "rose", border: "border-rose-500/75 dark:border-rose-400/75", surface: "bg-rose-500/[.06] dark:bg-rose-400/[.10]", bar: "bg-rose-500 dark:bg-rose-400", badge: "border-rose-600/70 bg-rose-500 text-white dark:border-rose-300/60 dark:bg-rose-400 dark:text-rose-950", soft: "border-rose-500/40 bg-rose-500/10 text-rose-800 dark:border-rose-400/40 dark:bg-rose-400/15 dark:text-rose-200", active: "border-rose-600 ring-2 ring-rose-500/30 dark:border-rose-300" },
  { id: "cyan", border: "border-cyan-500/75 dark:border-cyan-400/75", surface: "bg-cyan-500/[.06] dark:bg-cyan-400/[.10]", bar: "bg-cyan-500 dark:bg-cyan-400", badge: "border-cyan-600/70 bg-cyan-600 text-white dark:border-cyan-300/60 dark:bg-cyan-400 dark:text-cyan-950", soft: "border-cyan-500/40 bg-cyan-500/10 text-cyan-800 dark:border-cyan-400/40 dark:bg-cyan-400/15 dark:text-cyan-200", active: "border-cyan-600 ring-2 ring-cyan-500/30 dark:border-cyan-300" },
  { id: "orange", border: "border-orange-500/80 dark:border-orange-400/80", surface: "bg-orange-500/[.07] dark:bg-orange-400/[.10]", bar: "bg-orange-500 dark:bg-orange-400", badge: "border-orange-600/70 bg-orange-500 text-white dark:border-orange-300/60 dark:bg-orange-400 dark:text-orange-950", soft: "border-orange-500/45 bg-orange-500/10 text-orange-800 dark:border-orange-400/45 dark:bg-orange-400/15 dark:text-orange-200", active: "border-orange-600 ring-2 ring-orange-500/30 dark:border-orange-300" },
  { id: "fuchsia", border: "border-fuchsia-500/75 dark:border-fuchsia-400/75", surface: "bg-fuchsia-500/[.06] dark:bg-fuchsia-400/[.10]", bar: "bg-fuchsia-500 dark:bg-fuchsia-400", badge: "border-fuchsia-600/70 bg-fuchsia-500 text-white dark:border-fuchsia-300/60 dark:bg-fuchsia-400 dark:text-fuchsia-950", soft: "border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-800 dark:border-fuchsia-400/40 dark:bg-fuchsia-400/15 dark:text-fuchsia-200", active: "border-fuchsia-600 ring-2 ring-fuchsia-500/30 dark:border-fuchsia-300" },
];

export function pdfRangeTone(index: number): PdfRangeTone {
  const size = PDF_RANGE_TONES.length;
  return PDF_RANGE_TONES[((index % size) + size) % size];
}

export function PdfThumbnail({
  item,
  file,
  outputIndex,
  totalItems,
  onRotate,
  onRemove,
  onMove,
  onSelect,
  onSplitAfter,
  groupNumbers = [],
  draggable = true,
  selected = false,
  moveSelected = false,
  selectionDisabled = false,
  splitAfter = false,
  rangeTone = null,
  rangeHighlights,
  excluded = false,
  editingTarget = false,
  previewRange = null,
  fileDividerName = undefined,
}: {
  item: PdfPageItem;
  file: File;
  outputIndex: number;
  totalItems?: number;
  onRotate?: () => void;
  onRemove?: () => void;
  onMove?: (direction: -1 | 1) => void;
  onSelect?: (selected: boolean, extend: boolean) => void;
  onSplitAfter?: () => void;
  groupNumbers?: number[];
  draggable?: boolean;
  selected?: boolean;
  moveSelected?: boolean;
  selectionDisabled?: boolean;
  splitAfter?: boolean;
  rangeTone?: PdfRangeTone | null;
  rangeHighlights?: PdfRangeHighlight[];
  excluded?: boolean;
  editingTarget?: boolean;
  previewRange?: PdfRangePreview | null;
  fileDividerName?: string;
}) {
  const language = useAppLanguage();
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [dimensions, setDimensions] = useState({ width: 172, height: 224 });
  const [error, setError] = useState("");
  const [thumbnail, setThumbnail] = useState<CachedPdfThumbnail | null>(null);
  const [expanded, setExpanded] = useState(false);
  const largeCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "320px" });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    setError("");
    setThumbnail(null);
    getCachedPdfThumbnail(file, item.sourcePageIndex, 172, language)
      .then((preview) => { if (active) { setDimensions(preview); setThumbnail(preview); } })
      .catch((reason) => { if (active && !(reason instanceof DOMException && reason.name === "AbortError")) setError(pdfConversionMessage(reason, language, "PREVIEW")); });
    return () => { active = false; };
  }, [file, item.sourcePageIndex, visible, language]);

  useEffect(() => {
    if (!expanded || !largeCanvasRef.current) return;
    const controller = new AbortController();
    void renderPdfThumbnail(file, item.sourcePageIndex, largeCanvasRef.current, Math.min(960, window.innerWidth - 48), language, controller.signal).catch((reason) => {
      if (!controller.signal.aborted) setError(pdfConversionMessage(reason, language, "PREVIEW"));
    });
    return () => controller.abort();
  }, [expanded, file, item.sourcePageIndex, language]);

  const sideways = item.rotation === 90 || item.rotation === 270;
  const frameStyle = {
    aspectRatio: sideways ? `${dimensions.height} / ${dimensions.width}` : `${dimensions.width} / ${dimensions.height}`,
  };
  const badgeItems: PdfRangeHighlight[] = previewRange
    ? [{ number: previewRange.number, fileName: previewRange.fileName, tone: previewRange.tone }]
    : rangeHighlights?.length
      ? rangeHighlights
      : groupNumbers.map((number) => ({ number }));
  const fileNameItems = badgeItems.filter((item): item is PdfRangeHighlight & { fileName: string } => Boolean(item.fileName));
  const cardTone = previewRange?.tone ?? rangeTone ?? rangeHighlights?.[0]?.tone ?? null;
  const rangeMode = Boolean(cardTone || rangeHighlights?.length || excluded || editingTarget);
  const badgeLabel = featureMessage(language, previewRange ? "pdf.messages.PdfThumbnail.previewRange" : "pdf.messages.PdfThumbnail.includedRangeGroups", {
    p0: badgeItems.map((item) => item.number).join(", "),
    p1: fileNameItems.map((item) => item.fileName).join(", "),
  });

  return (
    <article
      ref={hostRef}
      className={cn(
        "pdf-page-card min-w-0 gap-0 overflow-hidden rounded-2xl border border-border bg-white/40 py-0 shadow-sm ring-0 transition-[border-color,box-shadow,transform] dark:bg-white/[.025] [&.sortable-ghost]:opacity-35 [&.sortable-chosen]:border-primary [&.sortable-chosen]:shadow-lg [&.sortable-chosen]:shadow-primary/15",
        "[&.pdf-insertion-marker]:border-dashed [&.pdf-insertion-marker]:border-2 [&.pdf-insertion-marker]:border-primary [&.pdf-insertion-marker]:opacity-50 [&.pdf-moving-member]:opacity-60",
        moveSelected && "outline-2 outline-offset-2 outline-sky-500",
        selected && !rangeMode && "relative border-primary bg-primary/10 shadow-md shadow-primary/15 ring-2 ring-primary/20 before:pointer-events-none before:absolute before:inset-y-2 before:left-1 before:z-10 before:w-1 before:rounded-full before:bg-primary dark:border-primary dark:bg-primary/15 dark:before:bg-primary-foreground",
        cardTone && cn(cardTone.border, cardTone.surface),
        excluded && "opacity-55",
        editingTarget && "shadow-md outline-2 outline-dashed outline-offset-2 outline-primary",
        rangeMode && "relative",
      )}
      data-move-selected={moveSelected || undefined}
      data-selected={selected || undefined}
      data-editing-target={editingTarget || undefined}
      data-excluded={excluded || undefined}
      data-page-id={item.id}
      data-rotation={item.rotation}
    >
      {cardTone && <span className={cn("pdf-range-color-bar pointer-events-none absolute inset-y-2 left-1 z-10 w-1 rounded-full", cardTone.bar)} aria-hidden="true" />}
      {fileDividerName && <div className="pdf-file-divider flex min-w-0 items-center gap-1.5 border-b border-primary/25 bg-primary/10 px-2.5 py-1 text-[11px] font-bold text-foreground" data-testid="pdf-file-divider" title={fileDividerName}><span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" /><span className="min-w-0 truncate">{fileDividerName}</span></div>}
      <div className={cn("pdf-page-card-top grid min-h-[33px] items-center gap-1 border-b border-border px-2 text-muted-foreground", draggable ? "grid-cols-[27px_1fr_auto_auto] max-[620px]:min-h-11 max-[620px]:grid-cols-[44px_1fr_auto_auto]" : "grid-cols-[1fr_auto_auto]")}>
        {draggable && <Button type="button" className="pdf-drag-handle size-[27px] touch-none cursor-grab rounded-lg p-0 text-muted-foreground active:cursor-grabbing max-[620px]:size-11" variant="ghost" size="icon-xs" aria-label={featureMessage(language, "pdf.messages.PdfThumbnail.reorderPage", { p0: outputIndex + 1 })}><GripVertical size={16} /></Button>}
        <strong className="text-sm text-foreground">{outputIndex + 1}{moveSelected && <span className="ml-1 text-[10px] text-sky-700 dark:text-sky-300" title={featureMessage(language, "pdf.messages.PdfThumbnail.moveSelected")}>↔</span>}</strong>
        <span className="text-xs font-bold">{item.rotation ? `${item.rotation}°` : featureMessage(language, "pdf.messages.PdfThumbnail.original")}</span>
        {onSelect && <label className={cn("pdf-page-select relative grid size-[22px] cursor-pointer place-items-center rounded-lg border border-border bg-muted text-transparent focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-2", selected && "border-primary bg-primary text-primary-foreground dark:border-primary", selectionDisabled && "cursor-not-allowed opacity-45")} data-selected={selected || undefined} data-disabled={selectionDisabled || undefined}><input className="absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed" type="checkbox" checked={selected} disabled={selectionDisabled} onChange={(event) => onSelect(event.target.checked, Boolean((event.nativeEvent as MouseEvent).shiftKey))} aria-label={featureMessage(language, "pdf.messages.PdfThumbnail.page", { p0: outputIndex + 1, p1: featureMessage(language, selected ? "pdf.messages.PdfThumbnail.deselect" : "pdf.messages.PdfThumbnail.select") })} /><Check size={13} aria-hidden="true" /></label>}
      </div>
      <div className="pdf-thumbnail-frame relative m-2 grid w-[calc(100%-16px)] cursor-zoom-in place-items-center overflow-hidden rounded-lg bg-[#e9e9ed] transition-[aspect-ratio] dark:bg-[#202023]" style={frameStyle} onClick={() => setExpanded(true)} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setExpanded(true); } }}>
        {!!badgeItems.length && (
          <div className={cn("pdf-group-indicator absolute top-1.5 left-1.5 z-10 flex max-w-[calc(100%-12px)] flex-col items-start gap-1", cardTone && "left-3")}>
            <span className="pdf-group-badges flex max-w-full flex-wrap gap-1" aria-label={badgeLabel}>
              {badgeItems.map((entry) => <b className={cn("grid h-[19px] min-w-[19px] place-items-center rounded-full border px-1.5 text-xs shadow-sm", entry.tone ? entry.tone.badge : "border-white/65 bg-primary text-primary-foreground")} key={entry.number}>{entry.number}</b>)}
            </span>
            {!!fileNameItems.length && (
              <span className="pdf-group-file-labels flex max-w-full flex-col gap-1">
                {fileNameItems.map((entry) => <span className={cn("max-w-[118px] truncate rounded-md border px-1.5 py-0.5 text-[10px] font-bold shadow-sm", entry.tone ? entry.tone.soft : "border-border bg-card/90 text-foreground")} key={`${entry.number}-${entry.fileName}`} title={entry.fileName}>{entry.fileName}</span>)}
              </span>
            )}
          </div>
        )}
        {excluded && <span className="pdf-excluded-badge absolute top-1.5 left-1.5 z-10 rounded-full border border-border bg-card/90 px-1.5 py-0.5 text-[10px] font-bold text-muted-foreground shadow-sm">{featureMessage(language, "pdf.messages.PdfThumbnail.excluded")}</span>}
        {(!visible || visible && !thumbnail && !error) && <span className="pdf-thumbnail-placeholder text-center text-xs font-bold text-muted-foreground">{visible ? featureMessage(language, "pdf.messages.PdfThumbnail.renderingPage") : featureMessage(language, "pdf.messages.PdfThumbnail.previewPending")}</span>}
        {error && <span className="pdf-thumbnail-error max-w-[120px] text-center text-xs font-bold leading-relaxed text-destructive">{error}</span>}
        {thumbnail && <img className="absolute top-1/2 left-1/2 origin-center shadow-sm transition-transform" src={thumbnail.url} alt={featureMessage(language, "pdf.messages.PdfThumbnail.pagePreview", { p0: item.sourceName, p1: item.sourcePageIndex + 1 })} style={{ width: `${dimensions.width}px`, height: `${dimensions.height}px`, transform: `translate(-50%, -50%) rotate(${item.rotation}deg) scale(${sideways ? dimensions.width / dimensions.height : 1})` }} />}
        {thumbnail && <Maximize2 className="pdf-thumbnail-expand absolute right-2 bottom-2 z-10 box-content rounded-lg bg-black/55 p-1 text-primary-foreground" size={15} aria-hidden="true" />}
      </div>
      <div className="pdf-page-source flex min-w-0 flex-col px-2.5 pt-0.5 pb-2" title={item.sourceName}>
        <strong className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-foreground">{item.sourceName}</strong>
        <small className="mt-1 text-xs text-muted-foreground">{featureMessage(language, "pdf.messages.PdfThumbnail.sourcePage", { p0: item.sourcePageIndex + 1 })}</small>
      </div>
      {(onRotate || onRemove || onMove) && (
        <div className={cn("pdf-page-actions grid gap-1 border-t border-border p-2", onMove ? "grid-cols-[29px_1fr_29px_31px]" : "grid-cols-[1fr_31px]")}>
          {onMove && <Button className="min-h-[29px] rounded-lg bg-primary/10 p-0 text-primary hover:bg-primary/20 " variant="ghost" size="icon-xs" type="button" onClick={() => onMove(-1)} disabled={outputIndex === 0} aria-label={featureMessage(language, "pdf.messages.PdfThumbnail.moveLeft")}><ChevronLeft size={15} /></Button>}
          {onRotate && <Button className="min-h-[29px] rounded-lg bg-primary/10 p-0 text-xs font-bold text-primary hover:bg-primary/20 " variant="ghost" size="sm" type="button" data-page-action="rotate" onClick={onRotate} aria-label={featureMessage(language, "pdf.messages.PdfThumbnail.rotate90DegreesClockwise")}><RotateCw size={15} /><span>{featureMessage(language, "pdf.messages.PdfThumbnail.rotate")}</span></Button>}
          {onMove && <Button className="min-h-[29px] rounded-lg bg-primary/10 p-0 text-primary hover:bg-primary/20 " variant="ghost" size="icon-xs" type="button" onClick={() => onMove(1)} disabled={totalItems !== undefined && outputIndex === totalItems - 1} aria-label={featureMessage(language, "pdf.messages.PdfThumbnail.moveRight")}><ChevronRight size={15} /></Button>}
          {onRemove && <Button className="min-h-[29px] rounded-lg bg-destructive/10 p-0 text-destructive hover:bg-destructive/20" variant="ghost" size="icon-xs" type="button" data-page-action="delete" onClick={onRemove} aria-label={featureMessage(language, "pdf.messages.PdfThumbnail.deletePage")}><Trash2 size={15} /></Button>}
        </div>
      )}
      {onSplitAfter && <Button type="button" variant="outline" size="sm" data-selected={splitAfter || undefined} className={cn("pdf-split-after mx-2 mb-2 min-h-[30px] w-[calc(100%-16px)] rounded-lg border-dashed border-primary/40 bg-primary/10 px-2 text-[11px] font-bold text-primary hover:bg-primary/20 ", splitAfter && "border-solid border-primary bg-primary text-primary-foreground hover:bg-primary/90 dark:border-primary dark:bg-primary dark:text-primary-foreground")} onClick={onSplitAfter} aria-pressed={splitAfter}><Scissors size={14} /><span>{featureMessage(language, splitAfter ? "pdf.messages.PdfThumbnail.removeSplitAfterPage" : "pdf.messages.PdfThumbnail.splitAfterPage", { p0: outputIndex + 1 })}</span></Button>}
      {expanded && <div className="pdf-lightbox fixed inset-0 z-[1000] grid place-items-center bg-black/75 p-6 backdrop-blur-xl" role="dialog" aria-modal="true" aria-label={featureMessage(language, "pdf.messages.PdfThumbnail.largePdfPagePreview")} onClick={() => setExpanded(false)}><div className="relative max-h-full max-w-full overflow-auto rounded-2xl bg-white shadow-2xl" onClick={(event) => event.stopPropagation()}><Button type="button" variant="ghost" size="icon-lg" className="pdf-lightbox-close sticky top-2 z-10 float-right m-2 rounded-full bg-black/60 text-white hover:bg-black/75 hover:text-white" onClick={() => setExpanded(false)} aria-label={featureMessage(language, "pdf.messages.PdfThumbnail.close")}><X size={19} /></Button><canvas className="block h-auto! max-w-[min(960px,calc(100vw-48px))]" ref={largeCanvasRef} /></div></div>}
    </article>
  );
}
