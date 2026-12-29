import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";

import {
  isForbiddenVendorArtifact,
  isSafeRelativePath,
  validatePhotoCraftDirectory,
  validatePhotocraftManifest,
} from "./validate-photocraft-vendor.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const manifestPath = path.join(projectRoot, "scripts", "photocraft-manifest.json");
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
validatePhotocraftManifest(manifest);

const fontsManifestText = [
  "# family | style | file (relative to the site root) | scripts | licence | licence file | sha256 | source",
  "NanumGothic | Regular | fonts/NanumGothic-Regular.ttf | Kore,Hang,Latn | OFL-1.1 | fonts/NanumGothic-OFL.txt | 76f45ef4a6bcff344c837c95a7dcc26e017e38b5846d5ae0cdcb5b86be2e2d31 | https://github.com/google/fonts/tree/main/ofl/nanumgothic",
  "",
].join("\n");

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function matches(bytes, expected) {
  return bytes.byteLength === expected.bytes && sha256(bytes) === expected.sha256;
}

function verifyBytes(bytes, expected, label) {
  if (!matches(bytes, expected)) throw new Error(`Pinned PhotoCraft verification failed: ${label}`);
}

async function readArchive() {
  const archive = manifest.archive;
  const cachePath = path.join(projectRoot, archive.cachePath);
  let bytes = await fs.readFile(cachePath).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!bytes || !matches(bytes, archive)) {
    const response = await fetch(archive.url, { headers: { "Accept-Encoding": "identity" } });
    if (!response.ok) throw new Error(`Unable to download pinned PhotoCraft archive: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    verifyBytes(bytes, archive, archive.fileName);
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(cachePath, bytes);
  }
  return bytes;
}

async function readFont(relative, entry) {
  const fileName = path.posix.basename(relative);
  const source = manifest.fontSources[fileName];
  const candidates = [
    ...source.cachePaths.map((candidate) => path.join(projectRoot, candidate)),
    path.join(projectRoot, ".cache", "photocraft", manifest.version, fileName),
  ];
  for (const candidate of candidates) {
    const bytes = await fs.readFile(candidate).catch((error) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (bytes && matches(bytes, entry)) return bytes;
  }
  const response = await fetch(source.url, { headers: { "Accept-Encoding": "identity" } });
  if (!response.ok) throw new Error(`Unable to download pinned PhotoCraft font ${fileName}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  verifyBytes(bytes, entry, relative);
  const cachePath = path.join(projectRoot, ".cache", "photocraft", manifest.version, fileName);
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  await fs.writeFile(cachePath, bytes);
  return bytes;
}

async function extractArchive(archiveBytes) {
  const zip = await JSZip.loadAsync(archiveBytes, { checkCRC32: true });
  const prefix = manifest.archive.prefix;
  const archiveEntries = Object.entries(manifest.files)
    .filter(([, entry]) => entry.source === "archive")
    .map(([relative]) => relative)
    .sort((left, right) => left.localeCompare(right));
  const extracted = new Map();
  for (const [zipPath, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    if (!zipPath.startsWith(prefix)) throw new Error(`PhotoCraft archive entry is outside the pinned prefix: ${zipPath}`);
    const relative = zipPath.slice(prefix.length);
    if (!isSafeRelativePath(relative)) throw new Error(`PhotoCraft archive entry path is unsafe: ${zipPath}`);
    if (isForbiddenVendorArtifact(relative)) throw new Error(`PhotoCraft archive contains a forbidden service worker/manifest file: ${relative}`);
    const unixMode = file.unixPermissions;
    if (typeof unixMode === "number" && (unixMode & 0o170000) === 0o120000) {
      throw new Error(`PhotoCraft archive contains a symbolic link: ${relative}`);
    }
    if (extracted.has(relative)) throw new Error(`PhotoCraft archive contains a duplicate entry: ${relative}`);
    const expected = manifest.files[relative];
    if (!expected || expected.source !== "archive") throw new Error(`PhotoCraft archive contains an unexpected entry: ${relative}`);
    const bytes = await file.async("nodebuffer");
    verifyBytes(bytes, expected, relative);
    extracted.set(relative, bytes);
  }
  const actual = [...extracted.keys()].sort((left, right) => left.localeCompare(right));
  const missing = archiveEntries.filter((relative) => !extracted.has(relative));
  const unexpected = actual.filter((relative) => !archiveEntries.includes(relative));
  if (missing.length || unexpected.length) {
    throw new Error(`PhotoCraft archive file set differs from manifest: missing=[${missing.join(", ")}], unexpected=[${unexpected.join(", ")}]`);
  }
  return extracted;
}

const archiveBytes = await readArchive();
const extracted = await extractArchive(archiveBytes);
const fontBytes = new Map();
for (const [relative, entry] of Object.entries(manifest.files)) {
  if (entry.source === "font") fontBytes.set(relative, await readFont(relative, entry));
}
verifyBytes(Buffer.from(fontsManifestText, "utf8"), manifest.files["fonts/manifest.txt"], "fonts/manifest.txt");

const outputRoot = path.join(projectRoot, "public", "vendor", "photocraft");
const destination = path.join(projectRoot, manifest.outputDir);
await fs.mkdir(outputRoot, { recursive: true });
const stageRoot = await fs.mkdtemp(path.join(outputRoot, ".photocraft-stage-"));
try {
  const tree = path.join(stageRoot, "tree");
  await fs.mkdir(tree);
  for (const [relative, bytes] of extracted) {
    const target = path.join(tree, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
  }
  for (const [relative, bytes] of fontBytes) {
    const target = path.join(tree, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
  }
  const fontsManifestTarget = path.join(tree, "fonts", "manifest.txt");
  await fs.mkdir(path.dirname(fontsManifestTarget), { recursive: true });
  await fs.writeFile(fontsManifestTarget, fontsManifestText, "utf8");

  const staged = await validatePhotoCraftDirectory(tree, manifest);
  const backup = path.join(stageRoot, "previous");
  const hadPrevious = await fs.stat(destination).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  try {
    if (hadPrevious) await fs.rename(destination, backup);
    await fs.rename(tree, destination);
  } catch (error) {
    if (hadPrevious) {
      await fs.rm(destination, { recursive: true, force: true });
      await fs.rename(backup, destination);
    }
    throw error;
  }
  console.log(`PhotoCraft ${manifest.version} verified and vendored (${staged.fileCount} files, ${staged.totalBytes} bytes).`);
} finally {
  await fs.rm(stageRoot, { recursive: true, force: true });
}
