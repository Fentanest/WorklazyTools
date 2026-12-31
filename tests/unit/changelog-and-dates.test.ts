import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";

import koChangelog from "../../src/content/changelog.ko.json" with { type: "json" };
import enChangelog from "../../src/content/changelog.en.json" with { type: "json" };
import koPages from "../../src/locales/ko/pages.json" with { type: "json" };
import enPages from "../../src/locales/en/pages.json" with { type: "json" };
import { getChangelogEntries, getLatestChangelogDate } from "../../src/content/changelog.ts";
import { canonicalSeoPath, seoByPath, toolSlugByPath } from "../../src/app/seo.ts";
import { TOOL_GUIDE_KEYS, resolveRouteLastModifiedMap, routeSourceFiles } from "../../scripts/route-last-modified.mjs";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

test("changelog sources keep Korean and English entries in exact agreement", () => {
  const ko = koChangelog.entries;
  const en = enChangelog.entries;
  assert.equal(ko.length, 54);
  assert.equal(en.length, ko.length);
  const categories = new Set(["new", "feature", "fix"]);
  for (const [index, entry] of ko.entries()) {
    const translated = en[index];
    assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(categories.has(entry.category), entry.category);
    assert.deepEqual(
      [translated.date, translated.category, translated.toolPath],
      [entry.date, entry.category, entry.toolPath],
      `entry ${index} differs between languages`,
    );
    assert.ok(entry.title.trim() && entry.summary.trim() && translated.title.trim() && translated.summary.trim());
    if (index > 0) assert.ok(ko[index - 1].date >= entry.date, "entries must stay newest first");
    if (entry.toolPath) {
      assert.equal(canonicalSeoPath(entry.toolPath), entry.toolPath, `${entry.toolPath} is not a canonical public route`);
      assert.ok(seoByPath[entry.toolPath] || toolSlugByPath[entry.toolPath], `${entry.toolPath} is not a public tool path`);
    }
  }
  assert.equal(getLatestChangelogDate("ko"), ko[0].date);
  assert.equal(getChangelogEntries("en").length, ko.length);
});

test("the market calendar v2 entry describes the switch and the removed source quotes", () => {
  const entry = koChangelog.entries.find((item) => item.date === "2026-12-08");
  assert.ok(entry, "the 2026-12-08 entry must stay in the changelog");
  assert.equal(entry.toolPath, "/tools/market-calendar");
  assert.match(entry.title, /v2/u);
  assert.match(entry.summary, /공개 금융 달력 라이브러리/u);
  assert.match(entry.summary, /근거 원문 인용 표시는 없앴/u);
  assert.doesNotMatch(`${entry.title}${entry.summary}`, /원문 각주|각주 표시/u);
  const english = enChangelog.entries.find((item) => item.date === "2026-12-08");
  assert.ok(english);
  assert.match(english.summary, /Removed the inline source-quote panel/u);
});

test("English changelog copy stays English and free of internal implementation terms", () => {
  const forbidden = /\b(?:claude|neon|deepseek|sol|codx|gemini|opus|ffmpeg|wasm)\b|Worker|에이전트|모델명|비용/iu;
  const text = enChangelog.entries.flatMap((entry) => [entry.title, entry.summary]).join("\n");
  assert.doesNotMatch(text, /[가-힣ㄱ-ㅎ]/u);
  assert.doesNotMatch(text, forbidden);
  assert.doesNotMatch(koChangelog.entries.map((entry) => `${entry.title}${entry.summary}`).join("\n"), /FFmpeg|WASM|Worker|에이전트|모델명/iu);
});

test("client JSON-LD lookup resolves preset routes to their canonical date key", async () => {
  await fs.mkdir(path.join(repositoryRoot, "node_modules/.cache"), { recursive: true });
  const root = await fs.mkdtemp(path.join(repositoryRoot, "node_modules/.cache/worklazy-route-seo-"));
  const outfile = path.join(root, "route-seo.mjs");
  try {
    await build({
      entryPoints: [path.join(repositoryRoot, "src/components/RouteSeo.tsx")],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      jsx: "automatic",
      alias: { "@": path.join(repositoryRoot, "src") },
      external: ["react", "react/jsx-runtime"],
      define: {
        __ROUTE_LAST_MODIFIED__: JSON.stringify({ "ko:/tools/pdf-editor": "2026-12-20" }),
        "import.meta.env.BASE_URL": '"/"',
        "import.meta.env.VITE_SITE_URL": '"https://worklazy.net/"',
      },
      plugins: [{
        name: "route-seo-test-context",
        setup(build) {
          build.onResolve({ filter: /^(react-router-dom|react-i18next|\.\.\/i18n\/config)$/ }, args => ({ path: args.path, namespace: "route-seo-stub" }));
          build.onLoad({ filter: /.*/, namespace: "route-seo-stub" }, args => ({
            contents: args.path === "react-router-dom"
              ? 'export const useLocation = () => ({ pathname: "/ko/tools/pdf-editor/merge" });'
              : args.path === "react-i18next"
                ? 'export const useTranslation = () => ({ i18n: { resolvedLanguage: "ko" } });'
                : 'export const isLanguageReady = () => true;',
            loader: "js",
          }));
        },
      }],
      logLevel: "silent",
    });
    const { RouteSeo } = await import(pathToFileURL(outfile).href);
    const dom = new JSDOM('<!doctype html><html lang="ko"><head></head><body><div id="root"></div></body></html>', { url: "https://example.test/ko/tools/pdf-editor/merge" });
    const saved = new Map(["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
    Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
    const reactRoot = createRoot(dom.window.document.getElementById("root")!);
    try {
      await React.act(async () => reactRoot.render(React.createElement(RouteSeo)));
      const jsonLd = JSON.parse(dom.window.document.getElementById("worklazy-route-jsonld")!.textContent!);
      assert.equal(jsonLd[0].dateModified, "2026-12-20");
      assert.equal(jsonLd[0].url, "https://worklazy.net/ko/tools/pdf-editor/");
      assert.equal(dom.window.document.querySelector('link[rel="canonical"]')?.getAttribute("href"), jsonLd[0].url);
    } finally {
      await React.act(async () => reactRoot.unmount());
      dom.window.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("the static generator writes byte-identical sitemap, RSS and changelog pages for the same commit", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-determinism-"));
  try {
    const template = "<!doctype html><html lang=\"en\"><head><title>Worklazy</title><meta name=\"description\" content=\"\" /><meta name=\"robots\" content=\"index, follow\" /></head><body><div id=\"root\"></div></body></html>";
    const outputs = [path.join(root, "first"), path.join(root, "second")];
    for (const output of outputs) {
      await fs.mkdir(output, { recursive: true });
      await fs.writeFile(path.join(output, "index.html"), template);
      const result = spawnSync(process.execPath, ["--experimental-strip-types", "scripts/generate-static-pages.mjs"], {
        cwd: repositoryRoot,
        env: { ...process.env, WORKLAZY_STATIC_OUTPUT_DIR: output, WORKLAZY_SOURCE_ROOT: repositoryRoot },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
    }
    for (const relative of ["sitemap.xml", "ko/rss.xml", "en/rss.xml", "ko/changelog/index.html", "en/changelog/index.html"]) {
      const [first, second] = await Promise.all(outputs.map((output) => fs.readFile(path.join(output, relative))));
      assert.deepEqual(first, second, `${relative} changed between two builds of the same commit`);
      assert.ok(first.length > 0);
    }
    const rss = await fs.readFile(path.join(outputs[0], "ko/rss.xml"), "utf8");
    assert.match(rss, /<lastBuildDate>[^<]+<\/lastBuildDate>/);
    assert.ok([...rss.matchAll(/<pubDate>[^<]+<\/pubDate>/g)].length > 0);
    const sitemap = await fs.readFile(path.join(outputs[0], "sitemap.xml"), "utf8");
    assert.ok([...sitemap.matchAll(/<loc>[^<]+<\/loc><lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/g)].length > 0);
    const changelog = await fs.readFile(path.join(outputs[0], "ko/changelog/index.html"), "utf8");
    assert.ok(changelog.includes("업데이트 기록"));
    assert.ok(changelog.includes(koChangelog.entries[0].title));
    // The operator address is plain, visible text with a mailto: link in every generated about,
    // contact and privacy page.
    for (const relative of ["ko/about/index.html", "en/about/index.html", "ko/contact/index.html", "en/contact/index.html", "ko/privacy/index.html", "en/privacy/index.html"]) {
      const html = await fs.readFile(path.join(outputs[0], relative), "utf8");
      assert.ok(html.includes('<a href="mailto:lazydevfenta@gmail.com">lazydevfenta@gmail.com</a>'), `${relative} must publish the operator email as visible text`);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("operator contact details are published in the Korean and English page copy", () => {
  const email = "lazydevfenta@gmail.com";
  const cases = [
    [koPages, "2026년 8월", "2026년 12월 31일"],
    [enPages, "August 2026", "December 31, 2026"],
  ] as const;
  for (const [pages, operatorStart, privacyDate] of cases) {
    for (const [name, block] of [["about", pages.about], ["contact", pages.contact], ["privacy", pages.privacy]] as const) {
      const text = JSON.stringify(block);
      assert.ok(text.includes("Worklazy"), `${name} copy must name the Worklazy operator`);
      assert.ok(text.includes(email), `${name} copy must publish ${email}`);
    }
    assert.ok(JSON.stringify(pages.about).includes(operatorStart), "about copy must state the operator start date");
    assert.ok(JSON.stringify(pages.contact).includes(operatorStart), "contact copy must state the operator start date");
    assert.ok(pages.privacy.date.includes(privacyDate), "privacy effective date must be updated");
  }
});

async function createStubRepository(root: string) {
  for (const file of routeSourceFiles()) {
    const fullPath = path.join(root, file);
    const name = path.basename(file);
    if (!name.includes(".")) {
      // Mapped feature folders: keep them directories so sibling mapped files can exist too.
      await fs.mkdir(fullPath, { recursive: true });
      await fs.writeFile(path.join(fullPath, "index.ts"), `export const stub = ${JSON.stringify(file)};\n`);
      continue;
    }
    let content: string;
    if (name === "common.json") content = JSON.stringify({ home: { title: `home ${file}` } }, null, 2);
    else if (name === "pages.json") content = JSON.stringify(Object.fromEntries(
      ["about", "changelog", "privacy", "terms", "contact", "licenses"].map((key) => [key, { title: `${key} ${file}` }]),
    ), null, 2);
    else if (name === "guides.json") content = JSON.stringify(Object.fromEntries(
      Object.values(TOOL_GUIDE_KEYS).map((key) => [key, { title: `${key} ${file}` }]),
    ), null, 2);
    else if (name.startsWith("changelog.")) content = JSON.stringify({ entries: [{ date: "2026-12-12", category: "fix", title: "t", summary: "s" }] }, null, 2);
    else content = `export const stub = ${JSON.stringify(file)};\n`;
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content);
  }
}

function git(cwd: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...extraEnv,
    },
  });
}

async function commitAll(repository: string, message: string, date: string) {
  git(repository, ["add", "-A"]);
  git(repository, ["commit", "-q", "-m", message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
}

test("only the page whose own source changed gets a new date", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-route-dates-"));
  try {
    const repository = path.join(root, "repository");
    await fs.mkdir(repository, { recursive: true });
    await createStubRepository(repository);
    git(repository, ["init", "-q"]);
    await commitAll(repository, "initial", "2026-01-01T00:00:00Z");
    const baseline = resolveRouteLastModifiedMap(repository);

    await fs.writeFile(path.join(repository, "src/pages/AboutPage.tsx"), "export const stub = \"modified\";\n");
    const pagesFile = path.join(repository, "src/locales/ko/pages.json");
    const pages = JSON.parse(await fs.readFile(pagesFile, "utf8"));
    pages.privacy = { title: "privacy changed" };
    await fs.writeFile(pagesFile, JSON.stringify(pages, null, 2));
    await commitAll(repository, "touch about and privacy", "2026-02-03T04:05:06Z");

    const updated = resolveRouteLastModifiedMap(repository);
    const changed = [...updated].filter(([key, value]) => baseline.get(key)?.epochSec !== value.epochSec).map(([key]) => key).sort();
    // AboutPage.tsx is one component shared by both languages, so both about
    // pages move; the privacy copy only changed for Korean.
    assert.deepEqual(changed, ["en:/about", "ko:/about", "ko:/privacy"]);
    assert.equal(updated.get("ko:/about").rfc2822, "Tue, 03 Feb 2026 04:05:06 GMT");
    assert.equal(updated.get("ko:/privacy").rfc2822, "Tue, 03 Feb 2026 04:05:06 GMT");
    for (const key of ["en:/privacy", "ko:/terms", "en:/terms", "ko:/contact", "ko:/licenses", "ko:/changelog", "ko:/tools/hwp-editor"]) {
      assert.equal(updated.get(key)?.epochSec, baseline.get(key)?.epochSec, `${key} must keep its own date`);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a shallow clone is rejected instead of falling back to the build clock", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-shallow-"));
  try {
    const repository = path.join(root, "repository");
    await fs.mkdir(repository, { recursive: true });
    await createStubRepository(repository);
    git(repository, ["init", "-q"]);
    await commitAll(repository, "initial", "2026-01-01T00:00:00Z");
    const clone = path.join(root, "clone");
    execFileSync("git", ["clone", "--depth", "1", `file://${repository}`, clone], { encoding: "utf8" });
    assert.throws(() => resolveRouteLastModifiedMap(clone), /Shallow git clone/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function writeIgnoreFile(repository: string, content: unknown) {
  const file = path.join(repository, "scripts/refactor-lastmod-ignore.json");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

test("ignored refactor commits keep route dates while unregistered commits still update them", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-ignore-"));
  try {
    const repository = path.join(root, "repository");
    await fs.mkdir(repository, { recursive: true });
    await createStubRepository(repository);
    git(repository, ["init", "-q"]);
    await commitAll(repository, "initial", "2026-01-01T00:00:00Z");
    const baseline = resolveRouteLastModifiedMap(repository);

    await fs.writeFile(path.join(repository, "src/pages/AboutPage.tsx"), "export const stub = \"refactor\";\n");
    await commitAll(repository, "refactor about", "2026-02-01T00:00:00Z");
    const aboutSha = git(repository, ["rev-parse", "HEAD"]).trim();

    await fs.writeFile(path.join(repository, "src/features/hwp-editor/index.ts"), "export const stub = \"refactor 1\";\n");
    await commitAll(repository, "refactor hwp 1", "2026-02-02T00:00:00Z");
    const hwpSha1 = git(repository, ["rev-parse", "HEAD"]).trim();

    await fs.writeFile(path.join(repository, "src/features/hwp-editor/index.ts"), "export const stub = \"refactor 2\";\n");
    await commitAll(repository, "refactor hwp 2", "2026-02-03T00:00:00Z");
    const hwpSha2 = git(repository, ["rev-parse", "HEAD"]).trim();

    await writeIgnoreFile(repository, {
      schemaVersion: 1,
      description: "Behavior-preserving refactor/comment commits excluded from route lastmod calculation.",
      ignoredCommits: [
        aboutSha,
        { sha: hwpSha1, wave: "R0", note: "comment cleanup" },
        { sha: hwpSha2, wave: "R0", note: "comment cleanup 2" },
      ],
    });

    const afterIgnored = resolveRouteLastModifiedMap(repository);
    for (const key of ["ko:/about", "en:/about", "ko:/tools/hwp-editor", "en:/tools/hwp-editor"]) {
      assert.equal(afterIgnored.get(key)?.epochSec, baseline.get(key)?.epochSec, `${key} epoch must stay at baseline`);
      assert.equal(afterIgnored.get(key)?.rfc2822, baseline.get(key)?.rfc2822, `${key} rfc2822 must stay at baseline`);
    }

    await fs.writeFile(path.join(repository, "src/pages/AboutPage.tsx"), "export const stub = \"feature\";\n");
    await commitAll(repository, "update about", "2026-03-04T05:06:07Z");
    const updated = resolveRouteLastModifiedMap(repository);
    const expected = new Date("2026-03-04T05:06:07Z");
    for (const key of ["ko:/about", "en:/about"]) {
      assert.equal(updated.get(key)?.epochSec, expected.getTime() / 1000);
      assert.equal(updated.get(key)?.rfc2822, expected.toUTCString());
    }
    for (const key of ["ko:/tools/hwp-editor", "en:/tools/hwp-editor"]) {
      assert.equal(updated.get(key)?.epochSec, baseline.get(key)?.epochSec);
      assert.equal(updated.get(key)?.rfc2822, baseline.get(key)?.rfc2822);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("ignored commits keep JSON key route dates while unregistered commits update them", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-ignore-json-"));
  try {
    const repository = path.join(root, "repository");
    await fs.mkdir(repository, { recursive: true });
    await createStubRepository(repository);
    git(repository, ["init", "-q"]);
    await commitAll(repository, "initial", "2026-01-01T00:00:00Z");
    const baseline = resolveRouteLastModifiedMap(repository);

    for (const language of ["ko", "en"]) {
      const file = path.join(repository, `src/locales/${language}/pages.json`);
      const pages = JSON.parse(await fs.readFile(file, "utf8"));
      pages.licenses = { title: `${language} licenses refactored` };
      await fs.writeFile(file, JSON.stringify(pages, null, 2));
    }
    await commitAll(repository, "refactor licenses copy", "2026-02-01T00:00:00Z");
    const ignoredSha = git(repository, ["rev-parse", "HEAD"]).trim();
    await writeIgnoreFile(repository, {
      schemaVersion: 1,
      ignoredCommits: [{ sha: ignoredSha, wave: "R0", note: "comment cleanup" }],
    });

    const afterIgnored = resolveRouteLastModifiedMap(repository);
    for (const key of ["ko:/licenses", "en:/licenses"]) {
      assert.equal(afterIgnored.get(key)?.epochSec, baseline.get(key)?.epochSec, `${key} epoch must stay at baseline`);
      assert.equal(afterIgnored.get(key)?.rfc2822, baseline.get(key)?.rfc2822, `${key} rfc2822 must stay at baseline`);
    }

    const koFile = path.join(repository, "src/locales/ko/pages.json");
    const koPages = JSON.parse(await fs.readFile(koFile, "utf8"));
    koPages.licenses = { title: "ko licenses updated" };
    await fs.writeFile(koFile, JSON.stringify(koPages, null, 2));
    await commitAll(repository, "update ko licenses copy", "2026-03-04T05:06:07Z");
    const updated = resolveRouteLastModifiedMap(repository);
    const expected = new Date("2026-03-04T05:06:07Z");
    assert.equal(updated.get("ko:/licenses")?.epochSec, expected.getTime() / 1000);
    assert.equal(updated.get("ko:/licenses")?.rfc2822, expected.toUTCString());
    assert.equal(updated.get("en:/licenses")?.epochSec, baseline.get("en:/licenses")?.epochSec);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a JSON key whose every commit is ignored falls back to its oldest commit date", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-ignore-json-all-"));
  try {
    const repository = path.join(root, "repository");
    await fs.mkdir(repository, { recursive: true });
    await createStubRepository(repository);
    await fs.rm(path.join(repository, "src/locales/ko/pages.json"));
    git(repository, ["init", "-q"]);
    await commitAll(repository, "initial", "2026-01-01T00:00:00Z");

    const koFile = path.join(repository, "src/locales/ko/pages.json");
    const pages = JSON.parse(await fs.readFile(path.join(repository, "src/locales/en/pages.json"), "utf8"));
    await fs.writeFile(koFile, JSON.stringify(pages, null, 2));
    await commitAll(repository, "add ko pages", "2026-02-01T00:00:00Z");
    const firstSha = git(repository, ["rev-parse", "HEAD"]).trim();

    pages.licenses = { title: "ko licenses refactored" };
    await fs.writeFile(koFile, JSON.stringify(pages, null, 2));
    await commitAll(repository, "refactor ko pages", "2026-02-02T00:00:00Z");
    const secondSha = git(repository, ["rev-parse", "HEAD"]).trim();
    await writeIgnoreFile(repository, {
      schemaVersion: 1,
      ignoredCommits: [firstSha, secondSha],
    });

    const resolved = resolveRouteLastModifiedMap(repository);
    const expected = new Date("2026-02-01T00:00:00Z");
    assert.equal(resolved.get("ko:/licenses")?.epochSec, expected.getTime() / 1000);
    assert.equal(resolved.get("ko:/licenses")?.rfc2822, expected.toUTCString());
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("invalid refactor-lastmod-ignore.json fails closed", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "worklazy-ignore-invalid-"));
  try {
    const repository = path.join(root, "repository");
    await fs.mkdir(repository, { recursive: true });
    await createStubRepository(repository);
    git(repository, ["init", "-q"]);
    await commitAll(repository, "initial", "2026-01-01T00:00:00Z");
    const sha = git(repository, ["rev-parse", "HEAD"]).trim();

    await writeIgnoreFile(repository, "{ not json");
    assert.throws(() => resolveRouteLastModifiedMap(repository), /Invalid JSON/);

    await writeIgnoreFile(repository, { schemaVersion: 1, ignoredCommits: "nope" });
    assert.throws(() => resolveRouteLastModifiedMap(repository), /ignoredCommits must be an array/);

    await writeIgnoreFile(repository, { schemaVersion: 1, ignoredCommits: [sha.toUpperCase()] });
    assert.throws(() => resolveRouteLastModifiedMap(repository), /invalid commit SHA/);

    await writeIgnoreFile(repository, { schemaVersion: 1, ignoredCommits: [sha.slice(0, 12)] });
    assert.throws(() => resolveRouteLastModifiedMap(repository), /invalid commit SHA/);

    await writeIgnoreFile(repository, {
      schemaVersion: 1,
      ignoredCommits: [sha, { sha, wave: "R0", note: "duplicate" }],
    });
    assert.throws(() => resolveRouteLastModifiedMap(repository), /duplicate commit SHA/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
