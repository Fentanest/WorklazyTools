import { getLocaleBundleSync } from "./localeRegistry.ts";
import type { TranslationResources } from "./localeTypes.ts";

export type { TranslationResources };

function bundleResources(language: "ko" | "en"): TranslationResources {
  const bundle = getLocaleBundleSync(language);
  if (!bundle) throw new Error(`Locale bundle for ${language} is not loaded.`);
  const { common, tools, features, pages, seo } = bundle;
  return { common, tools, features, pages, seo };
}

export const resources = {
  get ko(): TranslationResources {
    return bundleResources("ko");
  },
  get en(): TranslationResources {
    return bundleResources("en");
  },
};
