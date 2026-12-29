import { fetchChunkedAssetBytes, fetchChunkedAssetManifest, sha256Hex } from "../../lib/chunkedAssetLoader.ts";

export interface VideoFfmpegRuntimePaths {
  baseURL: string;
  classWorkerURL: string;
  singleCoreURL: string;
  singleWasmURL: string;
}

export function resolveVideoFfmpegRuntimeUrls(baseUrl: string, origin: string, _pathname = ""): VideoFfmpegRuntimePaths {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const root = new URL(`${normalizedBase}vendor/ffmpeg-audio/`, origin);
  return {
    baseURL: root.href,
    classWorkerURL: new URL("ffmpeg-worker.js", root).href,
    singleCoreURL: new URL("single/ffmpeg-core.js", root).href,
    singleWasmURL: new URL("single/ffmpeg-core.wasm", root).href,
  };
}

export async function resolveFfmpegCoreWasmBlobUrl(
  wasmLogicalUrl: string,
  signal?: AbortSignal,
): Promise<{ url: string; revoke: () => void }> {
  const partsJsonUrl = `${wasmLogicalUrl}.parts.json`;
  const manifest = await fetchChunkedAssetManifest(partsJsonUrl, { signal, cache: "no-store" });
  let cache: Cache | undefined;
  if ("caches" in globalThis) {
    try {
      cache = await (globalThis as { caches: CacheStorage }).caches.open("worklazy-ffmpeg-v1");
    } catch {
      cache = undefined;
    }
  }
  let bytes: ArrayBuffer | Uint8Array | undefined;
  if (cache) {
    try {
      const cached = await cache.match(wasmLogicalUrl);
      if (cached) {
        const cachedBytes = await cached.arrayBuffer();
        if (
          cached.headers.get("x-worklazy-sha256") === manifest.sha256
          && cachedBytes.byteLength === manifest.totalBytes
          && await sha256Hex(cachedBytes) === manifest.sha256
        ) {
          bytes = cachedBytes;
        } else {
          await cache.delete(wasmLogicalUrl);
        }
      }
    } catch {
      bytes = undefined;
    }
  }
  if (!bytes) {
    const result = await fetchChunkedAssetBytes(partsJsonUrl, {
      signal,
      cache: "no-store",
      expectedBytes: manifest.totalBytes,
      expectedSha256: manifest.sha256,
    });
    bytes = result.bytes;
    if (cache) {
      try {
        await cache.put(wasmLogicalUrl, new Response(bytes as unknown as BlobPart, {
          status: 200,
          headers: {
            "Content-Type": "application/wasm",
            "Content-Length": String(manifest.totalBytes),
            "x-worklazy-sha256": manifest.sha256,
          },
        }));
      } catch {
      }
    }
  }
  const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: "application/wasm" }));
  return { url, revoke: () => URL.revokeObjectURL(url) };
}
