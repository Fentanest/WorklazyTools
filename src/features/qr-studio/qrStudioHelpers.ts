import { verifyQrImageData } from "./qrSingle.ts";

export const CHECKERBOARD_STYLE = {
  backgroundColor: "#ffffff",
  backgroundImage: "linear-gradient(45deg, #e5e7eb 25%, transparent 25%), linear-gradient(-45deg, #e5e7eb 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e5e7eb 75%), linear-gradient(-45deg, transparent 75%, #e5e7eb 75%)",
  backgroundSize: "20px 20px",
  backgroundPosition: "0 0, 0 10px, 10px -10px, -10px 0",
};

export function safeHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

export function cameraErrorMessage(reason: unknown, messages: { start: string; permission: string; notFound: string; busy: string }) {
  if (!(reason instanceof DOMException)) return reason instanceof Error ? reason.message : messages.start;
  if (reason.name === "NotAllowedError" || reason.name === "SecurityError") return messages.permission;
  if (reason.name === "NotFoundError" || reason.name === "OverconstrainedError") return messages.notFound;
  if (reason.name === "NotReadableError" || reason.name === "AbortError") return messages.busy;
  return reason.message || messages.start;
}

export function dataUrlToBlob(dataUrl: string) {
  const [header, encoded] = dataUrl.split(",");
  const mimeType = header.match(/^data:([^;]+)/)?.[1] || "application/octet-stream";
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mimeType });
}

export function nextQrTypeIndex(key: string, index: number, total: number): number | undefined {
  if (key === "ArrowRight") return (index + 1) % total;
  if (key === "ArrowLeft") return (index - 1 + total) % total;
  if (key === "Home") return 0;
  if (key === "End") return total - 1;
  return undefined;
}

export function computeScanCaptureDimensions(videoWidth: number, videoHeight: number, maxDimension = 1280) {
  const scale = Math.min(1, maxDimension / Math.max(videoWidth, videoHeight));
  return {
    width: Math.max(1, Math.round(videoWidth * scale)),
    height: Math.max(1, Math.round(videoHeight * scale)),
  };
}

export function verifyCanvasQr(source: HTMLCanvasElement, payload: string) {
  const width = source.width;
  const height = source.height;
  if (!width || !height) return { decoded: "", matches: false };
  const scale = Math.min(1, 512 / Math.max(width, height));
  const scanWidth = Math.max(1, Math.round(width * scale));
  const scanHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = scanWidth;
  canvas.height = scanHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return { decoded: "", matches: false };
  context.clearRect(0, 0, scanWidth, scanHeight);
  context.drawImage(source, 0, 0, scanWidth, scanHeight);
  return verifyQrImageData(context.getImageData(0, 0, scanWidth, scanHeight), payload);
}

export function clearCanvas(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  canvas.width = 1;
  canvas.height = 1;
  canvas.getContext("2d")?.clearRect(0, 0, 1, 1);
}

function loadImage(url: string, errorMessage: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(errorMessage));
    image.src = url;
  });
}

export async function loadLogo(file: File, errorMessage: string) {
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url, errorMessage);
    return { image, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("LOGO"));
    reader.readAsDataURL(file);
  });
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number, errorMessage: string) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error(errorMessage));
  }, type, quality));
}
