import { BookOpen, Bug, ExternalLink, Lightbulb, Mail, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { PageHeader } from "../components/ui";
import { localizedPath } from "../i18n/languages";
import { useAppLanguage } from "../i18n/routing";

export function ContactPage() {
  const { t } = useTranslation("pages");
  const language = useAppLanguage();
  const emailAddress = t("contact.emailAddress");
  const operatorItems = t("contact.operatorItems", { returnObjects: true }) as string[];
  const reportItems = t("contact.reportItems", { returnObjects: true }) as string[];
  return (
    <div className="page standard-page page-enter content-page">
      <PageHeader eyebrow="CONTACT" title={t("contact.title")} description={t("contact.description")} />

      <section className="contact-card">
        <div className="contact-icon"><Bug size={27} /></div>
        <div>
          <p className="mb-2 text-sm font-extrabold tracking-[.14em] text-muted-foreground">GITHUB</p>
          <h2>{t("contact.githubTitle")}</h2>
          <p className="my-[9px] mb-3.5 max-w-[600px] text-sm leading-relaxed text-muted-foreground">{t("contact.githubDescription")}</p>
          <a className="secondary-button" href={t("contact.githubUrl")} target="_blank" rel="noreferrer">{t("contact.githubAction")} <ExternalLink size={15} /></a>
        </div>
      </section>

      <section className="contact-card">
        <div className="contact-icon"><Mail size={27} /></div>
        <div>
          <p className="mb-2 text-sm font-extrabold tracking-[.14em] text-muted-foreground">EMAIL</p>
          <h2>{t("contact.emailTitle")}</h2>
          <p className="my-[9px] mb-3.5 max-w-[600px] text-sm leading-relaxed text-muted-foreground">{t("contact.emailDescription")}</p>
          <a className="secondary-button" href={`mailto:${emailAddress}`}>{emailAddress}</a>
        </div>
      </section>

      <div className="contact-grid">
        <section className="prose-card compact-prose">
          <Lightbulb size={21} />
          <h2>{t("contact.ideaTitle")}</h2>
          <p>{t("contact.ideaDescription")}</p>
        </section>
        <section className="prose-card compact-prose">
          <ShieldCheck size={21} />
          <h2>{t("contact.privacyTitle")}</h2>
          <p>{t("contact.privacyDescription")}</p>
        </section>
      </div>

      <section className="contact-card">
        <div className="contact-icon"><BookOpen size={27} /></div>
        <div>
          <h2>{t("contact.operatorTitle")}</h2>
          <p className="my-[9px] mb-3.5 max-w-[600px] text-sm leading-relaxed text-muted-foreground">{t("contact.operatorDescription")}</p>
          <ul className="mb-3.5 max-w-[600px] list-disc pl-5 text-sm leading-relaxed text-muted-foreground">
            {operatorItems.map((item) => <li key={item}>{item}</li>)}
          </ul>
          <a className="secondary-button" href={`mailto:${emailAddress}`}>{emailAddress}</a>{" "}
          <Link className="secondary-button" to={localizedPath(language, "/changelog")}>{t("contact.changelogAction")}</Link>
        </div>
      </section>

      <article className="prose-card">
        <h2>{t("contact.reportTitle")}</h2>
        <p>{t("contact.reportDescription")}</p>
        <ol>
          {reportItems.map((item) => <li key={item}>{item}</li>)}
        </ol>
      </article>
    </div>
  );
}
