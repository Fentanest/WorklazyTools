import { Check, ChevronDown, ChevronRight, Copy } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

export const JSON_TREE_PAGE_SIZE = 100;
const AUTO_EXPAND_ROOT_MAX_CHILDREN = 20;
const AUTO_EXPAND_TOTAL_BUDGET = 150;

interface TreeItemRow {
  kind: "node";
  path: string;
  label: string;
  value: unknown;
  depth: number;
  parent: string | null;
  expandable: boolean;
  childCount: number;
  firstChildPath: string | null;
}

interface LoadMoreRow {
  kind: "more";
  key: string;
  parentPath: string;
  depth: number;
  remaining: number;
}

type VisibleRow = TreeItemRow | LoadMoreRow;

function childPathOf(parentPath: string, key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${parentPath}.${key}` : `${parentPath}[${JSON.stringify(key)}]`;
}

function getChildCount(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (value !== null && typeof value === "object") return Object.keys(value as Record<string, unknown>).length;
  return 0;
}

function computeInitialExpanded(valid: boolean, data: unknown): Set<string> {
  const result = new Set<string>();
  if (!valid || data === null || typeof data !== "object") return result;
  const rootCount = getChildCount(data);
  if (rootCount === 0) return result;
  result.add("$");
  if (rootCount > AUTO_EXPAND_ROOT_MAX_CHILDREN) return result;

  // Expand depth-1 containers only when the combined initial expansion stays compact.
  const depthOnePaths: string[] = [];
  let projected = 1 + rootCount;
  if (Array.isArray(data)) {
    for (let index = 0; index < data.length; index += 1) {
      const item = data[index];
      const count = getChildCount(item);
      if (count > 0) {
        projected += Math.min(count, JSON_TREE_PAGE_SIZE);
        depthOnePaths.push(`$[${index}]`);
      }
    }
  } else {
    const record = data as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const count = getChildCount(record[key]);
      if (count > 0) {
        projected += Math.min(count, JSON_TREE_PAGE_SIZE);
        depthOnePaths.push(childPathOf("$", key));
      }
    }
  }
  if (projected <= AUTO_EXPAND_TOTAL_BUDGET) {
    for (const path of depthOnePaths) result.add(path);
  }
  return result;
}

export function JsonTreeView({ value }: { value: { valid: boolean; data?: unknown } }) {
  const { t, i18n } = useTranslation(["features", "common"]);
  const [expanded, setExpanded] = useState<Set<string>>(() => computeInitialExpanded(value.valid, value.data));
  const [limits, setLimits] = useState<Map<string, number>>(() => new Map());
  const [focused, setFocused] = useState("$");
  const [copied, setCopied] = useState("");
  const nodeRefs = useRef(new Map<string, HTMLElement>());
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setExpanded(computeInitialExpanded(value.valid, value.data));
    setLimits(new Map());
    setFocused("$");
    setCopied("");
  }, [value]);

  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);

  const rows = useMemo<VisibleRow[]>(() => {
    if (!value.valid) return [];
    const list: VisibleRow[] = [];
    const walk = (label: string, path: string, nodeValue: unknown, depth: number, parent: string | null) => {
      const isArray = Array.isArray(nodeValue);
      const isObject = nodeValue !== null && typeof nodeValue === "object";
      const keys = isObject && !isArray ? Object.keys(nodeValue as Record<string, unknown>) : null;
      const childCount = isArray ? nodeValue.length : (keys ? keys.length : 0);
      const firstChildPath = childCount > 0
        ? (isArray ? `${path}[0]` : childPathOf(path, keys![0]))
        : null;
      list.push({
        kind: "node",
        path,
        label,
        value: nodeValue,
        depth,
        parent,
        expandable: isObject,
        childCount,
        firstChildPath,
      });
      if (!isObject || childCount === 0 || !expanded.has(path)) return;
      const limit = limits.get(path) ?? JSON_TREE_PAGE_SIZE;
      const shown = Math.min(childCount, limit);
      if (isArray) {
        for (let index = 0; index < shown; index += 1) {
          walk(`[${index}]`, `${path}[${index}]`, nodeValue[index], depth + 1, path);
        }
      } else if (keys) {
        const record = nodeValue as Record<string, unknown>;
        for (let index = 0; index < shown; index += 1) {
          const key = keys[index];
          walk(key, childPathOf(path, key), record[key], depth + 1, path);
        }
      }
      if (childCount > shown) {
        list.push({
          kind: "more",
          key: `${path}::__more__`,
          parentPath: path,
          depth: depth + 1,
          remaining: childCount - shown,
        });
      }
    };
    walk("$", "$", value.data, 0, null);
    return list;
  }, [value, expanded, limits]);

  const nodeRows = useMemo(() => rows.filter((row): row is TreeItemRow => row.kind === "node"), [rows]);

  const focusNode = (path: string) => {
    setFocused(path);
    const element = nodeRefs.current.get(path);
    if (element) element.focus();
  };

  const toggle = (path: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const showMore = (parentPath: string) => {
    setLimits((previous) => {
      const next = new Map(previous);
      next.set(parentPath, (previous.get(parentPath) ?? JSON_TREE_PAGE_SIZE) + JSON_TREE_PAGE_SIZE);
      return next;
    });
  };

  const copyPath = (path: string) => {
    setCopied(path);
    void navigator.clipboard?.writeText(path).catch(() => undefined);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(""), 2500);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, node: TreeItemRow) => {
    const index = nodeRows.findIndex((item) => item.path === node.path);
    let targetPath: string | null = null;
    if (event.key === "ArrowDown") targetPath = nodeRows[Math.min(nodeRows.length - 1, index + 1)]?.path ?? null;
    else if (event.key === "ArrowUp") targetPath = nodeRows[Math.max(0, index - 1)]?.path ?? null;
    else if (event.key === "Home") targetPath = nodeRows[0]?.path ?? null;
    else if (event.key === "End") targetPath = nodeRows[nodeRows.length - 1]?.path ?? null;
    else if (event.key === "ArrowRight") {
      if (node.expandable && node.childCount > 0) {
        if (!expanded.has(node.path)) toggle(node.path);
        else if (node.firstChildPath) targetPath = node.firstChildPath;
      }
    } else if (event.key === "ArrowLeft") {
      if (node.expandable && expanded.has(node.path)) toggle(node.path);
      else if (node.parent) targetPath = node.parent;
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      copyPath(node.path);
      return;
    } else return;
    if (targetPath) {
      event.preventDefault();
      focusNode(targetPath);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End" || (event.key === "ArrowRight" && node.expandable) || (event.key === "ArrowLeft" && node.parent)) {
      event.preventDefault();
    }
  };

  const valueText = (node: TreeItemRow) => {
    if (node.expandable) {
      if (Array.isArray(node.value)) return `[${node.childCount}]`;
      return node.childCount ? `{${node.childCount}}` : "{}";
    }
    if (typeof node.value === "string") return `"${node.value}"`;
    if (node.value === null) return "null";
    if (node.value === undefined) return t("features:formatter.jsonTreeEmptyNode");
    return String(node.value);
  };

  return <section aria-label={t("features:formatter.jsonTreeTitle")}>
    <p className="text-sm text-muted-foreground">{t("features:formatter.jsonTreeHint")}</p>
    {!value.valid ? <p className="mt-2 text-sm text-muted-foreground">{t("features:formatter.jsonTreeEmpty")}</p> : (
      <ul role="tree" aria-label={t("features:formatter.jsonTreeAria")} className="mt-2 max-h-80 min-w-0 overflow-auto rounded-2xl border border-border bg-background p-2 font-mono text-sm">
        {rows.map((row) => row.kind === "more" ? (
          <li key={row.key} role="none" className="py-1" style={{ paddingLeft: `${8 + row.depth * 16}px` }}>
            <button
              type="button"
              data-testid="json-tree-load-more"
              className="inline-flex min-h-8 cursor-pointer items-center rounded-xl border border-border bg-muted/60 px-3 py-1 text-xs font-bold text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => showMore(row.parentPath)}
            >
              {t("features:formatter.showMoreNodes", { count: row.remaining.toLocaleString(i18n.language) })}
            </button>
          </li>
        ) : (
          <li
            key={row.path}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.expandable && row.childCount > 0 ? expanded.has(row.path) : undefined}
            aria-selected={focused === row.path}
            tabIndex={focused === row.path ? 0 : -1}
            ref={(element) => { if (element) nodeRefs.current.set(row.path, element); else { nodeRefs.current.delete(row.path); } }}
            className={`flex min-h-9 cursor-pointer items-center gap-1 rounded-xl px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring ${focused === row.path ? "bg-muted" : ""}`}
            style={{ paddingLeft: `${8 + row.depth * 16}px` }}
            onClick={() => { setFocused(row.path); copyPath(row.path); }}
            onFocus={() => setFocused(row.path)}
            onKeyDown={(event) => onKeyDown(event, row)}
          >
            {row.expandable && row.childCount > 0 ? (
              <button
                type="button"
                tabIndex={-1}
                className="grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={expanded.has(row.path) ? t("features:formatter.collapse") : t("features:formatter.expand")}
                onClick={(event) => { event.stopPropagation(); toggle(row.path); }}
              >
                {expanded.has(row.path) ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
            ) : <span className="size-7 shrink-0" aria-hidden="true" />}
            <span className="shrink-0 font-bold text-primary">{row.label}</span>
            <span className="text-muted-foreground">:</span>
            <span className="min-w-0 flex-1 truncate text-foreground">{valueText(row)}</span>
            {copied === row.path && <span role="status" className="inline-flex shrink-0 items-center gap-1 text-xs font-bold text-green-700 dark:text-green-400"><Check size={13} /> {t("features:formatter.jsonPathCopied", { path: row.path })}</span>}
            <Copy size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </li>
        ))}
      </ul>
    )}
  </section>;
}
