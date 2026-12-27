import { Languages } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useNavigate } from "react-router-dom";

import { setAdIneligible } from "../app/adEligibility";
import { recoverChunkError } from "../app/chunkRecovery";
import { withSiteBasePath } from "../app/siteBasePath";
import { hasPendingLaunchedFiles, subscribeLaunchQueue } from "../pwa/launchQueueConsumer";
import { Button } from "../components/ui/button";
import { ensureLanguageLoaded, isLanguageReady } from "../i18n/config";
import { browserLanguage, getStoredLanguage, localizedPath, storeLanguage, type AppLanguage } from "../i18n/languages";

const introLanguages = ["en", "ko"] as const;

export function LanguageLandingPage() {
  const { t, i18n } = useTranslation("common");
  const navigate = useNavigate();
  const storedLanguage = getStoredLanguage();
  const recommended = browserLanguage();
  const [ready, setReady] = useState(() => isLanguageReady("en") && isLanguageReady("ko"));
  const [failure, setFailure] = useState<"recovering" | "failed" | null>(null);

  useEffect(() => {
    const goToHomeForLaunchedFiles = () => {
      if (!hasPendingLaunchedFiles()) return;
      const language = getStoredLanguage() ?? browserLanguage();
      storeLanguage(language);
      navigate(localizedPath(language, "/"), { replace: true });
    };
    const unsubscribe = subscribeLaunchQueue(goToHomeForLaunchedFiles);
    goToHomeForLaunchedFiles();
    return unsubscribe;
  }, [navigate]);

  useEffect(() => {
    if (storedLanguage || ready) return;
    let active = true;
    setAdIneligible("routeError", false);
    setAdIneligible("routePending", true);
    Promise.all([ensureLanguageLoaded("en"), ensureLanguageLoaded("ko")]).then(() => {
      if (!active) return;
      setAdIneligible("routePending", false);
      setReady(true);
    }).catch(async (error: unknown) => {
      if (!active) return;
      const recovered = await Promise.resolve(recoverChunkError(error));
      if (!active) return;
      setAdIneligible("routePending", false);
      if (recovered) {
        setAdIneligible("routePending", true);
        setFailure("recovering");
      } else {
        setAdIneligible("routeError", true);
        setFailure("failed");
      }
    });
    return () => {
      active = false;
      setAdIneligible("routePending", false);
      setAdIneligible("routeError", false);
    };
  }, [storedLanguage, ready]);

  if (storedLanguage) return <Navigate to={localizedPath(storedLanguage, "/")} replace />;
  if (failure === "recovering" || failure === "failed") {
    const recovering = failure === "recovering";
    return (
      <div
        className="page tool-page tool-route-loading min-h-screen"
        role={recovering ? "status" : "alert"}
        data-route-recovering={recovering ? true : undefined}
        data-route-error={recovering ? undefined : true}
      >
        <div className="grid max-w-lg gap-4 px-4 text-center text-foreground">
          <p>{t(recovering ? "recovery.reloading" : "recovery.toolFailed")}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button type="button" onClick={() => window.location.assign(withSiteBasePath("/", import.meta.env.BASE_URL))}>{t("recovery.goHome")}</Button>
            {!recovering && <Button type="button" variant="outline" onClick={() => window.location.reload()}>{t("recovery.retry")}</Button>}
          </div>
        </div>
      </div>
    );
  }
  if (!ready) {
    return <main className="language-landing page-enter content-start gap-6" role="status"><p>{t("status.preparing")}</p></main>;
  }

  const choose = (language: AppLanguage) => {
    storeLanguage(language);
    navigate(localizedPath(language, "/"));
  };

  return (
    <main className="language-landing page-enter content-start gap-6">
      <section className="language-landing-card glass-panel">
        <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="Worklazy Tools" />
        <span className="language-landing-icon"><Languages size={25} /></span>
        <p className="mb-2 text-sm font-extrabold tracking-[.14em] text-muted-foreground">{t("landing.eyebrow")}</p>
        <h1><span>{t("landing.titlePrimary")}</span><span lang="ko">{t("landing.titleSecondary")}</span></h1>
        <p className="language-landing-description mx-auto mt-4 leading-relaxed text-muted-foreground"><span>{t("landing.descriptionPrimary")}</span><span lang="ko">{t("landing.descriptionSecondary")}</span></p>
        <div className="language-landing-actions">
          <button type="button" className={recommended === "ko" ? "recommended" : ""} aria-pressed={recommended === "ko"} onClick={() => choose("ko")}>
            <strong>{t("landing.continueKo")}</strong>
            {recommended === "ko" && <small>{t("landing.recommended")}</small>}
          </button>
          <button type="button" className={recommended === "en" ? "recommended" : ""} aria-pressed={recommended === "en"} onClick={() => choose("en")}>
            <strong>{t("landing.continueEn")}</strong>
            {recommended === "en" && <small>{t("landing.recommended")}</small>}
          </button>
        </div>
      </section>
      <div className="prose-card w-full max-w-[760px]">
        {introLanguages.map((language) => {
          const copy = i18n.getFixedT(language, "common");
          const categories = copy("landing.intro.categories", { returnObjects: true }) as string[];
          return (
            <section key={language} lang={language}>
              <h2>{copy("landing.intro.title")}</h2>
              <p>{copy("landing.intro.description")}</p>
              <p>{copy("landing.intro.local")}</p>
              <ul>{categories.map((item) => <li key={item}>{item}</li>)}</ul>
              <p>
                <Link to={localizedPath(language, "/")}>{copy("landing.intro.home")}</Link>
                {" · "}
                <Link to={localizedPath(language, "/tools/")}>{copy("landing.intro.tools")}</Link>
              </p>
            </section>
          );
        })}
      </div>
    </main>
  );
}
