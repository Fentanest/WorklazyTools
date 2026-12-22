import QRCode from "qrcode";

import type { QrCardContent, QrCardPreset, QrSingleDesign } from "./qrSingle.ts";

export const QR_CARD_WIDTH = 1200;
export const QR_CARD_HEIGHT = 1600;

export async function paintQrCanvas(canvas: HTMLCanvasElement, payload: string, design: QrSingleDesign, logoImage?: HTMLImageElement) {
  await QRCode.toCanvas(canvas, payload, {
    width: design.size,
    margin: design.margin,
    errorCorrectionLevel: design.errorCorrection,
    color: { dark: design.dark, light: design.transparent ? "#00000000" : design.light },
  });
  if (!logoImage) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  drawLogo(context, logoImage, design.size, design.transparent ? "#ffffff" : design.light);
}

function drawLogo(context: CanvasRenderingContext2D, image: HTMLImageElement, size: number, backdrop: string) {
  const box = Math.floor(size * 0.22);
  const start = Math.floor((size - box) / 2);
  const padding = Math.max(4, Math.round(size * 0.0125));
  const radius = Math.max(4, Math.round(size * 0.025));
  context.save();
  context.fillStyle = backdrop;
  context.beginPath();
  context.roundRect(start - padding, start - padding, box + padding * 2, box + padding * 2, radius);
  context.fill();
  const imageWidth = image.naturalWidth || image.width;
  const imageHeight = image.naturalHeight || image.height;
  const sourceSide = Math.min(imageWidth, imageHeight);
  if (sourceSide > 0) {
    const sourceX = (imageWidth - sourceSide) / 2;
    const sourceY = (imageHeight - sourceSide) / 2;
    context.beginPath();
    context.roundRect(start, start, box, box, Math.max(2, Math.round(radius * 0.6)));
    context.clip();
    context.drawImage(image, sourceX, sourceY, sourceSide, sourceSide, start, start, box, box);
  }
  context.restore();
}

export function createQrCanvas(payload: string, design: QrSingleDesign, logoImage?: HTMLImageElement) {
  const canvas = document.createElement("canvas");
  return paintQrCanvas(canvas, payload, design, logoImage).then(() => canvas);
}

export function renderQrCardCanvas(content: QrCardContent, preset: QrCardPreset, qrCanvas: HTMLCanvasElement) {
  const canvas = document.createElement("canvas");
  canvas.width = QR_CARD_WIDTH;
  canvas.height = QR_CARD_HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("CARD_CANVAS");
  const dark = preset === "dark";
  const colors = dark
    ? { background: "#111118", accent: "#60a5fa", title: "#ffffff", subtitle: "#e5e7eb", footer: "#a1a1aa", panel: "#ffffff", panelBorder: "#334155" }
    : { background: "#ffffff", accent: "#2563eb", title: "#111118", subtitle: "#374151", footer: "#6b7280", panel: "#ffffff", panelBorder: "#dbeafe" };
  context.fillStyle = colors.background;
  context.fillRect(0, 0, QR_CARD_WIDTH, QR_CARD_HEIGHT);
  context.fillStyle = colors.accent;
  context.fillRect(0, 0, QR_CARD_WIDTH, 18);

  const panelSize = 840;
  const panelX = (QR_CARD_WIDTH - panelSize) / 2;
  const panelY = 520;
  context.save();
  context.fillStyle = colors.panel;
  context.beginPath();
  context.roundRect(panelX, panelY, panelSize, panelSize, 48);
  context.fill();
  context.strokeStyle = colors.panelBorder;
  context.lineWidth = 4;
  context.stroke();
  context.restore();

  const qrSize = 760;
  context.imageSmoothingEnabled = false;
  context.drawImage(qrCanvas, (QR_CARD_WIDTH - qrSize) / 2, panelY + (panelSize - qrSize) / 2, qrSize, qrSize);
  context.imageSmoothingEnabled = true;

  const fontFamily = '"Pretendard", "Noto Sans KR", system-ui, sans-serif';
  context.textAlign = "center";
  context.textBaseline = "top";
  context.fillStyle = colors.title;
  context.font = `700 88px ${fontFamily}`;
  let titleEnd = drawWrappedText(context, content.title, QR_CARD_WIDTH / 2, 120, 1000, 104, 2);
  context.fillStyle = colors.subtitle;
  context.font = `600 48px ${fontFamily}`;
  titleEnd = drawWrappedText(context, content.subtitle, QR_CARD_WIDTH / 2, Math.max(300, titleEnd + 16), 1000, 64, 2);
  void titleEnd;
  context.fillStyle = colors.footer;
  context.font = `500 40px ${fontFamily}`;
  drawWrappedText(context, content.footer, QR_CARD_WIDTH / 2, 1400, 1000, 54, 2);
  return canvas;
}

function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number) {
  const paragraphs = text.replace(/\r\n?/gu, "\n").split("\n");
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    if (!paragraph.trim()) {
      if (lines.length && lines.at(-1) !== "") lines.push("");
      continue;
    }
    let line = "";
    for (const character of paragraph) {
      if (line && context.measureText(line + character).width > maxWidth) {
        lines.push(line);
        line = character;
      } else {
        line += character;
      }
    }
    if (line) lines.push(line);
  }
  if (lines.length <= maxLines) return lines;
  const trimmed = lines.slice(0, maxLines);
  const last = trimmed[maxLines - 1];
  let shortened = last;
  while (shortened && context.measureText(`${shortened}…`).width > maxWidth) shortened = shortened.slice(0, -1);
  trimmed[maxLines - 1] = `${shortened}…`;
  return trimmed;
}

function drawWrappedText(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number,
) {
  const normalized = text.replace(/\s+/gu, " ").trim();
  if (!normalized) return y;
  const lines = wrapText(context, normalized, maxWidth, maxLines);
  let currentY = y;
  for (const line of lines) {
    context.fillText(line, x, currentY);
    currentY += lineHeight;
  }
  return currentY;
}
