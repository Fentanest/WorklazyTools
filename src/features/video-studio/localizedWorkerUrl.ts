/**
 * Strategy A shares one worker bundle under <base>tools/video-studio/workers/,
 * so localized pages must not request /ko|en-scoped copies.
 */
export function localizedVideoWorkerUrl(sourceUrl: string) {
  const source = new URL(sourceUrl, window.location.origin);
  const basePath = new URL(import.meta.env.BASE_URL, window.location.origin).pathname;
  const marker = "tools/video-studio/workers/";
  const markerIndex = source.pathname.indexOf(marker);
  if (markerIndex >= 0) {
    source.pathname = `${basePath}${source.pathname.slice(markerIndex)}`;
  }
  return source;
}
