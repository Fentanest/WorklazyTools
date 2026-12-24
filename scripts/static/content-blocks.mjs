import { readFileSync } from "node:fs";
import path from "node:path";

import { escapeHtml } from "./html-renderers.mjs";

export function createContentBlocks({
  sourceRoot,
  siteUrl,
  contactEmail,
  copyByLanguage,
  toolRoutes,
  videoChildRoutes,
  CATEGORY_ORDER,
  HOME_TOOLS,
  TOOL_CATEGORY,
  getSeoDefinition,
  getSocialImageDefinition,
  getGuideData,
  getGuideKeyForPath,
  canonicalSeoPath,
  relatedToolsFor,
  toolSlugByPath,
  isComparisonPathPublished,
  VIDEO_STUDIO_PUBLIC,
  groupChangelogByMonth,
  routeLastModifiedFor,
}) {
  function makePage(language, route) {
    const pathname = route ? `/${route}` : "/";
    const definition = getSeoDefinition(language, pathname);
    const socialImage = getSocialImageDefinition(language, pathname);

    const parentPath = Object.hasOwn(toolSlugByPath, pathname)
      ? pathname
      : Object.keys(toolSlugByPath).find((target) => pathname.startsWith(target + "/"));
    const copy = copyByLanguage[language].pages[route];
    let blocks = copy ? policyBlocks(language, route, copy) : [];
    if (parentPath) {
      const guideKey = getGuideKeyForPath(toolSlugByPath[parentPath], pathname);
      const guide = getGuideData(language, guideKey);
      const pathBlocks = guide.pathBlocks?.[pathname];
      blocks = pathBlocks?.length || canonicalSeoPath(pathname) !== pathname ? pathBlocks ?? [] : guide.blocks;
    }

    return {
      language,
      route,
      title: definition.title,
      description: definition.description,
      heading: copy?.title ?? definition.title.split(/\s(?:\||—|-)\s/)[0],
      intro: copy?.description ?? definition.description,
      date: route === "terms" || route === "privacy" ? copy.date : null,
      dateModified: routeLastModifiedFor(language, pathname).isoDate,
      application: definition.application?.name ?? null,
      highlights: definition.application?.featureList ?? [],
      faq: definition.faq ?? [],
      blocks,
      related: relatedLinkItems(language, pathname),
      hub: route === "" ? homeBody(language) : route === "tools" ? catalogBody(language) : "",
      socialImage,
    };
  }

  function policyBlocks(language, route, copy) {
    switch (route) {
      case "about": {
        // The operating section is the last about.sections entry; it carries the
        // changelog link so the static HTML keeps the same destinations as React.
        const sections = copy.sections.map((section, index) => index === copy.sections.length - 1
          ? { ...section, link: { href: `/${language}/changelog/`, label: copy.changelogAction } }
          : section);
        return [
          { title: copy.localTitle, paragraphs: [copy.localDescription] },
          { title: copy.privacyTitle, paragraphs: [copy.items.uploadDescription, copy.items.accountDescription, copy.items.transparentDescription] },
          ...sections,
          { title: copy.appearanceTitle, paragraphs: [copy.appearanceDescription] },
        ];
      }
      case "contact":
        return [
          { title: copy.githubTitle, paragraphs: [copy.githubDescription], link: { href: copy.githubUrl, label: copy.githubAction } },
          { title: copy.emailTitle, paragraphs: [copy.emailDescription], link: { href: `mailto:${contactEmail}`, label: copy.emailAddress } },
          { title: copy.ideaTitle, paragraphs: [copy.ideaDescription] },
          { title: copy.privacyTitle, paragraphs: [copy.privacyDescription] },
          { title: copy.operatorTitle, paragraphs: [copy.operatorDescription], items: copy.operatorItems, link: { href: `/${language}/changelog/`, label: copy.changelogAction } },
          { title: copy.reportTitle, paragraphs: [copy.reportDescription], items: copy.reportItems, ordered: true },
        ];
      case "terms":
        return [...copy.sections, { title: copy.backupTitle, paragraphs: [copy.backupText] }, { title: copy.verifyTitle, paragraphs: [copy.verifyText] }];
      case "privacy":
        return [...copy.sections, { title: copy.cleanerRecipes.title, paragraphs: [copy.cleanerRecipes.description] }];
      case "licenses":
        return [
          { title: copy.summaryTitle, paragraphs: [copy.summary] },
          { title: copy.ownTitle, paragraphs: copy.own, link: { href: new URL("legal/worklazy-license.txt", siteUrl).href, label: copy.ownLink } },
          { title: copy.brandTitle, paragraphs: [copy.brand] },
          { title: copy.thirdTitle, paragraphs: [copy.third], link: { href: new URL("legal/third-party-licenses.txt", siteUrl).href, label: copy.thirdLink } },
          ...copyByLanguage.ko.pages.licenses.libraries.map((library) => ({
            title: library.name,
            paragraphs: [language === "ko" ? `${library.purpose} · ${library.license}` : library.license],
            link: { href: library.url, label: copy.sourceLink },
          })),
          { title: copy.ffmpegTitle, paragraphs: [copy.ffmpeg] },
        ];
      case "changelog":
        return changelogBlocks(language);
    }
  }

  // Crawlers read the whole release history without JavaScript, in the same order
  // and wording as the React page.
  function changelogBlocks(language) {
    const { entries } = JSON.parse(readFileSync(path.join(sourceRoot, `src/content/changelog.${language}.json`), "utf8"));
    const copy = copyByLanguage[language].pages.changelog;
    return groupChangelogByMonth(entries, language).map((month) => ({
      title: month.label,
      entries: month.entries.map((entry) => ({
        date: entry.date,
        category: copy.categories[entry.category],
        title: entry.title,
        summary: entry.summary,
        href: entry.toolPath ? `/${language}${entry.toolPath}/` : null,
        linkLabel: copy.openTool,
      })),
    }));
  }

  function linkTitle(language, targetPath) {
    const toolsJson = copyByLanguage[language].tools;
    const topSlug = targetPath.split("/")[2];
    if (targetPath === `/tools/${topSlug}` && toolsJson.items?.[topSlug]?.title) return toolsJson.items[topSlug].title;
    const definition = getSeoDefinition(language, targetPath);
    return definition.title.split(/\s(?:\||—|-)\s/)[0];
  }

  function linkDescription(language, targetPath) {
    return getSeoDefinition(language, targetPath).description;
  }

  function relatedLinkItems(language, pathname) {
    const canonical = canonicalSeoPath(pathname);
    const candidates = [...relatedToolsFor(pathname)];
    if (canonical !== pathname) candidates.push(...relatedToolsFor(canonical));
    const publishedCandidates = (paths) => [...new Set(paths.map(canonicalSeoPath))]
      .filter((target) => target !== pathname)
      // Related links pass the same publication judgment as the static pages.
      .filter((target) => isComparisonPathPublished(target))
      .filter((target) => {
        if (!VIDEO_STUDIO_PUBLIC && target.startsWith("/tools/video-studio")) return false;
        if (target === "/tools/office-editor/app" || target === "/tools/excel-merger/xls-preserve" || target === "/tools/document-compare/page-view") return false;
        if (target === "/tools/word-compare" || target === "/tools/hwp-compare") return false;
        return true;
      });
    const direct = publishedCandidates(candidates);
    const related = direct.length < 2 ? publishedCandidates([...direct, ...direct.flatMap(relatedToolsFor)]) : direct;
    return related
      .slice(0, 4)
      .map((target) => ({ href: `/${language}${target}/`, title: linkTitle(language, target), description: linkDescription(language, target) }));
  }

  function hubLinkGroups(language) {
    const toolsJson = copyByLanguage[language].tools;
    const groups = [];
    for (const categoryId of CATEGORY_ORDER) {
      const category = toolsJson.categories?.[categoryId];
      if (!category) continue;
      const items = [...toolRoutes, ...videoChildRoutes.map((route) => route.slice("tools/".length))]
        .filter((slug) => TOOL_CATEGORY[slug.split("/")[0]] === categoryId)
        .map((slug) => {
          const target = `/tools/${slug}`;
          if (canonicalSeoPath(target) !== target) return null;
          return { href: `/${language}${target}/`, title: toolsJson.items?.[slug]?.title ?? linkTitle(language, target), description: toolsJson.items?.[slug]?.description ?? linkDescription(language, target) };
        })
        .filter(Boolean);
      if (items.length) groups.push({ category: category.label, items });
    }
    return groups;
  }

  function catalogBody(language) {
    return hubLinkGroups(language).map((group) => `<section><h2>${escapeHtml(group.category)}</h2>${renderToolList(group.items)}</section>`).join("");
  }

  function homeBody(language) {
    const { home } = copyByLanguage[language].common;
    const { categories, items } = copyByLanguage[language].tools;
    const steps = ["select", "process", "save"].map((step) =>
      `<li><strong>${escapeHtml(home.steps[`${step}Title`].replace(/^\d+\.\s*/, ""))}</strong> ${escapeHtml(home.steps[`${step}Description`])}</li>`).join("");
    return [
      `<section><h2>${escapeHtml(home.localTitle)}</h2><p>${escapeHtml(home.localDescription)}</p></section>`,
      `<section><h2>${escapeHtml(home.howTitle)}</h2><ol>${steps}</ol></section>`,
      `<section><h2>${escapeHtml(home.availableTitle)}</h2>${renderToolList(HOME_TOOLS.map((slug) => ({
        href: `/${language}/tools/${slug}/`,
        title: items[slug].title,
        description: items[slug].description,
      })))}</section>`,
      `<section><h2>${escapeHtml(home.scenariosLabel)}</h2><ul>${CATEGORY_ORDER.map((category) =>
        `<li><a href="/${language}/tools/?category=${category}">${escapeHtml(categories[category].label)}</a></li>`).join("")}</ul><p><a href="/${language}/tools/">${escapeHtml(home.browse)}</a></p></section>`,
    ].join("");
  }

  function renderToolList(items) {
    return `<ul>${items.map((item) => `<li><a href="${escapeHtml(item.href)}">${escapeHtml(item.title)}</a> - ${escapeHtml(item.description)}</li>`).join("")}</ul>`;
  }

  return { makePage };
}
