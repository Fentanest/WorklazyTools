import { VIDEO_STUDIO_PUBLIC, isComparisonToolPublished } from "../../src/app/publicServiceConfig.mjs";

export const VIDEO_DIRECT_PATHS = ["/tools/video-studio", "/tools/video-studio/trim", "/tools/video-studio/merge", "/tools/video-studio/extract-audio"];

export const TOOL_CATEGORY = {
  "market-calendar": "investment-research",
  "image-compare": "media",
  "folder-compare": "documents",
  "text-compare": "text-data",
  "document-markdown": "documents",
  "product-banner": "media",
  "foliotrace": "investment-research",
  "document-redactor": "security-share",
  "excel-merger": "spreadsheets",
  "excel-compare": "spreadsheets",
  "excel-cleaner": "spreadsheets",
  "excel-lookup": "spreadsheets",
  "table-extractor": "spreadsheets",
  "document-generator": "documents",
  "pdf-converter": "documents",
  "pdf-editor": "documents",
  "document-compare": "documents",
  "pre-send-check": "documents",
  "document-compressor": "documents",
  "pdf-compare": "documents",
  "hwp-editor": "documents",
  "office-editor": "documents",
  "video-studio": "media",
  "audio-studio": "media",
  "image-studio": "media",
  "photo-editor": "media",
  "text-tools": "text-data",
  "text-formatter": "text-data",
  "work-calculator": "work",
  "timezone-calculator": "work",
  "tenure-calculator": "work",
  "payroll-calculator": "work",
  "image-privacy": "security-share",
  "security-tools": "security-share",
  "qr-studio": "security-share",
  "data-converter": "spreadsheets",
};

export const HOME_TOOLS = [
  "office-editor",
  "hwp-editor",
  "pdf-editor",
  "document-compare",
  "excel-merger",
  "excel-lookup",
  "excel-compare",
  "table-extractor",
  "image-studio",
  "photo-editor",
  "foliotrace",
];
export const CATEGORY_ORDER = ["spreadsheets", "documents", "media", "text-data", "work", "security-share", "investment-research"];

export const toolRoutes = ["image-studio", "photo-editor", "product-banner",
  "foliotrace", "market-calendar",
  "text-compare", "image-compare", "folder-compare",
  "excel-merger", "excel-compare", "excel-cleaner", "excel-lookup", "table-extractor", "document-generator", "document-compare", "pre-send-check", "document-compressor", "pdf-compare", "pdf-editor", "pdf-converter", "document-markdown", "hwp-editor", "office-editor", ...(VIDEO_STUDIO_PUBLIC ? ["video-studio"] : []), "audio-studio",
  "text-tools", "text-formatter", "work-calculator", "timezone-calculator", "tenure-calculator", "payroll-calculator",
  "document-redactor", "image-privacy", "security-tools", "qr-studio", "qr-studio/bulk", "data-converter",
].filter(id=>isComparisonToolPublished(id));
export const pdfRoutes = ["pdf-converter/image-to-pdf", "pdf-converter/pdf-to-image", "pdf-converter/document-to-pdf", "pdf-converter/pdf-to-document", "pdf-converter/pdf-to-document/ocr", "pdf-editor/image-to-pdf", "pdf-editor/pdf-to-image", "pdf-editor/convert", "pdf-editor/finish", "pdf-editor/page-numbers", "pdf-editor/header-footer", "pdf-editor/watermark", "pdf-editor/stamp"];
export const pageRoutes = ["about", "changelog", "privacy", "terms", "contact", "licenses"];
export const videoChildRoutes = VIDEO_STUDIO_PUBLIC ? VIDEO_DIRECT_PATHS.slice(1).map(route => route.slice(1)) : [];
export const coreDirectRoutes = ["tools/pdf-editor/merge", "tools/pdf-editor/split", "tools/pdf-editor/delete", "tools/pdf-editor/rotate", "tools/pdf-editor/ocr", "tools/image-studio/resize", "tools/image-studio/mosaic", "tools/image-studio/watermark", "tools/audio-studio/trim"];
export const localizedRoutes = [...coreDirectRoutes, ...videoChildRoutes,"", "tools", ...toolRoutes.map((slug) => `tools/${slug}`), ...pdfRoutes.map((slug) => `tools/${slug}`), ...pageRoutes, "error"];
export const officeAppRoute = "tools/office-editor/app";
export const photoEditorAppRoute = "tools/photo-editor/app";
export const excelPreserveRoute = "tools/excel-merger/xls-preserve";
export const comparePageViewRoute = "tools/document-compare/page-view";
export const retiredCompareRoutes = ["tools/word-compare", "tools/hwp-compare"];
export const retiredTextMergerRoute = "tools/text-merger";
