import { ExternalLink, FileText, Scale, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PageHeader } from "../components/ui";
import { useAppLanguage } from "../i18n/routing";

interface LibraryLicense {
  name: string;
  license: string;
  url: string;
  purpose?: string;
}

export function LicensesPage() {
  const { t } = useTranslation("pages");
  const language = useAppLanguage();
  const libraries = t("licenses.libraries", { returnObjects: true }) as unknown as LibraryLicense[];
  const worklazyLicenseUrl = `${import.meta.env.BASE_URL}legal/worklazy-license.txt`;
  const thirdPartyLicenseUrl = `${import.meta.env.BASE_URL}legal/third-party-licenses.txt`;
  return (
    <div className="page standard-page page-enter content-page">
      <PageHeader eyebrow="LICENSES" title={t("licenses.title")} description={t("licenses.description")} />
      <div className="policy-summary"><Scale size={25} /><div><strong>{t("licenses.summaryTitle")}</strong><p>{t("licenses.summary")}</p></div></div>
      <article className="prose-card">
        <section>
          <h2>{t("licenses.ownTitle")}</h2>
          {(t("licenses.own", { returnObjects: true }) as string[]).map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
          <p><a href={worklazyLicenseUrl} target="_blank" rel="noreferrer"><ShieldCheck size={13} /> {t("licenses.ownLink")}</a></p>
        </section>
        <section>
          <h2>{t("licenses.brandTitle")}</h2>
          <p>{t("licenses.brand")}</p>
        </section>
        <section>
          <h2>{t("licenses.thirdTitle")}</h2>
          <p>{t("licenses.third")}</p>
          <p><a href={thirdPartyLicenseUrl} target="_blank" rel="noreferrer"><FileText size={13} /> {t("licenses.thirdLink")}</a></p>
        </section>
        {libraries.map((library) => <section key={library.name}><h2>{library.name}</h2><p>{language === "ko" ? `${library.purpose} · ` : ""}{library.license}</p><p><a href={library.url} target="_blank" rel="noreferrer">{t("licenses.sourceLink")} <ExternalLink size={13} /></a></p></section>)}
        <h2>{t("licenses.ffmpegTitle")}</h2>
        <p>{t("licenses.ffmpeg")}</p>
      </article>
    </div>
  );
}
