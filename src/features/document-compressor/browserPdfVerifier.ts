import { openOwnedPdfDocument } from "../pdf-editor/pdfPreview.ts";
import type { AppLanguage } from "../../i18n/languages.ts";
import type { PdfTextExtract, PdfTextVerifier } from "./types.ts";

export function createOwnedPdfTextVerifier(language: AppLanguage, signal?: AbortSignal): PdfTextVerifier {
  return {
    async extract(bytes: Uint8Array): Promise<PdfTextExtract> {
      const owned = await openOwnedPdfDocument(bytes, language, signal);
      try {
        const pageCount = owned.document.numPages;
        const pageItemCounts: number[] = [];
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
          const page = await owned.document.getPage(pageNumber);
          try {
            const content = await page.getTextContent();
            let count = 0;
            for (const item of content.items) {
              const text = (item as { str?: unknown }).str;
              if (typeof text === "string" && text.trim().length > 0) count += 1;
            }
            pageItemCounts.push(count);
          } finally {
            page.cleanup();
          }
        }
        return { pageCount, pageItemCounts };
      } finally {
        await owned.loadingTask.destroy().catch(() => undefined);
      }
    },
  };
}
