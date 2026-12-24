import { stripSiteBasePath } from "../app/siteBasePath.ts";
import { stripLanguagePrefix } from "../i18n/languages.ts";

export function normalizeAppRoutePath(pathname: string): string {
  return stripLanguagePrefix(pathname).replace(/\/+$/, "") || "/";
}

export function resolveSameOriginRoute(
  to: string,
  currentHref: string,
  baseUrl: string,
): {
  target: URL;
  targetRoute: string;
  currentRoute: string;
  targetStripped: string;
  currentStripped: string;
} | null {
  let target: URL;
  let current: URL;
  try {
    target = new URL(to, currentHref);
    current = new URL(currentHref);
  } catch {
    return null;
  }
  if (target.origin !== current.origin) return null;
  const targetRoute = stripSiteBasePath(target.pathname, baseUrl) ?? target.pathname;
  const currentRoute = stripSiteBasePath(current.pathname, baseUrl) ?? current.pathname;
  return {
    target,
    targetRoute,
    currentRoute,
    targetStripped: normalizeAppRoutePath(targetRoute),
    currentStripped: normalizeAppRoutePath(currentRoute),
  };
}

export function isGuardableAnchorHref(anchor: HTMLAnchorElement): string | null {
  if (anchor.hasAttribute("download")) return null;
  if (anchor.getAttribute("target") === "_blank") return null;
  const href = anchor.getAttribute("href");
  if (!href || href.startsWith("#")) return null;
  if (/^(mailto|tel|sms|blob|data|javascript):/i.test(href)) return null;
  return href;
}

export function shouldShowCoupangBanner(normalizedPath: string): boolean {
  return normalizedPath === "/" || normalizedPath === "/tools" || normalizedPath.startsWith("/tools/");
}

export function resolveGuardedDestination(url: URL, baseUrl: string): string {
  const targetRoute = stripSiteBasePath(url.pathname, baseUrl) ?? url.pathname;
  return `${targetRoute}${url.search}${url.hash}`;
}
