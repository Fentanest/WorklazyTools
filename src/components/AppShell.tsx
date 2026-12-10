import { purgeExpiredDocumentHandoffs, takeTransferredDocumentOwner } from "../app/documentHandoff";
import { PERSONALIZATION_KEYS, personalization, toolIdForPersonalization } from "../app/personalization";
import { purgeExpired } from "../app/persistentHandoff";
import { revealShellFocus, revealShellTab } from "../app/shellFocus";
import { GUIDE_FRAGMENT } from "../app/guideFragment";
import { FileDropProvider } from "./FileDropProvider";
import { isVideoDirectPath, videoParentAssetUrl } from "../features/video-studio/videoDirectPaths";
import {
  hasIsolatedBackHandler,
  invokeIsolatedBackHandler,
  isRedactorDocument,
  isRedactorPath,
  subscribeIsolatedBackHandler,
} from "../app/redactorIsolation";
import { VIDEO_STUDIO_PUBLIC, documentReadiness, safeAnalyticsPage } from "../app/publicService";
import { hasAdScriptPresent, isAdIneligible, readAdContent, subscribeAdEligibility } from "../app/adEligibility";
import { stripSiteBasePath, withSiteBasePath } from "../app/siteBasePath";
import {
  CircleHelp,
  Github,
  Grid2X2,
  Home,
  LockKeyhole,
  Menu,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  SunMoon,
  X,
} from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

export const FocusModeContext = createContext<(mode: "standard" | "editor") => void>(() => {});
export function useFocusMode() { return useContext(FocusModeContext); }

/**
 * Programmatic guarded navigation (W1): consult the unsaved-work registry
 * before leaving. `perform` runs only when the target needs no confirmation
 * and may return false to report that the navigation did not happen (the
 * consumed one-shot allowance is then restored).
 */
export type GuardedPerform = () => boolean | void | Promise<boolean | void>;
export const GuardedNavigateContext = createContext<(to: string, perform: GuardedPerform) => void>(
  (_to, perform) => { void perform(); },
);
export function useGuardedNavigate() { return useContext(GuardedNavigateContext); }
/** Preflight precedes confirmation; staging happens only in the approved action. */
export function useMemoryHandoff() {
  const request = useGuardedNavigate();
  const navigate = useNavigate();
  const language = useAppLanguage();
  const [reason, setReason] = useState<string | null>(null);
  const busy = useRef(false);
  const send = (input: HandoffInput, options?: { isCurrent?: () => boolean; onDispatched?: () => void }) => {
    const isolated = document.querySelector('meta[name="worklazy-office-isolation"], meta[name="worklazy-excel-preserve-isolation"], meta[name="worklazy-video-isolation"]') || isRedactorDocument();
    const invalid = isolated ? "destination" : validateHandoff(input);
    setReason(invalid);
    if (invalid || options?.isCurrent?.() === false) return;
    if (busy.current) { setReason("busy"); return; }
    const to = localizedPath(language, input.entryPath);
    request(to, async () => {
      if (busy.current || options?.isCurrent?.() === false) return false;
      busy.current = true;
      const releaseHold = input.origin === "generated" ? acquireGeneratedHold() : undefined;
      const sourcePath = `${window.location.pathname}${window.location.search}`;
      let token: ReturnType<typeof stageHandoff> | undefined;
      try {
        if (input.origin === "generated") await preloadReceiver(input.receiverId);
        if (`${window.location.pathname}${window.location.search}` !== sourcePath || options?.isCurrent?.() === false) return false;
        token = stageHandoff(input);
        navigate(to, { state: { wlHandoff: token } });
        // Dispatch owns the bytes now (the destination also retains failures).
        // This is not an acknowledgment of conversion/inspection success.
        setReason(null); options?.onDispatched?.();
        return true;
      } catch {
        if (token) cancelStagedHandoff(token);
        setReason("failed"); return false;
      } finally { releaseHold?.(); busy.current = false; }
    });
  };
  return { send, reason };
}

import { useTranslation } from "react-i18next";
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { GITHUB_ISSUES_URL } from "../constants/links";
import { localizedPath, stripLanguagePrefix } from "../i18n/languages";
import { useAppLanguage } from "../i18n/routing";
import { useToolCatalog } from "../i18n/useToolCatalog";
import { useWorklazyTheme } from "../hooks/useWorklazyTheme";
import { cn } from "../lib/utils";
import { AdSenseLoader } from "./AdSenseLoader";
import { CoupangBanner } from "./CoupangBanner";

import { AnalyticsLoader, trackToolOpen } from "./AnalyticsLoader";
import { AppInstallControl } from "./AppInstallControl";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { RouteSeo } from "./RouteSeo";
import { HandoffRecoveryHost } from "./HandoffRecoveryHost";
import { acquireGeneratedHold, cancelStagedHandoff, isErrorDocumentNavigationPending, stageHandoff, validateHandoff, type HandoffInput } from "../app/memoryHandoff";
import { preloadReceiver } from "../app/routePreload";
import { RouteErrorBoundary } from "./RouteErrorBoundary";
import { getUnsavedWorkKind, getUnsavedWorkMessageKey, hasUnsavedWork, isGuardedTarget, restoreLastOneShotSafeTarget, subscribeUnsavedWork } from "../app/toolState";
import { featureMessage } from "../i18n/featureMessages";
import { UnsavedWorkDialog } from "./UnsavedWorkDialog";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "./ui/sheet";
import { getToolIconTone } from "./toolAccentStyles";
import { DocumentRedactorFallback } from "../features/document-redactor/DocumentRedactorFallback";


const GITHUB_REPO_URL = GITHUB_ISSUES_URL.replace(/\/issues\/?$/, "");

const primaryNavigation = [
  { to: "/", labelKey: "navigation.home", icon: Home, end: true },
  { to: "/tools", labelKey: "navigation.allTools", icon: Grid2X2, end: true },
  { to: "/about", labelKey: "navigation.about", icon: CircleHelp, end: true },
];
export function AppShell() {
  useEffect(() => {
    void purgeExpiredDocumentHandoffs().catch(() => {});
    void purgeExpired().catch(() => undefined);
  }, []);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [focusMode, setFocusMode] = useState<"standard" | "editor">("standard");
  useEffect(() => {
    const onFocus = (e: any) => setFocusMode(e.detail);
    window.addEventListener("worklazy-focus", onFocus);
    return () => window.removeEventListener("worklazy-focus", onFocus);
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const { t } = useTranslation("common");
  const language = useAppLanguage();
  const { toolCategories, tools } = useToolCatalog();
  const { theme, cycleTheme } = useWorklazyTheme();
  const location = useLocation();
  const navigate = useNavigate();
  // S9 unsaved-work guard. The registry is consulted *before* the route
  // changes so "stay" keeps the tool state untouched. Works for sidebar
  // links, mobile tabs/sheet, home/tool cards, and in-body links because all
  // of them render plain anchors.
  const [, setGuardTick] = useState(0);
  useEffect(() => subscribeUnsavedWork(() => setGuardTick((tick) => tick + 1)), []);
  const unsavedActive = hasUnsavedWork();
  const [hasIsolatedBack, setHasIsolatedBack] = useState(() => hasIsolatedBackHandler());
  useEffect(() => subscribeIsolatedBackHandler(() => setHasIsolatedBack(hasIsolatedBackHandler())), []);
  const backSentinelActive = unsavedActive || hasIsolatedBack;
  const pendingActionRef = useRef<(() => void) | null>(null);
  const leaveAfterPopRef = useRef<(() => void) | null>(null);
  const [guardOpen, setGuardOpen] = useState(false);
  const guardEntryRef = useRef(false);
  const guardKeyRef = useRef<string | null>(null);
  const guardIdxRef = useRef<number | null>(null);
  const skipPopRef = useRef(false);
  // Set while a confirmed "leave" is in flight so the sentinel effect below
  // neither re-pushes a guard entry nor pops one under the navigation.
  // Cleared on stay and whenever the pathname actually changes.
  const leavingRef = useRef(false);

  // Whether the pending guard action performs a history.back() (whose popstate
  // must be swallowed) as opposed to a navigate()/arbitrary perform (whose
  // completion produces no popstate, so no skip token may be left behind —
  // a stale skip would silently eat the user's next Back, G3-3). Valid only
  // while pendingActionRef is non-null; cleared together with it.
  const pendingIsBackRef = useRef(false);

  const closeGuardStay = useCallback(() => {
    pendingActionRef.current = null;
    pendingIsBackRef.current = false;
    leavingRef.current = false;
    setGuardOpen(false);
    if ((hasUnsavedWork() || hasIsolatedBackHandler()) && !guardEntryRef.current) {
      window.history.pushState({ ...window.history.state, worklazyUnsavedGuard: true }, "", window.location.href);
      guardEntryRef.current = true;
      guardKeyRef.current = location.key;
      guardIdxRef.current = typeof window.history.state?.idx === "number" ? window.history.state.idx : null;
    }
  }, [location.key]);

  const confirmGuardLeave = useCallback(() => {
    if (leavingRef.current) return;
    const action = pendingActionRef.current;
    const actionIsBack = pendingIsBackRef.current;
    pendingActionRef.current = null;
    pendingIsBackRef.current = false;
    setGuardOpen(false);
    if (!action) return;
    leavingRef.current = true;

    if (guardEntryRef.current) {
      // Remove our same-URL guard entry first so Back from the destination
      // behaves normally, then run the pending navigation once it pops.
      guardEntryRef.current = false;
      guardKeyRef.current = null;
      skipPopRef.current = true;
      leaveAfterPopRef.current = action;
      window.history.back();
    } else if (actionIsBack) {
      // Swallow the popstate our own back() produces below. The destination
      // commits and re-pushes its guard entry before that popstate arrives;
      // without this it would be consumed as a fresh Back press, reopening
      // the dialog on arrival (same pattern as the branch above).
      skipPopRef.current = true;
      action();
    } else {
      // A navigate()/perform completion produces no popstate: leaving a skip
      // token behind would swallow the user's next Back without a dialog.
      action();
    }
  }, []);

  const runGuardedPerform = useCallback((perform: GuardedPerform) => {
    const sourceHref = window.location.href;
    const rearm = () => {
      if (window.location.href !== sourceHref) return;
      restoreLastOneShotSafeTarget();
      leavingRef.current = false;
      setGuardTick(tick => tick + 1);
      if ((hasUnsavedWork() || hasIsolatedBackHandler()) && !guardEntryRef.current) {
        window.history.pushState({ ...window.history.state, worklazyUnsavedGuard: true }, "", window.location.href);
        guardEntryRef.current = true;
        guardKeyRef.current = location.key;
        guardIdxRef.current = typeof window.history.state?.idx === "number" ? window.history.state.idx : null;
      }
    };
    try {
      const result = perform();
      if (result instanceof Promise) void result.then(value => { if (value === false) rearm(); }, rearm);
      else if (result === false) rearm();
    } catch (error) { rearm(); throw error; }
  }, [location.key]);

  const requestGuardedNavigate = useCallback((to: string, perform: GuardedPerform) => {
    const run = () => runGuardedPerform(perform);
    let target: URL;
    try { target = new URL(to, window.location.href); } catch { run(); return; }
    if (target.origin !== window.location.origin) { run(); return; }
    const targetRoute = stripSiteBasePath(target.pathname, import.meta.env.BASE_URL) ?? target.pathname;
    const currentRoute = stripSiteBasePath(window.location.pathname, import.meta.env.BASE_URL) ?? window.location.pathname;
    const targetStripped = stripLanguagePrefix(targetRoute).replace(/\/+$/, "") || "/";
    const currentStripped = stripLanguagePrefix(currentRoute).replace(/\/+$/, "") || "/";
    if (targetStripped === currentStripped || !hasUnsavedWork() || !isGuardedTarget(targetStripped)) { run(); return; }
    pendingActionRef.current = run;
    pendingIsBackRef.current = false;
    setGuardOpen(true);
  }, [runGuardedPerform]);

  useEffect(() => {
    const onClickCapture = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null | undefined;
      if (!anchor) return;
      if (anchor.hasAttribute("download")) return;
      if (anchor.getAttribute("target") === "_blank") return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) return;
      if (/^(mailto|tel|sms|blob|data|javascript):/i.test(href)) return;
      let url: URL;
      try {
        url = new URL(href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      const targetRoute = stripSiteBasePath(url.pathname, import.meta.env.BASE_URL) ?? url.pathname;
      const currentRoute = stripSiteBasePath(window.location.pathname, import.meta.env.BASE_URL) ?? window.location.pathname;
      const targetStripped = stripLanguagePrefix(targetRoute).replace(/\/+$/, "") || "/";
      const currentStripped = stripLanguagePrefix(currentRoute).replace(/\/+$/, "") || "/";
      if (targetStripped === currentStripped) return;
      if (!hasUnsavedWork() || !isGuardedTarget(targetStripped)) return;
      event.preventDefault();
      event.stopPropagation();
      const destination = `${targetRoute}${url.search}${url.hash}`;
      pendingActionRef.current = () => navigate(destination);
      pendingIsBackRef.current = false;
      setGuardOpen(true);
    };
    document.addEventListener("click", onClickCapture, true);
    return () => document.removeEventListener("click", onClickCapture, true);
  }, [navigate]);

  useEffect(() => {
    if (!unsavedActive) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      // Recovery can clear the registry before React removes this listener.
      if (hasUnsavedWork(takeTransferredDocumentOwner())) event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsavedActive]);

  useEffect(() => {
    leavingRef.current = false;
  }, [location.pathname, location.key]);

  useEffect(() => {
    if (leavingRef.current || isErrorDocumentNavigationPending()) return;
    if (backSentinelActive && !guardOpen) {
      // Keep a guard entry at the top of the stack (also after exempt
      // same-scope navigations, which push real entries above it) so Back is
      // always intercepted first and silent removal only ever pops our own
      // same-URL entry.
      if (!guardEntryRef.current || guardKeyRef.current !== location.key) {
        if (!window.history.state?.worklazyUnsavedGuard) {
          window.history.pushState({ ...window.history.state, worklazyUnsavedGuard: true }, "", window.location.href);
        }
        guardEntryRef.current = true;
        guardKeyRef.current = location.key;
        guardIdxRef.current = typeof window.history.state?.idx === "number" ? window.history.state.idx : null;
      }
    } else if (!backSentinelActive && guardEntryRef.current) {
      guardEntryRef.current = false;
      guardKeyRef.current = null;
      skipPopRef.current = true;
      window.history.back();
    }
  }, [backSentinelActive, guardOpen, location.key]);

  useEffect(() => {
    const onPopState = () => {
      if (skipPopRef.current) {
        skipPopRef.current = false;
        const deferred = leaveAfterPopRef.current;
        leaveAfterPopRef.current = null;
        deferred?.();
        return;
      }
      if (!guardEntryRef.current) return;
      const prevGuardIdx = guardIdxRef.current;
      guardEntryRef.current = false;
      guardKeyRef.current = null;
      guardIdxRef.current = null;
      const nextIdx = typeof window.history.state?.idx === "number" ? window.history.state.idx : null;
      if (prevGuardIdx !== null && nextIdx !== null && nextIdx > prevGuardIdx) return;
      if (hasIsolatedBackHandler()) {
        leavingRef.current = true;
        if (invokeIsolatedBackHandler()) return;
        leavingRef.current = false;
      }
      if (hasUnsavedWork()) {
        pendingActionRef.current = () => {
          window.history.back();
        };
        pendingIsBackRef.current = true;
        setGuardOpen(true);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const normalizedPath = stripLanguagePrefix(location.pathname).replace(/\/+$/, "") || "/";
  const recentToolId = toolIdForPersonalization(normalizedPath);
  useEffect(() => { if (recentToolId) personalization.record(recentToolId); }, [recentToolId]);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || (event.key === PERSONALIZATION_KEYS.recent || event.key === PERSONALIZATION_KEYS.favorites)) personalization.refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const redactorActive = isRedactorPath(location.pathname);
  const redactorDocument = isRedactorDocument();
  useEffect(() => { if (import.meta.env.PROD && redactorActive !== redactorDocument) window.location.replace(window.location.href); }, [redactorActive, redactorDocument]);
  const videoStudioActive = VIDEO_STUDIO_PUBLIC && isVideoDirectPath(location.pathname, import.meta.env.BASE_URL);
  const officeEditorAppActive = normalizedPath === "/tools/office-editor/app"
    || normalizedPath === "/tools/pdf-converter/document-to-pdf"
    || normalizedPath === "/tools/document-compare/page-view";
  const excelPreserveActive = normalizedPath === "/tools/excel-merger/xls-preserve";
  const [videoControllerReady, setVideoControllerReady] = useState(false);
  const [videoIsolationFailed, setVideoIsolationFailed] = useState(false);
  const videoIsolationDocument = Boolean(document.querySelector('meta[name="worklazy-video-isolation"]'));
  const officeIsolationDocument = Boolean(document.querySelector('meta[name="worklazy-office-isolation"]'));
  const excelIsolationDocument = Boolean(document.querySelector('meta[name="worklazy-excel-preserve-isolation"]'));
  const [controllerScriptUrl, setControllerScriptUrl] = useState(() => navigator.serviceWorker?.controller?.scriptURL ?? "");
  useEffect(() => {
    const reconcile = () => setControllerScriptUrl(navigator.serviceWorker?.controller?.scriptURL ?? "");
    navigator.serviceWorker?.addEventListener("controllerchange", reconcile);
    reconcile();
    return () => navigator.serviceWorker?.removeEventListener("controllerchange", reconcile);
  }, []);
  const routeIdentity = `${location.key}:${location.pathname}`;
  const [contentReadyIdentity, setContentReadyIdentity] = useState<string | null>(null);
  const [adEligibleIdentity, setAdEligibleIdentity] = useState<string | null>(null);
  const [unavailableAdIdentity, setUnavailableAdIdentity] = useState<string | null>(null);
  const adIneligible = useSyncExternalStore(subscribeAdEligibility, isAdIneligible);
  useLayoutEffect(() => {
    const main = document.getElementById("main-content");
    if (!main) return;
    const reconcile = () => {
      const { contentReady, terminalIneligible, adEligible } = readAdContent(main);
      setContentReadyIdentity(contentReady ? routeIdentity : null);
      setUnavailableAdIdentity(terminalIneligible ? routeIdentity : null);
      setAdEligibleIdentity(adEligible ? routeIdentity : null);
    };
    reconcile();
    const observer = new MutationObserver(reconcile);
    observer.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-ad-content-ready", "data-ad-unavailable"] });
    return () => observer.disconnect();
  }, [routeIdentity]);
  const readiness = documentReadiness(location.pathname, {
    redactor: redactorDocument,
    office: officeIsolationDocument,
    excel: excelIsolationDocument,
  }, window.crossOriginIsolated, location.search, controllerScriptUrl, import.meta.env.BASE_URL);
  const routeMetadataSafe = Boolean(safeAnalyticsPage(location.pathname, location.search, location.hash));
  // Auto Ads can survive a React unmount. An unavailable/empty state reached
  // from an ad-bearing SPA document must become its own document. It then has
  // no AdSense script, so this transition cannot loop or request another ad.
  const terminalAdState = readiness === "unavailable" || unavailableAdIdentity === routeIdentity;
  const terminalAdDocumentTransition = terminalAdState && hasAdScriptPresent();
  const pageReady = readiness === "ready" && contentReadyIdentity === routeIdentity && routeMetadataSafe && !terminalAdDocumentTransition;
  const adReady = pageReady && adEligibleIdentity === routeIdentity && !adIneligible;

  useEffect(() => {
    setMobileMenuOpen(false);
    // Only guide entry owns its destination during lazy tool hydration.
    // Other hashes (also preserved by LanguageSwitcher) retain the route's top reset.
    if (window.location.hash !== GUIDE_FRAGMENT) window.scrollTo({ top: 0, behavior: "smooth" });
  }, [location.pathname]);

  useEffect(() => {
    const mobileViewport = window.matchMedia("(max-width: 820px)");
    const closeAtDesktop = (event: MediaQueryListEvent) => {
      if (!event.matches) setMobileMenuOpen(false);
    };
    mobileViewport.addEventListener("change", closeAtDesktop);
    return () => mobileViewport.removeEventListener("change", closeAtDesktop);
  }, []);

  const toggleSidebar = () => {
    if (window.matchMedia("(max-width: 820px)").matches) setMobileMenuOpen(true);
    else setSidebarCollapsed((collapsed) => !collapsed);
  };

  // W1 custom guard message: the first hasWork registration carrying a
  // messageKey wins; otherwise the kind-based message is used.
  // Recomputed on every registry-notified render (guardTick above).
  const guardMessageKey = getUnsavedWorkMessageKey();
  const resolvedGuardMessage = guardMessageKey ? featureMessage(language, guardMessageKey) : guardMessageKey;
  const guardMessage = resolvedGuardMessage && resolvedGuardMessage !== guardMessageKey ? resolvedGuardMessage : undefined;

  return (
    <FocusModeContext.Provider value={setFocusMode}>
    <GuardedNavigateContext.Provider value={requestGuardedNavigate}>
    <FileDropProvider routeKey={location.pathname}>
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen} triggerId="mobile-navigation-trigger">
      <div className={cn("app-shell", sidebarCollapsed && "wl-collapsed", focusMode === "editor" && "editor-mode")}
        onFocusCapture={event => revealShellFocus(event.target)}
        onKeyUpCapture={revealShellTab}>
      <RouteSeo />
      <VideoIsolationBoundary active={videoStudioActive} isolationDocument={videoIsolationDocument} onReady={setVideoControllerReady} onFailed={setVideoIsolationFailed} />
      <OfficeIsolationBoundary active={officeEditorAppActive} isolationDocument={officeIsolationDocument} />
      <ExcelPreserveIsolationBoundary active={excelPreserveActive} isolationDocument={excelIsolationDocument} language={language} />
      <AnalyticsLoader ready={pageReady} />
      <AdSenseLoader ready={adReady} terminalIneligible={terminalAdState} />
      <aside className="sidebar glass-panel" aria-label={t("navigation.primaryLabel")}>
        <NavLink className="brand-card" to={localizedPath(language, "/")} aria-label={`Worklazy Tools ${t("navigation.home")}`}>
          <svg
            className="brand-panel-art"
            viewBox="0 0 264 144"
            preserveAspectRatio="none"
            aria-hidden="true"
            focusable="false"
          >
            <polygon
              points="244,0 264,0 264,44 164,144 116,144"
              fill="var(--brand-facet-back)"
            />
            <polygon
              points="264,44 264,144 164,144"
              fill="var(--brand-facet-front)"
            />
          </svg>
          <span className="brand-card-row">
            <span className="brand-mark" aria-hidden="true">W</span>
            <span className="brand-name">Worklazy Tools</span>
          </span>
          <span className="brand-side-pill">CLIENT SIDE</span>
          <span className="brand-tagline">{t("brand.tagline")}</span>
        </NavLink>

        <nav className="sidebar-nav">
          <div className="nav-group">
            <p className="nav-caption">{t("navigation.browse")}</p>
            {primaryNavigation.slice(0, 2).map((item) => (
              <NavItem key={item.to} {...item} language={language} label={t(item.labelKey as never)} />
            ))}
          </div>

          {toolCategories.map((category) => {
            const categoryTools = tools.filter((tool) => tool.category === category.id);
            if (!categoryTools.length) return null;
            return (
              <div className="nav-group" key={category.id}>
                <p className="nav-caption">{category.shortLabel}</p>
                {categoryTools.map((tool) => {
                  const Icon = tool.icon;
                  return (
                    <NavLink className={({ isActive }) => `sidebar-link${isActive ? " active" : ""}`} key={tool.id} to={tool.path} onClick={() => trackToolOpen(tool.id, "sidebar", language)}>
                      <span className={cn("nav-icon tone-icon-badge")} data-icon-tone={getToolIconTone(tool.id)}><Icon size={17} /></span>
                      <span>{tool.shortTitle}</span>
                    </NavLink>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-assure">
            <LockKeyhole size={16} />
            <span>{t("privacy.mini").split("\n").map((line, index) => <span key={line}>{index > 0 && <br />}{line}</span>)}</span>
          </div>
          <NavItem {...primaryNavigation[2]} language={language} label={t(primaryNavigation[2].labelKey as never)} />
          <a className="sidebar-link" href={GITHUB_ISSUES_URL} target="_blank" rel="noreferrer">
            <span className={cn("nav-icon tone-icon-badge")} data-icon-tone="utility"><MessageSquarePlus size={17} /></span>
            <span>{t("footer.feedback")}</span>
          </a>
        </div>
      </aside>

      <header className="mobile-header glass-bar">
        <NavLink className="mobile-brand" to={localizedPath(language, "/")}>
          <img className="mobile-brand-logo" src={`${import.meta.env.BASE_URL}${theme.startsWith("light-") ? "logo-light.svg" : "logo.svg"}`} alt="Worklazy Tools" />
        </NavLink>
        <div className="mobile-header-actions">
          <AppInstallControl />
          <SheetTrigger
            id="mobile-navigation-trigger"
            render={<button className="icon-button" type="button" aria-label={t("navigation.openMenu")} />}
          >
            <Menu size={21} />
          </SheetTrigger>
          <LanguageSwitcher compact />
        </div>
      </header>

      {focusMode !== "editor" && <TopBar theme={theme} onCycleTheme={cycleTheme} onToggleSidebar={toggleSidebar} sidebarCollapsed={sidebarCollapsed} onGuardedNavigate={requestGuardedNavigate} />}

      <main className={`main-content${redactorActive ? " redactor-main-content" : ""}`} id="main-content">
        <HandoffRecoveryHost />
        <RouteErrorBoundary>
          {(!redactorActive || redactorDocument) && (!videoStudioActive || !import.meta.env.PROD || videoIsolationDocument && videoControllerReady) && <Outlet />}
          {redactorActive && !redactorDocument && <DocumentRedactorFallback />}
        </RouteErrorBoundary>
        {import.meta.env.PROD && videoStudioActive && !videoControllerReady && <div className="tool-route-loading min-h-[420px]" role="status">{videoIsolationFailed ? (language === "ko" ? "비디오 도구를 준비하지 못했습니다. 페이지를 새로고침해 다시 시도하세요." : "The video tool could not start. Refresh the page to try again.") : t("status.loadingTool", { tool: "Video Studio" })}</div>}
        {adReady && (normalizedPath === "/" || normalizedPath === "/tools" || normalizedPath.startsWith("/tools/")) && <CoupangBanner routeKey={normalizedPath} />}
        <footer className="global-footer">
          <span>© {new Date().getFullYear()} Worklazy Tools</span>
          <nav aria-label={t("footer.policyLabel")}>
            <NavLink to={localizedPath(language, "/about")}>{t("footer.service")}</NavLink>
            <NavLink to={localizedPath(language, "/privacy")}>{t("footer.privacy")}</NavLink>
            <NavLink to={localizedPath(language, "/terms")}>{t("footer.terms")}</NavLink>
            <NavLink to={localizedPath(language, "/licenses")}>{t("footer.licenses")}</NavLink>
            <NavLink to={localizedPath(language, "/contact")}>{t("footer.contact")}</NavLink>
          </nav>
        </footer>
      </main>
      <UnsavedWorkDialog
        open={guardOpen}
        kind={getUnsavedWorkKind()}
        message={guardMessage}
        onStay={closeGuardStay}
        onLeave={confirmGuardLeave}
      />

      <nav className="bottom-tabs glass-bar" aria-label={t("navigation.mobileLabel")}>
        {primaryNavigation.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={localizedPath(language, item.to)}
              end={item.end}
              className={({ isActive }) => `bottom-tab${isActive ? " active" : ""}`}
            >
              <Icon size={21} strokeWidth={2.1} />
              <span>{t(item.labelKey as never)}</span>
            </NavLink>
          );
        })}
      </nav>

      <SheetContent
        side="bottom"
        showCloseButton={false}
        overlayClassName="sheet-backdrop z-[80]"
        className="mobile-sheet z-[90] max-h-[calc(100dvh-20px)] overflow-hidden data-[side=bottom]:inset-x-[10px] data-[side=bottom]:max-w-[520px] data-[side=bottom]:rounded-[28px]"
        aria-label={t("navigation.shortcuts")}
        aria-modal="true"
      >
        <div className="sheet-grabber" />
        <div className="sheet-header">
          <div>
            <p className="mb-2 text-sm font-extrabold tracking-[.14em] text-muted-foreground">{t("navigation.shortcuts")}</p>
            <SheetTitle className="text-[23px] font-bold tracking-[-0.045em]">{t("navigation.chooseTask")}</SheetTitle>
          </div>
          <SheetClose render={<button className="icon-button subtle" type="button" aria-label={t("navigation.close")} />}>
            <X size={20} />
          </SheetClose>
        </div>
        <div className="sheet-tool-list min-h-0 flex-1 overflow-y-auto">
          {tools.map((tool) => {
            const Icon = tool.icon;
            return (
              <NavLink className="sheet-tool-item" to={tool.path} key={tool.id} onClick={() => trackToolOpen(tool.id, "mobile_sheet", language)}>
                <span className="grid size-[43px] shrink-0 place-items-center rounded-[13px] shadow-[inset_0_1px_1px_rgba(255,255,255,.65)] tone-icon-badge" data-icon-tone={getToolIconTone(tool.id)}><Icon size={22} /></span>
                <span><strong>{tool.title}</strong><small>{tool.description}</small></span>
              </NavLink>
            );
          })}
          <a className="sheet-tool-item" href={GITHUB_ISSUES_URL} target="_blank" rel="noreferrer">
            <span className="grid size-[43px] shrink-0 place-items-center rounded-[13px] shadow-[inset_0_1px_1px_rgba(255,255,255,.65)] tone-icon-badge" data-icon-tone="utility"><MessageSquarePlus size={22} /></span>
            <span><strong>{t("footer.feedback")}</strong><small>{t("footer.feedbackDescription")}</small></span>
          </a>
        </div>
      </SheetContent>
      </div>
    </Sheet>
    </FileDropProvider>
    </GuardedNavigateContext.Provider>
    </FocusModeContext.Provider>
  );
}

function TopBar({ theme, onCycleTheme, onToggleSidebar, sidebarCollapsed, onGuardedNavigate }: {
  theme: string;
  onCycleTheme: () => void;
  onToggleSidebar: () => void;
  sidebarCollapsed: boolean;
  onGuardedNavigate: (to: string, perform: GuardedPerform) => void;
}) {
  const { t } = useTranslation("common");
  const language = useAppLanguage();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [query, setQuery] = useState<string>(() => typeof location.state?.worklazySearchQuery === "string" ? location.state.worklazySearchQuery : searchParams.get("q") ?? "");
  const searchRef = useRef<HTMLInputElement>(null);
  const CollapseIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    // Search terms are free text. Keep them out of History URLs because GA's
    // account-level enhanced measurement can emit its own history page_view.
    const to = localizedPath(language, "/tools");
    onGuardedNavigate(to, () => {
      navigate(to, { state: { worklazySearchQuery: query.trim() } });
      trackToolOpen("topbar-search", "topbar", language);
    });
  };

  return (
    <div className="wl-topbar" role="region" aria-label={t("topbar.regionLabel")}>
      <button type="button" className="wl-icon-button" onClick={onToggleSidebar} aria-label={t("topbar.toggleSidebar")}>
        <CollapseIcon size={20} />
      </button>
      <form className="wl-search" role="search" onSubmit={submitSearch}>
        <Search size={18} aria-hidden="true" />
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("topbar.searchPlaceholder")}
          aria-label={t("topbar.searchLabel")}
        />
        <kbd>Ctrl + K</kbd>
      </form>
      <LanguageSwitcher compact />
      <button
        type="button"
        className="wl-icon-button wl-theme-button"
        onClick={onCycleTheme}
        aria-label={t("theme.label")}
        title={`${t("theme.label")}: ${t(`theme.${theme}` as never)}`}
      >
        <SunMoon size={19} />
        <span className="wl-theme-dot" aria-hidden="true" />
      </button>
      <a className="wl-icon-button wl-github-button" href={GITHUB_REPO_URL} target="_blank" rel="noreferrer" aria-label={t("topbar.githubLabel")}>
        <Github size={19} />
      </a>
    </div>
  );
}

function VideoIsolationBoundary({ active, isolationDocument, onReady, onFailed }: { active: boolean; isolationDocument: boolean; onReady: (ready: boolean) => void; onFailed: (failed: boolean) => void }) {
  // A language-only SPA change keeps the original document/controller and all input state.
  const [workerUrl] = useState(() => videoParentAssetUrl(window.location.pathname, import.meta.env.BASE_URL, window.location.origin, "coi-serviceworker.js").href);
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (active !== isolationDocument) { window.location.replace(window.location.href); return; }
    if (!active) return;
    if (!navigator.serviceWorker) { onFailed(true); return; }
    let disposed = false;
    let watchedWorker: ServiceWorker | null = null;
    const check = () => {
      if (disposed) return;
      if (navigator.serviceWorker.controller?.scriptURL === workerUrl) {
        if (window.crossOriginIsolated) onReady(true);
        else window.location.reload();
      } else if (watchedWorker?.state === "activated") window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", check);
    void navigator.serviceWorker.register(workerUrl, { scope: new URL("./", workerUrl).href }).then(registration => {
      if (disposed) return;
      watchedWorker = registration.active ?? registration.installing ?? registration.waiting;
      watchedWorker?.addEventListener("statechange", check);
      check();
    }).catch(() => { if (!disposed) onFailed(true); });
    return () => { disposed = true; navigator.serviceWorker.removeEventListener("controllerchange", check); watchedWorker?.removeEventListener("statechange", check); };
  }, [active, isolationDocument, onReady, onFailed, workerUrl]);
  return null;
}

function OfficeIsolationBoundary({ active, isolationDocument }: { active: boolean; isolationDocument: boolean }) {
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (active && !isolationDocument) {
      const target = new URL(window.location.href);
      target.pathname = target.pathname.replace(/\/?$/, "/");
      window.location.replace(target.href);
      return;
    }
    if (!active && isolationDocument) window.location.replace(window.location.href);
  }, [active, isolationDocument]);

  return null;
}

function ExcelPreserveIsolationBoundary({ active, isolationDocument, language }: { active: boolean; isolationDocument: boolean; language: "ko" | "en" }) {
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (active && !isolationDocument) {
      const target = new URL(window.location.href);
      target.pathname = withSiteBasePath(localizedPath(language, "/tools/excel-merger/xls-preserve/"), import.meta.env.BASE_URL);
      window.location.replace(target.href);
      return;
    }
    if (!active && isolationDocument) window.location.replace(window.location.href);
  }, [active, isolationDocument, language]);

  return null;
}

interface NavItemProps {
  to: string;
  label: string;
  labelKey?: string;
  icon: typeof Home;
  end: boolean;
  language: "ko" | "en";
}

function NavItem({ to, label, icon: Icon, language }: NavItemProps) {
  const location = useLocation();
  const currentPath = stripLanguagePrefix(location.pathname).replace(/\/+$/, "") || "/";
  const active = currentPath === to;
  return (
    <Link className={`sidebar-link${active ? " active" : ""}`} aria-current={active ? "page" : undefined} to={localizedPath(language, to)}>
      <span className="nav-icon nav-icon-plain"><Icon size={17} /></span>
      <span>{label}</span>
    </Link>
  );
}
