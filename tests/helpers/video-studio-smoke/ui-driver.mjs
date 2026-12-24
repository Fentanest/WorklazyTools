import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { sleep } from "./media-probe.mjs";

export async function waitForUiFixtureLoaded(targetPage) {
  try {
    await targetPage.waitForFunction(() => {
      const summary = document.querySelector(".video-single-file-summary");
      const summaryText = summary?.textContent ?? "";
      return Boolean(document.querySelector(".video-focus-editor"))
        && Boolean(document.querySelector('[data-testid="video-live-preview-toggle"]'))
        && Boolean(document.querySelector('[data-testid="video-timeline-viewport"]'))
        && summaryText.includes("00:08.0")
        && document.querySelectorAll('[data-testid="video-timeline-keyframe"]').length >= 8;
    }, { timeout: 60_000 });
  } catch (error) {
    const state = await targetPage.evaluate(() => ({
      url: window.location.href,
      rootChildren: document.getElementById("root")?.childElementCount,
      bodyText: document.body.innerText.slice(0, 600),
      summaryText: document.querySelector(".video-single-file-summary")?.textContent ?? null,
      focusEditor: Boolean(document.querySelector(".video-focus-editor")),
      timeline: Boolean(document.querySelector('[data-testid="video-timeline-viewport"]')),
      keyframes: document.querySelectorAll('[data-testid="video-timeline-keyframe"]').length,
      fileInputs: document.querySelectorAll('input[type="file"]').length,
      videos: Array.from(document.querySelectorAll("video")).map((video) => ({ src: video.src.slice(0, 40), readyState: video.readyState, duration: video.duration, error: video.error?.message })),
    })).catch((evaluationError) => ({ evaluationError: String(evaluationError) }));
    throw new Error(`UI fixture did not become ready: ${JSON.stringify(state)}`);
  }
}

export async function focusTimelineCard(targetPage) {
  const focused = await targetPage.evaluate(() => {
    const viewport = document.querySelector('[data-testid="video-timeline-viewport"]');
    const card = viewport?.closest('[tabindex="0"]');
    if (!card) return false;
    card.focus({ preventScroll: true });
    return document.activeElement === card;
  });
  assert.equal(focused, true, "timeline card could not be focused");
}

export async function dragTimelineStartHandle(targetPage, seconds) {
  const before = await targetPage.evaluate(() => Number(
    document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"),
  ));
  await targetPage.evaluate(() => {
    const handle = document.querySelector('[data-testid="video-timeline-handle-start"]');
    if (!handle) return;
    const rect = handle.getBoundingClientRect();
    window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - window.innerHeight / 2), behavior: "instant" });
  });
  await sleep(120);
  const metrics = await targetPage.evaluate(() => {
    const handle = document.querySelector('[data-testid="video-timeline-handle-start"]');
    const viewport = document.querySelector('[data-testid="video-timeline-viewport"]');
    if (!handle || !viewport) return null;
    const handleRect = handle.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    return {
      handleX: handleRect.left + Math.min(handleRect.width / 2, 22),
      handleY: handleRect.top + handleRect.height / 2,
      pixelsPerSecond: viewportRect.width / 8,
    };
  });
  if (!metrics) throw new Error("Timeline start handle is unavailable");
  const deltaX = Math.max(20, metrics.pixelsPerSecond * seconds);
  await targetPage.mouse.move(metrics.handleX, metrics.handleY);
  await sleep(30);
  await targetPage.mouse.down();
  await sleep(30);
  const moveSteps = 12;
  for (let step = 1; step <= moveSteps; step += 1) {
    await targetPage.mouse.move(metrics.handleX + (deltaX * step) / moveSteps, metrics.handleY);
    await sleep(16);
  }
  await targetPage.mouse.up();
  await sleep(200);
  try {
    await targetPage.waitForFunction((initial) => {
      const value = Number(document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"));
      return Number.isFinite(value) && value > initial + 0.05;
    }, { timeout: 5000 }, before);
  } catch (error) {
    const diagnostic = await targetPage.evaluate(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return {
        hitTestId: hit?.closest("[data-testid]")?.getAttribute("data-testid") ?? null,
        hitTag: hit?.tagName ?? null,
        startValue: document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"),
        segments: document.querySelectorAll('[data-testid="video-timeline-segment"]').length,
        viewport: { width: window.innerWidth, height: window.innerHeight, scrollY: window.scrollY },
      };
    }, { x: metrics.handleX, y: metrics.handleY });
    throw new Error(`Handle drag did not change start: metrics=${JSON.stringify(metrics)} diagnostic=${JSON.stringify(diagnostic)}`);
  }
  const after = await targetPage.evaluate(() => Number(
    document.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"),
  ));
  return { before, after };
}

export async function pressCombination(targetPage, modifiers, key) {
  for (const modifier of modifiers) await targetPage.keyboard.down(modifier);
  try {
    await targetPage.keyboard.press(key);
  } finally {
    for (const modifier of [...modifiers].reverse()) await targetPage.keyboard.up(modifier);
  }
}

export async function waitForPlayhead(targetPage, expected) {
  await targetPage.waitForFunction((value) => {
    const playhead = document.querySelector('[data-testid="video-timeline-playhead"]');
    if (!playhead) return false;
    const current = Number(playhead.getAttribute("aria-valuenow"));
    return Number.isFinite(current) && Math.abs(current - value) <= 0.08;
  }, { timeout: 5000 }, expected);
}

export async function readPlayhead(targetPage) {
  return Number(await targetPage.$eval(
    '[data-testid="video-timeline-playhead"]',
    (element) => element.getAttribute("aria-valuenow"),
  ));
}

export async function waitForSegmentCount(targetPage, count) {
  await targetPage.waitForFunction((expected) => (
    document.querySelectorAll('[data-testid="video-timeline-segment"]').length === expected
  ), { timeout: 5000 }, count);
}

export async function readTimelineSegments(targetPage) {
  return await targetPage.evaluate(() => Array.from(document.querySelectorAll('[data-testid="video-timeline-segment"]')).map((segment) => ({
    start: Number(segment.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow")),
    end: Number(segment.querySelector('[data-testid="video-timeline-handle-end"]')?.getAttribute("aria-valuenow")),
    active: segment.hasAttribute("data-active"),
  })));
}

export function createAuditPageRunner({ browser, baseUrl, outputDirectory, pageTimeoutMs, pageErrors, consoleErrors, audit }) {
  const PAGE_TIMEOUT_MS = pageTimeoutMs;
  const summary = { pageErrors, consoleErrors, audit };

  async function openAuditPage() {
    const auditPage = await browser.newPage();
    auditPage.setDefaultTimeout(PAGE_TIMEOUT_MS);
    await auditPage.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
    auditPage.on("pageerror", (error) => summary.pageErrors.push(`[audit] ${error.message}`));
    auditPage.on("console", (message) => {
      if (message.type() === "error") summary.consoleErrors.push(`[audit] ${message.text()}`);
    });
    const client = await auditPage.createCDPSession();
    await client.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: outputDirectory, eventsEnabled: true });
    await auditPage.goto(`${baseUrl}/__video-studio-ui?lang=ko&theme=light`, { waitUntil: "domcontentloaded" });
    await auditPage.waitForSelector("#root");
    await auditPage.waitForSelector('input[type="file"]');
    const isolated = await auditPage.evaluate(() => window.crossOriginIsolated);
    assert.equal(isolated, false, "Audit UI must run in a non-cross-origin-isolated context");
    return auditPage;
  }

  async function withAuditPage(fn) {
    const auditPage = await openAuditPage();
    try {
      return await fn(auditPage);
    } finally {
      await auditPage.close().catch(() => undefined);
    }
  }

  async function runAuditScenario(name, fn) {
    summary.audit[name] = await withAuditPage(fn);
  }

  async function uploadAuditFiles(auditPage, filePaths, expectedCount) {
    const input = await auditPage.waitForSelector('input[type="file"]');
    await input.uploadFile(...filePaths);
    try {
      await auditPage.waitForFunction((expected) => {
        const button = document.querySelector('[data-testid="video-output-actions"] button');
        if (!button || button.disabled) return false;
        if (expected === 1) {
          return Boolean(document.querySelector(".video-focus-editor"))
            && Boolean(document.querySelector('[data-testid="video-timeline-viewport"]'))
            && Boolean(document.querySelector(".video-single-file-summary")?.textContent?.trim());
        }
        const lanes = document.querySelectorAll(".video-trim-lane").length;
        const articles = document.querySelectorAll('[data-testid="video-group"] article').length;
        return document.querySelectorAll('[data-testid="video-group"]').length >= 1
          && articles === expected
          && lanes === expected
          && !document.querySelector(".video-trim-loading");
      }, { timeout: 60_000 }, expectedCount);
    } catch (error) {
      const state = await auditPage.evaluate(() => ({
        files: Array.from(document.querySelectorAll('input[type="file"]')).map((element) => element.files?.length ?? 0),
        groups: document.querySelectorAll('[data-testid="video-group"]').length,
        articles: document.querySelectorAll('[data-testid="video-group"] article').length,
        lanes: document.querySelectorAll(".video-trim-lane").length,
        loading: document.querySelectorAll(".video-trim-loading").length,
        buttonDisabled: document.querySelector('[data-testid="video-output-actions"] button')?.disabled,
        bodyText: document.body.innerText.slice(0, 1200),
        videos: Array.from(document.querySelectorAll("video")).map((video) => ({ readyState: video.readyState, duration: video.duration, error: video.error?.message })),
      })).catch((evaluationError) => ({ evaluationError: String(evaluationError) }));
      throw new Error(`Audit UI did not become ready: ${JSON.stringify(state)}`);
    }
  }

  async function clickElement(auditPage, selector, index = 0) {
    await auditPage.waitForSelector(selector, { timeout: 15_000 });
    const handles = await auditPage.$$(selector);
    const handle = handles[index];
    if (!handle) throw new Error(`Missing UI element ${selector}[${index}]`);
    await handle.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await sleep(40);
    await handle.click();
    await sleep(60);
  }

  async function clickButtonByText(auditPage, containerSelector, text) {
    await auditPage.waitForFunction(({ selector, needle }) => {
      const container = document.querySelector(selector);
      if (!container) return false;
      return Array.from(container.querySelectorAll("button")).some((button) => (button.textContent ?? "").includes(needle));
    }, { timeout: 10_000 }, { selector: containerSelector, needle: text });
    const buttons = await auditPage.$$(`${containerSelector} button`);
    for (const button of buttons) {
      const label = await button.evaluate((element) => element.textContent ?? "");
      if (!label.includes(text)) continue;
      await button.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      await sleep(30);
      await button.click();
      await sleep(80);
      return;
    }
    throw new Error(`Button containing "${text}" was not found in ${containerSelector}`);
  }

  async function setAuditEditMode(auditPage, mode) {
    const selector = `[data-testid="video-edit-mode"] [data-value="${mode}"]`;
    await clickElement(auditPage, selector);
    await auditPage.waitForFunction(({ selector: target, expected }) => (
      document.querySelector(target)?.getAttribute("aria-pressed") === expected
    ), { timeout: 5000 }, { selector, expected: "true" });
  }

  async function setAuditTrackTarget(auditPage, target) {
    const selector = `[data-testid="video-track-target"] [data-value="${target}"]`;
    await clickElement(auditPage, selector);
    await auditPage.waitForFunction(({ selector: targetSelector }) => (
      document.querySelector(targetSelector)?.getAttribute("aria-pressed") === "true"
    ), { timeout: 5000 }, { selector });
  }

  async function activateAuditCard(auditPage, fileName) {
    await auditPage.waitForFunction((name) => (
      Array.from(document.querySelectorAll('[data-testid="video-group"] article')).some((article) => (article.textContent ?? "").includes(name))
    ), { timeout: 15_000 }, fileName);
    const articles = await auditPage.$$('[data-testid="video-group"] article');
    let target = null;
    for (const article of articles) {
      const text = await article.evaluate((element) => element.textContent ?? "");
      if (text.includes(fileName)) { target = article; break; }
    }
    if (!target) throw new Error(`Card not found for ${fileName}`);
    await target.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await sleep(50);
    const footer = await target.$(".video-card-footer strong");
    await (footer ?? target).click();
    await auditPage.waitForFunction((name) => {
      const activeCard = document.querySelector('[data-testid="video-group"] article[data-active]');
      const activeLane = document.querySelector(".video-trim-lane[data-active]");
      return Boolean(activeCard?.textContent?.includes(name)) && Boolean(activeLane?.textContent?.includes(name));
    }, { timeout: 5000 }, fileName);
    await sleep(120);
  }

  async function seekTimelineByRuler(auditPage, time) {
    const metrics = await auditPage.evaluate((targetTime) => {
      const ruler = document.querySelector('.video-timeline [role="slider"][aria-label="시간 눈금자"]');
      if (!ruler) return null;
      ruler.scrollIntoView({ block: "center", behavior: "instant" });
      const rect = ruler.getBoundingClientRect();
      const max = Number(ruler.getAttribute("aria-valuemax")) || 0;
      if (!(rect.width > 0) || !(max > 0)) return null;
      const ratio = Math.min(1, Math.max(0, targetTime / max));
      return { x: rect.left + Math.min(rect.width - 1, ratio * rect.width), y: rect.top + rect.height / 2 };
    }, time);
    if (!metrics) throw new Error(`Timeline ruler is unavailable for seek ${time}`);
    await auditPage.mouse.click(metrics.x, metrics.y);
    await auditPage.waitForFunction((expected) => {
      const playhead = document.querySelector('[data-testid="video-timeline-playhead"]');
      return playhead && Math.abs(Number(playhead.getAttribute("aria-valuenow")) - expected) <= 0.12;
    }, { timeout: 5000 }, time);
    await sleep(80);
  }

  async function addTimelineSegment(auditPage) {
    const before = await readTimelineSegments(auditPage);
    await clickElement(auditPage, '[data-testid="video-timeline-add-segment"]');
    await auditPage.waitForFunction((expected) => (
      document.querySelectorAll('[data-testid="video-timeline-segment"]').length === expected
    ), { timeout: 5000 }, before.length + 1);
    await auditPage.waitForFunction(() => (
      document.querySelectorAll(".video-timeline input[type='number']").length >= 2
    ), { timeout: 5000 });
  }

  async function selectFirstTimelineSegment(auditPage) {
    await auditPage.waitForSelector('.video-timeline button[aria-label^="구간 "][aria-label$=" 선택"]', { timeout: 10_000 });
    const chips = await auditPage.$$('.video-timeline button[aria-label^="구간 "][aria-label$=" 선택"]');
    if (!chips.length) throw new Error("Timeline segment chip is missing");
    await chips[0].evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await chips[0].click();
    await auditPage.waitForFunction(() => (
      document.querySelectorAll(".video-timeline input[type='number']").length >= 2
    ), { timeout: 5000 });
    await sleep(60);
  }

  async function replaceTimelineInputValue(auditPage, inputIndex, text, { pressEnter = true } = {}) {
    const inputs = await auditPage.$$(".video-timeline input[type='number']");
    const input = inputs[inputIndex];
    if (!input) throw new Error(`Timeline number input ${inputIndex} is missing`);
    await input.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await input.click();
    await auditPage.keyboard.down("Control");
    await auditPage.keyboard.press("a");
    await auditPage.keyboard.up("Control");
    await auditPage.keyboard.press("Backspace");
    await auditPage.keyboard.type(String(text));
    if (pressEnter) await auditPage.keyboard.press("Enter");
    await sleep(60);
  }

  async function setTimelineEdge(auditPage, edge, value) {
    await replaceTimelineInputValue(auditPage, edge === "start" ? 0 : 1, value);
    try {
      await auditPage.waitForFunction(({ edge: targetEdge, expected }) => {
        const segment = document.querySelector('[data-testid="video-timeline-segment"][data-active]')
          ?? document.querySelector('[data-testid="video-timeline-segment"]');
        const handle = segment?.querySelector(`[data-testid="video-timeline-handle-${targetEdge}"]`);
        if (!handle) return false;
        return Math.abs(Number(handle.getAttribute("aria-valuenow")) - expected) <= 0.011;
      }, { timeout: 5000 }, { edge, expected: Number(value) });
    } catch (error) {
      const state = await auditPage.evaluate(() => ({
        segments: Array.from(document.querySelectorAll('[data-testid="video-timeline-segment"]')).map((segment) => ({
          active: segment.hasAttribute("data-active"),
          start: segment.querySelector('[data-testid="video-timeline-handle-start"]')?.getAttribute("aria-valuenow"),
          end: segment.querySelector('[data-testid="video-timeline-handle-end"]')?.getAttribute("aria-valuenow"),
        })),
        inputs: Array.from(document.querySelectorAll(".video-timeline input[type='number']")).map((input) => input.value),
      }));
      throw new Error(`setTimelineEdge(${edge}, ${value}) failed: ${JSON.stringify(state)}`);
    }
  }

  async function setSegmentRange(auditPage, start, end) {
    await setTimelineEdge(auditPage, "end", end);
    await setTimelineEdge(auditPage, "start", start);
  }

  async function setTrimLaneEnd(auditPage, fileName, value) {
    const lanes = await auditPage.$$(".video-trim-lane");
    let target = null;
    for (const lane of lanes) {
      const text = await lane.evaluate((element) => element.textContent ?? "");
      if (text.includes(fileName)) { target = lane; break; }
    }
    if (!target) throw new Error(`Trim lane not found for ${fileName}`);
    const input = await target.$('[data-trim-boundary="end"] input');
    if (!input) throw new Error(`Trim end input not found for ${fileName}`);
    await input.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await input.click();
    await auditPage.keyboard.down("Control");
    await auditPage.keyboard.press("a");
    await auditPage.keyboard.up("Control");
    await auditPage.keyboard.press("Backspace");
    await auditPage.keyboard.type(String(value));
    await auditPage.keyboard.press("Enter");
    await auditPage.waitForFunction(({ name, expected }) => {
      const lane = Array.from(document.querySelectorAll(".video-trim-lane")).find((element) => (element.textContent ?? "").includes(name));
      const endInput = lane?.querySelector('[data-trim-boundary="end"] input');
      return endInput?.value === expected;
    }, { timeout: 5000 }, { name: fileName, expected: Number(value).toFixed(2) });
    await sleep(60);
  }

  async function clickOutputAndDownload(auditPage, expectedCount) {
    await clickElement(auditPage, '[data-testid="video-output-actions"] button');
    await auditPage.waitForFunction((expected) => {
      const progress = document.querySelector(".ui-operation-progress");
      if (progress?.classList.contains("ui-status-error")) return true;
      if (!progress?.classList.contains("ui-status-success")) return false;
      return document.querySelectorAll('[data-testid="video-result-download"]').length === expected;
    }, { timeout: PAGE_TIMEOUT_MS }, expectedCount);
    const state = await auditPage.evaluate(() => ({
      status: document.querySelector(".ui-operation-progress")?.className ?? "",
      message: document.querySelector(".ui-operation-current-message")?.textContent ?? "",
      links: Array.from(document.querySelectorAll('[data-testid="video-result-download"]')).map((anchor) => anchor.getAttribute("download") ?? ""),
    }));
    if (state.status.includes("ui-status-error")) throw new Error(`Export failed: ${state.message}`);
    assert.equal(state.links.length, expectedCount, `result download count: ${JSON.stringify(state.links)}`);
    const linkHandles = await auditPage.$$('[data-testid="video-result-download"]');
    const results = [];
    for (let index = 0; index < state.links.length; index += 1) {
      const fileName = state.links[index];
      assert.ok(fileName, `result download ${index} has no download filename`);
      const destination = path.join(outputDirectory, fileName);
      await fs.rm(destination, { force: true });
      await linkHandles[index].evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      await sleep(30);
      await linkHandles[index].click();
      await waitForDownloadedFile(destination);
      results.push({ fileName, path: destination, bytes: (await fs.stat(destination)).size });
    }
    return results;
  }

  async function waitForDownloadedFile(filePath) {
    const deadline = Date.now() + 120_000;
    let prior = -1;
    let stable = 0;
    while (Date.now() < deadline) {
      const size = await fs.stat(filePath).then((stat) => stat.size, () => -1);
      stable = size > 0 && size === prior ? stable + 1 : 0;
      if (stable >= 3) return;
      prior = size;
      await sleep(250);
    }
    throw new Error(`Timed out downloading ${path.basename(filePath)}`);
  }

  async function seekAuditPreviewVideo(auditPage, target) {
    const result = await auditPage.evaluate((time) => new Promise((resolve) => {
      const video = document.querySelector(".video-live-preview-player video");
      if (!(video instanceof HTMLVideoElement)) { resolve({ ok: false, reason: "missing-video" }); return; }
      let resolved = false;
      const finish = (reason) => {
        if (resolved) return;
        resolved = true;
        video.removeEventListener("seeked", onSeeked);
        video.removeEventListener("timeupdate", onTimeUpdate);
        resolve({ ok: true, reason, currentTime: video.currentTime, readyState: video.readyState, videoWidth: video.videoWidth });
      };
      const onSeeked = () => finish("seeked");
      const onTimeUpdate = () => { if (Math.abs(video.currentTime - time) <= 0.35) finish("timeupdate"); };
      video.addEventListener("seeked", onSeeked);
      video.addEventListener("timeupdate", onTimeUpdate);
      video.currentTime = time;
      window.setTimeout(() => finish("timeout"), 3000);
    }), target);
    await sleep(150);
    return result;
  }

  async function selectHevcCodec(auditPage) {
    await auditPage.waitForFunction(() => {
      const select = Array.from(document.querySelectorAll('[data-testid="video-encoding-settings"] select')).find((element) => element.querySelector('option[value="hevc"]'));
      return select instanceof HTMLSelectElement && !select.disabled;
    }, { timeout: 5000 });
    await auditPage.evaluate(() => {
      const select = Array.from(document.querySelectorAll('[data-testid="video-encoding-settings"] select')).find((element) => element.querySelector('option[value="hevc"]'));
      if (!(select instanceof HTMLSelectElement)) throw new Error("HEVC codec select is missing");
      select.value = "hevc";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await auditPage.waitForFunction(() => {
      const select = Array.from(document.querySelectorAll('[data-testid="video-encoding-settings"] select')).find((element) => element.querySelector('option[value="hevc"]'));
      return select instanceof HTMLSelectElement && select.value === "hevc";
    }, { timeout: 5000 });
    await sleep(100);
  }

  async function expectBlockedOutput(auditPage, label) {
    await clickElement(auditPage, '[data-testid="video-output-actions"] button');
    await auditPage.waitForFunction(() => Boolean(document.querySelector(".ui-operation-progress.ui-status-error")), { timeout: PAGE_TIMEOUT_MS });
    const state = await auditPage.evaluate(() => ({
      message: document.querySelector(".ui-operation-current-message")?.textContent ?? "",
      status: document.querySelector(".ui-operation-progress")?.className ?? "",
      downloads: document.querySelectorAll('[data-testid="video-result-download"]').length,
    }));
    assert.ok(state.status.includes("ui-status-error"), `${label} status=${state.status}`);
    assert.equal(state.downloads, 0, `${label} unexpectedly produced downloads`);
    return state.message;
  }

  return {
    openAuditPage,
    withAuditPage,
    runAuditScenario,
    uploadAuditFiles,
    clickElement,
    clickButtonByText,
    setAuditEditMode,
    setAuditTrackTarget,
    activateAuditCard,
    seekTimelineByRuler,
    addTimelineSegment,
    selectFirstTimelineSegment,
    replaceTimelineInputValue,
    setTimelineEdge,
    setSegmentRange,
    setTrimLaneEnd,
    clickOutputAndDownload,
    waitForDownloadedFile,
    seekAuditPreviewVideo,
    selectHevcCodec,
    expectBlockedOutput,
  };
}
