import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const projectRoot = path.resolve(import.meta.dirname, "..");
const manifestPath = path.join(projectRoot, "scripts", "pptist-manifest.json");
const sha256Pattern = /^[0-9a-f]{64}$/;
const forbiddenUrls = ["server.pptist.cn", "fonts.googleapis.com", "fonts.gstatic.com"];
const forbiddenRuntimeTokens = ["indexedDB", "Dexie", "localStorage", "loadGoogleFonts"];

export function isSafeRelativePath(relative) {
  if (typeof relative !== "string" || relative.length === 0) return false;
  if (relative.includes("\\") || relative.includes("\0")) return false;
  if (path.posix.isAbsolute(relative)) return false;
  const segments = relative.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return false;
  return path.posix.normalize(relative) === relative;
}

export function isForbiddenVendorArtifact(relative) {
  const base = path.posix.basename(relative);
  return base === "sw.js"
    || base === "registerSW.js"
    || base === "manifest.webmanifest"
    || /^workbox-.*\.js$/.test(base);
}

export function validatePptistManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("PPTist manifest must be an object");
  if (manifest.schema !== 1) throw new Error("PPTist manifest schema must be 1");
  if (manifest.version !== "2.0.0") throw new Error("PPTist manifest version must be 2.0.0");
  const upstream = manifest.upstream;
  if (!upstream || typeof upstream !== "object") throw new Error("PPTist manifest upstream is missing");
  if (upstream.repository !== "pipipi-pikachu/PPTist") throw new Error("PPTist upstream repository is invalid");
  if (upstream.commit !== "34bc6cc4e485e10c986a09e1594daa784e25cd41") throw new Error("PPTist upstream commit is invalid");
  if (upstream.packageVersion !== "2.0.0") throw new Error("PPTist upstream packageVersion is invalid");
  if (upstream.license !== "AGPL-3.0") throw new Error("PPTist upstream license is invalid");
  if (upstream.url !== "https://github.com/pipipi-pikachu/PPTist/archive/34bc6cc4e485e10c986a09e1594daa784e25cd41.zip") throw new Error("PPTist archive URL is invalid");
  if (upstream.cachePath !== ".cache/pptist/2.0.0/pptist-34bc6cc4e485e10c986a09e1594daa784e25cd41.zip") throw new Error("PPTist archive cache path is invalid");
  if (upstream.prefix !== "PPTist-34bc6cc4e485e10c986a09e1594daa784e25cd41/") throw new Error("PPTist archive prefix is invalid");
  if (!isSafeRelativePath(upstream.cachePath)) throw new Error("PPTist archive cache path is unsafe");
  if (!Number.isSafeInteger(upstream.bytes) || upstream.bytes <= 0) throw new Error("PPTist archive size is invalid");
  if (!sha256Pattern.test(upstream.sha256 ?? "")) throw new Error("PPTist archive sha256 is invalid");
  if (!isSafeRelativePath(manifest.outputDir)) throw new Error("PPTist output directory is invalid");
  if (manifest.outputDir !== `public/vendor/pptist/${manifest.version}`) throw new Error("PPTist output directory does not match version");
  if (!isSafeRelativePath(manifest.overlayDir)) throw new Error("PPTist overlay directory is unsafe");
  if (!Number.isSafeInteger(manifest.maxFileBytes) || manifest.maxFileBytes !== 20 * 1024 * 1024) throw new Error("PPTist maxFileBytes must be 20 MiB");
  if (!manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) throw new Error("PPTist manifest files are missing");
  const files = Object.entries(manifest.files);
  if (!files.length) throw new Error("PPTist manifest has no files");
  if (!files.some(([relative]) => relative === "index.html")) throw new Error("PPTist manifest is missing index.html");
  for (const [relative, entry] of files) {
    if (!isSafeRelativePath(relative)) throw new Error(`PPTist manifest path is unsafe: ${relative}`);
    if (isForbiddenVendorArtifact(relative)) throw new Error(`PPTist manifest contains a forbidden service worker/manifest file: ${relative}`);
    if (!entry || typeof entry !== "object") throw new Error(`PPTist manifest entry is missing: ${relative}`);
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) throw new Error(`PPTist manifest size is invalid: ${relative}`);
    if (entry.bytes > manifest.maxFileBytes) throw new Error(`PPTist manifest file exceeds 20 MiB: ${relative}`);
    if (!sha256Pattern.test(entry.sha256 ?? "")) throw new Error(`PPTist manifest sha256 is invalid: ${relative}`);
  }
}

async function collectTree(root) {
  const files = [];
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`PPTist vendor contains a symbolic link: ${path.relative(root, absolute)}`);
      if (entry.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) throw new Error(`PPTist vendor contains an unsupported entry: ${path.relative(root, absolute)}`);
      files.push(path.relative(root, absolute).split(path.sep).join("/"));
    }
  };
  await visit(root);
  return files;
}

function isTextAsset(relative) {
  return /\.(?:js|css|html|json|map|svg|txt)$/.test(relative);
}

export async function validatePptistDirectory(root, manifest) {
  const stats = await fs.lstat(root).catch((error) => {
    if (error.code === "ENOENT") throw new Error(`PPTist vendor directory is missing: ${path.relative(projectRoot, root)}`);
    throw error;
  });
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`PPTist vendor root is not a directory: ${root}`);
  const expected = Object.keys(manifest.files).sort((left, right) => left.localeCompare(right));
  const actual = (await collectTree(root)).sort((left, right) => left.localeCompare(right));
  const forbidden = actual.filter(isForbiddenVendorArtifact);
  if (forbidden.length) throw new Error(`PPTist vendor contains service worker/manifest files: ${forbidden.join(", ")}`);
  const missing = expected.filter((relative) => !actual.includes(relative));
  const unexpected = actual.filter((relative) => !expected.includes(relative));
  if (missing.length || unexpected.length) {
    throw new Error(`PPTist vendor file set differs from manifest: missing=[${missing.join(", ")}], unexpected=[${unexpected.join(", ")}]`);
  }

  let totalBytes = 0;
  let maxFileBytes = 0;
  let licenseBadgeFound = false;
  for (const relative of expected) {
    if (!isSafeRelativePath(relative)) throw new Error(`PPTist vendor path is unsafe: ${relative}`);
    const entry = manifest.files[relative];
    const bytes = await fs.readFile(path.join(root, relative));
    if (bytes.byteLength !== entry.bytes) throw new Error(`PPTist vendor file size mismatch: ${relative}`);
    const actualSha = createHash("sha256").update(bytes).digest("hex");
    if (actualSha !== entry.sha256) throw new Error(`PPTist vendor file hash mismatch: ${relative}`);
    if (bytes.byteLength > manifest.maxFileBytes) throw new Error(`PPTist vendor file exceeds 20 MiB: ${relative}`);
    if (relative === "index.html") {
      const html = bytes.toString("utf8");
      if (!/src="\.\/assets\//.test(html)) throw new Error("PPTist index does not reference relative assets");
      if (/(?:src|href)="\/assets\//.test(html)) throw new Error("PPTist index contains absolute asset paths");
      if (!html.includes("http-equiv=\"Content-Security-Policy\"")) throw new Error("PPTist index is missing CSP");
    }
    if (isTextAsset(relative)) {
      const text = bytes.toString("utf8");
      for (const url of forbiddenUrls) {
        if (text.includes(url)) throw new Error(`PPTist vendor contains forbidden URL ${url}: ${relative}`);
      }
      for (const token of forbiddenRuntimeTokens) {
        if (text.includes(token)) throw new Error(`PPTist vendor contains forbidden runtime token ${token}: ${relative}`);
      }
      if (text.includes("PPTist v2.0.0 (AGPL-3.0)") && text.includes("scripts/pptist-overlay/")) licenseBadgeFound = true;
    }
    totalBytes += bytes.byteLength;
    maxFileBytes = Math.max(maxFileBytes, bytes.byteLength);
  }
  if (!licenseBadgeFound) throw new Error("PPTist vendor is missing the AGPL-3.0 license badge text");
  return { fileCount: expected.length, totalBytes, maxFileBytes };
}

async function verifyArchive(manifest) {
  const archivePath = path.join(projectRoot, manifest.upstream.cachePath);
  const bytes = await fs.readFile(archivePath).catch((error) => {
    if (error.code === "ENOENT") throw new Error(`Pinned PPTist archive cache is missing: ${manifest.upstream.cachePath}`);
    throw error;
  });
  if (bytes.byteLength !== manifest.upstream.bytes) throw new Error("Pinned PPTist archive size mismatch");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== manifest.upstream.sha256) throw new Error("Pinned PPTist archive hash mismatch");
}

async function main() {
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  validatePptistManifest(manifest);
  const outputDir = path.join(projectRoot, manifest.outputDir);
  const result = await validatePptistDirectory(outputDir, manifest);
  await verifyArchive(manifest);
  console.log(`PPTist ${manifest.version} vendor validation passed (${result.fileCount} files/${result.totalBytes} bytes, max ${result.maxFileBytes} bytes, <=20 MiB, forbidden URLs=0, IndexedDB/localStorage=0).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
