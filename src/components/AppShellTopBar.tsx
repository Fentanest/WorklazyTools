import { Github, PanelLeftClose, PanelLeftOpen, SunMoon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { GITHUB_ISSUES_URL } from "../constants/links";
import { LanguageSwitcher } from "./LanguageSwitcher";
import type { GuardedPerform } from "./AppShell";
import { TopbarSearch } from "./TopbarSearch";

export const GITHUB_REPO_URL = GITHUB_ISSUES_URL.replace(/\/issues\/?$/, "");

export function TopBar({ theme, onCycleTheme, onToggleSidebar, sidebarCollapsed, onGuardedNavigate }: {
  theme: string;
  onCycleTheme: () => void;
  onToggleSidebar: () => void;
  sidebarCollapsed: boolean;
  onGuardedNavigate: (to: string, perform: GuardedPerform) => void;
}) {
  const { t } = useTranslation("common");
  const CollapseIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;

  return (
    <div className="wl-topbar" role="region" aria-label={t("topbar.regionLabel")}>
      <button type="button" className="wl-icon-button" onClick={onToggleSidebar} aria-label={t("topbar.toggleSidebar")}>
        <CollapseIcon size={20} />
      </button>
      <TopbarSearch onGuardedNavigate={onGuardedNavigate} />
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
