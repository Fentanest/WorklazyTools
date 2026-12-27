import { Briefcase, CircleHelp, Grid2X2, Home, LockKeyhole, MessageSquarePlus, Search } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, useLocation } from "react-router-dom";

import { usePersonalization } from "../app/personalization";
import { matchTools } from "../app/toolSearch";
import type { ToolCategoryDefinition } from "../app/toolRegistry";
import { GITHUB_ISSUES_URL } from "../constants/links";
import { localizedPath } from "../i18n/languages";
import type { LocalizedTool } from "../i18n/useToolCatalog";
import { cn } from "../lib/utils";
import { normalizeAppRoutePath } from "./appShellPaths";
import { trackToolOpen } from "./AnalyticsLoader";
import { BrandWordmark } from "./BrandWordmark";
import { getToolIconTone } from "./toolAccentStyles";

export const primaryNavigation = [
  { to: "/", labelKey: "navigation.home", icon: Home, end: true },
  { to: "/tools", labelKey: "navigation.allTools", icon: Grid2X2, end: true },
  { to: "/about", labelKey: "navigation.about", icon: CircleHelp, end: true },
];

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
  const currentPath = normalizeAppRoutePath(location.pathname);
  const active = currentPath === to;
  return (
    <Link className={`sidebar-link${active ? " active" : ""}`} aria-current={active ? "page" : undefined} to={localizedPath(language, to)}>
      <span className="nav-icon nav-icon-plain"><Icon size={17} /></span>
      <span>{label}</span>
    </Link>
  );
}

export function AppShellSidebarBody({ language, toolCategories, tools }: {
  language: "ko" | "en";
  toolCategories: ToolCategoryDefinition[];
  tools: LocalizedTool[];
}) {
  const { t } = useTranslation("common");
  const { favorites } = usePersonalization();
  const favoriteTools = favorites
    .map((id) => tools.find((tool) => tool.id === id))
    .filter((tool): tool is LocalizedTool => Boolean(tool));
  return (
    <>
      <NavLink className="brand-slot" to={localizedPath(language, "/")} aria-label={`Worklazy Tools ${t("navigation.home")}`}>
        <BrandWordmark />
      </NavLink>

      <nav className="sidebar-nav">
        <div className="nav-group">
          <p className="nav-caption">{t("navigation.browse")}</p>
          {primaryNavigation.slice(0, 2).map((item) => (
            <NavItem key={item.to} {...item} language={language} label={t(item.labelKey as never)} />
          ))}
        </div>

        {favoriteTools.length > 0 && (
          <div className="nav-group" data-testid="sidebar-favorites">
            <p className="nav-caption">{t("navigation.favorites")}</p>
            {favoriteTools.map((tool) => {
              const Icon = tool.icon;
              return (
                <NavLink className={({ isActive }) => `sidebar-link${isActive ? " active" : ""}`} key={`favorite-${tool.id}`} to={tool.path} onClick={() => trackToolOpen(tool.id, "sidebar", language)}>
                  <span className={cn("nav-icon tone-icon-badge")} data-icon-tone={getToolIconTone(tool.id)}><Icon size={17} /></span>
                  <span>{tool.shortTitle}</span>
                </NavLink>
              );
            })}
          </div>
        )}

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
    </>
  );
}

export function AppShellMobileSheetBody({ language, toolCategories, tools, onOpenWorkDesk }: {
  language: "ko" | "en";
  toolCategories: ToolCategoryDefinition[];
  tools: LocalizedTool[];
  onOpenWorkDesk?: () => void;
}) {
  const { t } = useTranslation("common");
  const { favorites } = usePersonalization();
  const [query, setQuery] = useState("");
  const searchableTools = useMemo(() => {
    const categoryById = new Map(toolCategories.map((category) => [category.id, category]));
    return tools.map((tool) => ({
      ...tool,
      categoryLabel: categoryById.get(tool.category)?.label ?? "",
      categoryShortLabel: categoryById.get(tool.category)?.shortLabel ?? "",
    }));
  }, [toolCategories, tools]);
  const trimmed = query.trim();
  const matched = useMemo(() => matchTools(searchableTools, query), [searchableTools, query]);
  const favoriteTools = trimmed ? [] : favorites
    .map((id) => searchableTools.find((tool) => tool.id === id))
    .filter((tool): tool is (typeof searchableTools)[number] => Boolean(tool));
  const groups = toolCategories
    .map((category) => ({
      category,
      tools: (trimmed ? matched : searchableTools).filter((tool) => tool.category === category.id),
    }))
    .filter((group) => group.tools.length > 0);

  const renderTool = (tool: (typeof searchableTools)[number], extraClass = "") => {
    const Icon = tool.icon;
    return (
      <NavLink className={`sheet-tool-item${extraClass ? ` ${extraClass}` : ""}`} to={tool.path} key={tool.id} onClick={() => trackToolOpen(tool.id, "mobile_sheet", language)}>
        <span className="grid size-[43px] shrink-0 place-items-center rounded-[13px] shadow-[inset_0_1px_1px_rgba(255,255,255,.65)] tone-icon-badge" data-icon-tone={getToolIconTone(tool.id)}><Icon size={22} /></span>
        <span><strong>{tool.title}</strong><small>{tool.description}</small></span>
      </NavLink>
    );
  };

  return (
    <>
      <div className="sheet-search">
        <Search size={17} aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("navigation.sheetSearchPlaceholder")}
          aria-label={t("navigation.sheetSearchPlaceholder")}
        />
      </div>
      <div className="sheet-tool-list min-h-0 flex-1 overflow-y-auto">
        {onOpenWorkDesk && (
          <button type="button" className="sheet-tool-item" data-testid="mobile-workdesk-button" onClick={onOpenWorkDesk}>
            <span className="grid size-[43px] shrink-0 place-items-center rounded-[13px] shadow-[inset_0_1px_1px_rgba(255,255,255,.65)] tone-icon-badge" data-icon-tone="utility"><Briefcase size={22} /></span>
            <span><strong>{t("navigation.workDeskLabel" as never, { defaultValue: "My Work Desk" })}</strong><small>{t("navigation.workDeskDescription" as never, { defaultValue: "Profile, routines, saved items and backup" })}</small></span>
          </button>
        )}
        {favoriteTools.length > 0 && (
          <>
            <p className="sheet-category-heading">{t("navigation.favorites")}</p>
            {favoriteTools.map((tool) => (
              <Fragment key={`favorite-${tool.id}`}>{renderTool(tool, "sheet-tool-favorite-item")}</Fragment>
            ))}
          </>
        )}
        {groups.map(({ category, tools: categoryTools }) => (
          <Fragment key={category.id}>
            <p className="sheet-category-heading">{category.shortLabel}</p>
            {categoryTools.map((tool) => <Fragment key={tool.id}>{renderTool(tool)}</Fragment>)}
          </Fragment>
        ))}
        {trimmed !== "" && matched.length === 0 && <p className="sheet-empty">{t("navigation.sheetEmpty")}</p>}
        <a className="sheet-tool-item" href={GITHUB_ISSUES_URL} target="_blank" rel="noreferrer">
          <span className="grid size-[43px] shrink-0 place-items-center rounded-[13px] shadow-[inset_0_1px_1px_rgba(255,255,255,.65)] tone-icon-badge" data-icon-tone="utility"><MessageSquarePlus size={22} /></span>
          <span><strong>{t("footer.feedback")}</strong><small>{t("footer.feedbackDescription")}</small></span>
        </a>
      </div>
    </>
  );
}

export function AppShellFooter({ language }: { language: "ko" | "en" }) {
  const { t } = useTranslation("common");
  return (
    <footer className="global-footer">
      <span>© {new Date().getFullYear()} Worklazy Tools</span>
      <nav aria-label={t("footer.policyLabel")}>
        <NavLink to={localizedPath(language, "/about")}>{t("footer.service")}</NavLink>
        <NavLink to={localizedPath(language, "/changelog")}>{t("footer.changelog")}</NavLink>
        <NavLink to={localizedPath(language, "/privacy")}>{t("footer.privacy")}</NavLink>
        <NavLink to={localizedPath(language, "/terms")}>{t("footer.terms")}</NavLink>
        <NavLink to={localizedPath(language, "/licenses")}>{t("footer.licenses")}</NavLink>
        <NavLink to={localizedPath(language, "/contact")}>{t("footer.contact")}</NavLink>
      </nav>
    </footer>
  );
}
