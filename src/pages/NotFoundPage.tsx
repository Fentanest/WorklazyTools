import { Link, useLocation } from "react-router-dom";

import { AdSenseLoader } from "../components/AdSenseLoader";
import { RouteSeo } from "../components/RouteSeo";
import { defaultLanguage, languageFromPath, localizedPath, type AppLanguage } from "../i18n/languages";

export function NotFoundPage({ fallbackLanguage }: { fallbackLanguage?: AppLanguage }) {
  const { pathname } = useLocation();
  const language = fallbackLanguage ?? languageFromPath(pathname) ?? defaultLanguage;
  const ko = language === "ko";

  return (
    <div className="page standard-page page-enter px-4 py-12" data-ad-unavailable="true">
      {fallbackLanguage && <><RouteSeo fallbackLanguage={language} /><AdSenseLoader ready={false} terminalIneligible /></>}
      <h1 className="text-2xl font-bold">{ko ? "페이지를 찾을 수 없습니다" : "Page not found"}</h1>
      <p className="mt-3 text-muted-foreground">{ko ? "주소를 확인하거나 아래 링크에서 원하는 도구를 찾아보세요." : "Check the address or use the links below to find a tool."}</p>
      <div className="mt-6 flex flex-wrap gap-4">
        <Link className="font-semibold text-primary underline" to={localizedPath(language, "/")}>{ko ? "홈" : "Home"}</Link>
        <Link className="font-semibold text-primary underline" to={localizedPath(language, "/tools/")}>{ko ? "전체 도구" : "All tools"}</Link>
      </div>
    </div>
  );
}
