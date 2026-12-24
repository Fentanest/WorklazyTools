import {
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Pause,
  Play,
  Redo2,
  Repeat2,
  Scissors,
  SkipBack,
  SlidersHorizontal,
  Trash2,
  Undo2,
  VolumeX,
  Waves,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { UtilityField, UtilityInput } from "../../components/UtilitySurface";
import { ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { formatAudioTime } from "./audioHelpers";
import { MIN_SELECTION_SECONDS, ZOOM_LEVELS, type AudioSelection } from "./audioStudioUtils";
import type { AudioEditCommand } from "./types";

export function AudioSelectionInput({ value, min, max, onCommit }: { value: number; min: number; max: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(() => value.toFixed(3));
  useEffect(() => setDraft(value.toFixed(3)), [value]);
  const commit = () => {
    const parsed = Number(draft);
    const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : value;
    setDraft(next.toFixed(3));
    onCommit(next);
  };
  return <UtilityInput className="tabular-nums" type="number" min={min} max={max} step="0.001" value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { setDraft(value.toFixed(3)); event.currentTarget.blur(); } }} />;
}

export function AudioToolButton({ children, ...props }: React.ComponentProps<typeof Button>) {
  return <Button {...props} type="button" variant="outline" className="relative min-h-[58px] flex-col gap-1 rounded-xl border-primary/20 bg-primary/10 p-2 text-[13px] font-bold text-primary hover:-translate-y-px hover:bg-primary/10 hover:shadow-md disabled:border-border disabled:bg-muted disabled:text-muted-foreground  dark:text-primary">{children}</Button>;
}

export function AudioWaveformToolbar({ zoomIndex, onZoom }: { zoomIndex: number; onZoom: (direction: -1 | 1) => void }) {
  const { t } = useTranslation("features");
  return <div className="audio-waveform-toolbar mb-2 flex items-center justify-between gap-3">
    <span className="flex min-w-0 items-center gap-2 text-primary dark:text-primary"><Waves size={18} /><strong className="text-[15px] text-foreground">{t("audio.highResolution")}</strong><small className="text-[13px] text-muted-foreground">{t("audio.pxSecond", { count: ZOOM_LEVELS[zoomIndex] })}</small></span>
    <div className="flex gap-1">
      <Button className="size-9 rounded-xl bg-primary/10 text-primary hover:bg-primary/10 dark:text-primary" variant="ghost" size="icon" type="button" aria-label={t("audio.zoomOut")} disabled={zoomIndex === 0} onClick={() => onZoom(-1)}><ZoomOut size={18} /></Button>
      <Button className="size-9 rounded-xl bg-primary/10 text-primary hover:bg-primary/10 dark:text-primary" variant="ghost" size="icon" type="button" aria-label={t("audio.zoomIn")} disabled={zoomIndex === ZOOM_LEVELS.length - 1} onClick={() => onZoom(1)}><ZoomIn size={18} /></Button>
    </div>
  </div>;
}

export function AudioSelectionPanel({ selection, duration, selectionDuration, onCommit }: { selection: AudioSelection | undefined; duration: number; selectionDuration: number; onCommit: (field: "start" | "end", value: number) => void }) {
  const { t } = useTranslation("features");
  return <div className="audio-selection-panel mt-3 grid grid-cols-[minmax(160px,1fr)_minmax(180px,auto)_minmax(160px,1fr)] items-end gap-2.5 max-[620px]:grid-cols-2">
    <UtilityField><span>{t("audio.start")}</span><AudioSelectionInput value={selection?.start || 0} min={0} max={(selection?.end || duration) - MIN_SELECTION_SECONDS} onCommit={(value) => onCommit("start", value)} /></UtilityField>
    <div className="flex min-h-[58px] flex-col items-center justify-center rounded-xl bg-primary/10 px-3 py-2 text-primary max-[620px]:col-span-2 max-[620px]:row-start-1 max-[620px]:min-h-[50px] dark:text-primary"><small className="text-xs text-muted-foreground">{t("audio.duration")}</small><strong className="mt-1 text-[15px] text-foreground tabular-nums">{formatAudioTime(selectionDuration)}</strong></div>
    <UtilityField><span>{t("audio.end")}</span><AudioSelectionInput value={selection?.end || 0} min={(selection?.start || 0) + MIN_SELECTION_SECONDS} max={duration} onCommit={(value) => onCommit("end", value)} /></UtilityField>
  </div>;
}

export function AudioTransport({ isPlaying, currentTime, duration, loop, onRewind, onTogglePlay, onLoop }: { isPlaying: boolean; currentTime: number; duration: number; loop: boolean; onRewind: () => void; onTogglePlay: () => void; onLoop: (next: boolean) => void }) {
  const { t } = useTranslation("features");
  return <div className="audio-transport mt-3 grid grid-cols-[42px_52px_minmax(260px,1fr)_minmax(230px,auto)] items-center gap-2 rounded-2xl border border-border bg-muted p-2 max-[620px]:grid-cols-[42px_52px_minmax(0,1fr)]">
    <Button className="size-[42px] rounded-full border-border bg-card text-primary dark:text-primary" variant="outline" size="icon-lg" type="button" aria-label={t("audio.rewind")} onClick={onRewind}><SkipBack size={20} /></Button>
    <Button className="audio-play-button size-[50px] rounded-full bg-primary text-white shadow-lg shadow-primary/20 hover:bg-primary/90" size="icon-lg" type="button" aria-label={isPlaying ? t("audio.pause") : t("audio.play")} aria-keyshortcuts="Space" onClick={onTogglePlay}>{isPlaying ? <Pause size={22} /> : <Play size={22} />}</Button>
    <div className="audio-timecode flex min-w-0 items-baseline justify-center gap-2 tabular-nums max-[620px]:flex-col max-[620px]:items-end max-[620px]:gap-0.5"><strong className="text-lg tracking-wide text-foreground max-[620px]:text-base">{formatAudioTime(currentTime)}</strong><span className="text-sm text-muted-foreground max-[620px]:hidden">/</span><small className="text-sm text-muted-foreground max-[620px]:text-xs">{formatAudioTime(duration)}</small></div>
    <div className="audio-loop-control flex items-center gap-1 text-primary max-[620px]:col-span-3 dark:text-primary"><Repeat2 className="shrink-0" size={17} /><ToggleRow label={t("audio.loop")} checked={loop} onChange={onLoop} /></div>
  </div>;
}

export function AudioEditToolbar({ busy, hasSelection, hasClipboard, undoCount, redoCount, onEdit, onUndo, onRedo }: { busy: boolean; hasSelection: boolean; hasClipboard: boolean; undoCount: number; redoCount: number; onEdit: (command: AudioEditCommand) => void; onUndo: () => void; onRedo: () => void }) {
  const { t } = useTranslation("features");
  return <div className="audio-edit-toolbar mt-3 grid grid-cols-4 gap-2 max-[620px]:grid-cols-2" aria-label={t("audio.toolbar")}>
    <AudioToolButton disabled={busy || !hasSelection} onClick={() => onEdit("MUTE")}><VolumeX size={18} /><span>{t("audio.mute")}</span></AudioToolButton>
    <AudioToolButton disabled={busy || !hasSelection} onClick={() => onEdit("CUT")}><Scissors size={18} /><span>{t("audio.cut")}</span></AudioToolButton>
    <AudioToolButton disabled={busy || !hasSelection} onClick={() => onEdit("COPY")}><Copy size={18} /><span>{t("audio.copy")}</span></AudioToolButton>
    <AudioToolButton disabled={busy || !hasClipboard} onClick={() => onEdit("PASTE")}><ClipboardPaste size={18} /><span>{t("audio.paste")}</span></AudioToolButton>
    <AudioToolButton disabled={busy || !hasSelection} onClick={() => onEdit("DELETE")}><Trash2 size={18} /><span>{t("audio.delete")}</span></AudioToolButton>
    <AudioToolButton disabled={busy || !hasSelection} onClick={() => onEdit("FADE_IN")}><Waves size={18} /><span>{t("audio.edit.FADE_IN")}</span></AudioToolButton>
    <AudioToolButton disabled={busy || !hasSelection} onClick={() => onEdit("FADE_OUT")}><Waves size={18} /><span>{t("audio.edit.FADE_OUT")}</span></AudioToolButton>
    <AudioToolButton disabled={busy || !hasSelection} onClick={() => onEdit("NORMALIZE")}><SlidersHorizontal size={18} /><span>{t("audio.edit.NORMALIZE")}</span></AudioToolButton>
    <AudioToolButton disabled={busy || !hasSelection} onClick={() => onEdit("TRIM")}><Scissors size={18} /><span>{t("audio.edit.TRIM")}</span></AudioToolButton>
    <AudioToolButton aria-keyshortcuts="Control+Z Meta+Z" disabled={busy || !undoCount} onClick={onUndo}><Undo2 size={18} /><span>{t("audio.undo")}</span><small className="absolute top-1 right-2 grid size-[17px] place-items-center rounded-full bg-primary text-[10px] text-primary-foreground">{undoCount}</small></AudioToolButton>
    <AudioToolButton aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y Meta+Y" disabled={busy || !redoCount} onClick={onRedo}><Redo2 size={18} /><span>{t("audio.redo")}</span><small className="absolute top-1 right-2 grid size-[17px] place-items-center rounded-full bg-primary text-[10px] text-primary-foreground">{redoCount}</small></AudioToolButton>
  </div>;
}

export function AudioGainControl({ gain, busy, hasSelection, onGain, onApply }: { gain: number; busy: boolean; hasSelection: boolean; onGain: (value: number) => void; onApply: () => void }) {
  const { t } = useTranslation("features");
  return <div className="audio-gain-control mt-3 flex items-center gap-3 rounded-xl bg-muted p-3 max-[620px]:flex-col max-[620px]:items-stretch"><label className="grid min-w-0 flex-1 grid-cols-[auto_minmax(100px,1fr)_46px] items-center gap-3 text-[13px] font-bold text-muted-foreground"><span>{t("audio.selectionGain")}</span><input className="w-full [accent-color:var(--brand)]" type="range" min={0} max={2} step={0.05} value={gain} onChange={(event) => onGain(Number(event.target.value))} /><b className="text-right text-primary tabular-nums dark:text-primary">{gain.toFixed(2)}×</b></label><Button type="button" className="rounded-xl" variant="secondary" disabled={busy || !hasSelection} onClick={onApply}>{t("audio.edit.GAIN")}</Button></div>;
}

export function AudioClipboardStatus({ hasClip, message }: { hasClip: boolean; message: string }) {
  return <div className={`audio-clipboard-status mt-2 flex items-center gap-2 rounded-xl px-2.5 py-2 text-[13px] ${hasClip ? "bg-primary/10 text-primary dark:text-primary" : "bg-muted text-muted-foreground"}`} data-has-clip={hasClip ? "true" : "false"}><ClipboardCopy size={17} /><span>{message}</span></div>;
}
