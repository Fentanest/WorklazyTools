import { assertRedactorStatic } from "./redactor-static-contract.mjs";
import { resolveRouteLastModifiedMap } from "./route-last-modified.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import faqExpectations from "./static-faq-expectations.json" with { type: "json" };

function collectTypedNodes(value, type, result = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectTypedNodes(item, type, result));
  } else if (value && typeof value === "object") {
    if (value["@type"] === type || (Array.isArray(value["@type"]) && value["@type"].includes(type))) result.push(value);
    Object.values(value).forEach((item) => collectTypedNodes(item, type, result));
  }
  return result;
}

export function assertStaticFaqHtml(html, { filePath = "static output", expectedQuestion }) {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const faqPages = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      collectTypedNodes(JSON.parse(script.textContent || "null"), "FAQPage", faqPages);
    } catch {
      // Other static-output checks own malformed non-FAQ structured data.
    }
  }
  if (faqPages.length === 0) throw new Error(`${filePath}: FAQPage JSON-LD 없음`);

  const jsonQuestions = faqPages.flatMap((page) => Array.isArray(page.mainEntity) ? page.mainEntity : [])
    .filter((entity) => entity && entity["@type"] === "Question" && typeof entity.name === "string")
    .map((entity) => entity.name.trim());
  if (!jsonQuestions.includes(expectedQuestion)) {
    throw new Error(`${filePath}: 필수 질문 누락: ${expectedQuestion}`);
  }

  const bodyQuestions = [...document.querySelectorAll("main.seo-static-fallback > section > h3")]
    .map((heading) => heading.textContent?.trim() || "");
  const normalized = (questions) => [...new Set(questions)].sort();
  if (JSON.stringify(normalized(bodyQuestions)) !== JSON.stringify(normalized(jsonQuestions))) {
    throw new Error(`${filePath}: 본문 FAQ와 JSON-LD 불일치`);
  }
}

export function assertStaticPrivacyRecipesHtml(html, { title, description, filePath = "static privacy output" }) {
  if (typeof title !== "string" || !title.trim() || typeof description !== "string" || !description.trim()) {
    throw new Error(`${filePath}: missing Excel cleaner recipe policy copy`);
  }
  const document = new JSDOM(html).window.document;
  const headings = [...document.querySelectorAll("main.seo-static-fallback > h2")]
    .filter((heading) => heading.textContent === title);
  const heading = headings[0];
  const paragraph = heading?.nextElementSibling;
  if (headings.length !== 1 || heading.closest("[hidden]") || paragraph?.tagName !== "P"
    || paragraph.hasAttribute("hidden") || paragraph.textContent !== description) {
    throw new Error(`${filePath}: missing, duplicated or mismatched static Excel cleaner recipe policy`);
  }
}

export function assertStaticPrivacySectionsHtml(html, { sections, cleanerRecipes, filePath = "static privacy output" }) {
  if (!Array.isArray(sections) || !sections.length || sections.some((section) => typeof section?.title !== "string" || !section.title.trim())) {
    throw new Error(`${filePath}: missing privacy policy sections`);
  }
  assertStaticPrivacyRecipesHtml(html, { ...cleanerRecipes, filePath });
  const document = new JSDOM(html).window.document;
  const headings = [...document.querySelectorAll("main.seo-static-fallback > h2")];
  const expectedTitles = [...sections.map((section) => section.title), cleanerRecipes.title];
  if (JSON.stringify(headings.map((heading) => heading.textContent)) !== JSON.stringify(expectedTitles)
    || new Set(expectedTitles).size !== expectedTitles.length || headings.some((heading) => heading.closest("[hidden]"))) {
    throw new Error(`${filePath}: missing, duplicated, hidden or out-of-order static privacy sections`);
  }
  for (const [index, section] of sections.entries()) {
    const nodes = [];
    for (let node = headings[index].nextElementSibling; node && node !== headings[index + 1]; node = node.nextElementSibling) nodes.push(node);
    const paragraphs = nodes.filter((node) => node.tagName === "P").map((node) => node.textContent);
    const items = nodes.filter((node) => node.tagName === "UL").flatMap((node) => [...node.children].map((item) => item.textContent));
    if (JSON.stringify(paragraphs) !== JSON.stringify(section.paragraphs ?? [])
      || JSON.stringify(items) !== JSON.stringify(section.items ?? [])
      || nodes.some((node) => node.closest("[hidden]") || node.querySelector("[hidden]"))) {
      throw new Error(`${filePath}: missing, hidden or mismatched static privacy content: ${section.title}`);
    }
  }
}

export function assertStaticPolicySectionsHtml(html, { titles, filePath = "static policy output" }) {
  const { document } = new JSDOM(html).window;
  const headings = [...document.querySelectorAll("main.seo-static-fallback > h2")];
  const hidden = (node) => {
    for (let element = node; element; element = element.parentElement) {
      if (element.matches('[hidden], [aria-hidden="true"]') || element.style.display === "none" || element.style.visibility === "hidden") return true;
    }
    return false;
  };
  if (!titles.length || headings.length !== titles.length || headings.some((heading, index) => heading.textContent !== titles[index] || hidden(heading))) {
    throw new Error(`${filePath}: missing, hidden or out-of-order static policy headings`);
  }
  for (const heading of headings) {
    let hasParagraph = false;
    for (let node = heading.nextElementSibling; node && node.tagName !== "H2"; node = node.nextElementSibling) {
      if ([node, ...node.querySelectorAll("*")].some(hidden)) throw new Error(`${filePath}: hidden static policy content in ${heading.textContent}`);
      if (node.tagName === "P" && node.textContent.trim()) hasParagraph = true;
    }
    if (!hasParagraph) throw new Error(`${filePath}: missing static policy paragraph in ${heading.textContent}`);
  }
}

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

// Mirrors src/content/changelog.ts formatChangelogMonth. Kept here because this
// validator runs without the TypeScript strip flag.
function changelogMonthLabel(month, language) {
  const [year, index] = month.split("-").map(Number);
  return new Intl.DateTimeFormat(language === "ko" ? "ko-KR" : "en-US", {
    year: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, index - 1, 1)));
}

export function assertStaticChangelogHtml(html, { entries, pageCopy, language, filePath = "static changelog output" }) {
  const document = new JSDOM(html).window.document;
  const main = document.querySelector("main.seo-static-fallback");
  if (!main) throw new Error(`${filePath}: missing static changelog fallback`);
  if (main.querySelector("[hidden], [aria-hidden=\"true\"]")) throw new Error(`${filePath}: hidden static changelog content`);
  const months = [...new Set(entries.map((entry) => entry.date.slice(0, 7)))];
  const headings = [...main.children].filter((node) => node.tagName === "H2").map((node) => node.textContent);
  const expectedHeadings = months.map((month) => changelogMonthLabel(month, language));
  if (JSON.stringify(headings) !== JSON.stringify(expectedHeadings)) {
    throw new Error(`${filePath}: static changelog month headings do not match the changelog source`);
  }
  const items = [...main.querySelectorAll("li")].filter((item) => item.querySelector("time"));
  if (items.length !== entries.length) throw new Error(`${filePath}: static changelog lists ${items.length} of ${entries.length} entries`);
  for (const [index, entry] of entries.entries()) {
    const item = items[index];
    const time = item.querySelector("time");
    const text = item.textContent ?? "";
    if (time?.getAttribute("datetime") !== entry.date || !text.includes(entry.title) || !text.includes(pageCopy.categories[entry.category])) {
      throw new Error(`${filePath}: static changelog entry ${entry.date} ${entry.title} is missing or incomplete`);
    }
    if (entry.toolPath) {
      const href = `/${language}${entry.toolPath}/`;
      if (!item.querySelector(`a[href="${href}"]`)) throw new Error(`${filePath}: static changelog entry ${entry.title} lacks its tool link ${href}`);
    }
  }
}

async function main() {
const { VIDEO_STUDIO_PUBLIC, COMPARISON_PORT_PUBLIC, COMPARISON_TOOL_IDS, isComparisonPathPublished } = await import("../src/app/publicServiceConfig.mjs");

const comparisonPublication=JSON.parse(await fs.readFile('dist/comparison-publication.json','utf8'));
if(comparisonPublication.enabled!==COMPARISON_PORT_PUBLIC)throw new Error('Comparison publication flag differs from built artifact.');
if(!COMPARISON_PORT_PUBLIC){const sitemap=await fs.readFile('dist/sitemap.xml','utf8');for(const id of COMPARISON_TOOL_IDS)if(sitemap.includes(`/tools/${id}/`))throw new Error('Unpublished comparison route in sitemap.');}
const pyodideVersion = JSON.parse(await fs.readFile("node_modules/pyodide/package.json", "utf8")).version;
const packageJson = JSON.parse(await fs.readFile("package.json", "utf8"));
// The Markdown worker has no network fallback: every selected wheel must ship.
const markdownRoot = path.join("dist", "vendor", "markitdown", "0.1.8");
const markdownManifest = JSON.parse(await fs.readFile(path.join(markdownRoot, "manifest.json"), "utf8"));
const markdownContract = JSON.parse(await fs.readFile("scripts/markitdown-assets.json", "utf8"));
if (markdownManifest.version !== markdownContract.markitdownVersion || markdownManifest.pyodideVersion !== pyodideVersion) throw new Error("MarkItDown runtime version mismatch");
const bundle = await fs.readFile(path.join(markdownRoot, "converters.zip"));
if (bundle.length !== markdownManifest.bundle.bytes || createHash("sha256").update(bundle).digest("hex") !== markdownManifest.bundle.sha256) throw new Error("MarkItDown converter bundle integrity failure");
for (const entry of markdownManifest.pyodideFiles) {
  const file = await fs.readFile(path.join("dist", "vendor", "pyodide", pyodideVersion, entry.file));
  if (file.length !== entry.bytes || createHash("sha256").update(file).digest("hex") !== entry.sha256) throw new Error(`Missing or damaged local Python dependency: ${entry.name}`);
}
for (const wheel of markdownContract.wheels) {
  if (!markdownManifest.upstream.some(entry => entry.name === wheel.name && entry.version === wheel.version && entry.sha256 === wheel.sha256)) throw new Error(`MarkItDown upstream pin mismatch: ${wheel.name}`);
}
const rhwpCoreVersion = packageJson.dependencies?.["@rhwp/core"];
const rhwpEditorVersion = packageJson.dependencies?.["@rhwp/editor"];
if (!rhwpCoreVersion || rhwpCoreVersion !== rhwpEditorVersion) throw new Error("Pinned rhwp core/editor versions do not match.");
const stickerManifest = JSON.parse(await fs.readFile("src/features/image-studio/stickers.manifest.json", "utf8"));

const routes = ["tools/product-banner", "tools/market-calendar",
  "", "tools", "tools/foliotrace", "tools/excel-merger", "tools/excel-compare", "tools/excel-cleaner", "tools/document-generator", "tools/document-compare", "tools/pdf-compare",
  "tools/document-markdown",
  "tools/pdf-converter", "tools/pdf-converter/image-to-pdf", "tools/pdf-converter/pdf-to-image", "tools/pdf-converter/document-to-pdf", "tools/pdf-converter/pdf-to-document", "tools/pdf-converter/pdf-to-document/ocr",
  "tools/pdf-editor", "tools/pdf-editor/image-to-pdf",
  "tools/pdf-editor/pdf-to-image", "tools/pdf-editor/convert",
  "tools/pdf-editor/finish", "tools/pdf-editor/page-numbers", "tools/pdf-editor/header-footer", "tools/pdf-editor/watermark", "tools/pdf-editor/stamp",
  "tools/hwp-editor", "tools/office-editor", ...(VIDEO_STUDIO_PUBLIC ? ["tools/video-studio", "tools/video-studio/trim", "tools/video-studio/merge", "tools/video-studio/extract-audio"] : []), "tools/audio-studio", "tools/audio-studio/trim", "tools/image-studio",
  "tools/image-studio/resize", "tools/image-studio/mosaic", "tools/image-studio/watermark",
  "tools/pdf-editor/merge", "tools/pdf-editor/split", "tools/pdf-editor/delete", "tools/pdf-editor/rotate", "tools/pdf-editor/ocr",
  "tools/image-compare", "tools/folder-compare", "tools/text-compare", "tools/text-tools", "tools/text-formatter", "tools/work-calculator",
  "tools/document-redactor", "tools/timezone-calculator", "tools/payroll-calculator", "tools/image-privacy",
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
  "tools/foliotrace": "foliotrace", "tools/excel-merger": "excel-merger", "tools/excel-compare": "excel-compare", "tools/excel-cleaner": "excel-cleaner", "tools/document-generator": "document-generator", "tools/document-compare": "document-compare", "tools/pdf-compare": "pdf-compare", "tools/pdf-editor": "pdf-tools",
  "tools/pdf-editor/image-to-pdf": "image-to-pdf", "tools/pdf-editor/pdf-to-image": "pdf-to-image", "tools/pdf-editor/convert": "pdf-convert",
  "tools/pdf-editor/finish": "pdf-finish", "tools/pdf-editor/page-numbers": "pdf-page-numbers", "tools/pdf-editor/header-footer": "pdf-header-footer", "tools/pdf-editor/watermark": "pdf-watermark", "tools/pdf-editor/stamp": "pdf-stamp",
  "tools/hwp-editor": "hwp-editor", "tools/office-editor": "office-editor", "tools/video-studio": "video-studio",
  "tools/video-studio/trim": "video-studio-trim", "tools/video-studio/merge": "video-studio-merge", "tools/video-studio/extract-audio": "video-studio-extract-audio",
  "tools/audio-studio": "audio-studio", "tools/audio-studio/trim": "audio-studio-trim", "tools/image-studio": "image-studio",
  "tools/image-studio/resize": "image-studio-resize", "tools/image-studio/mosaic": "image-studio-mosaic", "tools/image-studio/watermark": "image-studio-watermark",
  "tools/pdf-editor/merge": "pdf-editor-merge", "tools/pdf-editor/split": "pdf-editor-split", "tools/pdf-editor/delete": "pdf-editor-delete", "tools/pdf-editor/rotate": "pdf-editor-rotate", "tools/pdf-editor/ocr": "pdf-editor-ocr", "tools/text-tools": "text-tools",
  "tools/text-formatter": "code-formatter", "tools/work-calculator": "workday-calculator", "tools/timezone-calculator": "world-time-planner",
  "tools/document-redactor": "document-redactor",
  "tools/payroll-calculator": "payroll-calculator", "tools/image-privacy": "photo-metadata-remover", "tools/security-tools": "password-generator",
  "tools/qr-studio": "qr-studio", "tools/qr-studio/bulk": "qr-bulk", "tools/data-converter": "table-data-converter",
};

for (const language of ["ko", "en"]) {
for (const route of routes) {
  const filePath = path.join("dist", language, route, "index.html");
  const html = await fs.readFile(filePath, "utf8");
  if (route === "tools") {
    const document = new JSDOM(html).window.document;
    const canonical = `https://worklazy.net/${language}/tools/`;
    if (document.querySelector('link[rel="canonical"]')?.getAttribute("href") !== canonical || document.querySelector('meta[property="og:url"]')?.getAttribute("content") !== canonical) throw new Error(`${filePath}: catalog canonical/OG must stay query-free`);
    for (const locale of ["ko", "en"]) if (document.querySelector(`link[hreflang="${locale}"]`)?.getAttribute("href") !== `https://worklazy.net/${locale}/tools/`) throw new Error(`${filePath}: catalog hreflang changed`);
    const sitemap = await fs.readFile("dist/sitemap.xml", "utf8");
    if (/\/tools\/?\?(?:category|from|do)=/.test(sitemap)) throw new Error("Filtered catalog URL leaked into sitemap");
  }
  if (route === "tools/hwp-editor") {
    for (const [locale, target] of [["ko", "ko"], ["en", "en"], ["x-default", "en"]]) {
      if (!html.includes(`hreflang="${locale}" href="https://worklazy.net/${target}/tools/hwp-editor/"`)) {
        throw new Error(`${filePath}: HWP hreflang ${locale} must point to its matching editor.`);
      }
    }
    console.log(`HWP static coverage: ${language}/tools/hwp-editor/ (metadata, paired hreflang, assets).`);
  }
  if (route === "tools/document-redactor") assertRedactorStatic(html);
  if (route === "changelog") assertStaticChangelogHtml(html, { entries: changelogEntries[language], pageCopy: changelogPageCopy[language], language, filePath });
  if (route === "tools/pdf-converter/document-to-pdf") {
    if (!html.includes('name="worklazy-office-isolation"') || !html.includes('src="./coi-serviceworker.js"')) throw new Error(`${filePath}: missing Office isolation bootstrap`);
    const worker = await fs.readFile(path.join("dist", language, route, "coi-serviceworker.js"), "utf8");
    if (!worker.includes("Cross-Origin-Opener-Policy")) throw new Error(`${filePath}: missing isolation worker`);
  }
  const required = [
    "<title>",
    'name="description"',
    'rel="canonical"',
    'hreflang="ko"',
    'hreflang="en"',
    'hreflang="x-default"',
    'property="og:title"',
    'property="og:image"',
    'property="og:image:width" content="1200"',
    'name="twitter:card" content="summary_large_image"',
    'name="twitter:image"',
    'type="application/ld+json"',
    'class="seo-static-fallback"',
    'rel="apple-touch-icon"',
  ];
  for (const marker of required) {
    if (!html.includes(marker)) throw new Error(`${filePath} is missing ${marker}`);
  }
  // B3: every output HTML carries exactly one robots meta.
  const robotsCount = (html.match(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/g) || []).length;
  if (robotsCount !== 1) throw new Error(`${filePath} must contain exactly one robots meta, found ${robotsCount}.`);
  // S6 (T5): the shared intro sentence is removed; the page description appears once.
  if (html.includes("설치나 로그인 없이 브라우저에서 바로 사용하세요.") || html.includes("Use this tool directly in your browser without installing software or signing in.")) {
    throw new Error(`${filePath} still contains the removed shared intro sentence.`);
  }
  if (route === "tools/document-redactor") {
    if (!html.includes('name="google-adsense-account"')) throw new Error(`${filePath} is missing the AdSense account marker.`);
    if (html.includes('rel="manifest"')) throw new Error(`${filePath} must not include the web app manifest.`);
  } else if (!html.includes('name="google-adsense-account"')) {
    throw new Error(`${filePath} is missing name="google-adsense-account"`);
  } else if (!html.includes('rel="manifest"')) {
    throw new Error(`${filePath} is missing rel="manifest"`);
  }
  const socialSlug = socialSlugByRoute[route];
  if (socialSlug) {
    const socialPath = `social/tools/${socialSlug}-${language}.png`;
    if (!html.includes(`https://worklazy.net/${socialPath}`)) throw new Error(`${filePath} does not use its localized tool social image.`);
    const image = await fs.stat(path.join("dist", socialPath));
    if (image.size < 10_000) throw new Error(`${socialPath} is missing or unexpectedly small.`);
  }
  if (["tools/video-studio", "tools/video-studio/trim", "tools/video-studio/merge", "tools/video-studio/extract-audio"].includes(route)) {
    if (!html.includes('name="worklazy-video-isolation"') || !html.includes('data-worklazy-video-isolation') || !html.includes('coi-serviceworker.js')) {
      throw new Error(`${filePath} is missing the document-scoped video isolation bootstrap.`);
    }
  } else if (html.includes('data-worklazy-video-isolation')) {
    throw new Error(`${filePath} must not load the video isolation service worker.`);
  }
  const faqExpectation = faqExpectations[`/${route}`];
  if (faqExpectation) assertStaticFaqHtml(html, { filePath, expectedQuestion: faqExpectation[language] });
  if (html.includes("#/")) throw new Error(`${filePath} still contains a hash route.`);
  {
    const document = new JSDOM(html).window.document;
    const script = document.getElementById("worklazy-route-jsonld");
    if (!script) throw new Error(`${filePath}: missing route JSON-LD`);
    const nodes = JSON.parse(script.textContent || "null");
    const pageNode = Array.isArray(nodes) ? nodes.find((node) => node?.["@type"] === "WebPage" || node?.["@type"] === "WebSite") : null;
    const expectedDate = expectedRouteDate(language, route).isoDate;
    if (pageNode?.dateModified !== expectedDate) {
      throw new Error(`${filePath}: JSON-LD dateModified ${pageNode?.dateModified} does not match the real commit date ${expectedDate}.`);
    }
  }
  if (canonicalParents.has(route)) {
    const expectedCanonical = `https://worklazy.net/${language}/${canonicalParents.get(route)}/`;
    if (!html.includes(`<link rel="canonical" href="${expectedCanonical}" />`) || !html.includes(`<meta property="og:url" content="${expectedCanonical}" />`)) {
      throw new Error(`${filePath} does not point to its parent canonical ${expectedCanonical}.`);
    }
  }
  // S7/B1: tool pages carry 2-4 related self-canonical links plus the parent hub link.
  if (route.startsWith("tools/")) {
    const fallbackMatch = html.match(/<main class="seo-static-fallback">([\s\S]*?)<\/main>/);
    const fallback = fallbackMatch ? fallbackMatch[1] : "";
    const hrefs = [...fallback.matchAll(/<a href="(\/ko\/[^"]+?\/|\/en\/[^"]+?\/)">/g)].map((m) => m[1]);
    if (!hrefs.includes(`/${language}/tools/`)) throw new Error(`${filePath} is missing its parent hub link.`);
    const relatedHrefs = hrefs.filter((href) => href !== `/${language}/` && href !== `/${language}/tools/`);
    if (relatedHrefs.length < 2 || relatedHrefs.length > 4) throw new Error(`${filePath} must list 2-4 related tools, found ${relatedHrefs.length}.`);
    for (const href of relatedHrefs) {
      const targetFile = path.join("dist", href.replace(/^\//, ""), "index.html");
      if (!await fs.stat(targetFile).then(() => true, () => false)) throw new Error(`${filePath} links to missing static page ${href}.`);
      // I4: related targets must pass the comparison publication judgment.
      const targetRoute = href.replace(/^\/ko\/|^\/en\//, "").replace(/\/$/, "");
      if (!isComparisonPathPublished(`/${targetRoute}`)) throw new Error(`${filePath} links to unpublished comparison route ${href}.`);
      if (canonicalParents.has(targetRoute)) throw new Error(`${filePath} links to non-canonical preset ${href}.`);
    }
  }
}
}

// The catalog lists all public tools; the home offers a sample and every category.
const categoryIds = ["spreadsheets", "documents", "media", "text-data", "work", "security-share", "investment-research"];
for (const language of ["ko", "en"]) {
  const homeTools = ["excel-merger", "pdf-editor", "image-studio", "text-tools"].map((slug) => `tools/${slug}`);
  const catalogTools = routes.filter((route) => /^tools\/[^/]+$/.test(route) || route.startsWith("tools/video-studio/"));
  for (const [hubRoute, expectedRoutes] of [["", homeTools], ["tools", catalogTools]]) {
    const filePath = path.join("dist", language, hubRoute, "index.html");
    const html = await fs.readFile(filePath, "utf8");
    const fallback = html.match(/<main class="seo-static-fallback">([\s\S]*?)<\/main>/)?.[1] ?? "";
    for (const route of expectedRoutes) {
      const expected = `/${language}/${route}/`;
      if (!fallback.includes(`<a href="${expected}">`)) throw new Error(`${filePath} is missing public tool link ${expected}.`);
    }
    if (!hubRoute) {
      const toolLinks = [...fallback.matchAll(/<a href="\/[^/]+\/tools\/[^"?]+\/">/g)];
      if (toolLinks.length !== homeTools.length || !fallback.includes(`<a href="/${language}/tools/">`)) {
        throw new Error(`${filePath} must list the representative tools and link to the full catalog.`);
      }
      for (const id of categoryIds) {
        if (!fallback.includes(`<a href="/${language}/tools/?category=${id}">`)) throw new Error(`${filePath} lacks category link ${id}.`);
      }
      if (!fallback.includes("<ol>") || (fallback.match(/<ol>(.*?)<\/ol>/)?.[1].match(/<li>/g) ?? []).length !== 3) throw new Error(`${filePath} lacks the three steps.`);
    }
    const unpublished = ["tools/office-editor/app", "tools/excel-merger/xls-preserve", "tools/document-compare/page-view", "tools/word-compare", "tools/hwp-compare", "tools/text-merger"];
    if (!VIDEO_STUDIO_PUBLIC) unpublished.push("tools/video-studio");
    if (!COMPARISON_PORT_PUBLIC) unpublished.push(...COMPARISON_TOOL_IDS.map((id) => `tools/${id}`));
    for (const route of unpublished) {
      if (fallback.includes(`${route}/`)) throw new Error(`${filePath} must not link unpublished ${route}.`);
    }
  }
}

// S1/S2 check runs after sitemap is loaded (see below).

{
  const filePath = path.join("dist", "index.html");
  const html = await fs.readFile(filePath, "utf8");
  const { document } = new JSDOM(html).window;
  const rootCanonical = document.querySelector('link[rel="canonical"]')?.getAttribute("href");
  const robots = document.querySelector('meta[name="robots"]')?.getAttribute("content");
  if (rootCanonical !== "https://worklazy.net/" || !robots?.startsWith("index, follow")) throw new Error(`${filePath}: root canonical or robots changed.`);
  for (const language of ["ko", "en"]) {
    const { landing } = JSON.parse(await fs.readFile(`src/locales/${language}/common.json`, "utf8"));
    const section = document.querySelector(`main.seo-static-fallback > section[lang="${language}"]`);
    const items = [...(section?.querySelectorAll("li") ?? [])].map((item) => item.textContent);
    const paragraphs = [...(section?.querySelectorAll("p") ?? [])].map((p) => p.textContent);
    if (section?.querySelector("h2")?.textContent !== landing.intro.title
      || !paragraphs.includes(landing.intro.description) || !paragraphs.includes(landing.intro.local)
      || items.length !== 7 || JSON.stringify(items) !== JSON.stringify(landing.intro.categories)
      || !section.querySelector(`a[href="/${language}/"]`) || !section.querySelector(`a[href="/${language}/tools/"]`)) {
      throw new Error(`${filePath}: incomplete ${language} landing introduction.`);
    }
  }
  const expectedTitle = "Worklazy";
  const expectedDescription = "설치 없이 엑셀·PDF·문서·이미지 작업하는 무료 도구. Free browser tools for everyday work.";
  const expectedUrl = "https://worklazy.net/";
  const expectedImage = "https://worklazy.net/social/worklazy-tools-share.png";
  const expectedImageAlt = "Worklazy Tools — practical browser utilities with no file uploads";
  const readMeta = (attribute, value) => [...html.matchAll(new RegExp(`<meta\\s+${attribute}="${value}"\\s+content="([^"]*)"\\s*\\/>`, "g"))];
  const descriptionTags = readMeta("name", "description");
  if (descriptionTags.length !== 1) throw new Error(`${filePath} must contain exactly one description meta tag.`);
  const description = descriptionTags[0][1];
  if (description !== expectedDescription) throw new Error(`${filePath} does not use the approved landing description.`);
  if (Array.from(description).length > 80) throw new Error(`${filePath} description exceeds 80 code points.`);

  const expectedOpenGraph = {
    "og:locale": "en_US",
    "og:locale:alternate": "ko_KR",
    "og:type": "website",
    "og:site_name": "Worklazy Tools",
    "og:title": expectedTitle,
    "og:description": expectedDescription,
    "og:url": expectedUrl,
    "og:image": expectedImage,
    "og:image:secure_url": expectedImage,
    "og:image:type": "image/png",
    "og:image:width": "1200",
    "og:image:height": "630",
    "og:image:alt": expectedImageAlt,
  };
  for (const [property, content] of Object.entries(expectedOpenGraph)) {
    const tags = readMeta("property", property);
    if (tags.length !== 1) throw new Error(`${filePath} must contain exactly one ${property} meta tag.`);
    if (tags[0][1] !== content) throw new Error(`${filePath} has an unexpected ${property} value.`);
  }

  const expectedTwitter = {
    "twitter:card": "summary_large_image",
    "twitter:title": expectedTitle,
    "twitter:description": expectedDescription,
    "twitter:image": expectedImage,
    "twitter:image:alt": expectedImageAlt,
  };
  for (const [name, content] of Object.entries(expectedTwitter)) {
    const tags = readMeta("name", name);
    if (tags.length !== 1) throw new Error(`${filePath} must contain exactly one ${name} meta tag.`);
    if (tags[0][1] !== content) throw new Error(`${filePath} has an unexpected ${name} value.`);
  }
}

for (const language of ["ko", "en"]) {
  const filePath = path.join("dist", language, "tools", "office-editor", "app", "index.html");
  const html = await fs.readFile(filePath, "utf8");
  if (!html.includes('name="robots" content="noindex, nofollow"')
    || !html.includes('name="worklazy-office-isolation"')
    || !html.includes('data-worklazy-office-isolation')
    || !html.includes('./coi-serviceworker.js')
    || !html.includes(`/${language}/tools/office-editor/`)
    || html.includes("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js")) {
    throw new Error(`${filePath} does not keep the office workspace noindex, isolated, canonicalized to its guide, and free of ad code.`);
  }
}

{
  const filePath = path.join("dist", "tools", "excel-merger", "xls-preserve", "index.html");
  const html = await fs.readFile(filePath, "utf8");
  if (!html.includes('name="robots" content="noindex, nofollow"')
    || !html.includes('name="worklazy-excel-preserve-isolation"')
    || !html.includes('data-worklazy-excel-preserve-isolation')
    || !html.includes('./coi-serviceworker.js')
    || !html.includes('<link rel="canonical" href="https://worklazy.net/ko/tools/excel-merger/" />')
    || html.includes('rel="alternate" hreflang=')
    || html.includes("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js")) {
    throw new Error(`${filePath} does not keep the unprefixed XLS preservation workspace aligned with the Korean noindex and canonical policy.`);
  }
}

for (const language of ["ko", "en"]) {
  const filePath = path.join("dist", language, "tools", "excel-merger", "xls-preserve", "index.html");
  const html = await fs.readFile(filePath, "utf8");
  const expectedCanonical = `https://worklazy.net/${language}/tools/excel-merger/`;
  if (!html.includes('name="robots" content="noindex, nofollow"')
    || !html.includes('name="worklazy-excel-preserve-isolation"')
    || !html.includes('data-worklazy-excel-preserve-isolation')
    || !html.includes('./coi-serviceworker.js')
    || !html.includes(`<link rel="canonical" href="${expectedCanonical}" />`)
    || html.includes('rel="alternate" hreflang=')
    || html.includes("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js")) {
    throw new Error(`${filePath} does not keep the XLS preservation workspace noindex, isolated, canonicalized only to its localized Excel Merger guide, excluded from hreflang, and free of ad code.`);
  }
}
if (COMPARISON_PORT_PUBLIC) {
  for (const language of ["ko", "en"]) {
    const filePath = path.join("dist", language, "tools", "document-compare", "page-view", "index.html");
    const html = await fs.readFile(filePath, "utf8");
    const expectedCanonical = `https://worklazy.net/${language}/tools/document-compare/`;
    if (!html.includes('name="robots" content="noindex, nofollow"')
      || !html.includes('name="worklazy-office-isolation" content="document-scope"')
      || !html.includes('data-worklazy-office-isolation')
      || !html.includes('./coi-serviceworker.js')
      || !html.includes(`<link rel="canonical" href="${expectedCanonical}" />`)
      || html.includes('rel="alternate" hreflang=')
      || html.includes("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js")) {
      throw new Error(`${filePath} does not keep the document comparison page-view workspace noindex, isolated, canonicalized only to its localized Document Compare guide, excluded from hreflang, and free of ad code.`);
    }
  }
} else {
  for (const language of ["ko", "en"]) {
    const pageViewRoot = path.join("dist", language, "tools", "document-compare", "page-view");
    if (await fs.stat(pageViewRoot).then(() => true, () => false)) {
      throw new Error(`Unpublished document comparison page-view output remains: ${pageViewRoot}`);
    }
  }
}
{
  const unprefixedIsolationPath = path.join("dist", "tools", "excel-merger", "xls-preserve", "coi-serviceworker.js");
  const [unprefixedIsolationWorker, unprefixedIsolationText] = await Promise.all([
    fs.stat(unprefixedIsolationPath),
    fs.readFile(unprefixedIsolationPath, "utf8"),
  ]);
  if (unprefixedIsolationWorker.size < 1_000 || !unprefixedIsolationText.includes("caches.match(request)")
    || !unprefixedIsolationText.includes("vendor\\/zetaoffice") || !unprefixedIsolationText.includes("worklazy_coi_reload:")
    || !unprefixedIsolationText.includes("sessionStorage")) {
    throw new Error("The unprefixed XLS preservation route is missing its document-scoped preparation and asset-cache behavior.");
  }
}

const [ads, appAds, robots, sitemap, notFound] = await Promise.all([
  fs.readFile("dist/ads.txt", "utf8"),
  fs.readFile("dist/app-ads.txt", "utf8"),
  fs.readFile("dist/robots.txt", "utf8"),
  fs.readFile("dist/sitemap.xml", "utf8"),
  fs.readFile("dist/404.html", "utf8"),
]);

for (const prefix of ["", "ko", "en"]) {
  const filePath = path.join("dist", prefix, "tools/text-merger/index.html");
  const canonical = `https://worklazy.net/${prefix || "ko"}/tools/text-tools/`;
  const target = `${canonical}?tab=merge`;
  const html = await fs.readFile(filePath, "utf8");
  const document = new JSDOM(html).window.document;
  const robotsTags = document.querySelectorAll('meta[name="robots"]');
  const canonicalTags = document.querySelectorAll('link[rel="canonical"]');
  if (robotsTags.length !== 1 || robotsTags[0].content !== "noindex, follow"
    || canonicalTags.length !== 1 || canonicalTags[0].href !== canonical
    || document.querySelector('meta[http-equiv="refresh"]')?.content !== `0;url=${target}`
    || document.querySelector("#root a")?.href !== target
    || ![...document.scripts].some((script) => script.textContent === `location.replace(${JSON.stringify(target)});`)) {
    throw new Error(`${filePath} does not redirect to the merge tab with its parent canonical.`);
  }
}

// S1/S2: sitemap holds only self-canonical public pages; every loc matches its HTML canonical and is not noindex.
{
  const isSelfCanonical = (route) => !canonicalParents.has(route);
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const locSet = new Set(locs);
  if (locs.length !== locSet.size) throw new Error("sitemap.xml contains duplicate locations.");
  // Non-canonical aliases and noindex error must be absent (T4: sitemap:false means assert absence).
  for (const alias of canonicalParents.keys()) {
    for (const language of ["ko", "en"]) {
      if (locSet.has(`https://worklazy.net/${language}/${alias}/`)) throw new Error(`sitemap.xml must not contain non-canonical alias ${language}/${alias}.`);
    }
  }
  for (const language of ["ko", "en"]) {
    if (locSet.has(`https://worklazy.net/${language}/error/`)) throw new Error(`sitemap.xml must not contain noindex ${language}/error.`);
  }
  for (const loc of locs) {
    const url = new URL(loc);
    const parts = url.pathname.split("/").filter(Boolean);
    const language = parts[0];
    const route = parts.slice(1).join("/");
    const filePath = path.join("dist", language, route, "index.html");
    const html = await fs.readFile(filePath, "utf8");
    if (!html.includes(`<link rel="canonical" href="${loc}" />`)) throw new Error(`${filePath} canonical does not match sitemap loc ${loc}.`);
    if (/name="robots" content="[^"]*noindex/.test(html)) throw new Error(`${filePath} is noindex but present in sitemap ${loc}.`);
    if (!isSelfCanonical(route)) throw new Error(`sitemap.xml contains non-canonical route ${loc}.`);
  }
  for (const route of routes) {
    if (!isSelfCanonical(route)) continue;
    for (const language of ["ko", "en"]) {
      if (!locSet.has(`https://worklazy.net/${language}/${route ? `${route}/` : ""}`)) throw new Error(`sitemap.xml is missing self-canonical ${language}/${route}.`);
    }
  }
  // Every <url> carries exactly one <lastmod> equal to the route's real commit date.
  const urlBlocks = [...sitemap.matchAll(/<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?/g)];
  if (urlBlocks.length !== locs.length) throw new Error(`sitemap.xml has ${urlBlocks.length} url blocks for ${locs.length} locations.`);
  for (const [, loc, lastmod] of urlBlocks) {
    if (!lastmod) throw new Error(`sitemap.xml ${loc} is missing lastmod.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lastmod)) throw new Error(`sitemap.xml ${loc} has an invalid lastmod ${lastmod}.`);
    const url = new URL(loc);
    const parts = url.pathname.split("/").filter(Boolean);
    const language = parts[0];
    const route = parts.slice(1).join("/");
    const expected = expectedRouteDate(language, route).isoDate;
    if (lastmod !== expected) throw new Error(`sitemap.xml ${loc} lastmod ${lastmod} does not match the real commit date ${expected}.`);
  }
  console.log(`Sitemap lastmod check passed: ${urlBlocks.length} entries match their commit dates.`);
  console.log(`Sitemap canonical check passed: ${locs.length} locs, all self-canonical and indexable.`);
}

const [cname, worklazyLicense, thirdPartyLicenses, favicon, logo, manifestText, serviceWorker, installIcon180, installIcon192, installIcon512, socialImage, koreanSocialImage] = await Promise.all([
  fs.readFile("dist/CNAME", "utf8"),
  fs.readFile("dist/legal/worklazy-license.txt", "utf8"),
  fs.readFile("dist/legal/third-party-licenses.txt", "utf8"),
  fs.readFile("dist/icon.svg", "utf8"),
  fs.readFile("dist/logo.svg", "utf8"),
  fs.readFile("dist/site.webmanifest", "utf8"),
  fs.readFile("dist/service-worker.js", "utf8"),
  fs.stat("dist/icon-180.png"),
  fs.stat("dist/icon-192.png"),
  fs.stat("dist/icon-512.png"),
  fs.readFile("dist/social/worklazy-tools-share.png"),
  fs.readFile("dist/social/worklazy-tools-share-ko.png"),
]);
const [pyodideModule, pyodideWasm, ocrWorker, ocrEnglish, ocrKorean] = await Promise.all([
  fs.stat(`dist/vendor/pyodide/${pyodideVersion}/pyodide.mjs`),
  fs.stat(`dist/vendor/pyodide/${pyodideVersion}/pyodide.asm.wasm`),
  fs.stat("dist/vendor/tesseract/7.0.0/worker.min.js"),
  fs.stat("dist/vendor/tesseract/7.0.0/lang/eng.traineddata.gz"),
  fs.stat("dist/vendor/tesseract/7.0.0/lang/kor.traineddata.gz"),
]);
const [audioCore, audioWorker] = await Promise.all([
  fs.stat("dist/vendor/ffmpeg-audio/single/ffmpeg-core.wasm"),
  fs.stat("dist/vendor/ffmpeg-audio/ffmpeg-worker.js"),
]);
if (audioCore.size < 30_000_000 || audioWorker.size < 1_000) throw new Error("Shared Audio Studio FFmpeg runtime is incomplete.");
const officeAssets = [
  ["soffice.js", 858124, "5143e5354f470b87f86ba272bcfef857bd13e6f07b59666e48a7ccb89643cd77"],
  ["soffice.wasm", 161667499, "9ebd9a487e849a24b9c69f843ebdb451709c27b7722c010e36846433474a5bd4"],
  ["soffice.data", 99520604, "3dab0a5448e599dccc1b1e69f4f86ea9eb30777c3f1ed7b9c386a5f4163e361c"],
  ["soffice.data.js.metadata", 215180, "5d9d909d0b9b38443c0f19704032d0fc12d654f6c9c24c2c3b237739c4848ae3"],
  ["NanumGothic-Regular.ttf", 2054744, "76f45ef4a6bcff344c837c95a7dcc26e017e38b5846d5ae0cdcb5b86be2e2d31"],
  ["NanumGothic-OFL.txt", 4534, "eeacf16032901d0ed0456876ec77b8f0fda6b3fecec7d972f8543eb602e6c30f"],
];
for (const [name, expectedSize, expectedHash] of officeAssets) {
  const filePath = path.join("dist", "vendor", "zetaoffice", "2026-10-07", name);
  const bytes = await fs.readFile(filePath);
  if (bytes.length !== expectedSize || createHash("sha256").update(bytes).digest("hex") !== expectedHash) {
    throw new Error(`Pinned office asset verification failed in static output: ${name}`);
  }
}
const qrLabelAssets = [
  ["NotoSansKR-Regular.otf", 4644748, "69975a0ac8472717870aefeab0a4d52739308d90856b9955313b2ad5e0148d68"],
  ["OFL.txt", 4301, "6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2"],
];
for (const [name, expectedSize, expectedHash] of qrLabelAssets) {
  const filePath = path.join("dist", "vendor", "qr-label-font", "noto-cjk-sans-2.004", name);
  const bytes = await fs.readFile(filePath);
  if (bytes.length !== expectedSize || createHash("sha256").update(bytes).digest("hex") !== expectedHash) {
    throw new Error(`Pinned QR label font verification failed in static output: ${name}`);
  }
}
if (stickerManifest.vendor !== "Twemoji" || stickerManifest.version !== "17.0.3" || stickerManifest.commit !== "b6b55fef1e8636b540a6d016a4729ca8cdf2e60b"
  || stickerManifest.curationLimit !== 120 || stickerManifest.assets.length !== 112 || stickerManifest.assets.length > stickerManifest.curationLimit) {
  throw new Error("The Image Studio sticker manifest version or curation limit is invalid.");
}
const stickerOutputRoot = path.join("dist", "vendor", "emoji", stickerManifest.version);
for (const asset of [...stickerManifest.assets, stickerManifest.license]) {
  const bytes = await fs.readFile(path.join(stickerOutputRoot, asset.file));
  if (bytes.length !== asset.bytes || createHash("sha256").update(bytes).digest("hex") !== asset.sha256) {
    throw new Error(`Pinned Image Studio sticker verification failed in static output: ${asset.file}`);
  }
}
const [sourceStickerManifest, outputStickerManifest] = await Promise.all([
  fs.readFile("src/features/image-studio/stickers.manifest.json"),
  fs.readFile(path.join(stickerOutputRoot, "manifest.json")),
]);
if (!sourceStickerManifest.equals(outputStickerManifest)) throw new Error("The emitted Image Studio sticker manifest does not match its source.");
const [officeThread, officeThreadSource, officeAssetsSource] = await Promise.all([
  fs.readFile(path.join("dist", "vendor", "zetaoffice", "2026-10-07", "office_thread.js")),
  fs.readFile(path.join("src", "features", "office-editor", "office_thread.js")),
  fs.readFile(path.join("src", "features", "office-editor", "officeAssets.ts"), "utf8"),
]);
const officeThreadSizeMatch = officeAssetsSource.match(/\{\s*name:\s*["']office_thread\.js["'],\s*size:\s*(\d+)\s*\}/);
const expectedOfficeThreadSize = officeThreadSizeMatch ? Number(officeThreadSizeMatch[1]) : NaN;
if (!Number.isSafeInteger(expectedOfficeThreadSize) || expectedOfficeThreadSize <= 0
  || officeThread.length !== expectedOfficeThreadSize
  || !officeThread.equals(officeThreadSource)) {
  throw new Error("The pinned office command bridge is missing or does not match officeAssets.ts and the current source.");
}
const isolatedWorkerRoutes = [
  ["tools", "office-editor", "app"],
  ["tools", "excel-merger", "xls-preserve"],
  ...(COMPARISON_PORT_PUBLIC ? [["tools", "document-compare", "page-view"]] : []),
];
for (const language of ["ko", "en"]) {
  for (const isolatedRoute of isolatedWorkerRoutes) {
    const officeIsolationPath = path.join("dist", language, ...isolatedRoute, "coi-serviceworker.js");
    const [officeIsolationWorker, officeIsolationText] = await Promise.all([fs.stat(officeIsolationPath), fs.readFile(officeIsolationPath, "utf8")]);
    if (officeIsolationWorker.size < 1_000 || !officeIsolationText.includes("caches.match(request)") || !officeIsolationText.includes("vendor\\/zetaoffice")
      || !officeIsolationText.includes("worklazy_coi_reload:") || !officeIsolationText.includes("sessionStorage")) {
      throw new Error(`${language}/${isolatedRoute.join("/")} is missing its document-scoped preparation and asset-cache behavior.`);
    }
  }
}
if (VIDEO_STUDIO_PUBLIC) {
const [videoIsolationWorker, videoSingleCore, videoMultiCore, videoMultiWorker] = await Promise.all([
  fs.stat("dist/tools/video-studio/coi-serviceworker.js"),
  fs.stat("dist/tools/video-studio/runtime/single/ffmpeg-core.wasm"),
  fs.stat("dist/tools/video-studio/runtime/multi/ffmpeg-core.wasm"),
  fs.stat("dist/tools/video-studio/runtime/multi/ffmpeg-core.worker.js"),
]);
const videoWorkerFiles = await fs.readdir("dist/tools/video-studio/workers");
for (const language of ["ko", "en"]) {
  const localizedVideoRoot = path.join("dist", language, "tools", "video-studio");
  const [localizedIsolationWorker, localizedSingleCore, localizedMultiCore, localizedMultiWorker] = await Promise.all([
    fs.stat(path.join(localizedVideoRoot, "coi-serviceworker.js")),
    fs.stat(path.join(localizedVideoRoot, "runtime", "single", "ffmpeg-core.wasm")),
    fs.stat(path.join(localizedVideoRoot, "runtime", "multi", "ffmpeg-core.wasm")),
    fs.stat(path.join(localizedVideoRoot, "runtime", "multi", "ffmpeg-core.worker.js")),
  ]);
  const localizedVideoWorkers = await fs.readdir(path.join(localizedVideoRoot, "workers"));
  if (localizedIsolationWorker.size < 1_000
    || localizedSingleCore.size < 30_000_000
    || localizedMultiCore.size < 30_000_000
    || localizedMultiWorker.size < 1_000) {
    throw new Error(`${language} video page is missing its document-scoped FFmpeg runtime.`);
  }
  if (!localizedVideoWorkers.some((name) => name.startsWith("video.worker-"))
    || !localizedVideoWorkers.some((name) => name.startsWith("video-probe.worker-"))
    || !localizedVideoWorkers.some((name) => name.startsWith("video-zip.worker-"))) {
    throw new Error(`${language} video workers were emitted outside their localized document scope.`);
  }
}
if (videoIsolationWorker.size < 1_000 || videoSingleCore.size < 30_000_000 || videoMultiCore.size < 30_000_000 || videoMultiWorker.size < 1_000) throw new Error("Video runtime is incomplete.");
if (!videoWorkerFiles.some((name) => name.startsWith("video.worker-")) || !videoWorkerFiles.some((name) => name.startsWith("video-probe.worker-")) || !videoWorkerFiles.some((name) => name.startsWith("video-zip.worker-"))) throw new Error("Video workers were emitted outside their isolated document scope.");
} else {
  for (const root of ["dist/tools/video-studio", "dist/ko/tools/video-studio", "dist/en/tools/video-studio"]) {
    if (await fs.stat(root).then(() => true, () => false)) throw new Error(`Unpublished video output remains: ${root}`);
  }
}
const assetFiles = await fs.readdir("dist/assets");
const applicationJavaScript = (await Promise.all(
  assetFiles.filter((name) => name.endsWith(".js")).map((name) => fs.readFile(path.join("dist/assets", name), "utf8")),
)).join("\n");

if (!ads.includes("pub-8940087269746960")) throw new Error("ads.txt publisher ID is missing.");
if (!appAds.includes("pub-8940087269746960")) throw new Error("app-ads.txt publisher ID is missing.");
if (cname.trim() !== "worklazy.net") throw new Error("CNAME does not point to worklazy.net.");
if (!worklazyLicense.includes("All rights reserved")) throw new Error("Worklazy proprietary license is missing.");
if (!thirdPartyLicenses.includes("@ffmpeg/core-mt") || !thirdPartyLicenses.includes("coi-serviceworker")
  || !thirdPartyLicenses.includes(`@rhwp/core ${rhwpCoreVersion}`) || !thirdPartyLicenses.includes(`@rhwp/editor ${rhwpEditorVersion}`)
  || !thirdPartyLicenses.includes("ZetaOffice / LibreOffice") || !thirdPartyLicenses.includes("zetajs") || !thirdPartyLicenses.includes("JSDoc legacy Word reader")
  || !thirdPartyLicenses.includes("Twemoji graphics 17.0.3") || !thirdPartyLicenses.includes("Attribution 4.0 International")
  || !thirdPartyLicenses.includes("Noto Sans KR label font")) throw new Error("Third-party license bundle is incomplete.");
if (!favicon.includes("facet-4") || !logo.includes("Worklazy")) throw new Error("Worklazy favicon or logo is missing from the build.");
const manifest = JSON.parse(manifestText);
if (manifest.display !== "standalone" || manifest.scope !== "./" || manifest.start_url !== "./"
  || !manifest.icons?.some((icon) => icon.sizes === "192x192") || !manifest.icons?.some((icon) => icon.sizes === "512x512")) {
  throw new Error("The installable web app manifest is incomplete.");
}
if (!serviceWorker.includes('addEventListener("install"') || !serviceWorker.includes('addEventListener("fetch"')
  || !serviceWorker.includes('Cross-Origin-Embedder-Policy') || !serviceWorker.includes('Cross-Origin-Opener-Policy')
  || !serviceWorker.includes('Cross-Origin-Resource-Policy') || !serviceWorker.includes('vendor\\/zetaoffice')
  || !serviceWorker.includes('tools\\/document-compare\\/page-view') || !serviceWorker.includes('vendor\\/libreoffice-converter')
  || serviceWorker.includes('document-compare\\/results')
  || !serviceWorker.includes('event.request.destination === "worker"') || !serviceWorker.includes('event.request.destination === "sharedworker"')
  || installIcon180.size < 5_000 || installIcon192.size < 5_000 || installIcon512.size < 10_000) {
  throw new Error("The mobile web app service worker or install icons are incomplete.");
}
if (socialImage.length < 10_000 || koreanSocialImage.length < 10_000) throw new Error("A localized social preview image is missing or unexpectedly small.");
if (pyodideModule.size < 10_000 || pyodideWasm.size < 5_000_000) throw new Error("Self-hosted Pyodide runtime is incomplete.");
if (ocrWorker.size < 50_000 || ocrEnglish.size < 1_000_000 || ocrKorean.size < 1_000_000) throw new Error("Self-hosted Tesseract runtime or language data is incomplete.");
if (!assetFiles.some((name) => name.startsWith("audioProcessor.worker-"))) throw new Error("Audio processor worker is missing from the static build.");
if (!applicationJavaScript.includes("G-CFSK50SX9R") || !applicationJavaScript.includes("1025dd835558ee0") || !applicationJavaScript.includes("wcs.pstatic.net/wcslog.js")) throw new Error("Google or Naver Analytics configuration is missing from the application bundle.");
if (!robots.includes("Sitemap:")) throw new Error("robots.txt does not point to the sitemap.");
if (!notFound.includes('name="robots" content="noindex, nofollow"') || !notFound.includes('id="root"')) throw new Error("GitHub Pages SPA 404 fallback is missing or indexable.");
if (!robots.includes("https://worklazy.net/sitemap.xml")) throw new Error("robots.txt does not use the custom root domain.");
if (sitemap.includes("/worklazytools/")) throw new Error("sitemap.xml still contains the repository subpath.");
if (sitemap.includes("/tools/office-editor/app/") || sitemap.includes("/tools/excel-merger/xls-preserve/") || sitemap.includes("/tools/document-compare/page-view/") || sitemap.includes("/tools/word-compare/") || sitemap.includes("/tools/hwp-compare/") || sitemap.includes("/tools/text-merger/")) throw new Error("sitemap.xml contains a workspace or retired route.");
if (!VIDEO_STUDIO_PUBLIC && sitemap.includes("/tools/video-studio/")) throw new Error("sitemap.xml contains unpublished Video Studio routes.");
if (!sitemap.includes('xmlns:xhtml=') || !sitemap.includes('hreflang="x-default"')) throw new Error("sitemap.xml is missing multilingual alternate links.");

// RSS: each language feed mirrors the sitemap judgment (item links are a subset
// of, in practice equal to, that language's sitemap locs), parses as XML, and
// carries no alias, noindex, or unpublished addresses. Pages link their feed.
{
  const locSet = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  for (const language of ["ko", "en"]) {
    const rssPath = path.join("dist", language, "rss.xml");
    const rss = await fs.readFile(rssPath, "utf8");
    const rssDocument = new JSDOM(rss, { contentType: "text/xml" }).window.document;
    if (rssDocument.querySelector("parsererror")) throw new Error(`${rssPath} is not well-formed XML.`);
    const items = [...rssDocument.querySelectorAll("channel > item")];
    if (items.length === 0) throw new Error(`${rssPath} has no items.`);
    const itemLinks = items.map((item) => item.querySelector("link")?.textContent?.trim() ?? "");
    if (itemLinks.some((link) => !link)) throw new Error(`${rssPath} has an item without a link.`);
    if (new Set(itemLinks).size !== itemLinks.length) throw new Error(`${rssPath} has duplicate item links.`);
    // R2: compare against this language's sitemap loc set, not the whole sitemap.
    const langLocSet = new Set([...locSet].filter((loc) => loc.startsWith(`https://worklazy.net/${language}/`)));
    for (const link of itemLinks) {
      if (!langLocSet.has(link)) throw new Error(`${rssPath} item ${link} is not in the ${language} sitemap set.`);
    }
    const guids = items.map((item) => item.querySelector("guid")?.textContent?.trim() ?? "");
    if (guids.some((guid, index) => guid !== itemLinks[index])) throw new Error(`${rssPath} guid must equal the canonical item link.`);
    // R1 (revised): every item carries the real commit date of its page and the
    // channel lastBuildDate is the newest of them, so the same commit always
    // produces byte-identical feeds.
    const pubDates = items.map((item) => item.querySelector("pubDate")?.textContent?.trim() ?? "");
    if (pubDates.some((date) => !date || Number.isNaN(Date.parse(date)))) throw new Error(`${rssPath} has an item without a valid pubDate.`);
    const epochs = [];
    for (const [index, link] of itemLinks.entries()) {
      const pathname = new URL(link).pathname.split("/").filter(Boolean).slice(1).join("/");
      const expected = expectedRouteDate(language, pathname);
      if (pubDates[index] !== expected.rfc2822) {
        throw new Error(`${rssPath} item ${link} pubDate ${pubDates[index]} does not match the real commit date ${expected.rfc2822}.`);
      }
      epochs.push(expected.epochSec);
    }
    const lastBuildDates = [...rssDocument.querySelectorAll("channel > lastBuildDate")];
    if (lastBuildDates.length !== 1) throw new Error(`${rssPath} must contain exactly one channel lastBuildDate.`);
    const expectedLastBuildDate = new Date(Math.max(...epochs) * 1000).toUTCString();
    if (lastBuildDates[0].textContent?.trim() !== expectedLastBuildDate) {
      throw new Error(`${rssPath} lastBuildDate ${lastBuildDates[0].textContent} does not match its newest item ${expectedLastBuildDate}.`);
    }
    for (const forbidden of ["tools/pdf-editor/convert/", "tools/pdf-editor/ocr/", "tools/pdf-editor/image-to-pdf/", "tools/pdf-editor/pdf-to-image/", "/error/", "tools/office-editor/app/", "tools/excel-merger/xls-preserve/", "tools/document-compare/page-view/", "tools/word-compare/", "tools/hwp-compare/", "tools/text-merger/"]) {
      if (rss.includes(`/${language}/${forbidden.replace(/^\//, "")}`)) throw new Error(`${rssPath} contains excluded address ${forbidden}.`);
    }
    if (!VIDEO_STUDIO_PUBLIC && rss.includes("/tools/video-studio/")) throw new Error(`${rssPath} contains unpublished video routes.`);
    const sampleHtml = await fs.readFile(path.join("dist", language, "tools", "index.html"), "utf8");
    if (!sampleHtml.includes(`type="application/rss+xml"`) || !sampleHtml.includes(`href="https://worklazy.net/${language}/rss.xml"`)) throw new Error(`dist/${language}/tools/index.html is missing its RSS alternate link.`);
    console.log(`RSS check passed: ${language}/rss.xml with ${items.length} items, all in sitemap.`);
  }
  const landingHtml = await fs.readFile(path.join("dist", "index.html"), "utf8");
  for (const language of ["ko", "en"]) {
    if (!landingHtml.includes(`type="application/rss+xml"`) || !landingHtml.includes(`href="https://worklazy.net/${language}/rss.xml"`)) throw new Error(`dist/index.html is missing the ${language} RSS alternate link.`);
  }
}

const [koreanFeatures, englishFeatures, koreanGuides, englishGuides] = await Promise.all([
  fs.readFile("src/locales/ko/features.json", "utf8"),
  fs.readFile("src/locales/en/features.json", "utf8"),
  fs.readFile("src/locales/ko/guides.json", "utf8"),
  fs.readFile("src/locales/en/guides.json", "utf8"),
]);
for (const forbidden of ["광고 스크립트를 불러오지", "광고 실행 환경", "FFmpeg", "오디오 Worker", "브라우저 실행 구성요소", "OCR WebAssembly", "ZIP Worker", "does not load advertising scripts", "ad execution", "analysis worker", "audio worker", "OCR runtime", "separate worker", "ZIP worker"]) {
  if (koreanFeatures.includes(forbidden) || englishFeatures.includes(forbidden) || koreanGuides.includes(forbidden) || englishGuides.includes(forbidden)) throw new Error(`User-facing feature copy exposes implementation state: ${forbidden}`);
}
if (!koreanGuides.includes("JPG·PNG·WebP를 지원하며 HEIC·HEIF는 지원하지 않습니다")
  || !englishGuides.includes("JPG, PNG and WebP are supported; HEIC and HEIF are not")) {
  throw new Error("Photo metadata FAQ does not match the supported JPG, PNG and WebP inputs.");
}
const [koreanPages, englishPages] = await Promise.all([
  fs.readFile("src/locales/ko/pages.json", "utf8"),
  fs.readFile("src/locales/en/pages.json", "utf8"),
]);
const libraries = JSON.parse(koreanPages).licenses.libraries;
for (const [language, source] of [["ko", koreanPages], ["en", englishPages]]) {
  const { about, contact, licenses, privacy, terms } = JSON.parse(source);
  const filePath = path.join("dist", language, "privacy", "index.html");
  assertStaticPrivacySectionsHtml(await fs.readFile(filePath, "utf8"), {
    sections: privacy.sections,
    cleanerRecipes: privacy.cleanerRecipes,
    filePath,
  });
  const titlesByRoute = {
    about: [about.localTitle, about.privacyTitle, ...about.sections.map(({ title }) => title), about.appearanceTitle],
    contact: [contact.githubTitle, contact.emailTitle, contact.ideaTitle, contact.privacyTitle, contact.operatorTitle, contact.reportTitle],
    licenses: [licenses.summaryTitle, licenses.ownTitle, licenses.brandTitle, licenses.thirdTitle, ...libraries.map(({ name }) => name), licenses.ffmpegTitle],
    terms: [...terms.sections.map(({ title }) => title), terms.backupTitle, terms.verifyTitle],
  };
  for (const [route, titles] of Object.entries(titlesByRoute)) {
    const filePath = path.join("dist", language, route, "index.html");
    assertStaticPolicySectionsHtml(await fs.readFile(filePath, "utf8"), { titles, filePath });
  }
  // D22: the operator address is visible plain text with a mailto: link in the
  // static fallback (no image, canvas or script obfuscation).
  const operatorEmail = "lazydevfenta@gmail.com";
  const operatorStart = language === "ko" ? "2026년 8월" : "August 2026";
  const privacyDate = language === "ko" ? "2026년 12월 14일" : "December 14, 2026";
  for (const route of ["about", "contact", "privacy"]) {
    const filePath = path.join("dist", language, route, "index.html");
    const document = new JSDOM(await fs.readFile(filePath, "utf8")).window.document;
    const main = document.querySelector("main.seo-static-fallback");
    if (!main) throw new Error(`${filePath}: static fallback is missing.`);
    const hidden = (node) => {
      for (let element = node; element; element = element.parentElement) {
        if (element.matches('[hidden], [aria-hidden="true"]') || element.style.display === "none" || element.style.visibility === "hidden") return true;
      }
      return false;
    };
    const anchors = [...main.querySelectorAll(`a[href="mailto:${operatorEmail}"]`)];
    if (!anchors.some((anchor) => anchor.textContent === operatorEmail && !hidden(anchor))) {
      throw new Error(`${filePath}: visible mailto:${operatorEmail} link is missing.`);
    }
    const text = main.textContent ?? "";
    if (!text.includes(operatorEmail) || !text.includes("Worklazy")) {
      throw new Error(`${filePath}: operator address or brand is missing from the static fallback.`);
    }
    if (route === "privacy" ? !text.includes(privacyDate) : !text.includes(operatorStart)) {
      throw new Error(`${filePath}: missing ${route === "privacy" ? "privacy effective date" : "operator start date"}.`);
    }
  }
}
if (!koreanPages.includes("광고는 게시자 콘텐츠가 표시된 공개 색인 화면에서만 요청할 수 있습니다. 작업·오류·준비 화면과 문의·약관·개인정보처리방침·라이선스 화면에서는 광고를 요청하지 않습니다. 방문 분석에는 별도의 실행 조건이 적용됩니다.")
  || !englishPages.includes("Ads can be requested only on public, indexable screens where publisher content is visible. Ads are not requested on workspace, error or loading screens or on Contact, Terms, Privacy Policy or Licenses pages. Visit analytics follow separate conditions.")
  || koreanPages.includes("방문 분석도 불러오지 않습니다")
  || englishPages.includes("do not load visit analytics")) {
  throw new Error("The privacy policy does not describe the current advertising and analytics policy accurately.");
}

// Recurse through every output directory, with an explicit minimum exception
// list. A future route or vendor HTML must not silently escape this contract.
const recoveryDocumentExceptions = new Map([
  ["vendor/rhwp-studio/0.9.2/index.html", "RHWP snapshot owner: upstream Studio entry, validated by validate-rhwp-vendor.mjs"],
  ["vendor/rhwp-studio/0.9.2/print.html", "RHWP snapshot owner: upstream print document, validated by validate-rhwp-vendor.mjs"],
  ["naver05161fb06bc9701a23cfc09ad5773578.html", "Publishing integration owner: exact Naver site verification payload"],
]);
let recoveryPages = 0;
for (const item of await fs.readdir("dist", { recursive: true, withFileTypes: true })) {
  if (!item.isFile() || !item.name.endsWith(".html")) continue;
  const file = path.join(item.parentPath, item.name);
  const relative = path.relative("dist", file).replaceAll(path.sep, "/");
  if (recoveryDocumentExceptions.has(relative)) continue;
  const html = await fs.readFile(file, "utf8");
  const help = html.match(/<section id="startup-help"[\s\S]*?<\/section>/)?.[0];
  if (!help?.includes(" hidden ") || !help.includes("data-nosnippet") || !help.includes('lang="ko"') || !help.includes('lang="en"')
    || !html.includes('event.target.type === "module"') || !html.includes('"worklazy:mounted"')) throw new Error(`${file} is missing independent startup recovery.`);
  if (/src=|href=|Worker|worker|chunk|청크|런타임|runtime|Error:|TypeError|stack/.test(help)) throw new Error(`${file} startup copy adds a request or exposes an exception.`);
  recoveryPages++;
}
console.log(`Static output validation passed: localized pages, hreflang metadata, self-hosted browser runtimes, ads.txt, robots.txt and sitemap.xml. Startup recovery: ${recoveryPages} documents.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
