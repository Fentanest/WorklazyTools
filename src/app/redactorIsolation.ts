import { routineSessionStore } from "./routineSession";
import { stripSiteBasePath } from "./siteBasePath";
import { hasUnsavedWork } from "./toolState";

export const REDACTOR_MARKER = 'meta[name="worklazy-redactor-isolation"][content="document-scope"]';
export function isRedactorPath(pathname: string, baseUrl = "/") {
  const route = stripSiteBasePath(pathname, baseUrl);
  return route !== null && /^\/(?:ko\/|en\/)?tools\/document-redactor\/?$/.test(route);
}
export function isRedactorDocument() {
  return Boolean(document.querySelector(REDACTOR_MARKER));
}
function isDedicatedWorkspacePath(pathname: string, baseUrl: string = import.meta.env?.BASE_URL ?? "/") {
  const route = stripSiteBasePath(pathname, baseUrl);
  return route !== null && /^\/(?:ko\/|en\/)?tools\/(?:document-redactor|office-editor\/app|pdf-converter\/document-to-pdf|excel-merger\/xls-preserve|document-compare\/page-view)\/?$/.test(route);
}
function isDedicatedWorkspaceDocument() {
  return Boolean(document.querySelector(`${REDACTOR_MARKER}, meta[name="worklazy-office-isolation"], meta[name="worklazy-excel-preserve-isolation"]`));
}

let isolationNavigationPending = false;
export function isIsolationNavigationPending(): boolean {
  return isolationNavigationPending;
}

export function crossesIsolationBoundary(
  currentPathname: string,
  targetPathname: string,
  baseUrl: string = import.meta.env?.BASE_URL ?? "/",
): boolean {
  const currentDedicated = isDedicatedWorkspacePath(currentPathname, baseUrl)
    || (typeof document !== "undefined" && isDedicatedWorkspaceDocument());
  const targetDedicated = isDedicatedWorkspacePath(targetPathname, baseUrl);
  if (!currentDedicated && !targetDedicated) return false;
  if (currentDedicated && targetDedicated) {
    const normCurrent = (stripSiteBasePath(currentPathname, baseUrl) ?? currentPathname).replace(/\/+$/, "");
    const normTarget = (stripSiteBasePath(targetPathname, baseUrl) ?? targetPathname).replace(/\/+$/, "");
    return normCurrent !== normTarget;
  }
  return true;
}

let isolatedReturnHandler: ((target: URL) => boolean) | undefined;
export function setIsolatedReturnHandler(handler: ((target: URL) => boolean) | undefined) {
  isolatedReturnHandler = handler;
}

let isolatedBackHandler: (() => boolean) | undefined;
const isolatedBackListeners = new Set<() => void>();

export function setIsolatedBackHandler(handler: (() => boolean) | undefined) {
  if (isolatedBackHandler === handler) return;
  isolatedBackHandler = handler;
  for (const listener of isolatedBackListeners) listener();
}

export function hasIsolatedBackHandler(): boolean {
  return Boolean(isolatedBackHandler);
}

export function invokeIsolatedBackHandler(): boolean {
  return isolatedBackHandler ? isolatedBackHandler() : false;
}

export function subscribeIsolatedBackHandler(listener: () => void): () => void {
  isolatedBackListeners.add(listener);
  return () => {
    isolatedBackListeners.delete(listener);
  };
}

export function navigateAcrossIsolation(
  href: string,
  mode: "assign" | "replace" = "assign",
): void {
  const currentLocation = typeof location !== "undefined" ? location : window.location;
  const targetUrl = new URL(href, currentLocation.href);
  if (isDedicatedWorkspacePath(targetUrl.pathname)) targetUrl.pathname = targetUrl.pathname.replace(/\/?$/, "/");
  isolationNavigationPending = true;
  routineSessionStore.prepareIsolationTransfer(targetUrl.pathname);
  currentLocation[mode](targetUrl.href);
}

export function installRedactorNavigation() {
  // Capture before React Router handles links so dedicated CSP/COEP documents
  // are entered directly, without mounting a transient SPA work screen.
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = (event.target instanceof Element ? event.target.closest('a[href]') : null) as HTMLAnchorElement | null;
    if (!anchor || anchor.hasAttribute('download') || anchor.target && anchor.target !== '_self') return;
    const target = new URL(anchor.href, location.href);
    if (target.origin !== location.origin || !(isDedicatedWorkspaceDocument() || isDedicatedWorkspacePath(target.pathname))) return;
    if (target.href === location.href) return;
    if (isDedicatedWorkspaceDocument() && isDedicatedWorkspacePath(target.pathname) && target.pathname.replace(/\/+$/, "") === location.pathname.replace(/\/+$/, "")) return;
    if (isolatedReturnHandler?.(target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (hasUnsavedWork()) return;
    event.preventDefault(); event.stopImmediatePropagation(); navigateAcrossIsolation(target.href, "assign");
  }, true);
  window.addEventListener('pageshow', event => {
    if (event.persisted && isRedactorDocument()) {
      // pagehide releases worker and result ownership. A restored document must
      // perform a fresh preparation, rather than expose a disposed client.
      document.documentElement.inert = true;
      location.reload();
    }
  });
}
