import {isComparisonPathPublished} from "../app/publicServiceConfig.mjs";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";

import { canonicalSeoPath, getCanonicalUrl, getSeoDefinition, getSocialImageDefinition, getSocialImageUrl, normalizeSeoPath } from "../app/seo";
import { isLanguageReady } from "../i18n/config";
import { defaultLanguage, languageFromPath, stripLanguagePrefix, type AppLanguage } from "../i18n/languages";
import { isKnownPublicPath, isVideoUnavailablePath } from "../app/publicService";

const MANAGED_JSON_LD_ID = "worklazy-route-jsonld";

export function RouteSeo({ fallbackLanguage = defaultLanguage }: { fallbackLanguage?: AppLanguage } = {}) {
  const location = useLocation();
  const { i18n } = useTranslation("common");

  useEffect(() => {
    const path = normalizeSeoPath(location.pathname);
    const language = languageFromPath(path) ?? fallbackLanguage;
    const routePath = normalizeSeoPath(stripLanguagePrefix(path));
    const manifestLink = document.head.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (manifestLink) {
      manifestLink.setAttribute("href", `${import.meta.env.BASE_URL}${language === "en" ? "site-en.webmanifest" : "site.webmanifest"}`);
    }
    const isTemporaryResult = routePath.startsWith("/tools/document-compare/results/") || routePath === "/tools/document-compare/page-view";
    const isOfficeWorkspace = routePath === "/tools/office-editor/app";
    const isExcelPreserveWorkspace = routePath === "/tools/excel-merger/xls-preserve";
    const isUnavailableTool = isVideoUnavailablePath(routePath)||!isComparisonPathPublished(routePath);
    if (!isUnavailableTool && !isKnownPublicPath(routePath)) {
      document.title = language === "ko" ? "페이지를 찾을 수 없습니다 | Worklazy Tools" : "Page Not Found | Worklazy Tools";
      document.documentElement.lang = language;
      setMeta("name", "description", language === "ko" ? "요청하신 페이지를 찾을 수 없습니다." : "The requested page could not be found.");
      setMeta("name", "robots", "noindex, nofollow");
      document.head.querySelectorAll('link[rel="canonical"], link[rel="alternate"][hreflang], meta[property^="og:"], meta[name^="twitter:"]').forEach(element => element.remove());
      document.getElementById(MANAGED_JSON_LD_ID)?.remove();
      return;
    }
    if (!isLanguageReady(language)) return;
    const baseResultPath = "/tools/document-compare";
    const seo = isUnavailableTool
      ? { title: language === "en" ? "Tool Unavailable | Worklazy Tools" : "도구 일시 중단 | Worklazy Tools", description: language === "en" ? "This tool is temporarily unavailable." : "이 도구는 현재 제공하지 않습니다.", noIndex: true }
      : isTemporaryResult
      ? { ...getSeoDefinition(language, baseResultPath), title: language === "en" ? "Document Comparison Result | Worklazy Tools" : "문서 비교 결과 | Worklazy Tools", noIndex: true }
      : isOfficeWorkspace
        ? { ...getSeoDefinition(language, "/tools/office-editor"), noIndex: true }
        : isExcelPreserveWorkspace
          ? { ...getSeoDefinition(language, "/tools/excel-merger"), noIndex: true }
      : getSeoDefinition(language, routePath);
    const canonicalPath = isUnavailableTool
      ? "/tools"
      : isTemporaryResult
      ? baseResultPath
      : isOfficeWorkspace
        ? "/tools/office-editor"
        : isExcelPreserveWorkspace
          ? "/tools/excel-merger"
          : routePath;
    const canonical = getCanonicalUrl(language, canonicalPath);
    const imageDefinition = getSocialImageDefinition(language, canonicalPath);
    const image = getSocialImageUrl(language, canonicalPath);

    document.title = seo.title;
    setMeta("name", "description", seo.description);
    setMeta("name", "robots", seo.noIndex ? "noindex, nofollow" : "index, follow, max-image-preview:large");
    document.documentElement.lang = language;
    setMeta("property", "og:locale", language === "ko" ? "ko_KR" : "en_US");
    setMeta("property", "og:locale:alternate", language === "ko" ? "en_US" : "ko_KR");
    setMeta("property", "og:type", "website");
    setMeta("property", "og:site_name", "Worklazy Tools");
    setMeta("property", "og:title", seo.title);
    setMeta("property", "og:description", seo.description);
    setMeta("property", "og:url", canonical);
    setMeta("property", "og:image", image);
    setMeta("property", "og:image:secure_url", image);
    setMeta("property", "og:image:type", imageDefinition.type);
    setMeta("property", "og:image:width", String(imageDefinition.width));
    setMeta("property", "og:image:height", String(imageDefinition.height));
    setMeta("property", "og:image:alt", imageDefinition.alt);
    setMeta("name", "twitter:card", "summary_large_image");
    setMeta("name", "twitter:title", seo.title);
    setMeta("name", "twitter:description", seo.description);
    setMeta("name", "twitter:image", image);
    setMeta("name", "twitter:image:alt", imageDefinition.alt);
    setCanonical(canonical);
    setAlternate("ko", getCanonicalUrl("ko", canonicalPath));
    setAlternate("en", getCanonicalUrl("en", canonicalPath));
    setAlternate("x-default", getCanonicalUrl("en", canonicalPath));
    setJsonLd(createStructuredData(language, canonicalPath, canonical));
  }, [fallbackLanguage, i18n.resolvedLanguage, location.pathname]);

  return null;
}

function setMeta(attribute: "name" | "property", key: string, content: string) {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attribute, key);
    document.head.appendChild(element);
  }
  element.content = content;
}

function setCanonical(href: string) {
  let element = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!element) {
    element = document.createElement("link");
    element.rel = "canonical";
    document.head.appendChild(element);
  }
  element.href = href;
}

function setAlternate(hreflang: string, href: string) {
  let element = document.head.querySelector<HTMLLinkElement>(`link[rel="alternate"][hreflang="${hreflang}"]`);
  if (!element) {
    element = document.createElement("link");
    element.rel = "alternate";
    element.hreflang = hreflang;
    document.head.appendChild(element);
  }
  element.href = href;
}

function setJsonLd(value: object[]) {
  let element = document.getElementById(MANAGED_JSON_LD_ID) as HTMLScriptElement | null;
  if (!element) {
    element = document.createElement("script");
    element.id = MANAGED_JSON_LD_ID;
    element.type = "application/ld+json";
    document.head.appendChild(element);
  }
  element.text = JSON.stringify(value);
}

function createStructuredData(language: "ko" | "en", path: string, canonical: string) {
  const seo = getSeoDefinition(language, path);
  const dateModified = typeof __ROUTE_LAST_MODIFIED__ !== "undefined" ? __ROUTE_LAST_MODIFIED__[`${language}:${canonicalSeoPath(path)}`] : undefined;
  const data: object[] = [{
    "@context": "https://schema.org",
    "@type": path === "/" ? "WebSite" : "WebPage",
    name: seo.title,
    description: seo.description,
    url: canonical,
    inLanguage: language === "ko" ? "ko-KR" : "en-US",
    image: getSocialImageUrl(language, path),
    ...(dateModified ? { dateModified } : {}),
  }];

  if (seo.application) {
    data.push({
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: seo.application.name,
      description: seo.description,
      url: canonical,
      applicationCategory: "BusinessApplication",
      operatingSystem: "Any",
      featureList: seo.application.featureList,
      offers: { "@type": "Offer", price: "0", priceCurrency: "KRW" },
    });
  }

  if (seo.faq?.length) {
    data.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: seo.faq.map((item) => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: { "@type": "Answer", text: item.answer },
      })),
    });
  }

  return data;
}
