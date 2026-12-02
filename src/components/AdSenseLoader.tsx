import { useEffect, useLayoutEffect } from "react";
import { isThirdPartyBlockedForQa } from "./localQa";
import { isAdIneligible } from "../app/adEligibility";

const ADSENSE_CLIENT = "ca-pub-8940087269746960";

declare global {
  interface Window { adsbygoogle?: unknown[] & { pauseAdRequests?: number }; }
}

export function AdSenseLoader({ ready, terminalIneligible = false }: { ready: boolean; terminalIneligible?: boolean }) {
  useLayoutEffect(() => {
    const script = document.querySelector("script[data-worklazy-adsense]");
    if (!script) return;
    // Google's documented request pause prevents new Auto Ads requests while
    // a route is still preparing. It does not remove an already-rendered ad.
    const queue = (window.adsbygoogle ??= []);
    queue.pauseAdRequests = ready && !isAdIneligible() ? 0 : 1;
    if (terminalIneligible) window.location.replace(window.location.href);
  }, [ready, terminalIneligible]);

  useLayoutEffect(() => () => {
    // The provider script may outlive the shell during an alias redirect.
    if (document.querySelector("script[data-worklazy-adsense]")) (window.adsbygoogle ??= []).pauseAdRequests = 1;
  }, []);

  useEffect(() => {
    const ineligible = isAdIneligible();
    if (!import.meta.env.PROD || isThirdPartyBlockedForQa() || !ready || ineligible || document.querySelector("script[data-worklazy-adsense]")) return;
    const script = document.createElement("script");
    script.async = true;
    script.crossOrigin = "anonymous";
    script.dataset.worklazyAdsense = "true";
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
    document.head.appendChild(script);
  }, [ready]);

  return null;
}
