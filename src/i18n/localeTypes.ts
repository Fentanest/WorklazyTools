import type koCommon from "../locales/ko/common.json";
import type koTools from "../locales/ko/tools.json";
import type koFeatures from "../locales/ko/features.json";
import type koPages from "../locales/ko/pages.json";
import type koSeo from "../locales/ko/seo.json";
import type koGuides from "../locales/ko/guides.json";

export type TranslationResources = {
  common: typeof koCommon;
  tools: typeof koTools;
  features: typeof koFeatures;
  pages: typeof koPages;
  seo: typeof koSeo;
};

export type LocaleBundle = TranslationResources & {
  guides: typeof koGuides;
};
