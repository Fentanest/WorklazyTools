export interface AudioDocumentData {
  channels: Float32Array[];
  sampleRate: number;
  length: number;
  duration: number;
  sourceName: string;
  selection?: { start: number; end: number };
}

export interface AudioClipboardData {
  channels: Float32Array[];
  sampleRate: number;
  length: number;
  duration: number;
}

export interface AudioClipItem {
  id: string;
  name: string;
  channels: Float32Array[];
  sampleRate: number;
  length: number;
  duration: number;
}

export interface AudioSilenceRegion {
  start: number;
  end: number;
}

export type AudioEditCommand = "MUTE" | "CUT" | "COPY" | "PASTE" | "DELETE" | "PREVIEW" | "FADE_IN" | "FADE_OUT" | "GAIN" | "NORMALIZE" | "TRIM" | "APPLY_SPEED" | "REMOVE_SILENCE";
export type AudioExportFormat = "wav" | "mp3" | "m4a" | "flac";
export type AudioExportCommand = "EXPORT_WAV" | "EXPORT_MP3" | "EXPORT_M4A" | "EXPORT_FLAC";
export type AudioVoiceEffectCommand = "PREVIEW_VOICE_EFFECT" | "APPLY_VOICE_EFFECT";
export type AudioVoiceEffectMode = "pitch" | "robot";

export interface AudioVoiceEffectSettings {
  mode: AudioVoiceEffectMode;
  semitones: number;
}

export interface AudioProcessorRequest {
  language?: "ko" | "en";
  command: AudioEditCommand | AudioExportCommand | AudioVoiceEffectCommand;
  document: Pick<AudioDocumentData, "channels" | "sampleRate" | "length">;
  start?: number;
  end?: number;
  cursor?: number;
  clipboard?: AudioClipboardData;
  fileName?: string;
  bitrate?: 128 | 192 | 256 | 320;
  voiceEffect?: AudioVoiceEffectSettings;
  gain?: number;
  exportSelection?: boolean;
  stripMetadata?: boolean;
  speed?: number;
  silenceRegions?: AudioSilenceRegion[];
  crossfadeSamples?: number;
}

export interface AudioProcessorResult {
  channels?: Float32Array[];
  clipboard?: AudioClipboardData;
  length: number;
  duration: number;
  previewBlob?: Blob;
  output?: {
    buffer: ArrayBuffer;
    fileName: string;
    mimeType: string;
  };
}

export type AudioProcessorProgress = (progress: number, message: string) => void;
