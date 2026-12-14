import { VIDEO_DIRECT_PATHS } from "../src/features/video-studio/videoDirectPaths.ts";
import { VIDEO_STUDIO_PUBLIC, COMPARISON_PORT_PUBLIC, COMPARISON_TOOL_IDS, isComparisonToolPublished, isComparisonPathPublished } from "../src/app/publicServiceConfig.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveRouteLastModifiedMap } from "./route-last-modified.mjs";

// Production builds use dist; bundle measurement supplies its own Vite output
// so static generation and measurement see the exact same deployment tree.
const sourceRoot = path.resolve(process.env.WORKLAZY_SOURCE_ROOT || ".");
const outputDirectory = path.resolve(process.env.WORKLAZY_STATIC_OUTPUT_DIR || path.join(sourceRoot, "dist"));
const sourceHtml = await fs.readFile(path.join(outputDirectory, "index.html"), "utf8");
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
const TOOL_CATEGORY = {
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
  "document-generator": "documents",
  "pdf-converter": "documents",
  "pdf-editor": "documents",
  "document-compare": "documents",
  "pdf-compare": "documents",
  "hwp-editor": "documents",
  "office-editor": "documents",
  "video-studio": "media",
  "audio-studio": "media",
  "image-studio": "media",
  "text-tools": "text-data",
  "text-formatter": "text-data",
  "work-calculator": "work",
  "timezone-calculator": "work",
  "payroll-calculator": "work",
  "image-privacy": "security-share",
  "security-tools": "security-share",
  "qr-studio": "security-share",
  "data-converter": "spreadsheets",
};
const HOME_TOOLS = ["excel-merger", "pdf-editor", "image-studio", "text-tools"];
const CATEGORY_ORDER = ["spreadsheets", "documents", "media", "text-data", "work", "security-share", "investment-research"];

const toolRoutes = ["image-studio", "product-banner",
  "foliotrace", "market-calendar",
  "text-compare", "image-compare", "folder-compare",
  "excel-merger", "excel-compare", "excel-cleaner", "document-generator", "document-compare", "pdf-compare", "pdf-editor", "pdf-converter", "document-markdown", "hwp-editor", "office-editor", ...(VIDEO_STUDIO_PUBLIC ? ["video-studio"] : []), "audio-studio",
  "text-tools", "text-formatter", "work-calculator", "timezone-calculator", "payroll-calculator",
  "document-redactor", "image-privacy", "security-tools", "qr-studio", "qr-studio/bulk", "data-converter",
].filter(id=>isComparisonToolPublished(id));
const pdfRoutes = ["pdf-converter/image-to-pdf", "pdf-converter/pdf-to-image", "pdf-converter/document-to-pdf", "pdf-converter/pdf-to-document", "pdf-converter/pdf-to-document/ocr", "pdf-editor/image-to-pdf", "pdf-editor/pdf-to-image", "pdf-editor/convert", "pdf-editor/finish", "pdf-editor/page-numbers", "pdf-editor/header-footer", "pdf-editor/watermark", "pdf-editor/stamp"];
const pageRoutes = ["about", "changelog", "privacy", "terms", "contact", "licenses"];
const videoChildRoutes = VIDEO_STUDIO_PUBLIC ? VIDEO_DIRECT_PATHS.slice(1).map(route => route.slice(1)) : [];
const coreDirectRoutes = ["tools/pdf-editor/merge", "tools/pdf-editor/split", "tools/pdf-editor/delete", "tools/pdf-editor/rotate", "tools/pdf-editor/ocr", "tools/image-studio/resize", "tools/image-studio/mosaic", "tools/image-studio/watermark", "tools/audio-studio/trim"];
const localizedRoutes = [...coreDirectRoutes, ...videoChildRoutes,"", "tools", ...toolRoutes.map((slug) => `tools/${slug}`), ...pdfRoutes.map((slug) => `tools/${slug}`), ...pageRoutes, "error"];
const videoRoute = "tools/video-studio";
const officeAppRoute = "tools/office-editor/app";
const excelPreserveRoute = "tools/excel-merger/xls-preserve";
const comparePageViewRoute = "tools/document-compare/page-view";
const retiredCompareRoutes = ["tools/word-compare", "tools/hwp-compare"];
const retiredTextMergerRoute = "tools/text-merger";

if(!COMPARISON_PORT_PUBLIC){for(const prefix of ['',...languages])for(const id of COMPARISON_TOOL_IDS)await fs.rm(path.join(outputDirectory,prefix,'tools',id),{recursive:true,force:true});}
await fs.writeFile(path.join(outputDirectory,'comparison-publication.json'),JSON.stringify({enabled:COMPARISON_PORT_PUBLIC,tools:COMPARISON_TOOL_IDS})+'\n');
const generated = [];
for (const language of languages) {
  for (const route of localizedRoutes) {
    const page = makePage(language, route);
    const routeUrl = absolute(language, route);
    // S1: sitemap holds only self-canonical paths. Normalize '/' + route before compare (T4).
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

const officeCoiSourceText = await fs.readFile(path.join(sourceRoot, "src/features/office-editor/office_coi_serviceworker.js"), "utf8");
if (VIDEO_STUDIO_PUBLIC) {
  const coiSource = path.join(sourceRoot, "node_modules/coi-serviceworker/coi-serviceworker.min.js");
  const coiSourceText = await fs.readFile(coiSource, "utf8");
  const credentiallessCoiSource = coiSourceText.replace("let coepCredentialless=!1;", "let coepCredentialless=!0;");
  if (credentiallessCoiSource === coiSourceText) throw new Error("Unable to configure the video isolation service worker for credentialless subresources.");
  for (const language of languages) {
    for (const assetDirectory of ["workers", "runtime"]) {
      const source = path.join(outputDirectory, videoRoute, assetDirectory);
      const target = path.join(outputDirectory, language, videoRoute, assetDirectory);
      await fs.cp(source, target, { recursive: true });
    }
  }
  for (const language of [...languages, "legacy"]) {
    const target = language === "legacy"
      ? path.join(outputDirectory, videoRoute, "coi-serviceworker.js")
      : path.join(outputDirectory, language, videoRoute, "coi-serviceworker.js");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, credentiallessCoiSource);
  }
}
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
// R1 (revised): dates come from the commit that last changed each page's own
// source (scripts/route-last-modified.mjs); the build clock is never read, so
// the same commit always produces byte-identical feeds.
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

function makePage(language, route) {
  const pathname = route ? `/${route}` : "/";
  const definition = getSeoDefinition(language, pathname);
  const socialImage = getSocialImageDefinition(language, pathname);

  const parentPath = Object.hasOwn(toolSlugByPath, pathname)
    ? pathname
    : Object.keys(toolSlugByPath).find((target) => pathname.startsWith(target + "/"));
  const copy = copyByLanguage[language].pages[route];
  let blocks = copy ? policyBlocks(language, route, copy) : [];
  if (parentPath) {
    const guideKey = getGuideKeyForPath(toolSlugByPath[parentPath], pathname);
    const guide = getGuideData(language, guideKey);
    const pathBlocks = guide.pathBlocks?.[pathname];
    blocks = pathBlocks?.length || canonicalSeoPath(pathname) !== pathname ? pathBlocks ?? [] : guide.blocks;
  }

  return {
    language,
    route,
    title: definition.title,
    description: definition.description,
    heading: copy?.title ?? definition.title.split(/\s(?:\||—|-)\s/)[0],
    intro: copy?.description ?? definition.description,
    date: route === "terms" || route === "privacy" ? copy.date : null,
    dateModified: routeLastModifiedFor(language, pathname).isoDate,
    application: definition.application?.name ?? null,
    highlights: definition.application?.featureList ?? [],
    faq: definition.faq ?? [],
    blocks,
    related: relatedLinkItems(language, pathname),
    hub: route === "" ? homeBody(language) : route === "tools" ? catalogBody(language) : "",
    socialImage,
  };
}

function policyBlocks(language, route, copy) {
  switch (route) {
    case "about": {
      // The operating section is the last about.sections entry; it carries the
      // changelog link so the static HTML keeps the same destinations as React.
      const sections = copy.sections.map((section, index) => index === copy.sections.length - 1
        ? { ...section, link: { href: `/${language}/changelog/`, label: copy.changelogAction } }
        : section);
      return [
        { title: copy.localTitle, paragraphs: [copy.localDescription] },
        { title: copy.privacyTitle, paragraphs: [copy.items.uploadDescription, copy.items.accountDescription, copy.items.transparentDescription] },
        ...sections,
        { title: copy.appearanceTitle, paragraphs: [copy.appearanceDescription] },
      ];
    }
    case "contact":
      return [
        { title: copy.githubTitle, paragraphs: [copy.githubDescription], link: { href: copy.githubUrl, label: copy.githubAction } },
        { title: copy.emailTitle, paragraphs: [copy.emailDescription], link: { href: `mailto:${contactEmail}`, label: copy.emailAddress } },
        { title: copy.ideaTitle, paragraphs: [copy.ideaDescription] },
        { title: copy.privacyTitle, paragraphs: [copy.privacyDescription] },
        { title: copy.operatorTitle, paragraphs: [copy.operatorDescription], items: copy.operatorItems, link: { href: `/${language}/changelog/`, label: copy.changelogAction } },
        { title: copy.reportTitle, paragraphs: [copy.reportDescription], items: copy.reportItems, ordered: true },
      ];
    case "terms":
      return [...copy.sections, { title: copy.backupTitle, paragraphs: [copy.backupText] }, { title: copy.verifyTitle, paragraphs: [copy.verifyText] }];
    case "privacy":
      return [...copy.sections, { title: copy.cleanerRecipes.title, paragraphs: [copy.cleanerRecipes.description] }];
    case "licenses":
      return [
        { title: copy.summaryTitle, paragraphs: [copy.summary] },
        { title: copy.ownTitle, paragraphs: copy.own, link: { href: new URL("legal/worklazy-license.txt", siteUrl).href, label: copy.ownLink } },
        { title: copy.brandTitle, paragraphs: [copy.brand] },
        { title: copy.thirdTitle, paragraphs: [copy.third], link: { href: new URL("legal/third-party-licenses.txt", siteUrl).href, label: copy.thirdLink } },
        ...copyByLanguage.ko.pages.licenses.libraries.map((library) => ({
          title: library.name,
          paragraphs: [language === "ko" ? `${library.purpose} · ${library.license}` : library.license],
          link: { href: library.url, label: copy.sourceLink },
        })),
        { title: copy.ffmpegTitle, paragraphs: [copy.ffmpeg] },
      ];
    case "changelog":
      return changelogBlocks(language);
  }
}

// Crawlers read the whole release history without JavaScript, in the same order
// and wording as the React page.
function changelogBlocks(language) {
  const { entries } = JSON.parse(readFileSync(path.join(sourceRoot, `src/content/changelog.${language}.json`), "utf8"));
  const copy = copyByLanguage[language].pages.changelog;
  return groupChangelogByMonth(entries, language).map((month) => ({
    title: month.label,
    entries: month.entries.map((entry) => ({
      date: entry.date,
      category: copy.categories[entry.category],
      title: entry.title,
      summary: entry.summary,
      href: entry.toolPath ? `/${language}${entry.toolPath}/` : null,
      linkLabel: copy.openTool,
    })),
  }));
}

function linkTitle(language, targetPath) {
  const toolsJson = copyByLanguage[language].tools;
  const topSlug = targetPath.split("/")[2];
  if (targetPath === `/tools/${topSlug}` && toolsJson.items?.[topSlug]?.title) return toolsJson.items[topSlug].title;
  const definition = getSeoDefinition(language, targetPath);
  return definition.title.split(/\s(?:\||—|-)\s/)[0];
}

function linkDescription(language, targetPath) {
  return getSeoDefinition(language, targetPath).description;
}

function relatedLinkItems(language, pathname) {
  const canonical = canonicalSeoPath(pathname);
  const candidates = [...relatedToolsFor(pathname)];
  if (canonical !== pathname) candidates.push(...relatedToolsFor(canonical));
  const publishedCandidates = (paths) => [...new Set(paths.map(canonicalSeoPath))]
    .filter((target) => target !== pathname)
    // I4: related links pass the same publication judgment as the static pages.
    .filter((target) => isComparisonPathPublished(target))
    .filter((target) => {
      if (!VIDEO_STUDIO_PUBLIC && target.startsWith("/tools/video-studio")) return false;
      if (target === "/tools/office-editor/app" || target === "/tools/excel-merger/xls-preserve" || target === "/tools/document-compare/page-view") return false;
      if (target === "/tools/word-compare" || target === "/tools/hwp-compare") return false;
      return true;
    });
  const direct = publishedCandidates(candidates);
  // Consolidation can leave two formerly distinct links pointing at one tool.
  const related = direct.length < 2 ? publishedCandidates([...direct, ...direct.flatMap(relatedToolsFor)]) : direct;
  return related
    .slice(0, 4)
    .map((target) => ({ href: `/${language}${target}/`, title: linkTitle(language, target), description: linkDescription(language, target) }));
}

function hubLinkGroups(language) {
  const toolsJson = copyByLanguage[language].tools;
  const groups = [];
  for (const categoryId of CATEGORY_ORDER) {
    const category = toolsJson.categories?.[categoryId];
    if (!category) continue;
    const items = [...toolRoutes, ...videoChildRoutes.map((route) => route.slice("tools/".length))]
      .filter((slug) => TOOL_CATEGORY[slug.split("/")[0]] === categoryId)
      .map((slug) => {
        const target = `/tools/${slug}`;
        if (canonicalSeoPath(target) !== target) return null;
        return { href: `/${language}${target}/`, title: toolsJson.items?.[slug]?.title ?? linkTitle(language, target), description: toolsJson.items?.[slug]?.description ?? linkDescription(language, target) };
      })
      .filter(Boolean);
    if (items.length) groups.push({ category: category.label, items });
  }
  return groups;
}

function catalogBody(language) {
  return hubLinkGroups(language).map((group) => `<section><h2>${escapeHtml(group.category)}</h2>${renderToolList(group.items)}</section>`).join("");
}

function homeBody(language) {
  const { home } = copyByLanguage[language].common;
  const { categories, items } = copyByLanguage[language].tools;
  const steps = ["select", "process", "save"].map((step) =>
    `<li><strong>${escapeHtml(home.steps[`${step}Title`].replace(/^\d+\.\s*/, ""))}</strong> ${escapeHtml(home.steps[`${step}Description`])}</li>`).join("");
  return [
    `<section><h2>${escapeHtml(home.localTitle)}</h2><p>${escapeHtml(home.localDescription)}</p></section>`,
    `<section><h2>${escapeHtml(home.howTitle)}</h2><ol>${steps}</ol></section>`,
    `<section><h2>${escapeHtml(home.availableTitle)}</h2>${renderToolList(HOME_TOOLS.map((slug) => ({
      href: `/${language}/tools/${slug}/`,
      title: items[slug].title,
      description: items[slug].description,
    })))}</section>`,
    `<section><h2>${escapeHtml(home.scenariosLabel)}</h2><ul>${CATEGORY_ORDER.map((category) =>
      `<li><a href="/${language}/tools/?category=${category}">${escapeHtml(categories[category].label)}</a></li>`).join("")}</ul><p><a href="/${language}/tools/">${escapeHtml(home.browse)}</a></p></section>`,
  ].join("");
}

function renderToolList(items) {
  return `<ul>${items.map((item) => `<li><a href="${escapeHtml(item.href)}">${escapeHtml(item.title)}</a> - ${escapeHtml(item.description)}</li>`).join("")}</ul>`;
}

function renderPage(template, page, canonical) {
  const alternateKo = absolute("ko", page.route);
  const alternateEn = absolute("en", page.route);
  const image = new URL(page.socialImage.path, siteUrl).href;
  const locale = page.language === "ko" ? "ko_KR" : "en_US";
  const inLanguage = page.language === "ko" ? "ko-KR" : "en-US";
  const structuredData = [{ "@context": "https://schema.org", "@type": page.route ? "WebPage" : "WebSite", name: page.title, description: page.description, url: canonical, inLanguage, image, ...(page.dateModified ? { dateModified: page.dateModified } : {}) }];
  if (page.application) structuredData.push({ "@context": "https://schema.org", "@type": "WebApplication", name: page.application, description: page.description, url: canonical, applicationCategory: "BusinessApplication", operatingSystem: "Any", featureList: page.highlights ?? [], offers: { "@type": "Offer", price: "0", priceCurrency: "KRW" } });
  if (page.faq?.length) structuredData.push({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: page.faq.map((item) => ({ "@type": "Question", name: item.question, acceptedAnswer: { "@type": "Answer", text: item.answer } })) });
  const head = [
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<link rel="alternate" hreflang="ko" href="${escapeHtml(alternateKo)}" />`,
    `<link rel="alternate" hreflang="en" href="${escapeHtml(alternateEn)}" />`,
    `<link rel="alternate" hreflang="x-default" href="${escapeHtml(alternateEn)}" />`,
    `<link rel="alternate" type="application/rss+xml" title="Worklazy Tools (${page.language})" href="${escapeHtml(new URL(`${page.language}/rss.xml`, siteUrl).href)}" />`,
    `<meta property="og:locale" content="${locale}" />`,
    `<meta property="og:locale:alternate" content="${page.language === "ko" ? "en_US" : "ko_KR"}" />`,
    `<meta property="og:type" content="website" />`, `<meta property="og:site_name" content="Worklazy Tools" />`,
    `<meta property="og:title" content="${escapeHtml(page.title)}" />`, `<meta property="og:description" content="${escapeHtml(page.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`, `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:secure_url" content="${escapeHtml(image)}" />`, `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="1200" />`, `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${escapeHtml(page.socialImage.alt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`, `<meta name="twitter:title" content="${escapeHtml(page.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(page.description)}" />`, `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    `<meta name="twitter:image:alt" content="${escapeHtml(page.socialImage.alt)}" />`,
    `<script id="worklazy-route-jsonld" type="application/ld+json">${JSON.stringify(structuredData)}</script>`,
    ...(VIDEO_STUDIO_PUBLIC && VIDEO_DIRECT_PATHS.includes(`/${page.route}`) ? [`<meta name="worklazy-video-isolation" content="document-scope" />`, `<script>globalThis.coi={quiet:true,coepCredentialless:()=>true};</script>`, `<script data-worklazy-video-isolation src="${page.route === videoRoute ? "./" : "../"}coi-serviceworker.js"></script>`] : []),
  ].join("\n    ");
  // B3: robots meta is replaced (single), not appended.
  const robotsReplacement = page.route === "error"
    ? '<meta name="robots" content="noindex" />'
    : '<meta name="robots" content="index, follow, max-image-preview:large" />';
  return template.replace(/<html[^>]*>/, `<html lang="${page.language}">`).replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(page.title)}</title>`).replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/>/, `<meta name="description" content="${escapeHtml(page.description)}" />`).replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, robotsReplacement).replace("</head>", `    ${head}\n  </head>`).replace('<div id="root"></div>', `<div id="root">${staticBody(page)}</div>`);
}

function renderLanding(template) {
  template = template.replace('<body>', '<body data-worklazy-language-landing>');
  const title = "Worklazy";
  const description = "설치 없이 엑셀·PDF·문서·이미지 작업하는 무료 도구. Free browser tools for everyday work.";
  const socialImage = getSocialImageDefinition("en", "/");
  const image = new URL(socialImage.path, siteUrl).href;
  const head = [
    `<link rel="canonical" href="${escapeHtml(siteUrl)}" />`,
    `<link rel="alternate" hreflang="ko" href="${absolute("ko", "")}" />`,
    `<link rel="alternate" hreflang="en" href="${absolute("en", "")}" />`,
    `<link rel="alternate" hreflang="x-default" href="${absolute("en", "")}" />`,
    `<link rel="alternate" type="application/rss+xml" title="Worklazy Tools (ko)" href="${escapeHtml(new URL("ko/rss.xml", siteUrl).href)}" />`,
    `<link rel="alternate" type="application/rss+xml" title="Worklazy Tools (en)" href="${escapeHtml(new URL("en/rss.xml", siteUrl).href)}" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta property="og:locale:alternate" content="ko_KR" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Worklazy Tools" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(siteUrl)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:secure_url" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:type" content="${socialImage.type}" />`,
    `<meta property="og:image:width" content="${socialImage.width}" />`,
    `<meta property="og:image:height" content="${socialImage.height}" />`,
    `<meta property="og:image:alt" content="${escapeHtml(socialImage.alt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    `<meta name="twitter:image:alt" content="${escapeHtml(socialImage.alt)}" />`,
  ].join("\n    ");
  const content = ["en", "ko"].map((language) => {
    const { landing } = copyByLanguage[language].common;
    const { intro } = landing;
    return `<section lang="${language}"><h2>${escapeHtml(intro.title)}</h2><p>${escapeHtml(intro.description)}</p><p>${escapeHtml(intro.local)}</p><ul>${intro.categories.map((category) => `<li>${escapeHtml(category)}</li>`).join("")}</ul><p><a href="/${language}/">${escapeHtml(intro.home)}</a> · <a href="/${language}/tools/">${escapeHtml(intro.tools)}</a></p></section>`;
  }).join("");
  return template.replace(/<html[^>]*>/, '<html lang="en">').replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`).replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/>/, `<meta name="description" content="${escapeHtml(description)}" />`).replace("</head>", `    ${head}\n  </head>`).replace('<div id="root"></div>', `<div id="root"><main class="seo-static-fallback"><p class="eyebrow">WORKLAZY TOOLS</p><h1>Choose your language<br><span lang="ko">언어를 선택하세요</span></h1><p><a href="/en/">Continue in English</a> · <a href="/ko/">한국어로 계속</a></p>${content}</main></div>`);
}

function renderOfficeApp(template, language) {
  const isKo = language === "ko";
  const title = isKo ? "브라우저 오피스 편집 작업 화면 | Worklazy Tools" : "Browser Office Editor Workspace | Worklazy Tools";
  const canonical = absolute(language, "tools/office-editor");
  const head = [
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta name="worklazy-office-isolation" content="document-scope" />`,
    `<script>globalThis.coi={quiet:true};</script>`,
    `<script data-worklazy-office-isolation src="./coi-serviceworker.js"></script>`,
  ].join("\n    ");
  return template
    .replace(/<html[^>]*>/, `<html lang="${language}">`)
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, nofollow" />')
    .replace("</head>", `    ${head}\n  </head>`)
    .replace('<div id="root"></div>', `<div id="root"><main class="seo-static-fallback"><h1>${escapeHtml(isKo ? "오피스 편집 작업 화면을 준비하는 중" : "Preparing the office editor workspace")}</h1></main></div>`);
}

function renderComparePageViewApp(template, language) {
  const isKo = language === "ko";
  const title = isKo ? "문서 비교 원본 쪽 보기 | Worklazy Tools" : "Document Comparison Original Page View | Worklazy Tools";
  const canonical = absolute(language, "tools/document-compare");
  const head = [
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta name="worklazy-office-isolation" content="document-scope" />`,
    `<script>globalThis.coi={quiet:true};</script>`,
    `<script data-worklazy-office-isolation src="./coi-serviceworker.js"></script>`,
  ].join("\n    ");
  return template
    .replace(/<html[^>]*>/, `<html lang="${language}">`)
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, nofollow" />')
    .replace("</head>", `    ${head}\n  </head>`)
    .replace('<div id="root"></div>', `<div id="root"><main class="seo-static-fallback"><h1>${escapeHtml(isKo ? "문서 비교 원본 쪽 보기 준비 중" : "Preparing document comparison original page view")}</h1></main></div>`);
}

function renderExcelPreserveApp(template, language) {
  const isKo = language === "ko";
  const title = isKo ? "XLS 수식·서식 보존 병합 | Worklazy Tools" : "Preserve XLS Formulas & Formatting | Worklazy Tools";
  const description = isKo
    ? "XLS를 호환 XLSX 구조로 변환해 수식과 일반 셀 서식을 보존한 뒤 브라우저에서 병합합니다."
    : "Convert XLS files to compatible XLSX structures to preserve formulas and common cell formatting before merging in your browser.";
  const canonical = absolute(language, "tools/excel-merger");
  const head = [
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<meta name="worklazy-excel-preserve-isolation" content="document-scope" />`,
    `<script>globalThis.coi={quiet:true};</script>`,
    `<script data-worklazy-excel-preserve-isolation src="./coi-serviceworker.js"></script>`,
  ].join("\n    ");
  return template
    .replace(/<html[^>]*>/, `<html lang="${language}">`)
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, nofollow" />')
    .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/>/, "")
    .replace("</head>", `    ${head}\n  </head>`)
    .replace('<div id="root"></div>', `<div id="root"><main class="seo-static-fallback"><h1>${escapeHtml(isKo ? "XLS 수식·서식 보존 병합을 준비하는 중" : "Preparing XLS formula and formatting preservation")}</h1></main></div>`);
}

function renderRedirect(template, target, canonical = target) {
  const scriptTarget = JSON.stringify(target);
  const redirectUrl = new URL(target).search ? scriptTarget : `${scriptTarget}+location.search+location.hash`;
  // B3: replace the template robots meta instead of appending a second one.
  return template.replace(/<title>[\s\S]*?<\/title>/, "<title>Redirecting | Worklazy Tools</title>").replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, follow" />').replace("</head>", `<link rel="canonical" href="${escapeHtml(canonical)}" /><meta http-equiv="refresh" content="0;url=${escapeHtml(target)}" /><script>location.replace(${redirectUrl});</script></head>`).replace('<div id="root"></div>', `<div id="root"><p><a href="${escapeHtml(target)}">Continue</a></p></div>`);
}

function renderNotFound(template) {
  return template
    .replace(/<title>[\s\S]*?<\/title>/, "<title>Page not found | Worklazy Tools</title>")
    .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, nofollow" />');
}

function staticBody(page) {
  const isKo = page.language === "ko";
  // S6 (T5): keep the page description once; the shared intro sentence is removed.
  const sections = (page.highlights ?? []).map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  const blocks = page.blocks.map((item) => {
    const tag = item.ordered ? "ol" : "ul";
    const paragraphs = (item.paragraphs ?? []).map((p) => `<p>${linkifyContactEmail(escapeHtml(p))}</p>`).join("");
    const list = item.items?.length ? `<${tag}>${item.items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</${tag}>` : "";
    const entries = item.entries?.length
      ? `<ul>${item.entries.map((entry) => `<li><time dateTime="${escapeHtml(entry.date)}">${escapeHtml(entry.date)}</time> · ${escapeHtml(entry.category)} · <strong>${escapeHtml(entry.title)}</strong> — ${escapeHtml(entry.summary)}${entry.href ? ` <a href="${escapeHtml(entry.href)}">${escapeHtml(entry.linkLabel)}</a>` : ""}</li>`).join("")}</ul>`
      : "";
    const link = item.link ? `<p><a href="${escapeHtml(item.link.href)}">${escapeHtml(item.link.label)}</a></p>` : "";
    return `<h2>${escapeHtml(item.title)}</h2>${paragraphs}${list}${entries}${link}`;
  }).join("");
  const faq = (page.faq ?? []).map((item) => `<h3>${escapeHtml(item.question)}</h3><p>${escapeHtml(item.answer)}</p>`).join("");
  // S7/B1: tool pages end with 2-4 related tools plus the parent hub link.
  const related = (page.related?.length ? `<section><h2>${isKo ? "관련 도구" : "Related tools"}</h2><ul>${page.related.map((item) => `<li><a href="${escapeHtml(item.href)}">${escapeHtml(item.title)}</a> - ${escapeHtml(item.description)}</li>`).join("")}</ul></section>` : "")
    + ((page.route && page.route !== "" && page.route !== "tools" && page.route !== "error") ? `<p><a href="/${page.language}/tools/">${isKo ? "모든 도구 보기" : "Browse all tools"}</a></p>` : "");
  return `<main class="seo-static-fallback"><nav aria-label="${isKo ? "주요 페이지" : "Primary pages"}"><a href="/${page.language}/">${isKo ? "홈" : "Home"}</a><a href="/${page.language}/tools/">${isKo ? "모든 도구" : "All tools"}</a></nav><p class="eyebrow">WORKLAZY TOOLS</p><h1>${escapeHtml(page.heading)}</h1><p>${escapeHtml(page.intro)}</p>${page.date ? `<p>${escapeHtml(page.date)}</p>` : ""}${sections ? `<ul>${sections}</ul>` : ""}${blocks}${faq ? `<section><h2>${isKo ? "자주 묻는 질문" : "Frequently asked questions"}</h2>${faq}</section>` : ""}${related}${page.hub}</main>`;
}

function createRssFeed(language, items) {
  const home = absolute(language, "");
  const channelDescription = getSeoDefinition(language, "/").description;
  const lastBuildDate = new Date(Math.max(...items.map(({ epochSec }) => epochSec)) * 1000).toUTCString();
  const rows = items.map(({ title, description, link, rfc2822 }) =>
    `    <item><title>${escapeXml(title)}</title><link>${escapeXml(link)}</link><guid>${escapeXml(link)}</guid><pubDate>${escapeXml(rfc2822)}</pubDate><description>${escapeXml(description)}</description></item>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n  <channel>\n    <title>${escapeXml(`Worklazy Tools (${language})`)}</title>\n    <link>${escapeXml(home)}</link>\n    <description>${escapeXml(channelDescription)}</description>\n    <language>${language === "ko" ? "ko-kr" : "en-us"}</language>\n    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>\n${rows}\n  </channel>\n</rss>\n`;
}

function createSitemap(entries) {
  const byRoute = new Map(entries.map((entry) => [`${entry.language}:${entry.route}`, entry.canonical]));
  const rows = entries.map(({ language, route, canonical }) => {
    const ko = byRoute.get(`ko:${route}`) ?? absolute("ko", "tools");
    const en = byRoute.get(`en:${route}`) ?? absolute("en", "tools");
    const lastmod = routeLastModifiedFor(language, route ? `/${route}` : "/").isoDate;
    return `  <url><loc>${escapeXml(canonical)}</loc><lastmod>${lastmod}</lastmod><xhtml:link rel="alternate" hreflang="ko" href="${escapeXml(ko)}"/><xhtml:link rel="alternate" hreflang="en" href="${escapeXml(en)}"/><xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(en)}"/></url>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${rows}\n</urlset>\n`;
}

function routeLastModifiedFor(language, pathname) {
  if (pathname === "/error") return { epochSec: null, isoDate: null, rfc2822: null };
  const entry = routeLastModified.get(`${language}:${canonicalSeoPath(pathname)}`);
  if (!entry) throw new Error(`No commit-time update date recorded for ${language}${pathname}.`);
  return entry;
}

function absolute(language, route) { return new URL(`${language}/${route ? `${route}/` : ""}`, siteUrl).href; }
function ensureTrailingSlash(value) { return value.endsWith("/") ? value : `${value}/`; }
function escapeHtml(value) { return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
// The address is plain text in the locale JSON. Link the escaped copy so the
// paragraph textContent stays byte-identical to the source string.
function linkifyContactEmail(escapedHtml) { return escapedHtml.split(contactEmail).join(`<a href="mailto:${contactEmail}">${contactEmail}</a>`); }
function escapeXml(value) { return escapeHtml(value).replaceAll("'", "&apos;"); }

function renderRedactorPage(template, page, canonical) {
  let html = renderPage(template, page, canonical)
    .replace(/<link\s+rel="manifest"[^>]*>/g, '');
  const hashes = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter(([, attrs]) => !/\bsrc=|application\/ld\+json/.test(attrs))
    .map(([, , text]) => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'");
  const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map(([, text]) => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'");
  const policy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' https://pagead2.googlesyndication.com https://www.googletagmanager.com https://wcs.pstatic.net " + hashes.join(' ') +
    "; style-src 'self' " + styles.join(' ') + "; style-src-attr 'none'; connect-src 'self' https://www.googletagmanager.com https://www.google-analytics.com https://region1.google-analytics.com https://pagead2.googlesyndication.com https://wcs.naver.com; img-src 'self' blob: data: https://www.google-analytics.com https://region1.google-analytics.com https://pagead2.googlesyndication.com https://wcs.naver.com; font-src 'self' blob:; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; frame-src https://ads-partners.coupang.com https://googleads.g.doubleclick.net https://tpc.googlesyndication.com; form-action 'none'; base-uri 'self'";
  return html.replace(/<head>/, '<head>\n<meta http-equiv="Content-Security-Policy" content="' + policy + '" />\n<meta name="worklazy-redactor-isolation" content="document-scope" />');
}
