import { openOwnedPdfDocument } from "../pdf-editor/pdfPreview.ts";
import type { AppLanguage } from "../../i18n/languages.ts";
import { DocumentCompressorError, type PdfPageRenderer, type PdfRenderedPage } from "./types.ts";

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new DocumentCompressorError("processing-failed", "A rendered PDF page could not be encoded."));
        return;
      }
      try {
        resolve(new Uint8Array(await blob.arrayBuffer()));
      } catch (error) {
        reject(error);
      }
    }, "image/jpeg", quality);
  });
}

export function createOwnedPdfPageRenderer(language: AppLanguage, signal?: AbortSignal): PdfPageRenderer {
  return {
    async renderPages(bytes: Uint8Array, options): Promise<PdfRenderedPage[]> {
      const owned = await openOwnedPdfDocument(bytes, language, signal);
      try {
        const pageCount = owned.document.numPages;
        const pages: PdfRenderedPage[] = [];
        const scale = options.dpi / 72;
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
          if (options.signal?.aborted) throw new DOMException("Compression cancelled", "AbortError");
          const page = await owned.document.getPage(pageNumber);
          try {
            const baseViewport = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            const width = Math.max(1, Math.round(viewport.width));
            const height = Math.max(1, Math.round(viewport.height));
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d", { alpha: false });
            if (!context) throw new DocumentCompressorError("processing-failed", "A page canvas could not be created.");
            context.fillStyle = "#ffffff";
            context.fillRect(0, 0, width, height);
            await page.render({ canvas, canvasContext: context, viewport, background: "#ffffff" }).promise;
            const jpegBytes = await canvasToJpeg(canvas, options.quality);
            canvas.width = 1;
            canvas.height = 1;
            pages.push({
              jpegBytes,
              width,
              height,
              pageWidth: baseViewport.width,
              pageHeight: baseViewport.height,
            });
          } finally {
            page.cleanup();
          }
          options.onPage?.(pageNumber, pageCount);
        }
        return pages;
      } finally {
        await owned.loadingTask.destroy().catch(() => undefined);
      }
    },
  };
}
