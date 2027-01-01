import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { DEFAULT_MAX_PART_BYTES, verifyChunkedAssetManifest } from "./lib/chunk-asset.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const manifestPath = path.join(projectRoot, "scripts", "craft-office-manifest.json");
const sha256Pattern = /^[0-9a-f]{64}$/;
const requiredApps = ["wordcraft", "gridcraft", "deckcraft"];

export function isSafeRelativePath(relative) {
  if (typeof relative !== "string" || relative.length === 0) return false;
  if (relative.includes("\\") || relative.includes("\0")) return false;
  if (path.posix.isAbsolute(relative)) return false;
  const segments = relative.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return false;
  return path.posix.normalize(relative) === relative;
}

function isSafeFileName(name) {
  if (typeof name !== "string" || name.length === 0 || name === "." || name === "..") return false;
  return !name.includes("/") && !name.includes("\\") && !name.includes("\0");
}

export function isForbiddenVendorArtifact(relative) {
  const base = path.posix.basename(relative);
  return base === "sw.js"
    || base === "registerSW.js"
    || base === "manifest.webmanifest"
    || /^workbox-.*\.js$/.test(base);
}

export function validateCraftOfficeManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("Craft office manifest must be an object");
  if (manifest.schema !== 1) throw new Error("Craft office manifest schema must be 1");
  const apps = manifest.apps;
  if (!apps || typeof apps !== "object" || Array.isArray(apps)) throw new Error("Craft office manifest apps are missing");
  const appKeys = Object.keys(apps).sort((left, right) => left.localeCompare(right));
  const expectedKeys = [...requiredApps].sort((left, right) => left.localeCompare(right));
  if (appKeys.join(",") !== expectedKeys.join(",")) {
    throw new Error(`Craft office manifest apps must be exactly [${expectedKeys.join(", ")}]`);
  }
  for (const appKey of requiredApps) {
    const app = apps[appKey];
    if (!app || typeof app !== "object" || Array.isArray(app)) throw new Error(`Craft office app entry is missing: ${appKey}`);
    if (typeof app.version !== "string" || !/^\d+\.\d+\.\d+$/.test(app.version)) throw new Error(`Craft office version is invalid: ${appKey}`);
    if (typeof app.displayName !== "string" || app.displayName.length === 0) throw new Error(`Craft office displayName is invalid: ${appKey}`);
    const archive = app.archive;
    if (!archive || typeof archive !== "object" || Array.isArray(archive)) throw new Error(`Craft office archive is missing: ${appKey}`);
    for (const key of ["fileName", "url", "cachePath", "prefix"]) {
      if (typeof archive[key] !== "string" || archive[key].length === 0) throw new Error(`Craft office archive.${key} is invalid: ${appKey}`);
    }
    if (!isSafeFileName(archive.fileName)) throw new Error(`Craft office archive.fileName is unsafe: ${appKey}`);
    if (!archive.url.startsWith("https://")) throw new Error(`Craft office archive.url must be https: ${appKey}`);
    if (!isSafeRelativePath(archive.cachePath)) throw new Error(`Craft office archive cache path is unsafe: ${appKey}`);
    if (!archive.prefix.endsWith("/")) throw new Error(`Craft office archive.prefix must end with a slash: ${appKey}`);
    if (archive.localPartsManifest !== undefined) {
      if (typeof archive.localPartsManifest !== "string" || archive.localPartsManifest.length === 0) {
        throw new Error(`Craft office archive.localPartsManifest is invalid: ${appKey}`);
      }
      if (!isSafeRelativePath(archive.localPartsManifest)) {
        throw new Error(`Craft office archive.localPartsManifest path is unsafe: ${appKey}`);
      }
      if (!archive.localPartsManifest.endsWith(".parts.json")) {
        throw new Error(`Craft office archive.localPartsManifest must end with .parts.json: ${appKey}`);
      }
    }
    if (!Number.isSafeInteger(archive.bytes) || archive.bytes <= 0) throw new Error(`Craft office archive size is invalid: ${appKey}`);
    if (!sha256Pattern.test(archive.sha256 ?? "")) throw new Error(`Craft office archive sha256 is invalid: ${appKey}`);
    if (app.outputDir !== `public/vendor/${appKey}/${app.version}`) throw new Error(`Craft office output directory is invalid: ${appKey}`);
    const chunkedWasm = app.chunkedWasm;
    if (!chunkedWasm || typeof chunkedWasm !== "object" || Array.isArray(chunkedWasm)) throw new Error(`Craft office chunkedWasm is missing: ${appKey}`);
    if (!isSafeFileName(chunkedWasm.originalName)) throw new Error(`Craft office chunkedWasm.originalName is invalid: ${appKey}`);
    if (!Number.isSafeInteger(chunkedWasm.bytes) || chunkedWasm.bytes <= 0) throw new Error(`Craft office chunkedWasm bytes are invalid: ${appKey}`);
    if (!sha256Pattern.test(chunkedWasm.sha256 ?? "")) throw new Error(`Craft office chunkedWasm sha256 is invalid: ${appKey}`);
    if (!Number.isSafeInteger(chunkedWasm.partCount) || chunkedWasm.partCount <= 0) throw new Error(`Craft office chunkedWasm partCount is invalid: ${appKey}`);
    if (!app.files || typeof app.files !== "object" || Array.isArray(app.files)) throw new Error(`Craft office manifest files are missing: ${appKey}`);
    const entries = Object.entries(app.files);
    if (!entries.length) throw new Error(`Craft office manifest has no files: ${appKey}`);
    if (!app.files["index.html"] || app.files["index.html"].source !== "patched") {
      throw new Error(`Craft office manifest must pin a patched index.html: ${appKey}`);
    }
    if (app.files[chunkedWasm.originalName]) {
      throw new Error(`Craft office manifest must not include the original wasm file: ${appKey}`);
    }
    const partsJsonName = `${chunkedWasm.originalName}.parts.json`;
    if (!app.files[partsJsonName] || app.files[partsJsonName].source !== "chunked") {
      throw new Error(`Craft office manifest must pin the chunked wasm manifest: ${appKey}`);
    }
    let chunkedEntries = 0;
    for (const [relative, entry] of entries) {
      if (!isSafeRelativePath(relative)) throw new Error(`Craft office manifest path is unsafe: ${relative}`);
      if (isForbiddenVendorArtifact(relative)) throw new Error(`Craft office manifest contains a forbidden service worker/manifest file: ${relative}`);
      if (relative.endsWith(".wasm")) throw new Error(`Craft office manifest must not pin an un-chunked wasm file: ${relative}`);
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`Craft office manifest entry is missing: ${relative}`);
      if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) throw new Error(`Craft office manifest size is invalid: ${relative}`);
      if (!sha256Pattern.test(entry.sha256 ?? "")) throw new Error(`Craft office manifest sha256 is invalid: ${relative}`);
      if (!["archive", "patched", "chunked"].includes(entry.source)) throw new Error(`Craft office manifest source is invalid: ${relative}`);
      if (relative === "index.html" && entry.source !== "patched") throw new Error(`Craft office manifest index.html source must be patched: ${appKey}`);
      if (entry.source === "chunked") {
        chunkedEntries += 1;
        const base = path.posix.basename(relative);
        if (relative !== partsJsonName) {
          const escaped = chunkedWasm.originalName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          if (!new RegExp(`^${escaped}\\.[0-9a-f]{8}\\.part-\\d+$`).test(base) || relative !== base) {
            throw new Error(`Craft office manifest chunked entry is invalid: ${relative}`);
          }
        }
      }
    }
    if (chunkedEntries !== chunkedWasm.partCount + 1) {
      throw new Error(`Craft office manifest chunked entry count does not match partCount: ${appKey}`);
    }
  }
}

async function collectTree(root) {
  const files = [];
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Craft office vendor contains a symbolic link: ${path.relative(root, absolute)}`);
      if (entry.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) throw new Error(`Craft office vendor contains an unsupported entry: ${path.relative(root, absolute)}`);
      files.push(path.relative(root, absolute).split(path.sep).join("/"));
    }
  };
  await visit(root);
  return files;
}

async function pathExists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function validateCraftLocalArchive(appKey, app, rootDir = projectRoot) {
  if (!app.archive?.localPartsManifest) return null;
  const partsJsonPath = path.join(rootDir, app.archive.localPartsManifest);
  const verified = await verifyChunkedAssetManifest(partsJsonPath, {
    maxPartBytes: DEFAULT_MAX_PART_BYTES,
    expectedBytes: app.archive.bytes,
    expectedSha256: app.archive.sha256,
    requireOriginalAbsent: true,
  });
  if (verified.manifest.originalName !== app.archive.fileName) {
    throw new Error(`Craft office local archive originalName mismatch (${appKey})`);
  }
  return verified;
}

export async function validateCraftAppDirectory(root, appKey, app, options = {}) {
  if (app.archive?.localPartsManifest) {
    await validateCraftLocalArchive(appKey, app, options.projectRoot ?? projectRoot);
  }
  const stats = await fs.lstat(root).catch((error) => {
    if (error.code === "ENOENT") throw new Error(`Craft office vendor directory is missing: ${path.relative(projectRoot, root)}`);
    throw error;
  });
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`Craft office vendor root is not a directory: ${root}`);
  const expected = Object.keys(app.files).sort((left, right) => left.localeCompare(right));
  const actual = (await collectTree(root)).sort((left, right) => left.localeCompare(right));
  const forbidden = actual.filter(isForbiddenVendorArtifact);
  if (forbidden.length) throw new Error(`Craft office vendor contains service worker/manifest files: ${forbidden.join(", ")}`);
  const unChunkedWasm = actual.filter((relative) => relative.endsWith(".wasm"));
  if (unChunkedWasm.length) throw new Error(`Craft office vendor contains un-chunked wasm files: ${unChunkedWasm.join(", ")}`);
  const missing = expected.filter((relative) => !actual.includes(relative));
  const unexpected = actual.filter((relative) => !expected.includes(relative));
  if (missing.length || unexpected.length) {
    throw new Error(`Craft office vendor file set differs from manifest (${appKey}): missing=[${missing.join(", ")}], unexpected=[${unexpected.join(", ")}]`);
  }
  let totalBytes = 0;
  let maxFileBytes = 0;
  for (const relative of expected) {
    if (!isSafeRelativePath(relative)) throw new Error(`Craft office vendor path is unsafe: ${relative}`);
    const entry = app.files[relative];
    const bytes = await fs.readFile(path.join(root, relative));
    if (bytes.byteLength !== entry.bytes) throw new Error(`Craft office vendor file size mismatch (${appKey}): ${relative}`);
    const actualSha = createHash("sha256").update(bytes).digest("hex");
    if (actualSha !== entry.sha256) throw new Error(`Craft office vendor file hash mismatch (${appKey}): ${relative}`);
    if (bytes.byteLength > DEFAULT_MAX_PART_BYTES) {
      throw new Error(`Craft office vendor file exceeds ${DEFAULT_MAX_PART_BYTES} bytes (${appKey}): ${relative} (${bytes.byteLength} bytes)`);
    }
    totalBytes += bytes.byteLength;
    if (bytes.byteLength > maxFileBytes) maxFileBytes = bytes.byteLength;
  }
  const partsJsonPath = path.join(root, `${app.chunkedWasm.originalName}.parts.json`);
  const verified = await verifyChunkedAssetManifest(partsJsonPath, {
    maxPartBytes: DEFAULT_MAX_PART_BYTES,
    expectedBytes: app.chunkedWasm.bytes,
    expectedSha256: app.chunkedWasm.sha256,
    requireOriginalAbsent: true,
  });
  if (verified.manifest.originalName !== app.chunkedWasm.originalName) {
    throw new Error(`Craft office chunked wasm originalName mismatch (${appKey})`);
  }
  if (verified.manifest.mimeType !== "application/wasm") {
    throw new Error(`Craft office chunked wasm mimeType mismatch (${appKey})`);
  }
  if (verified.manifest.parts.length !== app.chunkedWasm.partCount) {
    throw new Error(`Craft office chunked wasm part count mismatch (${appKey}): expected ${app.chunkedWasm.partCount}, actual ${verified.manifest.parts.length}`);
  }
  return { fileCount: expected.length, totalBytes, maxFileBytes, chunkCount: verified.manifest.parts.length };
}

function formatMiB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2);
}

async function main() {
  const requireDist = process.argv.includes("--require-dist");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  validateCraftOfficeManifest(manifest);
  for (const appKey of requiredApps) {
    const app = manifest.apps[appKey];
    await validateCraftLocalArchive(appKey, app);
    const publicDir = path.join(projectRoot, app.outputDir);
    const result = await validateCraftAppDirectory(publicDir, appKey, app);
    let distLine = "";
    const distDir = path.join(projectRoot, "dist", "vendor", appKey, app.version);
    const distExists = await pathExists(distDir);
    if (distExists) {
      const distResult = await validateCraftAppDirectory(distDir, appKey, app);
      distLine = `, dist=${distResult.fileCount} files/${distResult.totalBytes} bytes`;
    } else if (requireDist) {
      throw new Error(`Craft office dist vendor directory is missing: ${path.relative(projectRoot, distDir)}`);
    }
    console.log(
      `${app.displayName} ${app.version}: files=${result.fileCount}, chunks=${result.chunkCount}, total=${formatMiB(result.totalBytes)} MiB, maxFile=${formatMiB(result.maxFileBytes)} MiB, originalWasm=0${distLine}`,
    );
  }
  console.log(`Craft office vendor validation passed (${requiredApps.length} apps; service-worker/manifest files=0; un-chunked wasm=0).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
