import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright";
import { generatorTemplate } from "./helpers/document-generator-fixtures.mjs";
import { startRecoveryServer } from "./recovery-server.mjs";
import {
  ADSENSE_SCRIPT_URL,
  assertNoRealNetwork,
  createCounters,
  installAdFirewall,
} from "./helpers/ad-stub.mjs";

// WU2 (adsense-recheck-20260919): AdSense eligibility state-transition smoke.
// Fail-closed: every external HTTP(S) request except the exact production
// AdSense script URL is aborted. The exact URL is answered with a local stub.
// Real ad requests / clicks never happen; "allowedExternal" must stay 0.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT_DIR = process.env.WORKLAZY_AD_ARTIFACT_DIR
  ? path.resolve(process.env.WORKLAZY_AD_ARTIFACT_DIR)
  : path.join(REPO_ROOT, "tests", "visual-artifacts", "adsense-recheck");
const DIST_ROOT = process.env.WORKLAZY_AD_DIST ? path.resolve(process.env.WORKLAZY_AD_DIST) : path.join(REPO_ROOT, "dist");
const RESULTS_FILE = path.join(ARTIFACT_DIR, "ad-smoke-results.json");
const DISCRIMINATION_FILE = path.join(ARTIFACT_DIR, "ad-smoke-discrimination.json");
const PORT = Number(process.env.RECOVERY_TEST_PORT || "4182");
const CHROME = process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome";
const DISCRIMINATE = process.argv.includes("--discriminate");
const ONLY = (process.argv.find((arg) => arg.startsWith("--only=")) ?? "").slice("--only=".length);
const TEXT_TOOLS_CHUNK_PREFIX = "TextToolsPage-";
const unexpectedDialogEvents = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toISOString();

function resetServer(server) {
  server.state.fault = "";
  server.state.asset = "AudioStudioPage-";
  server.state.remaining = Infinity;
  server.state.delay = 0;
  server.state.transform = null;
}

function summarizeServerRequests(requests) {
  return requests.map((entry) => ({
    pathname: entry.pathname,
    status: entry.status,
    destination: entry.destination ?? null,
  }));
}

async function newTrackedContext(browser, server, {
  consent = "granted",
  stub = true,
  viewport = null,
  serviceWorkers = "allow",
  dialogPolicy = null,
} = {}) {
  const counters = createCounters();
  const docs = [];
  const dialogs = [];
  const unexpectedDialogs = [];
  const guardEvents = [];
  const pagehideEvents = [];
  const errors = [];
  const context = await browser.newContext({
    locale: "ko-KR",
    serviceWorkers,
    ...(viewport ? { viewport } : { viewport: { width: 1365, height: 900 } }),
  });
  await installAdFirewall(context, server.url, counters, { stub });
  await context.addInitScript((preset) => {
    window.__WORKLAZY_MOCK_PROVIDERS__ = true;
    window.__wlNav = { push: 0, replace: 0 };
    window.__wlSmokeDocumentToken = crypto.randomUUID();
    try {
      const priorPagehide = window.sessionStorage.getItem("__wlSmokePriorPagehide");
      if (priorPagehide) {
        console.debug(`__WL_SMOKE_PAGEHIDE__${priorPagehide}`);
        window.sessionStorage.removeItem("__wlSmokePriorPagehide");
      }
    } catch { /* Console delivery from the source document remains the fallback. */ }
    const originalShowModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function (...args) {
      if (this.dataset.testid === "unsaved-work-dialog") {
        console.debug(`__WL_SMOKE_GUARD__${JSON.stringify({
          documentToken: window.__wlSmokeDocumentToken,
          url: window.location.href,
        })}`);
      }
      return Reflect.apply(originalShowModal, this, args);
    };
    window.addEventListener("pagehide", (event) => {
      const detail = JSON.stringify({
        documentToken: window.__wlSmokeDocumentToken,
        url: window.location.href,
        persisted: event.persisted,
      });
      try {
        window.sessionStorage.setItem("__wlSmokePriorPagehide", detail);
      } catch { /* The live console event remains the fallback. */ }
      console.debug(`__WL_SMOKE_PAGEHIDE__${detail}`);
    });
    for (const name of ["pushState", "replaceState"]) {
      const original = window.history[name].bind(window.history);
      window.history[name] = (...args) => {
        window.__wlNav[name === "pushState" ? "push" : "replace"] += 1;
        return original(...args);
      };
    }
    if (preset !== "unset") {
      try {
        window.localStorage.setItem("worklazy_privacy_consent_v2", preset);
      } catch { /* Storage may be unavailable; consent stays unset. */ }
    }
  }, consent);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  // Document commits: CDP loaderId changes on the main frame. Playwright's
  // framenavigated also fires for same-document history updates, so it must
  // not be used for the S6 "exactly one new document" count. Full loaderIds
  // are compared; only the display is shortened.
  const docCommits = [];
  let mainFrameId = "";
  let cdp = null;
  try {
    cdp = await context.newCDPSession(page);
    await cdp.send("Page.enable");
    mainFrameId = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;
    cdp.on("Page.frameNavigated", (event) => {
      const frame = event.frame;
      if (frame.id !== mainFrameId) return;
      if (!/^https?:/.test(frame.url)) return;
      const last = docCommits[docCommits.length - 1];
      if (!last || last.loaderId !== frame.loaderId) {
        docCommits.push({ url: frame.url, loaderId: frame.loaderId, loaderShort: String(frame.loaderId).slice(-6), time: now() });
      }
    });
  } catch {
    cdp = null;
  }
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) {
      const url = frame.url();
      if (/^https?:/.test(url)) docs.push({ url, time: now() });
    }
  });
  page.on("console", (message) => {
    const text = message.text();
    for (const [prefix, sink] of [["__WL_SMOKE_GUARD__", guardEvents], ["__WL_SMOKE_PAGEHIDE__", pagehideEvents]]) {
      if (!text.startsWith(prefix)) continue;
      try {
        const parsed = JSON.parse(text.slice(prefix.length));
        if (prefix === "__WL_SMOKE_GUARD__" || !sink.some((entry) => entry.documentToken === parsed.documentToken && entry.url === parsed.url)) {
          sink.push({ ...parsed, time: now() });
        }
      } catch {
        errors.push(`invalid smoke event: ${prefix}`);
      }
    }
  });
  page.on("dialog", async (dialog) => {
    const observed = { type: dialog.type(), message: dialog.message(), time: now() };
    const decision = dialogPolicy?.({ ...observed, index: dialogs.length }) ?? {};
    const expected = decision.expected === true;
    const handling = decision.action === "accept" ? "accept" : "dismiss";
    const entry = { ...observed, expected, handling };
    dialogs.push(entry);
    if (!expected) {
      unexpectedDialogs.push(entry);
      unexpectedDialogEvents.push(entry);
    }
    try {
      if (handling === "accept") await dialog.accept();
      else await dialog.dismiss();
    } catch (error) {
      entry.handlingError = String(error).slice(0, 500);
    }
  });
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 500)));
  return { context, page, cdp, counters, docs, docCommits, dialogs, unexpectedDialogs, guardEvents, pagehideEvents, errors };
}

async function observe(page) {
  return {
    url: page.url(),
    title: await page.title().catch(() => ""),
    scripts: await page.locator("script[data-worklazy-adsense]").count(),
    loads: await page.evaluate(() => window.__wlAdStub?.loads ?? 0).catch(() => 0),
    routeError: await page.locator("[data-route-error]").count(),
    loading: await page.locator(".tool-route-loading").count(),
    nav: await page.evaluate(() => ({ ...(window.__wlNav ?? { push: 0, replace: 0 }) })).catch(() => ({ push: 0, replace: 0 })),
  };
}

async function waitReady(page, timeout = 30_000) {
  await page.waitForFunction(
    () => !document.querySelector(".tool-route-loading") && !document.querySelector("[data-route-error]"),
    { timeout },
  );
}

async function waitRouteError(page, timeout = 40_000) {
  await page.waitForSelector("[data-route-error]", { timeout });
}

async function screenshot(page, name) {
  const file = path.join(ARTIFACT_DIR, `${name}.png`);
  await page.screenshot({ path: file });
  return path.relative(REPO_ROOT, file);
}

function counterSnapshot(counters) {
  return {
    attempt: counters.attempt,
    stub: counters.stub,
    blocked: counters.blocked,
    blockedAnalytics: counters.blockedAnalytics,
    allowedExternal: counters.allowedExternal,
  };
}

// Runtime provenance recorded with results (plain record, no further claim).
async function buildProvenance() {
  let runHead = "unknown";
  try {
    runHead = execSync("git rev-parse --short HEAD", { cwd: REPO_ROOT, encoding: "utf8" }).trim() || "unknown";
  } catch {
    // runHead stays "unknown"; recorded as-is.
  }
  let distMtime = "unknown";
  try {
    distMtime = (await fs.stat(path.join(DIST_ROOT, "index.html"))).mtime.toISOString();
  } catch {
    // distMtime stays "unknown"; recorded as-is.
  }
  return { runHead, distMtime };
}

// Case status vocabulary (PLAN §8): "pass" / "not-applicable" / "unverified" /
// "not-reproduced" / "recorded" / "fail". Only "fail" fails the run; the other
// non-pass states are reported separately and never summed as passes.
async function runCase(name, fn) {
  const started = now();
  const unexpectedStart = unexpectedDialogEvents.length;
  try {
    const detail = await fn();
    const unexpectedDialogs = unexpectedDialogEvents.slice(unexpectedStart);
    assert.equal(unexpectedDialogs.length, 0, `${name}: unexpected native dialogs ${JSON.stringify(unexpectedDialogs)}`);
    const status = detail.status ?? "pass";
    console.log(`${status.toUpperCase()} ${name}`);
    return { name, status, started, ended: now(), ...detail };
  } catch (error) {
    console.log(`FAIL ${name}: ${String(error).split("\n")[0]}`);
    const failureCounters = error && typeof error === "object" && "counters" in error
      ? error.counters
      : undefined;
    return {
      name, status: "fail", started, ended: now(),
      ...(failureCounters !== undefined ? { counters: failureCounters } : {}),
      unexpectedDialogs: unexpectedDialogEvents.slice(unexpectedStart),
      failure: String(error).slice(0, 2000),
    };
  }
}

async function scenarioS1(browser, server) {
  // Legacy stored preferences no longer gate scripts on an eligible page.
  const cases = [];
  for (const consent of ["unset", "denied"]) {
    cases.push(await runCase(`S1-${consent}`, async () => {
      resetServer(server);
      const tracked = await newTrackedContext(browser, server, { consent });
      const mark = server.state.requests.length;
      try {
        await tracked.page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
        await waitReady(tracked.page);
        await tracked.page.waitForFunction(() => window.__wlAdStub?.loads === 1);
        const obs = await observe(tracked.page);
        assert.equal(obs.scripts, 1, `S1-${consent}: one ad script`);
        assert.equal(obs.loads, 1, `S1-${consent}: stub loads once`);
        assert.equal(tracked.counters.attempt, 1, `S1-${consent}: one ad request attempt`);
        assertNoRealNetwork(tracked.counters, `S1-${consent}`);
        const shot = await screenshot(tracked.page, `S1-${consent}`);
        return { lang: "ko", url: obs.url, status: "pass", note: "legacy preference ignored; script 1, stub 1", scripts: obs.scripts, counters: counterSnapshot(tracked.counters), docs: tracked.docs, docCommits: tracked.docCommits, serverRequests: summarizeServerRequests(server.state.requests.slice(mark)), evidence: shot };
      } finally {
        await tracked.context.close();
      }
    }));
  }
  return cases;
}

async function checkS2(browser, server, lang) {
  resetServer(server);
  const tracked = await newTrackedContext(browser, server, { consent: "granted" });
  const mark = server.state.requests.length;
  try {
    await tracked.page.goto(`${server.url}/${lang}/tools/text-tools/`, { waitUntil: "domcontentloaded" });
    await waitReady(tracked.page);
    await tracked.page.waitForFunction(() => window.__wlAdStub?.loads === 1);
    const obs = await observe(tracked.page);
    assert.equal(obs.scripts, 1, `S2-${lang}: exactly one ad script tag`);
    assert.equal(tracked.counters.attempt, 1, `S2-${lang}: exactly one ad request attempt`);
    assert.equal(tracked.counters.stub, 1, `S2-${lang}: attempt answered by stub`);
    assert.equal(obs.loads, 1, `S2-${lang}: stub loaded once`);
    assertNoRealNetwork(tracked.counters, `S2-${lang}`);
    // Let the .page-enter 0.42s entrance animation finish before capture.
    await sleep(900);
    const shot = await screenshot(tracked.page, `S2-${lang}`);
    return { lang, url: obs.url, status: "pass", note: "script 1, stub 1, real 0", scripts: obs.scripts, loads: obs.loads, counters: counterSnapshot(tracked.counters), docs: tracked.docs, docCommits: tracked.docCommits, externalLog: tracked.counters.log, serverRequests: summarizeServerRequests(server.state.requests.slice(mark)), evidence: shot };
  } finally {
    await tracked.context.close();
  }
}

async function scenarioS3(browser, server) {
  return [await runCase("S3-delay", async () => {
    resetServer(server);
    server.state.asset = TEXT_TOOLS_CHUNK_PREFIX;
    server.state.delay = 2000;
    server.state.remaining = Infinity;
    const tracked = await newTrackedContext(browser, server, { consent: "granted" });
    const mark = server.state.requests.length;
    try {
      const t0 = Date.now();
      await tracked.page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await tracked.page.waitForSelector(".tool-route-loading", { timeout: 15_000 });
      const tLoading = Date.now();
      const during = await observe(tracked.page);
      assert.equal(during.scripts, 0, "S3: no ad script while route is pending");
      await waitReady(tracked.page, 40_000);
      const tReady = Date.now();
      await tracked.page.waitForFunction(() => window.__wlAdStub?.loads === 1, { timeout: 10_000 });
      const obs = await observe(tracked.page);
      assert.equal(obs.scripts, 1, "S3: ad script present after load");
      assert.equal(obs.loads, 1, "S3: stub loaded once after load");
      assert.ok(tReady - t0 >= 1800, `S3: injected delay must be observable (ready after ${tReady - t0}ms)`);
      assertNoRealNetwork(tracked.counters, "S3");
      const shot = await screenshot(tracked.page, "S3-ready");
      return {
        lang: "ko", status: "pass", note: "loading observed, then script 1",
        loadingObservedMs: tLoading - t0, readyAfterMs: tReady - t0,
        scriptsDuringLoading: during.scripts, scripts: obs.scripts, loads: obs.loads,
        counters: counterSnapshot(tracked.counters), docs: tracked.docs, docCommits: tracked.docCommits,
        serverRequests: summarizeServerRequests(server.state.requests.slice(mark)), evidence: shot,
      };
    } finally {
      resetServer(server);
      await tracked.context.close();
    }
  })];
}

async function scenarioS4(browser, server) {
  return [await runCase("S4-chunk-failure", async () => {
    resetServer(server);
    server.state.asset = TEXT_TOOLS_CHUNK_PREFIX;
    server.state.fault = "404";
    server.state.remaining = Infinity;
    const tracked = await newTrackedContext(browser, server, { consent: "granted" });
    const mark = server.state.requests.length;
    const recoveryEvents = [], navigationEvents = [];
    const diagnosticSession = await tracked.context.newCDPSession(tracked.page);
    await diagnosticSession.send("Page.enable");
    for (const event of ["Page.frameRequestedNavigation", "Page.frameScheduledNavigation", "Page.frameClearedScheduledNavigation"]) {
      diagnosticSession.on(event, (detail) => navigationEvents.push({ event, ...detail }));
    }
    tracked.page.on("console", (message) => {
      const prefix = "__WL_S4_RECOVERY__";
      if (message.text().startsWith(prefix)) recoveryEvents.push(JSON.parse(message.text().slice(prefix.length)));
    });
    await tracked.page.addInitScript(() => {
      const record = (event) => console.debug(`__WL_S4_RECOVERY__${JSON.stringify({
        event, documentToken: window.__wlSmokeDocumentToken, url: location.href,
        retryKeys: Object.keys(sessionStorage).filter((key) => key.startsWith("worklazy_tool_reload:")),
      })}`);
      window.addEventListener("vite:preloadError", () => record("vite:preloadError"));
      window.addEventListener("beforeunload", () => record("beforeunload"));
    });
    try {
      await tracked.page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      // S4: After chunk fails → recovery reload fails → error boundary navigates to /error
      // Wait for either: [data-route-error] on same page OR URL change to /error page
      try {
        await Promise.race([
          tracked.page.waitForSelector("[data-route-error]", { timeout: 40_000 }),
          tracked.page.waitForURL((url) => url.pathname === "/ko/error/" || url.pathname === "/ko/error", { timeout: 40_000 }),
        ]);
      } catch (error) {
        return {
          lang: "ko", status: "fail",
          reason: "did not reach error boundary (in-place or /error page)",
          method: "chunk 404 injection + recovery + error boundary",
          docCommits: [...tracked.docCommits],
          serverRequests: summarizeServerRequests(server.state.requests.slice(mark)),
          counters: counterSnapshot(tracked.counters),
        };
      }
      const obs = await observe(tracked.page);
      // Contract: final document must have 0 ad scripts and 0 stubs (regardless of whether error is in-place or on /error)
      assert.equal(obs.scripts, 0, "S4: no ad script in the error document");
      assert.equal(obs.loads, 0, "S4: stub must not load");
      assert.equal(tracked.counters.stub, 0, "S4: no stub served");
      assertNoRealNetwork(tracked.counters, "S4");
      const requests = server.state.requests.slice(mark);
      const chunk404 = requests.filter((entry) => entry.pathname.includes(TEXT_TOOLS_CHUNK_PREFIX) && entry.status === 404).length;
      // Contract: chunk must fail on initial load AND after the single recovery reload
      assert.ok(chunk404 >= 2, `S4: chunk must fail on initial load and after the single recovery reload (got ${chunk404})`);
      // Verify recovery reload happened (docCommits shows document reloads)
      const docCount = tracked.docCommits.length;
      const shot = await screenshot(tracked.page, "S4-error");
      return {
        lang: "ko", status: "pass", note: "chunk 404 → recovery reload → error page",
        scripts: obs.scripts, counters: counterSnapshot(tracked.counters),
        docCommits: tracked.docCommits.map((entry) => ({ ...entry })),
        reloads: Math.max(0, docCount - 1),
        chunk404Count: chunk404,
        finalUrl: obs.url,
        serverRequests: summarizeServerRequests(requests),
        evidence: shot,
      };
    } finally {
      // Preserve failed assertions and the document/request sequence independently.
      // Observation only: recovery handlers and the >=2 expectation stay unchanged.
      await sleep(500);
      const requests = server.state.requests.slice(mark);
      const observation = await observe(tracked.page).catch(() => null);
      const evidence = await screenshot(tracked.page, "S4-final-observation").catch(() => null);
      await fs.writeFile(path.join(ARTIFACT_DIR, "S4-diagnostics.json"), `${JSON.stringify({
        recoveryEvents, navigationEvents, observation, docs: tracked.docs, docCommits: tracked.docCommits,
        chunk404Count: requests.filter((entry) => entry.pathname.includes(TEXT_TOOLS_CHUNK_PREFIX) && entry.status === 404).length,
        serverRequests: requests, counters: counterSnapshot(tracked.counters), evidence,
      }, null, 2)}\n`);
      resetServer(server);
      await tracked.context.close();
    }
  })];
}

async function moveToPublic(browser, server, { lang, target, tag }) {
  // Ordinary tool changes stay in one document; the loaded provider script is reused.
  resetServer(server);
  const tracked = await newTrackedContext(browser, server, { consent: "granted" });
  const from = `${server.url}/${lang}/tools/text-tools/`;
  await tracked.page.goto(from, { waitUntil: "domcontentloaded" });
  await waitReady(tracked.page);
  const before = await observe(tracked.page);
  assert.equal(before.scripts, 1, `${tag}: ad script must be present before the move`);
  const commitsBefore = tracked.docCommits.length;
  const mark = server.state.requests.length;
  const href = `/${lang}${target}`;
  const link = tracked.page.locator(`.sidebar a[href="${href}"]`).first();
  await link.scrollIntoViewIfNeeded();
  await link.click();
  await tracked.page.waitForURL((url) => url.pathname.replace(/\/$/, "") === href, { timeout: 30_000 });
  await waitReady(tracked.page);
  const after = await observe(tracked.page);
  const movedDocs = tracked.docCommits.slice(commitsBefore).map((entry) => ({ ...entry }));
  assert.equal(movedDocs.length, 0, `${tag}: ordinary tool navigation must not reload for old ad exclusions`);
  assert.equal(after.scripts, 1, `${tag}: provider script is retained once`);
  assert.equal(tracked.counters.stub, 1, `${tag}: no duplicate provider initialization`);
  assertNoRealNetwork(tracked.counters, tag);
  const requests = server.state.requests.slice(mark);
  const redirects = requests.filter((entry) => entry.status === 301).map((entry) => entry.pathname);
  return {
    tracked, before, after, movedDocs, redirects,
    detail: {
      lang, from: before.url, to: after.url, status: "pass",
      scripts: after.scripts, stubLoads: tracked.counters.stub,
      docCommits: tracked.docCommits.map((entry) => ({ ...entry })),
      spaBeforeClick: { ...before.nav },
      spaAfterClick: { ...after.nav },
      serverRedirects301: redirects,
      counters: counterSnapshot(tracked.counters), serverRequests: summarizeServerRequests(requests),
    },
  };
}

async function scenarioS6S7(browser, server) {
  const results = [];
  const moves = [
    { lang: "ko", target: "/tools/hwp-editor", tag: "S6-ko-hwp" },
    { lang: "ko", target: "/tools/document-compare", tag: "S6-ko-doccompare" },
    { lang: "ko", target: "/tools/pdf-editor", tag: "S6-ko-pdf-root" },
    { lang: "en", target: "/tools/document-compare", tag: "S6-en-doccompare" },
    { lang: "en", target: "/tools/pdf-editor", tag: "S6-en-pdf-root" },
  ];
  // Only the exact /tools/pdf-editor/merge route lacks an SPA link (sidebar
  // catalog, /{lang}/tools/ index, text-tools page, and the pdf-editor
  // internal nav all lack it). The PDF path family IS reachable via the
  // /tools/pdf-editor root NavLink, covered by S6-ko/en-pdf-root below.
  // Direct entry is covered by S8 (KO root/ocr, EN merge).
  results.push(await runCase("S6-ko-merge", async () => {
    resetServer(server);
    const tracked = await newTrackedContext(browser, server, { consent: "granted" });
    try {
      await tracked.page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await waitReady(tracked.page);
      const onTool = await tracked.page.locator('a[href$="/tools/pdf-editor/merge"]').count();
      await tracked.page.goto(`${server.url}/ko/tools/`, { waitUntil: "domcontentloaded" });
      await sleep(2000);
      const onIndex = await tracked.page.locator('a[href$="/tools/pdf-editor/merge"]').count();
      assert.equal(onTool + onIndex, 0, "S6-ko-merge: no SPA link to the merge route is expected");
      assertNoRealNetwork(tracked.counters, "S6-ko-merge");
      return {
        lang: "ko",
        status: "not-applicable",
        reason: "no SPA link to the exact /tools/pdf-editor/merge route (PDF family move covered by S6-ko/en-pdf-root; direct entry by S8)",
        mergeLinksOnAllowedPage: onTool, mergeLinksOnToolsIndex: onIndex,
        counters: counterSnapshot(tracked.counters), docCommits: [...tracked.docCommits],
      };
    } finally {
      await tracked.context.close();
    }
  }));
  let s7Session = null;
  for (const move of moves) {
    const outcome = await runCase(move.tag, async () => {
      const { tracked, detail } = await moveToPublic(browser, server, move);
      const shot = await screenshot(tracked.page, move.tag);
      if (move.tag === "S6-ko-hwp") s7Session = tracked;
      else await tracked.context.close();
      return { ...detail, evidence: shot };
    });
    results.push(outcome);
    if (outcome.status === "fail" && s7Session) {
      await s7Session.context.close().catch(() => {});
      s7Session = null;
    }
  }
  // S7: back navigation is a normal SPA revisit, not an exclusion reload.
  results.push(await runCase("S7-back", async () => {
    assert.ok(s7Session, "S7 requires the S6-ko-hwp session");
    const { page, counters, docCommits } = s7Session;
    const docsBefore = docCommits.length;
    try {
      await page.goBack({ timeout: 30_000 });
      await page.waitForURL(/\/tools\/text-tools/, { timeout: 30_000 });
      await waitReady(page, 30_000);
      const obs = await observe(page);
      assert.equal(docCommits.length, docsBefore, "S7: ordinary back navigation stays in the same document");
      assert.equal(obs.scripts, 1, "S7: ad script remains present on return");
      assert.ok(obs.scripts <= 1, "S7: no duplicate ad script tags");
      assertNoRealNetwork(counters, "S7");
      const shot = await screenshot(page, "S7-back");
      return {
        lang: "ko", status: "pass",
        scripts: obs.scripts, loads: obs.loads,
        docCommits: docCommits.map((entry) => ({ ...entry })), newCommits: docCommits.length - docsBefore,
        spaMoves: { ...obs.nav }, counters: counterSnapshot(counters), evidence: shot,
      };
    } finally {
      await s7Session.context.close();
    }
  }));
  return results;
}

const S8_ENTRIES = [
  { path: "/ko/tools/pdf-editor/" },
  { path: "/ko/tools/pdf-editor/ocr/" },
  { path: "/ko/tools/hwp-editor/" },
  { path: "/ko/tools/document-compare/" },
  { path: "/ko/tools/document-compare/results/1/", expiredMarker: '[data-testid="document-expired-result"]', expectAds: false },
  { path: "/ko/tools/pdf-compare/" },
  { path: "/ko/tools/text-compare/" },
  { path: "/ko/tools/image-compare/" },
  { path: "/ko/tools/folder-compare/" },
  { path: "/en/tools/text-compare/" },
  { path: "/en/tools/image-compare/" },
  { path: "/en/tools/folder-compare/" },

  { path: "/ko/tools/office-editor/", landing: true, expectAds: true },
  { path: "/ko/tools/office-editor/app/", expectAds: false },
  { path: "/ko/tools/excel-merger/xls-preserve/", expectAds: false },
  { path: "/ko/tools/document-redactor/" },
  { path: "/en/tools/pdf-editor/merge/" },
  { path: "/en/tools/document-compare/" },
];

async function scenarioS8(browser, server) {
  const results = [];
  for (const entry of S8_ENTRIES) {
    const tag = `S8-${entry.path.replaceAll("/", "_")}`;
    results.push(await runCase(tag, async () => {
      resetServer(server);
      const tracked = await newTrackedContext(browser, server, { consent: "granted" });
      const mark = server.state.requests.length;
      try {
        await tracked.page.goto(`${server.url}${entry.path}`, { waitUntil: "domcontentloaded" });
        await tracked.page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
        await sleep(4000);
        const obs = await observe(tracked.page);
        const isolation = await tracked.page.evaluate(() => ({
          office: Boolean(document.querySelector('meta[name="worklazy-office-isolation"]')),
          excel: Boolean(document.querySelector('meta[name="worklazy-excel-preserve-isolation"]')),
          redactor: Boolean(document.querySelector('meta[name="worklazy-redactor-isolation"]')),
          coi: window.crossOriginIsolated ?? null,
          swController: navigator.serviceWorker?.controller?.scriptURL ?? null,
        })).catch(() => ({}));
        const bodyText = await tracked.page.locator("body").innerText().catch(() => "");
        const is404Title = /^Page not found/i.test(obs.title);
        const expired = entry.expiredMarker ? await tracked.page.locator(entry.expiredMarker).count() : 0;
        const expectAds = entry.expectAds !== false;
        assert.equal(obs.scripts, expectAds ? 1 : 0, `${tag}: ready public pages request one ad script; unavailable/expired pages request none`);
        assert.equal(tracked.counters.stub, expectAds ? 1 : 0, `${tag}: exact ad stub count`);
        if (entry.landing) {
          assert.equal(new URL(obs.url).pathname, entry.path, "Office introduction stays on its own route");
          assert.equal(await tracked.page.locator('[data-testid="office-landing-drop"]').count(), 1);
          assert.equal(await tracked.page.locator('[data-ui-component="tool-guide"]').count(), 1);
          assert.equal(tracked.docCommits.length, 1);
        }
        assert.ok(!is404Title, `${tag}: the app must boot (got 404 document title)`);
        if (entry.expiredMarker) {
          assert.ok(expired >= 1, `${tag}: session-expired notice must be shown`);
        } else {
          const booted = bodyText.trim().length > 200 || obs.loading > 0 || obs.routeError > 0;
          assert.ok(booted, `${tag}: empty screen must not count as success`);
        }
        assertNoRealNetwork(tracked.counters, tag);
        const shot = await screenshot(tracked.page, tag);
        return {
          path: entry.path, finalUrl: obs.url, status: "pass", note: expectAds ? "ready public page, script 1" : "unavailable/expired, script 0",
          scripts: obs.scripts, expiredMarkerCount: expired, isolation,
          loading: obs.loading, routeError: obs.routeError, bodyChars: bodyText.trim().length,
          counters: counterSnapshot(tracked.counters), docs: tracked.docs, docCommits: tracked.docCommits,
          dialogs: tracked.dialogs, pageErrors: tracked.errors.slice(0, 3),
          serverRequests: summarizeServerRequests(server.state.requests.slice(mark)).slice(0, 12), evidence: shot,
        };
      } finally {
        await tracked.context.close();
      }
    }));
  }
  return results;
}

async function readS9State(tracked) {
  return tracked.page.evaluate(() => ({
    url: window.location.href,
    documentToken: window.__wlSmokeDocumentToken ?? null,
    items: document.querySelectorAll('[data-testid="text-merger-item"]').length,
    scripts: document.querySelectorAll("script[data-worklazy-adsense]").length,
    stubLoads: window.__wlAdStub?.loads ?? 0,
  }));
}

async function setupS9Source(tracked, server, { work = true, ads = true } = {}) {
  resetServer(server);
  const requestMark = server.state.requests.length;
  await tracked.page.goto(`${server.url}/ko/tools/text-tools/?tab=merge`, { waitUntil: "domcontentloaded" });
  await waitReady(tracked.page);
  if (ads) await tracked.page.waitForFunction(() => document.querySelectorAll("script[data-worklazy-adsense]").length === 1 && window.__wlAdStub?.loads === 1);
  const initial = await readS9State(tracked);
  assert.equal(initial.scripts, ads ? 1 : 0, "S9 setup: source ad script policy");
  assert.equal(tracked.counters.stub, ads ? 1 : 0, "S9 setup: source stub policy");
  if (work) {
    await tracked.page.locator('input[type="file"]').setInputFiles({
      name: "synthetic.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("synthetic content\n", "utf8"),
    });
    await tracked.page.waitForFunction(
      () => document.querySelectorAll('[data-testid="text-merger-item"]').length === 2,
      { timeout: 15_000 },
    );
    const fileItem = tracked.page.locator('[data-testid="text-merger-item"]').last();
    await fileItem.locator('[data-testid="text-merger-preview"]').click();
    const fileEditor = fileItem.locator('[data-testid="text-merger-editor"] textarea');
    await fileEditor.fill("synthetic revised content");
    await fileItem.locator('[data-testid="text-merger-meta"] b').waitFor({ state: "visible" });
  }
  return {
    requestMark,
    state: await readS9State(tracked),
    commitCount: tracked.docCommits.length,
    guardCount: tracked.guardEvents.length,
    stubCount: tracked.counters.stub,
  };
}

async function openS9Guard(tracked, href = "/ko/tools/pdf-editor") {
  const link = tracked.page.locator(`a[href="${href}"]`).first();
  await link.scrollIntoViewIfNeeded();
  await link.click();
  const dialog = tracked.page.locator('[data-testid="unsaved-work-dialog"][open]');
  await dialog.waitFor({ state: "visible", timeout: 5_000 });
  await tracked.page.locator('[data-testid="unsaved-stay"]').waitFor({ state: "visible" });
  await tracked.page.locator('[data-testid="unsaved-leave"]').waitFor({ state: "visible" });
  return dialog;
}

function destinationDocumentRequests(server, requestMark, pathPrefix = "/ko/tools/pdf-editor") {
  return server.state.requests.slice(requestMark).filter((entry) => (
    entry.destination === "document" && entry.pathname.startsWith(pathPrefix)
  ));
}

async function waitForS9Destination(tracked, pathname, priorCommitCount) {
  await tracked.page.waitForURL((url) => url.pathname === pathname || url.pathname === `${pathname}/`, { timeout: 30_000 });
  await waitReady(tracked.page);
  assert.equal(tracked.docCommits.length, priorCommitCount, `S9: ordinary destination must stay in the same document for ${pathname}`);
}

async function scenarioS9(browser, server) {
  const results = [];

  results.push(await runCase("S9-T1-stay", async () => {
    const tracked = await newTrackedContext(browser, server, { consent: "granted" });
    try {
      const before = await setupS9Source(tracked, server);
      await openS9Guard(tracked);
      assert.equal(tracked.guardEvents.length - before.guardCount, 1, "T1: confirmation opens exactly once");
      await tracked.page.locator('[data-testid="unsaved-stay"]').click();
      await sleep(300);
      const after = await readS9State(tracked);
      assert.equal(after.url, before.state.url, "T1: stay preserves URL");
      assert.equal(after.documentToken, before.state.documentToken, "T1: stay preserves document");
      assert.equal(tracked.docCommits.length, before.commitCount, "T1: stay creates no document commit");
      assert.equal(after.items, before.state.items, "T1: stay preserves text items");
      assert.equal(destinationDocumentRequests(server, before.requestMark).length, 0, "T1: no destination document request");
      assert.equal(tracked.unexpectedDialogs.length, 0, "T1: no unexpected native dialog");
      assertNoRealNetwork(tracked.counters, "S9-T1");
      return { status: "pass", confirmations: 1, items: after.items, docCommits: [...tracked.docCommits], dialogs: tracked.dialogs };
    } finally {
      await tracked.context.close();
    }
  }));

  results.push(await runCase("S9-T2-escape", async () => {
    const tracked = await newTrackedContext(browser, server, { consent: "granted" });
    try {
      const before = await setupS9Source(tracked, server);
      await openS9Guard(tracked);
      await tracked.page.keyboard.press("Escape");
      await tracked.page.locator('[data-testid="unsaved-work-dialog"][open]').waitFor({ state: "hidden" });
      const after = await readS9State(tracked);
      assert.equal(tracked.guardEvents.length - before.guardCount, 1, "T2: confirmation opens exactly once");
      assert.equal(after.url, before.state.url, "T2: Escape preserves URL");
      assert.equal(after.documentToken, before.state.documentToken, "T2: Escape preserves document");
      assert.equal(tracked.docCommits.length, before.commitCount, "T2: Escape creates no document commit");
      assert.equal(after.items, before.state.items, "T2: Escape preserves text items");
      assert.equal(destinationDocumentRequests(server, before.requestMark).length, 0, "T2: no destination document request");
      assert.equal(tracked.unexpectedDialogs.length, 0, "T2: no unexpected native dialog");
      assertNoRealNetwork(tracked.counters, "S9-T2");
      return { status: "pass", confirmations: 1, items: after.items, docCommits: [...tracked.docCommits], dialogs: tracked.dialogs };
    } finally {
      await tracked.context.close();
    }
  }));

  results.push(await runCase("S9-T3-leave", async () => {
    const tracked = await newTrackedContext(browser, server, { consent: "granted" });
    try {
      const before = await setupS9Source(tracked, server);
      await openS9Guard(tracked);
      await tracked.page.locator('[data-testid="unsaved-leave"]').click();
      await waitForS9Destination(tracked, "/ko/tools/pdf-editor", before.commitCount);
      await tracked.page.locator('[data-testid="pdf-navigation-shell"]').waitFor({ state: "visible" });
      const after = await readS9State(tracked);
      const newCommits = tracked.docCommits.slice(before.commitCount);
      assert.equal(tracked.guardEvents.length - before.guardCount, 1, "T3: confirmation opens exactly once");
      assert.equal(tracked.unexpectedDialogs.length, 0, "T3: approved leave has no native dialog");
      assert.equal(newCommits.length, 0, "T3: ad-policy navigation does not create a new document");
      assert.equal(after.documentToken, before.state.documentToken, "T3: destination retains the current document");
      assert.equal(tracked.pagehideEvents.length, 0, "T3: source document did not emit pagehide");
      assert.equal(after.scripts, 1, "T3: provider script remains initialized once");
      assert.equal(after.stubLoads, 1, "T3: source stub remains initialized once");
      assert.equal(tracked.counters.stub - before.stubCount, 0, "T3: no destination stub request");
      assert.equal(await tracked.page.locator("[data-route-error], .tool-route-loading").count(), 0, "T3: destination is ready, not error/loading UI");
      assert.equal(destinationDocumentRequests(server, before.requestMark).length, 0, "T3: no destination document was requested");
      assertNoRealNetwork(tracked.counters, "S9-T3");
      const shot = await screenshot(tracked.page, "S9-T3-leave");
      return {
        status: "pass", confirmations: 1, nativeDialogs: tracked.dialogs,
        pagehide: tracked.pagehideEvents, sourceDocumentToken: before.state.documentToken,
        destinationDocumentToken: after.documentToken, newCommits, scripts: after.scripts,
        stubAdded: tracked.counters.stub - before.stubCount, evidence: shot,
      };
    } finally {
      await tracked.context.close();
    }
  }));

  results.push(await runCase("S9-T4-no-work", async () => {
    const tracked = await newTrackedContext(browser, server, { consent: "granted" });
    try {
      const before = await setupS9Source(tracked, server, { work: false });
      await tracked.page.locator('a[href="/ko/tools/pdf-editor"]').first().click();
      await waitForS9Destination(tracked, "/ko/tools/pdf-editor", before.commitCount);
      const after = await readS9State(tracked);
      assert.equal(tracked.guardEvents.length - before.guardCount, 0, "T4: no confirmation without work");
      assert.equal(tracked.docCommits.length - before.commitCount, 0, "T4: ordinary route stays in one document");
      assert.equal(after.scripts, 1, "T4: destination retains one ad script");
      assert.equal(tracked.unexpectedDialogs.length, 0, "T4: no unexpected native dialog");
      assertNoRealNetwork(tracked.counters, "S9-T4");
      return { status: "pass", confirmations: 0, newCommits: tracked.docCommits.slice(before.commitCount), scripts: after.scripts };
    } finally {
      await tracked.context.close();
    }
  }));

  results.push(await runCase("S9-T5-legacy-denial", async () => {
    const tracked = await newTrackedContext(browser, server, { consent: "unset" });
    try {
      const before = await setupS9Source(tracked, server);
      await openS9Guard(tracked);
      await tracked.page.locator('[data-testid="unsaved-leave"]').click();
      await waitForS9Destination(tracked, "/ko/tools/pdf-editor", before.commitCount);
      const after = await readS9State(tracked);
      assert.equal(tracked.guardEvents.length - before.guardCount, 1, "T5: confirmation is independent of legacy storage");
      assert.equal(tracked.docCommits.length - before.commitCount, 0, "T5: navigation does not reload");
      assert.equal(after.scripts, 1, "T5: destination retains one ad script");
      assert.equal(tracked.unexpectedDialogs.length, 0, "T5: no unexpected native dialog");
      assertNoRealNetwork(tracked.counters, "S9-T5");
      return { status: "pass", confirmations: 1, newCommits: tracked.docCommits.slice(before.commitCount), scripts: after.scripts };
    } finally {
      await tracked.context.close();
    }
  }));

  results.push(await runCase("S9-T6-retry-double-click", async () => {
    const retry = await newTrackedContext(browser, server, { consent: "granted" });
    let retryDetail;
    try {
      const before = await setupS9Source(retry, server);
      await openS9Guard(retry, "/ko/tools/pdf-editor");
      await retry.page.locator('[data-testid="unsaved-stay"]').click();
      await openS9Guard(retry, "/ko/tools/document-compare");
      await retry.page.locator('[data-testid="unsaved-leave"]').click();
      await waitForS9Destination(retry, "/ko/tools/document-compare", before.commitCount);
      assert.equal(retry.guardEvents.length - before.guardCount, 2, "T6 retry: each intent opens one confirmation");
      assert.equal(retry.docCommits.length - before.commitCount, 0, "T6 retry: only approved retry navigates in the same document");
      assert.ok(retry.page.url().includes("/tools/document-compare"), "T6 retry: stale PDF target is not used");
      assert.equal(retry.unexpectedDialogs.length, 0, "T6 retry: no unexpected native dialog");
      retryDetail = { target: new URL(retry.page.url()).pathname, newCommits: retry.docCommits.slice(before.commitCount) };
      assertNoRealNetwork(retry.counters, "S9-T6-retry");
    } finally {
      await retry.context.close();
    }

    const doubled = await newTrackedContext(browser, server, { consent: "granted" });
    try {
      const before = await setupS9Source(doubled, server);
      await openS9Guard(doubled);
      await doubled.page.locator('[data-testid="unsaved-leave"]').evaluate((button) => {
        button.click();
        button.click();
      });
      await waitForS9Destination(doubled, "/ko/tools/pdf-editor", before.commitCount);
      await sleep(500);
      assert.equal(doubled.docCommits.length - before.commitCount, 0, "T6 double click: no document reload");
      assert.ok(doubled.page.url().includes("/tools/pdf-editor"), "T6 double click: approved target is retained");
      assert.equal(doubled.unexpectedDialogs.length, 0, "T6 double click: no unexpected native dialog");
      assertNoRealNetwork(doubled.counters, "S9-T6-double");
      return { status: "pass", retry: retryDetail, doubleClickCommits: doubled.docCommits.slice(before.commitCount), dialogs: doubled.dialogs };
    } finally {
      await doubled.context.close();
    }
  }));

  results.push(await runCase("S9-T7-unapproved-reload", async () => {
    const tracked = await newTrackedContext(browser, server, {
      consent: "granted",
      dialogPolicy: ({ type, index }) => ({
        expected: type === "beforeunload" && index < 2,
        action: index === 0 ? "dismiss" : "accept",
      }),
    });
    try {
      const before = await setupS9Source(tracked, server);
      await tracked.page.reload({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => null);
      await sleep(300);
      const stayed = await readS9State(tracked);
      assert.equal(tracked.dialogs.length, 1, "T7: dismiss observes one beforeunload dialog");
      assert.equal(tracked.dialogs[0].type, "beforeunload", "T7: reload guard is beforeunload");
      assert.equal(stayed.documentToken, before.state.documentToken, "T7: dismiss preserves document");
      assert.equal(stayed.items, before.state.items, "T7: dismiss preserves work");
      assert.equal(tracked.docCommits.length, before.commitCount, "T7: dismiss cancels reload");

      await tracked.page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
      await waitReady(tracked.page);
      const reloaded = await readS9State(tracked);
      assert.equal(tracked.dialogs.length, 2, "T7: accept observes a second beforeunload dialog");
      assert.equal(tracked.dialogs[1].type, "beforeunload", "T7: accepted reload is protected");
      assert.notEqual(reloaded.documentToken, before.state.documentToken, "T7: accept reloads the document");
      assert.equal(tracked.docCommits.length - before.commitCount, 1, "T7: accept creates one reload commit");
      assert.equal(tracked.unexpectedDialogs.length, 0, "T7: explicitly expected dialogs only");
      assertNoRealNetwork(tracked.counters, "S9-T7");
      return { status: "pass", dialogs: tracked.dialogs, dismissedTokenPreserved: true, newCommits: tracked.docCommits.slice(before.commitCount) };
    } finally {
      await tracked.context.close();
    }
  }));

  return results;
}

async function scenarioS5(browser, server) {
  // S5: Render error in an already-initialized ad context (same-document error).
  // Contract: Route to dedicated /error page (ad-free, RouteErrorBoundary-free).
  // Verification:
  // - Error triggers navigation to /ko/error (new document, not same-document)
  // - Final document has 0 ad scripts (no AdSenseLoader in error page)
  // - Navigation occurs exactly once (sessionStorage marker prevents loop)
  const CHUNK_PREFIX = "QrBulkPanel-";
  const ANCHOR = '"data-testid":"qr-bulk-page"';
  const THROW_EXPR = '(window.__wlForceRenderError?(()=>{throw new Error("WU2-S5-INJECTED-RENDER")})():"qr-bulk-page")';
  return [await runCase("S5-same-url-error", async () => {
    resetServer(server);
    const distAssets = await fs.readdir(path.join(DIST_ROOT, "assets"));
    const chunk = distAssets.find((f) => f.startsWith(CHUNK_PREFIX) && f.endsWith(".js"));
    assert.ok(chunk, "S5: QrBulkPanel chunk missing in dist");
    const built = await fs.readFile(path.join(DIST_ROOT, "assets", chunk), "utf8");
    assert.ok(built.split(ANCHOR).length - 1 >= 1, "S5: injection anchor missing in built chunk");
    const tracked = await newTrackedContext(browser, server, { consent: "granted" });
    const mark = server.state.requests.length;
    try {
      // Start at qr-studio to initialize ads, then trigger error.
      await tracked.page.goto(`${server.url}/ko/tools/qr-studio/`, { waitUntil: "domcontentloaded" });
      await waitReady(tracked.page);
      const settled = await tracked.page.waitForSelector('[data-testid="qr-preview"][data-ready="true"]', { timeout: 20_000 }).then(() => true).catch(() => false);
      if (!settled) await sleep(3000);
      const before = await observe(tracked.page);
      assert.equal(before.scripts, 1, "S5-setup: ad script must be present");
      assert.equal(before.loads, 1, "S5-setup: stub loaded once");
      assert.equal(tracked.docCommits.length, 1, "S5-setup: single initial document");

      // Inject render error into QrBulkPanel chunk.
      server.state.asset = CHUNK_PREFIX;
      server.state.transform = (pathname, text) => (
        pathname.includes(CHUNK_PREFIX) ? text.split(ANCHOR).join(`"data-testid":${THROW_EXPR}`) : text
      );
      await tracked.page.evaluate(() => { window.__wlForceRenderError = true; });
      await tracked.page.locator('[data-testid="qr-mode"] button').nth(1).click();

      // Wait for automatic navigation to /error page.
      try {
        await tracked.page.waitForURL((url) => url.pathname === "/ko/error/" || url.pathname === "/ko/error", { timeout: 30_000 });
      } catch (error) {
        const diag = await tracked.page.evaluate(() => ({
          url: window.location.href,
          pathname: window.location.pathname,
          docCommits: "not-available",
          errorMarker: document.querySelector("[data-route-error]")?.textContent?.slice(0, 50),
        })).catch(() => ({}));
        return {
          lang: "ko", status: "fail",
          reason: "did not navigate to /error after render error",
          method: "render-error injection + auto-navigation (attempted)",
          diag,
          counters: counterSnapshot(tracked.counters),
          docCommits: [...tracked.docCommits],
          serverRequests: summarizeServerRequests(server.state.requests.slice(mark)),
        };
      }

      // Verify final state.
      await tracked.page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
      await sleep(500);

      const after = await observe(tracked.page);
      assertNoRealNetwork(tracked.counters, "S5");

      // Contract verification:
      // 1. New document (URL changed to /error)
      assert.ok(after.url.includes("/ko/error"), "S5: must navigate to /error");
      // 2. Two document commits (original + error page)
      assert.equal(tracked.docCommits.length, 2, "S5: must have 2 documents (tool + error page)");
      // 3. No ad scripts on the final page
      assert.equal(after.scripts, 0, "S5-contract: final document must have 0 ad scripts");
      // 4. No new stub loads (ad not initialized on error page)
      const stubAdded = tracked.counters.stub - 1; // 1 from initial qr-studio load
      assert.equal(stubAdded, 0, "S5: no new stub loads after navigation");

      await sleep(500);
      const shotAfter = await screenshot(tracked.page, "S5-error");
      return {
        lang: "ko", status: "pass",
        method: "render-error injection into QrBulkPanel chunk + auto-navigation to /error",
        contract: {
          requirement: "render error in initialized ad context → navigate to ad-free error page → final scripts = 0",
          urlChanged: `qr-studio → ${after.url}`,
          documentNavigations: tracked.docCommits.length,
          finalScripts: after.scripts,
        },
        counters: counterSnapshot(tracked.counters), docs: [...tracked.docs], docCommits: [...tracked.docCommits],
        pageErrors: tracked.errors.slice(0, 3),
        serverRequests: summarizeServerRequests(server.state.requests.slice(mark)), evidence: shotAfter,
      };
    } finally {
      resetServer(server);
      await tracked.context.close();
    }
  })];
}

async function scenarioD4(browser, server) {
  // D4: Loop guard - verify error navigation happens exactly once (no infinite loop)
  // Test: first render error → /error page → confirm no repeat navigation
  const CHUNK_PREFIX = "QrBulkPanel-";
  const ANCHOR = '"data-testid":"qr-bulk-page"';  // Must match actual chunk content
  const THROW_EXPR = '(window.__wlForceRenderError?(()=>{throw new Error("D4-LOOP-GUARD-TEST")})():"qr-bulk-page")';
  return [await runCase("D4-loop-guard", async () => {
    resetServer(server);
    const distAssets = await fs.readdir(path.join(DIST_ROOT, "assets"));
    const chunk = distAssets.find((f) => f.startsWith(CHUNK_PREFIX) && f.endsWith(".js"));
    assert.ok(chunk, "D4: QrBulkPanel chunk missing in dist");
    const built = await fs.readFile(path.join(DIST_ROOT, "assets", chunk), "utf8");
    assert.ok(built.split(ANCHOR).length - 1 >= 1, "D4: injection anchor missing in built chunk");
    const tracked = await newTrackedContext(browser, server, { consent: "granted" });
    const mark = server.state.requests.length;
    try {
      // Initialize: navigate to qr-studio with working chunks
      await tracked.page.goto(`${server.url}/ko/tools/qr-studio/`, { waitUntil: "domcontentloaded" });
      await waitReady(tracked.page);
      const settled = await tracked.page.waitForSelector('[data-testid="qr-preview"][data-ready="true"]', { timeout: 20_000 }).then(() => true).catch(() => false);
      if (!settled) await sleep(3000);
      const initialDocs = tracked.docCommits.length;

      // Inject render error into QrBulkPanel chunk
      server.state.asset = CHUNK_PREFIX;
      server.state.transform = (pathname, text) => (
        pathname.includes(CHUNK_PREFIX) ? text.split(ANCHOR).join(`"data-testid":${THROW_EXPR}`) : text
      );

      // Trigger first render error
      await tracked.page.evaluate(() => { window.__wlForceRenderError = true; });
      await tracked.page.locator('[data-testid="qr-mode"] button').nth(1).click();

      // Wait for automatic navigation to /error page
      try {
        await tracked.page.waitForURL((url) => url.pathname === "/ko/error/" || url.pathname === "/ko/error", { timeout: 30_000 });
      } catch (error) {
        return {
          lang: "ko", status: "fail",
          reason: "did not navigate to /error after render error",
          method: "render error injection + loop guard verification",
          docCommits: [...tracked.docCommits],
          serverRequests: summarizeServerRequests(server.state.requests.slice(mark)),
        };
      }

      const docsAfterFirstError = tracked.docCommits.length;
      const firstNavCount = docsAfterFirstError - initialDocs;
      assert.ok(firstNavCount >= 1, `D4: first error should navigate to /error (got ${firstNavCount})`);

      // CRITICAL: Wait to ensure NO ADDITIONAL NAVIGATIONS (loop guard verification)
      // If loop guard fails, will see repeated reloads/navigations
      await sleep(2000);
      const docsAfterWait = tracked.docCommits.length;
      assert.equal(docsAfterWait, docsAfterFirstError, "D4: loop guard - no repeat navigation after error");

      // Verify final state
      await tracked.page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
      const obs = await observe(tracked.page);
      assert.equal(obs.scripts, 0, "D4: /error page must have 0 ad scripts");
      assert.equal(obs.loads, 0, "D4: /error page must have 0 stub loads");
      assertNoRealNetwork(tracked.counters, "D4");

      const shot = await screenshot(tracked.page, "D4-loop-guard");
      return {
        lang: "ko", status: "pass", note: "first error → /error, loop guard prevents repeat navigation",
        firstNavCount, finalUrl: obs.url,
        docCommits: tracked.docCommits.map((entry) => ({ ...entry })),
        scripts: obs.scripts, counters: counterSnapshot(tracked.counters),
        serverRequests: summarizeServerRequests(server.state.requests.slice(mark)),
        evidence: shot,
      };
    } finally {
      resetServer(server);
      await tracked.context.close();
    }
  })];
}

async function scenarioS10(browser, server) {
  return [await runCase("S10-mobile-overlay", async () => {
    resetServer(server);
    const tracked = await newTrackedContext(browser, server, {
      consent: "granted",
      viewport: devices["Pixel 7"].viewport,
    });
    try {
      await tracked.page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await waitReady(tracked.page);
      const buttons = await tracked.page.locator("main button").allInnerTexts();
      const obs = await observe(tracked.page);
      assertNoRealNetwork(tracked.counters, "S10");
      const shot = await screenshot(tracked.page, "S10-mobile");
      return {
        status: "unverified",
        note: "real ad overlay required (stub renders no overlay) — overlap cannot be verified",
        viewport: devices["Pixel 7"].viewport,
        scripts: obs.scripts, loads: obs.loads,
        counters: counterSnapshot(tracked.counters),
        docs: tracked.docs, docCommits: tracked.docCommits,
        mainButtons: buttons.map((text) => text.trim().slice(0, 40)).filter(Boolean).slice(0, 12),
        evidence: shot,
      };
    } finally {
      await tracked.context.close();
    }
  })];
}

async function scenarioS11(browser, server) {
  // Empty result -> normal tool -> browser Back must leave the Auto Ads
  // document. This exercises a status boundary, not any video editor feature.
  return [await runCase("S11-expired-result-document-boundary", async () => {
    resetServer(server);
    const tracked = await newTrackedContext(browser, server);
    try {
      await tracked.page.goto(`${server.url}/ko/tools/document-compare/results/1/`, { waitUntil: "domcontentloaded" });
      await tracked.page.locator('[data-testid="document-expired-result"]').waitFor();
      assert.equal((await observe(tracked.page)).scripts, 0, "expired direct entry cannot request AdSense");
      await tracked.page.locator('[data-testid="document-expired-result"] a[href*="document-compare"]').click();
      await tracked.page.locator("script[data-worklazy-adsense]").waitFor({ state: "attached" });
      await tracked.page.waitForFunction(() => window.__wlAdStub?.loads === 1);
      assert.equal(tracked.docCommits.length, 1, "ordinary ready-tool navigation remains SPA");
      await tracked.page.goBack({ waitUntil: "domcontentloaded" });
      await tracked.page.waitForFunction(() => document.querySelector('[data-testid="document-expired-result"]') && !document.querySelector("script[data-worklazy-adsense]"));
      assert.equal(tracked.docCommits.length, 2, "expired status gets exactly one fresh document");
      assert.equal(tracked.counters.stub, 1, "the expired document does not request a second ad");
      assert.equal(await tracked.page.locator(".wl-ad-stub-marker").count(), 0, "the previous Auto Ads DOM does not survive the boundary");
      assertNoRealNetwork(tracked.counters, "S11");
      return { status: "pass", docCommits: [...tracked.docCommits], counters: counterSnapshot(tracked.counters) };
    } finally {
      await tracked.context.close();
    }
  })];
}

async function scenarioOptIn(browser, server) {
  const results = [];
  for (const pathname of ["/ko/does-not-exist-test/", "/does-not-exist-test/", "/xx/does-not-exist/", "/404.html", "/ko/contact/", "/ko/privacy/", "/ko/terms/", "/ko/licenses/", "/ko/about/", "/ko/tools/?from=audio&do=compare"]) {
    results.push(await runCase(`opt-in ${pathname}`, async () => {
      const tracked = await newTrackedContext(browser, server, {
        serviceWorkers: "block",
        viewport: pathname === "/404.html" ? { width: 390, height: 844 } : null,
      });
      const { page, counters } = tracked;
      try {
        const response = await page.goto(`${server.url}${pathname}`, { waitUntil: "domcontentloaded" });
        const unknown = pathname.includes("does-not-exist") || pathname === "/404.html";
        const expectedAds = pathname === "/ko/about/" ? 1 : 0;
        if (unknown) {
          assert.equal(response.status(), pathname === "/404.html" ? 200 : 404);
          await page.getByRole("heading", { name: "페이지를 찾을 수 없습니다", exact: true }).waitFor();
          await page.waitForFunction(() => document.querySelector('meta[name="robots"]')?.content === "noindex, nofollow");
          assert.equal(await page.locator('link[rel="canonical"]').count(), 0);
          assert.equal(await page.locator('script[data-worklazy-google-analytics], script[data-worklazy-naver-analytics]').count(), 0);
          assert.equal(counters.blockedAnalytics, 0);
          if (pathname === "/404.html") await screenshot(page, "opt-in-404-mobile");
        } else if (expectedAds) {
          await page.waitForFunction(() => window.__wlAdStub?.loads === 1);
        } else {
          await page.locator("#main-content [data-ad-unavailable]").waitFor();
        }
        assert.equal(page.url(), server.url + pathname);
        assert.equal(tracked.docCommits.length, 1);
        assert.equal(await page.locator("script[data-worklazy-adsense]").count(), expectedAds);
        assert.equal(counters.attempt, expectedAds);
        assertNoRealNetwork(counters, pathname);
        return { counters: counterSnapshot(counters) };
      } finally {
        await tracked.context.close();
      }
    }));
  }

  results.push(await runCase("opt-in PDF alias requests once at destination", async () => {
    const tracked = await newTrackedContext(browser, server, { serviceWorkers: "block" });
    const { page, counters } = tracked;
    try {
      await Promise.all([
        page.waitForRequest("https://ads-partners.coupang.com/g.js"),
        (async () => {
          await page.goto(`${server.url}/ko/tools/pdf-editor/convert/`, { waitUntil: "domcontentloaded" });
          await page.waitForURL(url => /^\/ko\/tools\/pdf-converter\/pdf-to-document\/?$/.test(url.pathname));
          await page.waitForFunction(() => window.__wlAdStub?.loads === 1);
          await page.evaluate(() => document.querySelector(".coupang-banner")?.scrollIntoView());
        })(),
      ]);
      const coupangRequests = () => counters.log.filter(entry => entry.url === "https://ads-partners.coupang.com/g.js").length;
      await page.locator(".coupang-banner").waitFor({ state: "detached" });
      assert.equal(counters.attempt, 1);
      assert.equal(coupangRequests(), 1);
      assertNoRealNetwork(counters, "PDF alias");
      return { counters: counterSnapshot(counters), coupangRequests: coupangRequests() };
    } finally {
      await tracked.context.close();
    }
  }));

  results.push(await runCase("opt-in FolioTrace SPA error removes Auto Ads DOM", async () => {
    const tracked = await newTrackedContext(browser, server, { serviceWorkers: "block" });
    const { page, counters } = tracked;
    let release;
    const manifest = new Promise(resolve => { release = resolve; });
    try {
      await page.route("**/data/foliotrace/v1/manifest.json", async route => {
        await manifest;
        await route.fulfill({ status: 503 });
      });
      await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__wlAdStub?.loads === 1);
      await page.locator('.sidebar a[href="/ko/tools/foliotrace"]').click();
      await page.locator('.foliotrace-page [role="status"]').waitFor();
      assert.equal(await page.locator(".foliotrace-page[data-ad-unavailable], .foliotrace-page[data-ad-content-ready]").count(), 0);
      assert.equal(tracked.docCommits.length, 1);
      release();
      await page.waitForFunction(() => document.querySelector(".foliotrace-page .foliotrace-state-actions [role=alert]")
        && !document.querySelector("script[data-worklazy-adsense]"));
      assert.equal(tracked.docCommits.length, 2);
      assert.equal(await page.locator("script[data-worklazy-adsense], .wl-ad-stub-marker, .coupang-banner").count(), 0);
      assert.equal(counters.attempt, 1);
      assertNoRealNetwork(counters, "FolioTrace error");
      return { counters: counterSnapshot(counters), docCommits: tracked.docCommits };
    } finally {
      release();
      await tracked.context.close();
    }
  }));

  results.push(await runCase("opt-in typed search keeps publisher suggestions and URL-only empty results replace the document", async () => {
    const tracked = await newTrackedContext(browser, server, { serviceWorkers: "block" });
    const { page, counters } = tracked;
    try {
      await page.goto(`${server.url}/ko/tools/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__wlAdStub?.loads === 1);
      const input = page.getByTestId("tools-search-input");
      await input.fill("zz-no-tool-matches-zz");
      const suggestions = page.getByTestId("tools-empty-suggestions");
      await suggestions.waitFor();
      assert.equal(await suggestions.locator("section").count(), 7);
      assert.ok(await suggestions.getByRole("link").count() >= 7);
      assert.equal(await page.getByTestId("tool-results").count(), 0);
      assert.match(await page.getByTestId("tools-search-status").innerText(), /0/);
      assert.equal(await input.inputValue(), "zz-no-tool-matches-zz");
      assert.equal(await input.evaluate(element => element === document.activeElement), true);
      assert.equal(await page.locator(".wl-ad-stub-marker").count(), 1);
      await screenshot(page, "typed-empty-suggestions");
      await page.getByRole("button", { name: "검색어 지우기", exact: true }).click();
      assert.equal(await input.inputValue(), "");
      assert.equal(await input.evaluate(element => element === document.activeElement), true);
      assert.equal(await suggestions.count(), 0);
      assert.equal(tracked.docCommits.length, 1);
      await page.getByTestId("tools-from-filter").selectOption("audio");
      await page.getByTestId("tools-do-filter").selectOption("compare");
      await page.waitForFunction(() => location.search === "?from=audio&do=compare"
        && document.querySelector(".empty-search") && !document.querySelector("script[data-worklazy-adsense]"));
      assert.equal(tracked.docCommits.length, 2);
      assert.equal(await page.locator(".wl-ad-stub-marker, .coupang-banner").count(), 0);
      assert.equal(counters.attempt, 1);
      assertNoRealNetwork(counters, "zero-result search and filters");
      return { counters: counterSnapshot(counters), docCommits: tracked.docCommits };
    } finally {
      await tracked.context.close();
    }
  }));

  results.push(await runCase("opt-in live comparison restores pending output in a clean document", async () => {
    let reloading = false;
    const tracked = await newTrackedContext(browser, server, {
      serviceWorkers: "block",
      dialogPolicy: ({ type }) => ({ expected: reloading && type === "beforeunload", action: "accept" }),
    });
    const { page, counters } = tracked;
    try {
      await page.addInitScript(() => {
        if (!location.pathname.replace(/\/$/, "").endsWith("/tools/document-compare")) return;
        const descriptor = Object.getOwnPropertyDescriptor(Worker.prototype, "onmessage");
        const leaving = new Promise(resolve => addEventListener("pagehide", resolve, { once: true }));
        Object.defineProperty(Worker.prototype, "onmessage", {
          ...descriptor,
          set(handler) {
            if (!handler) { descriptor.set.call(this, handler); return; }
            // Delay real tracked-output messages on the source page while the
            // screen result remains available, as with a slower tracked pass.
            descriptor.set.call(this, function (event) {
              if (event.data?.type === "tracked" || event.data?.type === "done") {
                void leaving.then(() => handler.call(this, event));
              } else handler.call(this, event);
            });
          },
        });
      });
      await page.goto(`${server.url}/en/tools/document-compare/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__wlAdStub?.loads === 1);
      const docx = Buffer.from(generatorTemplate());
      for (const [index, name] of ["before.docx", "after.docx"].entries()) {
        await page.locator("input[type=file]").nth(index).setInputFiles({ name, mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx });
      }
      await page.getByRole("button", { name: "Compare 1 document pairs", exact: true }).click();
      await page.getByTestId("document-tracked-pending").waitFor();
      await page.getByTestId("document-view-result").click();
      await page.getByTestId("document-page-view").waitFor();
      assert.equal(tracked.docCommits.length, 2);
      assert.equal(await page.locator("script[data-worklazy-adsense], .wl-ad-stub-marker, .coupang-banner").count(), 0);
      const original = page.locator('[data-original-file="before"]');
      const restoredBytes = await original.evaluate(async link => Array.from(new Uint8Array(await (await fetch(link.href)).arrayBuffer())));
      assert.deepEqual(Buffer.from(restoredBytes), docx);
      assert.ok(await page.getByRole("link", { name: "Excel report" }).evaluate(async link => (await (await fetch(link.href)).blob()).size) > 512);
      await page.getByTestId("document-result-tracked-download").waitFor();
      assert.ok(await page.getByTestId("document-result-tracked-download").evaluate(async link => (await (await fetch(link.href)).blob()).size) > 512);
      const recordCount = await page.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open("worklazy-document-transition");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction("handoffs").objectStore("handoffs").count();
          count.onsuccess = () => { db.close(); resolve(count.result); };
          count.onerror = () => { db.close(); reject(count.error); };
        };
      }));
      assert.equal(recordCount, 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy-document-transition:document-compare")), null);
      reloading = true;
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("document-expired-result").waitFor();
      assert.equal(tracked.docCommits.length, 3);
      assert.equal(counters.attempt, 1);
      assertNoRealNetwork(counters, "live comparison result");
      return { counters: counterSnapshot(counters), docCommits: tracked.docCommits };
    } finally {
      await tracked.context.close();
    }
  }));

  results.push(await runCase("opt-in HWP startup error clears the source ad document", async () => {
    const tracked = await newTrackedContext(browser, server, { serviceWorkers: "block" });
    const { page, counters } = tracked;
    try {
      await page.route("**/vendor/rhwp-studio/**", route => route.fulfill({ status: 503, contentType: "text/html", body: "Studio unavailable" }));
      await page.goto(`${server.url}/ko/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__wlAdStub?.loads === 1);
      await page.clock.install();
      const studio = () => page.waitForResponse(response => response.url().includes("/vendor/rhwp-studio/") && response.status() === 503);
      const exhaustReadinessDeadline = async () => {
        await page.waitForFunction(() => document.querySelector('[data-testid="hwp-editor-shell"] iframe')?.contentDocument?.body?.textContent === "Studio unavailable");
        // The actual SDK falls back to its legacy bridge after 4s, then makes
        // 30 readiness requests, each with a 120s request timeout and 500ms retry.
        await page.clock.fastForward(4_000);
        for (let attempt = 0; attempt < 30; attempt++) {
          await page.clock.fastForward(120_000);
          await page.clock.fastForward(500);
        }
      };
      await Promise.all([studio(), page.locator('.sidebar a[href="/ko/tools/hwp-editor"]').click()]);
      const replacementStudio = studio();
      await exhaustReadinessDeadline();
      await replacementStudio;
      await exhaustReadinessDeadline();
      await page.waitForFunction(() => document.querySelector('[data-tool-page="hwp-editor"][data-ad-unavailable]')
        && !document.querySelector("script[data-worklazy-adsense]"));
      assert.equal(tracked.docCommits.length, 2);
      assert.equal(await page.locator(".wl-ad-stub-marker, .coupang-banner").count(), 0);
      assert.equal(counters.attempt, 1);
      assertNoRealNetwork(counters, "HWP startup error");
      return { counters: counterSnapshot(counters), docCommits: tracked.docCommits };
    } finally {
      await tracked.context.close();
    }
  }));

  return results;
}

const STUB_EXPECTATION_MESSAGE = "S2-discrimination: stub expected (should fail with stub disabled)";

function isExpectedStubFailure(error) {
  return Boolean(error)
    && (error instanceof assert.AssertionError || error?.name === "AssertionError")
    && error?.code === "ERR_ASSERTION"
    && String(error.message ?? "").includes(STUB_EXPECTATION_MESSAGE);
}

async function main() {
  const assetsDir = path.join(DIST_ROOT, "assets");
  const distAssets = await fs.readdir(assetsDir);
  const chunk = distAssets.find((f) => f.startsWith(TEXT_TOOLS_CHUNK_PREFIX) && f.endsWith(".js"));
  assert.ok(chunk, `S3/S4: ${TEXT_TOOLS_CHUNK_PREFIX}*.js chunk missing in ${assetsDir}`);

  await fs.mkdir(ARTIFACT_DIR, { recursive: true });
  const { runHead, distMtime } = await buildProvenance();
  const server = await startRecoveryServer({ root: DIST_ROOT, port: PORT });
  console.log(`server: ${server.url}`);
  console.log(`adsense stub: ${ADSENSE_SCRIPT_URL}`);
  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    if (DISCRIMINATE) {
      // Checker self-validation: with the stub disabled (blocking kept), the
      // S2 expectation (stub 1) must FAIL. A failure here proves discrimination.
      resetServer(server);
      const tracked = await newTrackedContext(browser, server, { consent: "granted", stub: false });
      let discriminated = false;
      let detail = {};
      let obs = null;
      try {
        await tracked.page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
        await waitReady(tracked.page);
        obs = await observe(tracked.page);
        try {
          assert.equal(tracked.counters.stub, 1, STUB_EXPECTATION_MESSAGE);
          detail = {
            unexpectedPass: "stub assertion passed with the stub disabled",
            scripts: obs?.scripts ?? null,
            loads: obs?.loads ?? null,
          };
        } catch (error) {
          // Only the exact stub-expectation assertion proves discrimination;
          // timeouts or other harness errors must not count as success.
          discriminated = isExpectedStubFailure(error);
          detail = {
            expectedFailure: String(error).split("\n")[0],
            ...(discriminated ? {} : { unexpectedFailureShape: String(error).slice(0, 500) }),
            scripts: obs?.scripts ?? null,
            loads: obs?.loads ?? null,
          };
        }
      } catch (error) {
        // Navigation/readiness/observe harness failure: never discrimination.
        if (!obs) obs = await observe(tracked.page).catch(() => null);
        discriminated = false;
        detail = {
          harnessFailure: String(error).split("\n")[0],
          scripts: obs?.scripts ?? null,
          loads: obs?.loads ?? null,
        };
      } finally {
        await tracked.context.close();
      }
      // Independent of the expected failure: the firewall must still have
      // allowed no real network. A network failure here never counts as
      // discrimination success.
      let networkFailure = null;
      try {
        assertNoRealNetwork(tracked.counters, "S2-discrimination");
      } catch (error) {
        networkFailure = String(error).split("\n")[0];
      }
      const counters4 = {
        attempt: tracked.counters.attempt,
        stub: tracked.counters.stub,
        blocked: tracked.counters.blocked,
        allowedExternal: tracked.counters.allowedExternal,
      };
      discriminated = discriminated && networkFailure === null;
      await fs.writeFile(DISCRIMINATION_FILE, `${JSON.stringify({ name: "S2-discrimination", stubDisabled: true, blockingKept: true, discriminated, networkFailure, runHead, ...detail, counters: counters4 }, null, 2)}\n`);
      console.log(discriminated ? "DISCRIMINATION OK (checker fails without stub)" : "DISCRIMINATION BROKEN (checker passed without stub)");
      process.exitCode = discriminated ? 0 : 1;
      return;
    }
    const jobs = [
      { key: "S1", run: () => scenarioS1(browser, server) },
      { key: "S2-ko", run: () => runCase("S2-ko", () => checkS2(browser, server, "ko")) },
      { key: "S2-en", run: () => runCase("S2-en", () => checkS2(browser, server, "en")) },
      { key: "S3", run: () => scenarioS3(browser, server) },
      { key: "S4", run: () => scenarioS4(browser, server) },
      { key: "S6S7", run: () => scenarioS6S7(browser, server) },
      { key: "S8", run: () => scenarioS8(browser, server) },
      { key: "S9", run: () => scenarioS9(browser, server) },
      { key: "S5", run: () => scenarioS5(browser, server) },
      { key: "D4", run: () => scenarioD4(browser, server) },
      { key: "S10", run: () => scenarioS10(browser, server) },
      { key: "S11", run: () => scenarioS11(browser, server) },
      { key: "opt-in", run: () => scenarioOptIn(browser, server) },
    ];
    const scenarios = [];
    for (const job of jobs) {
      if (ONLY && !job.key.includes(ONLY)) continue;
      const out = await job.run();
      scenarios.push(...(Array.isArray(out) ? out : [out]));
    }
    const byStatus = {};
    for (const entry of scenarios) byStatus[entry.status] = (byStatus[entry.status] ?? 0) + 1;
    const failed = scenarios.filter((entry) => entry.status === "fail");
    const results = {
      meta: {
        job: "adsense-recheck-20260919",
        unit: "WU2",
        build: "npm run build with VITE_LOCAL_QA unset",
        runHead,
        distMtime,
        server: `tests/recovery-server.mjs RECOVERY_TEST_PORT=${PORT}`,
        browser: "playwright 1.63 + /usr/bin/google-chrome",
        adsenseStubUrl: ADSENSE_SCRIPT_URL,
        statusLegend: "pass / not-applicable / unverified / not-reproduced / recorded / fail — only fail fails the run; other non-pass states are never summed as passes",
        started: scenarios[0]?.started ?? now(),
        ended: now(),
      },
      summary: byStatus,
      scenarios,
    };
    await fs.writeFile(RESULTS_FILE, `${JSON.stringify(results, null, 2)}\n`);
    console.log(`results: ${RESULTS_FILE}`);
    console.log(`status ${JSON.stringify(byStatus)}`);
    for (const entry of scenarios) {
      if (entry.status !== "pass") console.log(`${entry.status.toUpperCase()} ${entry.name}`);
    }
    if (failed.length) {
      for (const entry of failed) console.log(`FAILED ${entry.name}: ${entry.failure?.split("\n")[0]}`);
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
