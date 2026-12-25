import { useLocation } from "react-router-dom";

import { canonicalSeoPath, normalizeSeoPath } from "../app/seo";
import { useToolGuideData } from "../hooks/useToolGuideData";
import { stripLanguagePrefix } from "../i18n/languages";
import { useToolCatalog } from "../i18n/useToolCatalog";
import { ToolGuideLink } from "./ToolGuideLink";

export function ToolIntro({ toolId, guideSlug, guideHref = "#tool-guide-title" }: {
  toolId: string;
  guideSlug: string;
  guideHref?: string;
}) {
  const { pathname } = useLocation();
  const { tools } = useToolCatalog();
  const { intro } = useToolGuideData(guideSlug);
  const path = normalizeSeoPath(stripLanguagePrefix(pathname));
  if (canonicalSeoPath(path) !== path) return null;

  const tool = tools.find(({ id }) => id === toolId);
  return (
    <div data-ui-component="tool-intro">
      <p className="mt-2 mb-0 max-w-[720px] text-sm leading-[1.6] text-[var(--label-secondary)] max-[821px]:hidden">{intro}</p>
      <div className="ui-tool-highlights ui-tool-intro-highlights">
        <div className="flex flex-wrap items-center gap-[5px] max-[821px]:hidden">
          {tool?.highlights.slice(0, 4).map(({ icon: Icon, label }) => (
            <span key={label}><Icon size={13} /> {label}</span>
          ))}
        </div>
        <ToolGuideLink href={guideHref} className="inline-flex min-h-8 items-center py-1 text-sm font-bold text-[var(--brand-on-bg)] hover:underline min-[821px]:ml-auto" />
      </div>
    </div>
  );
}
