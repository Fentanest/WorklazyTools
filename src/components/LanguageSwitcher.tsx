import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import { setAdIneligible } from "../app/adEligibility";
import { holdAutoReload, release } from "../app/chunkRecovery";
import { isRedactorDocument, isRedactorPath } from "../app/redactorIsolation";
import { withSiteBasePath } from "../app/siteBasePath";
import { ensureLanguageLoaded, isLanguageReady } from "../i18n/config";
import { localizedPath, storeLanguage, stripLanguagePrefix, type AppLanguage } from "../i18n/languages";
import { useAppLanguage } from "../i18n/routing";

const LANGUAGE_OPTIONS = ["ko", "en"] as const;

function normalizeToolPath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

export function LanguageSwitcher({ compact = false }: { compact?: boolean }) {
  const { t, i18n } = useTranslation("common");
  const language = useAppLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  const requestIdRef = useRef(0);
  const pendingLanguageRef = useRef<AppLanguage | null>(null);
  const ownsPendingAdFlagRef = useRef(false);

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
    return () => {
      requestIdRef.current += 1;
      clearPendingState();
    };
  }, [location.pathname, location.search, location.hash]);

  const selectLanguage = (nextLanguage: AppLanguage) => {
    if (nextLanguage === language) {
      requestIdRef.current += 1;
      clearPendingState();
      return;
    }
    const currentPath = normalizeToolPath(stripLanguagePrefix(location.pathname));
    const destination = localizedPath(nextLanguage, currentPath);
    const targetUrl = `${destination}${location.search}${location.hash}`;
    if (isRedactorDocument() || isRedactorPath(location.pathname)) {
      storeLanguage(nextLanguage);
      window.location.assign(`${withSiteBasePath(destination, import.meta.env.BASE_URL)}${location.search}${location.hash}`);
      return;
    }
    if (isLanguageReady(nextLanguage)) {
      requestIdRef.current += 1;
      clearPendingState();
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
    setAdIneligible("routePending", true);
    holdAutoReload();
    void ensureLanguageLoaded(nextLanguage).then(() => {
      release();
      if (requestIdRef.current !== requestId) return;
      clearPendingState();
      storeLanguage(nextLanguage);
      if (i18n.resolvedLanguage !== nextLanguage) void i18n.changeLanguage(nextLanguage);
      document.documentElement.lang = nextLanguage;
      navigate(targetUrl);
    }, () => {
      release();
      if (requestIdRef.current !== requestId) return;
      clearPendingState();
      storeLanguage(nextLanguage);
      navigate(targetUrl);
    });
  };

  return (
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
  );
}
