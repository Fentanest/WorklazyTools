import { JSDOM } from "jsdom";

function collectTypedNodes(value, type, result = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectTypedNodes(item, type, result));
  } else if (value && typeof value === "object") {
    if (value["@type"] === type || (Array.isArray(value["@type"]) && value["@type"].includes(type))) result.push(value);
    Object.values(value).forEach((item) => collectTypedNodes(item, type, result));
  }
  return result;
}

export function assertStaticFaqHtml(html, { filePath = "static output", expectedQuestion }) {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const faqPages = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      collectTypedNodes(JSON.parse(script.textContent || "null"), "FAQPage", faqPages);
    } catch {
      // Other static-output checks own malformed non-FAQ structured data.
    }
  }
  if (faqPages.length === 0) throw new Error(`${filePath}: FAQPage JSON-LD 없음`);

  const jsonQuestions = faqPages.flatMap((page) => Array.isArray(page.mainEntity) ? page.mainEntity : [])
    .filter((entity) => entity && entity["@type"] === "Question" && typeof entity.name === "string")
    .map((entity) => entity.name.trim());
  if (!jsonQuestions.includes(expectedQuestion)) {
    throw new Error(`${filePath}: 필수 질문 누락: ${expectedQuestion}`);
  }

  const bodyQuestions = [...document.querySelectorAll("main.seo-static-fallback > section > h3")]
    .map((heading) => heading.textContent?.trim() || "");
  const normalized = (questions) => [...new Set(questions)].sort();
  if (JSON.stringify(normalized(bodyQuestions)) !== JSON.stringify(normalized(jsonQuestions))) {
    throw new Error(`${filePath}: 본문 FAQ와 JSON-LD 불일치`);
  }
}

export function assertStaticPrivacyRecipesHtml(html, { title, description, filePath = "static privacy output" }) {
  if (typeof title !== "string" || !title.trim() || typeof description !== "string" || !description.trim()) {
    throw new Error(`${filePath}: missing Excel cleaner recipe policy copy`);
  }
  const document = new JSDOM(html).window.document;
  const headings = [...document.querySelectorAll("main.seo-static-fallback > h2")]
    .filter((heading) => heading.textContent === title);
  const heading = headings[0];
  const paragraph = heading?.nextElementSibling;
  if (headings.length !== 1 || heading.closest("[hidden]") || paragraph?.tagName !== "P"
    || paragraph.hasAttribute("hidden") || paragraph.textContent !== description) {
    throw new Error(`${filePath}: missing, duplicated or mismatched static Excel cleaner recipe policy`);
  }
}

export function assertStaticPrivacySectionsHtml(html, { sections, cleanerRecipes, filePath = "static privacy output" }) {
  if (!Array.isArray(sections) || !sections.length || sections.some((section) => typeof section?.title !== "string" || !section.title.trim())) {
    throw new Error(`${filePath}: missing privacy policy sections`);
  }
  assertStaticPrivacyRecipesHtml(html, { ...cleanerRecipes, filePath });
  const document = new JSDOM(html).window.document;
  const headings = [...document.querySelectorAll("main.seo-static-fallback > h2")];
  const expectedTitles = [...sections.map((section) => section.title), cleanerRecipes.title];
  if (JSON.stringify(headings.map((heading) => heading.textContent)) !== JSON.stringify(expectedTitles)
    || new Set(expectedTitles).size !== expectedTitles.length || headings.some((heading) => heading.closest("[hidden]"))) {
    throw new Error(`${filePath}: missing, duplicated, hidden or out-of-order static privacy sections`);
  }
  for (const [index, section] of sections.entries()) {
    const nodes = [];
    for (let node = headings[index].nextElementSibling; node && node !== headings[index + 1]; node = node.nextElementSibling) nodes.push(node);
    const paragraphs = nodes.filter((node) => node.tagName === "P").map((node) => node.textContent);
    const items = nodes.filter((node) => node.tagName === "UL").flatMap((node) => [...node.children].map((item) => item.textContent));
    if (JSON.stringify(paragraphs) !== JSON.stringify(section.paragraphs ?? [])
      || JSON.stringify(items) !== JSON.stringify(section.items ?? [])
      || nodes.some((node) => node.closest("[hidden]") || node.querySelector("[hidden]"))) {
      throw new Error(`${filePath}: missing, hidden or mismatched static privacy content: ${section.title}`);
    }
  }
}

export function assertStaticPolicySectionsHtml(html, { titles, filePath = "static policy output" }) {
  const { document } = new JSDOM(html).window;
  const headings = [...document.querySelectorAll("main.seo-static-fallback > h2")];
  const hidden = (node) => {
    for (let element = node; element; element = element.parentElement) {
      if (element.matches('[hidden], [aria-hidden="true"]') || element.style.display === "none" || element.style.visibility === "hidden") return true;
    }
    return false;
  };
  if (!titles.length || headings.length !== titles.length || headings.some((heading, index) => heading.textContent !== titles[index] || hidden(heading))) {
    throw new Error(`${filePath}: missing, hidden or out-of-order static policy headings`);
  }
  for (const heading of headings) {
    let hasParagraph = false;
    for (let node = heading.nextElementSibling; node && node.tagName !== "H2"; node = node.nextElementSibling) {
      if ([node, ...node.querySelectorAll("*")].some(hidden)) throw new Error(`${filePath}: hidden static policy content in ${heading.textContent}`);
      if (node.tagName === "P" && node.textContent.trim()) hasParagraph = true;
    }
    if (!hasParagraph) throw new Error(`${filePath}: missing static policy paragraph in ${heading.textContent}`);
  }
}

// Mirrors src/content/changelog.ts formatChangelogMonth. Kept here because this
// validator runs without the TypeScript strip flag.
function changelogMonthLabel(month, language) {
  const [year, index] = month.split("-").map(Number);
  return new Intl.DateTimeFormat(language === "ko" ? "ko-KR" : "en-US", {
    year: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, index - 1, 1)));
}

export function assertStaticChangelogHtml(html, { entries, pageCopy, language, filePath = "static changelog output" }) {
  const document = new JSDOM(html).window.document;
  const main = document.querySelector("main.seo-static-fallback");
  if (!main) throw new Error(`${filePath}: missing static changelog fallback`);
  if (main.querySelector("[hidden], [aria-hidden=\"true\"]")) throw new Error(`${filePath}: hidden static changelog content`);
  const months = [...new Set(entries.map((entry) => entry.date.slice(0, 7)))];
  const headings = [...main.children].filter((node) => node.tagName === "H2").map((node) => node.textContent);
  const expectedHeadings = months.map((month) => changelogMonthLabel(month, language));
  if (JSON.stringify(headings) !== JSON.stringify(expectedHeadings)) {
    throw new Error(`${filePath}: static changelog month headings do not match the changelog source`);
  }
  const items = [...main.querySelectorAll("li")].filter((item) => item.querySelector("time"));
  if (items.length !== entries.length) throw new Error(`${filePath}: static changelog lists ${items.length} of ${entries.length} entries`);
  for (const [index, entry] of entries.entries()) {
    const item = items[index];
    const time = item.querySelector("time");
    const text = item.textContent ?? "";
    if (time?.getAttribute("datetime") !== entry.date || !text.includes(entry.title) || !text.includes(pageCopy.categories[entry.category])) {
      throw new Error(`${filePath}: static changelog entry ${entry.date} ${entry.title} is missing or incomplete`);
    }
    if (entry.toolPath) {
      const href = `/${language}${entry.toolPath}/`;
      if (!item.querySelector(`a[href="${href}"]`)) throw new Error(`${filePath}: static changelog entry ${entry.title} lacks its tool link ${href}`);
    }
  }
}
