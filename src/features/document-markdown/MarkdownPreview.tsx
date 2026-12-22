import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { UtilityTextarea } from "../../components/UtilitySurface";
import { parseSafeMarkdown, type BlockNode, type InlineNode } from "./safeMarkdown";

function renderInline(nodes: InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case "text": return <span key={key}>{node.text}</span>;
      case "code": return <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">{node.text}</code>;
      case "strong": return <strong key={key}>{renderInline(node.children, key)}</strong>;
      case "em": return <em key={key}>{renderInline(node.children, key)}</em>;
      case "link": return <a key={key} href={node.href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2">{renderInline(node.children, key)}</a>;
    }
  });
}

function renderBlock(block: BlockNode, index: number): ReactNode {
  const key = `block-${index}`;
  switch (block.type) {
    case "heading": {
      const Tag = `h${block.level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      return <Tag key={key} className="mt-4 mb-2 font-bold leading-snug first:mt-0">{renderInline(block.children, key)}</Tag>;
    }
    case "paragraph":
      return <p key={key} className="my-2 leading-relaxed first:mt-0">{renderInline(block.children, key)}</p>;
    case "list": {
      const ListTag = block.ordered ? "ol" : "ul";
      return <ListTag key={key} className={`my-2 list-inside space-y-1 pl-4 ${block.ordered ? "list-decimal" : "list-disc"}`}>{block.items.map((item, itemIndex) =>
        <li key={`${key}-${itemIndex}`}>{renderInline(item, `${key}-${itemIndex}`)}</li>)}</ListTag>;
    }
    case "blockquote":
      return <blockquote key={key} className="my-2 border-l-2 border-primary/40 pl-3 text-muted-foreground">{block.blocks.map((child, childIndex) => renderBlock(child, childIndex))}</blockquote>;
    case "codeBlock":
      return <div key={key} className="my-2 overflow-x-auto rounded-lg bg-muted p-3"><pre className="m-0"><code className="font-mono text-[0.875em]">{block.code}</code></pre></div>;
    case "table":
      return <div key={key} className="my-2 overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-left text-sm">
          <thead><tr>{block.header.map((cell, cellIndex) => <th key={`${key}-h-${cellIndex}`} scope="col" className="border-b border-border bg-muted px-3 py-2 font-bold">{renderInline(cell, `${key}-h-${cellIndex}`)}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, rowIndex) => <tr key={`${key}-r-${rowIndex}`}>{row.map((cell, cellIndex) => <td key={`${key}-r-${rowIndex}-${cellIndex}`} className="border-b border-border px-3 py-2">{renderInline(cell, `${key}-r-${rowIndex}-${cellIndex}`)}</td>)}</tr>)}</tbody>
        </table>
      </div>;
    case "hr": return <hr key={key} className="my-4 border-border" />;
  }
}

export function SafeMarkdownPreview({ markdown, label }: { markdown: string; label: string }) {
  return <div className="text-sm text-foreground" aria-label={label}>{parseSafeMarkdown(markdown).map(renderBlock)}</div>;
}

/** WAI-ARIA tablist switching between the raw Markdown source and the safe local preview. */
export function MarkdownViewTabs({
  markdown,
  rawLabel,
  previewLabel,
  rawAriaLabel,
  previewAriaLabel,
}: {
  markdown: string;
  rawLabel: string;
  previewLabel: string;
  rawAriaLabel: string;
  previewAriaLabel: string;
}) {
  const [view, setView] = useState<"raw" | "preview">("raw");
  const tabs = ["raw", "preview"] as const;
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const labels = { raw: rawLabel, preview: previewLabel };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0
      : event.key === "End" ? 1
        : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
          : (index + 1) % tabs.length;
    setView(tabs[next]);
    refs.current[next]?.focus();
  };
  return <div data-testid="markdown-view-tabs">
    <div role="tablist" aria-label={previewAriaLabel} className="mb-2 flex gap-1 border-b border-border">
      {tabs.map((tab, index) => <button
        key={tab}
        ref={element => { refs.current[index] = element; }}
        id={`markdown-tab-${tab}`}
        role="tab"
        type="button"
        aria-selected={view === tab}
        aria-controls={`markdown-panel-${tab}`}
        tabIndex={view === tab ? 0 : -1}
        onClick={() => setView(tab)}
        onKeyDown={event => onKeyDown(event, index)}
        className={`min-h-10 rounded-t-lg px-4 text-sm font-bold transition-colors focus-visible:ring-3 focus-visible:ring-ring/40 ${view === tab ? "border-b-2 border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"}`}
      >{labels[tab]}</button>)}
    </div>
    <div id="markdown-panel-raw" role="tabpanel" aria-labelledby="markdown-tab-raw" tabIndex={0} hidden={view !== "raw"}>
      {view === "raw" && <UtilityTextarea aria-label={rawAriaLabel} value={markdown} readOnly rows={14} className="font-mono text-sm" />}
    </div>
    <div id="markdown-panel-preview" role="tabpanel" aria-labelledby="markdown-tab-preview" tabIndex={0} hidden={view !== "preview"}>
      {view === "preview" && <SafeMarkdownPreview markdown={markdown} label={previewAriaLabel} />}
    </div>
  </div>;
}
