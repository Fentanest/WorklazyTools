import { ArrowDown, ArrowUp, Combine, Gauge, GripVertical, Mic, Plus, Square, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { UtilityField, UtilityNotice, UtilitySectionCard } from "../../components/UtilitySurface";
import { SegmentedControl, ToggleRow } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { cn } from "../../lib/utils";
import { formatAudioTime } from "./audioHelpers";
import type { AudioClipItem } from "./types";

export type AudioRecordMode = "new" | "append";

const SPEED_PRESETS = [0.75, 1, 1.25, 1.5, 2] as const;

function formatSpeedLabel(value: number) {
  return `${Math.abs(value * 10 - Math.round(value * 10)) < 0.0001 ? value.toFixed(1) : value.toFixed(2)}x`;
}

export function AudioClipPanel({ clips, crossfadeSeconds, busy, onCrossfade, onMove, onRemove, onReorder, onAddFiles, onMerge }: {
  clips: AudioClipItem[];
  crossfadeSeconds: number;
  busy: boolean;
  onCrossfade: (value: number) => void;
  onMove: (index: number, direction: -1 | 1) => void;
  onRemove: (index: number) => void;
  onReorder: (from: number, to: number) => void;
  onAddFiles: (files: File[]) => void | Promise<void>;
  onMerge: () => void;
}) {
  const { t, i18n } = useTranslation("features");
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragIndex, setDragIndex] = useState<number>();
  return (
    <UtilitySectionCard title={t("audio.clips.title")} description={t("audio.clips.description")} data-testid="audio-clip-panel">
      <ul className="audio-clip-list flex flex-col gap-2" data-testid="audio-clip-list">
        {clips.map((clip, index) => (
          <li
            key={clip.id}
            data-testid="audio-clip-item"
            draggable={!busy}
            className={cn("audio-clip-item flex items-center gap-2.5 rounded-xl border border-border bg-card p-2.5", dragIndex === index && "opacity-60")}
            onDragStart={(event) => {
              setDragIndex(index);
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", String(index));
            }}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }}
            onDrop={(event) => {
              event.preventDefault();
              const from = dragIndex ?? Number(event.dataTransfer.getData("text/plain"));
              setDragIndex(undefined);
              if (Number.isInteger(from) && from !== index) onReorder(from, index);
            }}
            onDragEnd={() => setDragIndex(undefined)}
          >
            <GripVertical className="shrink-0 text-muted-foreground" size={18} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <strong className="block overflow-hidden text-ellipsis whitespace-nowrap text-sm">{clip.name}</strong>
              <small className="mt-1 block text-[13px] text-muted-foreground">{formatAudioTime(clip.duration)} · {t("audio.channels", { count: clip.channels.length })} · {clip.sampleRate.toLocaleString(i18n.language)}Hz</small>
            </span>
            <div className="flex shrink-0 gap-1">
              <Button type="button" variant="ghost" size="icon-sm" aria-label={t("audio.clips.moveUp", { name: clip.name })} disabled={busy || index === 0} onClick={() => onMove(index, -1)}><ArrowUp size={16} /></Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={t("audio.clips.moveDown", { name: clip.name })} disabled={busy || index === clips.length - 1} onClick={() => onMove(index, 1)}><ArrowDown size={16} /></Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={t("audio.clips.remove", { name: clip.name })} disabled={busy} onClick={() => onRemove(index)}><Trash2 size={16} /></Button>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <UtilityField className="min-w-[220px] flex-1">
          <span>{t("audio.clips.crossfade")}</span>
          <div className="flex items-center gap-3">
            <input className="w-full [accent-color:var(--brand)]" type="range" min={0} max={3} step={0.1} value={crossfadeSeconds} disabled={busy} aria-label={t("audio.clips.crossfade")} onChange={(event) => onCrossfade(Number(event.target.value))} />
            <output className="w-14 text-right text-primary tabular-nums dark:text-primary">{crossfadeSeconds.toFixed(1)}s</output>
          </div>
        </UtilityField>
        <div className="flex flex-wrap gap-2">
          <input ref={inputRef} className="sr-only" type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac" multiple aria-label={t("audio.clips.add")} tabIndex={-1} onChange={(event) => { const files = event.currentTarget.files; const list = files ? Array.from(files) : []; event.currentTarget.value = ""; if (list.length) void onAddFiles(list); }} />
          <Button type="button" variant="secondary" className="min-h-[42px] rounded-xl" disabled={busy} onClick={() => inputRef.current?.click()}><Plus size={17} /> {t("audio.clips.add")}</Button>
          <Button type="button" data-testid="audio-merge-clips" className="min-h-[42px] rounded-xl" disabled={busy || clips.length < 2} onClick={onMerge}><Combine size={17} /> {t("audio.clips.merge")}</Button>
        </div>
      </div>
    </UtilitySectionCard>
  );
}

export function AudioSpeedPanel({ speed, selectionOnly, selectionAvailable, busy, onSpeed, onSelectionOnly, onApply }: {
  speed: number;
  selectionOnly: boolean;
  selectionAvailable: boolean;
  busy: boolean;
  onSpeed: (value: number) => void;
  onSelectionOnly: (value: boolean) => void;
  onApply: () => void;
}) {
  const { t } = useTranslation("features");
  return (
    <Card className="audio-speed-panel mt-3 gap-0 overflow-visible rounded-2xl border border-primary/20 bg-gradient-to-br bg-primary/5 p-3.5 py-3.5 shadow-none ring-0">
      <div className="flex items-start gap-2 text-primary dark:text-primary">
        <Gauge className="shrink-0" size={19} />
        <span className="flex min-w-0 flex-col gap-1"><strong className="text-[15px] text-foreground">{t("audio.speed.title")}</strong><small className="text-[13px] leading-relaxed text-muted-foreground">{t("audio.speed.description")}</small></span>
      </div>
      <div className="mt-3 grid grid-cols-5 gap-1.5 max-[620px]:grid-cols-2" data-testid="audio-speed-presets" role="radiogroup" aria-label={t("audio.speed.presetsLabel")}>
        {SPEED_PRESETS.map((preset) => {
          const selected = Math.abs(speed - preset) < 0.001;
          return (
            <Button key={preset} type="button" role="radio" aria-checked={selected} data-active={selected || undefined} data-testid={`audio-speed-preset-${preset}`} className={cn("min-h-[42px] rounded-xl border px-2 text-[13px] font-bold", selected ? "border-primary bg-primary text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90" : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground")} variant="outline" disabled={busy} onClick={() => onSpeed(preset)}>
              {formatSpeedLabel(preset)}
            </Button>
          );
        })}
      </div>
      <label className="mt-3 grid grid-cols-[minmax(180px,auto)_minmax(160px,1fr)_64px] items-center gap-3 text-[13px] font-bold text-muted-foreground max-[620px]:grid-cols-[1fr_64px]">
        <span className="max-[620px]:col-span-2">{t("audio.speed.slider")}</span>
        <input className="w-full [accent-color:var(--brand)]" type="range" min={0.5} max={2} step={0.05} value={speed} disabled={busy} aria-label={t("audio.speed.slider")} onChange={(event) => onSpeed(Number(event.target.value))} />
        <output className="text-right text-primary tabular-nums dark:text-primary">{speed.toFixed(2)}x</output>
      </label>
      <ToggleRow label={t("audio.speed.selectionOnly")} checked={selectionOnly} onChange={onSelectionOnly} disabled={busy || !selectionAvailable} />
      <div className="mt-3 flex justify-end max-[620px]:[&_[data-slot=button]]:w-full">
        <Button type="button" data-testid="audio-apply-speed" className="min-h-[42px] rounded-xl" disabled={busy} onClick={onApply}><Gauge size={17} /> {t("audio.speed.apply")}</Button>
      </div>
    </Card>
  );
}

export function AudioSilencePanel({ thresholdDb, minSilenceSeconds, paddingSeconds, regionCount, removedSeconds, allSilent, message, busy, onThreshold, onMinLength, onPadding, onRemove }: {
  thresholdDb: number;
  minSilenceSeconds: number;
  paddingSeconds: number;
  regionCount: number;
  removedSeconds: number;
  allSilent: boolean;
  message: string;
  busy: boolean;
  onThreshold: (value: number) => void;
  onMinLength: (value: number) => void;
  onPadding: (value: number) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation("features");
  return (
    <Card className="audio-silence-panel mt-3 gap-0 overflow-visible rounded-2xl border border-primary/20 bg-gradient-to-br bg-primary/5 p-3.5 py-3.5 shadow-none ring-0">
      <div className="flex items-start gap-2 text-primary dark:text-primary">
        <Trash2 className="shrink-0" size={19} />
        <span className="flex min-w-0 flex-col gap-1"><strong className="text-[15px] text-foreground">{t("audio.silence.title")}</strong><small className="text-[13px] leading-relaxed text-muted-foreground">{t("audio.silence.description")}</small></span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-3 max-[620px]:grid-cols-1">
        <label className="grid gap-1.5 text-[13px] font-bold text-muted-foreground">
          <span>{t("audio.silence.threshold")}</span>
          <div className="flex items-center gap-2"><input className="w-full [accent-color:var(--brand)]" type="range" min={-60} max={-10} step={1} value={thresholdDb} disabled={busy} aria-label={t("audio.silence.threshold")} onChange={(event) => onThreshold(Number(event.target.value))} /><output className="w-14 text-right text-primary tabular-nums dark:text-primary">{thresholdDb}dB</output></div>
        </label>
        <label className="grid gap-1.5 text-[13px] font-bold text-muted-foreground">
          <span>{t("audio.silence.minLength")}</span>
          <div className="flex items-center gap-2"><input className="w-full [accent-color:var(--brand)]" type="range" min={0.1} max={3} step={0.1} value={minSilenceSeconds} disabled={busy} aria-label={t("audio.silence.minLength")} onChange={(event) => onMinLength(Number(event.target.value))} /><output className="w-14 text-right text-primary tabular-nums dark:text-primary">{minSilenceSeconds.toFixed(1)}s</output></div>
        </label>
        <label className="grid gap-1.5 text-[13px] font-bold text-muted-foreground">
          <span>{t("audio.silence.padding")}</span>
          <div className="flex items-center gap-2"><input className="w-full [accent-color:var(--brand)]" type="range" min={0} max={0.5} step={0.05} value={paddingSeconds} disabled={busy} aria-label={t("audio.silence.padding")} onChange={(event) => onPadding(Number(event.target.value))} /><output className="w-14 text-right text-primary tabular-nums dark:text-primary">{paddingSeconds.toFixed(2)}s</output></div>
        </label>
      </div>
      <p className="mt-3 rounded-xl bg-card px-3 py-2 text-[13px] font-bold text-foreground" data-testid="audio-silence-summary">
        {allSilent ? t("audio.silence.summaryAllSilent") : t("audio.silence.summary", { count: regionCount, duration: formatAudioTime(removedSeconds) })}
      </p>
      {message && <UtilityNotice className="mt-3" kind="warning" data-testid="audio-silence-notice">{message}</UtilityNotice>}
      <div className="mt-3 flex justify-end max-[620px]:[&_[data-slot=button]]:w-full">
        <Button type="button" data-testid="audio-remove-silence" className="min-h-[42px] rounded-xl" disabled={busy} onClick={onRemove}><Trash2 size={17} /> {t("audio.silence.remove")}</Button>
      </div>
    </Card>
  );
}

export function AudioRecordPanel({ recording, seconds, mode, hasDocument, busy, onStart, onStop, onCancel, onMode }: {
  recording: boolean;
  seconds: number;
  mode: AudioRecordMode;
  hasDocument: boolean;
  busy: boolean;
  onStart: () => void;
  onStop: () => void;
  onCancel: () => void;
  onMode: (mode: AudioRecordMode) => void;
}) {
  const { t } = useTranslation("features");
  return (
    <Card className="audio-record-panel mt-3 gap-0 overflow-visible rounded-2xl border border-border bg-card p-3.5 py-3.5 shadow-none ring-0">
      <div className="flex items-start justify-between gap-3 max-[620px]:flex-col max-[620px]:items-start">
        <span className="flex min-w-0 items-start gap-2 text-primary dark:text-primary">
          <Mic className="shrink-0" size={19} />
          <span className="flex min-w-0 flex-col gap-1"><strong className="text-[15px] text-foreground">{t("audio.record.title")}</strong><small className="text-[13px] leading-relaxed text-muted-foreground">{t("audio.record.description")}</small></span>
        </span>
        <span className="flex shrink-0 items-center gap-2 rounded-lg bg-muted px-2.5 py-1.5 text-[13px] font-bold tabular-nums text-foreground" data-testid="audio-record-timer" aria-live={recording ? "polite" : "off"}>{recording ? t("audio.record.recording") : t("audio.record.timer")} {formatAudioTime(seconds)}</span>
      </div>
      {hasDocument && (
        <div className="mt-3">
          <span className="mb-1.5 block text-[13px] font-bold text-muted-foreground">{t("audio.record.mode")}</span>
          <SegmentedControl value={mode} options={[{ value: "new", label: t("audio.record.modeNew") }, { value: "append", label: t("audio.record.modeAppend") }]} onChange={onMode} label={t("audio.record.mode")} />
        </div>
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2 max-[620px]:grid max-[620px]:grid-cols-1">
        {recording && <Button type="button" variant="secondary" className="min-h-[42px] rounded-xl" onClick={onCancel}>{t("audio.record.cancel")}</Button>}
        <Button type="button" data-testid="audio-record-toggle" variant={recording ? "destructive" : "default"} className="min-h-[42px] rounded-xl" disabled={!recording && busy} onClick={recording ? onStop : onStart}>{recording ? <Square size={17} /> : <Mic size={17} />} {recording ? t("audio.record.stop") : t("audio.record.start")}</Button>
      </div>
    </Card>
  );
}
