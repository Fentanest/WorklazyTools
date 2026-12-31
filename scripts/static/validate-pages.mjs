import fs from "node:fs/promises";
import path from "node:path";
import { JSDOM } from "jsdom";
import { assertRedactorStatic } from "../redactor-static-contract.mjs";
import {
  assertStaticChangelogHtml,
  assertStaticFaqHtml,
  assertStaticPolicySectionsHtml,
  assertStaticPrivacySectionsHtml,
} from "./html-assertions.mjs";

export function createPageValidators({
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
  adsenseScriptUrl,
}) {
  async function validateLocalizedPages() {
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
        // Every output HTML carries exactly one robots meta.
        const robotsCount = (html.match(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/g) || []).length;
        if (robotsCount !== 1) throw new Error(`${filePath} must contain exactly one robots meta, found ${robotsCount}.`);
        // The shared intro sentence is removed; the page description appears once.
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
          // Video Studio is a standard public tool page (AdSense/GA allowed) with no document-scoped
          // COOP/COEP service worker or isolation markers.
          if (html.includes('name="worklazy-video-isolation"') || html.includes('data-worklazy-video-isolation')
            || html.includes("coi-serviceworker.js") || html.includes('name="worklazy-office-isolation"')
            || html.includes('name="worklazy-excel-preserve-isolation"')) {
            throw new Error(`${filePath} must not load the retired video isolation service worker.`);
          }
          if (!html.includes('name="google-adsense-account"') || !html.includes('rel="manifest"')) {
            throw new Error(`${filePath} is missing the standard public tool head contract.`);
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
        // Tool pages carry 2-4 related self-canonical links plus the parent hub link.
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
            // Related targets must pass the comparison publication judgment.
            const targetRoute = href.replace(/^\/ko\/|^\/en\//, "").replace(/\/$/, "");
            if (!isComparisonPathPublished(`/${targetRoute}`)) throw new Error(`${filePath} links to unpublished comparison route ${href}.`);
            if (canonicalParents.has(targetRoute)) throw new Error(`${filePath} links to non-canonical preset ${href}.`);
          }
        }
      }
    }
  }

  async function validateHubPages() {
    // The catalog lists all public tools; the home offers a sample and every category.
    const categoryIds = ["spreadsheets", "documents", "media", "text-data", "work", "security-share", "investment-research"];
    for (const language of ["ko", "en"]) {
      const homeTools = ["document-compare", "pre-send-check", "document-redactor", "table-extractor"].map((slug) => `tools/${slug}`);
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
        const unpublished = ["tools/office-editor/app", "tools/photo-editor/app", "tools/excel-merger/xls-preserve", "tools/document-compare/page-view", "tools/word-compare", "tools/hwp-compare", "tools/text-merger"];
        if (!VIDEO_STUDIO_PUBLIC) unpublished.push("tools/video-studio");
        if (!COMPARISON_PORT_PUBLIC) unpublished.push(...COMPARISON_TOOL_IDS.map((id) => `tools/${id}`));
        for (const route of unpublished) {
          if (fallback.includes(`${route}/`)) throw new Error(`${filePath} must not link unpublished ${route}.`);
        }
      }
    }
  }

  async function validateLandingPage() {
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
  }

  async function validateIsolatedAppPages() {
    for (const language of ["ko", "en"]) {
      const filePath = path.join("dist", language, "tools", "photo-editor", "app", "index.html");
      const html = await fs.readFile(filePath, "utf8");
      const expectedCanonical = `https://worklazy.net/${language}/tools/photo-editor/`;
      if (!html.includes('name="robots" content="noindex, nofollow"')
        || !html.includes(`<link rel="canonical" href="${expectedCanonical}" />`)
        || html.includes('rel="alternate" hreflang=')
        || html.includes("coi-serviceworker.js")
        || html.includes(adsenseScriptUrl)) {
        throw new Error(`${filePath} does not keep the photo editor workspace noindex, canonicalized to its guide, excluded from hreflang, and free of COI worker and ad code.`);
      }
    }
    for (const language of ["ko", "en"]) {
      const filePath = path.join("dist", language, "tools", "office-editor", "app", "index.html");
      const html = await fs.readFile(filePath, "utf8");
      const expectedCanonical = `https://worklazy.net/${language}/tools/office-editor/`;
      if (!html.includes('name="robots" content="noindex, nofollow"')
        || !html.includes(`<link rel="canonical" href="${expectedCanonical}" />`)
        || html.includes('rel="alternate" hreflang=')
        || html.includes('name="worklazy-office-isolation"')
        || html.includes('data-worklazy-office-isolation')
        || html.includes("coi-serviceworker.js")
        || html.includes(adsenseScriptUrl)) {
        throw new Error(`${filePath} does not keep the office workspace noindex, canonicalized to its guide, excluded from hreflang, and free of COI worker and ad code.`);
      }
      const retiredWorkerPath = path.join("dist", language, "tools", "office-editor", "app", "coi-serviceworker.js");
      if (await fs.stat(retiredWorkerPath).then(() => true, () => false)) {
        throw new Error(`${retiredWorkerPath} must not exist after office-editor/app COI removal.`);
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
        || html.includes(adsenseScriptUrl)) {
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
        || html.includes(adsenseScriptUrl)) {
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
          || html.includes(adsenseScriptUrl)) {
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
        || !unprefixedIsolationText.includes("vendor\\/libreoffice-converter")
        || !unprefixedIsolationText.includes("worklazy_coi_reload:")
        || !unprefixedIsolationText.includes("sessionStorage")) {
        throw new Error("The unprefixed XLS preservation route is missing its document-scoped preparation and asset-cache behavior.");
      }
      for (const language of ["ko", "en"]) {
        for (const isolatedRoute of [
          ["tools", "excel-merger", "xls-preserve"],
          ["tools", "pdf-converter", "document-to-pdf"],
          ...(COMPARISON_PORT_PUBLIC ? [["tools", "document-compare", "page-view"]] : []),
        ]) {
          const workerPath = path.join("dist", language, ...isolatedRoute, "coi-serviceworker.js");
          const workerText = await fs.readFile(workerPath, "utf8");
          if (!workerText.includes("vendor\\/libreoffice-converter")) {
            throw new Error(`${workerPath}: coi-serviceworker.js must cover vendor/libreoffice-converter.`);
          }
        }
      }
    }
  }

  async function validateRetiredRedirects() {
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
  }

  async function validateSitemap(sitemap) {
    // Sitemap holds only self-canonical public pages; every loc matches its HTML canonical and is not
    // noindex.
    {
      const isSelfCanonical = (route) => !canonicalParents.has(route);
      const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
      const locSet = new Set(locs);
      if (locs.length !== locSet.size) throw new Error("sitemap.xml contains duplicate locations.");
      // Non-canonical aliases and noindex error must be absent.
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
  }

  async function validateRssFeeds(sitemap) {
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
        // Compare against this language's sitemap loc set, not the whole sitemap.
        const langLocSet = new Set([...locSet].filter((loc) => loc.startsWith(`https://worklazy.net/${language}/`)));
        for (const link of itemLinks) {
          if (!langLocSet.has(link)) throw new Error(`${rssPath} item ${link} is not in the ${language} sitemap set.`);
        }
        const guids = items.map((item) => item.querySelector("guid")?.textContent?.trim() ?? "");
        if (guids.some((guid, index) => guid !== itemLinks[index])) throw new Error(`${rssPath} guid must equal the canonical item link.`);
        // Every item carries the real commit date of its page and the channel lastBuildDate is the newest
        // of them, so the same commit always produces byte-identical feeds.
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
        for (const forbidden of ["tools/pdf-editor/convert/", "tools/pdf-editor/ocr/", "tools/pdf-editor/image-to-pdf/", "tools/pdf-editor/pdf-to-image/", "/error/", "tools/office-editor/app/", "tools/photo-editor/app/", "tools/excel-merger/xls-preserve/", "tools/document-compare/page-view/", "tools/word-compare/", "tools/hwp-compare/", "tools/text-merger/"]) {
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
  }

  async function validatePolicyCopy() {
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
      // The operator address is visible plain text with a mailto: link in the static fallback (no image,
      // canvas or script obfuscation).
      const operatorEmail = "lazydevfenta@gmail.com";
      const operatorStart = language === "ko" ? "2026년 8월" : "August 2026";
      const privacyDate = language === "ko" ? "2026년 12월 31일" : "December 31, 2026";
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
  }

  async function validateStartupRecovery() {
    // Recurse through every output directory, with an explicit minimum exception
    // list. A future route or vendor HTML must not silently escape this contract.
    const recoveryDocumentExceptions = new Map([
      ["vendor/rhwp-studio/0.9.2/index.html", "RHWP snapshot owner: upstream Studio entry, validated by validate-rhwp-vendor.mjs"],
      ["vendor/rhwp-studio/0.9.2/print.html", "RHWP snapshot owner: upstream print document, validated by validate-rhwp-vendor.mjs"],
      ["naver05161fb06bc9701a23cfc09ad5773578.html", "Publishing integration owner: exact Naver site verification payload"],
      ["vendor/photocraft/0.25.0/index.html", "PhotoCraft snapshot owner: upstream entry, validated by validate-photocraft-vendor.mjs"],
      ["vendor/office-fast/1.0.0/docx/index.html", "Office-fast snapshot owner: docx iframe entry, validated by validate-office-fast-vendor.mjs"],
      ["vendor/office-fast/1.0.0/sheet/index.html", "Office-fast snapshot owner: sheet iframe entry, validated by validate-office-fast-vendor.mjs"],
      ["vendor/pptist/2.0.0/index.html", "PPTist snapshot owner: presentation iframe entry, validated by validate-pptist-vendor.mjs"],
      ["vendor/wordcraft/0.22.0/index.html", "Craft office snapshot owner: WordCraft iframe entry, validated by validate-craft-office-vendor.mjs"],
      ["vendor/gridcraft/0.20.0/index.html", "Craft office snapshot owner: GridCraft iframe entry, validated by validate-craft-office-vendor.mjs"],
      ["vendor/deckcraft/0.21.0/index.html", "Craft office snapshot owner: DeckCraft iframe entry, validated by validate-craft-office-vendor.mjs"],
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

  return {
    validateLocalizedPages,
    validateHubPages,
    validateLandingPage,
    validateIsolatedAppPages,
    validateRetiredRedirects,
    validateSitemap,
    validateRssFeeds,
    validatePolicyCopy,
    validateStartupRecovery,
  };
}
