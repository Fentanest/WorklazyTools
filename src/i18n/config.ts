import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import { defaultLanguage, languageFromPath, type AppLanguage } from "./languages.ts";
import { loadLocaleBundle } from "./localeRegistry.ts";

const initialLanguage = typeof window === "undefined"
  ? defaultLanguage
  : languageFromPath(window.location.pathname) ?? defaultLanguage;

const initialResources = {
  ko: { features: { hwpEditor: { documentInputLabel: "문서 편집 입력" } } },
  en: {},
};

void i18n.use(initReactI18next).init({
  resources: initialResources,
  lng: initialLanguage,
  fallbackLng: defaultLanguage,
  supportedLngs: ["ko", "en"],
  defaultNS: "common",
  ns: ["common", "tools", "features", "pages", "seo"],
  returnNull: false,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

const registeredLanguages = new Set<AppLanguage>();
const NAMESPACES = ["common", "tools", "features", "pages", "seo"] as const;

export function isLanguageReady(language: AppLanguage): boolean {
  return registeredLanguages.has(language);
}

export async function ensureLanguageLoaded(language: AppLanguage): Promise<void> {
  if (registeredLanguages.has(language)) return;
  const bundle = await loadLocaleBundle(language);
  if (registeredLanguages.has(language)) return;
  for (const namespace of NAMESPACES) {
    i18n.addResourceBundle(language, namespace, bundle[namespace], true, true);
  }
  registeredLanguages.add(language);
}

export default i18n;
