import { isComparisonPathPublished } from "../src/app/publicServiceConfig.mjs";
import { resolveRouteLastModifiedMap } from "./route-last-modified.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import faqExpectations from "./static-faq-expectations.json" with { type: "json" };
import {
  assertStaticChangelogHtml,
  assertStaticFaqHtml,
  assertStaticPolicySectionsHtml,
  assertStaticPrivacyRecipesHtml,
  assertStaticPrivacySectionsHtml,
} from "./static/html-assertions.mjs";
import { loadAndValidateRuntimeContracts, validatePinnedAssets } from "./static/validate-assets.mjs";
import { createPageValidators } from "./static/validate-pages.mjs";

export {
  assertStaticChangelogHtml,
  assertStaticFaqHtml,
  assertStaticPolicySectionsHtml,
  assertStaticPrivacyRecipesHtml,
  assertStaticPrivacySectionsHtml,
};

const ADSENSE_SCRIPT_URL = "pagead2.googlesyndication.com/pagead/js/adsbygoogle.js";

const CANONICAL_PRESETS = {
  "tools/pdf-editor": ["merge", "split", "delete", "rotate", "finish", "page-numbers", "header-footer", "watermark", "stamp"],
  "tools/pdf-converter": ["image-to-pdf", "pdf-to-image", "document-to-pdf", "pdf-to-document", "pdf-to-document/ocr"],
  "tools/image-studio": ["resize", "mosaic", "watermark"],
  "tools/audio-studio": ["trim"],
  "tools/qr-studio": ["bulk"],
};
const canonicalParents = new Map(Object.entries(CANONICAL_PRESETS).flatMap(([parent, children]) => children.map((child) => [`${parent}/${child}`, parent])));
for (const alias of ["convert", "ocr", "image-to-pdf", "pdf-to-image"]) {
  canonicalParents.set(`tools/pdf-editor/${alias}`, "tools/pdf-converter");
}

async function main() {
const { VIDEO_STUDIO_PUBLIC, COMPARISON_PORT_PUBLIC, COMPARISON_TOOL_IDS, pyodideVersion, rhwpCoreVersion, rhwpEditorVersion, stickerManifest } = await loadAndValidateRuntimeContracts();

const routes = ["tools/product-banner", "tools/market-calendar",
  "", "tools", "tools/foliotrace", "tools/excel-merger", "tools/excel-compare", "tools/excel-cleaner", "tools/excel-lookup", "tools/table-extractor", "tools/document-generator", "tools/document-compare", "tools/pre-send-check", "tools/document-compressor", "tools/pdf-compare",
  "tools/document-markdown",
  "tools/pdf-converter", "tools/pdf-converter/image-to-pdf", "tools/pdf-converter/pdf-to-image", "tools/pdf-converter/document-to-pdf", "tools/pdf-converter/pdf-to-document", "tools/pdf-converter/pdf-to-document/ocr",
  "tools/pdf-editor", "tools/pdf-editor/image-to-pdf",
  "tools/pdf-editor/pdf-to-image", "tools/pdf-editor/convert",
  "tools/pdf-editor/finish", "tools/pdf-editor/page-numbers", "tools/pdf-editor/header-footer", "tools/pdf-editor/watermark", "tools/pdf-editor/stamp",
  "tools/hwp-editor", "tools/office-editor", ...(VIDEO_STUDIO_PUBLIC ? ["tools/video-studio", "tools/video-studio/trim", "tools/video-studio/merge", "tools/video-studio/extract-audio"] : []), "tools/audio-studio", "tools/audio-studio/trim", "tools/image-studio", "tools/photo-editor",
  "tools/image-studio/resize", "tools/image-studio/mosaic", "tools/image-studio/watermark",
  "tools/pdf-editor/merge", "tools/pdf-editor/split", "tools/pdf-editor/delete", "tools/pdf-editor/rotate", "tools/pdf-editor/ocr",
  "tools/image-compare", "tools/folder-compare", "tools/text-compare", "tools/text-tools", "tools/text-formatter", "tools/work-calculator",
  "tools/document-redactor", "tools/timezone-calculator", "tools/tenure-calculator", "tools/payroll-calculator", "tools/image-privacy",
  "tools/security-tools", "tools/qr-studio", "tools/qr-studio/bulk", "tools/data-converter",
  "about", "changelog", "privacy", "terms", "contact", "licenses",
].filter(route=>isComparisonPathPublished(route));

const routeLastModified = resolveRouteLastModifiedMap(".");
const changelogPageCopy = {};
const changelogEntries = {};
for (const language of ["ko", "en"]) {
  changelogPageCopy[language] = JSON.parse(await fs.readFile(`src/locales/${language}/pages.json`, "utf8")).changelog;
  changelogEntries[language] = JSON.parse(await fs.readFile(`src/content/changelog.${language}.json`, "utf8")).entries;
}

// Presets publish their parent's date; only self-canonical paths have entries.
function expectedRouteDate(language, route) {
  const canonical = canonicalParents.get(route) ?? route;
  const pathname = canonical ? `/${canonical}` : "/";
  const entry = routeLastModified.get(`${language}:${pathname}`);
  if (!entry) throw new Error(`No commit-time update date recorded for ${language}${pathname}.`);
  return entry;
}
const socialSlugByRoute = {
  "tools/market-calendar": "market-calendar",
  "tools/image-compare": "image-compare",
  "tools/folder-compare": "folder-compare",
  "tools/text-compare": "text-compare",
  "tools/document-markdown": "document-markdown",
  "tools/pdf-converter/document-to-pdf": "document-to-pdf", "tools/pdf-converter/pdf-to-document": "pdf-to-document", "tools/pdf-converter/pdf-to-document/ocr": "pdf-editor-ocr",
  "tools/pdf-converter": "pdf-converter", "tools/pdf-converter/image-to-pdf": "image-to-pdf", "tools/pdf-converter/pdf-to-image": "pdf-to-image",
  "tools/product-banner": "product-banner",
  "tools/foliotrace": "foliotrace", "tools/excel-merger": "excel-merger", "tools/excel-compare": "excel-compare", "tools/excel-cleaner": "excel-cleaner", "tools/excel-lookup": "excel-lookup", "tools/table-extractor": "table-extractor", "tools/document-generator": "document-generator", "tools/document-compare": "document-compare", "tools/pre-send-check": "pre-send-check", "tools/document-compressor": "document-compressor", "tools/pdf-compare": "pdf-compare", "tools/pdf-editor": "pdf-tools",
  "tools/pdf-editor/image-to-pdf": "image-to-pdf", "tools/pdf-editor/pdf-to-image": "pdf-to-image", "tools/pdf-editor/convert": "pdf-convert",
  "tools/pdf-editor/finish": "pdf-finish", "tools/pdf-editor/page-numbers": "pdf-page-numbers", "tools/pdf-editor/header-footer": "pdf-header-footer", "tools/pdf-editor/watermark": "pdf-watermark", "tools/pdf-editor/stamp": "pdf-stamp",
  "tools/hwp-editor": "hwp-editor", "tools/office-editor": "office-editor", "tools/photo-editor": "photo-editor", "tools/video-studio": "video-studio",
  "tools/video-studio/trim": "video-studio-trim", "tools/video-studio/merge": "video-studio-merge", "tools/video-studio/extract-audio": "video-studio-extract-audio",
  "tools/audio-studio": "audio-studio", "tools/audio-studio/trim": "audio-studio-trim", "tools/image-studio": "image-studio",
  "tools/image-studio/resize": "image-studio-resize", "tools/image-studio/mosaic": "image-studio-mosaic", "tools/image-studio/watermark": "image-studio-watermark",
  "tools/pdf-editor/merge": "pdf-editor-merge", "tools/pdf-editor/split": "pdf-editor-split", "tools/pdf-editor/delete": "pdf-editor-delete", "tools/pdf-editor/rotate": "pdf-editor-rotate", "tools/pdf-editor/ocr": "pdf-editor-ocr", "tools/text-tools": "text-tools",
  "tools/text-formatter": "code-formatter", "tools/work-calculator": "workday-calculator", "tools/timezone-calculator": "world-time-planner",
  "tools/document-redactor": "document-redactor",
  "tools/tenure-calculator": "tenure-calculator",
  "tools/payroll-calculator": "payroll-calculator", "tools/image-privacy": "photo-metadata-remover", "tools/security-tools": "password-generator",
  "tools/qr-studio": "qr-studio", "tools/qr-studio/bulk": "qr-bulk", "tools/data-converter": "table-data-converter",
};

const validators = createPageValidators({
  routes,
  canonicalParents,
  expectedRouteDate,
  socialSlugByRoute,
  changelogPageCopy,
  changelogEntries,
  faqExpectations,
  isComparisonPathPublished,
  VIDEO_STUDIO_PUBLIC,
  COMPARISON_PORT_PUBLIC,
  COMPARISON_TOOL_IDS,
  adsenseScriptUrl: ADSENSE_SCRIPT_URL,
});

await validators.validateLocalizedPages();
await validators.validateHubPages();
await validators.validateLandingPage();
await validators.validateIsolatedAppPages();

const [ads, appAds, robots, sitemap, notFound] = await Promise.all([
  fs.readFile("dist/ads.txt", "utf8"),
  fs.readFile("dist/app-ads.txt", "utf8"),
  fs.readFile("dist/robots.txt", "utf8"),
  fs.readFile("dist/sitemap.xml", "utf8"),
  fs.readFile("dist/404.html", "utf8"),
]);

await validators.validateRetiredRedirects();
await validators.validateSitemap(sitemap);
await validatePinnedAssets({
  stickerManifest,
  rhwpCoreVersion,
  rhwpEditorVersion,
  pyodideVersion,
  VIDEO_STUDIO_PUBLIC,
  COMPARISON_PORT_PUBLIC,
  ads,
  appAds,
  robots,
  sitemap,
  notFound,
});
await validators.validateRssFeeds(sitemap);
await validators.validatePolicyCopy();
await validators.validateStartupRecovery();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
