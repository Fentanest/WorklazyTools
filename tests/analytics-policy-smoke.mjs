import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { chromium } from "playwright";
import { startRecoveryServer } from "./recovery-server.mjs";

// All supplier endpoints are mocked: this test must not create production
// analytics events, ad impressions, affiliate clicks or conversions.
const server = await startRecoveryServer({ root: "dist", port: Number(process.env.ANALYTICS_TEST_PORT || 4186) });
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-dev-shm-usage"] });

async function trackedContext(delayed = false, serviceWorkers = "block", coupang = "mock") {
  const context = await browser.newContext({ serviceWorkers });
  await context.addInitScript(() => {
    window.__WORKLAZY_MOCK_PROVIDERS__ = true;
    window.__naverViews = [];
    window.__analyticsDocumentToken = crypto.randomUUID();
  });
  let release;
  const held = delayed ? new Promise((resolve) => { release = resolve; }) : null;
  const external = [];
  const supplierHeaders = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (new URL(url).origin === new URL(server.url).origin) return route.continue();
    external.push(url);
    if (url.startsWith("https://www.googletagmanager.com/gtag/js")) {
      if (held) await held;
      return route.fulfill({ status: 200, contentType: "text/javascript", headers: supplierHeaders, body: "window.__mockGoogleLoaded=true" });
    }
    if (url === "https://wcs.pstatic.net/wcslog.js") {
      if (held) await held;
      return route.fulfill({ status: 200, contentType: "text/javascript", headers: supplierHeaders, body: "window.wcs={event:()=>{}};window.wcs_do=()=>window.__naverViews.push(location.pathname)" });
    }
    if (url.startsWith("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js")) {
      return route.fulfill({ status: 200, contentType: "text/javascript", headers: supplierHeaders, body: "(window.adsbygoogle ??= []).loaded = true; const slot = document.createElement('div'); slot.className = 'wl-ad-stub-marker'; document.body.append(slot)" });
    }
    if (url === "https://ads-partners.coupang.com/g.js") {
      if (coupang === "block") return route.abort();
      return route.fulfill({ status: 200, contentType: "text/javascript", headers: supplierHeaders, body: "window.PartnersCoupang={G:function(){}}" });
    }
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return { context, page, external, release };
}

async function counts(page) {
  return page.evaluate(() => ({
    google: (window.dataLayer || []).filter((entry) => entry[0] === "event" && entry[1] === "page_view").length,
    naver: window.__naverViews.length,
    googleScripts: document.querySelectorAll("script[data-worklazy-google-analytics]").length,
    naverScripts: document.querySelectorAll("script[data-worklazy-naver-analytics]").length,
    adScripts: document.querySelectorAll("script[data-worklazy-adsense]").length,
    views: (window.dataLayer || []).filter((entry) => entry[0] === "event" && entry[1] === "page_view").map((entry) => entry[2]),
  }));
}

try {
  for (const language of ["ko", "en"]) for (const [raw, expected] of [
    ["?category=documents&from=pdf&do=protect", "?category=documents&from=pdf&do=protect"],
    ["?do=protect&from=pdf&category=documents", "?category=documents&from=pdf&do=protect"],
    ["?file=private-r9-note.pdf&category=media", "?category=media"],
    ["?category=documents&category=media&from=image", "?from=image"],
    ["?category=&from=PDF&do=merge", "?do=merge"],
    ["?%E0%A4%A=x&from=pdf&do=%ZZ", "?from=pdf"],
    ["?from=audio#private-r9-note.pdf", "?from=audio"],
    ["?q=private-r9-note.pdf&do=clean&category=spreadsheets", "?category=spreadsheets&do=clean"],
    ["?%63ategory=%6dedia", "?category=media"],
  ]) {
    const { context, page, external } = await trackedContext();
    await context.addInitScript(() => {
      window.__providerLocations = [];
      const append = Element.prototype.appendChild;
      Element.prototype.appendChild = function (node) {
        if (node instanceof HTMLScriptElement && (node.dataset.worklazyGoogleAnalytics || node.hasAttribute("data-worklazy-google-analytics") || node.hasAttribute("data-worklazy-naver-analytics") || node.hasAttribute("data-worklazy-adsense") || node.src === "https://ads-partners.coupang.com/g.js")) window.__providerLocations.push({ search: location.search, hash: location.hash });
        return append.call(this, node);
      };
    });
    try {
      await page.goto(`${server.url}/${language}/tools/${raw}`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__naverViews.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"));
      assert.equal(new URL(page.url()).search, expected); assert.equal(new URL(page.url()).hash, "");
      const locations = await page.evaluate(() => window.__providerLocations);
      assert.ok(locations.length >= 3); assert.ok(locations.every((value) => value.search === expected && value.hash === ""));
      const result = await counts(page); assert.equal(result.google, 1); assert.equal(result.adScripts, 1);
      for (const view of result.views) { assert.equal(view.page_path, `/${language}/tools/`); assert.equal(new URL(view.page_location).search, ""); }
      assert.ok(!JSON.stringify(await page.evaluate(() => window.dataLayer)).includes("private-r9-note"));
      assert.ok(!JSON.stringify(external).includes("private-r9-note"));
      console.log(`PASS R9 ${language} ${raw}: normalized before ${locations.length} provider scripts, path-only analytics`);
    } finally { await context.close(); }
  }
  {
    const { context, page } = await trackedContext();
    try {
      const requests = [];
      context.on("request", request => requests.push({ url: request.url(), body: request.postData() }));
      await page.goto(`${server.url}/ko/`, { waitUntil: "networkidle" });
      await page.waitForFunction(() => window.__naverViews.length === 1);
      const start = requests.length;
      await page.locator('[data-testid="home-dropzone"] input').setInputFiles({ name: "sensitive-client-file.csv", mimeType: "text/csv", buffer: Buffer.from("secret-client-value\n42") });
      await page.locator('[data-receiver="excel-cleaner"]').waitFor();
      await page.waitForTimeout(500);
      assert.deepEqual(requests.slice(start), [], "home classification must make zero network requests");
      const analytics = await page.evaluate(() => JSON.stringify(window.dataLayer || []));
      for (const value of ["sensitive-client-file", "secret-client-value", "text/csv"]) assert.ok(!analytics.includes(value));
      assert.equal((await counts(page)).google, 1);
      console.log("PASS H1 home drop: zero requests, no filename/content/type in analytics, unchanged page-view count");
    } finally { await context.close(); }
  }
  {
    const context = await browser.newContext();
    const external = [];
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (new URL(url).origin === new URL(server.url).origin) return route.continue();
      external.push(url);
      return route.abort();
    });
    try {
      const page = await context.newPage();
      await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('[data-tool-page="text-tools"]');
      assert.deepEqual(external, []);
      assert.equal(await page.locator("script[data-worklazy-google-analytics],script[data-worklazy-naver-analytics],script[data-worklazy-adsense],.privacy-consent").count(), 0);
      console.log("PASS loopback QA default: no live supplier request or first-party consent banner");
    } finally { await context.close(); }
  }

  {
    const { context, page, external } = await trackedContext();
    try {
      await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__naverViews.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"));
      assert.deepEqual({ ...await counts(page), views: undefined }, { google: 1, naver: 1, googleScripts: 1, naverScripts: 1, adScripts: 1, views: undefined });
      await page.locator('.sidebar a[href="/ko/tools/pdf-editor"]').click();
      await page.waitForFunction(() => window.__naverViews.length === 2);
      assert.equal((await counts(page)).google, 2);
      await page.goBack();
      await page.waitForFunction(() => window.__naverViews.length === 3);
      assert.equal((await counts(page)).google, 3);
      assert.equal((await counts(page)).google, 3);
      const views = (await counts(page)).views;
      assert.ok(views.every((view) => !JSON.stringify(view).includes("secret")));
      assert.equal(external.filter((url) => url.includes("googletagmanager.com/gtag/js")).length, 1);
      assert.equal(external.filter((url) => url.includes("wcs.pstatic.net/wcslog.js")).length, 1);
      console.log("PASS analytics initial, SPA and back: GA/Naver 3 views and one script each");
    } finally { await context.close(); }
  }

  {
    const { context, page } = await trackedContext();
    try {
      await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__naverViews?.length === 1);
      await page.locator('.sidebar a[href="/ko/tools/pdf-editor"]').click();
      await page.waitForFunction(() => window.__naverViews?.length === 2);
      await page.goBack();
      await page.waitForFunction(() => window.__naverViews?.length === 3);
      await page.goForward();
      await page.waitForFunction(() => window.__naverViews?.length === 4);
      assert.equal((await counts(page)).google, 4);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__naverViews?.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"));
      assert.deepEqual([(await counts(page)).google, (await counts(page)).naver], [1, 1]);
      console.log("PASS history forward and user refresh: normal visits are not permanently suppressed");
    } finally { await context.close(); }
  }

  {
    const { context, page, external } = await trackedContext();
    try {
      const sentinel = "secret-file-and-password-123";
      await page.goto(`${server.url}/ko/tools/pdf-editor/?file=${sentinel}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('[data-tool-page="pdf-editor"]');
      assert.equal((await counts(page)).googleScripts, 0);
      assert.equal((await counts(page)).naverScripts, 0);
      assert.equal((await counts(page)).adScripts, 0);
      assert.ok(external.every((url) => !url.includes(sentinel)));
      console.log("PASS unsafe query: no provider scripts or sentinel in supplier URLs");
    } finally { await context.close(); }
  }

  {
    const { context, page } = await trackedContext();
    try {
      await page.goto(`${server.url}/ko/tools/?category=media`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__naverViews?.length === 1);
      const result = await counts(page);
      assert.deepEqual([result.google, result.naver, result.adScripts], [1, 1, 1]);
      assert.equal(result.views[0].page_path, "/ko/tools/");
      console.log("PASS fixed category URL: one safe GA/Naver view and ad loader");
    } finally { await context.close(); }
  }

  {
    const { context, page, release } = await trackedContext(true);
    try {
      await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("script[data-worklazy-google-analytics]", { state: "attached" });
      await page.locator('.sidebar a[href="/ko/tools/pdf-editor"]').click();
      await page.waitForURL(/\/ko\/tools\/pdf-editor\/?$/);
      release();
      await page.waitForFunction(() => window.__mockGoogleLoaded && window.wcs_do);
      await page.waitForFunction(() => window.__naverViews.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"));
      assert.deepEqual([(await counts(page)).google, (await counts(page)).naver], [1, 1]);
      assert.equal((await counts(page)).views[0].page_path, "/ko/tools/pdf-editor/");
      console.log("PASS delayed supplier load: only the current route receives one page view");
    } finally { release(); await context.close(); }
  }

  {
    const { context, page } = await trackedContext();
    try {
      await page.addInitScript(() => localStorage.setItem("worklazy_privacy_consent_v2", "denied"));
      await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__naverViews?.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"));
      assert.equal((await counts(page)).google, 1);
      assert.equal(await page.locator(".privacy-consent").count(), 0);
      console.log("PASS legacy consent value does not gate analytics or show the removed banner");
    } finally { await context.close(); }
  }

  {
    const { context, page, external } = await trackedContext(false, "block");
    try {
      await page.goto(`${server.url}/ko/tools/photo-editor/app/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__naverViews?.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"));
      const result = await counts(page);
      assert.deepEqual([result.google, result.naver, result.adScripts], [1, 1, 0]);
      assert.equal(result.views[0].page_path, "/ko/tools/photo-editor/app/");
      assert.equal(external.filter((url) => url.includes("/pagead/js/adsbygoogle.js")).length, 0);
      console.log("PASS photo-editor workspace: one GA/Naver page view and no ad script");
    } finally { await context.close(); }
  }

  {
    const { context, page, external } = await trackedContext(false, "block");
    try {
      const sentinel = "secret-photo-workspace-param";
      await page.goto(`${server.url}/ko/tools/photo-editor/app/?file=${sentinel}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('[data-tool-page="photo-editor-app"]');
      await page.waitForTimeout(500);
      const result = await counts(page);
      assert.deepEqual([result.google, result.naver, result.adScripts, result.googleScripts, result.naverScripts], [0, 0, 0, 0, 0]);
      assert.ok(external.every((url) => !url.includes(sentinel)));
      console.log("PASS photo-editor workspace query: no analytics or ad scripts");
    } finally { await context.close(); }
  }

  for (const { workspace, isolated } of [
    { workspace: "office-editor/app", isolated: false },
    { workspace: "excel-merger/xls-preserve", isolated: true },
  ]) {
    const { context, page, external } = await trackedContext(false, "allow");
    const documents = [];
    page.on("domcontentloaded", () => { documents.push(page.url()); });
    try {
      await page.goto(`${server.url}/ko/tools/${workspace}/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction((expectIsolated) => (expectIsolated ? window.crossOriginIsolated : !window.crossOriginIsolated) && window.__naverViews?.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"), isolated, { timeout: 60_000 }).catch(async (error) => {
        console.error("WORKSPACE DIAGNOSTIC", workspace, {
          documents,
          external,
          state: await page.evaluate(() => ({
            url: location.href, isolated: crossOriginIsolated, controller: navigator.serviceWorker?.controller?.scriptURL,
            markers: [...document.querySelectorAll("meta[name*=isolation]")].map((node) => node.getAttribute("name")),
            loading: document.querySelectorAll(".tool-route-loading").length,
            google: document.querySelectorAll("script[data-worklazy-google-analytics]").length,
            naver: document.querySelectorAll("script[data-worklazy-naver-analytics]").length,
            dataLayer: (window.dataLayer || []).length, naverViews: window.__naverViews?.length,
          })).catch(() => null),
        });
        throw error;
      });
      const result = await counts(page);
      assert.equal(result.google, 1);
      assert.equal(result.naver, 1);
      assert.equal(result.adScripts, 0);
      assert.equal(external.filter((url) => url.includes("/pagead/js/adsbygoogle.js")).length, 0);
      assert.equal(external.filter((url) => url.includes("googletagmanager.com/gtag/js")).length, 1);
      assert.equal(external.filter((url) => url.includes("wcs.pstatic.net/wcslog.js")).length, 1);
      assert.ok(documents.length <= (isolated ? 2 : 1), `${workspace}: expected at most ${isolated ? 2 : 1} document load(s); documents=${JSON.stringify(documents)}`);
      console.log(`PASS ${workspace}: ${isolated ? "final isolated" : "non-isolated"} document, one GA/Naver page view, one supplier init`);
    } finally { await context.close(); }
  }

  {
    const { context, page } = await trackedContext(false, "allow");
    try {
      await page.goto(`${server.url}/ko/tools/excel-merger/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith("/service-worker.js"));
      await page.waitForSelector('[data-ui-part="toggle-switch"][aria-label="XLS 수식 보존"]');
      await page.click('[data-ui-part="toggle-switch"][aria-label="XLS 수식 보존"]');
      await page.waitForURL(/\/ko\/tools\/excel-merger\/xls-preserve\//);
      await page.waitForFunction(() => window.crossOriginIsolated && navigator.serviceWorker.controller?.scriptURL.endsWith("/service-worker.js")
        && window.__naverViews?.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"));
      assert.equal((await counts(page)).google, 1);
      assert.equal((await counts(page)).naver, 1);
      console.log("PASS XLS standard-to-preserve: root-worker isolated final document sends one GA/Naver view");
    } finally { await context.close(); }
  }

  {
    const { context, page } = await trackedContext();
    try {
      await page.goto(`${server.url}/ko/tools/document-redactor/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__naverViews?.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"));
      await page.waitForSelector("script[data-worklazy-adsense]", { state: "attached" });
      assert.equal((await counts(page)).adScripts, 1);
      assert.equal((await counts(page)).google, 1);
      assert.equal((await counts(page)).naver, 1);
      console.log("PASS redactor CSP document: one GA/Naver page view and AdSense loader");
    } finally { await context.close(); }
  }

  {
    const { context, page } = await trackedContext();
    try {
      await page.goto(`${server.url}/ko/error/`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__naverViews?.length === 1 && (window.dataLayer || []).some((entry) => entry[0] === "event" && entry[1] === "page_view"));
      const result = await counts(page);
      assert.deepEqual([result.google, result.naver, result.adScripts], [1, 1, 0]);
      console.log("PASS error document: safe analytics view without advertising");
    } finally { await context.close(); }
  }

  const hwpBytes = Buffer.from((await fs.readFile("tests/fixtures/rhwp-roundtrip-empty.hwp.b64", "utf8")).trim(), "base64");
  for (const [width, height, theme] of [[1365, 900, "light-coral"], [390, 844, "dark-coral"]]) {
    const { context, page, external } = await trackedContext();
    try {
      await page.setViewportSize({ width, height });
      await page.addInitScript((value) => localStorage.setItem("worklazy-theme", value), theme);
      await page.goto(`${server.url}/ko/tools/hwp-editor/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".coupang-banner");
      await page.waitForFunction(() => window.adsbygoogle?.loaded);
      const documentToken = await page.evaluate(() => window.__analyticsDocumentToken);
      const layout = await page.evaluate(() => {
        const banner = document.querySelector(".coupang-banner").getBoundingClientRect();
        const editor = document.querySelector('[data-tool-page="hwp-editor"]').getBoundingClientRect();
        const footer = document.querySelector(".global-footer").getBoundingClientRect();
        const frame = document.querySelector(".coupang-banner-frame");
        return { bannerTop: banner.top, bannerBottom: banner.bottom, editorBottom: editor.bottom, footerTop: footer.top, frameWidth: frame.getAttribute("width"), disclosure: document.querySelector(".coupang-banner-disclosure").textContent };
      });
      assert.ok(layout.bannerTop >= layout.editorBottom - 1 && layout.footerTop >= layout.bannerBottom - 1, JSON.stringify(layout));
      assert.equal(layout.frameWidth, width < 1366 ? "280" : "1030");
      assert.equal(layout.disclosure, "이 페이지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.");
      await page.locator('[data-tool-page="hwp-editor"] input[type=file]').setInputFiles({ name: "synthetic-hwp.hwp", mimeType: "application/x-hwp", buffer: hwpBytes });
      await page.waitForSelector('[data-testid="hwp-focus-toolbar"]', { timeout: 60_000 });
      const workspaceToken = await page.evaluate(() => window.__analyticsDocumentToken);
      assert.notEqual(workspaceToken, documentToken);
      assert.equal(await page.locator("script[data-worklazy-adsense], .wl-ad-stub-marker, .coupang-banner").count(), 0);
      assert.equal(external.filter(url => url.includes("/pagead/js/adsbygoogle.js")).length, 1);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("worklazy-document-transition:hwp-editor")), null);
      assert.equal(await page.locator('[data-testid="hwp-focus-toolbar"]').count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      if (width < 821) assert.equal(await page.locator(".bottom-tabs").evaluate(node => getComputedStyle(node).display), "none");
      await page.getByTestId("hwp-focus-open").setInputFiles({ name: "next-synthetic.hwp", mimeType: "application/x-hwp", buffer: hwpBytes });
      await page.getByTestId("hwp-focus-document").getByText("next-synthetic.hwp", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__analyticsDocumentToken), workspaceToken);
      assert.equal(await page.locator("script[data-worklazy-adsense], .wl-ad-stub-marker, .coupang-banner").count(), 0);
      console.log(`PASS HWP focus ${theme} ${width}px: first open moves to a clean document, second open stays there`);
    } finally { await context.close(); }
  }

  {
    const { context, page } = await trackedContext(false, "block", "block");
    try {
      const attempted = page.waitForRequest((request) => request.url() === "https://ads-partners.coupang.com/g.js");
      await page.goto(`${server.url}/ko/tools/text-tools/`, { waitUntil: "domcontentloaded" });
      await attempted;
      await page.waitForFunction(() => document.querySelector('[data-tool-page="text-tools"]') && !document.querySelector(".coupang-banner"));
      console.log("PASS blocked Coupang script: empty footer slot collapses and tool remains usable");
    } finally { await context.close(); }
  }
} finally {
  await browser.close();
  await server.close();
}
