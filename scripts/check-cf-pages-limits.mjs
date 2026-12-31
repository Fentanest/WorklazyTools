import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CF_PAGES_MAX_FILE_BYTES,
  verifyChunkedAssetManifest,
} from "./lib/chunk-asset.mjs";

const MAX_FILE_COUNT = 18_000;
const MAX_TOTAL_BYTES = 974 * 1024 * 1024;
const FORBIDDEN_ROOT_FILES = ["_worker.js", "_worker.bundle", "_routes.json", "_redirects"];
const MAX_HEADERS_LINE_LENGTH = 2_000;
const MAX_HEADERS_RULES = 90;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HASHED_VENDOR_PART_SAMPLE = "/vendor/rhwp-studio/0.9.2/wasm/rhwp_bg.wasm.a26dc0ea.part-00";
const NON_HASHED_VENDOR_SAMPLES = [
  "/vendor/wordcraft/0.22.0/index.html",
  "/vendor/ffmpeg-audio/single/ffmpeg-core.js",
  "/vendor/rhwp-studio/0.9.2/wasm/rhwp_bg.wasm.parts.json",
];

function toMiB(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(3));
}

async function pathExists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function escapeRegExpLiteral(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compilePatternSegment(segment, placeholderClass) {
  let compile = "";
  let literal = "";
  const flush = () => {
    if (!literal) return;
    compile += escapeRegExpLiteral(literal);
    literal = "";
  };
  for (let index = 0; index < segment.length; index += 1) {
    const character = segment[index];
    if (character === "*") {
      flush();
      compile += ".*";
      continue;
    }
    if (character === ":") {
      const placeholder = /^[A-Za-z0-9_]+/.exec(segment.slice(index + 1));
      if (placeholder) {
        flush();
        compile += placeholderClass;
        index += placeholder[0].length;
        continue;
      }
    }
    literal += character;
  }
  flush();
  return compile;
}

function compileCfHeaderPattern(pattern) {
  const schemeIndex = pattern.indexOf("://");
  if (schemeIndex >= 0) {
    const scheme = pattern.slice(0, schemeIndex);
    const remainder = pattern.slice(schemeIndex + 3);
    const slashIndex = remainder.indexOf("/");
    const host = slashIndex >= 0 ? remainder.slice(0, slashIndex) : remainder;
    const pathname = slashIndex >= 0 ? remainder.slice(slashIndex) : "";
    return new RegExp(
      `^${escapeRegExpLiteral(scheme)}://${compilePatternSegment(host, "[^/.]+")}${compilePatternSegment(pathname, "[^/]+")}$`,
    );
  }
  return new RegExp(`^${compilePatternSegment(pattern, "[^/]+")}$`);
}

function parseHeaderTarget(target) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
    const url = new URL(target);
    return { full: `${url.protocol}//${url.host}${url.pathname}`, pathname: url.pathname };
  }
  return { full: null, pathname: target.split(/[?#]/, 1)[0] };
}

export function matchesCfHeaderRule(pattern, target) {
  const parsed = parseHeaderTarget(target);
  if (pattern.includes("://")) {
    if (!parsed.full) return false;
    return compileCfHeaderPattern(pattern).test(parsed.full);
  }
  return compileCfHeaderPattern(pattern).test(parsed.pathname);
}

export function resolveCfHeadersForUrl(target, rules) {
  const resolved = new Map();
  for (const rule of rules) {
    if (!matchesCfHeaderRule(rule.pattern, target)) continue;
    for (const entry of rule.entries) {
      const key = entry.name.toLowerCase();
      if (entry.action === "remove") resolved.delete(key);
      else resolved.set(key, entry.value);
    }
  }
  return resolved;
}

function findHashedVendorPartRule(rules) {
  return rules.find((rule) => rule.pattern.startsWith("/")
    && matchesCfHeaderRule(rule.pattern, HASHED_VENDOR_PART_SAMPLE)
    && (rule.headers.get("cache-control") ?? "").toLowerCase().includes("immutable"));
}

export function parseAndValidateCfHeaders(headersText) {
  if (typeof headersText !== "string") {
    throw new Error("_headers content must be a string");
  }
  const lines = headersText.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].length > MAX_HEADERS_LINE_LENGTH) {
      throw new Error(`_headers line ${index + 1} exceeds ${MAX_HEADERS_LINE_LENGTH.toLocaleString("en-US")} characters (${lines[index].length})`);
    }
  }

  const rules = [];
  let current = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!/^[ \t]/.test(line)) {
      if (current && current.entries.length === 0) {
        throw new Error(`_headers rule has no headers: ${current.pattern}`);
      }
      const splatCount = [...trimmed].filter((character) => character === "*").length;
      if (splatCount > 1) {
        throw new Error(`_headers rule pattern must contain at most one "*": ${trimmed}`);
      }
      current = { pattern: trimmed, entries: [], headers: new Map() };
      rules.push(current);
      continue;
    }
    if (!current) {
      throw new Error(`_headers header line appears before a rule pattern: ${trimmed}`);
    }
    if (trimmed.startsWith("!")) {
      if (!/^![ \t]+\S+$/.test(trimmed)) {
        throw new Error(`_headers header removal must be written as "! Header-Name": ${trimmed}`);
      }
      const name = trimmed.replace(/^![ \t]+/, "").trim();
      if (!HEADER_NAME_PATTERN.test(name)) {
        throw new Error(`_headers header removal has an invalid header name: ${trimmed}`);
      }
      current.entries.push({ action: "remove", name });
      current.headers.delete(name.toLowerCase());
      continue;
    }
    const colon = trimmed.indexOf(":");
    if (colon <= 0) {
      throw new Error(`_headers header line must be written as "Name: value": ${trimmed}`);
    }
    const name = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1).trim();
    if (!HEADER_NAME_PATTERN.test(name)) {
      throw new Error(`_headers header line has an invalid header name: ${trimmed}`);
    }
    current.entries.push({ action: "set", name, value });
    current.headers.set(name.toLowerCase(), value);
  }
  if (current && current.entries.length === 0) {
    throw new Error(`_headers rule has no headers: ${current.pattern}`);
  }

  if (rules.length < 1 || rules.length > MAX_HEADERS_RULES) {
    throw new Error(`_headers must contain 1 to ${MAX_HEADERS_RULES} rules (found ${rules.length})`);
  }

  const globalRule = rules.find((rule) => rule.pattern === "/*");
  if (!globalRule) {
    throw new Error('_headers must define a global "/*" rule');
  }
  for (const [header, label] of [
    ["content-security-policy", "Content-Security-Policy"],
    ["cross-origin-embedder-policy", "Cross-Origin-Embedder-Policy"],
    ["cross-origin-opener-policy", "Cross-Origin-Opener-Policy"],
  ]) {
    if (globalRule.headers.has(header)) {
      throw new Error(`_headers global "/*" rule must not set ${label}`);
    }
  }
  const frameOptions = globalRule.headers.get("x-frame-options");
  if (!frameOptions || frameOptions.trim().toUpperCase() !== "SAMEORIGIN") {
    throw new Error(`_headers global "/*" rule must set X-Frame-Options: SAMEORIGIN (found ${frameOptions ?? "none"})`);
  }

  const dataRule = rules.find((rule) => rule.pattern === "/data/*");
  if (!dataRule) {
    throw new Error('_headers must define a "/data/*" rule');
  }
  if (!(dataRule.headers.get("cache-control") ?? "").toLowerCase().includes("no-cache")) {
    throw new Error('_headers "/data/*" rule must set Cache-Control with no-cache');
  }

  const vendorRule = rules.find((rule) => rule.pattern === "/vendor/*");
  if (!vendorRule) {
    throw new Error('_headers must define a "/vendor/*" rule');
  }
  if ((vendorRule.headers.get("cache-control") ?? "").toLowerCase().includes("immutable")) {
    throw new Error('_headers "/vendor/*" rule must not set immutable Cache-Control');
  }

  const hashedRule = findHashedVendorPartRule(rules);
  if (!hashedRule) {
    throw new Error('_headers must define a hashed vendor part rule such as "/vendor/*.part-:part" with immutable Cache-Control');
  }
  for (const sample of NON_HASHED_VENDOR_SAMPLES) {
    if (matchesCfHeaderRule(hashedRule.pattern, sample)) {
      throw new Error(`_headers hashed vendor part rule must not match non-hash file: ${sample}`);
    }
  }

  const pagesDevRule = rules.find((rule) => rule.pattern === "https://:project.pages.dev/*");
  if (!pagesDevRule) {
    throw new Error('_headers must define a "https://:project.pages.dev/*" rule');
  }
  if (!(pagesDevRule.headers.get("x-robots-tag") ?? "").toLowerCase().includes("noindex")) {
    throw new Error('_headers "https://:project.pages.dev/*" rule must set X-Robots-Tag: noindex');
  }

  for (const vendorCspPattern of [
    "/vendor/photocraft/*",
    "/vendor/office-fast/*",
    "/vendor/pptist/*",
    "/vendor/wordcraft/*",
    "/vendor/gridcraft/*",
    "/vendor/deckcraft/*",
  ]) {
    const vendorCspRule = rules.find((rule) => rule.pattern === vendorCspPattern);
    if (!vendorCspRule) {
      throw new Error(`_headers must define a "${vendorCspPattern}" rule`);
    }
    if (!(vendorCspRule.headers.get("content-security-policy") ?? "").trim()) {
      throw new Error(`_headers "${vendorCspPattern}" rule must set Content-Security-Policy`);
    }
    if (["/vendor/wordcraft/*", "/vendor/gridcraft/*", "/vendor/deckcraft/*"].includes(vendorCspPattern)) {
      if ((vendorCspRule.headers.get("cross-origin-embedder-policy") ?? "").trim() !== "require-corp") {
        throw new Error(`_headers "${vendorCspPattern}" rule must set Cross-Origin-Embedder-Policy: require-corp`);
      }
      if ((vendorCspRule.headers.get("cross-origin-opener-policy") ?? "").trim() !== "same-origin") {
        throw new Error(`_headers "${vendorCspPattern}" rule must set Cross-Origin-Opener-Policy: same-origin`);
      }
    }
  }

  return rules;
}

async function assertNoWorkerArtifacts(root) {
  const repoRoot = path.dirname(root);
  const functionsDir = path.join(repoRoot, "functions");
  if (await pathExists(functionsDir)) {
    throw new Error(`Cloudflare Pages Functions directory must not exist: ${functionsDir}`);
  }
  for (const name of FORBIDDEN_ROOT_FILES) {
    const target = path.join(root, name);
    if (await pathExists(target)) {
      throw new Error(`Cloudflare Pages forbidden root file must not exist: ${target}`);
    }
  }
}

async function assertCfHeaders(root, files) {
  const headersPath = path.join(root, "_headers");
  if (!(await pathExists(headersPath))) {
    throw new Error(`Cloudflare Pages _headers file is required: ${headersPath}`);
  }
  const rules = parseAndValidateCfHeaders(await fs.readFile(headersPath, "utf8"));
  const hashedRule = findHashedVendorPartRule(rules);
  for (const file of files) {
    const relative = file.relativePath.split(path.sep).join("/");
    if (!relative.startsWith("vendor/")) continue;
    const urlPath = `/${relative}`;
    if (/\.part-[^/]+$/.test(relative)) {
      if (!hashedRule || !matchesCfHeaderRule(hashedRule.pattern, urlPath)) {
        throw new Error(`Cloudflare Pages hashed vendor part is not covered by a hashed _headers rule: ${relative}`);
      }
      const cacheControl = resolveCfHeadersForUrl(urlPath, rules).get("cache-control") ?? "";
      if (!cacheControl.toLowerCase().includes("immutable")) {
        throw new Error(`Cloudflare Pages hashed vendor part must be immutable: ${relative}`);
      }
    } else if (hashedRule && matchesCfHeaderRule(hashedRule.pattern, urlPath)) {
      throw new Error(`Cloudflare Pages hashed vendor part rule must not match non-hash file: ${relative}`);
    } else if ((resolveCfHeadersForUrl(urlPath, rules).get("cache-control") ?? "").toLowerCase().includes("immutable")) {
      throw new Error(`Cloudflare Pages non-hash vendor file must not be immutable: ${relative}`);
    }
  }
  return rules;
}

export async function checkCfPagesLimits(distDir = "dist", options = {}) {
  void options;
  const root = path.resolve(distDir);
  const rootStat = await fs.lstat(root).catch((error) => {
    throw new Error(`Cannot inspect dist directory ${root}: ${error.message}`);
  });
  if (rootStat.isSymbolicLink()) throw new Error(`Upload root must not be a symbolic link: ${root}`);
  if (!rootStat.isDirectory()) throw new Error(`Upload root is not a directory: ${root}`);

  await assertNoWorkerArtifacts(root);

  const files = [];
  let maxFile = null;
  let maxFileBytes = -1;

  async function walk(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      const relativePath = path.relative(root, fullPath);
      if (entry.isSymbolicLink()) {
        throw new Error(`Symbolic link is not allowed in upload tree: ${relativePath}`);
      }
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        throw new Error(`Unsupported filesystem entry in upload tree: ${relativePath}`);
      }
      const stat = await fs.lstat(fullPath);
      if (stat.size > CF_PAGES_MAX_FILE_BYTES) {
        throw new Error(
          `File exceeds Cloudflare Pages 24 MiB limit: ${relativePath} (${stat.size} bytes > ${CF_PAGES_MAX_FILE_BYTES} bytes)`,
        );
      }
      if (stat.size > maxFileBytes) {
        maxFileBytes = stat.size;
        maxFile = relativePath;
      }
      files.push({ fullPath, relativePath, size: stat.size });
    }
  }

  await walk(root);

  if (files.length < 1) throw new Error(`Upload tree is empty: ${root}`);
  if (files.length > MAX_FILE_COUNT) {
    throw new Error(`Upload tree has ${files.length} files, exceeding the limit of ${MAX_FILE_COUNT}`);
  }

  const headerRules = await assertCfHeaders(root, files);

  let totalBytes = 0;
  let partsManifests = 0;
  for (const file of files) {
    totalBytes += file.size;
    if (file.relativePath.endsWith(".parts.json")) {
      await verifyChunkedAssetManifest(file.fullPath, {
        maxPartBytes: CF_PAGES_MAX_FILE_BYTES,
        requireOriginalAbsent: true,
        verifyUncompressedSha256: true,
      });
      partsManifests += 1;
    }
  }

  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new Error(
      `Upload tree total size ${totalBytes} bytes (${toMiB(totalBytes)} MiB) exceeds limit ${MAX_TOTAL_BYTES} bytes (${toMiB(MAX_TOTAL_BYTES)} MiB)`,
    );
  }

  return {
    files: files.length,
    totalBytes,
    totalMiB: toMiB(totalBytes),
    maxFile,
    maxFileBytes,
    maxFileMiB: toMiB(maxFileBytes),
    partsManifests,
    headersRules: headerRules.length,
    limitBytes: MAX_TOTAL_BYTES,
    maxFileLimitBytes: CF_PAGES_MAX_FILE_BYTES,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const summary = await checkCfPagesLimits(process.argv[2] || "dist");
    console.log(JSON.stringify(summary));
  } catch (error) {
    console.error(`Cloudflare Pages limit check failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
