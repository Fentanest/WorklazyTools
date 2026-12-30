import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// One deterministic source for every date the build publishes: sitemap <lastmod>,
// RSS <pubDate>/<lastBuildDate> and JSON-LD dateModified all read this map.
// Times come from the commit that last changed each page's own source, never
// from the build clock or file mtimes.

const LANGUAGES = ["ko", "en"];

// Same mapping as src/i18n/guideData.ts toolToGuideKey.
export const TOOL_GUIDE_KEYS = {
  "market-calendar": "market-calendar",
  "image-compare": "imageCompare",
  "folder-compare": "folderCompare",
  "text-compare": "textCompare",
  "product-banner": "productBanner",
  "foliotrace": "foliotrace",
  "document-redactor": "documentRedactor",
  "excel-merger": "excel",
  "excel-compare": "excelCompare",
  "excel-cleaner": "excelCleaner",
  "excel-lookup": "excelLookup",
  "table-extractor": "tableExtractor",
  "document-generator": "documentGenerator",
  "pdf-editor": "pdfEditor.standard",
  "pdf-converter": "pdfConverter",
  "document-markdown": "documentMarkdown",
  "document-compare": "documentCompare",
  "pre-send-check": "preSendCheck",
  "document-compressor": "documentCompressor",
  "pdf-compare": "pdfCompare",
  "hwp-editor": "hwpEditor",
  "office-editor": "officeEditor",
  "photo-editor": "photoEditor",
  "video-studio": "video.page",
  "audio-studio": "audio",
  "image-studio": "image",
  "text-tools": "textTools",
  "text-formatter": "formatter",
  "work-calculator": "work",
  "timezone-calculator": "timezone",
  "tenure-calculator": "tenure-calculator",
  "payroll-calculator": "payroll",
  "image-privacy": "imagePrivacy",
  "security-tools": "security",
  "qr-studio": "qr",
  "data-converter": "converter",
};

// Tools whose page content also lives in a sibling feature folder.
const TOOL_FILE_OVERRIDES = {
  "document-compare": ["src/features/document-compare", "src/features/hwp-compare", "src/features/word-compare"],
  "pdf-converter": [
    "src/features/pdf-converter",
    "src/features/pdf-editor/PdfConvertPanel.tsx",
    "src/features/pdf-editor/PdfImagePanel.tsx",
    "src/features/pdf-editor/pdfConvertDirect.ts",
  ],
  "text-tools": ["src/features/text-tools", "src/features/text-merger"],
};

// Self-canonical tool pages only: published presets canonicalize to their parent
// and are absent from the sitemap, so they carry their parent's date.
const TOOL_SLUGS = Object.keys(TOOL_GUIDE_KEYS);

const PAGE_ROUTES = [
  { pathname: "/", files: ["src/pages/HomePage.tsx"], jsonKey: { file: "common.json", key: "home" } },
  { pathname: "/tools", files: ["src/pages/ToolsPage.tsx", "src/app/toolRegistry.ts"] },
  { pathname: "/about", files: ["src/pages/AboutPage.tsx"], jsonKey: { file: "pages.json", key: "about" } },
  {
    pathname: "/changelog",
    files: ["src/pages/ChangelogPage.tsx", "src/content/changelog.LANG.json"],
    jsonKey: { file: "pages.json", key: "changelog" },
  },
  { pathname: "/privacy", files: ["src/pages/PrivacyPage.tsx"], jsonKey: { file: "pages.json", key: "privacy" } },
  { pathname: "/terms", files: ["src/pages/TermsPage.tsx"], jsonKey: { file: "pages.json", key: "terms" } },
  { pathname: "/contact", files: ["src/pages/ContactPage.tsx"], jsonKey: { file: "pages.json", key: "contact" } },
  { pathname: "/licenses", files: ["src/pages/LicensesPage.tsx"], jsonKey: { file: "pages.json", key: "licenses" } },
];

function withLanguage(file, language) {
  return file.replaceAll("LANG", language);
}

function routeDefinitions(language) {
  const localeFile = (name) => `src/locales/${language}/${withLanguage(name, language)}`;
  return [
    ...PAGE_ROUTES.map((route) => ({
      language,
      pathname: route.pathname,
      files: route.files.map((file) => withLanguage(file, language)),
      jsonKey: route.jsonKey && { file: localeFile(route.jsonKey.file), key: route.jsonKey.key },
    })),
    ...TOOL_SLUGS.map((slug) => ({
      language,
      pathname: `/tools/${slug}`,
      files: TOOL_FILE_OVERRIDES[slug] ?? [`src/features/${slug}`],
      jsonKey: { file: localeFile("guides.json"), key: TOOL_GUIDE_KEYS[slug] },
    })),
    ...["trim", "merge", "extract-audio"].map((preset) => ({
      language,
      pathname: `/tools/video-studio/${preset}`,
      files: ["src/features/video-studio"],
      jsonKey: { file: localeFile("guides.json"), key: TOOL_GUIDE_KEYS["video-studio"] },
    })),
  ];
}

function git(sourceRoot, args, options = {}) {
  try {
    return execFileSync("git", ["-C", sourceRoot, ...args], { encoding: "utf8", ...options });
  } catch (error) {
    const detail = typeof error?.stderr === "string" && error.stderr.trim() ? `: ${error.stderr.trim()}` : "";
    throw new Error(`Unable to run git ${args.join(" ")} in ${sourceRoot}${detail}`);
  }
}

function assertFullHistoryRepository(sourceRoot) {
  let shallow;
  try {
    shallow = execFileSync("git", ["-C", sourceRoot, "rev-parse", "--is-shallow-repository"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error(`${sourceRoot} is not a git repository; page update dates need full commit history.`);
  }
  if (shallow === "true") {
    throw new Error(
      `Shallow git clone detected at ${sourceRoot}: page update dates need full commit history (fetch with depth 0).`,
    );
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function loadIgnoredCommits(sourceRoot) {
  const file = path.join(sourceRoot, "scripts/refactor-lastmod-ignore.json");
  if (!fs.existsSync(file)) return new Set();
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Invalid JSON in ${file}: ${error.message}`);
  }
  if (!isPlainObject(parsed)) throw new Error(`${file} must contain a JSON object.`);
  if (parsed.schemaVersion !== 1) throw new Error(`${file} must use schemaVersion 1.`);
  if (!Array.isArray(parsed.ignoredCommits)) throw new Error(`${file}: ignoredCommits must be an array.`);
  const shas = new Set();
  for (const entry of parsed.ignoredCommits) {
    let sha;
    if (typeof entry === "string") {
      sha = entry;
    } else if (isPlainObject(entry) && typeof entry.sha === "string") {
      sha = entry.sha;
    } else {
      throw new Error(`${file}: ignored commit entries must be SHA strings or objects with a sha string.`);
    }
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      throw new Error(`${file}: invalid commit SHA "${sha}"; expected 40 lowercase hex characters.`);
    }
    if (shas.has(sha)) throw new Error(`${file}: duplicate commit SHA ${sha}.`);
    shas.add(sha);
  }
  return shas;
}

function commitEpochForFiles(sourceRoot, files, cache, ignoredCommits) {
  const key = `${files.join("\u0000")}\u0001${ignoredCommits.size ? [...ignoredCommits].sort().join(",") : ""}`;
  if (cache.has(key)) return cache.get(key);
  let epoch;
  if (ignoredCommits.size === 0) {
    const output = git(sourceRoot, ["log", "-1", "--format=%ct", "HEAD", "--", ...files]).trim();
    epoch = output ? Number(output) : null;
    if (epoch !== null && !Number.isInteger(epoch)) {
      throw new Error(`Unexpected commit time for ${files.join(", ")}: ${output}`);
    }
  } else {
    const listing = git(sourceRoot, ["log", "--format=%H%x09%ct", "HEAD", "--", ...files]).trim();
    epoch = null;
    for (const line of listing ? listing.split("\n") : []) {
      const [sha, rawEpoch] = line.split("\t");
      if (ignoredCommits.has(sha)) continue;
      const parsed = Number(rawEpoch);
      if (!Number.isInteger(parsed)) {
        throw new Error(`Unexpected commit time for ${files.join(", ")}: ${rawEpoch}`);
      }
      epoch = parsed;
      break;
    }
  }
  cache.set(key, epoch);
  return epoch;
}

function readFileHistory(sourceRoot, file) {
  const listing = git(sourceRoot, ["log", "--format=%H%x09%ct", "HEAD", "--", file]).trim();
  if (!listing) return { commits: [], contents: [] };
  const commits = listing.split("\n").map((line) => {
    const [sha, epoch] = line.split("\t");
    return { sha, epoch: Number(epoch) };
  });
  const requests = commits.map((commit) => `${commit.sha}:${file}`);
  const buffer = execFileSync("git", ["-C", sourceRoot, "cat-file", "--batch"], {
    input: `${requests.join("\n")}\n`,
    maxBuffer: 512 * 1024 * 1024,
  });
  const contents = [];
  let offset = 0;
  for (const request of requests) {
    const newline = buffer.indexOf(0x0a, offset);
    if (newline < 0) throw new Error(`Unexpected git cat-file output while reading ${file}.`);
    const header = buffer.subarray(offset, newline).toString("utf8");
    offset = newline + 1;
    const [, type, size] = header.split(" ");
    if (type === "missing") {
      contents.push(undefined);
      continue;
    }
    const byteLength = Number(size);
    if (!Number.isInteger(byteLength) || byteLength < 0) throw new Error(`Unexpected git cat-file header for ${request}.`);
    contents.push(buffer.subarray(offset, offset + byteLength).toString("utf8"));
    offset += byteLength + 1;
  }
  return { commits, contents, values: new Map() };
}

// The newest commit whose JSON value for `key` differs from the commit before
// it; falls back to the oldest commit that already carried the value.
function jsonKeyEpoch(sourceRoot, file, key, cache, ignoredCommits = new Set()) {
  let history = cache.get(file);
  if (!history) {
    history = readFileHistory(sourceRoot, file);
    cache.set(file, history);
  }
  if (!history.commits.length) return null;
  const valueAt = (index) => {
    const cacheKey = `${key}\u0000${index}`;
    if (!history.values.has(cacheKey)) {
      const text = history.contents[index];
      history.values.set(cacheKey, text === undefined ? undefined : JSON.stringify(JSON.parse(text)[key]));
    }
    return history.values.get(cacheKey);
  };
  for (let index = 0; index < history.commits.length; index += 1) {
    if (ignoredCommits.has(history.commits[index].sha)) continue;
    const current = valueAt(index);
    const previous = index + 1 < history.commits.length ? valueAt(index + 1) : undefined;
    if (current !== previous) return history.commits[index].epoch;
  }
  return history.commits[history.commits.length - 1].epoch;
}

function changelogFallbackEpoch(sourceRoot, language) {
  const file = path.join(sourceRoot, `src/content/changelog.${language}.json`);
  const { entries } = JSON.parse(fs.readFileSync(file, "utf8"));
  const latest = entries?.[0]?.date;
  if (typeof latest !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(latest)) {
    throw new Error(`${file} does not start with a dated entry; cannot date the uncommitted changelog page.`);
  }
  const epoch = Date.parse(`${latest}T00:00:00Z`) / 1000;
  if (!Number.isInteger(epoch)) throw new Error(`Invalid changelog date ${latest} in ${file}.`);
  return epoch;
}

export function resolveRouteLastModifiedMap(sourceRoot) {
  const root = path.resolve(sourceRoot);
  assertFullHistoryRepository(root);

  const definitions = LANGUAGES.flatMap((language) => routeDefinitions(language));
  for (const definition of definitions) {
    for (const file of [...definition.files, ...(definition.jsonKey ? [definition.jsonKey.file] : [])]) {
      if (!fs.existsSync(path.join(root, file))) {
        throw new Error(`Missing source for ${definition.pathname}: ${file} does not exist in ${root}.`);
      }
    }
  }

  const fileEpochCache = new Map();
  const jsonHistoryCache = new Map();
  const ignoredCommits = loadIgnoredCommits(root);
  const result = new Map();

  for (const { language, pathname, files, jsonKey } of definitions) {
    const epochs = [];
    let changelogUncommitted = false;
    for (const file of files) {
      const epoch = commitEpochForFiles(root, [file], fileEpochCache, ignoredCommits);
      if (epoch === null) {
        if (pathname !== "/changelog") {
          throw new Error(`No commit history for ${file}; page update dates need committed sources.`);
        }
        if (file.endsWith(`changelog.${language}.json`)) changelogUncommitted = true;
        continue;
      }
      epochs.push(epoch);
    }

    let jsonEpoch = null;
    if (jsonKey) {
      jsonEpoch = jsonKeyEpoch(root, jsonKey.file, jsonKey.key, jsonHistoryCache, ignoredCommits);
      if (jsonEpoch === null && pathname !== "/changelog") {
        throw new Error(`No commit history for ${jsonKey.file}; page update dates need committed sources.`);
      }
    }

    if (changelogUncommitted) epochs.push(changelogFallbackEpoch(root, language));
    if (jsonEpoch !== null) epochs.push(jsonEpoch);
    if (!epochs.length) throw new Error(`Unable to determine an update date for ${pathname}.`);

    const epochSec = Math.max(...epochs);
    const date = new Date(epochSec * 1000);
    result.set(`${language}:${pathname}`, {
      epochSec,
      isoDate: date.toISOString().slice(0, 10),
      rfc2822: date.toUTCString(),
    });
  }

  return result;
}

export function computeRouteIsoDateMap(sourceRoot) {
  return Object.fromEntries([...resolveRouteLastModifiedMap(sourceRoot)].map(([key, value]) => [key, value.isoDate]));
}

// Every path the map reads, for tests and diagnostics that need to build a
// fixture repository without copying the whole project.
export function routeSourceFiles(languages = LANGUAGES) {
  return [...new Set(languages.flatMap((language) => routeDefinitions(language).flatMap((definition) => [
    ...definition.files,
    ...(definition.jsonKey ? [definition.jsonKey.file] : []),
  ])))];
}
