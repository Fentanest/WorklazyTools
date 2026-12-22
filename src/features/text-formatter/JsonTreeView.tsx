import { Check, ChevronDown, ChevronRight, Copy } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

interface JsonNode {
  path: string;
  label: string;
  value: unknown;
  depth: number;
  parent: string | null;
  expandable: boolean;
  children: JsonNode[];
}

function buildNode(label: string, path: string, value: unknown, depth: number, parent: string | null): JsonNode {
  const expandable = value !== null && typeof value === "object";
  const children: JsonNode[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => children.push(buildNode(`[${index}]`, `${path}[${index}]`, item, depth + 1, path)));
  } else if (expandable) {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const childPath = /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
      children.push(buildNode(key, childPath, item, depth + 1, path));
    }
  }
  return { path, label, value, depth, parent, expandable, children };
}

function collectExpandable(node: JsonNode, result: string[] = []): string[] {
  if (node.expandable && node.children.length) {
    result.push(node.path);
    for (const child of node.children) collectExpandable(child, result);
  }
  return result;
}

export function JsonTreeView({ value }: { value: { valid: boolean; data?: unknown } }) {
  const { t } = useTranslation(["features", "common"]);
  const root = useMemo<JsonNode | null>(() => value.valid ? buildNode("$", "$", value.data, 0, null) : null, [value]);
  const expandablePaths = useMemo(() => root ? collectExpandable(root) : [], [root]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(expandablePaths));
  const [focused, setFocused] = useState("$");
  const [copied, setCopied] = useState("");
  const nodeRefs = useRef(new Map<string, HTMLElement>());
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setExpanded(new Set(expandablePaths));
    setFocused("$");
    setCopied("");
  }, [expandablePaths]);

  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);

  const visible = useMemo(() => {
    if (!root) return [] as JsonNode[];
    const list: JsonNode[] = [];
    const walk = (node: JsonNode) => {
      list.push(node);
      if (node.expandable && expanded.has(node.path)) node.children.forEach(walk);
    };
    walk(root);
    return list;
  }, [root, expanded]);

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

  const copyPath = (path: string) => {
    setCopied(path);
    void navigator.clipboard?.writeText(path).catch(() => undefined);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(""), 2500);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, node: JsonNode) => {
    const index = visible.findIndex((item) => item.path === node.path);
    let target: JsonNode | undefined;
    if (event.key === "ArrowDown") target = visible[Math.min(visible.length - 1, index + 1)];
    else if (event.key === "ArrowUp") target = visible[Math.max(0, index - 1)];
    else if (event.key === "Home") target = visible[0];
    else if (event.key === "End") target = visible[visible.length - 1];
    else if (event.key === "ArrowRight") {
      if (node.expandable) {
        if (!expanded.has(node.path)) toggle(node.path);
        else if (node.children.length) target = node.children[0];
      }
    } else if (event.key === "ArrowLeft") {
      if (node.expandable && expanded.has(node.path)) toggle(node.path);
      else if (node.parent) target = visible.find((item) => item.path === node.parent);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      copyPath(node.path);
      return;
    } else return;
    if (target) {
      event.preventDefault();
      focusNode(target.path);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End" || (event.key === "ArrowRight" && node.expandable) || (event.key === "ArrowLeft" && node.parent)) event.preventDefault();
  };

  const valueText = (node: JsonNode) => {
    if (node.expandable) {
      if (Array.isArray(node.value)) return `[${(node.value as unknown[]).length}]`;
      const keys = Object.keys(node.value as Record<string, unknown>);
      return keys.length ? `{${keys.length}}` : "{}";
    }
    if (typeof node.value === "string") return `"${node.value}"`;
    if (node.value === null) return "null";
    if (node.value === undefined) return t("features:formatter.jsonTreeEmptyNode");
    return String(node.value);
  };

  return <section aria-label={t("features:formatter.jsonTreeTitle")}>
    <p className="text-sm text-muted-foreground">{t("features:formatter.jsonTreeHint")}</p>
    {!root ? <p className="mt-2 text-sm text-muted-foreground">{t("features:formatter.jsonTreeEmpty")}</p> : (
      <ul role="tree" aria-label={t("features:formatter.jsonTreeAria")} className="mt-2 max-h-80 min-w-0 overflow-auto rounded-2xl border border-border bg-background p-2 font-mono text-sm">
        {visible.map((node) => (
          <li
            key={node.path}
            role="treeitem"
            aria-level={node.depth + 1}
            aria-expanded={node.expandable ? expanded.has(node.path) : undefined}
            aria-selected={focused === node.path}
            tabIndex={focused === node.path ? 0 : -1}
            ref={(element) => { if (element) nodeRefs.current.set(node.path, element); else { nodeRefs.current.delete(node.path); } }}
            className={`flex min-h-9 cursor-pointer items-center gap-1 rounded-xl px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring ${focused === node.path ? "bg-muted" : ""}`}
            style={{ paddingLeft: `${8 + node.depth * 16}px` }}
            onClick={() => { setFocused(node.path); copyPath(node.path); }}
            onFocus={() => setFocused(node.path)}
            onKeyDown={(event) => onKeyDown(event, node)}
          >
            {node.expandable && node.children.length ? (
              <button
                type="button"
                tabIndex={-1}
                className="grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={expanded.has(node.path) ? t("features:formatter.collapse") : t("features:formatter.expand")}
                onClick={(event) => { event.stopPropagation(); toggle(node.path); }}
              >
                {expanded.has(node.path) ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
            ) : <span className="size-7 shrink-0" aria-hidden="true" />}
            <span className="shrink-0 font-bold text-primary">{node.label}</span>
            <span className="text-muted-foreground">:</span>
            <span className="min-w-0 flex-1 truncate text-foreground">{valueText(node)}</span>
            {copied === node.path && <span role="status" className="inline-flex shrink-0 items-center gap-1 text-xs font-bold text-green-700 dark:text-green-400"><Check size={13} /> {t("features:formatter.jsonPathCopied", { path: node.path })}</span>}
            <Copy size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </li>
        ))}
      </ul>
    )}
  </section>;
}
