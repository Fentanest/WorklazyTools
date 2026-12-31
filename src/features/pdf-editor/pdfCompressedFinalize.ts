import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";

import { copyOrFitPage } from "./pdfA4Fit.ts";
import { createOutlineEntriesForPlans, createPdfOutlines } from "./pdfOutlines.ts";
import type { PdfBinderA4Options, PdfOutlinesOptions, PdfPagePlan } from "./types.ts";

export interface PdfCompressedFinalizeOptions {
  watermarkImage?: ArrayBuffer;
  pageNumbers?: boolean;
  outlines?: PdfOutlinesOptions;
  a4Fit?: PdfBinderA4Options;
}

export async function decorateBinderPdf(
  document: PDFDocument,
  options?: Pick<PdfCompressedFinalizeOptions, "watermarkImage" | "pageNumbers">,
): Promise<void> {
  if (!options?.pageNumbers && !options?.watermarkImage) return;
  const font = options.pageNumbers ? await document.embedFont(StandardFonts.Helvetica) : undefined;
  const watermark = options.watermarkImage ? await document.embedPng(options.watermarkImage) : undefined;
  const pages = document.getPages();
  pages.forEach((page, index) => {
    const { width, height } = page.getSize();
    if (watermark) {
      const targetWidth = Math.min(width * 0.72, watermark.width * 0.55);
      const targetHeight = targetWidth * watermark.height / watermark.width;
      page.drawImage(watermark, {
        x: (width - targetWidth) / 2,
        y: (height - targetHeight) / 2,
        width: targetWidth,
        height: targetHeight,
        rotate: degrees(-32),
        opacity: 0.2,
      });
    }
    if (font) {
      const label = `${index + 1} / ${pages.length}`;
      const size = 9;
      const textWidth = font.widthOfTextAtSize(label, size);
      page.drawText(label, { x: Math.max(12, (width - textWidth) / 2), y: 12, size, font, color: rgb(0.35, 0.35, 0.38), opacity: 0.9 });
    }
  });
}

export async function finalizeCompressedPdfDocument(
  source: PDFDocument,
  params: {
    pages: readonly PdfPagePlan[];
    sources: readonly { id: string; name: string }[];
    options?: PdfCompressedFinalizeOptions;
    onPage?: (pageIndex: number) => void;
  },
): Promise<PDFDocument> {
  const { pages, sources, options, onPage } = params;
  const output = await PDFDocument.create();
  for (let index = 0; index < pages.length; index += 1) {
    await copyOrFitPage(output, source, pages[index], options?.a4Fit);
    onPage?.(index);
  }
  if (options?.outlines?.enabled) {
    const pageRefs = output.getPages().map((page) => page.ref);
    const fallbackNames = Object.fromEntries(sources.map((item) => [item.id, item.name]));
    const entries = createOutlineEntriesForPlans(pages, pageRefs, {
      titles: options.outlines.titles,
      fallbackNames,
    });
    createPdfOutlines(output, entries, { openPane: options.outlines.pageMode ?? true });
  }
  await decorateBinderPdf(output, options);
  return output;
}

export async function finalizeCompressedPdfBytes(params: {
  buffer: ArrayBuffer | Uint8Array;
  pages: readonly PdfPagePlan[];
  sources: readonly { id: string; name: string }[];
  options?: PdfCompressedFinalizeOptions;
  onPage?: (pageIndex: number) => void;
}): Promise<Uint8Array> {
  const source = await PDFDocument.load(params.buffer, { ignoreEncryption: false, updateMetadata: false });
  const output = await finalizeCompressedPdfDocument(source, params);
  return output.save({ useObjectStreams: true });
}
