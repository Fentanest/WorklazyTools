import type { AppLanguage } from "./languages.ts";
import type { LocaleBundle } from "./localeTypes.ts";

const NAMESPACES = ["common", "tools", "features", "pages", "seo", "guides"] as const;

const loadedBundles = new Map<AppLanguage, LocaleBundle>();
const pendingLoads = new Map<AppLanguage, Promise<LocaleBundle>>();

type NodeBuiltins = {
  fs: { existsSync(file: string | URL): boolean; readFileSync(file: string | URL, encoding: "utf8"): string };
  path: { join(...parts: string[]): string };
  url: { fileURLToPath(url: URL): string };
};

function nodeBuiltins(): NodeBuiltins | undefined {
  if (typeof process === "undefined") return undefined;
  const loader = (process as unknown as { getBuiltinModule?: (name: string) => unknown }).getBuiltinModule;
  if (typeof loader !== "function") return undefined;
  return {
    fs: loader.call(process, "node:fs") as NodeBuiltins["fs"],
    path: loader.call(process, "node:path") as NodeBuiltins["path"],
    url: loader.call(process, "node:url") as NodeBuiltins["url"],
  };
}

function isNodeEnvironment(): boolean {
  return Boolean(nodeBuiltins());
}

function readNodeBundle(language: AppLanguage): LocaleBundle {
  const builtins = nodeBuiltins();
  if (!builtins) throw new Error("Node builtins are unavailable.");
  const sourceRoot = process.env.WORKLAZY_SOURCE_ROOT || process.cwd();
  const bundle: Record<string, unknown> = {};
  for (const name of NAMESPACES) {
    const localUrl = import.meta.url.startsWith("file:")
      ? new URL(`../locales/${language}/${name}.json`, import.meta.url)
      : undefined;
    const file = localUrl && builtins.fs.existsSync(localUrl)
      ? builtins.url.fileURLToPath(localUrl)
      : builtins.path.join(sourceRoot, "src", "locales", language, `${name}.json`);
    bundle[name] = JSON.parse(builtins.fs.readFileSync(file, "utf8"));
  }
  return bundle as unknown as LocaleBundle;
}

export function getLocaleBundleSync(language: AppLanguage): LocaleBundle | undefined {
  const cached = loadedBundles.get(language);
  if (cached) return cached;
  if (!isNodeEnvironment()) return undefined;
  const bundle = readNodeBundle(language);
  loadedBundles.set(language, bundle);
  return bundle;
}

export function isLanguageLoaded(language: AppLanguage): boolean {
  return loadedBundles.has(language);
}

export function loadLocaleBundle(language: AppLanguage): Promise<LocaleBundle> {
  const cached = loadedBundles.get(language);
  if (cached) return Promise.resolve(cached);
  if (isNodeEnvironment()) return Promise.resolve(getLocaleBundleSync(language)!);
  const pending = pendingLoads.get(language);
  if (pending) return pending;
  const load = (language === "ko" ? import("./locale-ko") : import("./locale-en"))
    .then((module) => {
      const bundle = module.localeBundle as unknown as LocaleBundle;
      loadedBundles.set(language, bundle);
      pendingLoads.delete(language);
      return bundle;
    })
    .catch((error: unknown) => {
      pendingLoads.delete(language);
      throw error;
    });
  pendingLoads.set(language, load);
  return load;
}
