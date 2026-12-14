import React, { Component, type ReactNode } from "react";
import { ToolGuide } from "./ToolGuide";
import { useToolGuideData } from "../hooks/useToolGuideData";
import { Card } from "./ui/card";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { canonicalSeoPath, normalizeSeoPath } from "../app/seo";
import { stripLanguagePrefix } from "../i18n/languages";

class GuideErrorBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { hasError: boolean }> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  override render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

function InnerToolGuide({ slug, children }: { slug: string; children?: ReactNode }) {
  const data = useToolGuideData(slug);
  const location = useLocation();
  const path = normalizeSeoPath(stripLanguagePrefix(location.pathname));

  let matchedPathFaqs = data.pathFaqs?.[path];
  if (!matchedPathFaqs) {
    // Try to match dynamic paths, e.g. /tools/document-compare/results/1 to /tools/document-compare/results/:pairNumber
    if (data.pathFaqs) {
      for (const p of Object.keys(data.pathFaqs)) {
        const regexStr = "^" + p.replace(/:[^/]+/g, "[^/]+") + "$";
        if (new RegExp(regexStr).test(path)) {
          matchedPathFaqs = data.pathFaqs[p];
          break;
        }
      }
    }
  }

  const faqs = matchedPathFaqs && matchedPathFaqs.length > 0
    ? matchedPathFaqs.map(id => {
        const item = data.faq[id];
        if (!item) throw new Error(`Missing FAQ ID '${id}' for path '${path}' in guide '${slug}'`);
        return { question: item.q, answer: item.a };
      })
    : Object.values(data.faq).map(item => ({ question: item.q, answer: item.a }));

  let matchedPathBlocks = data.pathBlocks?.[path] || [];
  if (!data.pathBlocks?.[path] && data.pathBlocks) {
    for (const p of Object.keys(data.pathBlocks)) {
      const regexStr = "^" + p.replace(/:[^/]+/g, "[^/]+") + "$";
      if (new RegExp(regexStr).test(path)) {
        matchedPathBlocks = data.pathBlocks[p] || [];
        break;
      }
    }
  }
  const blocks = matchedPathBlocks.length || canonicalSeoPath(path) !== path ? matchedPathBlocks : data.blocks;
  
  return (
    <ToolGuide
      title={data.title}
      description={data.description}
      blocks={blocks}
      faq={faqs}
      layout={data.layout}
    >
      {children}
    </ToolGuide>
  );
}

export function ToolGuideWrapper({ slug, children }: { slug: string; children?: ReactNode }) {
  const { t } = useTranslation("common");
  return (
    <GuideErrorBoundary fallback={
      <Card as="section" className="ui-tool-guide gap-0 overflow-visible rounded-none bg-destructive/10 p-5 shadow-none ring-0">
        <p className="text-destructive font-bold">{t("recovery.guideFailed")}</p>
      </Card>
    }>
      <InnerToolGuide slug={slug}>{children}</InnerToolGuide>
    </GuideErrorBoundary>
  );
}
