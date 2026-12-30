import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");
const componentFiles = fs.readdirSync(path.join(repositoryRoot, "src/features"), { recursive: true })
  .filter((entry): entry is string => typeof entry === "string" && entry.endsWith(".tsx"))
  .map((entry) => entry.split(path.sep).join("/"));
const toolAccents = ["green", "blue", "violet", "orange", "pink", "sky", "coral"] as const;

test("ToolGuide keeps its public structure and localized eyebrow through shadcn cards", () => {
  const source = read("src/components/ToolGuide.tsx");
  const consumers = componentFiles.filter((entry) => read(path.join("src/features", entry)).match(/<ToolGuide(?:Wrapper)?(?=[\s/>])/));
  const expectedConsumers = [
    "audio-studio/AudioStudioPage.tsx",
    "data-converter/DataConverterPage.tsx",
    "document-compare/DocumentComparePage.tsx",
    "document-compressor/DocumentCompressorPage.tsx",
    "document-generator/DocumentGeneratorPage.tsx",
    "document-markdown/DocumentMarkdownPage.tsx",
    "document-redactor/DocumentRedactorFallback.tsx",
    "document-redactor/DocumentRedactorPage.tsx",
    "excel-cleaner/ExcelCleanerPage.tsx",
    "excel-compare/ExcelComparePage.tsx",
    "excel-lookup/ExcelLookupPage.tsx",
    "excel-merger/ExcelMergerPage.tsx",
    "folder-compare/FolderComparePage.tsx",
    "hwp-editor/HwpEditorPage.tsx",
    "image-compare/ImageComparePage.tsx",
    "image-privacy/ImagePrivacyPage.tsx",
    "image-studio/ImageStudioPage.tsx",
    "market-calendar/MarketCalendarPage.tsx",
    "office-editor/OfficeEditorAppPage.tsx",
    "office-editor/OfficeEditorPage.tsx",
    "payroll-calculator/PayrollCalculatorPage.tsx",
    "pdf-compare/PdfComparePage.tsx",
    "pdf-converter/PdfConverterPage.tsx",
    "pdf-editor/PdfEditorPage.tsx",
    "photo-editor/PhotoEditorLandingPage.tsx",
    "pre-send-check/PreSendCheckPage.tsx",
    "product-banner/ProductBannerPage.tsx",
    "qr-studio/QrStudioPage.tsx",
    "security-tools/SecurityToolsPage.tsx",
    "table-extractor/TableExtractorPage.tsx",
    "tenure-calculator/TenureCalculatorPage.tsx",
    "text-compare/TextComparePage.tsx",
    "text-formatter/TextFormatterPage.tsx",
    "text-tools/TextToolsPage.tsx",
    "timezone-calculator/TimezoneCalculatorPage.tsx",
    "video-studio/VideoStudioPage.tsx",
    "word-compare/WordCompareResultPage.tsx",
    "work-calculator/WorkCalculatorPage.tsx",
  ];

  // WU-D adds office-editor/OfficeEditorAppPage.tsx at integration time.
  assert.equal(consumers.length, expectedConsumers.length);
  assert.deepEqual(consumers.toSorted(), expectedConsumers);
  assert.match(source, /<Card as="section"[\s\S]*?aria-labelledby="tool-guide-title"/);
  assert.match(source, /data-ui-component="tool-guide"[\s\S]*?className="ui-tool-guide-heading"[\s\S]*?t\("guide\.eyebrow"\)[\s\S]*?<h2 id="tool-guide-title"/);
  assert.match(source, /className="ui-tool-guide-grid"[\s\S]*?<Card as="article"[\s\S]*?block\.paragraphs[\s\S]*?block\.items/);
  assert.match(source, /className="ui-tool-faq"[\s\S]*?t\("guide\.faq"\)[\s\S]*?<details open[\s\S]*?<summary[\s\S]*?<p>/);
});

test("OperationProgress keeps W-D stage rows, active spinner, percentages, and progress semantics", () => {
  const source = read("src/components/OperationProgress.tsx");
  const progressSource = read("src/components/ui/progress.tsx");
  const consumers = componentFiles.filter((entry) => read(path.join("src/features", entry)).includes("<OperationProgress"));

  assert.equal(consumers.length, 21);
  assert.match(source, /entry\.id === activeLogId \|\| Boolean\(entry\.stageKey && entry\.stageKey === activeStageKey\)/);
  assert.match(source, /isCurrent && status === "running" \? LoaderCircle : Circle/);
  assert.match(source, /className=\{isCurrent && status === "running" \? "animate-spin" : ""\}/);
  assert.match(source, /className="ui-operation-log-progress">\{entry\.progress\}%<\/b>/);
  assert.match(source, /<ol[\s\S]*?className="ui-operation-log"[\s\S]*?aria-live="polite"[\s\S]*?key=\{entry\.id\}/);
  assert.match(source, /className="ui-operation-log"[\s\S]*?aria-label=[\s\S]*?tabIndex=\{0\}/);
  assert.match(source, /<Progress[\s\S]*?className="ui-operation-progress-track[\s\S]*?value=\{progress\}[\s\S]*?aria-label=\{message\}/);
  // Product behavior instead of library internals: the self-implemented
  // progressbar exposes the same value contract without Base UI.
  assert.match(progressSource, /role="progressbar"/);
  assert.match(progressSource, /"aria-valuenow": normalized/);
  assert.match(progressSource, /Math\.min\(max, Math\.max\(min, value\)\)/);
  assert.match(progressSource, /normalized === null \? \{\} : \{ "aria-valuenow": normalized \}/);
  assert.ok(!progressSource.includes("@base-ui/react"), "progress must not depend on Base UI");
  // The approved single-primary shell keeps complete seven-accent maps while
  // reserving red for the error state instead of an individual accent.
  assert.match(source, /progressIndicatorClasses/);
  assert.match(source, /progressStateClasses/);
  assert.match(source, /ui-accent-\$\{accent\}/);
  assert.match(source, /accent: ToolAccent/);
  const indicatorBlock = source.match(/const progressIndicatorClasses = \{([\s\S]*?)\n\} satisfies/)?.[1];
  const stateBlock = source.match(/const progressStateClasses = \{([\s\S]*?)\n\} satisfies/)?.[1];
  assert.ok(indicatorBlock, "progressIndicatorClasses declaration is missing");
  assert.ok(stateBlock, "progressStateClasses declaration is missing");
  for (const accent of toolAccents) {
    assert.ok(indicatorBlock.includes(`\n  ${accent}: "bg-primary",`), `${accent} indicator must use the primary color`);
    assert.ok(stateBlock.includes(`\n  ${accent}: "bg-[var(--brand-soft)] text-[var(--brand-on-bg)]",`), `${accent} state must use the shared brand colors`);
  }
  assert.match(source, /status === "error" \? "bg-red-50 text-red-700 dark:bg-red-950\/70 dark:text-red-300" : progressStateClasses\[accent\]/);
  assert.match(source, /status === "error" \? "bg-red-700" : progressIndicatorClasses\[accent\]/);
  assert.match(source, /ui-status-\$\{status\}/);
});

test("ToolCard keeps a link root, per-tool accent, contextual heading, and capped tags", () => {
  const source = read("src/components/ToolCard.tsx");
  const accentStyles = read("src/components/toolAccentStyles.ts");
  const registry = read("src/app/toolRegistry.ts");

  // The card retains its seven-accent root while its icon uses a tool-id tone.
  assert.match(source, /<Card[\s\S]*?as=\{Link\}[\s\S]*?data-ui-component="tool-card"[\s\S]*?className=\{cn\(`group ui-tool-card ui-accent-\$\{tool\.accent\}/);
  assert.match(source, /to=\{tool\.path\}/);
  assert.match(source, /trackToolOpen\(tool\.id, featured \? "home_card" : "tools_card", language\)/);
  assert.match(source, /getToolIconTone\(tool\.id\)/);
  assert.match(source, /data-icon-tone=\{getToolIconTone\(tool\.id\)\}/);
  // Card titles use a contextual heading; visible tags cap at 3 with icons while the registry
  // keeps the full highlight list; the arrow lives in the top row.
  assert.match(source, /<Heading>\{tool\.title\}<\/Heading>/);
  assert.match(source, /headingLevel = 2/);
  assert.match(source, /headingLevel === 3 \? "h3" : "h2"/);
  assert.match(source, /tool\.highlights\.slice\(0, 3\)\.map\(\(item\) => \{/);
  assert.match(source, /<span className="ui-card-arrow"><ArrowRight size=\{18\} \/><\/span>/);
  // Registry/key completeness only; rendered color is covered by UI checks.
  for (const accent of toolAccents) {
    assert.match(registry, new RegExp(`accent: "${accent}"`));
    assert.match(accentStyles, new RegExp(`\\n  ${accent}:`));
  }
});

test("LanguageSwitcher keeps its public prop and KO/EN native select accessibility", () => {
  const source = read("src/components/LanguageSwitcher.tsx");
  const toggleGroupSource = read("src/components/ui/toggle-group.tsx");
  const toggleSource = read("src/components/ui/toggle.tsx");

  assert.match(source, /export function LanguageSwitcher\(\{ compact = false \}: \{ compact\?: boolean \}\)/);
  assert.match(source, /<select[\s\S]*?data-ui-component="language-switcher"[\s\S]*?aria-label=\{t\("language\.switchLabel"\)\}[\s\S]*?value=\{language\}/);
  assert.match(source, /const LANGUAGE_OPTIONS = \["ko", "en"\] as const/);
  // Product behavior instead of library internals.
  assert.match(toggleGroupSource, /role: "group"/);
  assert.match(toggleSource, /"aria-pressed": pressed/);
  assert.ok(!toggleGroupSource.includes("@base-ui/react") && !toggleSource.includes("@base-ui/react"), "toggle primitives must not depend on Base UI");
});
