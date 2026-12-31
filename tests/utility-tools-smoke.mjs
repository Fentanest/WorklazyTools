import puppeteer from "puppeteer-core";
import fs from "node:fs/promises";
import assert from "node:assert/strict";
import ts from "typescript";
import { VIDEO_STUDIO_PUBLIC } from "../src/app/publicServiceConfig.mjs";

// Read real IDs/category/publication from the registry rather than adjusting numeric thresholds.
const source = ts.createSourceFile("toolRegistry.ts", await fs.readFile(new URL("../src/app/toolRegistry.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
let registry = [];
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === "allTools") {
    let value = node.initializer;
    while (!ts.isArrayLiteralExpression(value)) value = value.expression;
    registry = value.elements.map((element) => Object.fromEntries(element.properties.filter((p) => ts.isPropertyAssignment(p) && ts.isStringLiteral(p.initializer)).map((p) => [p.name.getText(source), p.initializer.text])));
  }
  ts.forEachChild(node, visit);
}
visit(source);
assert.ok(registry.length > 0);
assert.equal(new Set(registry.map((t) => t.id)).size, registry.length);
assert.deepEqual(registry.find((t) => t.id === "product-banner"), { id: "product-banner", category: "media", path: "/tools/product-banner", title: "알리익스프레스 광고 배너 만들기", shortTitle: "알리익스프레스 광고 배너 만들기", description: "알리익스프레스 제휴 상품의 엑셀·CSV 목록으로 5종 HTML·iframe 광고 배너를 만들거나, 배너 주소를 iframe 코드로 변환하세요. 파일과 주소는 브라우저에서 처리합니다.", eyebrow: "알리익스프레스 광고 배너", accent: "pink", status: "available" });
const published = registry.filter((t) => t.status === "available" && (t.id !== "video-studio" || VIDEO_STUDIO_PUBLIC));
const expectedPaths = (language, category) => published.filter((t) => (!category || t.category === category)).map((t) => `/${language}${t.path}`).sort();
const verifyPaths = (actual, language, category) => assert.deepEqual(actual.sort(), expectedPaths(language, category));

const baseUrl = process.env.TEST_BASE_URL || "http://127.0.0.1:4173";
const koBaseUrl = `${baseUrl}/ko`;
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
let page;
try {
  page = await browser.newPage();
  const localOrigin = new URL(baseUrl).origin;
  const interceptedExternalRequests = [];
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = request.url();
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin === localOrigin) { void request.continue(); return; }
    if (request.isNavigationRequest() && parsed.href === "https://worklazy.net/ko/tools/text-tools/?tab=merge") {
      // Follow the generated production redirect against the same local build.
      void request.respond({ status: 302, headers: { location: `${localOrigin}${parsed.pathname}${parsed.search}` } });
      return;
    }
    interceptedExternalRequests.push(url);
    if (url.startsWith("https://www.googletagmanager.com/gtag/js")) { void request.respond({ status: 200, contentType: "text/javascript", body: "window.__mockGoogleLoaded=true" }); return; }
    if (url === "https://wcs.pstatic.net/wcslog.js") { void request.respond({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" }, body: "window.wcs={event:()=>{}};window.wcs_do=()=>{}" }); return; }
    if (url.startsWith("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js")) { void request.respond({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" }, body: "window.adsbygoogle={loaded:true}" }); return; }
    if (url === "https://ads-partners.coupang.com/g.js") { void request.respond({ status: 200, contentType: "text/javascript", body: "window.PartnersCoupang={G:function(){}}" }); return; }
    void request.abort("blockedbyclient");
  });
  await page.setViewport({ width: 1440, height: 1000 });
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(baseUrl, { waitUntil: "networkidle0" });
  await page.evaluate(() => localStorage.removeItem("worklazy_lang"));
  await page.reload({ waitUntil: "networkidle0" });
  const landingLines = await page.evaluate(() => ({
    title: Array.from(document.querySelectorAll(".language-landing-card h1 span"), (element) => element.textContent),
    description: Array.from(document.querySelectorAll(".language-landing-description span"), (element) => element.textContent),
  }));
  if (landingLines.title.join("|") !== "Choose your language|언어를 선택하세요"
    || landingLines.description.join("|") !== "Your choice is saved only in this browser.|선택한 언어는 이 브라우저에만 저장됩니다.") {
    throw new Error(`Language landing copy is not split into bilingual lines: ${JSON.stringify(landingLines)}`);
  }

  await page.evaluateOnNewDocument(() => { window.__WORKLAZY_MOCK_PROVIDERS__ = true; });
  await page.goto(koBaseUrl, { waitUntil: "networkidle0" });
  if (await page.$(".privacy-consent")) throw new Error("Removed first-party consent banner is still visible.");
  await page.waitForFunction(() => document.querySelector("script[data-worklazy-google-analytics]") && document.querySelector("script[data-worklazy-naver-analytics]"));
  const analyticsBootstrap = await page.evaluate(() => ({
    google: Boolean(document.querySelector("script[data-worklazy-google-analytics]")),
    naver: Boolean(document.querySelector("script[data-worklazy-naver-analytics]")),
    malformedCommands: (window.dataLayer || []).filter((item) => Array.isArray(item) && typeof item[0] === "string").length,
    queuedViews: (window.dataLayer || []).filter((item) => item[0] === "event" && item[1] === "page_view").length,
  }));
  if (!analyticsBootstrap.google || !analyticsBootstrap.naver || analyticsBootstrap.malformedCommands || analyticsBootstrap.queuedViews !== 1) {
    throw new Error(`Analytics bootstrap is incomplete or uses malformed gtag commands: ${JSON.stringify(analyticsBootstrap)}`);
  }
  // Supplier endpoints remain mocked throughout the keyboard/layout suite.
  const languageSwitcher = await page.$eval("select[data-ui-component='language-switcher']", (select) => ({
    tagName: select.tagName,
    name: select.getAttribute("name"),
    label: select.getAttribute("aria-label") || "",
    value: select.value,
    options: Array.from(select.querySelectorAll("option"), (option) => ({ value: option.value, text: option.textContent?.trim() })),
  }));
  if (languageSwitcher.tagName !== "SELECT" || !languageSwitcher.label
    || languageSwitcher.value !== "ko"
    || JSON.stringify(languageSwitcher.options) !== JSON.stringify([{ value: "ko", text: "KO" }, { value: "en", text: "EN" }])) {
    throw new Error(`Language switcher native select contract failed: ${JSON.stringify(languageSwitcher)}`);
  }
  await page.goto(`${koBaseUrl}/tools/hwp-editor/?category=documents&q=pdf#sample`, { waitUntil: "networkidle0" });
  await page.$eval("select[data-ui-component='language-switcher']", (select) => {
    select.value = "en";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForFunction(() => location.pathname.startsWith("/en") && document.documentElement.lang === "en"
    && document.querySelector("select[data-ui-component='language-switcher']")?.value === "en");
  if (!page.url().includes("category=documents") || !page.url().includes("q=pdf") || !page.url().includes("#sample")) {
    throw new Error(`Language switch lost search or hash: ${page.url()}`);
  }
  const storedLanguage = await page.evaluate(() => localStorage.getItem("worklazy_lang"));
  if (storedLanguage !== "en") throw new Error(`Language storage was not updated: ${storedLanguage}`);
  await page.waitForSelector('[data-tool-page="hwp-editor"]');
  // Native select keyboard: focus, ArrowDown to Korean, Enter commits.
  await page.$eval(".wl-topbar select[data-ui-component='language-switcher']", (select) => select.focus());
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => location.pathname.startsWith("/ko") && document.documentElement.lang === "ko"
    && document.querySelector("select[data-ui-component='language-switcher']")?.value === "ko");
  if (await page.evaluate(() => document.activeElement?.getAttribute("data-ui-component")) !== "language-switcher") {
    throw new Error("Language select did not keep focus after keyboard change.");
  }
  await page.goto(`${koBaseUrl}`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".wl-hero-badge");
  const homeKicker = await page.$eval(".wl-hero-badge", (element) => element.textContent);
  if (!homeKicker?.includes("작지만 유용한 업무 도구")) throw new Error(`Home kicker is outdated: ${homeKicker}`);
  const homeFeedback = await page.$eval(".wl-hero-note", (element) => ({
    text: element.textContent || "",
    href: element.querySelector("a")?.href || "",
    target: element.querySelector("a")?.target || "",
  }));
  if (!homeFeedback.text.includes("기능 개선 제안이나 버그 문의") || !homeFeedback.href.endsWith("/Fentanest/WorklazyTools/issues") || homeFeedback.target !== "_blank") {
    throw new Error(`Home GitHub Issues guidance is incomplete: ${JSON.stringify(homeFeedback)}`);
  }

  await page.goto(`${koBaseUrl}/tools`, { waitUntil: "networkidle0" });
  await page.click("[data-testid='tools-view-grid']");
  await page.waitForFunction((expectedCount) => document.querySelectorAll(".all-tools-grid .ui-tool-card").length === expectedCount, {}, expectedPaths("ko").length);
  const grid = await page.$eval(".all-tools-grid", (element) => ({ columns: getComputedStyle(element).gridTemplateColumns.split(" ").length, width: element.getBoundingClientRect().width }));
  if (grid.columns !== 4 || grid.width < 900) throw new Error(`Tool grid is not four columns: ${JSON.stringify(grid)}`);
  const categoryOverview = await page.evaluate(() => ({
    filters: document.querySelectorAll(".tool-category-filter button").length,
    sections: document.querySelectorAll(".tool-category-section").length,
    headings: Array.from(document.querySelectorAll(".tool-category-heading h2"), (element) => element.textContent),
    repeatedLocalBadges: document.querySelectorAll(".local-badge").length,
  }));
  if (categoryOverview.filters !== 8 || categoryOverview.sections !== 7 || categoryOverview.repeatedLocalBadges !== 0 || !categoryOverview.headings.includes("이미지·오디오") || !categoryOverview.headings.includes("투자·공시")) {
    throw new Error(`Tool categories are incomplete: ${JSON.stringify(categoryOverview)}`);
  }
  const toolCards = await page.$$eval(".all-tools-grid .ui-tool-card", (cards) => cards.map((card) => ({
    tagName: card.tagName,
    slot: card.getAttribute("data-slot"),
    accent: Array.from(card.classList).find((name) => name.startsWith("ui-accent-")),
    iconTone: card.querySelector("[data-icon-tone]")?.getAttribute("data-icon-tone"),
    href: card.getAttribute("href"),
  })));
  verifyPaths(toolCards.map((card) => card.href), "ko");
  if (toolCards.length !== expectedPaths("ko").length || toolCards.some((card) => card.tagName !== "A" || card.slot !== "card" || !card.href || !card.accent || !card.iconTone)) {
    throw new Error(`Tool card link or accent contract failed: ${JSON.stringify(toolCards)}`);
  }
  // Manual theme drives color; OS brightness must not (covered by ui-theme-surfaces).
  await page.locator(".wl-topbar .wl-theme-button").click();
  await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark-coral");
  const darkSelectedContrast = await page.$eval('.tool-category-filter button[aria-pressed="true"]', (element) => {
    const toRgb = (color) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d");
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
    };
    const luminance = (color) => {
      const [red, green, blue] = color.map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const style = getComputedStyle(element);
    const foreground = luminance(toRgb(style.color));
    const background = luminance(toRgb(style.backgroundColor));
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  });
  if (darkSelectedContrast < 4.5) throw new Error(`Selected tool category contrast is below 4.5:1 in dark mode: ${darkSelectedContrast}`);
  await page.click('.tool-category-filter button[aria-label^="이미지·오디오"]');
  await page.waitForFunction((expectedCount) => new URLSearchParams(location.search).get("category") === "media" && document.querySelectorAll(".tool-category-section").length === 1 && document.querySelectorAll(".ui-tool-card").length === expectedCount, {}, expectedPaths("ko", "media").length);
  verifyPaths(await page.$$eval(".ui-tool-card", (cards) => cards.map((card) => card.getAttribute("href"))), "ko", "media");
  await page.click(".tool-category-filter button:first-child");
  // The filter click navigates with replace:true, and ToolsPage re-bases the
  // search draft on the new location key. Typing before that commit lands
  // lost every keystroke, so wait for the route to settle first.
  await page.waitForFunction(() => !new URLSearchParams(location.search).get("category"));
  await page.click("[data-testid='tools-search-input']");
  await page.type("[data-testid='tools-search-input']", "비밀번호");
  await page.waitForFunction(() => document.querySelectorAll(".tool-category-section").length === 1 && document.querySelectorAll(".ui-tool-card").length === 1 && document.querySelector(".tool-category-heading h2")?.textContent === "보안·공유");
  const searchStatus = await page.$eval("[data-testid='tools-search-status']", (element) => ({
    role: element.getAttribute("role"),
    atomic: element.getAttribute("aria-atomic"),
    text: element.textContent || "",
  }));
  if (searchStatus.role !== "status" || searchStatus.atomic !== "true" || !searchStatus.text.includes("1")) {
    throw new Error(`Tool search status contract failed: ${JSON.stringify(searchStatus)}`);
  }
  if ((await page.$$eval(".tool-category-groups[aria-live]", (elements) => elements.length)) !== 0) {
    throw new Error("Tool groups container must not carry a live region.");
  }
  await page.setViewport({ width: 390, height: 844 });
  await page.goto(`${koBaseUrl}/tools`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".all-tools-grid .ui-tool-card");
  const mobileToolsLayout = await page.evaluate(() => ({
    columns: getComputedStyle(document.querySelector(".all-tools-grid")).gridTemplateColumns.split(" ").length,
    pageWidth: document.documentElement.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
    categoryScrollable: document.querySelector(".tool-category-filter").scrollWidth > document.querySelector(".tool-category-filter").clientWidth,
  }));
  if (mobileToolsLayout.columns !== 1 || mobileToolsLayout.pageWidth > mobileToolsLayout.viewportWidth + 1 || !mobileToolsLayout.categoryScrollable) {
    throw new Error(`Mobile tool categories overflow incorrectly: ${JSON.stringify(mobileToolsLayout)}`);
  }
  const mobileMenuTrigger = await page.$eval("#mobile-navigation-trigger", (element) => ({
    tag: element.tagName,
    label: element.getAttribute("aria-label"),
    icons: element.querySelectorAll("svg").length,
    childText: (element.textContent || "").trim(),
    width: element.getBoundingClientRect().width,
    height: element.getBoundingClientRect().height,
  }));
  if (mobileMenuTrigger.tag !== "BUTTON" || !mobileMenuTrigger.label || mobileMenuTrigger.icons !== 1
    || mobileMenuTrigger.childText !== "" || mobileMenuTrigger.width < 1 || mobileMenuTrigger.height < 1) {
    throw new Error(`Mobile menu trigger is empty or unnamed: ${JSON.stringify(mobileMenuTrigger)}`);
  }
  await page.click('#mobile-navigation-trigger');
  await page.waitForSelector('[data-slot="sheet-content"]', { visible: true });
  await page.waitForFunction(() => document.activeElement instanceof HTMLElement && Boolean(document.activeElement.closest('[data-slot="sheet-content"]')));
  await page.waitForFunction(() => document.querySelector('[data-slot="sheet-panel"]')?.getAnimations().every((animation) => animation.playState === "finished"));
  await page.waitForFunction(() => {
    const sheet = document.querySelector('[data-slot="sheet-content"]');
    const panel = sheet?.querySelector('[data-slot="sheet-panel"]');
    const list = sheet?.querySelector('.sheet-tool-list');
    if (!(panel instanceof HTMLElement) || !(list instanceof HTMLElement)) return false;
    const rect = panel.getBoundingClientRect();
    return rect.left >= 9 && rect.left <= 11 && rect.top >= 9 && rect.top <= 11
      && rect.width <= Math.min(520, window.innerWidth - 20) + 1 && rect.right <= window.innerWidth - 9
      && rect.bottom <= window.innerHeight - 9 && list.scrollHeight > list.clientHeight;
  });
  const mobileNavigationSheet = await page.$eval('[data-slot="sheet-content"]', (sheet) => {
    const panel = sheet.querySelector('[data-slot="sheet-panel"]');
    const rect = panel instanceof HTMLElement ? panel.getBoundingClientRect() : { top: 0, bottom: 0, left: 0, width: 0 };
    const style = panel instanceof HTMLElement ? getComputedStyle(panel) : null;
    const list = sheet.querySelector('.sheet-tool-list');
    return {
      role: sheet.getAttribute("role"),
      modal: sheet.getAttribute("aria-modal"),
      label: sheet.getAttribute("aria-label"),
      title: sheet.querySelector('[data-slot="sheet-title"]')?.textContent || "",
      overlay: Boolean(document.querySelector('[data-slot="sheet-overlay"]')),
      links: sheet.querySelectorAll(".sheet-tool-item").length,
      workDeskButton: Boolean(sheet.querySelector('button.sheet-tool-item[data-testid="mobile-workdesk-button"]')),
      feedbackLink: Boolean(sheet.querySelector('a.sheet-tool-item[href$="/Fentanest/WorklazyTools/issues"]')),
      paths: Array.from(sheet.querySelectorAll("a.sheet-tool-item"), (a) => a.getAttribute("href")).filter((href) => href.startsWith("/ko/tools/")),
      top: rect.top,
      bottom: rect.bottom,
      overflowY: style?.overflowY,
      listOverflowY: list ? getComputedStyle(list).overflowY : "",
      listScrollable: list instanceof HTMLElement && list.scrollHeight > list.clientHeight,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      closeIcons: Array.from(sheet.querySelectorAll("[data-slot='sheet-close']"), (element) => element.querySelectorAll("svg").length),
    };
  });
  if (mobileNavigationSheet.closeIcons.length === 0 || mobileNavigationSheet.closeIcons.some((count) => count < 1)) {
    throw new Error(`Drawer close buttons lost their icons: ${JSON.stringify(mobileNavigationSheet.closeIcons)}`);
  }
  verifyPaths(mobileNavigationSheet.paths, "ko");
  if (mobileNavigationSheet.role !== "dialog" || mobileNavigationSheet.modal !== "true" || mobileNavigationSheet.label !== "바로가기"
    || mobileNavigationSheet.title !== "어떤 작업을 할까요?" || !mobileNavigationSheet.overlay
    || !mobileNavigationSheet.workDeskButton || !mobileNavigationSheet.feedbackLink
    || mobileNavigationSheet.links !== expectedPaths("ko").length + 2
    || mobileNavigationSheet.top < -1 || mobileNavigationSheet.bottom > 845 || mobileNavigationSheet.listOverflowY !== "auto" || !mobileNavigationSheet.listScrollable || mobileNavigationSheet.pageOverflow > 1) {
    throw new Error(`Mobile navigation drawer semantics or clipping failed: ${JSON.stringify(mobileNavigationSheet)}`);
  }
  const tabbables = await page.$$eval(
    '[data-slot="sheet-content"] button:not([disabled]), [data-slot="sheet-content"] a[href]',
    (elements) => elements.filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }).map((element) => element.textContent?.trim().slice(0, 24) || element.tagName),
  );
  if (tabbables.length < 2) throw new Error("Drawer has no tabbable controls to wrap.");
  const firstTabbable = await page.evaluate(() => {
    const dialog = document.querySelector("[data-testid='sheet-dialog'], [data-slot='sheet-content']");
    const items = [...(dialog?.querySelectorAll("button:not([disabled]), a[href]") ?? [])].filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    return (items[0]?.textContent ?? "").trim().slice(0, 24);
  });
  await page.$eval('[data-slot="sheet-content"] .sheet-tool-item:last-child', (element) => element.focus());
  await page.keyboard.press("Tab");
  await page.waitForFunction((expected) => (document.activeElement?.textContent ?? "").trim().slice(0, 24) === expected, {}, firstTabbable);
  await page.keyboard.down("Shift");
  await page.keyboard.press("Tab");
  await page.keyboard.up("Shift");
  await page.waitForFunction(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active.closest("[data-slot='sheet-content']") !== null;
  });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector('[data-slot="sheet-content"]'));
  await page.waitForFunction(() => document.activeElement?.id === "mobile-navigation-trigger");
  await page.waitForSelector(".mobile-header-actions .app-install-button");
  await page.evaluate(() => {
    window.__installPromptCalls = 0;
    window.__installChoiceResolved = false;
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.defineProperties(event, {
      prompt: { value: async () => { window.__installPromptCalls += 1; } },
      userChoice: { value: Promise.resolve({ outcome: "dismissed", platform: "web" }).then((choice) => {
        window.__installChoiceResolved = true;
        return choice;
      }) },
    });
    window.dispatchEvent(event);
  });
  await page.click(".mobile-header-actions .app-install-button");
  await page.waitForFunction(() => window.__installPromptCalls === 1 && window.__installChoiceResolved);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.click(".mobile-header-actions .app-install-button");
  await page.waitForSelector(".install-sheet");
  const installFallback = await page.$eval(".install-sheet", (element) => element.textContent || "");
  if (!installFallback.includes("홈 화면에 추가") || !installFallback.includes("브라우저 메뉴")) throw new Error(`Mobile install fallback is incomplete: ${installFallback}`);
  await page.click(".install-sheet .secondary-button");
  const pwaRegistration = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration(new URL("/", location.origin));
    return registration?.active?.scriptURL || registration?.installing?.scriptURL || registration?.waiting?.scriptURL || "";
  });
  if (!pwaRegistration.endsWith("/service-worker.js")) throw new Error(`PWA service worker is not registered: ${pwaRegistration}`);
  await page.setViewport({ width: 1440, height: 1000 });

  await page.goto(`${koBaseUrl}/tools/text-merger`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => location.pathname.replace(/\/$/, "") === "/ko/tools/text-tools" && location.search === "?tab=merge");
  await page.waitForSelector("[data-tool-page='text-tools'] [data-testid='text-merger-editor']", { visible: true });
  const toolGuide = await page.$eval(".ui-tool-guide", (guide) => ({
    tagName: guide.tagName,
    slot: guide.getAttribute("data-slot"),
    labelledBy: guide.getAttribute("aria-labelledby"),
    eyebrow: guide.querySelector(".ui-tool-guide-heading p")?.textContent,
    titleId: guide.querySelector(".ui-tool-guide-heading h2")?.id,
    articles: Array.from(guide.querySelectorAll(".ui-tool-guide-grid > article"), (article) => article.getAttribute("data-slot")),
    faq: Array.from(guide.querySelectorAll(".ui-tool-faq details"), (item) => Boolean(item.open && item.querySelector("summary") && item.querySelector("p"))),
  }));
  if (toolGuide.tagName !== "SECTION" || toolGuide.slot !== "card" || toolGuide.labelledBy !== "tool-guide-title"
    || toolGuide.eyebrow !== "안내" || toolGuide.titleId !== "tool-guide-title" || !toolGuide.articles.length
    || toolGuide.articles.some((slot) => slot !== "card") || !toolGuide.faq.length || toolGuide.faq.some((valid) => !valid)) {
    throw new Error(`Tool guide structure or localization contract failed: ${JSON.stringify(toolGuide)}`);
  }
  await page.type("[data-testid='text-merger-editor'] textarea", "첫 번째");
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["파일 A"], "a.txt", { type: "text/plain" }));
    transfer.items.add(new File(["\uFEFF파일 B"], "b.txt", { type: "text/plain" }));
    const input = document.querySelector("[data-tool-page='text-tools'] input[type='file']");
    Object.defineProperty(input, "files", { configurable: true, value: transfer.files });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForFunction(() => document.querySelectorAll("[data-testid='text-merger-item']").length === 3);
  await clickButton(page, "직접 입력 추가");
  await page.type("[data-testid='text-merger-item']:last-child textarea", "직접 입력 사이");
  await page.$eval("[data-testid='text-merger-item']:last-child [data-testid='text-merger-order-actions'] button:first-child", (button) => button.click());
  await page.waitForFunction(() => document.querySelectorAll("[data-testid='text-merger-source']")[2]?.textContent?.includes("직접 입력"));
  await page.$eval("[data-testid='text-merger-item']:nth-child(2) [data-testid='text-merger-preview']", (button) => button.click());
  await page.$eval("[data-testid='text-merger-item']:nth-child(2) textarea", (textarea) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(textarea, "파일 A 편집"); textarea.dispatchEvent(new Event("input", { bubbles: true })); });
  await page.waitForFunction(() => document.querySelector("[data-testid='text-merger-item']:nth-child(2) [data-testid='text-merger-meta'] b")?.textContent === "편집됨");
  await clickButton(page, "텍스트 병합");
  await page.waitForFunction(() => document.querySelector("[data-testid='text-merger-result']")?.value === "첫 번째\n파일 A 편집\n직접 입력 사이\n파일 B");

  await clickButton(page, "정돈·검사");
  await page.waitForFunction(() => location.search === "");
  await page.waitForSelector("[data-testid='text-tools-editors']", { visible: true });
  await page.waitForSelector("[data-testid='text-merger-editor']", { hidden: true });
  await clickButton(page, "파일·메모 병합");
  await page.waitForFunction(() => location.search === "?tab=merge"
    && document.querySelector("[data-testid='text-merger-result']")?.value === "첫 번째\n파일 A 편집\n직접 입력 사이\n파일 B"
    && document.querySelector("[data-testid='text-merger-item']:nth-child(2) [data-testid='text-merger-meta'] b")?.textContent === "편집됨");
  await clickButton(page, "정돈·검사");

  await leaveSyntheticWork(page, `${koBaseUrl}/tools/text-tools`, "text merge");
  await assertPairedEditors(page, "text-tools");
  await page.type("[data-testid='text-tools-input']", "할수  있습니다\n할수  있습니다");
  await page.click("[data-testid='text-actions'] button:nth-child(2)");
  await page.waitForFunction(() => document.querySelector("[data-testid='text-tools-output']")?.value.includes("할수 있습니다"));
  await clickButton(page, "브라우저 내장 규칙 검사");
  await page.waitForFunction(() => document.querySelector("[data-testid='text-inspection-summary']")?.textContent?.includes("내장 규칙"));

  await page.goto(`${koBaseUrl}/tools/text-formatter`, { waitUntil: "networkidle0" });
  await assertPairedEditors(page, "text-formatter");
  await page.type("[data-testid='formatter-input']", '{"name":"Worklazy","ok":true}');
  await clickButton(page, "들여쓰기 정돈");
  await page.waitForFunction(() => document.querySelector("[data-testid='formatter-output']")?.value.includes('\n  "name"'));

  await page.goto(`${koBaseUrl}/tools/work-calculator`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-testid='business-day-results'] .work-primary-value");
  const businessDays = await page.$eval("[data-testid='business-day-results'] .work-primary-value", (element) => element.textContent);
  if (!businessDays?.includes("일")) throw new Error("Business-day result is missing.");
  await page.$eval("[data-testid='work-mode'] [data-ui-component='segmented-control']", (root) => root.querySelectorAll("button")[1]?.click());
  await page.waitForSelector("[data-testid='leave-result']");
  const leaveDays = await page.$eval("[data-testid='leave-result'] strong", (element) => element.textContent);
  if (!leaveDays?.includes("일")) throw new Error("Annual-leave mode result is missing after the mode change.");

  await page.goto(`${koBaseUrl}/tools/timezone-calculator`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.querySelectorAll("[data-testid='timezone-map-pin']").length === 44);
  await page.waitForFunction(() => document.querySelectorAll("[data-testid='timezone-world-clocks'] article").length === 4);
  const timezoneMetaFont = await page.$eval("[data-testid='timezone-world-clocks'] article > small", (element) => Number.parseFloat(getComputedStyle(element).fontSize));
  if (timezoneMetaFont < 13) throw new Error(`Timezone comparison copy is too small: ${timezoneMetaFont}px`);
  await page.$eval('[data-testid="timezone-map-pin"][aria-label^="두바이"]', (element) => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await page.waitForFunction(() => document.querySelectorAll("[data-testid='timezone-world-clocks'] article").length === 5);
  await page.type("[data-testid='timezone-city-search'] input", "시드니");
  await page.waitForSelector("[data-testid='timezone-search-results'] button");
  await page.click("[data-testid='timezone-search-results'] button");
  await page.waitForFunction(() => document.querySelectorAll("[data-testid='timezone-world-clocks'] article").length === 6);
  await page.click('[data-testid="timezone-map-controls"] button[aria-label="지도 확대"]');
  await page.waitForFunction(() => document.querySelector("[data-testid='timezone-map-controls'] output")?.textContent === "150%");

  await page.goto(`${koBaseUrl}/tools/payroll-calculator`, { waitUntil: "networkidle0" });
  await page.waitForSelector("[data-testid='payroll-result'] strong");
  await page.$eval("[data-testid='payroll-mode'] [data-ui-component='segmented-control']", (root) => root.querySelectorAll("button")[1]?.click());
  await page.waitForSelector("[data-testid='payroll-breakdown']");
  const standard = await page.$eval("[data-tool-page='payroll-calculator']", (element) => element.textContent || "");
  if (!standard.includes("2026-07-01") || !standard.includes("4.75")) throw new Error(`Payroll standard is incomplete: ${standard}`);

  await page.goto(`${koBaseUrl}/tools/security-tools`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.querySelector("[data-testid='password-output'] input")?.value.length === 20);
  await page.click("[data-tool-page='security-tools'] [data-ui-component='primary-button']");
  await page.waitForSelector("[data-testid='password-strength']");
  const passwordStrengthCopy = await page.$eval("[data-tool-page='security-tools']", (element) => element.textContent || "");
  if (!passwordStrengthCopy.includes("예상 해독 시간") || !passwordStrengthCopy.includes("초당 100억 회") || passwordStrengthCopy.includes("오프라인 고속 공격") || passwordStrengthCopy.includes("centuries")) {
    throw new Error(`Password strength explanation is unclear: ${passwordStrengthCopy}`);
  }

  await page.goto(`${koBaseUrl}/tools/qr-studio`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => { const canvas = document.querySelector("[data-testid=qr-preview] canvas"); return canvas instanceof HTMLCanvasElement && canvas.width >= 600; });
  const qrFixture = await page.$eval("[data-testid=qr-preview] canvas", (canvas) => canvas.toDataURL("image/png"));
  await page.click("[data-testid=qr-mode] button:nth-child(3)");
  await page.waitForSelector('[data-testid="qr-camera-stage"] video[playsinline]');
  const cameraCopy = await page.$eval("[data-testid=qr-scan-layout]", (element) => element.textContent);
  if (!cameraCopy?.includes("카메라로 스캔")) throw new Error("Live QR camera scanner is missing.");
  await page.setViewport({ width: 390, height: 844 });
  await page.evaluate(async (dataUrl) => {
    const blob = await (await fetch(dataUrl)).blob();
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "qr-fixture.png", { type: "image/png" }));
    const input = document.querySelector('[data-testid=qr-photo-picker] input[type="file"]');
    Object.defineProperty(input, "files", { configurable: true, value: transfer.files });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, qrFixture);
  await page.waitForFunction(() => document.querySelector("[data-testid=qr-scan-result]")?.textContent?.includes("worklazy.net"));
  const mobileQrScanLayout = await page.evaluate(() => ({
    resultTop: document.querySelector("[data-testid=qr-scan-result-slot]").getBoundingClientRect().top,
    scannerBottom: document.querySelector('[data-testid="qr-camera-scan-card"]').getBoundingClientRect().bottom,
    photoPickerInsideScanner: Boolean(document.querySelector("[data-testid=qr-photo-picker]")),
  }));
  if (!mobileQrScanLayout.photoPickerInsideScanner || mobileQrScanLayout.resultTop < mobileQrScanLayout.scannerBottom) {
    throw new Error(`Mobile QR photo picker and result layout is incomplete: ${JSON.stringify(mobileQrScanLayout)}`);
  }
  await page.setViewport({ width: 1440, height: 1000 });

  await page.goto(`${koBaseUrl}/tools/data-converter`, { waitUntil: "networkidle0" });
  await assertPairedEditors(page, "data-converter");
  await page.type("[data-testid='data-converter-input']", "name,count\nalpha,2\nbeta,3");
  await clickButton(page, "표 데이터 변환");
  await page.waitForFunction(() => document.querySelector("[data-testid='data-converter-output']")?.value.includes('"alpha"'));

  await page.goto(`${koBaseUrl}/tools/image-privacy`, { waitUntil: "networkidle0" });
  const privacyCompatibility = await page.$eval("[data-tool-page='image-privacy'] [data-slot='notice']", (element) => element.textContent);
  if (!privacyCompatibility.includes("HEIC") || !privacyCompatibility.includes("iOS 16.3")) throw new Error("Image privacy mobile compatibility notice is incomplete.");
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas"); canvas.width = 48; canvas.height = 32;
    const context = canvas.getContext("2d"); context.fillStyle = "#159bd7"; context.fillRect(0, 0, 48, 32);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    const transfer = new DataTransfer(); transfer.items.add(new File([blob], "privacy.png", { type: "image/png" }));
    const input = document.querySelector('[data-tool-page="image-privacy"] input[type="file"]'); Object.defineProperty(input, "files", { configurable: true, value: transfer.files }); input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForFunction(() => !document.querySelector("[data-tool-page='image-privacy'] [data-ui-component='primary-button']")?.disabled);
  await page.click("[data-tool-page='image-privacy'] [data-ui-component='primary-button']");
  await page.waitForSelector("[data-testid='image-privacy-result']");

  await leaveSyntheticWork(page, `${koBaseUrl}/tools/image-studio`, "image privacy");
  await page.waitForFunction(() => document.querySelectorAll(".studio-tabs button").length === 5);
  const canvas = await page.waitForSelector('[data-testid="library-image-editor"] .upper-canvas, .fabric-stage .upper-canvas', { visible: true });
  const libraryEditor = await canvas.evaluate((element) => Boolean(element.closest('[data-testid="library-image-editor"]')));
  let undo;
  if (libraryEditor) {
    await page.click('.asp-tool-rail button[title="그리기"]');
    undo = '[data-testid="library-image-editor"] button:is([aria-label="실행 취소"], [title="실행 취소"])';
  } else {
    await page.click('[data-testid="image-editor-panel-draw"]');
    await page.click('[data-testid="image-editor-draw-pencil"]');
    undo = '[data-testid="image-editor-undo"]';
  }
  await canvas.scrollIntoView();
  const bounds = await canvas.boundingBox();
  await page.mouse.move(bounds.x + 80, bounds.y + 80); await page.mouse.down(); await page.mouse.move(bounds.x + 220, bounds.y + 150, { steps: 8 }); await page.mouse.up();
  await page.waitForSelector(`${undo}:not(:disabled)`);

  const videoNavLink = await page.$('a[href^="/ko/tools/video-studio"]');
  if (VIDEO_STUDIO_PUBLIC && !videoNavLink) throw new Error("Published video editor is missing from navigation.");
  if (!VIDEO_STUDIO_PUBLIC && videoNavLink) throw new Error("Unpublished video editor remains in navigation.");
  await leaveSyntheticWork(page, `${koBaseUrl}/tools/video-studio/`, "image drawing");
  if (VIDEO_STUDIO_PUBLIC) await page.waitForSelector(".video-studio-page input[type=file]");
  else await page.waitForSelector('.tool-page[role="status"]');
  const videoRouteState = await page.evaluate(() => ({
    editor: Boolean(document.querySelector(".video-studio-page")),
    ads: Boolean(document.querySelector("script[data-worklazy-adsense]")),
    isolation: Boolean(document.querySelector('meta[name="worklazy-video-isolation"]')),
    unavailable: document.querySelector("[role='status'] h1")?.textContent?.includes("현재 제공하지 않는 도구") || false,
  }));
  if (VIDEO_STUDIO_PUBLIC) {
    if (!videoRouteState.editor || !videoRouteState.ads || videoRouteState.isolation || videoRouteState.unavailable) {
      throw new Error(`Published video route is not a standard ad-ready page: ${JSON.stringify(videoRouteState)}`);
    }
  } else if (videoRouteState.editor || videoRouteState.ads || !videoRouteState.unavailable) {
    throw new Error(`Unpublished video route is still available: ${JSON.stringify(videoRouteState)}`);
  }
  await page.goto(`${koBaseUrl}/tools/pdf-editor/`, { waitUntil: "networkidle0" });
  if (!(await page.$("script[data-worklazy-adsense]"))) throw new Error("AdSense did not load on the ready PDF page.");
  await page.goto(`${koBaseUrl}/tools/pdf-editor/convert`, { waitUntil: "networkidle0" });
  await page.waitForSelector('input[placeholder*="1-5, 8"]');
  assert.equal(new URL(page.url()).pathname.replace(/\/$/, ""), "/ko/tools/pdf-converter/pdf-to-document");

  const social = await page.evaluate(() => ({ card: document.querySelector('meta[name="twitter:card"]')?.content, image: document.querySelector('meta[property="og:image"]')?.content }));
  if (social.card !== "summary_large_image" || !social.image?.endsWith("/social/tools/pdf-to-document-ko.png")) throw new Error(`Tool-specific social metadata is incomplete: ${JSON.stringify(social)}`);

  const englishRoutes = ["/en/", "/en/tools/", "/en/tools/excel-merger", "/en/tools/excel-compare", "/en/tools/excel-cleaner", "/en/tools/document-generator", "/en/tools/document-compare", "/en/tools/pdf-compare", "/en/tools/office-editor", "/en/tools/pdf-editor", "/en/tools/pdf-editor/convert", "/en/tools/audio-studio", "/en/tools/image-studio", "/en/tools/text-tools?tab=merge", "/en/tools/text-tools", "/en/tools/text-formatter", "/en/tools/work-calculator", "/en/tools/timezone-calculator", "/en/tools/payroll-calculator", "/en/tools/image-privacy", "/en/tools/security-tools", "/en/tools/qr-studio", "/en/tools/data-converter", "/en/privacy", "/en/terms"];
  for (const route of englishRoutes) {
    await page.goto(`${baseUrl}${route}`, { waitUntil: "networkidle0" });
    const localized = await page.evaluate(() => ({
      lang: document.documentElement.lang,
      korean: document.body.innerText.match(/[가-힣]+/g) || [],
      koAlternate: document.querySelector('link[hreflang="ko"]')?.getAttribute("href"),
      enAlternate: document.querySelector('link[hreflang="en"]')?.getAttribute("href"),
    }));
    if (localized.lang !== "en" || localized.korean.length || !localized.koAlternate || !localized.enAlternate) throw new Error(`English localization is incomplete at ${route}: ${JSON.stringify(localized)}`);
  }
  await page.goto(`${baseUrl}/en/tools/`, { waitUntil: "networkidle0" });
  const englishToolCount = await page.$$eval(".all-tools-grid .ui-tool-card", (cards) => cards.length);
  verifyPaths(await page.$$eval(".all-tools-grid .ui-tool-card", (cards) => cards.map((card) => card.getAttribute("href"))), "en");
  if (englishToolCount !== expectedPaths("en").length) throw new Error(`English tool catalog mismatch: ${englishToolCount}`);
  await page.goto(`${baseUrl}/en/tools/hwp-editor`, { waitUntil: "networkidle0" });
  await page.waitForSelector('[data-tool-page="hwp-editor"] iframe');
  if (new URL(page.url()).pathname.replace(/\/$/, "") !== "/en/tools/hwp-editor") throw new Error(`English HWP editor did not open: ${page.url()}`);

  if (errors.length) throw new Error(`Browser errors:\n${errors.join("\n")}`);
  console.log(`Utility tool smoke tests passed: Korean and English routes, hreflang, categorized tools, paired editors, world map, utility tools, video publication and PDF page range. External HTTP(S) requests intercepted before the network: ${interceptedExternalRequests.length}.`);
} catch (error) {
  console.error(`Utility smoke failed at ${page?.url() || "unknown URL"}.`);
  throw error;
} finally { await browser.close(); }

async function leaveSyntheticWork(page, destination, label) {
  let sawUnsavedWorkPrompt = false;
  const acceptSyntheticWorkExit = (dialog) => {
    if (dialog.type() === "beforeunload") {
      sawUnsavedWorkPrompt = true;
      void dialog.accept();
    } else {
      void dialog.dismiss();
    }
  };
  page.on("dialog", acceptSyntheticWorkExit);
  try {
    await page.goto(destination, { waitUntil: "networkidle0" });
  } finally {
    page.off("dialog", acceptSyntheticWorkExit);
  }
  assert.ok(sawUnsavedWorkPrompt, `Unsaved ${label} work did not require leave confirmation.`);
}

async function clickButton(page, text) { const clicked = await page.evaluate((label) => { const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes(label)); if (!button) return false; button.click(); return true; }, text); if (!clicked) throw new Error(`Button not found: ${text}`); }

async function assertPairedEditors(page, route) {
  const selector = route === "text-tools"
    ? "[data-testid='text-tools-editors']"
    : route === "text-formatter"
      ? "[data-testid='formatter-editors']"
      : "[data-testid='data-converter-editors']";
  const sizes = await page.$eval(selector, (grid) => ({
    cards: Array.from(grid.querySelectorAll(":scope > [data-ui-component='section-card'], :scope > .ui-section-card"), (element) => element.getBoundingClientRect().height),
    textareas: Array.from(grid.querySelectorAll("textarea"), (element) => element.getBoundingClientRect().height),
  }));
  if (sizes.cards.length !== 2 || sizes.textareas.length !== 2 || Math.abs(sizes.cards[0] - sizes.cards[1]) > 1 || Math.abs(sizes.textareas[0] - sizes.textareas[1]) > 1) {
    throw new Error(`${route} paired editor heights differ: ${JSON.stringify(sizes)}`);
  }
}
