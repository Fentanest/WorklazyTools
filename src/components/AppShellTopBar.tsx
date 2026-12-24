import { Github, PanelLeftClose, PanelLeftOpen, Search, SunMoon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { GITHUB_ISSUES_URL } from "../constants/links";
import { localizedPath } from "../i18n/languages";
import { useAppLanguage } from "../i18n/routing";
import { trackToolOpen } from "./AnalyticsLoader";
import { LanguageSwitcher } from "./LanguageSwitcher";
import type { GuardedPerform } from "./AppShell";

export const GITHUB_REPO_URL = GITHUB_ISSUES_URL.replace(/\/issues\/?$/, "");

export function TopBar({ theme, onCycleTheme, onToggleSidebar, sidebarCollapsed, onGuardedNavigate }: {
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
