import { VIDEO_STUDIO_PUBLIC, COMPARISON_PORT_PUBLIC, COMPARISON_TOOL_IDS, isComparisonPathPublished } from "../src/app/publicServiceConfig.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveRouteLastModifiedMap } from "./route-last-modified.mjs";
import {
  TOOL_CATEGORY,
  HOME_TOOLS,
  CATEGORY_ORDER,
  toolRoutes,
  videoChildRoutes,
  localizedRoutes,
  officeAppRoute,
  photoEditorAppRoute,
  excelPreserveRoute,
  comparePageViewRoute,
  retiredCompareRoutes,
  retiredTextMergerRoute,
} from "./static/route-catalog.mjs";
import { createContentBlocks } from "./static/content-blocks.mjs";
import { createHtmlRenderers } from "./static/html-renderers.mjs";

// Production builds use dist; bundle measurement supplies its own Vite output
// so static generation and measurement see the exact same deployment tree.
const sourceRoot = path.resolve(process.env.WORKLAZY_SOURCE_ROOT || ".");
const outputDirectory = path.resolve(process.env.WORKLAZY_STATIC_OUTPUT_DIR || path.join(sourceRoot, "dist"));
const sourceHtml = await fs.readFile(path.join(outputDirectory, "index.html"), "utf8");
const localeModulePreloads = new Map();
let assetHrefPrefix = "/assets/";
try {
  for (const name of await fs.readdir(path.join(outputDirectory, "assets"))) {
    const match = /^locale-(ko|en)-[^/]+\.js$/.exec(name);
    if (match && !localeModulePreloads.has(match[1])) localeModulePreloads.set(match[1], name);
  }
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}
if (localeModulePreloads.size) {
  const indexScript = sourceHtml.match(/(?:src|href)="([^"]*\/assets\/)index-[^"]+\.js"/);
  if (indexScript) assetHrefPrefix = indexScript[1];
}
const siteUrl = ensureTrailingSlash(process.env.VITE_SITE_URL || "https://worklazy.net/");
const languages = ["ko", "en"];
// Single operator address shared by the about, contact and privacy pages. The
// static fallback keeps it as visible text with a mailto: link; no obfuscation.
const contactEmail = "lazydevfenta@gmail.com";
const { canonicalSeoPath, getSeoDefinition, getSocialImageDefinition, toolSlugByPath } = await import("../src/app/seo.ts");
const { groupChangelogByMonth } = await import("../src/content/changelog.ts");
const { getGuideData, getGuideKeyForPath } = await import("../src/i18n/guideData.ts");
const { relatedToolsFor } = await import("../src/app/relatedTools.ts");
const routeLastModified = resolveRouteLastModifiedMap(sourceRoot);
const copyByLanguage = Object.fromEntries(await Promise.all(languages.map(async (language) => {
  const entries = await Promise.all(["common", "pages", "tools"].map(async (name) => {
    const text = await fs.readFile(path.join(sourceRoot, `src/locales/${language}/${name}.json`), "utf8");
    return [name, JSON.parse(text)];
  }));
  return [language, Object.fromEntries(entries)];
})));
const STATIC_FALLBACK_CLASS = "seo-static-fallback";

function routeLastModifiedFor(language, pathname) {
  if (pathname === "/error") return { epochSec: null, isoDate: null, rfc2822: null };
  const entry = routeLastModified.get(`${language}:${canonicalSeoPath(pathname)}`);
  if (!entry) throw new Error(`No commit-time update date recorded for ${language}${pathname}.`);
  return entry;
}

function absolute(language, route) { return new URL(`${language}/${route ? `${route}/` : ""}`, siteUrl).href; }
function ensureTrailingSlash(value) { return value.endsWith("/") ? value : `${value}/`; }

const { makePage } = createContentBlocks({
  sourceRoot,
  siteUrl,
  contactEmail,
  copyByLanguage,
  toolRoutes,
  videoChildRoutes,
  CATEGORY_ORDER,
  HOME_TOOLS,
  TOOL_CATEGORY,
  getSeoDefinition,
  getSocialImageDefinition,
  getGuideData,
  getGuideKeyForPath,
  canonicalSeoPath,
  relatedToolsFor,
  toolSlugByPath,
  isComparisonPathPublished,
  VIDEO_STUDIO_PUBLIC,
  groupChangelogByMonth,
  routeLastModifiedFor,
});

const {
  renderPage,
  renderLanding,
  renderOfficeApp,
  renderPhotoEditorApp,
  renderComparePageViewApp,
  renderExcelPreserveApp,
  renderRedirect,
  renderNotFound,
  renderRedactorPage,
  createRssFeed,
  createSitemap,
} = createHtmlRenderers({
  siteUrl,
  assetHrefPrefix,
  localeModulePreloads,
  getSocialImageDefinition,
  getSeoDefinition,
  copyByLanguage,
  routeLastModifiedFor,
  staticFallbackClass: STATIC_FALLBACK_CLASS,
  contactEmail,
});

if(!COMPARISON_PORT_PUBLIC){for(const prefix of ['',...languages])for(const id of COMPARISON_TOOL_IDS)await fs.rm(path.join(outputDirectory,prefix,'tools',id),{recursive:true,force:true});}
await fs.writeFile(path.join(outputDirectory,'comparison-publication.json'),JSON.stringify({enabled:COMPARISON_PORT_PUBLIC,tools:COMPARISON_TOOL_IDS})+'\n');
const generated = [];
for (const language of languages) {
  for (const route of localizedRoutes) {
    const page = makePage(language, route);
    const routeUrl = absolute(language, route);
    // Sitemap holds only self-canonical paths. Normalize '/' + route before compare.
    const pathnameForCanon = route ? `/${route}` : "/";
    const isSelfCanonical = canonicalSeoPath(pathnameForCanon) === pathnameForCanon;
    const isNoindexRoute = route === "error";
    const canonicalRoute = canonicalSeoPath(pathnameForCanon).replace(/^\//, "");
    const canonical = absolute(language, canonicalRoute);
    const html = route === "tools/document-redactor" ? renderRedactorPage(sourceHtml, page, canonical) : route === "tools/pdf-converter/document-to-pdf" ? renderPage(sourceHtml, page, canonical).replace("</head>", `<meta name="worklazy-office-isolation" content="document-scope" /><script>globalThis.coi={quiet:true};</script><script data-worklazy-office-isolation src="./coi-serviceworker.js"></script></head>`) : renderPage(sourceHtml, page, canonical);
    const directory = path.join(outputDirectory, language, route);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, "index.html"), html);
    // Non-canonical presets and noindex error pages stay available by direct URL.
    if (!isNoindexRoute && isSelfCanonical) generated.push({ language, route, canonical: routeUrl });
  }
}

for (const language of languages) {
  const directory = path.join(outputDirectory, language, officeAppRoute);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "index.html"), renderOfficeApp(sourceHtml, language));
}
for (const language of languages) {
  const directory = path.join(outputDirectory, language, photoEditorAppRoute);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "index.html"), renderPhotoEditorApp(sourceHtml, language));
}
for (const language of languages) {
  const directory = path.join(outputDirectory, language, excelPreserveRoute);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "index.html"), renderExcelPreserveApp(sourceHtml, language));
}
const unprefixedExcelPreserveDirectory = path.join(outputDirectory, excelPreserveRoute);
await fs.mkdir(unprefixedExcelPreserveDirectory, { recursive: true });
await fs.writeFile(path.join(unprefixedExcelPreserveDirectory, "index.html"), renderExcelPreserveApp(sourceHtml, "ko"));

if (COMPARISON_PORT_PUBLIC) {
  for (const language of languages) {
    const directory = path.join(outputDirectory, language, comparePageViewRoute);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, "index.html"), renderComparePageViewApp(sourceHtml, language));
  }
} else {
  for (const language of languages) {
    await fs.rm(path.join(outputDirectory, language, comparePageViewRoute), { recursive: true, force: true });
  }
}

await fs.writeFile(path.join(outputDirectory, "index.html"), renderLanding(sourceHtml));
await fs.writeFile(path.join(outputDirectory, "404.html"), renderNotFound(sourceHtml));

for (const route of localizedRoutes.filter(Boolean)) {
  const target = absolute("ko", route);
  const directory = path.join(outputDirectory, route);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "index.html"), renderRedirect(sourceHtml, target));
}
for (const route of retiredCompareRoutes) {
  const target = absolute("ko", "tools/document-compare");
  const directory = path.join(outputDirectory, route);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "index.html"), renderRedirect(sourceHtml, target));
  for (const language of languages) {
    const localizedDirectory = path.join(outputDirectory, language, route);
    await fs.mkdir(localizedDirectory, { recursive: true });
    await fs.writeFile(path.join(localizedDirectory, "index.html"), renderRedirect(sourceHtml, absolute(language, "tools/document-compare")));
  }
}
for (const prefix of ["", ...languages]) {
  const canonical = absolute(prefix || "ko", "tools/text-tools");
  const directory = path.join(outputDirectory, prefix, retiredTextMergerRoute);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "index.html"), renderRedirect(sourceHtml, `${canonical}?tab=merge`, canonical));
}

const officeCoiSourceText = await fs.readFile(path.join(sourceRoot, "src/lib/coi-serviceworker.js"), "utf8");
// Video Studio shares the public page contract without document-scoped COOP/COEP workers; its
// workers and FFmpeg single core are emitted once at the base-level tools/video-studio/workers and
// vendor/ffmpeg-audio paths.
const isolatedOfficeRoutes = [
  officeAppRoute,
  excelPreserveRoute,
  "tools/pdf-converter/document-to-pdf",
  ...(COMPARISON_PORT_PUBLIC ? [comparePageViewRoute] : []),
];
for (const language of languages) {
  for (const isolatedRoute of isolatedOfficeRoutes) {
    const target = path.join(outputDirectory, language, isolatedRoute, "coi-serviceworker.js");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, officeCoiSourceText);
  }
}
await fs.writeFile(path.join(unprefixedExcelPreserveDirectory, "coi-serviceworker.js"), officeCoiSourceText);
const vendorCoiTarget = path.join(outputDirectory, "vendor", "coi-serviceworker.js");
await fs.mkdir(path.dirname(vendorCoiTarget), { recursive: true });
await fs.writeFile(vendorCoiTarget, officeCoiSourceText);

await fs.writeFile(path.join(outputDirectory, "sitemap.xml"), createSitemap(generated));
await fs.writeFile(path.join(outputDirectory, "robots.txt"), `User-agent: *\nAllow: /\n\n# RSS feeds (register these in Naver SearchAdvisor):\n# ${new URL("ko/rss.xml", siteUrl).href}\n# ${new URL("en/rss.xml", siteUrl).href}\n\nSitemap: ${new URL("sitemap.xml", siteUrl).href}\n`);

// Legacy WordPress address kept as a static move page: /privacy-policy/ -> /ko/privacy/.
// Uses the same renderRedirect contract as the other legacy redirects
// (meta refresh 0, canonical to the target, noindex) and stays out of the sitemap.
for (const legacy of [{ from: "privacy-policy", target: absolute("ko", "privacy") }]) {
  const directory = path.join(outputDirectory, legacy.from);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "index.html"), renderRedirect(sourceHtml, legacy.target));
}

// RSS 2.0 language feeds. Items reuse the exact sitemap judgment: only the
// self-canonical, indexable, public entries in `generated` are included, with
// title/description taken from the same SEO source and link/guid canonical.
// No root /rss.xml: the two languages stay separate, matching the hreflang design.
// Dates come from the commit that last changed each page's own source
// (scripts/route-last-modified.mjs); the build clock is never read, so the same commit always
// produces byte-identical feeds.
for (const language of languages) {
  const items = generated
    .filter((entry) => entry.language === language)
    .map((entry) => {
      const pathname = entry.route ? `/${entry.route}` : "/";
      const definition = getSeoDefinition(language, pathname);
      return { title: definition.title, description: definition.description, link: entry.canonical, ...routeLastModifiedFor(language, pathname) };
    });
  await fs.writeFile(path.join(outputDirectory, language, "rss.xml"), createRssFeed(language, items));
}
console.log(`Generated ${generated.length} localized crawlable pages for ${siteUrl}`);
