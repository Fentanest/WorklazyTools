import { createContext, useContext } from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";

import { isKnownPublicPath } from "../app/publicService";
import { NotFoundPage } from "../pages/NotFoundPage";
import { browserLanguage, defaultLanguage, isAppLanguage, legacyLanguage, localizedPath, stripLanguagePrefix, type AppLanguage } from "./languages";

export const ActiveLanguageContext = createContext<AppLanguage | null>(null);

export function useAppLanguage(): AppLanguage {
  const activeLanguage = useContext(ActiveLanguageContext);
  const { lang } = useParams();
  if (activeLanguage) return activeLanguage;
  return isAppLanguage(lang) ? lang : defaultLanguage;
}

export function useLocalizedPath(pathname: string) {
  return localizedPath(useAppLanguage(), pathname);
}

export function LocalizedNavigate({ to, replace = true }: { to: string; replace?: boolean }) {
  const { lang } = useParams();
  const language = isAppLanguage(lang) ? lang : defaultLanguage;
  return <Navigate to={localizedPath(language, to)} replace={replace} />;
}

export function InvalidLanguageRedirect({ isAliasPath }: { isAliasPath: (path: string) => boolean }) {
  const location = useLocation();
  const firstSegment = location.pathname.split("/").filter(Boolean)[0] ?? "";
  const looksLikeLanguage = /^[a-z]{2}(?:-[a-z]{2})?$/i.test(firstSegment);
  const targetLanguage = looksLikeLanguage ? defaultLanguage : legacyLanguage;
  const remainder = looksLikeLanguage
    ? location.pathname.replace(new RegExp(`^/${firstSegment}(?=/|$)`, "i"), "") || "/"
    : stripLanguagePrefix(location.pathname);
  const path = remainder.replace(/\/+$/, "") || "/";
  if (!isKnownPublicPath(path) && !isAliasPath(path)) return <NotFoundPage fallbackLanguage={browserLanguage()} />;
  return <Navigate to={`${localizedPath(targetLanguage, remainder)}${location.search}${location.hash}`} replace />;
}
