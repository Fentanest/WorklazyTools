import assert from "node:assert/strict";
import test from "node:test";

import { availableToolRoutes, expectedToolIds } from "../tool-registry-routes.mjs";
import { visualRegressionConfig } from "../visual-regression.config.mjs";
import { VIDEO_STUDIO_PUBLIC } from "../../src/app/publicService.ts";
import {
  interactionCoveredToolIds,
  interactionNotApplicableReasons,
  qaCaptureScenarios,
  visualRegressionScenarios,
} from "../visual-regression.scenarios.mjs";

test("visual regression scenario manifest covers every available tool and state contract", () => {
  assert.equal(availableToolRoutes.length, expectedToolIds.length);
  const availableToolIds = new Set(availableToolRoutes.map(({ toolId }) => toolId));
  assert.equal(availableToolIds.size, expectedToolIds.length);
  assert.equal(availableToolIds.has("video-studio"), VIDEO_STUDIO_PUBLIC, "Video Studio visual route must follow its publication flag");

  const requiredFields = [
    "scenarioId",
    "routeId",
    "stateId",
    "profiles",
    "profileReductionReason",
    "fixture",
    "actions",
    "readySelector",
    "assertSelector",
    "bottomTargetSelector",
    "localeNotApplicableReason",
  ];
  const supportedActionTypes = new Set([
    "assert-path",
    "assert-scroll-overflow",
    "assert-truncated",
    "click",
    "click-option",
    "scroll-bottom",
    "scroll-into-view",
    "scan-canvas-qr",
    "replace-text",
    "select",
    "select-index",
    "upload",
    "wait",
    "wait-enabled",
    "wait-canvas",
    "wait-image",
    "wait-stable-canvas",
    "wait-value-includes",
    "wait-shadow-canvas",
  ]);
  for (const scenario of visualRegressionScenarios) {
    for (const field of requiredFields) assert.ok(Object.hasOwn(scenario, field), `${scenario.scenarioId} is missing ${field}`);
    assert.ok(scenario.profiles.length > 0, `${scenario.scenarioId} has no profiles`);
    assert.ok(scenario.profileReductionReason, `${scenario.scenarioId} has no profile reduction reason`);
    assert.ok(Array.isArray(scenario.actions), `${scenario.scenarioId} actions must be an array`);
    assert.ok(scenario.actions.every(({ type }) => supportedActionTypes.has(type)), `${scenario.scenarioId} uses an unsupported action`);
  }

  const toolScenarios = visualRegressionScenarios.filter(({ kind }) => kind === "tool");
  const initialToolIds = new Set(toolScenarios.filter(({ stateType }) => stateType === "initial").map(({ toolId }) => toolId));
  const bottomScenarios = toolScenarios.filter(({ stateType }) => stateType === "bottom");
  const bottomToolIds = new Set(bottomScenarios.map(({ toolId }) => toolId));
  assert.deepEqual(initialToolIds, availableToolIds);
  assert.deepEqual(bottomToolIds, availableToolIds);
  assert.equal(bottomScenarios.length, expectedToolIds.length + 1);
  assert.deepEqual(bottomScenarios.filter(({ toolId }) => toolId === "text-tools").map(({ path }) => path), [
    "/tools/text-tools",
    "/tools/text-tools/?tab=merge",
  ]);
  assert.ok(bottomScenarios.every(({ profiles }) => profiles.every(({ viewport }) => viewport === "mobile")));
  assert.ok(bottomScenarios.every(({ bottomTargetSelector }) => Boolean(bottomTargetSelector)));

  const interactionToolIds = new Set(toolScenarios.filter(({ stateType }) => stateType === "interaction").map(({ toolId }) => toolId));
  assert.deepEqual(interactionToolIds, new Set(interactionCoveredToolIds));
  assert.deepEqual(
    new Set([...interactionToolIds, ...Object.keys(interactionNotApplicableReasons)]),
    availableToolIds,
  );

  const hwpScenarios = toolScenarios.filter(({ toolId }) => toolId === "hwp-editor");
  assert.deepEqual(hwpScenarios.map(({ stateType }) => stateType), ["initial", "bottom", "interaction"]);
  for (const scenario of hwpScenarios) {
    assert.deepEqual(new Set(scenario.profiles.map(({ locale }) => locale)), new Set(["ko", "en"]));
    assert.equal(scenario.localeNotApplicableReason, null);
  }
  assert.ok(!visualRegressionScenarios.some(({ stateType, toolId }) => stateType === "redirect" && toolId === "hwp-editor"));

  const names = visualRegressionScenarios.flatMap((scenario) => scenario.profiles.map((profile) => (
    `${scenario.routeId}__${scenario.stateId}__${profile.locale}__${profile.theme}__${profile.viewport}.png`
  )));
  assert.equal(new Set(names).size, names.length, "stateId must prevent scenario captures from overwriting each other");
  // Measured merged scenarios: calendar +6, comparison tools +21, HWP English net +3.
  assert.equal(names.length, VIDEO_STUDIO_PUBLIC ? 328 : 320);
  const calendarScenarios = toolScenarios.filter(({ toolId }) => toolId === "market-calendar");
  assert.deepEqual(calendarScenarios.map(({ stateType }) => stateType), ["initial", "bottom"]);
  assert.ok(calendarScenarios.every(({ readySelector, assertSelector }) => (
    readySelector === "[data-tool-page='market-calendar']" && assertSelector === readySelector
  )));
  assert.equal(calendarScenarios.find(({ stateType }) => stateType === "bottom")?.bottomTargetSelector, "[data-tool-page='market-calendar'] > :last-child");
  assert.equal(visualRegressionScenarios.filter(({ toolId }) => toolId === "text-compare").flatMap(({ profiles }) => profiles).length, 7);
  assert.equal(visualRegressionScenarios.filter(({ toolId }) => toolId === "product-banner").flatMap(({ profiles }) => profiles).length, 7);
  // Pinned scope additions (not copied historical totals): 4 desktop-1920
  // captures and 4 mint-family captures; unpublished video captures are excluded.
  assert.deepEqual(
    [
      "home-default__initial__ko__light__desktop-1920.png",
      "tools-media-filter__initial__ko__light__desktop-1920.png",
      "document-compare-empty__interaction-hwp-result__ko__light__desktop-1920.png",
      "pdf-finish-watermark__interaction__ko__light__desktop-1920.png",
      "home-default__initial__ko__light-mint__desktop.png",
      "home-default__initial__en__dark-mint__desktop.png",
      "tools-media-filter__initial__ko__light-mint__desktop.png",
      "tools-media-filter__initial__en__dark-mint__desktop.png",
    ].filter((name) => !names.includes(name)),
    [],
  );
  assert.equal(qaCaptureScenarios.length, VIDEO_STUDIO_PUBLIC ? 111 : 107);
  assert.equal(qaCaptureScenarios.flatMap(({ profiles }) => profiles).length, VIDEO_STUDIO_PUBLIC ? 888 : 856);
  for (const toolId of ["image-compare", "folder-compare"]) assert.deepEqual(qaCaptureScenarios.filter(item => item.toolId === toolId).map(({ stateType }) => stateType), ["initial", "bottom", "interaction"]);
  assert.deepEqual(qaCaptureScenarios.filter(({ toolId }) => toolId === "text-compare").map(({ stateType }) => stateType), ["initial", "bottom", "interaction"]);
  const b1QaScenarios = qaCaptureScenarios.filter(({ toolId, path }) => [
    "text-formatter", "work-calculator", "payroll-calculator", "security-tools", "image-privacy", "text-tools",
  ].includes(toolId) && !path.endsWith("?tab=merge"));
  assert.equal(b1QaScenarios.length, 18);
  assert.equal(b1QaScenarios.flatMap(({ profiles }) => profiles).length, 144);
  assert.deepEqual(new Set(b1QaScenarios.map(({ stateType }) => stateType)), new Set(["initial", "bottom", "interaction"]));
  const b6QaScenarios = qaCaptureScenarios.filter(({ toolId }) => toolId === "image-studio");
  assert.equal(b6QaScenarios.length, 8);
  assert.equal(b6QaScenarios.flatMap(({ profiles }) => profiles).length, 64);
  assert.deepEqual(new Set(b6QaScenarios.map(({ stateId }) => stateId)), new Set([
    "initial",
    "bottom",
    "interaction-canvas-loaded",
    "interaction-size-panel",
    "interaction-layers-panel",
    "interaction-batch-mode",
    "interaction-collage-mode",
    "interaction-gif-mode",
  ]));
  assert.ok(b1QaScenarios.every(({ profiles }) => profiles.length === 8));
  const b2QaScenarios = qaCaptureScenarios.filter(({ toolId, path }) => [
    "data-converter", "timezone-calculator", "hwp-editor", "office-editor",
  ].includes(toolId) || (toolId === "text-tools" && path === "/tools/text-tools/?tab=merge"));
  assert.equal(b2QaScenarios.length, 15);
  assert.equal(b2QaScenarios.flatMap(({ profiles }) => profiles).length, 120);
  assert.deepEqual(new Set(b2QaScenarios.map(({ stateType }) => stateType)), new Set(["initial", "bottom", "interaction"]));
  const b3QaScenarios = qaCaptureScenarios.filter(({ toolId }) => ["document-compare", "excel-cleaner"].includes(toolId));
  assert.equal(b3QaScenarios.length, 11);
  assert.equal(b3QaScenarios.flatMap(({ profiles }) => profiles).length, 88);
  assert.deepEqual(new Set(b3QaScenarios.map(({ stateType }) => stateType)), new Set(["initial", "bottom", "interaction"]));
  assert.deepEqual(new Set(b3QaScenarios.filter(({ stateType }) => stateType === "interaction").map(({ stateId }) => stateId)), new Set([
    "interaction-toggle-on", "interaction-toggle-off", "interaction-docx-result", "interaction-docx-long-result", "interaction-hwp-result",
    "interaction-rule", "interaction-result",
  ]));
  const b4QaScenarios = qaCaptureScenarios.filter(({ toolId }) => ["excel-merger", "excel-compare", "qr-studio"].includes(toolId));
  assert.equal(b4QaScenarios.length, 13);
  assert.equal(b4QaScenarios.flatMap(({ profiles }) => profiles).length, 104);
  assert.deepEqual(Object.fromEntries(["initial", "bottom", "interaction"].map((stateType) => [
    stateType,
    b4QaScenarios.filter((scenario) => scenario.stateType === stateType).flatMap(({ profiles }) => profiles).length,
  ])), { initial: 24, bottom: 24, interaction: 56 });
  assert.deepEqual(new Set(b4QaScenarios.filter(({ stateType }) => stateType === "interaction").map(({ stateId }) => stateId)), new Set([
    "interaction-sheet-selection", "interaction-key-mode", "interaction-pair", "interaction-duplicate-result",
    "interaction-bulk-mode", "interaction-create", "interaction-scan",
  ]));
  const b5aQaScenarios = qaCaptureScenarios.filter(({ toolId }) => ["audio-studio", "pdf-editor", "pdf-converter"].includes(toolId));
  assert.equal(b5aQaScenarios.length, 14);
  assert.equal(b5aQaScenarios.flatMap(({ profiles }) => profiles).length, 112);
  assert.deepEqual(Object.fromEntries(["initial", "bottom", "interaction"].map((stateType) => [
    stateType,
    b5aQaScenarios.filter((scenario) => scenario.stateType === stateType).flatMap(({ profiles }) => profiles).length,
  ])), { initial: 24, bottom: 24, interaction: 64 });
  assert.deepEqual(new Set(b5aQaScenarios.filter(({ stateType }) => stateType === "interaction").map(({ stateId }) => stateId)), new Set([
    "interaction-waveform", "interaction-effect-robot", "interaction-organize-thumbnails",
    "interaction-image-to-pdf-thumbnails", "interaction-pdf-to-image-thumbnails", "interaction-convert-thumbnails", "interaction-document-to-pdf", "interaction-pdf-to-document",
  ]));
  const finishScenarios = visualRegressionScenarios.filter(({ stateType }) => ["finish", "finish-navigation"].includes(stateType));
  assert.equal(finishScenarios.length, 8);
  assert.equal(finishScenarios.flatMap(({ profiles }) => profiles).length, 60);
  assert.deepEqual(new Set(finishScenarios.flatMap(({ profiles }) => profiles.map(({ viewport }) => viewport))), new Set(["desktop", "desktop-1920", "mobile", "mobile-320"]));
  assert.ok(finishScenarios.filter(({ stateType }) => stateType === "finish-navigation").every(({ profiles }) => profiles.every(({ theme }) => theme === "light")));
  const b5bQaScenarios = qaCaptureScenarios.filter(({ toolId }) => toolId === "video-studio");
  assert.equal(b5bQaScenarios.length, VIDEO_STUDIO_PUBLIC ? 4 : 0);
  assert.equal(b5bQaScenarios.flatMap(({ profiles }) => profiles).length, VIDEO_STUDIO_PUBLIC ? 32 : 0);
  assert.deepEqual(new Set(b5bQaScenarios.map(({ stateType }) => stateType)), new Set(VIDEO_STUDIO_PUBLIC ? ["initial", "bottom", "interaction"] : []));
  assert.deepEqual(new Set(b5bQaScenarios.filter(({ stateType }) => stateType === "interaction").map(({ stateId }) => stateId)), new Set(VIDEO_STUDIO_PUBLIC ? ["interaction-group-editing", "interaction-trim-range"] : []));
  assert.equal(visualRegressionConfig.scenarios, visualRegressionScenarios);
  assert.equal(visualRegressionConfig.environment.maxCapturesPerBrowser, 12);
  assert.equal(visualRegressionConfig.environment.settleTimeMs, 200);
  assert.equal(visualRegressionConfig.environment.timezone, "UTC");
  assert.equal(visualRegressionConfig.viewports.every(({ deviceScaleFactor }) => deviceScaleFactor === 1), true);
});
