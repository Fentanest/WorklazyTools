import { Briefcase, Github, Moon, PanelLeftClose, PanelLeftOpen, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";

import { GITHUB_ISSUES_URL } from "../constants/links";
import type { WorklazyAccent } from "../hooks/useWorklazyTheme";
import { AppInstallControl } from "./AppInstallControl";
import { LanguageSwitcher } from "./LanguageSwitcher";
import type { GuardedPerform } from "./AppShell";
import { TopbarSearch } from "./TopbarSearch";

export const GITHUB_REPO_URL = GITHUB_ISSUES_URL.replace(/\/issues\/?$/, "");

export function TopBar({ isMobileViewport, isDark, accent, onToggleColorScheme, onToggleAccent, onToggleSidebar, sidebarCollapsed, onGuardedNavigate, onOpenWorkDesk }: {
  isMobileViewport: boolean;
  isDark: boolean;
  accent: WorklazyAccent;
  onToggleColorScheme: () => void;
  onToggleAccent: () => void;
  onToggleSidebar: () => void;
  sidebarCollapsed: boolean;
  onGuardedNavigate: (to: string, perform: GuardedPerform) => void;
  onOpenWorkDesk: () => void;
}) {
  const { t } = useTranslation("common");
  const CollapseIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;
  const colorLabel = t(isDark ? "theme.toggleLight" : "theme.toggleDark");

  return (
    <div className="wl-topbar" role="region" aria-label={t("topbar.regionLabel")}>
      {!isMobileViewport && (
        <button
          type="button"
          className="wl-icon-button"
          onClick={onToggleSidebar}
          aria-expanded={!sidebarCollapsed}
          aria-label={t(sidebarCollapsed ? "navigation.expandSidebar" : "navigation.collapseSidebar")}
        >
          <CollapseIcon size={20} />
        </button>
      )}
      <TopbarSearch onGuardedNavigate={onGuardedNavigate} />
      {!isMobileViewport && (
        <>
          <AppInstallControl variant="topbar" />
          <button
            type="button"
            className="wl-icon-button"
            data-testid="topbar-workdesk-button"
            onClick={onOpenWorkDesk}
            aria-label={t("topbar.workDeskLabel" as never, { defaultValue: "My Work Desk" })}
            title={t("topbar.workDeskLabel" as never, { defaultValue: "My Work Desk" })}
          >
            <Briefcase size={19} />
          </button>
          <LanguageSwitcher compact />
          <button
            type="button"
            className="wl-icon-button wl-theme-button"
            onClick={onToggleColorScheme}
            aria-label={colorLabel}
            title={colorLabel}
          >
            {isDark ? <Sun size={19} /> : <Moon size={19} />}
          </button>
          <button
            type="button"
            className="wl-icon-button wl-accent-button"
            onClick={onToggleAccent}
            aria-label={t("theme.toggleAccent", { accent: t(`theme.accents.${accent}` as never) })}
            title={t(`theme.accents.${accent}` as never)}
          >
            <span className="wl-theme-dot" aria-hidden="true" />
          </button>
          <a className="wl-icon-button wl-github-button" href={GITHUB_REPO_URL} target="_blank" rel="noreferrer" aria-label={t("topbar.githubLabel")}>
            <Github size={19} />
          </a>
        </>
      )}
    </div>
  );
}
