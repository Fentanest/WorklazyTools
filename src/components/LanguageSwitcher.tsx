import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import { setAdIneligible } from "../app/adEligibility";
import { holdAutoReload, release } from "../app/chunkRecovery";
import { crossesIsolationBoundary, isRedactorDocument, isRedactorPath, navigateAcrossIsolation } from "../app/redactorIsolation";
import { withSiteBasePath } from "../app/siteBasePath";
import { ensureLanguageLoaded, isLanguageReady } from "../i18n/config";
import { localizedPath, storeLanguage, stripLanguagePrefix, type AppLanguage } from "../i18n/languages";
import { useAppLanguage } from "../i18n/routing";
import { useGuardedNavigate } from "./AppShell";
import { Button } from "./ui/button";

const LANGUAGE_OPTIONS = ["ko", "en"] as const;

function normalizeToolPath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

export function LocaleSwitchErrorAlert({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useTranslation("common");
  const alert = (
    <div
      role="alert"
      data-testid="locale-switch-error"
      className="fixed right-4 bottom-20 left-4 z-[95] mx-auto flex max-w-md flex-col gap-3 rounded-2xl border border-destructive/40 bg-card p-4 text-sm text-foreground shadow-lg sm:bottom-4 sm:left-auto"
    >
      <p className="leading-relaxed">{t("language.switchFailed")}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" data-testid="locale-switch-reload" onClick={() => window.location.reload()}>
          {t("language.reloadPage")}
        </Button>
        <Button type="button" size="sm" variant="outline" data-testid="locale-switch-dismiss" onClick={onDismiss}>
          {t("actions.close")}
        </Button>
      </div>
    </div>
  );
  return typeof document !== "undefined" ? createPortal(alert, document.body) : alert;
}

export function LanguageSwitcher({ compact = false }: { compact?: boolean }) {
  const { t, i18n } = useTranslation("common");
  const language = useAppLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  const guardedNavigate = useGuardedNavigate();
  const requestIdRef = useRef(0);
  const pendingLanguageRef = useRef<AppLanguage | null>(null);
  const ownsPendingAdFlagRef = useRef(false);
  const [switchError, setSwitchError] = useState(false);

  const clearPendingState = () => {
    pendingLanguageRef.current = null;
    if (ownsPendingAdFlagRef.current) {
      ownsPendingAdFlagRef.current = false;
      setAdIneligible("routePending", false);
    }
  };

  useEffect(() => {
    requestIdRef.current += 1;
    clearPendingState();
    setSwitchError(false);
    return () => {
      requestIdRef.current += 1;
      clearPendingState();
    };
  }, [location.pathname, location.search, location.hash]);

  const selectLanguage = (nextLanguage: AppLanguage) => {
    if (nextLanguage === language) {
      requestIdRef.current += 1;
      clearPendingState();
      setSwitchError(false);
      return;
    }
    const currentPath = normalizeToolPath(stripLanguagePrefix(location.pathname));
    const destination = localizedPath(nextLanguage, currentPath);
    const targetUrl = `${destination}${location.search}${location.hash}`;
    const targetHref = `${withSiteBasePath(destination, import.meta.env.BASE_URL)}${location.search}${location.hash}`;
    const crossesIsolation = isRedactorDocument() || isRedactorPath(location.pathname)
      || (import.meta.env.PROD && crossesIsolationBoundary(location.pathname, destination));
    if (crossesIsolation) {
      guardedNavigate(destination, (isolationMode) => {
        storeLanguage(nextLanguage);
        navigateAcrossIsolation(targetHref, isolationMode ?? "assign", {
          skipBeforeUnload: Boolean(isolationMode),
        });
      });
      return;
    }
    if (isLanguageReady(nextLanguage)) {
      requestIdRef.current += 1;
      clearPendingState();
      setSwitchError(false);
      storeLanguage(nextLanguage);
      if (i18n.resolvedLanguage !== nextLanguage) void i18n.changeLanguage(nextLanguage);
      document.documentElement.lang = nextLanguage;
      navigate(targetUrl);
      return;
    }
    if (pendingLanguageRef.current === nextLanguage) return;
    const requestId = ++requestIdRef.current;
    pendingLanguageRef.current = nextLanguage;
    ownsPendingAdFlagRef.current = true;
    setSwitchError(false);
    setAdIneligible("routePending", true);
    holdAutoReload();
    void ensureLanguageLoaded(nextLanguage).then(() => {
      release();
      if (requestIdRef.current !== requestId) return;
      clearPendingState();
      setSwitchError(false);
      storeLanguage(nextLanguage);
      if (i18n.resolvedLanguage !== nextLanguage) void i18n.changeLanguage(nextLanguage);
      document.documentElement.lang = nextLanguage;
      navigate(targetUrl);
    }, () => {
      release();
      if (requestIdRef.current !== requestId) return;
      clearPendingState();
      setSwitchError(true);
    });
  };

  return (
    <>
      <select
        data-ui-component="language-switcher"
        className={`ui-language-switcher${compact ? " ui-compact" : ""}`}
        aria-label={t("language.switchLabel")}
        value={language}
        onChange={(event) => {
          const nextLanguage = event.target.value;
          if (nextLanguage === "ko" || nextLanguage === "en") selectLanguage(nextLanguage);
        }}
      >
        {LANGUAGE_OPTIONS.map((item) => (
          <option key={item} value={item}>
            {item.toUpperCase()}
          </option>
        ))}
      </select>
      {switchError && <LocaleSwitchErrorAlert onDismiss={() => setSwitchError(false)} />}
    </>
  );
}
