import { Languages } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useNavigate } from "react-router-dom";

import { browserLanguage, getStoredLanguage, localizedPath, storeLanguage, type AppLanguage } from "../i18n/languages";

const introLanguages = ["en", "ko"] as const;

export function LanguageLandingPage() {
  const { t, i18n } = useTranslation("common");
  const navigate = useNavigate();
  const storedLanguage = getStoredLanguage();
  const recommended = browserLanguage();

  if (storedLanguage) return <Navigate to={localizedPath(storedLanguage, "/")} replace />;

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
