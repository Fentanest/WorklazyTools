import type { PDFFont, PDFPage } from "pdf-lib";

import { createPdfDocument, embedCustomPdfFont, rgb } from "../../utils/pdfFontEmbed.ts";
import type { QrCardContent, QrCardPreset } from "./qrSingle.ts";

export type { QrCardContent, QrCardPreset } from "./qrSingle.ts";

export class QrSingleCardFontError extends Error {
  constructor(cause: unknown) {
    super("QR_SINGLE_CARD_FONT_INIT", { cause });
    this.name = "QrSingleCardFontError";
  }
}

export interface QrCardPdfInput {
  content: QrCardContent;
  preset: QrCardPreset;
  qrPng: Uint8Array;
  fontBytes: ArrayBuffer;
}

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;

export async function createQrSingleCardPdf(input: QrCardPdfInput) {
  const document = await createPdfDocument();
  let font: PDFFont;
  try {
    font = await embedCustomPdfFont(document, input.fontBytes);
  } catch (error) {
    throw new QrSingleCardFontError(error);
  }
  const page = document.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const dark = input.preset === "dark";
  const palette = dark
    ? { background: rgb(0.067, 0.067, 0.094), accent: rgb(0.376, 0.647, 0.98), title: rgb(1, 1, 1), subtitle: rgb(0.9, 0.91, 0.92), footer: rgb(0.63, 0.64, 0.67), panel: rgb(1, 1, 1), border: rgb(0.2, 0.25, 0.33) }
    : { background: rgb(1, 1, 1), accent: rgb(0.145, 0.388, 0.922), title: rgb(0.067, 0.067, 0.094), subtitle: rgb(0.216, 0.255, 0.318), footer: rgb(0.42, 0.447, 0.502), panel: rgb(1, 1, 1), border: rgb(0.859, 0.918, 0.996) };

  page.drawRectangle({ x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, color: palette.background });
  page.drawRectangle({ x: 0, y: PAGE_HEIGHT - 18, width: PAGE_WIDTH, height: 18, color: palette.accent });

  const panelSize = 368;
  const panelX = (PAGE_WIDTH - panelSize) / 2;
  const panelY = 274;
  page.drawRectangle({
    x: panelX,
    y: panelY,
    width: panelSize,
    height: panelSize,
    color: palette.panel,
    borderColor: palette.border,
    borderWidth: 1.5,
  });
  const image = await document.embedPng(input.qrPng);
  const qrSize = 336;
  const qrX = (PAGE_WIDTH - qrSize) / 2;
  const qrY = panelY + (panelSize - qrSize) / 2;
  page.drawImage(image, { x: qrX, y: qrY, width: qrSize, height: qrSize });

  const titleLines = wrapPdfLines(input.content.title.replace(/\s+/gu, " ").trim(), font, 30, PAGE_WIDTH - 96, 2);
  let cursorY = PAGE_HEIGHT - 78;
  for (const line of titleLines) {
    drawCentered(page, font, line, 30, cursorY, palette.title);
    cursorY -= 38;
  }
  const subtitleLines = wrapPdfLines(input.content.subtitle.replace(/\s+/gu, " ").trim(), font, 15, PAGE_WIDTH - 110, 2);
  cursorY -= 6;
  for (const line of subtitleLines) {
    drawCentered(page, font, line, 15, cursorY, palette.subtitle);
    cursorY -= 22;
  }
  const footerLines = wrapPdfLines(input.content.footer.replace(/\s+/gu, " ").trim(), font, 13, PAGE_WIDTH - 120, 2);
  let footerY = 214;
  for (const line of footerLines) {
    drawCentered(page, font, line, 13, footerY, palette.footer);
    footerY -= 19;
  }
  const bytes = await document.save();
  return new Blob([bytes], { type: "application/pdf" });
}

function drawCentered(page: PDFPage, font: PDFFont, text: string, size: number, y: number, color: ReturnType<typeof rgb>) {
  if (!text) return;
  if (font.widthOfTextAtSize(text, size) > PAGE_WIDTH - 96 && size > 10) {
    // fitLine aggressively on overly long single words
    const fitted = fitLine(text, font, size, PAGE_WIDTH - 96);
    page.drawText(fitted, { x: (PAGE_WIDTH - font.widthOfTextAtSize(fitted, size)) / 2, y, size, font, color });
    return;
  }
  page.drawText(text, { x: (PAGE_WIDTH - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color });
}

function fitLine(value: string, font: PDFFont, size: number, maxWidth: number) {
  if (!value || font.widthOfTextAtSize(value, size) <= maxWidth) return value;
  const suffix = "…";
  let result = "";
  for (const character of value) {
    if (font.widthOfTextAtSize(result + character + suffix, size) > maxWidth) break;
    result += character;
  }
  return `${result}${suffix}`;
}

function wrapPdfLines(value: string, font: PDFFont, size: number, maxWidth: number, limit: number) {
  if (!value) return [];
  const characters = [...value];
  const lines: string[] = [];
  while (characters.length && lines.length < limit) {
    let line = "";
    while (characters.length && font.widthOfTextAtSize(line + characters[0], size) <= maxWidth) line += characters.shift();
    if (!line && characters.length) line = characters.shift() ?? "";
    if (lines.length === limit - 1 && characters.length) line = fitLine(`${line}${characters.join("")}`, font, size, maxWidth);
    lines.push(line);
  }
  return lines;
}
