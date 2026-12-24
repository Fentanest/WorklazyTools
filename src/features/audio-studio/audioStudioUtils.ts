import type { TFunction } from "i18next";
import type WaveSurfer from "wavesurfer.js";
import type { Region } from "wavesurfer.js/dist/plugins/regions.esm.js";
import { audioBufferToDocument, formatAudioTime } from "./audioHelpers.ts";
import type { VoicePreset } from "./AudioStudioPanels";
import type { AudioClipboardData, AudioDocumentData, AudioEditCommand, AudioProcessorResult } from "./types.ts";

export interface AudioSelection {
  start: number;
  end: number;
}

export const MIN_SELECTION_SECONDS = 0.01;
export const ZOOM_LEVELS = [12, 24, 48, 96, 180, 300] as const;
export const VOICE_PRESET_PITCH: Record<Exclude<VoicePreset, "robot" | "custom">, number> = { low: -4, high: 4, child: 7 };

export function regionSelection(region: Region): AudioSelection {
  return { start: region.start, end: region.end };
}

export function defaultSelection(duration: number): AudioSelection | undefined {
  if (duration < MIN_SELECTION_SECONDS) return undefined;
  return { start: 0, end: Math.min(duration, Math.max(0.1, Math.min(5, duration / 4))) };
}

export function clampSelection(selection: AudioSelection | undefined, duration: number) {
  if (!selection || duration < MIN_SELECTION_SECONDS) return undefined;
  const start = Math.max(0, Math.min(selection.start, duration - MIN_SELECTION_SECONDS));
  const end = Math.max(start + MIN_SELECTION_SECONDS, Math.min(selection.end, duration));
  return { start, end };
}

export function resultDocument(current: AudioDocumentData, result: AudioProcessorResult): AudioDocumentData {
  if (!result.channels) throw new Error("Edited audio channels are missing.");
  return { ...current, channels: result.channels, length: result.length, duration: result.duration };
}

export function selectionAfterEdit(
  command: AudioEditCommand,
  selection: AudioSelection | undefined,
  clipboard: AudioClipboardData | undefined,
  duration: number,
  cursor: number,
) {
  if (["MUTE", "FADE_IN", "FADE_OUT", "GAIN", "NORMALIZE"].includes(command)) return clampSelection(selection, duration);
  if (command === "TRIM") return duration >= MIN_SELECTION_SECONDS ? { start: 0, end: duration } : undefined;
  if (command === "PASTE") return clampSelection({ start: cursor, end: cursor + (clipboard?.duration || 0) }, duration);
  const start = Math.min(selection?.start || 0, Math.max(0, duration - MIN_SELECTION_SECONDS));
  return clampSelection({ start, end: Math.min(duration, start + 1) }, duration);
}

export function editLabel(command: AudioEditCommand, t: TFunction<"features">) {
  const keys = {
    MUTE: "audio.edit.MUTE", CUT: "audio.edit.CUT", COPY: "audio.edit.COPY", PASTE: "audio.edit.PASTE", DELETE: "audio.edit.DELETE", PREVIEW: "audio.edit.PREVIEW",
    FADE_IN: "audio.edit.FADE_IN", FADE_OUT: "audio.edit.FADE_OUT", GAIN: "audio.edit.GAIN", NORMALIZE: "audio.edit.NORMALIZE", TRIM: "audio.edit.TRIM",
    APPLY_SPEED: "audio.edit.APPLY_SPEED", REMOVE_SILENCE: "audio.edit.REMOVE_SILENCE",
  } as const satisfies Record<AudioEditCommand, string>;
  return t(keys[command]);
}

export function isSupportedAudio(file: File) {
  return file.type.startsWith("audio/") || /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(file.name);
}

export interface WebAudioMediaElement extends HTMLMediaElement {
  buffer?: AudioBuffer | null;
  audioContext?: AudioContext;
}

export function getWebAudioMedia(wavesurfer: WaveSurfer) {
  return (wavesurfer.getMediaElement() as unknown as WebAudioMediaElement | null | undefined) || undefined;
}

export async function decodeAudioBlob(blob: Blob): Promise<AudioDocumentData> {
  const bytes = await blob.arrayBuffer();
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(bytes);
    return audioBufferToDocument(decoded, "microphone-recording.webm");
  } finally {
    await context.close().catch(() => undefined);
  }
}

export function isEditableKeyboardTarget(target: EventTarget | null) {
  return target instanceof HTMLElement && Boolean(target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']"));
}

export function isExpectedMediaAbort(error: unknown) {
  return (error instanceof DOMException && error.name === "AbortError") || /(?:user aborted|request was aborted)/i.test(error instanceof Error ? error.message : String(error));
}

export function formatTimelineLabel(seconds: number) {
  if (seconds >= 3600) return formatAudioTime(seconds).slice(0, 8);
  const minutes = Math.floor(seconds / 60);
  const remaining = Math.floor(seconds % 60);
  return `${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;
}

export function toAudioError(error: unknown, t: TFunction<"features">) {
  const message = error instanceof Error ? error.message : String(error);
  if (/decodeAudioData|Unable to decode|EncodingError/i.test(message)) return t("audio.errors.decode");
  if (/memory|allocation|out of bounds|Array buffer/i.test(message)) return t("audio.errors.memory");
  return message || t("audio.errors.generic");
}

export function downloadAudio(buffer: ArrayBuffer, mimeType: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([buffer], { type: mimeType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
