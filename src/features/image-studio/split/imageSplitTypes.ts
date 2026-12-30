import type { D6Tier } from "../editor/d6Policy.ts";
import type { ImageOutputFormat, ImageWorkerInput } from "../types.ts";
import type { SplitRect } from "./autoDetectSlices.ts";

export interface SplitEncodeOptions {
  format: ImageOutputFormat;
  quality: number;
  stripMetadata: boolean;
  tier: D6Tier;
  baseName: string;
}

export interface SplitOutputFile {
  fileName: string;
  blob: Blob;
  mimeType: string;
  size: number;
}

export interface SplitWorkerResult {
  buffer: ArrayBuffer;
  fileName: string;
  mimeType: string;
  warnings: string[];
  images: SplitOutputFile[];
}

export type SplitWorkerRequest = {
  type: "split";
  source: ImageWorkerInput;
  sourceSize?: { width: number; height: number };
  slices: SplitRect[];
  options: SplitEncodeOptions;
  archiveName: string;
  language?: string;
};

export type SplitWorkerResponse =
  | { type: "progress"; progress: number; message: string }
  | { type: "result"; result: SplitWorkerResult }
  | { type: "error"; error: { code: string; message?: string } };
