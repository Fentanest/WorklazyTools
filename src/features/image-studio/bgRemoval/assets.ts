import manifest from './model.manifest.json' with { type: 'json' };
import { BgRemovalError, cancelled } from './errors.ts';
export type BgMode = 'person' | 'product';
export interface AssetPart { url: string; bytes: number; sha256: string }
export interface Asset { id: string; url: string; bytes: number; sha256: string; parts?: AssetPart[] }
export interface VerifiedAsset { asset: Asset; buffer: ArrayBuffer; source: 'cache' | 'network' }
export interface AssetPlan { assets: Asset[]; cached: Map<string, VerifiedAsset>; cache: Cache | null; missingBytes: number; cacheFailed: boolean }
export const CACHE_NAME = manifest.cacheName;
export { manifest };
interface ManifestAsset {
  id: string; url: string; bytes: number; sha256: string;
  parts?: readonly { file: string; bytes: number; sha256: string }[];
}
function resolveAsset(item: ManifestAsset, baseUrl: string): Asset {
  const url = new URL(item.url, baseUrl).href;
  const asset: Asset = { id: item.id, bytes: item.bytes, sha256: item.sha256, url };
  if (item.parts?.length && item.parts.reduce((sum, part) => sum + part.bytes, 0) === item.bytes) {
    asset.parts = item.parts.map(part => ({ url: new URL(part.file, url).href, bytes: part.bytes, sha256: part.sha256 }));
  }
  return asset;
}
export function assetsFor(mode: BgMode, baseUrl: string): Asset[] {
  const model = manifest.models.find(item => item.id === mode)!;
  const runtime = manifest.runtimes.find(item => item.id === model.runtime)!;
  return [model, runtime].map(item => resolveAsset(item as ManifestAsset, baseUrl));
}
export async function sha256(data: ArrayBuffer | Uint8Array): Promise<string> {
  const view = data instanceof Uint8Array ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', view)), b => b.toString(16).padStart(2, '0')).join('');
}
export async function verifyAsset(buffer: ArrayBuffer, asset: Pick<Asset, 'id' | 'url' | 'bytes' | 'sha256'>): Promise<void> {
  if (buffer.byteLength !== asset.bytes || await sha256(buffer) !== asset.sha256) throw new BgRemovalError('bg-model-integrity');
}
export async function prepareAssets(assets: Asset[], storage: CacheStorage | null, signal?: AbortSignal): Promise<AssetPlan> {
  const plan: AssetPlan = { assets, cached: new Map(), cache: null, missingBytes: 0, cacheFailed: !storage };
  try { plan.cache = await storage?.open(CACHE_NAME) ?? null; } catch { plan.cacheFailed = true; }
  for (const asset of assets) {
    cancelled(signal);
    try {
      const response = await plan.cache?.match(asset.url);
      if (response) {
        const buffer = await response.arrayBuffer();
        try { await verifyAsset(buffer, asset); plan.cached.set(asset.id, { asset, buffer, source: 'cache' }); }
        catch { await plan.cache?.delete(asset.url); }
      }
    } catch { plan.cacheFailed = true; }
    if (!plan.cached.has(asset.id)) plan.missingBytes += asset.bytes;
  }
  cancelled(signal); return plan;
}
export async function acquireAssets(plan: AssetPlan, signal: AbortSignal, onProgress: (id: string, current: number, total: number) => void,
  onCacheFailure: () => void, fetcher: typeof fetch = fetch): Promise<VerifiedAsset[]> {
  const verified: VerifiedAsset[] = [];
  if (plan.cacheFailed) onCacheFailure();
  for (const asset of plan.assets) {
    cancelled(signal);
    const cached = plan.cached.get(asset.id);
    if (cached) { verified.push(cached); continue; }
    let buffer: ArrayBuffer;
    try {
      // The manifest pins the exact length. Copy each chunk into its final
      // allocation immediately instead of retaining a second model-sized list.
      const bytes = new Uint8Array(asset.bytes);
      let length = 0;
      if (asset.parts?.length) {
        for (const part of asset.parts) {
          cancelled(signal);
          const partStart = length;
          let partLoaded = 0;
          const response = await fetcher(part.url, { signal, credentials: 'omit', cache: 'no-store', redirect: 'error' });
          if (!response.ok || !response.body) throw new BgRemovalError('bg-model-fetch-failed');
          const reader = response.body.getReader();
          try {
            while (true) {
              cancelled(signal); const { done, value } = await reader.read(); if (done) break;
              if (value.byteLength > part.bytes - partLoaded || value.byteLength > bytes.byteLength - length) {
                throw new BgRemovalError('bg-model-integrity');
              }
              bytes.set(value, length); length += value.byteLength; partLoaded += value.byteLength;
              onProgress(asset.id, length, asset.bytes);
            }
          } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
          if (partLoaded !== part.bytes) throw new BgRemovalError('bg-model-integrity');
          if (await sha256(bytes.subarray(partStart, partStart + part.bytes)) !== part.sha256) {
            throw new BgRemovalError('bg-model-integrity');
          }
        }
      } else {
        const response = await fetcher(asset.url, { signal, credentials: 'omit', cache: 'no-store', redirect: 'error' });
        if (!response.ok || !response.body) throw new BgRemovalError('bg-model-fetch-failed');
        const reader = response.body.getReader();
        try {
          while (true) {
            cancelled(signal); const { done, value } = await reader.read(); if (done) break;
            if (value.byteLength > bytes.byteLength - length) throw new BgRemovalError('bg-model-integrity');
            bytes.set(value, length); length += value.byteLength;
            onProgress(asset.id, length, asset.bytes);
          }
        } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      }
      // A zero-filled tail must never make a short response look complete.
      if (length !== asset.bytes) throw new BgRemovalError('bg-model-integrity');
      buffer = bytes.buffer;
    } catch (error) {
      cancelled(signal);
      throw error instanceof BgRemovalError ? error : new BgRemovalError('bg-model-fetch-failed');
    }
    cancelled(signal); await verifyAsset(buffer, asset); cancelled(signal);
    // Response snapshots its BufferSource body. Its owned bytes survive the
    // later transfer to the worker; an explicit slice adds another whole copy.
    try { await plan.cache?.put(asset.url, new Response(buffer, { headers: { 'Content-Type': 'application/octet-stream' } })); }
    catch { onCacheFailure(); }
    cancelled(signal); verified.push({ asset, buffer, source: 'network' });
  }
  return verified;
}
