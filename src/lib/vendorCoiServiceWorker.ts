export async function ensureVendorCoiServiceWorker(baseUrl: string, probeUrl?: string): Promise<void> {
  if (typeof window === "undefined" || !window.crossOriginIsolated || !("serviceWorker" in navigator)) {
    return;
  }
  if (probeUrl) {
    try {
      const probe = await fetch(probeUrl, {
        method: "HEAD",
        cache: "no-store",
        headers: { "x-worklazy-coi-probe": "1" },
      });
      if (probe.headers.get("cross-origin-embedder-policy")?.trim()) {
        return;
      }
    } catch {
      // Proceed to vendor service worker registration when the header probe fails.
    }
  }
  try {
    const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    const resolvedBase = new URL(normalizedBase, window.location.origin);
    const scriptUrl = new URL("vendor/coi-serviceworker.js", resolvedBase).href;
    const scope = new URL("vendor/", resolvedBase).pathname;
    await new Promise<void>((resolve) => {
      let settled = false;
      const tracked = new Set<ServiceWorker>();
      let registrationRef: ServiceWorkerRegistration | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        for (const worker of tracked) {
          worker.removeEventListener("statechange", onStateChange);
        }
        tracked.clear();
        registrationRef?.removeEventListener("updatefound", onUpdateFound);
        resolve();
      };
      const timer = window.setTimeout(finish, 5_000);
      const onStateChange = () => {
        if (registrationRef?.active?.state === "activated") {
          finish();
          return;
        }
        for (const worker of tracked) {
          if (worker.state === "activated") {
            finish();
            return;
          }
        }
        const hasPending = Boolean(
          registrationRef?.active || registrationRef?.waiting || registrationRef?.installing,
        );
        if (!hasPending && [...tracked].every((worker) => worker.state === "redundant")) {
          finish();
        }
      };
      const watchWorker = (worker: ServiceWorker | null | undefined) => {
        if (!worker || tracked.has(worker)) return;
        if (worker.state === "activated") {
          finish();
          return;
        }
        tracked.add(worker);
        worker.addEventListener("statechange", onStateChange);
      };
      const onUpdateFound = () => {
        watchWorker(registrationRef?.installing);
      };
      navigator.serviceWorker.register(scriptUrl, { scope }).then((registration) => {
        if (settled) return;
        registrationRef = registration;
        if (registration.active?.state === "activated") {
          finish();
          return;
        }
        registration.addEventListener("updatefound", onUpdateFound);
        watchWorker(registration.active);
        watchWorker(registration.waiting);
        watchWorker(registration.installing);
      }, finish);
    });
  } catch {
    // Registration is best-effort on static hosts without response header rules.
  }
}
