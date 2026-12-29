import { createHash } from "node:crypto";

export function escapeHtml(value) { return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
export function escapeXml(value) { return escapeHtml(value).replaceAll("'", "&apos;"); }

export function createHtmlRenderers({
  siteUrl,
  assetHrefPrefix,
  localeModulePreloads,
  getSocialImageDefinition,
  getSeoDefinition,
  copyByLanguage,
  routeLastModifiedFor,
  staticFallbackClass,
  contactEmail,
}) {
  function languageModulePreload(language) {
    const name = localeModulePreloads.get(language);
    return name ? `<link rel="modulepreload" crossorigin href="${escapeHtml(`${assetHrefPrefix}${name}`)}" />` : "";
  }

  function absolute(language, route) { return new URL(`${language}/${route ? `${route}/` : ""}`, siteUrl).href; }
  // The address is plain text in the locale JSON. Link the escaped copy so the
  // paragraph textContent stays byte-identical to the source string.
  function linkifyContactEmail(escapedHtml) { return escapedHtml.split(contactEmail).join(`<a href="mailto:${contactEmail}">${contactEmail}</a>`); }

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
    ].join("\n    ");
    // Robots meta is replaced (single), not appended.
    const robotsReplacement = page.route === "error"
      ? '<meta name="robots" content="noindex" />'
      : '<meta name="robots" content="index, follow, max-image-preview:large" />';
    const preload = languageModulePreload(page.language);
    const withManifest = page.language === "en"
      ? template.replace(/(<link\s+rel="manifest"\s+href=")([^"]*)(")/, (_match, start, href, end) => `${start}${href.replace(/site\.webmanifest$/, "site-en.webmanifest")}${end}`)
      : template;
    return withManifest.replace(/<html[^>]*>/, `<html lang="${page.language}">`).replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(page.title)}</title>`).replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/>/, `<meta name="description" content="${escapeHtml(page.description)}" />`).replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, robotsReplacement).replace("</head>", `    ${head}${preload ? `\n    ${preload}` : ""}\n  </head>`).replace('<div id="root"></div>', `<div id="root">${staticBody(page)}</div>`);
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
    return template.replace(/<html[^>]*>/, '<html lang="en">').replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`).replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/>/, `<meta name="description" content="${escapeHtml(description)}" />`).replace("</head>", `    ${head}\n  </head>`).replace('<div id="root"></div>', `<div id="root"><main class="${staticFallbackClass}"><p class="eyebrow">WORKLAZY TOOLS</p><h1>Choose your language<br><span lang="ko">언어를 선택하세요</span></h1><p><a href="/en/">Continue in English</a> · <a href="/ko/">한국어로 계속</a></p>${content}</main></div>`);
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
      languageModulePreload(language),
    ].filter(Boolean).join("\n    ");
    return template
      .replace(/<html[^>]*>/, `<html lang="${language}">`)
      .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
      .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, nofollow" />')
      .replace("</head>", `    ${head}\n  </head>`)
      .replace('<div id="root"></div>', `<div id="root"><main class="${staticFallbackClass}"><h1>${escapeHtml(isKo ? "오피스 편집 작업 화면을 준비하는 중" : "Preparing the office editor workspace")}</h1></main></div>`);
  }

  function renderPhotoEditorApp(template, language) {
    const isKo = language === "ko";
    const title = isKo ? "레이어 사진 편집기 작업 화면 | Worklazy Tools" : "Layered Photo Editor Workspace | Worklazy Tools";
    const canonical = absolute(language, "tools/photo-editor");
    const head = [
      `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
      languageModulePreload(language),
    ].filter(Boolean).join("\n    ");
    return template
      .replace(/<html[^>]*>/, `<html lang="${language}">`)
      .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
      .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, nofollow" />')
      .replace("</head>", `    ${head}\n  </head>`)
      .replace('<div id="root"></div>', `<div id="root"><main class="${staticFallbackClass}"><h1>${escapeHtml(isKo ? "레이어 사진 편집기 작업 화면을 준비하는 중" : "Preparing the layered photo editor workspace")}</h1></main></div>`);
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
      languageModulePreload(language),
    ].filter(Boolean).join("\n    ");
    return template
      .replace(/<html[^>]*>/, `<html lang="${language}">`)
      .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
      .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, nofollow" />')
      .replace("</head>", `    ${head}\n  </head>`)
      .replace('<div id="root"></div>', `<div id="root"><main class="${staticFallbackClass}"><h1>${escapeHtml(isKo ? "문서 비교 원본 쪽 보기 준비 중" : "Preparing document comparison original page view")}</h1></main></div>`);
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
      languageModulePreload(language),
    ].filter(Boolean).join("\n    ");
    return template
      .replace(/<html[^>]*>/, `<html lang="${language}">`)
      .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
      .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, nofollow" />')
      .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/>/, "")
      .replace("</head>", `    ${head}\n  </head>`)
      .replace('<div id="root"></div>', `<div id="root"><main class="${staticFallbackClass}"><h1>${escapeHtml(isKo ? "XLS 수식·서식 보존 병합을 준비하는 중" : "Preparing XLS formula and formatting preservation")}</h1></main></div>`);
  }

  function renderRedirect(template, target, canonical = target) {
    const scriptTarget = JSON.stringify(target);
    const redirectUrl = new URL(target).search ? scriptTarget : `${scriptTarget}+location.search+location.hash`;
    // Replace the template robots meta instead of appending a second one.
    return template.replace(/<title>[\s\S]*?<\/title>/, "<title>Redirecting | Worklazy Tools</title>").replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, follow" />').replace("</head>", `<link rel="canonical" href="${escapeHtml(canonical)}" /><meta http-equiv="refresh" content="0;url=${escapeHtml(target)}" /><script>location.replace(${redirectUrl});</script></head>`).replace('<div id="root"></div>', `<div id="root"><p><a href="${escapeHtml(target)}">Continue</a></p></div>`);
  }

  function renderNotFound(template) {
    return template
      .replace(/<title>[\s\S]*?<\/title>/, "<title>Page not found | Worklazy Tools</title>")
      .replace(/<meta\s+name="robots"\s+content="[^"]*"\s*\/>/, '<meta name="robots" content="noindex, nofollow" />');
  }

  function staticBody(page) {
    const isKo = page.language === "ko";
    // Keep the page description once; the shared intro sentence is removed.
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
    // Tool pages end with 2-4 related tools plus the parent hub link.
    const related = (page.related?.length ? `<section><h2>${isKo ? "관련 도구" : "Related tools"}</h2><ul>${page.related.map((item) => `<li><a href="${escapeHtml(item.href)}">${escapeHtml(item.title)}</a> - ${escapeHtml(item.description)}</li>`).join("")}</ul></section>` : "")
      + ((page.route && page.route !== "" && page.route !== "tools" && page.route !== "error") ? `<p><a href="/${page.language}/tools/">${isKo ? "모든 도구 보기" : "Browse all tools"}</a></p>` : "");
    return `<main class="${staticFallbackClass}"><nav aria-label="${isKo ? "주요 페이지" : "Primary pages"}"><a href="/${page.language}/">${isKo ? "홈" : "Home"}</a><a href="/${page.language}/tools/">${isKo ? "모든 도구" : "All tools"}</a></nav><p class="eyebrow">WORKLAZY TOOLS</p><h1>${escapeHtml(page.heading)}</h1><p>${escapeHtml(page.intro)}</p>${page.date ? `<p>${escapeHtml(page.date)}</p>` : ""}${sections ? `<ul>${sections}</ul>` : ""}${blocks}${faq ? `<section><h2>${isKo ? "자주 묻는 질문" : "Frequently asked questions"}</h2>${faq}</section>` : ""}${related}${page.hub}</main>`;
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

  return {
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
  };
}
