import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const projectRoot = path.resolve(import.meta.dirname, "..");
const manifestPath = path.join(projectRoot, "scripts", "photocraft-manifest.json");
const sha256Pattern = /^[0-9a-f]{64}$/;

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

export function validatePhotocraftManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("PhotoCraft manifest must be an object");
  if (manifest.schema !== 1) throw new Error("PhotoCraft manifest schema must be 1");
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error("PhotoCraft manifest version is invalid");
  const archive = manifest.archive;
  if (!archive || typeof archive !== "object") throw new Error("PhotoCraft manifest archive is missing");
  for (const key of ["fileName", "url", "cachePath", "prefix"]) {
    if (typeof archive[key] !== "string" || archive[key].length === 0) throw new Error(`PhotoCraft archive.${key} is invalid`);
  }
  if (!Number.isSafeInteger(archive.bytes) || archive.bytes <= 0) throw new Error("PhotoCraft archive size is invalid");
  if (!sha256Pattern.test(archive.sha256 ?? "")) throw new Error("PhotoCraft archive sha256 is invalid");
  if (!isSafeRelativePath(archive.cachePath)) throw new Error("PhotoCraft archive cache path is unsafe");
  if (!isSafeRelativePath(manifest.outputDir)) throw new Error("PhotoCraft output directory is invalid");
  if (!manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) throw new Error("PhotoCraft manifest files are missing");
  const entries = Object.entries(manifest.files);
  if (!entries.length) throw new Error("PhotoCraft manifest has no files");
  for (const [relative, entry] of entries) {
    if (!isSafeRelativePath(relative)) throw new Error(`PhotoCraft manifest path is unsafe: ${relative}`);
    if (isForbiddenVendorArtifact(relative)) throw new Error(`PhotoCraft manifest contains a forbidden service worker/manifest file: ${relative}`);
    if (!entry || typeof entry !== "object") throw new Error(`PhotoCraft manifest entry is missing: ${relative}`);
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) throw new Error(`PhotoCraft manifest size is invalid: ${relative}`);
    if (!sha256Pattern.test(entry.sha256 ?? "")) throw new Error(`PhotoCraft manifest sha256 is invalid: ${relative}`);
    if (entry.source !== "archive" && entry.source !== "font" && entry.source !== "generated") {
      throw new Error(`PhotoCraft manifest source is invalid: ${relative}`);
    }
  }
  const fontSources = manifest.fontSources ?? {};
  for (const [relative, entry] of entries) {
    if (entry.source !== "font") continue;
    const fileName = path.posix.basename(relative);
    const source = fontSources[fileName];
    if (!source || !Array.isArray(source.cachePaths) || typeof source.url !== "string" || !source.url.startsWith("https://")) {
      throw new Error(`PhotoCraft font source is missing: ${relative}`);
    }
    if (source.cachePaths.some((candidate) => !isSafeRelativePath(candidate))) throw new Error(`PhotoCraft font cache path is unsafe: ${fileName}`);
  }
}

async function collectTree(root) {
  const files = [];
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`PhotoCraft vendor contains a symbolic link: ${path.relative(root, absolute)}`);
      if (entry.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) throw new Error(`PhotoCraft vendor contains an unsupported entry: ${path.relative(root, absolute)}`);
      files.push(path.relative(root, absolute).split(path.sep).join("/"));
    }
  };
  await visit(root);
  return files;
}

export async function validatePhotoCraftDirectory(root, manifest) {
  const stats = await fs.lstat(root).catch((error) => {
    if (error.code === "ENOENT") throw new Error(`PhotoCraft vendor directory is missing: ${path.relative(projectRoot, root)}`);
    throw error;
  });
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`PhotoCraft vendor root is not a directory: ${root}`);
  const expected = Object.keys(manifest.files).sort((left, right) => left.localeCompare(right));
  const actual = (await collectTree(root)).sort((left, right) => left.localeCompare(right));
  const forbidden = actual.filter(isForbiddenVendorArtifact);
  if (forbidden.length) throw new Error(`PhotoCraft vendor contains service worker/manifest files: ${forbidden.join(", ")}`);
  const missing = expected.filter((relative) => !actual.includes(relative));
  const unexpected = actual.filter((relative) => !expected.includes(relative));
  if (missing.length || unexpected.length) {
    throw new Error(`PhotoCraft vendor file set differs from manifest: missing=[${missing.join(", ")}], unexpected=[${unexpected.join(", ")}]`);
  }
  let totalBytes = 0;
  for (const relative of expected) {
    if (!isSafeRelativePath(relative)) throw new Error(`PhotoCraft vendor path is unsafe: ${relative}`);
    const entry = manifest.files[relative];
    const bytes = await fs.readFile(path.join(root, relative));
    if (bytes.byteLength !== entry.bytes) throw new Error(`PhotoCraft vendor file size mismatch: ${relative}`);
    const actualSha = createHash("sha256").update(bytes).digest("hex");
    if (actualSha !== entry.sha256) throw new Error(`PhotoCraft vendor file hash mismatch: ${relative}`);
    totalBytes += bytes.byteLength;
  }
  return { fileCount: expected.length, totalBytes };
}

async function main() {
  const requireDist = process.argv.includes("--require-dist");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  validatePhotocraftManifest(manifest);
  const publicDir = path.join(projectRoot, "public", "vendor", "photocraft", manifest.version);
  const publicResult = await validatePhotoCraftDirectory(publicDir, manifest);
  let distLine = "";
  const distDir = path.join(projectRoot, "dist", "vendor", "photocraft", manifest.version);
  const distExists = await fs.stat(distDir).then((stat) => stat.isDirectory(), (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  if (distExists) {
    const distResult = await validatePhotoCraftDirectory(distDir, manifest);
    distLine = `, dist=${distResult.fileCount} files/${distResult.totalBytes} bytes`;
  } else if (requireDist) {
    throw new Error(`PhotoCraft dist vendor directory is missing: ${path.relative(projectRoot, distDir)}`);
  }
  console.log(`PhotoCraft ${manifest.version} vendor validation passed (public=${publicResult.fileCount} files/${publicResult.totalBytes} bytes${distLine}; service-worker/manifest files=0).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
