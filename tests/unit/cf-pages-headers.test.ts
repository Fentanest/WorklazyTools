import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { chunkFileToParts } from "../../scripts/lib/chunk-asset.mjs";
import {
  checkCfPagesLimits,
  parseAndValidateCfHeaders,
  resolveCfHeadersForUrl,
} from "../../scripts/check-cf-pages-limits.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const publicHeadersPath = path.join(repositoryRoot, "public", "_headers");

async function withTempDist(run, headers) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wlt-cf-pages-headers-"));
  const dist = path.join(root, "dist");
  try {
    await fs.mkdir(dist, { recursive: true });
    await fs.writeFile(path.join(dist, "index.html"), "<!doctype html><title>ok</title>");
    if (headers !== null) {
      await fs.writeFile(path.join(dist, "_headers"), headers ?? await fs.readFile(publicHeadersPath, "utf8"));
    }
    await run(dist);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("public _headers parses and matches Cloudflare Pages caching, CSP and preview host rules", async () => {
  const headersText = await fs.readFile(publicHeadersPath, "utf8");
  const rules = parseAndValidateCfHeaders(headersText);
  assert.equal(rules.length, 17);
  const header = (target, name) => resolveCfHeadersForUrl(target, rules).get(name.toLowerCase()) ?? "";

  assert.match(header("/vendor/rhwp-studio/0.9.2/wasm/rhwp_bg.wasm.a26dc0ea.part-00", "Cache-Control"), /public, max-age=31536000, immutable/);
  assert.match(header("/vendor/wordcraft/0.22.0/index.html", "Cache-Control"), /public, max-age=0, must-revalidate/);
  assert.equal(header("/vendor/wordcraft/0.22.0/index.html", "Cross-Origin-Resource-Policy"), "same-origin");
  assert.match(header("/data/foliotrace/v1/manifest.json", "Cache-Control"), /no-cache/);
  assert.match(header("/assets/hero/coral-960.webp", "Cache-Control"), /max-age=86400/);
  assert.match(header("/ko/tools/excel-merger/xls-preserve/coi-serviceworker.js", "Cache-Control"), /no-cache, must-revalidate/);
  assert.match(header("/vendor/photocraft/0.25.0/index.html", "Content-Security-Policy"), /connect-src 'self' blob: data:/);
  const expectedOfficeFastCsp = "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'";
  const expectedPptistCsp = "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'";
  const expectedCraftCsp = "connect-src 'self' blob: data:; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self' blob: data:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'";
  for (const target of ["/vendor/office-fast/1.0.0/docx/index.html", "/vendor/office-fast/1.0.0/sheet/index.html"]) {
    assert.equal(header(target, "Content-Security-Policy"), expectedOfficeFastCsp);
    assert.equal(header(target, "Cross-Origin-Embedder-Policy"), "require-corp");
    assert.equal(header(target, "Cross-Origin-Opener-Policy"), "same-origin");
    assert.equal(header(target, "Cross-Origin-Resource-Policy"), "same-origin");
    assert.match(header(target, "Cache-Control"), /public, max-age=0, must-revalidate/);
  }
  assert.equal(header("/vendor/pptist/2.0.0/index.html", "Content-Security-Policy"), expectedPptistCsp);
  assert.equal(header("/vendor/pptist/2.0.0/index.html", "Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(header("/vendor/pptist/2.0.0/index.html", "Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(header("/vendor/pptist/2.0.0/index.html", "Cross-Origin-Resource-Policy"), "same-origin");
  assert.match(header("/vendor/pptist/2.0.0/index.html", "Cache-Control"), /public, max-age=0, must-revalidate/);
  for (const target of ["/vendor/wordcraft/0.22.0/index.html", "/vendor/gridcraft/0.20.0/index.html", "/vendor/deckcraft/0.21.0/index.html"]) {
    assert.equal(header(target, "Content-Security-Policy"), expectedCraftCsp);
    assert.equal(header(target, "Cross-Origin-Embedder-Policy"), "require-corp");
    assert.equal(header(target, "Cross-Origin-Opener-Policy"), "same-origin");
    assert.equal(header(target, "Cross-Origin-Resource-Policy"), "same-origin");
    assert.match(header(target, "Cache-Control"), /public, max-age=0, must-revalidate/);
  }
  assert.equal(header("/vendor/libreoffice-converter/2.3.1/browser.worker.global.js", "Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(header("/vendor/libreoffice-converter/2.3.1/browser.worker.global.js", "Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(header("/vendor/libreoffice-converter/2.3.1/browser.worker.global.js", "Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(header("https://worklazytools.pages.dev/", "X-Robots-Tag"), "noindex");
  assert.equal(header("https://abc123.worklazytools.pages.dev/", "X-Robots-Tag"), "noindex");
});

test("parseAndValidateCfHeaders rejects violating _headers documents", async () => {
  const headersText = await fs.readFile(publicHeadersPath, "utf8");
  const parse = (text) => parseAndValidateCfHeaders(text);

  assert.throws(
    () => parse(`${headersText}\n${Array.from({ length: 91 }, (_, index) => `/extra-${index}\n  X-Test: yes`).join("\n")}\n`),
    /1 to 90 rules/,
  );
  assert.throws(() => parse(`${headersText}\n/long\n  X-Test: ${"a".repeat(2000)}\n`), /exceeds 2,000 characters/);
  assert.throws(() => parse(headersText.replace("/vendor/*.part-:part", "/vendor/*.part-*")), /at most one "\*"/);
  assert.throws(() => parse(headersText.replace("! Cache-Control", "!Cache-Control")), /must be written as "! Header-Name"/);
  assert.throws(() => parse(`${headersText}\n/empty\n`), /rule has no headers/);
  assert.throws(
    () => parse(headersText.replace("/*\n", "/*\n  Content-Security-Policy: default-src 'self'\n")),
    /global "\/\*" rule must not set Content-Security-Policy/,
  );
  assert.throws(
    () => parse(headersText.replace("/*\n", "/*\n  Cross-Origin-Embedder-Policy: require-corp\n")),
    /global "\/\*" rule must not set Cross-Origin-Embedder-Policy/,
  );
  assert.throws(
    () => parse(headersText.replace("/*\n", "/*\n  Cross-Origin-Opener-Policy: same-origin\n")),
    /global "\/\*" rule must not set Cross-Origin-Opener-Policy/,
  );
  assert.throws(
    () => parse(headersText.replace("X-Frame-Options: SAMEORIGIN", "X-Frame-Options: DENY")),
    /X-Frame-Options: SAMEORIGIN/,
  );
  assert.throws(
    () => parse(headersText.replace(
      "/vendor/*\n  Cross-Origin-Resource-Policy: same-origin",
      "/vendor/*\n  Cross-Origin-Resource-Policy: same-origin\n  Cache-Control: public, max-age=31536000, immutable",
    )),
    /"\/vendor\/\*" rule must not set immutable/,
  );
  assert.throws(
    () => parse(headersText.replace("Cache-Control: no-cache, no-store, must-revalidate", "Cache-Control: no-store, must-revalidate")),
    /"\/data\/\*" rule must set Cache-Control with no-cache/,
  );
  assert.throws(
    () => parse(headersText.replace(
      "https://:project.pages.dev/*\n  X-Robots-Tag: noindex",
      "https://:project.pages.dev/*\n  X-Robots-Tag: none",
    )),
    /"https:\/\/:project\.pages\.dev\/\*" rule must set X-Robots-Tag: noindex/,
  );
  assert.throws(
    () => parse(headersText.replace(
      "  Content-Security-Policy: connect-src 'self' blob: data:; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self' blob: data:; frame-src 'none'; form-action 'none'\n",
      "  X-Placeholder: yes\n",
    )),
    /"\/vendor\/photocraft\/\*" rule must set Content-Security-Policy/,
  );
  assert.throws(
    () => parse(headersText.replace(
      "/vendor/office-fast/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'\n  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Opener-Policy: same-origin\n",
      "/vendor/office-fast/*\n  X-Placeholder: yes\n",
    )),
    /"\/vendor\/office-fast\/\*" rule must set Content-Security-Policy/,
  );
  assert.throws(
    () => parse(headersText.replace(
      "/vendor/office-fast/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'\n  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Opener-Policy: same-origin\n",
      "",
    )),
    /must define a "\/vendor\/office-fast\/\*" rule/,
  );
  assert.throws(
    () => parse(headersText.replace(
      "/vendor/pptist/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'\n  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Opener-Policy: same-origin",
      "/vendor/pptist/*\n  X-Placeholder: yes",
    )),
    /"\/vendor\/pptist\/\*" rule must set Content-Security-Policy/,
  );
  assert.throws(
    () => parse(headersText.replace(
      "\n/vendor/pptist/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'\n  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Opener-Policy: same-origin",
      "",
    )),
    /must define a "\/vendor\/pptist\/\*" rule/,
  );
});

test("checkCfPagesLimits requires _headers and rejects _redirects and mismatched vendor parts", async () => {
  await withTempDist(async (dist) => {
    await assert.rejects(checkCfPagesLimits(dist), /_headers file is required/);
  }, null);

  await withTempDist(async (dist) => {
    await fs.writeFile(path.join(dist, "_redirects"), "/old /new 301\n");
    await assert.rejects(checkCfPagesLimits(dist), /_redirects/);
  });

  await withTempDist(async (dist) => {
    const wasmDirectory = path.join(dist, "vendor", "rhwp-studio", "0.9.2", "wasm");
    await fs.mkdir(wasmDirectory, { recursive: true });
    const sourcePath = path.join(wasmDirectory, "rhwp_bg.wasm");
    await fs.writeFile(sourcePath, Buffer.alloc(300, 7));
    await chunkFileToParts(sourcePath, { maxPartBytes: 200 });
    const officeDirectory = path.join(dist, "vendor", "wordcraft", "0.22.0");
    await fs.mkdir(officeDirectory, { recursive: true });
    await fs.writeFile(path.join(officeDirectory, "index.html"), "<!doctype html><title>wc</title>\n");
    const summary = await checkCfPagesLimits(dist);
    assert.equal(summary.headersRules, 17);
    assert.equal(summary.partsManifests, 1);
  });
});
