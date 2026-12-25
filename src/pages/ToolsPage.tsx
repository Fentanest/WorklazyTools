import { ArrowRight, LayoutGrid, List, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { type ToolAccent, type ToolCategoryId } from "../app/toolRegistry";
import { matchTools, normalizeSearchText } from "../app/toolSearch";
import { normalizeToolsSearch, toolFilterValues } from "../app/publicService";
import { useAppLanguage } from "../i18n/routing";
import { trackToolOpen } from "../components/AnalyticsLoader";
import { PrivacyBanner } from "../components/PrivacyBanner";
import { FavoriteToolButton, ToolCard } from "../components/ToolCard";
import { getToolIconTone } from "../components/toolAccentStyles";
import { PageHeader } from "../components/ui";
import { useToolCatalog } from "../i18n/useToolCatalog";
import { cn } from "../lib/utils";

type CategoryFilter = "all" | ToolCategoryId;

export function ToolsPage() {
  const { t } = useTranslation(["tools", "common"]);
  const { toolCategories, tools } = useToolCatalog();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const language = useAppLanguage();
  const [view, setView] = useState<"list" | "grid">(() => {
    try { return localStorage.getItem("worklazy:tools-view") === "grid" ? "grid" : "list"; } catch { return "list"; }
  });
  const canonicalSearch = normalizeToolsSearch(location.search);
  const filters = new URLSearchParams(canonicalSearch);
  const from = filters.get("from") ?? "";
  const action = filters.get("do") ?? "";
  const stateQuery = typeof location.state?.worklazySearchQuery === "string" ? location.state.worklazySearchQuery : null;
  const routeQuery = stateQuery ?? searchParams.get("q") ?? "";
  const [searchDraft, setSearchDraft] = useState({ routeKey: location.key, query: routeQuery });
  const query = searchDraft.routeKey === location.key ? searchDraft.query : routeQuery;
  if (searchDraft.routeKey !== location.key) setSearchDraft({ routeKey: location.key, query: routeQuery });
  const requestedCategory = filters.get("category");
  const activeCategory: CategoryFilter = isToolCategory(requestedCategory) ? requestedCategory : "all";
  const normalizedQuery = normalizeSearchText(query);
  const searchInput = useRef<HTMLInputElement>(null);

  // Migrate old ?q= links into route state before this page becomes eligible
  // for third-party SDKs. New searches never put free text in the URL.
  useEffect(() => {
    const legacyQuery = searchParams.get("q");
    if (legacyQuery !== null) {
      const next = new URLSearchParams(searchParams);
      next.delete("q");
      navigate({ pathname: location.pathname, search: next.toString() }, { replace: true, state: { ...location.state, worklazySearchQuery: legacyQuery ?? stateQuery ?? "" } });
      return;
    }
    if (location.search !== canonicalSearch || location.hash) {
      navigate({ pathname: location.pathname, search: canonicalSearch, hash: "" }, { replace: true, state: location.state });
      return;
    }
  }, [canonicalSearch, location.pathname, location.search, location.hash, location.state, navigate, stateQuery]);

  const groupedTools = useMemo(() => toolCategories
    .filter((category) => activeCategory === "all" || category.id === activeCategory)
    .map((category) => ({
      category,
      tools: matchTools(tools.filter((tool) => tool.category === category.id && (!from || tool.inputTopics.some(topic => topic === from)) && (!action || tool.actions.includes(action as typeof tool.actions[number]))).map((tool) => ({
        ...tool,
        categoryLabel: category.label,
        categoryShortLabel: category.shortLabel,
      })), query),
    }))
    .filter((group) => group.tools.length > 0), [activeCategory, from, action, query, toolCategories, tools]);

  const visibleToolCount = groupedTools.reduce((count, group) => count + group.tools.length, 0);
  const showSuggestions = visibleToolCount === 0 && Boolean(normalizedQuery);
  const selectFilter = (key: "category" | "from" | "do", value: string) => {
    // Read at event time: a preceding navigation may not have rendered yet.
    const next = new URLSearchParams(normalizeToolsSearch(window.location.search));
    if (!value || value === "all") next.delete(key); else next.set(key, value);
    navigate({ pathname: location.pathname, search: normalizeToolsSearch(next.toString()), hash: "" }, { replace: true, state: { ...location.state, worklazySearchQuery: query } });
  };
  const selectCategory = (category: CategoryFilter) => selectFilter("category", category);
  const selectView = (next: "list" | "grid") => {
    setView(next);
    try { localStorage.setItem("worklazy:tools-view", next); } catch { /* Still usable without storage. */ }
  };

  return (
    <div
      className="page standard-page page-enter tools-index-page"
      data-ad-content-ready={visibleToolCount > 0 || showSuggestions ? "true" : undefined}
      data-ad-unavailable={visibleToolCount === 0 && !normalizedQuery ? "true" : undefined}
    >
      <PageHeader eyebrow={t("tools:index.eyebrow")} title={t("tools:index.title")} description={t("tools:index.description")} />
      <div className="min-[821px]:mt-7 min-[821px]:mb-3 min-[821px]:flex min-[821px]:flex-wrap min-[821px]:items-end min-[821px]:gap-3">
        <div className="tool-search min-[821px]:m-0 min-[821px]:min-w-[180px] min-[821px]:flex-1">
          <Search size={19} />
          <input ref={searchInput} data-testid="tools-search-input" value={query} onChange={(event) => setSearchDraft({ routeKey: location.key, query: event.target.value })} placeholder={t("tools:index.searchPlaceholder")} aria-label={t("tools:index.searchLabel")} />
          {normalizedQuery && <span className="tool-search-count" data-testid="tools-search-status" role="status" aria-atomic="true">{t("common:format.tools", { count: visibleToolCount })}</span>}
        </div>

        <div className="tool-catalog-controls min-[821px]:m-0! min-[821px]:min-w-0! min-[821px]:max-w-full min-[821px]:flex-nowrap! min-[821px]:gap-2!">
          {(["from", "do"] as const).map((key) => <label key={key} className="min-w-0 min-[821px]:flex-[0_0_auto]!">{t(`tools:index.${key}Label`)}<select className="w-full min-w-0" data-testid={`tools-${key}-filter`} value={key === "from" ? from : action} onChange={(event) => selectFilter(key, event.target.value)}><option value="">{t("tools:index.any")}</option>{toolFilterValues[key].map((value) => <option key={value} value={value}>{t(`tools:index.${key}Options.${value}` as never)}</option>)}</select></label>)}
          <div className="tool-view-switch shrink-0" role="group" aria-label={t("tools:index.viewLabel")}>
            <button type="button" data-testid="tools-view-list" className="shrink-0 whitespace-nowrap" aria-pressed={view === "list"} onClick={() => selectView("list")}><List size={17} aria-hidden="true" />{t("tools:index.listView")}</button>
            <button type="button" data-testid="tools-view-grid" className="shrink-0 whitespace-nowrap" aria-pressed={view === "grid"} onClick={() => selectView("grid")}><LayoutGrid size={17} aria-hidden="true" />{t("tools:index.gridView")}</button>
          </div>
        </div>
      </div>

      <div className="tool-category-filter min-[821px]:overflow-x-visible min-[821px]:flex-wrap" role="group" aria-label={t("tools:index.categoryLabel")}>
        <button type="button" className={cn(activeCategory === "all" && "bg-foreground text-background shadow-lg [&_small]:bg-background/20 [&_small]:text-inherit")} aria-pressed={activeCategory === "all"} onClick={() => selectCategory("all")}>
          <LayoutGrid size={17} /><span>{t("tools:index.all")}</span><small>{tools.length}</small>
        </button>
        {toolCategories.map((category) => {
          const Icon = category.icon;
          const count = tools.filter((tool) => tool.category === category.id).length;
          return (
            <button
              type="button"
              className={cn(activeCategory === category.id && "bg-[var(--brand)] text-white shadow-lg [&_small]:bg-white/20 [&_small]:text-inherit")}
              aria-label={`${category.label} ${t("common:format.tools", { count })}`}
              aria-pressed={activeCategory === category.id}
              key={category.id}
              onClick={() => selectCategory(category.id)}
            >
              <Icon size={17} /><span>{category.shortLabel}</span><small>{count}</small>
            </button>
          );
        })}
      </div>

      <PrivacyBanner compact />

      <div className="tool-category-groups">
        {groupedTools.map(({ category, tools: categoryTools }) => {
          const Icon = category.icon;
          return (
            <section className="tool-category-section" key={category.id} aria-labelledby={`tool-category-${category.id}`}>
              <header className="tool-category-heading">
                <span className="grid size-[42px] place-items-center rounded-[13px] tone-icon-badge" data-icon-tone={category.id === "spreadsheets" ? "sheets" : category.id === "media" ? "media" : category.id === "documents" ? "documents" : "utility"}><Icon size={20} /></span>
                <span><h2 id={`tool-category-${category.id}`}>{category.label}</h2><p>{category.description}</p></span>
                <b>{t("common:format.tools", { count: categoryTools.length })}</b>
              </header>
              <div className={view === "list" ? "tool-list" : "tool-grid all-tools-grid"} data-testid="tool-results" data-view={view}>
                {categoryTools.map((tool) => {
                  const Icon = tool.icon;
                  return view === "grid" ? <ToolCard key={tool.id} tool={tool} headingLevel={3} /> : <div key={tool.id} className="relative"><Link to={tool.path} className="tool-list-row tool-list-row-with-favorite" data-ui-component="tool-card" onClick={() => trackToolOpen(tool.id, "tools_card", language)}><span className="tool-list-icon tone-icon-badge" data-icon-tone={getToolIconTone(tool.id)}><Icon size={22} aria-hidden="true" /></span><span><h3>{tool.title}</h3><p data-testid="tool-tagline">{tool.tagline}</p></span><ArrowRight size={18} aria-hidden="true" /></Link><FavoriteToolButton tool={tool} list /></div>;
                })}
              </div>
            </section>
          );
        })}
      </div>

      {!visibleToolCount && <div className="empty-search">
        <Search size={25} /><strong>{t("tools:index.emptyTitle")}</strong><span>{t("tools:index.emptyDescription")}</span>
        {showSuggestions && <button type="button" className="font-semibold text-primary underline" onClick={() => {
          setSearchDraft({ routeKey: location.key, query: "" });
          searchInput.current?.focus();
        }}>{language === "ko" ? "검색어 지우기" : "Clear search"}</button>}
      </div>}
      {showSuggestions && <section className="tool-category-groups mt-6" data-testid="tools-empty-suggestions">
        <h2 className="text-xl font-bold">{language === "ko" ? "분야별 도구 살펴보기" : "Explore tools by category"}</h2>
        {toolCategories.map(category => (
          <section className="tool-category-section" key={category.id}>
            <header className="tool-category-heading"><span><h3>{category.label}</h3><p>{category.description}</p></span></header>
            <ul className="flex flex-wrap gap-x-5 gap-y-2 px-4 pb-4">
              {tools.filter(tool => tool.category === category.id).slice(0, 3).map(tool => (
                <li key={tool.id}><Link className="font-semibold text-primary underline" to={tool.path}>{tool.title}</Link></li>
              ))}
            </ul>
          </section>
        ))}
      </section>}
    </div>
  );
}

const categoryActiveClasses = {
  green: "bg-green-700",
  blue: "bg-blue-700",
  violet: "bg-violet-700",
  orange: "bg-orange-700",
  pink: "bg-pink-700",
  sky: "bg-sky-700",
  coral: "bg-red-700",
} satisfies Record<ToolAccent, string>;

const categoryIconClasses = {
  green: "bg-green-100 text-green-700 dark:bg-green-950/70 dark:text-green-300",
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300",
  violet: "bg-violet-100 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300",
  orange: "bg-orange-100 text-orange-700 dark:bg-orange-950/70 dark:text-orange-300",
  pink: "bg-pink-100 text-pink-700 dark:bg-pink-950/70 dark:text-pink-300",
  sky: "bg-sky-100 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300",
  coral: "bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300",
} satisfies Record<ToolAccent, string>;

function isToolCategory(value: string | null): value is ToolCategoryId {
  return ["spreadsheets", "documents", "media", "text-data", "work", "security-share", "investment-research"].includes(value ?? "");
}
