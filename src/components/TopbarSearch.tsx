import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { usePersonalization } from "../app/personalization";
import { navigateAcrossIsolation } from "../app/redactorIsolation";
import { withSiteBasePath } from "../app/siteBasePath";
import { matchTools } from "../app/toolSearch";
import { localizedPath } from "../i18n/languages";
import { useAppLanguage } from "../i18n/routing";
import { useToolCatalog } from "../i18n/useToolCatalog";
import { trackToolOpen } from "./AnalyticsLoader";
import type { GuardedPerform } from "./AppShell";
import { normalizeAppRoutePath } from "./appShellPaths";

export function TopbarSearch({ id, onGuardedNavigate }: { id?: string; onGuardedNavigate: (to: string, perform: GuardedPerform) => void }) {
  const { t } = useTranslation("common");
  const language = useAppLanguage();
  const { toolCategories, tools } = useToolCatalog();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const personal = usePersonalization();
  const [query, setQuery] = useState<string>(() => typeof location.state?.worklazySearchQuery === "string" ? location.state.worklazySearchQuery : searchParams.get("q") ?? "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [shortcut, setShortcut] = useState("Ctrl + K");
  const composingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLFormElement>(null);
  const optionRefs = useRef<(HTMLLIElement | null)[]>([]);
  const listId = useId();
  const statusId = useId();

  const searchableTools = useMemo(() => {
    const categoryById = new Map(toolCategories.map((category) => [category.id, category]));
    return tools.map((tool) => ({
      ...tool,
      categoryLabel: categoryById.get(tool.category)?.label ?? "",
      categoryShortLabel: categoryById.get(tool.category)?.shortLabel ?? "",
    }));
  }, [toolCategories, tools]);

  const matched = useMemo(() => matchTools(searchableTools, query), [searchableTools, query]);

  const displayedResults = useMemo(() => {
    if (query.trim()) return matched.slice(0, 8);
    const byId = new Map(searchableTools.map((tool) => [tool.id, tool]));
    const seen = new Set<string>();
    const ordered: typeof searchableTools = [];
    for (const toolId of [...personal.favorites, ...personal.recent]) {
      const tool = byId.get(toolId);
      if (!tool || seen.has(toolId)) continue;
      seen.add(toolId);
      ordered.push(tool);
    }
    for (const tool of searchableTools) {
      if (ordered.length >= 8) break;
      if (seen.has(tool.id)) continue;
      seen.add(tool.id);
      ordered.push(tool);
    }
    return ordered.slice(0, 8);
  }, [query, matched, searchableTools, personal.favorites, personal.recent]);

  const showPopup = open;
  const currentRoute = normalizeAppRoutePath(location.pathname);

  useEffect(() => {
    if (/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) setShortcut("⌘ K");
  }, []);

  useEffect(() => {
    setOpen(false);
    setActive(-1);
  }, [location.pathname, language]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) {
        setOpen(false);
        setActive(-1);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      if (event.altKey || event.shiftKey || event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if (target instanceof Element && target.closest("dialog[open], [role='dialog']")) return;
      if (document.querySelector("dialog[open]")) return;
      if (document.querySelector("[data-testid='pdf-finish-ready'] input:focus")) return;
      event.preventDefault();
      inputRef.current?.focus();
      setOpen(true);
      setActive(-1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!showPopup || !window.visualViewport) return;
    const box = boxRef.current;
    if (!box) return;
    const update = () => {
      const viewport = window.visualViewport;
      if (!viewport || !box.isConnected) return;
      const rect = box.getBoundingClientRect();
      const available = viewport.height - (rect.bottom - viewport.offsetTop) - 8;
      box.style.setProperty("--search-popup-max-height", `${Math.max(120, Math.min(320, available))}px`);
    };
    update();
    window.visualViewport.addEventListener("resize", update);
    return () => window.visualViewport?.removeEventListener("resize", update);
  }, [showPopup]);

  const runSubmitSearch = () => {
    inputRef.current?.blur();
    const to = localizedPath(language, "/tools");
    onGuardedNavigate(to, (isolationMode) => {
      trackToolOpen("topbar-search", "topbar", language);
      if (isolationMode) {
        navigateAcrossIsolation(withSiteBasePath(to, import.meta.env.BASE_URL), isolationMode, { skipBeforeUnload: true });
        return;
      }
      navigate(to, { state: { worklazySearchQuery: query.trim() } });
    });
    setOpen(false);
    setActive(-1);
  };

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (composingRef.current) return;
    runSubmitSearch();
  };

  const moveTo = (tool: (typeof searchableTools)[number]) => {
    inputRef.current?.blur();
    setOpen(false);
    setActive(-1);
    if (normalizeAppRoutePath(tool.path) === currentRoute) return;
    onGuardedNavigate(tool.path, (isolationMode) => {
      trackToolOpen(tool.id, "topbar", language);
      if (isolationMode) {
        navigateAcrossIsolation(withSiteBasePath(tool.path, import.meta.env.BASE_URL), isolationMode, { skipBeforeUnload: true });
        return;
      }
      navigate(tool.path);
    });
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!displayedResults.length) return;
      setOpen(true);
      setActive((current) => {
        if (current === -1) return event.key === "ArrowDown" ? 0 : displayedResults.length - 1;
        const next = current + (event.key === "ArrowDown" ? 1 : -1);
        if (next < 0) return displayedResults.length - 1;
        if (next >= displayedResults.length) return 0;
        return next;
      });
      return;
    }
    if (event.key === "Enter") {
      if (open && active >= 0 && active < displayedResults.length) {
        event.preventDefault();
        moveTo(displayedResults[active]);
      }
      return;
    }
    if (event.key === "Escape") {
      if (open) {
        setOpen(false);
        setActive(-1);
      } else {
        inputRef.current?.blur();
      }
    }
  };

  const activeId = active >= 0 && active < displayedResults.length ? `global-search-option-${displayedResults[active].id}` : undefined;
  const resultCount = query.trim() ? matched.length : displayedResults.length;

  useEffect(() => {
    if (!showPopup || active < 0) return;
    optionRefs.current[active]?.scrollIntoView({ block: "nearest" });
  }, [showPopup, active, displayedResults]);

  return (
    <form ref={boxRef} className="wl-search topbar-search" role="search" data-testid="global-tool-search" onSubmit={submitSearch}>
      <Search size={18} aria-hidden="true" />
      <input
        ref={inputRef}
        id={id}
        role="combobox"
        aria-expanded={showPopup}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        aria-label={t("search.label")}
        placeholder={t("search.placeholder")}
        value={query}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onFocus={() => {
          if (query.trim()) setOpen(true);
        }}
        onBlur={() => {
          composingRef.current = false;
          setOpen(false);
          setActive(-1);
        }}
        onCompositionStart={() => {
          composingRef.current = true;
          setActive(-1);
        }}
        onCompositionEnd={(event) => {
          composingRef.current = false;
          setQuery(event.currentTarget.value);
          setActive(-1);
        }}
        onKeyDown={onInputKeyDown}
      />
      {!query && <kbd className="topbar-search-kbd" aria-hidden="true">{shortcut}</kbd>}
      {showPopup && (
        <div className="topbar-search-popup" role="presentation">
          <ul role="listbox" id={listId} aria-label={t("search.label")}>
            {displayedResults.map((tool, index) => {
              const isCurrent = normalizeAppRoutePath(tool.path) === currentRoute;
              return (
                <li
                  key={tool.id}
                  ref={(element) => {
                    optionRefs.current[index] = element;
                  }}
                  id={`global-search-option-${tool.id}`}
                  role="option"
                  aria-selected={index === active}
                  data-active={index === active || undefined}
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                  onClick={() => {
                    moveTo(tool);
                  }}
                >
                  <span className="topbar-search-option-title">
                    {tool.title}
                    {isCurrent && <span className="topbar-search-current-badge">{t("search.currentTool")}</span>}
                  </span>
                  <span className="topbar-search-option-desc">{query.trim() ? (tool.categoryShortLabel || tool.shortTitle) : tool.shortTitle}</span>
                </li>
              );
            })}
          </ul>
          {query.trim() !== "" && (
            <button
              type="button"
              className="topbar-search-view-all"
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                runSubmitSearch();
              }}
            >
              {t("search.viewAllResults")}
            </button>
          )}
          <p id={statusId} role="status" aria-atomic="true" className="topbar-search-status">
            {t("search.results", { count: resultCount })}
          </p>
        </div>
      )}
      {!showPopup && (
        <span role="status" aria-atomic="true" className="topbar-search-status sr-only">
          {query.trim() ? t("search.results", { count: 0 }) : ""}
        </span>
      )}
    </form>
  );
}
