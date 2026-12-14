import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { PageHeader } from "../components/ui";
import { getChangelogEntries, groupChangelogByMonth, type ChangelogCategory } from "../content/changelog";
import { localizedPath } from "../i18n/languages";
import { useAppLanguage } from "../i18n/routing";

export function ChangelogPage() {
  const { t } = useTranslation("pages");
  const language = useAppLanguage();
  const months = groupChangelogByMonth(getChangelogEntries(language), language);
  const categories = t("changelog.categories", { returnObjects: true }) as Record<ChangelogCategory, string>;
  return (
    <div className="page standard-page page-enter content-page">
      <PageHeader eyebrow={t("changelog.eyebrow")} title={t("changelog.title")} description={t("changelog.description")} />
      <article className="prose-card changelog" aria-label={t("changelog.title")}>
        {months.map((month) => (
          <section className="changelog-month" key={month.month}>
            <h2>{month.label}</h2>
            <ul className="changelog-list">
              {month.entries.map((entry) => (
                <li className="changelog-entry" key={`${entry.date}-${entry.title}`}>
                  <div className="changelog-meta">
                    <time dateTime={entry.date}>{entry.date}</time>
                    <span className="changelog-badge" data-category={entry.category}>{categories[entry.category]}</span>
                  </div>
                  <h3>{entry.title}</h3>
                  <p>{entry.summary}</p>
                  {entry.toolPath ? <Link to={localizedPath(language, entry.toolPath)}>{t("changelog.openTool")}</Link> : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </article>
    </div>
  );
}
