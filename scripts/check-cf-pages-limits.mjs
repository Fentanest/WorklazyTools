import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CF_PAGES_MAX_FILE_BYTES,
  verifyChunkedAssetManifest,
} from "./lib/chunk-asset.mjs";

const MAX_FILE_COUNT = 18_000;
const MAX_TOTAL_BYTES = 974 * 1024 * 1024;
const FORBIDDEN_ROOT_FILES = ["_worker.js", "_worker.bundle", "_routes.json"];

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

async function assertNoWorkerArtifacts(root) {
  const repoRoot = path.dirname(root);
  const functionsDir = path.join(repoRoot, "functions");
  if (await pathExists(functionsDir)) {
    throw new Error(`Cloudflare Pages Functions directory must not exist: ${functionsDir}`);
  }
  for (const name of FORBIDDEN_ROOT_FILES) {
    const target = path.join(root, name);
    if (await pathExists(target)) {
      throw new Error(`Cloudflare Pages worker artifact must not exist: ${target}`);
    }
  }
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
