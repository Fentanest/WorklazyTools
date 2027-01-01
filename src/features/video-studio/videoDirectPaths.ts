import { VIDEO_DIRECT_PATHS } from "./videoDirectPathsConfig.mjs";

export { VIDEO_DIRECT_PATHS };
export type VideoDirectPath = (typeof VIDEO_DIRECT_PATHS)[number];
export function isVideoDirectPath(pathname: string, baseUrl = "/") {
  const base = baseUrl.replace(/\/+$/, "");
  const withoutBase = base && (pathname === base || pathname.startsWith(`${base}/`)) ? pathname.slice(base.length) : pathname;
  const normalized = withoutBase.replace(/^\/(ko|en)(?=\/|$)/, "").replace(/\/+$/, "") || "/";
  return VIDEO_DIRECT_PATHS.some(path => path === normalized);
}
export function videoParentAssetUrl(pathname: string, baseUrl: string, origin: string, relativeAsset: string) {
  const base = new URL(baseUrl, origin).pathname.replace(/\/?$/, "/");
  const relative = pathname.startsWith(base) ? pathname.slice(base.length) : pathname.replace(/^\//, "");
  const language = relative.match(/^(ko|en)(?:\/|$)/)?.[1];
  return new URL(`${base}${language ? `${language}/` : ""}tools/video-studio/${relativeAsset}`, origin);
}
