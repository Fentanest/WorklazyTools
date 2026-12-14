import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Card } from "./ui/card";
import { GuideBlockItems } from "./GuideBlockItems";
import { restoreGuideFragment } from "../app/guideFragment";

export interface GuideBlock {
  title: string;
  paragraphs?: string[];
  items?: string[];
  columns?: string[];
  ordered?: boolean;
  span?: "full";
  link?: { href: string; label: string };
}

export interface GuideFaq {
  question: string;
  answer: string;
}

export function ToolGuide({ title, description, blocks, faq, layout, children }: {
  title: string;
  description: string;
  blocks: GuideBlock[];
  faq: GuideFaq[];
  layout?: "deep";
  children?: React.ReactNode;

}) {
  const { t } = useTranslation("common");
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => restoreGuideFragment(heading.current), []);
  return (
    <Card as="section" data-ui-component="tool-guide" data-guide-layout={layout} className="ui-tool-guide gap-0 overflow-visible rounded-none bg-transparent py-0 shadow-none ring-0" aria-labelledby="tool-guide-title">
      <div className="ui-tool-guide-heading">
        <div><p className="mb-2 text-sm font-extrabold tracking-[.14em] text-muted-foreground">{t("guide.eyebrow")}</p><h2 id="tool-guide-title" ref={heading}>{title}</h2><p>{description}</p></div>
      </div>
      <div className="ui-tool-guide-grid">
        {blocks.map((block) => (
          <Card as="article" size="sm" className="gap-2 rounded-3xl border p-5 py-5 shadow-sm ring-0" key={block.title} data-guide-span={block.span}>
            <h3>{block.title}</h3>
            <GuideBlockItems paragraphs={block.paragraphs} items={block.items} columns={block.columns} ordered={block.ordered} link={block.link} />
          </Card>
        ))}
      </div>
      {children}
      <div className="ui-tool-faq">
        <h2>{t("guide.faq")}</h2>
        {faq.map((item) => (
          <details open key={item.question}>
            <summary>{item.question}</summary>
            <p>{item.answer}</p>
          </details>
        ))}
      </div>
    </Card>
  );
}
