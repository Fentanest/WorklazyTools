import { startOwnedPreview, stopOwnedPreview } from "./helpers/owned-preview.mjs";
import { createTempOutputDir } from "./helpers/temp-output.mjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pixelmatch from "pixelmatch";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { PNG } from "pngjs";
import puppeteer from "puppeteer-core";
import JSZip from "jszip";

import { assertMobileBottomLayout, assertScrollAtBottom } from "./mobile-bottom-assertion.mjs";
import { colorSchemeForProfile, themeForProfile } from "./ui-theme-fixture.mjs";
import { configureVisualClock } from "./visual-regression-clock.mjs";
import { qaCaptureScenarios, qrBulkQaScenarios, visualRegressionConfig as config } from "./visual-regression.config.mjs";
import {
  buildVisualStateDistribution,
  evaluateBaselineSet,
  filterVisualScenarios,
  parseVisualOnly,
  resolveVisualConcurrency,
  selectUnexpectedBaselines,
} from "./visual-regression-options.mjs";
import { buildCaptureMatrix, parseVisualShard, selectVisualShard } from "./visual-regression-matrix.mjs";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(testDirectory, "..");
const baselineDirectory = path.join(testDirectory, "visual-baselines");
const artifactOutput = createTempOutputDir({ envVar: "VISUAL_ARTIFACT_DIR", prefix: "worklazy-visual-regression-" });
const artifactDirectory = artifactOutput.path;
const captureDirectory = process.env.VISUAL_CAPTURE_DIR
  ? path.resolve(process.env.VISUAL_CAPTURE_DIR)
  : undefined;
const updateBaselines = process.env.UPDATE_VISUAL_BASELINES === "1";
const qrBulkCaptureOnly = process.env.VISUAL_QR_BULK_CAPTURE_ONLY === "1";
const qaCaptureOnly = process.env.VISUAL_QA_CAPTURE_ONLY === "1";
const qrBulkBaselinesOnly = process.env.VISUAL_QR_BULK_BASELINES_ONLY === "1";
const captureOnly = qrBulkCaptureOnly || qaCaptureOnly;
const consentValue = process.env.VISUAL_CONSENT_GRANTED === "1" ? "granted" : "denied";
const externallyManagedBaseUrl = process.env.TEST_BASE_URL;
const port = Number.parseInt(process.env.VISUAL_TEST_PORT || "4174", 10);
const baseUrl = externallyManagedBaseUrl || `http://127.0.0.1:${port}`;
const chromeExecutable = process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome";
const concurrency = resolveVisualConcurrency(process.env.VISUAL_CONCURRENCY, os.availableParallelism());
const visualOnly = parseVisualOnly(process.env.VISUAL_ONLY);
const visualShard = parseVisualShard(process.env.VISUAL_SHARD);
const runStartedAt = performance.now();

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`VISUAL_TEST_PORT must be a valid TCP port, received ${process.env.VISUAL_TEST_PORT}.`);
}

if (captureOnly && !captureDirectory) throw new Error("Visual capture-only mode requires VISUAL_CAPTURE_DIR.");
if (captureOnly && updateBaselines) throw new Error("QA captures cannot update the scenario baseline set.");
// A sharded update would rewrite only its own slice while
// removeUnexpectedBaselines deletes every baseline outside the slice, so
// baseline regeneration always runs on the whole unsharded matrix.
if (updateBaselines && visualShard) throw new Error("VISUAL_SHARD cannot be combined with UPDATE_VISUAL_BASELINES=1; regenerate baselines unsharded.");
if (qrBulkBaselinesOnly && !updateBaselines) throw new Error("VISUAL_QR_BULK_BASELINES_ONLY is available only while updating baselines.");
if (captureOnly && qrBulkBaselinesOnly) throw new Error("Capture-only and baseline-only modes cannot be combined.");
if (qrBulkCaptureOnly && qaCaptureOnly) throw new Error("QR bulk and bundle QA capture-only modes cannot be combined.");
if (qaCaptureOnly && visualOnly.length === 0) throw new Error("Bundle QA capture-only mode requires VISUAL_ONLY to identify the reviewed routes or tools.");

const baselineNames = buildCaptureMatrix(config.scenarios, config.viewports).map(({ name }) => name);
const availableCaptureScenarios = qrBulkCaptureOnly
  ? qrBulkQaScenarios
  : qaCaptureOnly
    ? qaCaptureScenarios
  : qrBulkBaselinesOnly
    ? config.scenarios.filter(({ toolId, stateType }) => toolId === "qr-studio" && stateType === "interaction")
    : config.scenarios;
const captureScenarios = filterVisualScenarios(availableCaptureScenarios, visualOnly);
const stateDistribution = buildVisualStateDistribution(captureScenarios);
if (qaCaptureOnly) {
  const missingStateTypes = ["initial", "bottom", "interaction"].filter((stateType) => !stateDistribution.stateTypes[stateType]);
  if (missingStateTypes.length > 0) {
    throw new Error(`Bundle QA capture selection is missing required state types: ${missingStateTypes.join(", ")}.`);
  }
}
const captures = selectVisualShard(buildCaptureMatrix(captureScenarios, config.viewports), visualShard);
const expectedNames = captures.map(({ name }) => name);
// Partial runs cannot vouch for baselines belonging to scenarios they never
// capture. Scope the completeness/orphan check to the selected routes.
const scopedRouteIds = visualOnly.length > 0 || qrBulkBaselinesOnly
  ? new Set(captureScenarios.map(({ routeId }) => routeId))
  : null;
const captureBatches = buildCaptureBatches(captures, config.environment.maxCapturesPerBrowser);
const effectiveConcurrency = Math.min(concurrency.value, captureBatches.shared.length + captureBatches.isolated.length);
let server;
let serverOutput = [];
const browsers = new Set();
const completedIndexes = new Set();
let completed = 0;
let runError;

try {
  await fs.mkdir(baselineDirectory, { recursive: true });
  await fs.rm(artifactDirectory, { recursive: true, force: true });
  await fs.mkdir(artifactDirectory, { recursive: true });
  if (captureDirectory) {
    if (!captureDirectory.startsWith(`${path.join(repositoryRoot, "tests", "visual-artifacts")}${path.sep}`)) {
      throw new Error("VISUAL_CAPTURE_DIR must be a child of tests/visual-artifacts.");
    }
    await fs.rm(captureDirectory, { recursive: true, force: true });
    await fs.mkdir(captureDirectory, { recursive: true });
  }
  if (updateBaselines) await removeUnexpectedBaselines(baselineNames, scopedRouteIds);
  if (!externallyManagedBaseUrl) server = await startPreviewServer();

  const failures = new Map();
  const infrastructureFailures = [];
  const browserVersions = new Set();
  const runBatch = async (batch) => {
    let browser;
    const captureTimeoutMs = readPositiveInteger("VISUAL_CAPTURE_TIMEOUT_MS", 600_000);
    const relaunchBatchBrowser = async () => {
      if (browser) {
        browsers.delete(browser);
        try { await browser.close(); } catch { /* A wedged browser may not close cleanly. */ }
      }
      browser = await launchLocaleBrowser(batch.locale);
      browsers.add(browser);
      browserVersions.add(await browser.version());
    };
    try {
      await relaunchBatchBrowser();
      for (const { capture, index } of batch.entries) {
        const startedAt = Date.now();
        console.log(`[start] ${capture.name}`);
        try {
          const result = await runWithTimeout(
            captureAndCompare(capture, browser),
            captureTimeoutMs,
            `${capture.name}: capture exceeded ${captureTimeoutMs}ms without settling`,
          );
          if (result) failures.set(index, result);
        } catch (error) {
          failures.set(index, error instanceof Error ? error.message : String(error));
          await relaunchBatchBrowser();
        } finally {
          completedIndexes.add(index);
          completed = completedIndexes.size;
          console.log(`[${completed}/${captures.length}] ${capture.name} (${Date.now() - startedAt}ms)`);
        }
      }
    } catch (error) {
      for (const { capture, index } of batch.entries) {
        if (completedIndexes.has(index)) continue;
        failures.set(index, `${capture.name}: locale browser failed: ${error instanceof Error ? error.message : String(error)}`);
        completedIndexes.add(index);
        completed = completedIndexes.size;
        console.log(`[${completed}/${captures.length}] ${capture.name}`);
      }
    } finally {
      if (browser) {
        browsers.delete(browser);
        try {
          await browser.close();
        } catch (error) {
          infrastructureFailures.push(`Locale browser cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  };
  await runWithConcurrency(captureBatches.shared, concurrency.value, runBatch);
  // Heavy WASM captures run serially after the shared batches so no other
  // browser competes with their runtime launch.
  for (const batch of captureBatches.isolated) await runBatch(batch);

  const mode = updateBaselines ? "updated" : "matched";
  if (failures.size || infrastructureFailures.length) {
    const orderedFailures = [...failures].sort(([left], [right]) => left - right).map(([, failure]) => failure);
    throw new Error(`Visual regression failed (${failures.size}/${expectedNames.length} captures, ${infrastructureFailures.length} infrastructure errors):\n${[...orderedFailures, ...infrastructureFailures].join("\n")}\nArtifacts: ${artifactDirectory}`);
  }
  if (!captureOnly) await assertBaselineSet(baselineNames, expectedNames, scopedRouteIds);
  const browserVersion = [...browserVersions].join(", ") || "unknown browser";
  console.log(captureOnly
    ? `${qaCaptureOnly ? "Bundle" : "Bulk QR"} local QA captured: ${expectedNames.length} captures, ${browserVersion}.`
    : `Visual regression ${mode}: ${expectedNames.length} captures, ${browserVersion}.`);
  console.log(`Threshold: <= ${(config.diff.maxDiffPixelRatio * 100).toFixed(3)}% differing pixels at per-pixel threshold ${config.diff.perPixelThreshold}; antialiasing ignored.`);
  console.log(`Allowed regions: ${config.allowedRegions.map(({ selector }) => selector).join(", ")}.`);
  console.log(`Environment: locale-specific browser workers (${Object.values(config.environment.locales).map(({ browserLocale }) => browserLocale).join(", ")}), recycled every ${config.environment.maxCapturesPerBrowser} captures; Accept-Language and navigator locale fixed, timezone ${config.environment.timezone}, DPR 1, font ${config.environment.fontFamily}, ${config.environment.settleTimeMs} ms paint settle.`);
  console.log(`Clock: Date fixed at ${config.environment.clock.isoTime} before navigation for ${Object.keys(config.environment.clock.toolReasons).join(", ")}; native timers and performance.now() preserved; other tools use their native clock.`);
  if (qaCaptureOnly) {
    console.log(`QA state distribution: ${Object.entries(stateDistribution.stateTypes).map(([state, count]) => `${state}=${count}`).join(", ")}.`);
    console.log(`QA stateId distribution: ${Object.entries(stateDistribution.stateIds).map(([state, count]) => `${state}=${count}`).join(", ")}.`);
  }
  if (captureDirectory) console.log(`QA captures: ${expectedNames.length} in ${captureDirectory}.`);
} catch (error) {
  if (server?.exitCode !== null && server?.exitCode !== undefined) {
    runError = new Error(`${error instanceof Error ? error.message : String(error)}\nVite preview exited with code ${server.exitCode}.\n${serverOutput.join("").trim()}`, { cause: error });
  } else {
    runError = error;
  }
} finally {
  const cleanupResults = await Promise.allSettled([...browsers].map((browser) => browser.close()));
  const cleanupFailure = cleanupResults.find(({ status }) => status === "rejected");
  if (server) {
    try {
      await stopServer(server);
    } catch (error) {
      if (!runError) runError = error;
    }
  }
  if (!runError && cleanupFailure?.status === "rejected") runError = cleanupFailure.reason;
}

if (runError) {
  console.error(runError instanceof Error ? runError.stack : runError);
  process.exitCode = 1;
}
console.log(buildRunReport({
  completed,
  concurrency,
  durationMs: performance.now() - runStartedAt,
  effectiveConcurrency,
  filterTerms: visualOnly,
  shard: visualShard ? `${visualShard.index}/${visualShard.total}` : "all",
  total: captures.length,
}));

function buildCaptureBatches(matrix, maxCapturesPerBrowser) {
  // Captures flagged as heavy (the 252 MB Office editor WASM runtime) get a
  // fresh browser of their own: sharing a renderer with earlier WASM-heavy
  // captures intermittently stalled the runtime launch during busy runs.
  const shared = [];
  const isolated = [];
  matrix.forEach((capture, index) => {
    (capture.scenario.isolatedCapture ? isolated : shared).push({ capture, index });
  });
  const localeEntries = new Map();
  shared.forEach((entry) => {
    const { locale } = entry.capture;
    if (!localeEntries.has(locale)) localeEntries.set(locale, []);
    localeEntries.get(locale).push(entry);
  });
  const batchesByLocale = [...localeEntries].map(([locale, entries]) => {
    const batches = [];
    for (let offset = 0; offset < entries.length; offset += maxCapturesPerBrowser) {
      batches.push({ locale, entries: entries.slice(offset, offset + maxCapturesPerBrowser) });
    }
    return batches;
  });
  const batches = [];
  const isolatedBatches = [];
  while (batchesByLocale.some((localeBatches) => localeBatches.length > 0)) {
    for (const localeBatches of batchesByLocale) {
      const batch = localeBatches.shift();
      if (batch) batches.push(batch);
    }
  }
  for (const entry of isolated) isolatedBatches.push({ locale: entry.capture.locale, entries: [entry] });
  return { shared: batches, isolated: isolatedBatches };
}

function readPositiveInteger(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer.`);
  return value;
}

function runWithTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function runWithConcurrency(items, limit, task) {  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      await task(items[index]);
    }
  });
  await Promise.all(workers);
}

function buildRunReport({ completed: completedCaptures, concurrency: resolvedConcurrency, durationMs, effectiveConcurrency: activeConcurrency, filterTerms, shard, total }) {
  const durationSeconds = durationMs / 1_000;
  const minutes = Math.floor(durationSeconds / 60);
  const seconds = durationSeconds - minutes * 60;
  const filter = filterTerms.length > 0 ? filterTerms.join(",") : "all";
  const concurrencySource = resolvedConcurrency.source === "cpu-default"
    ? `CPU default from ${resolvedConcurrency.availableCpuCount} cores`
    : "VISUAL_CONCURRENCY";
  return `Visual run report: duration=${minutes}m ${seconds.toFixed(2)}s; captures=${completedCaptures}/${total}; concurrency=${resolvedConcurrency.value} (${concurrencySource}, effective ${activeConcurrency}); filter=${filter}; shard=${shard}.`;
}

async function launchLocaleBrowser(locale) {
  const localeEnvironment = config.environment.locales[locale];
  if (!localeEnvironment) throw new Error(`No deterministic browser locale configuration exists for ${locale}.`);
  return puppeteer.launch({
    executablePath: chromeExecutable,
    headless: true,
    env: {
      ...process.env,
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      LANGUAGE: localeEnvironment.browserLocale,
      TZ: config.environment.timezone,
    },
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--enable-unsafe-swiftshader",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--font-render-hinting=none",
      "--disable-lcd-text",
      `--lang=${localeEnvironment.browserLocale}`,
    ],
  });
}

async function captureAndCompare(capture, browser) {
  const page = await browser.newPage();
  const pageErrors = [];
  const externalRequests = [];
  try {
    const localeEnvironment = config.environment.locales[capture.locale];
    page.setDefaultTimeout(readPositiveInteger("VISUAL_NAV_TIMEOUT_MS", 60_000));
    await page.setBypassServiceWorker(true);
    await page.setViewport(capture.viewport);
    await page.emulateTimezone(config.environment.timezone);
    const fixedTime = await configureVisualClock(page, capture.scenario, config.environment.clock);
    await page.setExtraHTTPHeaders({ "Accept-Language": localeEnvironment.acceptLanguage });
    const client = await page.createCDPSession();
    await client.send("Emulation.setLocaleOverride", { locale: localeEnvironment.browserLocale });
    const resolvedTheme = themeForProfile(capture.theme);
    const colorScheme = colorSchemeForProfile(capture.theme);
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: colorScheme },
      { name: "prefers-reduced-motion", value: config.animation.prefersReducedMotion },
    ]);
    await page.evaluateOnNewDocument((locale, consent, theme) => {
      localStorage.setItem("worklazy_privacy_consent_v2", consent);
      localStorage.setItem("worklazy_lang", locale);
      // W5 shared theme fixture: the seed stores the resolved theme
      // (sparse light/dark resolve to the coral default, explicit mint
      // profiles to themselves). Only the theme key is seeded; locale and
      // consent stay under this harness's control.
      try {
        window.localStorage.setItem("worklazy-theme", theme);
      } catch {
        // Storage blocked: assertThemeFixture reports the mismatch.
      }
    }, capture.locale, consentValue, resolvedTheme);
    page.on("request", (request) => {
      const url = new URL(request.url());
      const allowed = url.origin === new URL(baseUrl).origin || ["data:", "blob:"].includes(url.protocol);
      if (!allowed) externalRequests.push(request.url());
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));

    // Static localized pages live in directories; without the trailing slash
    // the preview server falls back to the root landing document instead of
    // the tool page, so the ready selector can never match.
    const scenarioPath = capture.scenario.path.endsWith("/") || capture.scenario.path.includes("?")
      ? capture.scenario.path
      : `${capture.scenario.path}/`;
    const captureUrl = new URL(`/${capture.locale}${scenarioPath}`, baseUrl);
    if (capture.scenario.bypassCsp) await page.setBypassCSP(true);
    await page.goto(captureUrl.href, { waitUntil: capture.scenario.navigationWaitUntil ?? "networkidle0" });
    await page.waitForSelector(capture.scenario.readySelector, { visible: true });
    await applyScenarioFixture(page, capture.scenario.fixture);
    await performScenarioActions(page, capture.scenario.actions, capture.scenario.fixture);
    await page.waitForSelector(capture.scenario.assertSelector, { visible: true });
    await page.addStyleTag({ content: buildStabilityCss() });
    const environment = await page.evaluate(async (fontFamily) => {
      const loadedFaces = document.fonts ? await document.fonts.load(`16px "${fontFamily}"`, "Worklazy 시각 기준") : [];
      if (document.fonts?.ready) await document.fonts.ready;
      // The sample above resolves as soon as ITS glyphs load; body glyphs may
      // still stream (4.6MB OTF). A screenshot taken mid-swap renders fallback
      // metrics and shifts wrapping run to run. Wait for the whole queue.
      if (document.fonts && document.fonts.status === "loading") {
        await new Promise((resolve) => {
          const done = () => {
            document.fonts.removeEventListener("loadingdone", done);
            resolve(undefined);
          };
          document.fonts.addEventListener("loadingdone", done);
        });
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        language: navigator.language,
        languages: navigator.languages,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        dateNow: Date.now(),
        constructedDate: new Date().getTime(),
        fontLoaded: loadedFaces.length > 0,
      };
    }, config.environment.fontFamily);
    if (environment.language.toLowerCase() !== localeEnvironment.browserLocale.toLowerCase()) {
      throw new Error(`navigator.language is ${environment.language}; expected ${localeEnvironment.browserLocale}.`);
    }
    if (environment.timezone !== config.environment.timezone) {
      throw new Error(`Browser timezone is ${environment.timezone}; expected ${config.environment.timezone}.`);
    }
    if (fixedTime !== null && (environment.dateNow !== fixedTime || environment.constructedDate !== fixedTime)) {
      throw new Error(`Browser clock is ${environment.dateNow}/${environment.constructedDate}; expected ${fixedTime}.`);
    }
    if (!environment.fontLoaded) throw new Error(`Deterministic visual font ${config.environment.fontFamily} did not load.`);
    await page.evaluate((settleTimeMs) => new Promise((resolve) => {
      window.setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), settleTimeMs);
    }), config.environment.settleTimeMs);
    let bottomMetrics;
    if (capture.scenario.stateType === "bottom") {
      bottomMetrics = await assertScrollAtBottom(page, { scenarioId: capture.scenario.scenarioId });
      if (capture.viewport.id === "mobile") {
        bottomMetrics = {
          ...bottomMetrics,
          mobileLayout: await assertMobileBottomLayout(page, {
            bottomTargetSelector: capture.scenario.bottomTargetSelector,
            scenarioId: capture.scenario.scenarioId,
          }),
        };
      }
    } else if (!capture.scenario.actions.some(({ type }) => type === "scroll-into-view")) {
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    if (pageErrors.length) throw new Error(`Page errors: ${pageErrors.join(" | ")}`);
    if (externalRequests.length) throw new Error(`External requests attempted: ${externalRequests.join(" | ")}`);
    const { assertThemeFixture } = await import("./ui-theme-fixture.mjs");
    await assertThemeFixture(page, { theme: capture.theme, locale: capture.locale });

    // A top/bottom scroll changes compositor tiles after the earlier layout settle.
    // Capture only after the new viewport has had two paint opportunities.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // Capture only a frame that stopped changing: asynchronous image decode,
    // canvas paints, and late layout shifts otherwise land at random points in
    // the paint cycle and make pixel comparison flaky.
    const actualBuffer = await captureStableScreenshot(page);
    if (captureDirectory) {
      await fs.writeFile(path.join(captureDirectory, capture.name), actualBuffer);
    }
    if (captureOnly) return undefined;
    const baselinePath = path.join(baselineDirectory, capture.name);
    if (updateBaselines) {
      await fs.writeFile(baselinePath, actualBuffer);
      return undefined;
    }

    let baselineBuffer;
    try {
      baselineBuffer = await fs.readFile(baselinePath);
    } catch (error) {
      if (error?.code === "ENOENT") return `${capture.name}: baseline is missing (run UPDATE_VISUAL_BASELINES=1 npm run test:visual).`;
      throw error;
    }
    const expected = PNG.sync.read(baselineBuffer);
    const actual = PNG.sync.read(actualBuffer);
    if (expected.width !== actual.width || expected.height !== actual.height) {
      await fs.writeFile(path.join(artifactDirectory, capture.name.replace(".png", ".actual.png")), actualBuffer);
      return `${capture.name}: dimensions changed from ${expected.width}x${expected.height} to ${actual.width}x${actual.height}.`;
    }

    const diff = new PNG({ width: expected.width, height: expected.height });
    const diffPixels = pixelmatch(expected.data, actual.data, diff.data, expected.width, expected.height, {
      threshold: config.diff.perPixelThreshold,
      includeAA: config.diff.includeAntialiasing,
    });
    const ratio = diffPixels / (expected.width * expected.height);
    if (ratio <= config.diff.maxDiffPixelRatio) return undefined;

    const stem = capture.name.replace(/\.png$/, "");
    await Promise.all([
      fs.writeFile(path.join(artifactDirectory, `${stem}.actual.png`), actualBuffer),
      fs.writeFile(path.join(artifactDirectory, `${stem}.diff.png`), PNG.sync.write(diff)),
    ]);
    return `${capture.name}: ${diffPixels} pixels differ (${(ratio * 100).toFixed(4)}% > ${(config.diff.maxDiffPixelRatio * 100).toFixed(3)}%).${bottomMetrics ? ` Bottom metrics: ${JSON.stringify(bottomMetrics)}.` : ""}`;
  } catch (error) {
    let pageState;
    if (!page.isClosed()) {
      try {
        pageState = await page.evaluate(() => ({
          alerts: Array.from(document.querySelectorAll("[role='alert']"), (element) => element.textContent || ""),
          fileNames: Array.from(document.querySelectorAll("[data-document-file-column] strong"), (element) => element.textContent || ""),
          progress: document.querySelector(".ui-operation-progress")?.textContent || "",
          resultCards: document.querySelectorAll("[data-testid='document-result-card']").length,
          title: document.querySelector("h1")?.textContent || "",
        }));
      } catch {
        pageState = undefined;
      }
    }
    const details = [
      `${capture.name}: ${error instanceof Error ? error.message : String(error)}`,
      pageErrors.length ? `Page errors: ${pageErrors.join(" | ")}` : null,
      externalRequests.length ? `External requests: ${externalRequests.join(" | ")}` : null,
      pageState ? `Page state: ${JSON.stringify(pageState)}` : null,
      `URL: ${page.url()}`,
    ].filter(Boolean);
    throw new Error(details.join("\n"), { cause: error });
  } finally {
    await page.close();
  }
}

async function captureStableScreenshot(page) {
  let previous;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const buffer = await page.screenshot({ type: "png", captureBeyondViewport: false });
    if (previous && buffer.equals(previous)) return buffer;
    previous = buffer;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The page never produced two identical frames; the capture is not deterministic.");
}

async function applyScenarioFixture(page, fixture) {
  if (!fixture) return;
  if (fixture.kind === "deterministic-password") {
    await page.$eval("[data-testid='password-output'] input", (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, fixture.value);
    await page.waitForFunction((value) => document.querySelector("[data-testid='password-output'] input")?.value === value, {}, fixture.value);
  }
}

async function performScenarioActions(page, actions, fixture) {
  for (const action of actions) {
    if (action.type === "click") {
      if (Number.isInteger(action.elementIndex)) {
        await page.$$eval(action.selector, (elements, index) => {
          const element = elements[index];
          if (!(element instanceof HTMLElement)) throw new Error(`Clickable element ${index} is missing.`);
          element.click();
        }, action.elementIndex);
      } else if (action.navigation) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded" }),
          page.click(action.selector),
        ]);
        // A dedicated document may reload once more to activate its COI worker.
        if (action.readySelector) await page.waitForSelector(action.readySelector, { visible: true });
      } else {
        await page.click(action.selector);
      }
    } else if (action.type === "click-option") {
      await page.$eval(action.selector, (root, optionIndex) => {
        const option = root.querySelectorAll("button")[optionIndex];
        if (!(option instanceof HTMLButtonElement)) throw new Error(`Option ${optionIndex} is missing.`);
        option.click();
      }, action.optionIndex);
    } else if (action.type === "select") {
      const selected = await page.select(action.selector, action.value);
      if (!selected.includes(action.value)) throw new Error(`${action.selector} could not select ${action.value}.`);
    } else if (action.type === "select-index") {
      await page.$eval(action.selector, (select, optionIndex) => {
        if (!(select instanceof HTMLSelectElement) || !select.options[optionIndex]) throw new Error(`Select option ${optionIndex} is missing.`);
        select.value = select.options[optionIndex].value;
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }, action.optionIndex);
    } else if (action.type === "replace-text") {
      await page.$eval(action.selector, (element, value) => {
        if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) throw new Error("Text replacement target is not an input or textarea.");
        const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
        if (!setter) throw new Error("Text replacement setter is unavailable.");
        setter.call(element, value);
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
      }, action.value);
    } else if (action.type === "upload") {
      await uploadScenarioFixture(page, action.selector, action.fixture ?? fixture, action.elementIndex ?? 0);
    } else if (action.type === "scan-canvas-qr") {
      const dataUrl = await page.$eval(action.sourceSelector, (canvas) => {
        if (!(canvas instanceof HTMLCanvasElement) || canvas.width <= 1 || canvas.height <= 1) throw new Error("Generated QR canvas is not ready.");
        return canvas.toDataURL("image/png");
      });
      await page.$eval(action.modeSelector, (root, optionIndex) => {
        const option = root.querySelectorAll("button")[optionIndex];
        if (!(option instanceof HTMLButtonElement)) throw new Error(`Option ${optionIndex} is missing.`);
        option.click();
      }, action.optionIndex);
      await page.waitForSelector(action.inputSelector);
      const bytes = Buffer.from(dataUrl.split(",")[1], "base64");
      await page.$$eval(action.inputSelector, (inputs, payload) => {
        const input = inputs[0];
        if (!(input instanceof HTMLInputElement)) throw new Error("QR scan upload target is missing.");
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array(payload.bytes)], payload.fileName, { type: "image/png" }));
        Object.defineProperty(input, "files", { configurable: true, value: transfer.files });
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }, { bytes: [...bytes], fileName: action.fileName });
    } else if (action.type === "wait-image") {
      await page.waitForFunction((selector) => {
        const image = document.querySelector(selector);
        return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
      }, {}, action.selector);
    } else if (action.type === "wait-stable-canvas") {
      // Canvas-based runtimes (the Office editor's WASM canvas) resize and
      // repaint after their ready message. Capture only once the intrinsic
      // size matches the layout size and the pixels have stopped changing.
      await page.evaluate(async (selector, quietMs, timeoutMs) => {
        const canvas = document.querySelector(selector);
        if (!(canvas instanceof HTMLCanvasElement)) throw new Error(`Stable canvas target ${selector} is missing.`);
        const snapshot = () => `${canvas.width}x${canvas.height}:${canvas.toDataURL("image/png")}`;
        const deadline = performance.now() + timeoutMs;
        let previous = "";
        let stableSince = performance.now();
        while (performance.now() < deadline) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const laidOut = Math.abs(canvas.width - canvas.getBoundingClientRect().width) <= 1;
          const current = snapshot();
          if (!laidOut || current !== previous) {
            previous = current;
            stableSince = performance.now();
            continue;
          }
          if (performance.now() - stableSince >= quietMs) return;
        }
        throw new Error(`Canvas ${selector} did not settle within ${timeoutMs}ms.`);
      }, action.selector, action.quietMs ?? 750, action.timeoutMs ?? 60_000);
    } else if (action.type === "wait") {
      await page.waitForSelector(action.selector, { visible: true, timeout: action.timeoutMs });
    } else if (action.type === "wait-enabled") {
      await page.waitForFunction((selector) => {
        const element = document.querySelector(selector);
        return element instanceof HTMLButtonElement && !element.disabled;
      }, {}, action.selector);
    } else if (action.type === "wait-value-includes") {
      await page.waitForFunction((selector, value) => {
        const element = document.querySelector(selector);
        return (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && element.value.includes(value);
      }, {}, action.selector, action.value);
    } else if (action.type === "wait-shadow-canvas") {
      await page.waitForFunction((selector) => {
        const container = document.querySelector(selector);
        const host = container?.firstElementChild;
        const canvases = host?.shadowRoot ? [...host.shadowRoot.querySelectorAll("canvas")] : [];
        return canvases.length > 0 && canvases.every((canvas) => canvas.width > 0 && canvas.height > 0);
      }, {}, action.selector);
    } else if (action.type === "wait-canvas") {
      await page.waitForFunction((selector) => {
        const canvas = document.querySelector(selector);
        return canvas instanceof HTMLCanvasElement && canvas.width > 1 && canvas.height > 1;
      }, {}, action.selector);
    } else if (action.type === "assert-truncated") {
      const metrics = await page.$eval(action.selector, (element) => {
        const style = getComputedStyle(element);
        return {
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          overflowX: style.overflowX,
          textOverflow: style.textOverflow,
          whiteSpace: style.whiteSpace,
        };
      });
      if (metrics.scrollWidth <= metrics.clientWidth + 1 || metrics.overflowX !== "hidden" || metrics.textOverflow !== "ellipsis" || metrics.whiteSpace !== "nowrap") {
        throw new Error(`Expected ${action.selector} to visibly truncate with ellipsis, received ${JSON.stringify(metrics)}.`);
      }
    } else if (action.type === "assert-scroll-overflow") {
      const metrics = await page.$eval(action.selector, (element, axis) => {
        const style = getComputedStyle(element);
        return axis === "x"
          ? { clientSize: element.clientWidth, scrollSize: element.scrollWidth, overflow: style.overflowX }
          : { clientSize: element.clientHeight, scrollSize: element.scrollHeight, overflow: style.overflowY };
      }, action.axis ?? "y");
      if (metrics.scrollSize <= metrics.clientSize + 1 || !["auto", "scroll"].includes(metrics.overflow)) {
        throw new Error(`Expected ${action.selector} to have ${action.axis ?? "y"}-axis scroll overflow, received ${JSON.stringify(metrics)}.`);
      }
    } else if (action.type === "scroll-into-view") {
      await page.$eval(action.selector, (element, offset) => {
        element.scrollIntoView({ block: "start" });
        window.scrollBy(0, offset);
      }, action.offset ?? 0);
    } else if (action.type === "scroll-bottom") {
      await page.evaluate(() => (document.scrollingElement ?? document.documentElement).scrollTo(0, (document.scrollingElement ?? document.documentElement).scrollHeight));
    } else if (action.type === "assert-path") {
      const actualPath = new URL(page.url()).pathname.replace(/\/$/, "");
      if (actualPath !== action.pathname) throw new Error(`Expected redirect to ${action.pathname}, received ${actualPath}.`);
    } else {
      throw new Error(`Unsupported visual scenario action ${action.type}.`);
    }
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
}

async function uploadScenarioFixture(page, selector, fixture, elementIndex = 0) {
  if (!fixture) throw new Error(`Upload action for ${selector} has no fixture.`);
  // FileDropZone disables the input while it inspects the previous file. A
  // synthetic change event sent to a disabled input is dropped, which silently
  // lost second uploads. Wait until the target input exists and is accepting.
  await page.waitForFunction((selector, elementIndex) => {
    const input = document.querySelectorAll(selector)[elementIndex];
    return input instanceof HTMLInputElement && !input.disabled;
  }, {}, selector, elementIndex);
  if (fixture.kind === "file" && !fixture.fileName) {
    const inputs = await page.$$(selector);
    const input = inputs[elementIndex];
    if (!input) throw new Error(`Upload input ${selector} is missing.`);
    await input.uploadFile(path.resolve(testDirectory, fixture.path));
    return;
  }
  let bytes;
  if (fixture.kind === "file") bytes = await fs.readFile(path.resolve(testDirectory, fixture.path));
  else if (fixture.kind === "base64-file") bytes = Buffer.from((await fs.readFile(path.resolve(testDirectory, fixture.path), "utf8")).trim(), "base64");
  else if (fixture.kind === "inline-file") bytes = Buffer.from(fixture.contents, "utf8");
  else if (fixture.kind === "generated-wav") bytes = createVisualWav(fixture);
  else if (fixture.kind === "generated-png") bytes = createVisualPng(fixture);
  else if (fixture.kind === "generated-docx") bytes = await createVisualDocx(fixture);
  else if (fixture.kind === "generated-pdf") bytes = await createVisualPdf(fixture);
  else throw new Error(`Fixture kind ${fixture.kind} cannot be uploaded.`);
  await page.$$eval(selector, (inputs, payload) => {
    const input = inputs[payload.elementIndex];
    if (!(input instanceof HTMLInputElement)) throw new Error("Visual fixture upload target is not an input.");
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(payload.bytes)], payload.fileName, { type: payload.mimeType }));
    Object.defineProperty(input, "files", { configurable: true, value: transfer.files });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, {
    bytes: [...bytes],
    elementIndex,
    fileName: fixture.fileName,
    mimeType: fixture.mimeType ?? (fixture.kind === "generated-png"
      ? "image/png"
      : fixture.kind === "generated-docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : fixture.kind === "generated-pdf"
          ? "application/pdf"
        : "audio/wav"),
  });
}

async function createVisualPdf({ pageCount = 2 }) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pageCount; index += 1) {
    const page = document.addPage(index % 2 ? [600, 760] : [595, 842]);
    page.drawRectangle({ x: 42, y: page.getHeight() - 150, width: page.getWidth() - 84, height: 76, color: rgb(0.15, 0.48, 0.85), opacity: 0.18 });
    page.drawText(`Worklazy visual PDF page ${index + 1}`, { x: 58, y: page.getHeight() - 118, size: 20, font, color: rgb(0.12, 0.2, 0.34) });
  }
  return Buffer.from(await document.save());
}

async function createVisualDocx({ text }) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

function escapeXml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function createVisualPng({ width, height, changed = false }) {
  const png = new PNG({ width, height });
  for (let offset = 0; offset < png.data.length; offset += 4) {
    png.data[offset] = 21;
    png.data[offset + 1] = 155;
    png.data[offset + 2] = 215;
    png.data[offset + 3] = 255;
  }
  if(changed)for(let y=60;y<80;y++)for(let x=100;x<120;x++){const offset=(y*width+x)*4;png.data[offset]=255;png.data[offset+1]=0;png.data[offset+2]=0;}
  return PNG.sync.write(png);
}

function createVisualWav({ durationSeconds, sampleRate }) {
  const sampleCount = Math.round(durationSeconds * sampleRate);
  const buffer = Buffer.alloc(44 + sampleCount * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(sampleCount * 2, 40);
  for (let index = 0; index < sampleCount; index += 1) {
    buffer.writeInt16LE(Math.round(Math.sin((index / sampleRate) * Math.PI * 2 * 440) * 8_000), 44 + index * 2);
  }
  return buffer;
}

async function removeUnexpectedBaselines(fullExpected, scopedRouteIds = null) {
  const actual = (await fs.readdir(baselineDirectory)).filter((name) => name.endsWith(".png"));
  const unexpected = selectUnexpectedBaselines({ actual, fullExpected, scopedRouteIds });
  await Promise.all(unexpected.map((name) => fs.unlink(path.join(baselineDirectory, name))));
}

function buildStabilityCss() {
  const allowedSelectors = config.allowedRegions.map(({ selector }) => selector).join(",\n");
  return `
    @font-face {
      font-family: "${config.environment.fontFamily}";
      src: url("${config.environment.fontUrl}") format("opentype");
      font-display: block;
      font-style: normal;
      font-weight: 100 900;
    }
    :root { font-family: "${config.environment.fontFamily}", sans-serif !important; }
    input[type="file"], input[type="file"]::file-selector-button { font-family: "${config.environment.fontFamily}", sans-serif !important; }
    *, *::before, *::after {
      animation-delay: 0s !important;
      animation-duration: 0s !important;
      caret-color: transparent !important;
      scroll-behavior: auto !important;
      transition-delay: 0s !important;
      transition-duration: 0s !important;
    }
    ${allowedSelectors} { visibility: hidden !important; }
  `;
}

async function assertBaselineSet(fullExpected, expected, scopedRouteIds = null) {
  const actual = (await fs.readdir(baselineDirectory)).filter((name) => name.endsWith(".png"));
  const { missing, unexpected } = evaluateBaselineSet({ actual, expected, fullExpected, scopedRouteIds });
  if (missing.length || unexpected.length) {
    throw new Error(`Visual baseline set is not reproducible. Missing: ${missing.join(", ") || "none"}. Unexpected: ${unexpected.join(", ") || "none"}.`);
  }
}

async function startPreviewServer() {
  serverOutput = [];
  return startOwnedPreview({ repositoryRoot, port, env: { TZ: config.environment.timezone }, onOutput: (chunk) => serverOutput.push(String(chunk)) });
}

async function stopServer(child) {
  await stopOwnedPreview(child);
}
