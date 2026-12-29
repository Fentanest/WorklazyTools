import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

export const DEFAULT_MAX_PART_BYTES = 16 * 1024 * 1024;
export const CF_PAGES_MAX_FILE_BYTES = 24 * 1024 * 1024;

const SHA256_HEX = /^[0-9a-f]{64}$/;

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function assertSafeFileName(name, label) {
  if (typeof name !== "string" || name.length === 0 || name === "." || name === "..") {
    throw new Error(`${label} must be a non-empty file name`);
  }
  if (name.includes("/") || name.includes("\\") || name.includes("..") || name.includes("\0")) {
    throw new Error(`${label} must not contain path separators or traversal segments: ${JSON.stringify(name)}`);
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function hashFile(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function removeStaleArtifacts(dir, originalName) {
  const escaped = escapeRegExp(originalName);
  const partPattern = new RegExp(`^${escaped}\\.[^/\\\\]*\\.part-\\d+$`);
  const manifestName = `${originalName}.parts.json`;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name === manifestName || partPattern.test(entry.name)) {
      await fs.rm(path.join(dir, entry.name), { recursive: true, force: true });
    }
  }
}

export async function chunkFileToParts(filePath, options = {}) {
  const {
    maxPartBytes = DEFAULT_MAX_PART_BYTES,
    mimeType = "application/octet-stream",
    extra = {},
  } = options;
  if (!Number.isSafeInteger(maxPartBytes) || maxPartBytes <= 0) {
    throw new TypeError(`maxPartBytes must be a positive safe integer: ${maxPartBytes}`);
  }
  if (typeof mimeType !== "string" || mimeType.length === 0) {
    throw new TypeError(`mimeType must be a non-empty string: ${mimeType}`);
  }
  if (extra === null || typeof extra !== "object" || Array.isArray(extra)) {
    throw new TypeError("extra must be a plain object");
  }

  const resolvedFile = path.resolve(filePath);
  const dir = path.dirname(resolvedFile);
  const originalName = path.basename(resolvedFile);
  assertSafeFileName(originalName, "originalName");

  const stat = await fs.stat(resolvedFile);
  if (!stat.isFile()) throw new Error(`Not a regular file: ${resolvedFile}`);
  const totalBytes = stat.size;
  if (totalBytes <= 0) throw new Error(`Cannot chunk an empty file: ${resolvedFile}`);

  const sha256 = await hashFile(resolvedFile);
  const sha8 = sha256.slice(0, 8);

  await removeStaleArtifacts(dir, originalName);

  const parts = [];
  const handle = await fs.open(resolvedFile, "r");
  try {
    const buffer = Buffer.allocUnsafe(maxPartBytes);
    let index = 0;
    for (;;) {
      let filled = 0;
      while (filled < maxPartBytes) {
        const { bytesRead } = await handle.read(buffer, filled, maxPartBytes - filled, null);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      if (filled === 0) break;
      const partFile = `${originalName}.${sha8}.part-${String(index).padStart(2, "0")}`;
      const partBytes = buffer.subarray(0, filled);
      await fs.writeFile(path.join(dir, partFile), partBytes);
      parts.push({ file: partFile, bytes: filled, sha256: sha256Hex(partBytes) });
      index += 1;
    }
  } finally {
    await handle.close();
  }

  const manifest = {
    schemaVersion: 1,
    originalName,
    mimeType,
    totalBytes,
    sha256,
    parts,
    ...extra,
  };
  const manifestPath = path.join(dir, `${originalName}.parts.json`);
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await fs.rm(resolvedFile, { force: true });
  return manifest;
}

function assertManifestShape(manifest, manifestPath) {
  const fail = (reason) => {
    throw new Error(`Invalid chunked asset manifest ${manifestPath}: ${reason}`);
  };
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) fail("root must be an object");
  if (manifest.schemaVersion !== 1) fail(`unsupported schemaVersion: ${JSON.stringify(manifest.schemaVersion)}`);
  try {
    assertSafeFileName(manifest.originalName, "originalName");
  } catch (error) {
    fail(error.message);
  }
  if (manifest.mimeType !== undefined && typeof manifest.mimeType !== "string") fail("mimeType must be a string");
  if (!Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes <= 0) fail("totalBytes must be a positive safe integer");
  if (typeof manifest.sha256 !== "string" || !SHA256_HEX.test(manifest.sha256)) fail("sha256 must be 64 lowercase hex characters");
  if (manifest.uncompressedSha256 !== undefined && (typeof manifest.uncompressedSha256 !== "string" || !SHA256_HEX.test(manifest.uncompressedSha256))) {
    fail("uncompressedSha256 must be 64 lowercase hex characters");
  }
  if (!Array.isArray(manifest.parts) || manifest.parts.length === 0) fail("parts must be a non-empty array");
  let declaredBytes = 0;
  for (const [index, part] of manifest.parts.entries()) {
    if (part === null || typeof part !== "object" || Array.isArray(part)) fail(`parts[${index}] must be an object`);
    try {
      assertSafeFileName(part.file, `parts[${index}].file`);
    } catch (error) {
      fail(error.message);
    }
    if (!Number.isSafeInteger(part.bytes) || part.bytes <= 0) fail(`parts[${index}].bytes must be a positive safe integer`);
    if (typeof part.sha256 !== "string" || !SHA256_HEX.test(part.sha256)) fail(`parts[${index}].sha256 must be 64 lowercase hex characters`);
    declaredBytes += part.bytes;
  }
  if (declaredBytes !== manifest.totalBytes) fail(`parts bytes sum ${declaredBytes} does not match totalBytes ${manifest.totalBytes}`);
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

export async function verifyChunkedAssetManifest(partsJsonPath, options = {}) {
  const {
    maxPartBytes = CF_PAGES_MAX_FILE_BYTES,
    expectedBytes,
    expectedSha256,
    requireOriginalAbsent = true,
    verifyUncompressedSha256 = false,
  } = options;
  if (!Number.isSafeInteger(maxPartBytes) || maxPartBytes <= 0) {
    throw new TypeError(`maxPartBytes must be a positive safe integer: ${maxPartBytes}`);
  }

  const resolvedManifestPath = path.resolve(partsJsonPath);
  const dir = path.dirname(resolvedManifestPath);
  const raw = await fs.readFile(resolvedManifestPath, "utf8");
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid chunked asset manifest ${resolvedManifestPath}: ${error.message}`);
  }
  assertManifestShape(manifest, resolvedManifestPath);

  if (requireOriginalAbsent) {
    const originalPath = path.join(dir, manifest.originalName);
    if (await pathExists(originalPath)) {
      throw new Error(`Original file must not remain next to its chunked manifest: ${originalPath}`);
    }
  }
  if (expectedBytes !== undefined && manifest.totalBytes !== expectedBytes) {
    throw new Error(`Chunked asset bytes mismatch: expected ${expectedBytes}, manifest declares ${manifest.totalBytes}`);
  }
  if (expectedSha256 !== undefined && manifest.sha256 !== expectedSha256) {
    throw new Error(`Chunked asset sha256 mismatch: expected ${expectedSha256}, manifest declares ${manifest.sha256}`);
  }

  const partFiles = [];
  for (const part of manifest.parts) {
    const partPath = path.join(dir, part.file);
    if (part.bytes > maxPartBytes) {
      throw new Error(`Part ${part.file} declares ${part.bytes} bytes, exceeding limit ${maxPartBytes}`);
    }
    let stat;
    try {
      stat = await fs.lstat(partPath);
    } catch (error) {
      if (error?.code === "ENOENT") throw new Error(`Missing chunked asset part: ${partPath}`);
      throw error;
    }
    if (!stat.isFile()) throw new Error(`Chunked asset part is not a regular file: ${partPath}`);
    if (stat.size !== part.bytes) {
      throw new Error(`Part ${part.file} size mismatch: expected ${part.bytes}, actual ${stat.size}`);
    }
    const actualSha = await hashFile(partPath);
    if (actualSha !== part.sha256) {
      throw new Error(`Part ${part.file} sha256 mismatch: expected ${part.sha256}, actual ${actualSha}`);
    }
    partFiles.push(partPath);
  }

  const totalHash = createHash("sha256");
  let totalBytes = 0;
  for (const partPath of partFiles) {
    for await (const chunk of createReadStream(partPath)) {
      totalBytes += chunk.length;
      totalHash.update(chunk);
    }
  }
  const sha256 = totalHash.digest("hex");
  if (totalBytes !== manifest.totalBytes) {
    throw new Error(`Chunked asset total bytes mismatch: expected ${manifest.totalBytes}, actual ${totalBytes}`);
  }
  if (sha256 !== manifest.sha256) {
    throw new Error(`Chunked asset sha256 mismatch: expected ${manifest.sha256}, actual ${sha256}`);
  }

  if (verifyUncompressedSha256 && manifest.uncompressedSha256 !== undefined) {
    const uncompressedHash = createHash("sha256");
    async function* concatenatedParts() {
      for (const partPath of partFiles) {
        for await (const chunk of createReadStream(partPath)) yield chunk;
      }
    }
    await pipeline(
      Readable.from(concatenatedParts()),
      createGunzip(),
      new Writable({
        write(chunk, _encoding, callback) {
          uncompressedHash.update(chunk);
          callback();
        },
      }),
    );
    const uncompressedSha256 = uncompressedHash.digest("hex");
    if (uncompressedSha256 !== manifest.uncompressedSha256) {
      throw new Error(`Chunked asset uncompressed sha256 mismatch: expected ${manifest.uncompressedSha256}, actual ${uncompressedSha256}`);
    }
  }

  return { manifest, totalBytes, sha256, partFiles };
}
