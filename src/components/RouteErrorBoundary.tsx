import { Component, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";

import { confirmToolReady, recoverChunkError } from "../app/chunkRecovery";
import { deferErrorNavigation, getRecovery, transferToRecovery } from "../app/memoryHandoff";
import { Button } from "./ui/button";
import { hasAdScriptPresent, setAdIneligible } from "../app/adEligibility";
import { withSiteBasePath } from "../app/siteBasePath";

class RouteBoundary extends Component<{ children: ReactNode; resetKey: string; onError?: () => void }, { failed: boolean; recovering: boolean; resetKey: string }> {
  state = { failed: false, recovering: false, resetKey: this.props.resetKey };
  private mounted = false;
  componentDidMount() { this.mounted = true; }
  componentWillUnmount() { this.mounted = false; }
  static getDerivedStateFromProps(props: { resetKey: string }, state: { resetKey: string }) {
    return props.resetKey === state.resetKey ? null : { failed: false, recovering: false, resetKey: props.resetKey };
  }
  static getDerivedStateFromError() {
    // Decide after commit, without flashing failure copy before recovery starts.
    return { failed: true, recovering: true };
  }
  componentDidCatch(error: unknown) {
    setAdIneligible("routeError", true);
    transferToRecovery();
    const resetKey = this.props.resetKey;
    // An isolated document may still be waiting for its preparation owner.
    void Promise.resolve(recoverChunkError(error)).then((recovering) => {
      if (!this.mounted || this.props.resetKey !== resetKey) return;
      this.setState({ recovering });
      if (!recovering) this.props.onError?.();
    });
  }
  render() { return this.state.failed ? <RouteFailure recovering={this.state.recovering} /> : this.props.children; }
}

export function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const location = useLocation();
  // Reset only failure state; remounting the healthy subtree would discard
  // document-comparison sessions when navigating from input to results.
  const handleError = () => {
    const pathSegments = location.pathname.split("/").filter(Boolean);
    const lang = pathSegments[0] || "en";
    if (pathSegments[1] === "error") {
      return;
    }
    // Auto Ads can outlive a React unmount, so transition to the separate
    // ad-free error document only when an AdSense script is already loaded.
    if (!hasAdScriptPresent()) {
      return;
    }
    const assign = () => window.location.assign(withSiteBasePath(`/${lang}/error/`, import.meta.env.BASE_URL));
    if (!deferErrorNavigation(assign)) assign();
  };
  return <RouteBoundary resetKey={`${location.pathname}${location.search}`} onError={handleError}>{children}</RouteBoundary>;
}

function RouteFailure({ recovering }: { recovering: boolean }) {
  const { t } = useTranslation("common");
  const notice = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    setAdIneligible("routeError", true);
    return () => setAdIneligible("routeError", false);
  }, []);
  useEffect(() => {
    notice.current?.focus();
  }, []);
  const homeHref = withSiteBasePath(`/${document.documentElement.lang || "en"}/`, import.meta.env.BASE_URL);
  const goHome = () => {
    window.location.assign(homeHref);
  };
  const retry = () => {
    window.location.assign(window.location.href);
  };
  return (
    <div className="page tool-page tool-route-loading outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" role={recovering ? "status" : "alert"} tabIndex={-1} ref={notice} data-route-error={recovering ? undefined : true} data-route-recovering={recovering ? true : undefined}>
      <div className="grid max-w-lg gap-4 px-4 text-center text-foreground">
        {recovering ? (
          <>
            <p>{t("recovery.reloading")}</p>
            {getRecovery() ? <a href={homeHref}>{t("recovery.goHome")}</a> : <Button type="button" onClick={goHome}>{t("recovery.goHome")}</Button>}
          </>
        ) : (
          <>
            <h1 className="text-xl font-semibold text-foreground">{t("recovery.toolFailed")}</h1>
            <div className="flex flex-wrap justify-center gap-2">
              <Button type="button" onClick={retry}>{t("recovery.retry")}</Button>
              {getRecovery() ? <a href={homeHref}>{t("recovery.goHome")}</a> : <Button type="button" variant="outline" onClick={goHome}>{t("recovery.goHome")}</Button>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Mount this INSIDE Suspense: its fallback commit is not tool success.
export function ToolReady({ children }: { children: ReactNode }) {
  const location = useLocation();
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!document.querySelector("[data-route-error], .tool-route-loading")) confirmToolReady();
    });
    return () => cancelAnimationFrame(frame);
  }, [location.pathname, location.search]);
  return children;
}
