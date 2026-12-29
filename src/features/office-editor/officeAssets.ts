export const OFFICE_ASSET_VERSION = "2026-10-07";

export const OFFICE_CORE_ASSETS = [
  { name: "soffice.js", size: 858124 },
  { name: "soffice.wasm", size: 161667499, chunked: true, sha256: "9ebd9a487e849a24b9c69f843ebdb451709c27b7722c010e36846433474a5bd4", mimeType: "application/wasm" },
  { name: "soffice.data", size: 99520604, chunked: true, sha256: "3dab0a5448e599dccc1b1e69f4f86ea9eb30777c3f1ed7b9c386a5f4163e361c", mimeType: "application/octet-stream" },
  { name: "soffice.data.js.metadata", size: 215180 },
  { name: "zeta.js", size: 42946 },
  { name: "office_thread.js", size: 4533 },
] as const;

export const OFFICE_EDITOR_FONT_ASSETS = [
  { name: "NanumGothic-Regular.ttf", size: 2054744 },
] as const;

export const OFFICE_ASSETS = [...OFFICE_CORE_ASSETS, ...OFFICE_EDITOR_FONT_ASSETS] as const;

export const OFFICE_DOWNLOAD_BYTES = OFFICE_ASSETS.reduce((sum, asset) => sum + asset.size, 0);
export const OFFICE_CORE_DOWNLOAD_BYTES = OFFICE_CORE_ASSETS.reduce((sum, asset) => sum + asset.size, 0);

export function officeAssetBaseUrl() {
  return new URL(
    `vendor/zetaoffice/${OFFICE_ASSET_VERSION}/`,
    new URL(import.meta.env.BASE_URL, window.location.origin),
  ).href;
}
