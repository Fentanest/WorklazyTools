import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const projectRoot = path.resolve(import.meta.dirname, "..");
const manifestPath = path.join(projectRoot, "scripts", "office-fast-manifest.json");
const sha256Pattern = /^[0-9a-f]{64}$/;
const forbiddenUrls = ["fonts.googleapis.com", "unpkg.com", "cdn.jsdelivr.net"];
const forbiddenCommercialReferences = [
  "@docx-editor.dev/telemetry",
  "@docx-editor.dev/pro",
  "@docx-editor.dev/conversion",
];
const forbiddenPackageDirectories = ["telemetry", "pro", "conversion"];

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

export function validateOfficeFastManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("Office-fast manifest must be an object");
  if (manifest.schema !== 1) throw new Error("Office-fast manifest schema must be 1");
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error("Office-fast manifest version is invalid");
  if (!isSafeRelativePath(manifest.outputDir)) throw new Error("Office-fast output directory is invalid");
  if (manifest.outputDir !== `public/vendor/office-fast/${manifest.version}`) throw new Error("Office-fast output directory does not match version");
  if (!Number.isSafeInteger(manifest.maxFileBytes) || manifest.maxFileBytes !== 20 * 1024 * 1024) throw new Error("Office-fast maxFileBytes must be 20 MiB");
  if (!manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) throw new Error("Office-fast manifest files are missing");
  const files = Object.entries(manifest.files);
  if (!files.length) throw new Error("Office-fast manifest has no files");
  if (!files.some(([relative]) => relative === "docx/index.html")) throw new Error("Office-fast manifest is missing docx/index.html");
  if (!files.some(([relative]) => relative === "sheet/index.html")) throw new Error("Office-fast manifest is missing sheet/index.html");
  for (const [relative, entry] of files) {
    if (!isSafeRelativePath(relative)) throw new Error(`Office-fast manifest path is unsafe: ${relative}`);
    if (isForbiddenVendorArtifact(relative)) throw new Error(`Office-fast manifest contains a forbidden service worker/manifest file: ${relative}`);
    if (!entry || typeof entry !== "object") throw new Error(`Office-fast manifest entry is missing: ${relative}`);
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) throw new Error(`Office-fast manifest size is invalid: ${relative}`);
    if (entry.bytes > manifest.maxFileBytes) throw new Error(`Office-fast manifest file exceeds 20 MiB: ${relative}`);
    if (!sha256Pattern.test(entry.sha256 ?? "")) throw new Error(`Office-fast manifest sha256 is invalid: ${relative}`);
  }
  const packages = manifest.packages ?? {};
  if (packages.docx?.["@docx-editor.dev/core"] !== "2.46.0"
    || packages.docx?.["@docx-editor.dev/react"] !== "2.46.0"
    || packages.docx?.["@docx-editor.dev/i18n"] !== "2.46.0") {
    throw new Error("Office-fast manifest docx package pins are invalid");
  }
  if (packages.sheet?.["@ironcalc/workbook"] !== "0.9.1"
    || packages.sheet?.["@ironcalc/wasm-xlsx"] !== "0.9.1") {
    throw new Error("Office-fast manifest sheet package pins are invalid");
  }
}

async function collectTree(root) {
  const files = [];
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Office-fast vendor contains a symbolic link: ${path.relative(root, absolute)}`);
      if (entry.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) throw new Error(`Office-fast vendor contains an unsupported entry: ${path.relative(root, absolute)}`);
      files.push(path.relative(root, absolute).split(path.sep).join("/"));
    }
  };
  await visit(root);
  return files;
}

function isTextAsset(relative) {
  return /\.(?:js|css|html|json|map|svg|txt)$/.test(relative);
}

export async function validateOfficeFastDirectory(root, manifest) {
  const stats = await fs.lstat(root).catch((error) => {
    if (error.code === "ENOENT") throw new Error(`Office-fast vendor directory is missing: ${path.relative(projectRoot, root)}`);
    throw error;
  });
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`Office-fast vendor root is not a directory: ${root}`);
  const expected = Object.keys(manifest.files).sort((left, right) => left.localeCompare(right));
  const actual = (await collectTree(root)).sort((left, right) => left.localeCompare(right));
  const forbidden = actual.filter(isForbiddenVendorArtifact);
  if (forbidden.length) throw new Error(`Office-fast vendor contains service worker/manifest files: ${forbidden.join(", ")}`);
  const missing = expected.filter((relative) => !actual.includes(relative));
  const unexpected = actual.filter((relative) => !expected.includes(relative));
  if (missing.length || unexpected.length) {
    throw new Error(`Office-fast vendor file set differs from manifest: missing=[${missing.join(", ")}], unexpected=[${unexpected.join(", ")}]`);
  }

  let totalBytes = 0;
  let maxFileBytes = 0;
  for (const relative of expected) {
    if (!isSafeRelativePath(relative)) throw new Error(`Office-fast vendor path is unsafe: ${relative}`);
    const entry = manifest.files[relative];
    const bytes = await fs.readFile(path.join(root, relative));
    if (bytes.byteLength !== entry.bytes) throw new Error(`Office-fast vendor file size mismatch: ${relative}`);
    const actualSha = createHash("sha256").update(bytes).digest("hex");
    if (actualSha !== entry.sha256) throw new Error(`Office-fast vendor file hash mismatch: ${relative}`);
    if (bytes.byteLength > manifest.maxFileBytes) throw new Error(`Office-fast vendor file exceeds 20 MiB: ${relative}`);
    if (relative === "docx/index.html" || relative === "sheet/index.html") {
      const html = bytes.toString("utf8");
      if (!/src="\.\/assets\//.test(html)) throw new Error(`Office-fast index does not reference relative assets: ${relative}`);
      if (/(?:src|href)="\/assets\//.test(html)) throw new Error(`Office-fast index contains absolute asset paths: ${relative}`);
      if (!html.includes("http-equiv=\"Content-Security-Policy\"")) throw new Error(`Office-fast index is missing CSP: ${relative}`);
    }
    if (isTextAsset(relative)) {
      const text = bytes.toString("utf8");
      for (const url of forbiddenUrls) {
        if (text.includes(url)) throw new Error(`Office-fast vendor contains forbidden external URL ${url}: ${relative}`);
      }
      for (const reference of forbiddenCommercialReferences) {
        if (text.includes(reference)) throw new Error(`Office-fast vendor contains forbidden commercial package reference ${reference}: ${relative}`);
      }
      if (text.includes("fonts.googleapis.com") || text.includes("fonts.gstatic.com")) {
        throw new Error(`Office-fast vendor contains forbidden web font loader: ${relative}`);
      }
    }
    totalBytes += bytes.byteLength;
    maxFileBytes = Math.max(maxFileBytes, bytes.byteLength);
  }

  const fontPath = path.join(projectRoot, "public", "vendor", "fonts", "nanumgothic", "NanumGothic-Regular.ttf");
  const fontExists = await fs.stat(fontPath).then((fontStat) => fontStat.isFile(), () => false);
  if (!fontExists) throw new Error("Office-fast vendor requires public/vendor/fonts/nanumgothic/NanumGothic-Regular.ttf");

  return { fileCount: expected.length, totalBytes, maxFileBytes };
}

async function verifyIsolatedDependencies(manifest) {
  const workspace = path.join(projectRoot, manifest.buildWorkspace);
  const packageJsonPath = path.join(workspace, "package.json");
  const rawPackageJson = await fs.readFile(packageJsonPath, "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!rawPackageJson) return;
  const packageJson = JSON.parse(rawPackageJson);
  const dependencies = { ...packageJson.dependencies, ...packageJson.devDependencies };
  for (const name of forbiddenPackageDirectories.map((entry) => `@docx-editor.dev/${entry}`)) {
    if (name in dependencies) throw new Error(`Office-fast build workspace declares forbidden commercial package: ${name}`);
  }
  const scope = path.join(workspace, "node_modules", "@docx-editor.dev");
  const entries = await fs.readdir(scope).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of forbiddenPackageDirectories) {
    if (entries.includes(entry)) throw new Error(`Office-fast build workspace has forbidden commercial package installed: ${entry}`);
  }
}

async function main() {
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  validateOfficeFastManifest(manifest);
  const outputDir = path.join(projectRoot, manifest.outputDir);
  const result = await validateOfficeFastDirectory(outputDir, manifest);
  await verifyIsolatedDependencies(manifest);
  console.log(`Office-fast ${manifest.version} vendor validation passed (${result.fileCount} files/${result.totalBytes} bytes, max ${result.maxFileBytes} bytes, <=20 MiB, commercial packages=0, forbidden URLs=0).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
