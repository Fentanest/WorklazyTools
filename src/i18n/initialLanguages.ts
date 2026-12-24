import { getStoredLanguage, isAppLanguage, type AppLanguage } from "./languages.ts";

export function resolveInitialLanguages(pathname: string, baseUrl = "/"): AppLanguage[] {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  let relative = pathname;
  if (base !== "/") {
    if (pathname === base.slice(0, -1)) relative = "/";
    else if (pathname.startsWith(base)) relative = `/${pathname.slice(base.length)}`;
  }
  const firstSegment = relative.split("/").filter(Boolean)[0] ?? "";
  if (isAppLanguage(firstSegment)) return [firstSegment];
  if (relative === "/" || relative === "") {
    const stored = getStoredLanguage();
    return stored ? [stored] : ["en", "ko"];
  }
  return /^[a-z]{2}(?:-[a-z]{2})?$/i.test(firstSegment) ? ["en"] : ["ko"];
}
