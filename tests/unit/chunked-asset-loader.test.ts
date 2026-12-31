import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import {
  CF_PAGES_MAX_FILE_BYTES,
  DEFAULT_MAX_PART_BYTES,
  chunkFileToParts,
  verifyChunkedAssetManifest,
} from "../../scripts/lib/chunk-asset.mjs";
import { checkCfPagesLimits } from "../../scripts/check-cf-pages-limits.mjs";
import {
  ChunkedAssetError,
  fetchChunkedAssetBlobUrl,
  fetchChunkedAssetBytes,
  fetchChunkedAssetManifest,
  parseChunkedAssetManifest,
  sha256Hex,
} from "../../src/lib/chunkedAssetLoader.ts";

async function withTempDir(prefix, run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function sampleBytes(length, seed = 7) {
  const bytes = Buffer.alloc(length);
  for (let index = 0; index < length; index += 1) bytes[index] = (index * 31 + seed) % 256;
  return bytes;
}

function requestUrl(input) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

async function fileResponse(url) {
  const filePath = fileURLToPath(new URL(url));
  return new Response(await fs.readFile(filePath), { status: 200 });
}

function fileFetcher() {
  return async (input) => fileResponse(requestUrl(input));
}

test("chunked asset roundtrip splits, verifies, reassembles and reports monotonic progress", async () => {
  assert.equal(DEFAULT_MAX_PART_BYTES, 16 * 1024 * 1024);
  assert.equal(CF_PAGES_MAX_FILE_BYTES, 24 * 1024 * 1024);
  await withTempDir("wlt-chunk-roundtrip-", async (root) => {
    const sourcePath = path.join(root, "asset.bin");
    const original = sampleBytes(1030);
    await fs.writeFile(sourcePath, original);
    await fs.writeFile(path.join(root, "asset.bin.deadbeef.part-99"), "stale");
    await fs.writeFile(path.join(root, "asset.bin.parts.json"), "stale");

    const manifest = await chunkFileToParts(sourcePath, {
      maxPartBytes: 256,
      mimeType: "application/octet-stream",
      extra: { customField: "kept" },
    });
    const expectedSha = await sha256Hex(original);

    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.originalName, "asset.bin");
    assert.equal(manifest.mimeType, "application/octet-stream");
    assert.equal(manifest.totalBytes, 1030);
    assert.equal(manifest.sha256, expectedSha);
    assert.equal(manifest.customField, "kept");
    assert.deepEqual(manifest.parts.map((part) => part.bytes), [256, 256, 256, 256, 6]);
    assert.deepEqual(
      manifest.parts.map((part) => part.file),
      [0, 1, 2, 3, 4].map((index) => `asset.bin.${expectedSha.slice(0, 8)}.part-0${index}`),
    );

    const manifestPath = path.join(root, "asset.bin.parts.json");
    const manifestText = await fs.readFile(manifestPath, "utf8");
    assert.ok(manifestText.endsWith("\n"));
    assert.match(manifestText, /^\{\n  "schemaVersion": 1,/);
    await assert.rejects(fs.access(sourcePath), /ENOENT/);
    const entries = (await fs.readdir(root)).sort();
    assert.equal(entries.length, 6);
    assert.ok(!entries.some((name) => name.includes("part-99")));

    const verified = await verifyChunkedAssetManifest(manifestPath);
    assert.equal(verified.totalBytes, 1030);
    assert.equal(verified.sha256, expectedSha);
    assert.equal(verified.partFiles.length, 5);

    const manifestUrl = pathToFileURL(manifestPath).href;
    const fetchedManifest = await fetchChunkedAssetManifest(manifestUrl, { fetcher: fileFetcher() });
    assert.deepEqual(fetchedManifest, parseChunkedAssetManifest(manifest));

    const progress = [];
    const result = await fetchChunkedAssetBytes(manifestUrl, {
      fetcher: fileFetcher(),
      expectedBytes: 1030,
      expectedSha256: expectedSha,
      onProgress: (entry) => progress.push(entry),
    });
    assert.deepEqual(Buffer.from(result.bytes), original);
    assert.equal(result.manifest.sha256, expectedSha);
    assert.ok(progress.length >= 5);
    for (let index = 0; index < progress.length; index += 1) {
      const entry = progress[index];
      assert.equal(entry.total, 1030);
      assert.equal(entry.partCount, 5);
      if (index > 0) {
        assert.ok(entry.loaded > progress[index - 1].loaded);
        assert.ok(entry.partIndex >= progress[index - 1].partIndex);
      }
    }
    assert.equal(progress.at(-1).loaded, 1030);
    assert.equal(progress.at(-1).partIndex, 4);

    const blobResult = await fetchChunkedAssetBlobUrl(manifestUrl, {
      fetcher: fileFetcher(),
      mimeType: "application/x-custom",
    });
    assert.match(blobResult.url, /^blob:/);
    assert.deepEqual(Buffer.from(blobResult.bytes), original);
    URL.revokeObjectURL(blobResult.url);
  });
});

test("reusable stream buffer is copied into a single exact-size output allocation", async () => {
  await withTempDir("wlt-chunk-reusable-", async (root) => {
    const sourcePath = path.join(root, "reusable.bin");
    const original = sampleBytes(150, 11);
    await fs.writeFile(sourcePath, original);
    const manifest = await chunkFileToParts(sourcePath, { maxPartBytes: 64 });
    const manifestPath = path.join(root, "reusable.bin.parts.json");
    const manifestUrl = pathToFileURL(manifestPath).href;
    const reusable = new Uint8Array(9);

    const fetcher = async (input) => {
      const url = requestUrl(input);
      if (url.endsWith(".parts.json")) return fileResponse(url);
      const partBytes = await fs.readFile(fileURLToPath(new URL(url)));
      let position = 0;
      const reader = {
        async read() {
          if (position >= partBytes.length) return { done: true, value: undefined };
          const length = Math.min(reusable.length, partBytes.length - position);
          reusable.fill(0);
          reusable.set(partBytes.subarray(position, position + length), 0);
          position += length;
          return { done: false, value: reusable.subarray(0, length) };
        },
        async cancel() {},
        releaseLock() {},
      };
      return { ok: true, status: 200, body: { getReader: () => reader } };
    };

    const result = await fetchChunkedAssetBytes(manifestUrl, { fetcher });
    assert.equal(manifest.parts.length, 3);
    assert.equal(result.bytes.byteLength, original.length);
    assert.equal(result.bytes.buffer.byteLength, original.length);
    assert.deepEqual(Buffer.from(result.bytes), original);
  });
});

test("part SHA-256 mismatch fails immediately without requesting later parts", async () => {
  await withTempDir("wlt-chunk-mismatch-", async (root) => {
    const sourcePath = path.join(root, "tampered.bin");
    const original = sampleBytes(300, 3);
    await fs.writeFile(sourcePath, original);
    await chunkFileToParts(sourcePath, { maxPartBytes: 100 });
    const manifestPath = path.join(root, "tampered.bin.parts.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    const secondPartPath = path.join(root, manifest.parts[1].file);
    const secondPart = await fs.readFile(secondPartPath);
    secondPart[0] ^= 0xff;
    await fs.writeFile(secondPartPath, secondPart);

    const partRequests = [];
    const fetcher = async (input) => {
      const url = requestUrl(input);
      if (!url.endsWith(".parts.json")) partRequests.push(path.basename(new URL(url).pathname));
      return fileResponse(url);
    };

    await assert.rejects(
      fetchChunkedAssetBytes(pathToFileURL(manifestPath).href, { fetcher }),
      (error) => error instanceof ChunkedAssetError && error.code === "integrity-mismatch",
    );
    assert.deepEqual(partRequests, [manifest.parts[0].file, manifest.parts[1].file]);
    assert.equal(partRequests.includes(manifest.parts[2].file), false);
  });
});

test("truncated, overflow and expected value mismatches are rejected", async () => {
  await withTempDir("wlt-chunk-bounds-", async (root) => {
    const sourcePath = path.join(root, "bounds.bin");
    const original = sampleBytes(200, 5);
    await fs.writeFile(sourcePath, original);
    await chunkFileToParts(sourcePath, { maxPartBytes: 100 });
    const manifestPath = path.join(root, "bounds.bin.parts.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    const manifestUrl = pathToFileURL(manifestPath).href;

    const truncatedFetcher = async (input) => {
      const url = requestUrl(input);
      if (url.endsWith(".parts.json")) return fileResponse(url);
      if (url.endsWith(manifest.parts[0].file)) return new Response(new Uint8Array(50), { status: 200 });
      return fileResponse(url);
    };
    await assert.rejects(
      fetchChunkedAssetBytes(manifestUrl, { fetcher: truncatedFetcher }),
      (error) => error instanceof ChunkedAssetError && error.code === "integrity-mismatch",
    );

    const overflowRequests = [];
    const overflowFetcher = async (input) => {
      const url = requestUrl(input);
      if (url.endsWith(".parts.json")) return fileResponse(url);
      overflowRequests.push(path.basename(new URL(url).pathname));
      if (url.endsWith(manifest.parts[0].file)) {
        const bytes = await fs.readFile(fileURLToPath(new URL(url)));
        return new Response(Buffer.concat([bytes, Buffer.from([1])]), { status: 200 });
      }
      return fileResponse(url);
    };
    await assert.rejects(
      fetchChunkedAssetBytes(manifestUrl, { fetcher: overflowFetcher }),
      (error) => error instanceof ChunkedAssetError && error.code === "integrity-mismatch",
    );
    assert.deepEqual(overflowRequests, [manifest.parts[0].file]);

    let fetchCalls = 0;
    const countingFetcher = async (input) => {
      fetchCalls += 1;
      return fileResponse(requestUrl(input));
    };
    await assert.rejects(
      fetchChunkedAssetBytes(manifestUrl, { fetcher: countingFetcher, expectedBytes: 201 }),
      (error) => error instanceof ChunkedAssetError && error.code === "integrity-mismatch",
    );
    assert.equal(fetchCalls, 1);
    await assert.rejects(
      fetchChunkedAssetBytes(manifestUrl, { fetcher: countingFetcher, expectedSha256: "0".repeat(64) }),
      (error) => error instanceof ChunkedAssetError && error.code === "integrity-mismatch",
    );
    assert.equal(fetchCalls, 2);

    assert.throws(
      () => parseChunkedAssetManifest({ ...manifest, totalBytes: manifest.totalBytes + 1 }),
      (error) => error instanceof ChunkedAssetError && error.code === "manifest-invalid",
    );
    assert.throws(
      () => parseChunkedAssetManifest({
        ...manifest,
        parts: [{ ...manifest.parts[0], file: "../escape.part-00" }, manifest.parts[1]],
      }),
      (error) => error instanceof ChunkedAssetError && error.code === "manifest-invalid",
    );
  });
});

test("aborted signal stops before fetching and during a part stream with AbortError", async () => {
  await withTempDir("wlt-chunk-abort-", async (root) => {
    const sourcePath = path.join(root, "aborted.bin");
    await fs.writeFile(sourcePath, sampleBytes(250, 9));
    await chunkFileToParts(sourcePath, { maxPartBytes: 100 });
    const manifestPath = path.join(root, "aborted.bin.parts.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    const manifestUrl = pathToFileURL(manifestPath).href;

    let preAbortCalls = 0;
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      fetchChunkedAssetBytes(manifestUrl, {
        signal: preAborted.signal,
        fetcher: async (input) => {
          preAbortCalls += 1;
          return fileResponse(requestUrl(input));
        },
      }),
      (error) => error.name === "AbortError",
    );
    assert.equal(preAbortCalls, 0);

    const midAbort = new AbortController();
    const partRequests = [];
    const midFetcher = async (input) => {
      const url = requestUrl(input);
      if (url.endsWith(".parts.json")) return fileResponse(url);
      partRequests.push(path.basename(new URL(url).pathname));
      if (url.endsWith(manifest.parts[0].file)) {
        const partBytes = await fs.readFile(fileURLToPath(new URL(url)));
        let sent = false;
        const stream = new ReadableStream({
          pull(controller) {
            if (sent) {
              controller.close();
              return;
            }
            sent = true;
            controller.enqueue(new Uint8Array(partBytes.subarray(0, 30)));
            midAbort.abort();
          },
        });
        return new Response(stream, { status: 200 });
      }
      return fileResponse(url);
    };
    await assert.rejects(
      fetchChunkedAssetBytes(manifestUrl, { signal: midAbort.signal, fetcher: midFetcher }),
      (error) => error.name === "AbortError",
    );
    assert.deepEqual(partRequests, [manifest.parts[0].file]);
  });
});

test("Cloudflare Pages limit checker passes split gzip assets and rejects violating trees", async () => {
  const headersSource = await fs.readFile(fileURLToPath(new URL("../../public/_headers", import.meta.url)), "utf8");
  await withTempDir("wlt-cf-limits-pass-", async (root) => {
    const dist = path.join(root, "dist");
    await fs.mkdir(path.join(dist, "assets"), { recursive: true });
    await fs.writeFile(path.join(dist, "index.html"), "<!doctype html><title>ok</title>");
    await fs.writeFile(path.join(dist, "_headers"), headersSource);

    const plainSource = path.join(dist, "assets", "plain.bin");
    await fs.writeFile(plainSource, sampleBytes(600, 13));
    const plainManifest = await chunkFileToParts(plainSource, { maxPartBytes: 256, mimeType: "application/octet-stream" });

    const plainText = Buffer.from("{\"chunk\":\"" + "abcdefgh".repeat(700) + "\"}");
    const gzipBytes = gzipSync(plainText);
    const gzipSource = path.join(dist, "assets", "data.json.gz");
    await fs.writeFile(gzipSource, gzipBytes);
    const gzipManifest = await chunkFileToParts(gzipSource, {
      maxPartBytes: 1024,
      mimeType: "application/gzip",
      extra: { uncompressedSha256: await sha256Hex(plainText) },
    });

    const summary = await checkCfPagesLimits(dist);
    const expectedFiles = 2 + (plainManifest.parts.length + 1) + (gzipManifest.parts.length + 1);
    assert.equal(summary.files, expectedFiles);
    assert.equal(summary.partsManifests, 2);
    assert.equal(summary.headersRules, 13);
    assert.equal(summary.limitBytes, 974 * 1024 * 1024);
    assert.equal(summary.maxFileLimitBytes, 24 * 1024 * 1024);
    assert.equal(summary.totalMiB, Number((summary.totalBytes / (1024 * 1024)).toFixed(3)));
    assert.equal(summary.maxFileMiB, Number((summary.maxFileBytes / (1024 * 1024)).toFixed(3)));
    assert.equal(path.isAbsolute(summary.maxFile), false);
    assert.ok(summary.maxFileBytes > 0 && summary.maxFileBytes <= CF_PAGES_MAX_FILE_BYTES);
  });

  await withTempDir("wlt-cf-limits-large-file-", async (root) => {
    const dist = path.join(root, "dist");
    await fs.mkdir(dist);
    await fs.writeFile(path.join(dist, "index.html"), "ok");
    await fs.writeFile(path.join(dist, "_headers"), headersSource);
    const handle = await fs.open(path.join(dist, "big.bin"), "w");
    try {
      await handle.truncate(CF_PAGES_MAX_FILE_BYTES + 1);
    } finally {
      await handle.close();
    }
    await assert.rejects(checkCfPagesLimits(dist), /24 MiB limit/);
  });

  await withTempDir("wlt-cf-limits-worker-", async (root) => {
    const dist = path.join(root, "dist");
    await fs.mkdir(dist);
    await fs.writeFile(path.join(dist, "index.html"), "ok");
    await fs.writeFile(path.join(dist, "_headers"), headersSource);
    await fs.writeFile(path.join(dist, "_worker.js"), "export default { fetch() {} };");
    await assert.rejects(checkCfPagesLimits(dist), /_worker\.js/);
  });

  await withTempDir("wlt-cf-limits-original-", async (root) => {
    const dist = path.join(root, "dist");
    await fs.mkdir(dist);
    await fs.writeFile(path.join(dist, "_headers"), headersSource);
    const sourcePath = path.join(dist, "remain.bin");
    await fs.writeFile(sourcePath, sampleBytes(300, 17));
    await chunkFileToParts(sourcePath, { maxPartBytes: 100 });
    await fs.writeFile(sourcePath, sampleBytes(300, 17));
    await assert.rejects(checkCfPagesLimits(dist), /Original file must not remain/);
  });

  await withTempDir("wlt-cf-limits-corrupt-", async (root) => {
    const dist = path.join(root, "dist");
    await fs.mkdir(dist);
    await fs.writeFile(path.join(dist, "_headers"), headersSource);
    const sourcePath = path.join(dist, "corrupt.bin");
    await fs.writeFile(sourcePath, sampleBytes(300, 19));
    await chunkFileToParts(sourcePath, { maxPartBytes: 100 });
    const manifest = JSON.parse(await fs.readFile(path.join(dist, "corrupt.bin.parts.json"), "utf8"));
    const partPath = path.join(dist, manifest.parts[0].file);
    const partBytes = await fs.readFile(partPath);
    partBytes[0] ^= 0xff;
    await fs.writeFile(partPath, partBytes);
    await assert.rejects(checkCfPagesLimits(dist), /sha256 mismatch/);
  });
});
