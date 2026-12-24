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
