export const CANONICAL_PRODUCTION_HOST = "worklazy.net";
const LOCAL_QA_HOST_PATTERN = /^(?:localhost|127\.0\.0\.1|\[::1\])$/;

export const isLocalQaBuild = typeof import.meta.env === "object" && import.meta.env.VITE_LOCAL_QA === "1";

declare global {
  interface Window { __WORKLAZY_MOCK_PROVIDERS__?: boolean }
}

export function isCanonicalProductionHost(hostname: string): boolean {
  return hostname.trim().toLowerCase() === CANONICAL_PRODUCTION_HOST;
}

export function isLocalQaHost(hostname: string): boolean {
  return LOCAL_QA_HOST_PATTERN.test(hostname.trim().toLowerCase());
}

export function isThirdPartyBlockedForHost(
  hostname: string,
  options: { localQaBuild?: boolean; mockProviders?: boolean } = {},
): boolean {
  if (options.localQaBuild === true) return true;
  if (isCanonicalProductionHost(hostname)) return false;
  if (isLocalQaHost(hostname) && options.mockProviders === true) return false;
  return true;
}

export function isThirdPartyBlockedForQa(): boolean {
  return isThirdPartyBlockedForHost(window.location.hostname, {
    localQaBuild: isLocalQaBuild,
    mockProviders: window.__WORKLAZY_MOCK_PROVIDERS__ === true,
  });
}
