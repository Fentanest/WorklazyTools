const MAX_VISUAL_CONCURRENCY = 32;

export function resolveVisualConcurrency(rawValue, availableCpuCount) {
  if (!Number.isInteger(availableCpuCount) || availableCpuCount < 1) {
    throw new Error(`Available CPU count must be a positive integer, received ${availableCpuCount}.`);
  }

  const defaultValue = Math.max(1, Math.min(4, Math.floor(availableCpuCount / 2)));
  if (rawValue === undefined || rawValue.trim() === "") {
    return Object.freeze({ value: defaultValue, source: "cpu-default", availableCpuCount });
  }
  if (!/^\d+$/.test(rawValue.trim())) {
    throw new Error(`VISUAL_CONCURRENCY must be an integer from 1 to ${MAX_VISUAL_CONCURRENCY}, received ${rawValue}.`);
  }
  const value = Number.parseInt(rawValue, 10);
  if (value < 1 || value > MAX_VISUAL_CONCURRENCY) {
    throw new Error(`VISUAL_CONCURRENCY must be an integer from 1 to ${MAX_VISUAL_CONCURRENCY}, received ${rawValue}.`);
  }
  return Object.freeze({ value, source: "environment", availableCpuCount });
}

export function parseVisualOnly(rawValue) {
  if (rawValue === undefined || rawValue.trim() === "") return Object.freeze([]);
  const terms = [...new Set(rawValue.split(",").map((term) => term.trim()).filter(Boolean))];
  if (terms.length === 0) throw new Error("VISUAL_ONLY must contain at least one scenarioId, routeId, or toolId.");
  return Object.freeze(terms);
}

export function filterVisualScenarios(scenarios, terms) {
  if (terms.length === 0) return scenarios;
  const unknownTerms = terms.filter((term) => !scenarios.some((scenario) => (
    scenario.scenarioId === term || scenario.routeId === term || scenario.toolId === term
  )));
  if (unknownTerms.length > 0) {
    throw new Error(`VISUAL_ONLY did not match a scenarioId, routeId, or toolId: ${unknownTerms.join(", ")}.`);
  }
  const termSet = new Set(terms);
  return scenarios.filter((scenario) => (
    termSet.has(scenario.scenarioId) || termSet.has(scenario.routeId) || termSet.has(scenario.toolId)
  ));
}

// A partial run (VISUAL_ONLY / basis-only mode) cannot judge the whole
// checked-in baseline set: other tools legitimately hold scenarios that this
// run does not capture. Scope the completeness check to the selected routes
// and only treat extras under those routes as orphans.
const scopedPrefixes = (scopedRouteIds) => [...scopedRouteIds].map((routeId) => `${routeId}__`);

export function evaluateBaselineSet({ actual, expected, fullExpected, scopedRouteIds = null }) {
  const actualSet = new Set(actual);
  if (!scopedRouteIds) {
    const fullExpectedSet = new Set(fullExpected);
    return Object.freeze({
      missing: fullExpected.filter((name) => !actualSet.has(name)).sort(),
      unexpected: actual.filter((name) => !fullExpectedSet.has(name)).sort(),
    });
  }
  const prefixes = scopedPrefixes(scopedRouteIds);
  const fullExpectedSet = new Set(fullExpected);
  return Object.freeze({
    missing: expected.filter((name) => !actualSet.has(name)).sort(),
    unexpected: actual
      .filter((name) => prefixes.some((prefix) => name.startsWith(prefix)) && !fullExpectedSet.has(name))
      .sort(),
  });
}

export function selectUnexpectedBaselines({ actual, fullExpected, scopedRouteIds = null }) {
  if (!scopedRouteIds) {
    const fullExpectedSet = new Set(fullExpected);
    return actual.filter((name) => !fullExpectedSet.has(name)).sort();
  }
  const prefixes = scopedPrefixes(scopedRouteIds);
  const fullExpectedSet = new Set(fullExpected);
  return actual
    .filter((name) => prefixes.some((prefix) => name.startsWith(prefix)) && !fullExpectedSet.has(name))
    .sort();
}

export function buildVisualStateDistribution(scenarios) {
  const stateTypes = new Map();
  const stateIds = new Map();
  for (const scenario of scenarios) {
    const captures = scenario.profiles.length;
    stateTypes.set(scenario.stateType, (stateTypes.get(scenario.stateType) ?? 0) + captures);
    stateIds.set(scenario.stateId, (stateIds.get(scenario.stateId) ?? 0) + captures);
  }
  const sortedObject = (counts) => Object.fromEntries([...counts].sort(([left], [right]) => left.localeCompare(right)));
  return Object.freeze({
    stateTypes: Object.freeze(sortedObject(stateTypes)),
    stateIds: Object.freeze(sortedObject(stateIds)),
  });
}
