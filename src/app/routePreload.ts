import type { ReceiverId } from "./fileAccepts";

// Same import targets as App.tsx, including the PDF page's nested lazy panel.
// Do not cache rejected promises: a retry must invoke import() again.
export async function preloadReceiver(receiverId: ReceiverId): Promise<void> {
  switch (receiverId) {
    case "excel-cleaner": await import("../features/excel-cleaner/ExcelCleanerPage"); break;
    case "excel-merger": await import("../features/excel-merger/ExcelMergerPage"); break;
    case "excel-lookup": await import("../features/excel-lookup/ExcelLookupPage"); break;
    case "document-generator": await import("../features/document-generator/DocumentGeneratorPage"); break;
    case "image-privacy": await import("../features/image-privacy/ImagePrivacyPage"); break;
    case "pdf-organize": await import("../features/pdf-editor/PdfEditorPage"); break;
    case "pdf-finish": await Promise.all([import("../features/pdf-editor/PdfEditorPage"), import("../features/pdf-editor/PdfFinishPanel")]); break;
    case "image-to-pdf":
    case "pdf-to-image":
    case "pdf-to-document": await import("../features/pdf-converter/PdfConverterPage"); break;
    case "image-edit":
    case "image-batch": await import("../features/image-studio/ImageStudioPage"); break;
    case "text-tools":
    case "text-tools-text":
    case "text-merger": await import("../features/text-tools/TextToolsPage"); break;
    case "text-compare":
    case "text-compare-text": await import("../features/text-compare/TextComparePage"); break;
    case "text-formatter": await import("../features/text-formatter/TextFormatterPage"); break;
    case "data-converter": await import("../features/data-converter/DataConverterPage"); break;
    case "audio-studio": await import("../features/audio-studio/AudioStudioPage"); break;
    case "folder-compare": await import("../features/folder-compare/FolderComparePage"); break;
    case "pre-send-check": await import("../features/pre-send-check/PreSendCheckPage"); break;
    case "document-markdown": await import("../features/document-markdown/DocumentMarkdownPage"); break;
    case "table-extractor": await import("../features/table-extractor/TableExtractorPage"); break;
    case "document-compressor": await import("../features/document-compressor/DocumentCompressorPage"); break;
  }
}
