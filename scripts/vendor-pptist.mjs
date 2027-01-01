import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";

import { applyPptistOverlay } from "./pptist-overlay/apply.mjs";
import {
  isForbiddenVendorArtifact,
  isSafeRelativePath,
  validatePptistDirectory,
  validatePptistManifest,
} from "./validate-pptist-vendor.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const manifestPath = path.join(projectRoot, "scripts", "pptist-manifest.json");
const overlayDir = path.join(projectRoot, "scripts", "pptist-overlay");

const upstream = {
  repository: "pipipi-pikachu/PPTist",
  commit: "34bc6cc4e485e10c986a09e1594daa784e25cd41",
  packageVersion: "2.0.0",
  license: "AGPL-3.0",
  url: "https://github.com/pipipi-pikachu/PPTist/archive/34bc6cc4e485e10c986a09e1594daa784e25cd41.zip",
  cachePath: ".cache/pptist/2.0.0/pptist-34bc6cc4e485e10c986a09e1594daa784e25cd41.zip",
  bytes: 45306234,
  sha256: "6ede7d94d146ea88c084dcdcf5149d0e9364280c743f881603d5581f69748036",
  prefix: "PPTist-34bc6cc4e485e10c986a09e1594daa784e25cd41/",
};

const outputRoot = path.join(projectRoot, "public", "vendor", "pptist");
const version = "2.0.0";
const destination = path.join(outputRoot, version);
const workspace = path.join(projectRoot, ".cache", "pptist", "build-workspace");
const forbiddenUrls = ["server.pptist.cn", "fonts.googleapis.com", "fonts.gstatic.com"];
const forbiddenRuntimeTokens = ["indexedDB", "Dexie", "localStorage", "loadGoogleFonts"];

export function sanitizedSubprocessEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("VITE_")));
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function matches(bytes, expected) {
  return bytes.byteLength === expected.bytes && sha256(bytes) === expected.sha256;
}

async function readArchive() {
  const cachePath = path.join(projectRoot, upstream.cachePath);
  let bytes = await fs.readFile(cachePath).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!bytes || !matches(bytes, upstream)) {
    const response = await fetch(upstream.url, { headers: { "Accept-Encoding": "identity" } });
    if (!response.ok) throw new Error(`Unable to download pinned PPTist archive: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (!matches(bytes, upstream)) throw new Error("Pinned PPTist archive verification failed");
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(cachePath, bytes);
  }
  return bytes;
}

async function extractWorkspace(archiveBytes) {
  await fs.rm(workspace, { recursive: true, force: true });
  await fs.mkdir(workspace, { recursive: true });
  const zip = await JSZip.loadAsync(archiveBytes, { checkCRC32: true });
  let count = 0;
  for (const [zipPath, entry] of Object.entries(zip.files)) {
    if (!zipPath.startsWith(upstream.prefix)) throw new Error(`PPTist archive entry is outside the pinned prefix: ${zipPath}`);
    const isDirectory = entry.dir || zipPath.endsWith("/");
    const relative = (isDirectory ? zipPath.replace(/\/$/, "") : zipPath).slice(upstream.prefix.length);
    if (!relative) continue;
    if (!isSafeRelativePath(relative)) throw new Error(`PPTist archive entry path is unsafe: ${zipPath}`);
    const unixMode = entry.unixPermissions;
    if (typeof unixMode === "number" && (unixMode & 0o170000) === 0o120000) {
      throw new Error(`PPTist archive contains a symbolic link: ${relative}`);
    }
    const target = path.join(workspace, relative);
    if (isDirectory) {
      await fs.mkdir(target, { recursive: true });
      continue;
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    const bytes = await entry.async("nodebuffer");
    await fs.writeFile(target, bytes);
    count += 1;
  }
  if (!count) throw new Error("PPTist archive extraction produced no files");
}

async function collectFiles(root) {
  const files = {};
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`PPTist output contains a symbolic link: ${absolute}`);
      if (entry.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) throw new Error(`PPTist output contains an unsupported entry: ${absolute}`);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (!isSafeRelativePath(relative)) throw new Error(`PPTist output path is unsafe: ${relative}`);
      if (isForbiddenVendorArtifact(relative)) throw new Error(`PPTist output contains a forbidden service worker/manifest file: ${relative}`);
      const bytes = await fs.readFile(absolute);
      files[relative] = { bytes: bytes.byteLength, sha256: sha256(bytes) };
    }
  };
  await visit(root);
  return Object.fromEntries(Object.entries(files).sort(([left], [right]) => left.localeCompare(right)));
}

async function main() {
  const updateManifest = process.argv.includes("--update-manifest");
  const force = process.argv.includes("--force");
  if (!updateManifest && !force) {
    const existingManifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    validatePptistManifest(existingManifest);
    const existingResult = await validatePptistDirectory(destination, existingManifest).catch(() => null);
    if (existingResult) {
      console.log(`PPTist ${version} already verified (${existingResult.fileCount} files, ${existingResult.totalBytes} bytes, max ${existingResult.maxFileBytes} bytes).`);
      return;
    }
  }
  const archiveBytes = await readArchive();
  await extractWorkspace(archiveBytes);
  await applyPptistOverlay(workspace, overlayDir);

  const packageJson = JSON.parse(await fs.readFile(path.join(workspace, "package.json"), "utf8"));
  if (packageJson.version !== upstream.packageVersion) {
    throw new Error(`Unexpected PPTist package version: ${packageJson.version}`);
  }

  execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: workspace,
    env: sanitizedSubprocessEnv(process.env),
    stdio: "inherit",
  });
  const viteBin = path.join(workspace, "node_modules", "vite", "bin", "vite.js");
  execFileSync(process.execPath, [viteBin, "build", "--base=./"], {
    cwd: workspace,
    env: sanitizedSubprocessEnv(process.env),
    stdio: "inherit",
  });

  const distRoot = path.join(workspace, "dist");
  const stagedFiles = await collectFiles(distRoot);

  for (const [relative, entry] of Object.entries(stagedFiles)) {
    if (entry.bytes > 20 * 1024 * 1024) throw new Error(`PPTist output file exceeds 20 MiB: ${relative}`);
    if (!/\.(?:js|css|html|json|map|svg|txt)$/.test(relative)) continue;
    const text = await fs.readFile(path.join(distRoot, relative), "utf8");
    for (const url of forbiddenUrls) {
      if (text.includes(url)) throw new Error(`PPTist output contains forbidden URL ${url}: ${relative}`);
    }
    for (const token of forbiddenRuntimeTokens) {
      if (text.includes(token)) throw new Error(`PPTist output contains forbidden runtime token ${token}: ${relative}`);
    }
  }

  const builtManifest = {
    schema: 1,
    version,
    upstream,
    overlayDir: "scripts/pptist-overlay",
    outputDir: `public/vendor/pptist/${version}`,
    buildWorkspace: ".cache/pptist/build-workspace",
    maxFileBytes: 20 * 1024 * 1024,
    files: stagedFiles,
  };
  const manifest = updateManifest
    ? builtManifest
    : JSON.parse(await fs.readFile(manifestPath, "utf8"));
  validatePptistManifest(manifest);
  const stagedResult = await validatePptistDirectory(distRoot, manifest);

  await fs.mkdir(outputRoot, { recursive: true });
  const stageRoot = await fs.mkdtemp(path.join(outputRoot, ".pptist-stage-"));
  try {
    const tree = path.join(stageRoot, "tree");
    await fs.rename(distRoot, tree);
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
    const finalResult = await validatePptistDirectory(destination, manifest);
    if (updateManifest) {
      await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    }
    console.log(`PPTist ${version} verified and vendored (${finalResult.fileCount} files, ${finalResult.totalBytes} bytes, max ${finalResult.maxFileBytes} bytes).`);
    if (stagedResult.totalBytes !== finalResult.totalBytes) throw new Error("Staged and installed PPTist byte totals differ");
  } finally {
    await fs.rm(stageRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
