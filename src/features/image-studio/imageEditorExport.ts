import type { ImageOutputFormat } from "./types.ts";

export interface EditorDimensions {
  width: number;
  height: number;
}

export type EditorExportMode = "original" | "custom";

export const EDITOR_WORK_MAX_DIMENSION = 4096;
export const EDITOR_EXPORT_MAX_DIMENSION = 8192;

export function clampEditorDimension(value: number, max: number) {
  return Math.min(max, Math.max(1, Math.round(Number.isFinite(value) ? value : 1)));
}

export function normalizeEditorDimensions(dimensions: EditorDimensions, max: number): EditorDimensions {
  return {
    width: clampEditorDimension(dimensions.width, max),
    height: clampEditorDimension(dimensions.height, max),
  };
}

export function resizeLockedDimensions(value: number, axis: keyof EditorDimensions, source: EditorDimensions, max: number): EditorDimensions {
  const ratio = Math.max(Number.EPSILON, source.width / Math.max(1, source.height));
  if (axis === "width") {
    let width = clampEditorDimension(value, max);
    let height = Math.max(1, Math.round(width / ratio));
    if (height > max) {
      height = max;
      width = Math.max(1, Math.min(max, Math.round(height * ratio)));
    }
    return { width, height };
  }
  let height = clampEditorDimension(value, max);
  let width = Math.max(1, Math.round(height * ratio));
  if (width > max) {
    width = max;
    height = Math.max(1, Math.min(max, Math.round(width / ratio)));
  }
  return { width, height };
}

export function getOriginalQualityExportPlan(dimensions: EditorDimensions, multiplier: number, max: number) {
  const requestedMultiplier = Math.max(Number.EPSILON, Number.isFinite(multiplier) ? multiplier : 1);
  const effectiveMultiplier = Math.min(requestedMultiplier, max / dimensions.width, max / dimensions.height);
  return {
    multiplier: effectiveMultiplier,
    reduced: effectiveMultiplier < requestedMultiplier - 1e-9,
    dimensions: {
      width: Math.max(1, Math.min(max, Math.round(dimensions.width * effectiveMultiplier))),
      height: Math.max(1, Math.min(max, Math.round(dimensions.height * effectiveMultiplier))),
    },
  };
}

export function renderEditorExportSize(source: HTMLCanvasElement, dimensions: EditorDimensions, ratioLocked: boolean, whiteBackground: boolean) {
  const destination = document.createElement("canvas");
  destination.width = dimensions.width;
  destination.height = dimensions.height;
  const context = destination.getContext("2d");
  if (!context) throw new Error("Canvas context unavailable");
  if (whiteBackground) {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, destination.width, destination.height);
  }
  if (ratioLocked) {
    const scale = Math.min(destination.width / source.width, destination.height / source.height);
    const width = source.width * scale;
    const height = source.height * scale;
    context.drawImage(source, (destination.width - width) / 2, (destination.height - height) / 2, width, height);
  } else {
    context.drawImage(source, 0, 0, destination.width, destination.height);
  }
  return destination;
}

export function encodeEditorExportCanvas(source: HTMLCanvasElement, format: ImageOutputFormat) {
  if (format !== "jpeg") {
    const encoded = source.toDataURL(`image/${format}`, 0.92);
    if (!encoded.startsWith(`data:image/${format};`)) throw new Error('export-format-unsupported');
    return encoded;
  }
  const flattened = document.createElement("canvas");
  flattened.width = source.width;
  flattened.height = source.height;
  const context = flattened.getContext("2d");
  if (!context) throw new Error("Canvas context unavailable");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, flattened.width, flattened.height);
  context.drawImage(source, 0, 0);
  const dataUrl = flattened.toDataURL("image/jpeg", 0.92);
  flattened.width = 1;
  flattened.height = 1;
  return dataUrl;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("The browser could not encode the image canvas.")), type));
}

export function stripExtension(name: string) { return name.replace(/\.[^.]+$/, ""); }
