import { ChunkedAssetError, fetchChunkedAssetBytes } from "../../lib/chunkedAssetLoader";
import { OFFICE_ASSETS, OFFICE_CORE_ASSETS, OFFICE_DOWNLOAD_BYTES, OFFICE_CORE_DOWNLOAD_BYTES, OFFICE_ASSET_VERSION, officeAssetBaseUrl } from "./officeAssets";

export interface OfficeDownloadProgress {
  loaded: number;
  total: number;
  fileNumber: number;
  fileCount: number;
  cached: boolean;
}

export async function prepareOfficeAssets(
  onProgress: (progress: OfficeDownloadProgress) => void,
  signal?: AbortSignal,
  profile: "editor" | "converter" = "editor",
) {
  if (!("caches" in window)) throw new Error("cache-unavailable");
  const cache = await caches.open(`worklazy-office-${OFFICE_ASSET_VERSION}`);
  const baseUrl = officeAssetBaseUrl();
  const assets = profile === "editor" ? OFFICE_ASSETS : OFFICE_CORE_ASSETS;
  const downloadBytes = profile === "editor" ? OFFICE_DOWNLOAD_BYTES : OFFICE_CORE_DOWNLOAD_BYTES;
  let completedBytes = 0;
  for (let index = 0; index < assets.length; index += 1) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
    const asset = assets[index];
    const url = new URL(asset.name, baseUrl).href;
    const cached = await cache.match(url);
    if (cached && Number(cached.headers.get("x-worklazy-office-size")) === asset.size) {
      completedBytes += asset.size;
      onProgress({ loaded: completedBytes, total: downloadBytes, fileNumber: index + 1, fileCount: assets.length, cached: true });
      continue;
    }
    if (cached) await cache.delete(url);
    if ("chunked" in asset && asset.chunked) {
      let bytes: Uint8Array;
      try {
        ({ bytes } = await fetchChunkedAssetBytes(new URL(`${asset.name}.parts.json`, baseUrl).href, {
          signal,
          cache: "no-store",
          expectedBytes: asset.size,
          expectedSha256: asset.sha256,
          onProgress: ({ loaded }) => onProgress({
            loaded: Math.min(downloadBytes, completedBytes + loaded),
            total: downloadBytes,
            fileNumber: index + 1,
            fileCount: assets.length,
            cached: false,
          }),
        }));
      } catch (error) {
        if (typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError") throw error;
        if (error instanceof ChunkedAssetError) throw new Error("asset-download-failed");
        throw error;
      }
      await cache.put(url, new Response(bytes as unknown as BlobPart, {
        status: 200,
        headers: {
          "Content-Type": asset.mimeType,
          "Content-Length": String(asset.size),
          "x-worklazy-office-size": String(asset.size),
        },
      }));
    } else {
      const response = await fetch(url, { cache: "no-store", signal });
      if (!response.ok || !response.body) throw new Error("asset-download-failed");
      const cacheHeaders = new Headers(response.headers);
      cacheHeaders.set("x-worklazy-office-size", String(asset.size));
      const cachedResponse = new Response(response.clone().body, {
        status: response.status,
        statusText: response.statusText,
        headers: cacheHeaders,
      });
      const cacheWrite = cache.put(url, cachedResponse);
      const reader = response.body.getReader();
      let currentBytes = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          currentBytes += value.byteLength;
          onProgress({
            loaded: Math.min(downloadBytes, completedBytes + currentBytes),
            total: downloadBytes,
            fileNumber: index + 1,
            fileCount: assets.length,
            cached: false,
          });
        }
        await cacheWrite;
        if (currentBytes !== asset.size) {
          await cache.delete(url);
          throw new Error("asset-download-failed");
        }
      } catch (reason) {
        await cacheWrite.catch(() => undefined);
        await cache.delete(url);
        throw reason;
      }
    }
    completedBytes += asset.size;
  }
  return baseUrl;
}
