export type PdfToolMode = "organize" | "finish" | "image-to-pdf" | "pdf-to-image" | "convert";

export type PdfFinishTab = "page-numbers" | "header-footer" | "watermark" | "stamp";

export interface PdfFinishPreset {
  initialTab: PdfFinishTab;
}

export interface PdfSourceFile {
  id: string;
  file: File;
  pageCount: number;
}

export interface PdfPageItem {
  id: string;
  sourceId: string;
  sourceName: string;
  sourcePageIndex: number;
  rotation: 0 | 90 | 180 | 270;
}

export interface PdfWorkerInput {
  id: string;
  name: string;
  mimeType?: string;
  buffer: ArrayBuffer;
}

export interface PdfPagePlan {
  sourceId: string;
  pageIndex: number;
  rotation: number;
}

export interface PdfOutlinesOptions {
  enabled?: boolean;
  pageMode?: boolean;
  titles?: Record<string, string>;
}

export interface PdfBinderA4Options {
  enabled?: boolean;
  landscapeMode?: "keep-landscape" | "fit-portrait";
}

export interface PdfOutputOptions {
  watermarkText?: string;
  pageNumbers?: boolean;
  imagesAlreadyNormalized?: boolean;
  outlines?: PdfOutlinesOptions;
  a4Fit?: PdfBinderA4Options;
}

export interface ImagePdfLayoutOptions {
  pageSize: "image" | "a4" | "letter";
  orientation: "auto" | "portrait" | "landscape";
  margin: "none" | "narrow" | "normal";
  fitMode: "contain" | "cover";
}

export interface PdfTextCell {
  text: string;
  x: number;
}

export interface PdfTextLine {
  text: string;
  cells: PdfTextCell[];
}

export interface PdfExtractedImage {
  data: string;
  width: number;
  height: number;
}

export interface PdfTextPage {
  pageNumber: number;
  lines: PdfTextLine[];
  images?: PdfExtractedImage[];
}

export interface PdfTextDocument {
  sourceName: string;
  pages: PdfTextPage[];
  characterCount: number;
}

export interface PdfWorkerResult {
  buffer: ArrayBuffer;
  fileName: string;
  mimeType: string;
  warnings: string[];
}

export type WorkerProgress = (progress: number, message: string) => void;

import { createLocalId } from "../../lib/utils";
export { createLocalId };
