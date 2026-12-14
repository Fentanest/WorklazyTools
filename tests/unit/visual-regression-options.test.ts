import assert from "node:assert/strict";
import test from "node:test";

import {
  buildVisualStateDistribution,
  evaluateBaselineSet,
  filterVisualScenarios,
  parseVisualOnly,
  resolveVisualConcurrency,
  selectUnexpectedBaselines,
} from "../visual-regression-options.mjs";

const scenarios = [
  { scenarioId: "excel-compare-empty--initial", routeId: "excel-compare-empty", toolId: "excel-compare" },
  { scenarioId: "excel-compare-empty--bottom", routeId: "excel-compare-empty", toolId: "excel-compare" },
  { scenarioId: "document-compare-empty--initial", routeId: "document-compare-empty", toolId: "document-compare" },
];

test("visual concurrency uses a bounded half-CPU default and supports an explicit override", () => {
  assert.deepEqual(resolveVisualConcurrency(undefined, 16), {
    value: 4,
    source: "cpu-default",
    availableCpuCount: 16,
  });
  assert.equal(resolveVisualConcurrency(undefined, 2).value, 1);
  assert.equal(resolveVisualConcurrency(" 6 ", 16).value, 6);
  assert.throws(() => resolveVisualConcurrency("0", 16), /VISUAL_CONCURRENCY/);
  assert.throws(() => resolveVisualConcurrency("many", 16), /VISUAL_CONCURRENCY/);
});

test("VISUAL_ONLY accepts comma-separated scenario, route, and tool identifiers", () => {
  const terms = parseVisualOnly("excel-compare, document-compare-empty--initial,excel-compare");
  assert.deepEqual(terms, ["excel-compare", "document-compare-empty--initial"]);
  assert.deepEqual(filterVisualScenarios(scenarios, terms), scenarios);
  assert.equal(filterVisualScenarios(scenarios, parseVisualOnly("excel-compare-empty")).length, 2);
  assert.equal(filterVisualScenarios(scenarios, parseVisualOnly(undefined)), scenarios);
  assert.throws(() => filterVisualScenarios(scenarios, ["missing-tool"]), /missing-tool/);
});

test("QA state distribution counts capture profiles by state type and exact state id", () => {
  const distribution = buildVisualStateDistribution([
    { stateType: "initial", stateId: "initial", profiles: [{}, {}] },
    { stateType: "bottom", stateId: "bottom", profiles: [{}, {}] },
    { stateType: "interaction", stateId: "interaction-result", profiles: [{}] },
  ]);
  assert.deepEqual(distribution, {
    stateTypes: { bottom: 2, initial: 2, interaction: 1 },
    stateIds: { bottom: 2, initial: 2, "interaction-result": 1 },
  });
});

const fullExpected = [
  "excel-compare-empty__initial__ko__light__desktop.png",
  "excel-compare-empty__bottom__ko__dark__mobile.png",
  "document-compare-empty__initial__ko__light__desktop.png",
];

test("a full visual run judges the whole baseline set", () => {
  const actual = [
    "excel-compare-empty__initial__ko__light__desktop.png",
    "orphan__state__ko__light__desktop.png",
  ];
  assert.deepEqual(evaluateBaselineSet({ actual, expected: fullExpected, fullExpected }), {
    missing: [
      "document-compare-empty__initial__ko__light__desktop.png",
      "excel-compare-empty__bottom__ko__dark__mobile.png",
    ],
    unexpected: ["orphan__state__ko__light__desktop.png"],
  });
  assert.deepEqual(selectUnexpectedBaselines({ actual, fullExpected }), ["orphan__state__ko__light__desktop.png"]);
});

test("a tool-filtered visual run ignores baselines owned by other tools", () => {
  const actual = [
    "excel-compare-empty__initial__ko__light__desktop.png",
    "document-compare-empty__initial__ko__light__desktop.png",
    "stale-other-tool__state__ko__light__desktop.png",
  ];
  const scopedRouteIds = new Set(["excel-compare-empty"]);
  assert.deepEqual(evaluateBaselineSet({
    actual,
    expected: ["excel-compare-empty__initial__ko__light__desktop.png"],
    fullExpected,
    scopedRouteIds,
  }), { missing: [], unexpected: [] });
});

test("a single-scenario visual run does not flag uncaptured siblings of the same route", () => {
  const actual = [...fullExpected];
  assert.deepEqual(evaluateBaselineSet({
    actual,
    expected: ["excel-compare-empty__initial__ko__light__desktop.png"],
    fullExpected,
    scopedRouteIds: new Set(["excel-compare-empty"]),
  }), { missing: [], unexpected: [] });
});

test("a partial visual run still reports missing captures and orphan files inside its scope", () => {
  const actual = [
    "excel-compare-empty__bottom__ko__dark__mobile.png",
    "excel-compare-empty__interaction-removed__ko__light__desktop.png",
    "document-compare-empty__initial__ko__light__desktop.png",
  ];
  const scopedRouteIds = new Set(["excel-compare-empty"]);
  assert.deepEqual(evaluateBaselineSet({
    actual,
    expected: ["excel-compare-empty__initial__ko__light__desktop.png"],
    fullExpected,
    scopedRouteIds,
  }), {
    missing: ["excel-compare-empty__initial__ko__light__desktop.png"],
    unexpected: ["excel-compare-empty__interaction-removed__ko__light__desktop.png"],
  });
  assert.deepEqual(selectUnexpectedBaselines({ actual, fullExpected, scopedRouteIds }), [
    "excel-compare-empty__interaction-removed__ko__light__desktop.png",
  ]);
});
