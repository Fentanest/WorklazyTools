export interface VideoFfmpegRuntimePaths {
  baseURL: string;
  classWorkerURL: string;
  singleCoreURL: string;
  singleWasmURL: string;
  multiCoreURL: string;
  multiWasmURL: string;
  multiWorkerURL: string;
}

export interface VideoFfmpegRuntimeUrls {
  primary: VideoFfmpegRuntimePaths;
  legacy: VideoFfmpegRuntimePaths;
}

export function resolveVideoFfmpegRuntimeLanguage(baseUrl: string, pathname: string): "ko" | "en" | undefined {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const match = pathname.match(new RegExp(`^${escapeRegExp(normalizedBase)}(ko|en)(?:/|$)`));
  return match?.[1] === "en" ? "en" : match?.[1] === "ko" ? "ko" : undefined;
}

/**
 * Strategy A resolves the shared single-core runtime first (`vendor/ffmpeg-audio/`)
 * and keeps the localized legacy runtime only as a fallback path.
 */
export function resolveVideoFfmpegRuntimeUrls(baseUrl: string, origin: string, pathname: string): VideoFfmpegRuntimeUrls {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const language = resolveVideoFfmpegRuntimeLanguage(normalizedBase, pathname);
  const primaryRoot = new URL(`${normalizedBase}vendor/ffmpeg-audio/`, origin);
  const legacyRoot = new URL(`${normalizedBase}${language ? `${language}/` : ""}tools/video-studio/runtime/`, origin);
  return {
    primary: runtimePaths(primaryRoot),
    legacy: runtimePaths(legacyRoot),
  };
}

function runtimePaths(root: URL): VideoFfmpegRuntimePaths {
  return {
    baseURL: root.href,
    classWorkerURL: new URL("ffmpeg-worker.js", root).href,
    singleCoreURL: new URL("single/ffmpeg-core.js", root).href,
    singleWasmURL: new URL("single/ffmpeg-core.wasm", root).href,
    multiCoreURL: new URL("multi/ffmpeg-core.js", root).href,
    multiWasmURL: new URL("multi/ffmpeg-core.wasm", root).href,
    multiWorkerURL: new URL("multi/ffmpeg-core.worker.js", root).href,
  };
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
