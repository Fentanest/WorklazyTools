import { purgeExpiredDocumentHandoffs, takeTransferredDocumentOwner } from "../app/documentHandoff";
import { PERSONALIZATION_KEYS, personalization, toolIdForPersonalization } from "../app/personalization";
import { workDeskStore } from "../app/workDeskStore";
import { routineSessionStore } from "../app/routineSession";
import { purgeExpired } from "../app/persistentHandoff";
import { revealShellFocus, revealShellTab } from "../app/shellFocus";
import { GUIDE_FRAGMENT } from "../app/guideFragment";
import { FileDropProvider } from "./FileDropProvider";
import {
  clearIsolationNavigationState,
  crossesIsolationBoundary,
  hasIsolatedBackHandler,
  invokeIsolatedBackHandler,
  isIsolationNavigationConfirmed,
  isIsolationNavigationPending,
  isRedactorDocument,
  isRedactorPath,
  navigateAcrossIsolation,
  subscribeIsolatedBackHandler,
  subscribeIsolationNavigationClear,
} from "../app/redactorIsolation";
import { documentReadiness, safeAnalyticsPage } from "../app/publicService";
import { hasAdScriptPresent, isAdIneligible, readAdContent, subscribeAdEligibility } from "../app/adEligibility";
import { withSiteBasePath } from "../app/siteBasePath";
import { Menu, Moon, Sun, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent } from "react";

export const FocusModeContext = createContext<(mode: "standard" | "editor") => void>(() => {});
export function useFocusMode() { return useContext(FocusModeContext); }

/**
 * Programmatic guarded navigation: consult the unsaved-work registry
 * before leaving. `perform` runs only when the target needs no confirmation
 * and may return false to report that the navigation did not happen (the
 * consumed one-shot allowance is then restored).
 */
export type GuardedPerform = (isolationMode?: "assign" | "replace") => boolean | void | Promise<boolean | void>;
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
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";

import { localizedPath } from "../i18n/languages";
import { useAppLanguage } from "../i18n/routing";
import { useToolCatalog } from "../i18n/useToolCatalog";
import { useWorklazyTheme } from "../hooks/useWorklazyTheme";
import { cn } from "../lib/utils";
import { AdSenseLoader } from "./AdSenseLoader";
import { CoupangBanner } from "./CoupangBanner";

import { AnalyticsLoader } from "./AnalyticsLoader";
import { AppInstallControl } from "./AppInstallControl";
import { BrandWordmark } from "./BrandWordmark";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { RouteSeo } from "./RouteSeo";
import { HandoffRecoveryHost } from "./HandoffRecoveryHost";
import { acquireGeneratedHold, cancelStagedHandoff, isErrorDocumentNavigationPending, stageHandoff, validateHandoff, type HandoffInput } from "../app/memoryHandoff";
import { preloadReceiver } from "../app/routePreload";
import { RouteErrorBoundary } from "./RouteErrorBoundary";
import { RoutineStepperBar } from "./RoutineStepperBar";
import { WorkDeskDrawer } from "./WorkDeskDrawer";
import { getUnsavedWorkKind, getUnsavedWorkMessageKey, hasUnsavedWork, isGuardedTarget, restoreLastOneShotSafeTarget, subscribeUnsavedWork } from "../app/toolState";
import { featureMessage } from "../i18n/featureMessages";
import { UnsavedWorkDialog } from "./UnsavedWorkDialog";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "./ui/sheet";
import { DocumentRedactorFallback } from "../features/document-redactor/DocumentRedactorFallback";
import { isGuardableAnchorHref, normalizeAppRoutePath, resolveGuardedDestination, resolveSameOriginRoute, shouldShowCoupangBanner } from "./appShellPaths";
import { TopBar } from "./AppShellTopBar";
import { AppShellFooter, AppShellMobileSheetBody, AppShellSidebarBody, primaryNavigation } from "./AppShellNavigation";

export function AppShell() {
  useEffect(() => {
    void purgeExpiredDocumentHandoffs().catch(() => {});
    void purgeExpired().catch(() => undefined);
  }, []);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [workDeskOpen, setWorkDeskOpen] = useState(false);
  useEffect(() => {
    const onOpenWorkDesk = () => setWorkDeskOpen(true);
    window.addEventListener("worklazy:open-workdesk", onOpenWorkDesk);
    return () => window.removeEventListener("worklazy:open-workdesk", onOpenWorkDesk);
  }, []);
  const [isMobileViewport, setIsMobileViewport] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches);
  const [focusMode, setFocusMode] = useState<"standard" | "editor">("standard");
  useEffect(() => {
    const onFocus = (e: any) => setFocusMode(e.detail);
    window.addEventListener("worklazy-focus", onFocus);
    return () => window.removeEventListener("worklazy-focus", onFocus);
  }, []);
  const location = useLocation();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem("worklazy:sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [transientSidebarCollapsed, setTransientSidebarCollapsed] = useState(false);
  const [transientDismissed, setTransientDismissed] = useState(false);
  const effectiveSidebarCollapsed = sidebarCollapsed || (transientSidebarCollapsed && !transientDismissed);
  const sidebarStateRef = useRef({ persistedCollapsed: sidebarCollapsed, transientSidebarCollapsed, transientDismissed });
  sidebarStateRef.current = { persistedCollapsed: sidebarCollapsed, transientSidebarCollapsed, transientDismissed };
  const publishSidebarState = useCallback(() => {
    const current = sidebarStateRef.current;
    window.dispatchEvent(new window.CustomEvent("worklazy:sidebar-transient-state", {
      detail: {
        persistedCollapsed: current.persistedCollapsed,
        transientActive: !current.persistedCollapsed && current.transientSidebarCollapsed && !current.transientDismissed,
        dismissed: current.transientDismissed,
      },
    }));
  }, []);
  useEffect(() => {
    publishSidebarState();
  }, [sidebarCollapsed, transientSidebarCollapsed, transientDismissed, publishSidebarState]);
  useEffect(() => {
    const onQuery = () => publishSidebarState();
    const onTransient = (event: Event) => {
      const detail = (event as CustomEvent<{ active?: boolean; source?: "auto" | "manual" }>).detail;
      if (!detail || typeof detail.active !== "boolean") return;
      if (detail.active) {
        setTransientSidebarCollapsed(true);
        setTransientDismissed(false);
      } else {
        setTransientSidebarCollapsed(false);
        setTransientDismissed(false);
      }
    };
    window.addEventListener("worklazy:sidebar-transient-query", onQuery);
    window.addEventListener("worklazy:sidebar-transient", onTransient);
    return () => {
      window.removeEventListener("worklazy:sidebar-transient-query", onQuery);
      window.removeEventListener("worklazy:sidebar-transient", onTransient);
    };
  }, [publishSidebarState]);
  useEffect(() => {
    setTransientSidebarCollapsed(false);
    setTransientDismissed(false);
  }, [location.pathname]);
  const { t } = useTranslation("common");
  const language = useAppLanguage();
  const { toolCategories, tools } = useToolCatalog();
  const { isDark, accent, toggleColorScheme, toggleAccentFamily } = useWorklazyTheme();
  const navigate = useNavigate();
  // Unsaved-work guard. The registry is consulted *before* the route
  // changes so "stay" keeps the tool state untouched. Works for sidebar
  // links, mobile tabs/sheet, home/tool cards, and in-body links because all
  // of them render plain anchors.
  const [, setGuardTick] = useState(0);
  const [pageShowTick, setPageShowTick] = useState(0);
  useEffect(() => subscribeUnsavedWork(() => setGuardTick((tick) => tick + 1)), []);
  const unsavedActive = hasUnsavedWork();
  const [hasIsolatedBack, setHasIsolatedBack] = useState(() => hasIsolatedBackHandler());
  useEffect(() => subscribeIsolatedBackHandler(() => setHasIsolatedBack(hasIsolatedBackHandler())), []);
  const backSentinelActive = unsavedActive || hasIsolatedBack;
  const pendingActionRef = useRef<((mode?: "assign" | "replace") => void) | null>(null);
  const pendingDirectIsolationRef = useRef(false);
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
  // a stale skip would silently eat the user's next Back). Valid only
  // while pendingActionRef is non-null; cleared together with it.
  const pendingIsBackRef = useRef(false);

  const closeGuardStay = useCallback(() => {
    pendingActionRef.current = null;
    pendingDirectIsolationRef.current = false;
    pendingIsBackRef.current = false;
    leavingRef.current = false;
    setGuardOpen(false);
    if ((hasUnsavedWork() || hasIsolatedBackHandler()) && !guardEntryRef.current && !skipPopRef.current) {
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
    const directIsolation = pendingDirectIsolationRef.current;
    pendingActionRef.current = null;
    pendingDirectIsolationRef.current = false;
    pendingIsBackRef.current = false;
    setGuardOpen(false);
    if (!action) return;
    leavingRef.current = true;

    if (directIsolation) {
      const mode: "replace" | "assign" = guardEntryRef.current ? "replace" : "assign";
      guardEntryRef.current = false;
      guardKeyRef.current = null;
      guardIdxRef.current = null;
      action(mode);
      return;
    }

    if (guardEntryRef.current) {
      // Remove our same-URL guard entry first so Back from the destination
      // behaves normally, then run the pending navigation once it pops.
      guardEntryRef.current = false;
      guardKeyRef.current = null;
      guardIdxRef.current = null;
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
      if ((hasUnsavedWork() || hasIsolatedBackHandler()) && !guardEntryRef.current && !skipPopRef.current) {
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
    const resolved = resolveSameOriginRoute(to, window.location.href, import.meta.env.BASE_URL);
    const crosses = Boolean(import.meta.env.PROD && resolved && crossesIsolationBoundary(window.location.pathname, resolved.target.pathname));
    const needsGuard = Boolean(resolved) && hasUnsavedWork() && (
      (crosses && resolved!.targetStripped === resolved!.currentStripped)
      || (resolved!.targetStripped !== resolved!.currentStripped && isGuardedTarget(resolved!.targetStripped))
    );
    if (perform.length > 0) {
      const run = () => runGuardedPerform(() => perform(crosses ? "assign" : undefined));
      if (!resolved || !needsGuard) { run(); return; }
      pendingDirectIsolationRef.current = crosses;
      pendingActionRef.current = (mode) => runGuardedPerform(() => perform(crosses ? (mode ?? "assign") : undefined));
      pendingIsBackRef.current = false;
      setGuardOpen(true);
      return;
    }
    const run = () => runGuardedPerform(() => perform());
    if (!resolved || !needsGuard) { run(); return; }
    pendingDirectIsolationRef.current = false;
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
      const href = isGuardableAnchorHref(anchor);
      if (!href) return;
      const resolved = resolveSameOriginRoute(href, window.location.href, import.meta.env.BASE_URL);
      if (!resolved) return;
      const { targetStripped, currentStripped } = resolved;
      if (targetStripped === currentStripped) return;
      if (!hasUnsavedWork() || !isGuardedTarget(targetStripped)) return;
      event.preventDefault();
      event.stopPropagation();
      const destination = resolveGuardedDestination(resolved.target, import.meta.env.BASE_URL);
      const crosses = Boolean(import.meta.env.PROD && crossesIsolationBoundary(window.location.pathname, resolved.target.pathname));
      if (crosses) {
        pendingDirectIsolationRef.current = true;
        pendingActionRef.current = (mode) => navigateAcrossIsolation(resolved.target.href, mode ?? "assign", { skipBeforeUnload: true });
      } else {
        pendingDirectIsolationRef.current = false;
        pendingActionRef.current = () => navigate(destination);
      }
      pendingIsBackRef.current = false;
      setGuardOpen(true);
    };
    document.addEventListener("click", onClickCapture, true);
    return () => document.removeEventListener("click", onClickCapture, true);
  }, [navigate]);

  useEffect(() => subscribeIsolationNavigationClear(() => {
    leavingRef.current = false;
    setPageShowTick((tick) => tick + 1);
  }), []);

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      clearIsolationNavigationState();
      if (!event.persisted) return;
      leavingRef.current = false;
      guardEntryRef.current = false;
      guardKeyRef.current = null;
      guardIdxRef.current = null;
      skipPopRef.current = false;
      leaveAfterPopRef.current = null;
      setPageShowTick((tick) => tick + 1);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  useEffect(() => {
    if (!unsavedActive) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (isIsolationNavigationConfirmed()) return;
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
    if (leavingRef.current || isErrorDocumentNavigationPending() || isIsolationNavigationPending()) return;
    if (backSentinelActive && !guardOpen) {
      if (skipPopRef.current) return;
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
      guardIdxRef.current = null;
      if (window.history.state?.worklazyUnsavedGuard) {
        skipPopRef.current = true;
        window.history.back();
      }
    }
  }, [backSentinelActive, guardOpen, location.key, pageShowTick]);

  useEffect(() => {
    const onPopState = () => {
      if (skipPopRef.current) {
        skipPopRef.current = false;
        const deferred = leaveAfterPopRef.current;
        leaveAfterPopRef.current = null;
        deferred?.();
        if (!deferred && !leavingRef.current) {
          setPageShowTick((tick) => tick + 1);
        }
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
  const normalizedPath = normalizeAppRoutePath(location.pathname);
  const recentToolId = toolIdForPersonalization(normalizedPath);
  useEffect(() => { if (recentToolId) personalization.record(recentToolId); }, [recentToolId]);
  useEffect(() => {
    routineSessionStore.consumeRoutineIsolationTransferOnBoot(window.location.pathname);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || (event.key === PERSONALIZATION_KEYS.recent || event.key === PERSONALIZATION_KEYS.favorites)) personalization.refresh();
      if (event.key === null || event.key.startsWith("worklazy:")) workDeskStore.refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const redactorActive = isRedactorPath(location.pathname);
  const redactorDocument = isRedactorDocument();
  useEffect(() => {
    if (!import.meta.env.PROD || redactorActive === redactorDocument) return;
    navigateAcrossIsolation(window.location.href, "replace", { skipBeforeUnload: !hasUnsavedWork() });
  }, [redactorActive, redactorDocument]);
  const officeEditorAppActive = normalizedPath === "/tools/office-editor/app"
    || normalizedPath === "/tools/pdf-converter/document-to-pdf"
    || normalizedPath === "/tools/document-compare/page-view";
  const excelPreserveActive = normalizedPath === "/tools/excel-merger/xls-preserve";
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
    const syncViewport = (event: MediaQueryList | MediaQueryListEvent) => setIsMobileViewport(event.matches);
    syncViewport(mobileViewport);
    const closeAtDesktop = (event: MediaQueryListEvent) => {
      if (!event.matches) setMobileMenuOpen(false);
    };
    mobileViewport.addEventListener("change", syncViewport);
    mobileViewport.addEventListener("change", closeAtDesktop);
    return () => {
      mobileViewport.removeEventListener("change", syncViewport);
      mobileViewport.removeEventListener("change", closeAtDesktop);
    };
  }, []);

  const toggleSidebar = () => {
    if (window.matchMedia("(max-width: 820px)").matches) {
      setMobileMenuOpen(true);
      return;
    }
    if (!sidebarCollapsed && transientSidebarCollapsed && !transientDismissed) {
      setTransientDismissed(true);
      return;
    }
    setTransientSidebarCollapsed(false);
    if (sidebarCollapsed) setTransientDismissed(true);
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      try {
        window.localStorage.setItem("worklazy:sidebar-collapsed", next ? "1" : "0");
      } catch {
        // Storage may be unavailable; the sidebar still toggles for this session.
      }
      return next;
    });
  };

  const focusMainContent = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    document.getElementById("main-content")?.focus();
  };

  // Custom guard message: the first hasWork registration carrying a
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
      <div className={cn("app-shell", effectiveSidebarCollapsed && "wl-collapsed", focusMode === "editor" && "editor-mode")}
        data-sidebar-persisted-collapsed={sidebarCollapsed ? "true" : "false"}
        data-sidebar-transient={(!sidebarCollapsed && transientSidebarCollapsed && !transientDismissed) ? "true" : "false"}
        onFocusCapture={event => revealShellFocus(event.target)}
        onKeyUpCapture={revealShellTab}>
      <RouteSeo />
      <OfficeIsolationBoundary active={officeEditorAppActive} isolationDocument={officeIsolationDocument} />
      <ExcelPreserveIsolationBoundary active={excelPreserveActive} isolationDocument={excelIsolationDocument} language={language} />
      <AnalyticsLoader ready={pageReady} />
      <AdSenseLoader ready={adReady} terminalIneligible={terminalAdState} />
      <a href="#main-content" className="wl-skip-link" onClick={focusMainContent}>{t("navigation.skipToContent")}</a>
      <aside className="sidebar glass-panel" aria-label={t("navigation.primaryLabel")} inert={effectiveSidebarCollapsed || undefined}>
        <AppShellSidebarBody language={language} toolCategories={toolCategories} tools={tools} />
      </aside>

      <header className="mobile-header glass-bar">
        <NavLink className="mobile-brand" to={localizedPath(language, "/")} aria-label={`Worklazy Tools ${t("navigation.home")}`}>
          <BrandWordmark variant="mobile" />
        </NavLink>
        <div className="mobile-header-actions">
          {isMobileViewport && (
            <button
              type="button"
              className="wl-icon-button wl-theme-button"
              onClick={toggleColorScheme}
              aria-label={t(isDark ? "theme.toggleLight" : "theme.toggleDark")}
              title={t(isDark ? "theme.toggleLight" : "theme.toggleDark")}
            >
              {isDark ? <Sun size={19} /> : <Moon size={19} />}
            </button>
          )}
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

      {focusMode !== "editor" && <TopBar isMobileViewport={isMobileViewport} isDark={isDark} accent={accent} onToggleColorScheme={toggleColorScheme} onToggleAccent={toggleAccentFamily} onToggleSidebar={toggleSidebar} sidebarCollapsed={effectiveSidebarCollapsed} onGuardedNavigate={requestGuardedNavigate} onOpenWorkDesk={() => setWorkDeskOpen(true)} />}

      <main className={`main-content${redactorActive ? " redactor-main-content" : ""}`} id="main-content" tabIndex={-1}>
        <HandoffRecoveryHost />
        {focusMode !== "editor" && !redactorActive && <RoutineStepperBar />}
        <RouteErrorBoundary>
          {(!redactorActive || redactorDocument) && <Outlet />}
          {redactorActive && !redactorDocument && <DocumentRedactorFallback />}
        </RouteErrorBoundary>
        {adReady && shouldShowCoupangBanner(normalizedPath) && <CoupangBanner routeKey={normalizedPath} />}
        <AppShellFooter language={language} />
      </main>
      <UnsavedWorkDialog
        open={guardOpen}
        kind={getUnsavedWorkKind()}
        message={guardMessage}
        onStay={closeGuardStay}
        onLeave={confirmGuardLeave}
      />
      <WorkDeskDrawer open={workDeskOpen} onOpenChange={setWorkDeskOpen} />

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
        <AppShellMobileSheetBody
          language={language}
          toolCategories={toolCategories}
          tools={tools}
          onOpenWorkDesk={() => {
            setMobileMenuOpen(false);
            setWorkDeskOpen(true);
          }}
        />
      </SheetContent>
      </div>
    </Sheet>
    </FileDropProvider>
    </GuardedNavigateContext.Provider>
    </FocusModeContext.Provider>
  );
}

function OfficeIsolationBoundary({ active, isolationDocument }: { active: boolean; isolationDocument: boolean }) {
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (active && !isolationDocument) {
      const target = new URL(window.location.href);
      target.pathname = target.pathname.replace(/\/?$/, "/");
      navigateAcrossIsolation(target.href, "replace", { skipBeforeUnload: !hasUnsavedWork() });
      return;
    }
    if (!active && isolationDocument) {
      navigateAcrossIsolation(window.location.href, "replace", { skipBeforeUnload: !hasUnsavedWork() });
    }
  }, [active, isolationDocument]);

  return null;
}

function ExcelPreserveIsolationBoundary({ active, isolationDocument, language }: { active: boolean; isolationDocument: boolean; language: "ko" | "en" }) {
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (active && !isolationDocument) {
      const target = new URL(window.location.href);
      target.pathname = withSiteBasePath(localizedPath(language, "/tools/excel-merger/xls-preserve/"), import.meta.env.BASE_URL);
      navigateAcrossIsolation(target.href, "replace", { skipBeforeUnload: !hasUnsavedWork() });
      return;
    }
    if (!active && isolationDocument) {
      navigateAcrossIsolation(window.location.href, "replace", { skipBeforeUnload: !hasUnsavedWork() });
    }
  }, [active, isolationDocument, language]);

  return null;
}
