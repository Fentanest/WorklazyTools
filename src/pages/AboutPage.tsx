import { Github, Heart, LockKeyhole, Moon, ShieldCheck, Sun } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { PageHeader, SectionCard } from "../components/ui";
import { localizedPath } from "../i18n/languages";
import { useAppLanguage } from "../i18n/routing";

function linkifiedText(text: string, email: string): ReactNode {
  if (!email || !text.includes(email)) return text;
  return text.split(email).map((part, index) => (
    <Fragment key={`${index}-${part}`}>
      {index > 0 ? <a href={`mailto:${email}`}>{email}</a> : null}
      {part}
    </Fragment>
  ));
}

export function AboutPage() {
  const { t } = useTranslation("pages");
  const language = useAppLanguage();
  const emailAddress = t("about.emailAddress");
  const sections = t("about.sections", { returnObjects: true }) as {
    title: string;
    paragraphs: string[];
    items?: string[];
  }[];
  return (
    <div className="page standard-page page-enter">
      <PageHeader eyebrow="ABOUT" title={t("about.title")} description={t("about.description")} />

      <div className="about-grid">
        <section className="about-hero-card">
          <span className="about-icon"><ShieldCheck size={32} /></span>
          <div><p className="mb-2 text-sm font-extrabold tracking-[.14em] text-green-300">LOCAL FIRST</p><h2>{t("about.localTitle")}</h2><p>{t("about.localDescription")}</p></div>
        </section>
        <SectionCard title={t("about.privacyTitle")}>
          <div className="about-list">
            <div><LockKeyhole size={20} /><span><strong>{t("about.items.uploadTitle")}</strong><small>{t("about.items.uploadDescription")}</small></span></div>
            <div><Heart size={20} /><span><strong>{t("about.items.accountTitle")}</strong><small>{t("about.items.accountDescription")}</small></span></div>
            <div><Github size={20} /><span><strong>{t("about.items.transparentTitle")}</strong><small>{t("about.items.transparentDescription")}</small></span></div>
          </div>
        </SectionCard>
      </div>

      <article className="prose-card">
        {sections.map(({ title, paragraphs, items }) => (
          <section key={title}>
            <h2>{title}</h2>
            {paragraphs.map((paragraph) => <p key={paragraph}>{linkifiedText(paragraph, emailAddress)}</p>)}
            {items ? <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul> : null}
          </section>
        ))}
        <p>
          <a href={`mailto:${emailAddress}`}>{t("about.emailAction")}</a> · <Link to={localizedPath(language, "/changelog")}>{t("about.changelogAction")}</Link> · <a href={t("about.githubUrl")} target="_blank" rel="noreferrer">{t("about.githubAction")}</a>
        </p>
      </article>

      <SectionCard title={t("about.appearanceTitle")} description={t("about.appearanceDescription")}>
        <div className="appearance-preview">
          <span><Sun size={18} /> {t("about.light")}</span><i /><span><Moon size={18} /> {t("about.dark")}</span>
        </div>
      </SectionCard>
    </div>
  );
}
