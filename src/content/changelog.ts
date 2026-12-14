import koChangelog from "./changelog.ko.json" with { type: "json" };
import enChangelog from "./changelog.en.json" with { type: "json" };
import type { AppLanguage } from "../i18n/languages";

export type ChangelogCategory = "new" | "feature" | "fix";

export interface ChangelogEntry {
  /** Release date in `YYYY-MM-DD`, newest first. */
  date: string;
  category: ChangelogCategory;
  title: string;
  summary: string;
  /** Canonical public route of the tool this entry is about, when there is one. */
  toolPath?: string;
}

export interface ChangelogData {
  entries: ChangelogEntry[];
}

export interface ChangelogMonth {
  /** `YYYY-MM` */
  month: string;
  label: string;
  entries: ChangelogEntry[];
}

const changelogByLanguage: Record<AppLanguage, ChangelogData> = {
  ko: koChangelog as ChangelogData,
  en: enChangelog as ChangelogData,
};

export function getChangelogEntries(language: AppLanguage): ChangelogEntry[] {
  return changelogByLanguage[language].entries;
}

export function formatChangelogMonth(month: string, language: AppLanguage): string {
  const [year, index] = month.split("-").map(Number);
  return new Intl.DateTimeFormat(language === "ko" ? "ko-KR" : "en-US", {
    year: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, index - 1, 1)));
}

export function groupChangelogByMonth(entries: ChangelogEntry[], language: AppLanguage): ChangelogMonth[] {
  const groups = new Map<string, ChangelogEntry[]>();
  for (const entry of entries) {
    const month = entry.date.slice(0, 7);
    const group = groups.get(month);
    if (group) group.push(entry);
    else groups.set(month, [entry]);
  }
  return [...groups].map(([month, grouped]) => ({ month, label: formatChangelogMonth(month, language), entries: grouped }));
}

export function getLatestChangelogDate(language: AppLanguage): string | undefined {
  return getChangelogEntries(language)[0]?.date;
}
