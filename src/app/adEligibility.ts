type EligibilitySource = "routeError" | "routePending" | "folioTraceUnpublished" | "marketCalendarUnpublished";

const eligibilityFlags = new Set<EligibilitySource>();
const eligibilityEvent = "wl-ad-eligibility-changed";

export function setAdIneligible(source: EligibilitySource, ineligible: boolean) {
  const before = eligibilityFlags.size > 0;
  if (ineligible) {
    eligibilityFlags.add(source);
  } else {
    eligibilityFlags.delete(source);
  }
  const after = eligibilityFlags.size > 0;
  if (before !== after) {
    window.dispatchEvent(new Event(eligibilityEvent));
  }
}

export function isAdIneligible() {
  return eligibilityFlags.size > 0;
}

export function subscribeAdEligibility(onChange: () => void) {
  window.addEventListener(eligibilityEvent, onChange);
  return () => window.removeEventListener(eligibilityEvent, onChange);
}

export function readAdContent(main: Pick<HTMLElement, "querySelector">) {
  const contentReady = !main.querySelector(".tool-route-loading, [data-route-error]");
  const terminalIneligible = Boolean(main.querySelector('[data-testid="document-expired-result"], [data-ad-unavailable]'));
  const adEligible = contentReady && !terminalIneligible && !main.querySelector("[data-ad-paused]")
    && Boolean(main.querySelector('[data-ad-content-ready="true"]'));
  return { contentReady, terminalIneligible, adEligible };
}
