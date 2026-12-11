import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// 2026-12-11 regression: SheetTrigger/SheetClose cloned the render element
// without its children prop, so the mobile menu button and the Excel compare
// "전체 값" button rendered as empty controls. Node cannot import .tsx
// directly, so bundle the real component with esbuild into a temporary file
// and render it with react-dom/server.
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function loadSheetModule() {
  // Keep the bundle under node_modules so its bare "react" imports resolve
  // to the same copy the test renders with (a second React copy would break
  // hooks in the component).
  const cacheRoot = path.join(repositoryRoot, "node_modules/.cache");
  await fs.mkdir(cacheRoot, { recursive: true });
  const temporaryDirectory = await fs.mkdtemp(path.join(cacheRoot, "worklazy-sheet-trigger-"));
  const outfile = path.join(temporaryDirectory, "sheet.mjs");
  try {
    await build({
      entryPoints: [path.join(repositoryRoot, "src/components/ui/sheet.tsx")],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      jsx: "automatic",
      alias: { "@": path.join(repositoryRoot, "src") },
      external: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "lucide-react",
        "class-variance-authority",
        "clsx",
        "tailwind-merge",
      ],
      logLevel: "silent",
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

const { Sheet, SheetTrigger, SheetClose } = await loadSheetModule();
const sheet = (child: React.ReactNode) => React.createElement(Sheet, null, child);
const markup = (element: React.ReactElement) => renderToStaticMarkup(element as React.ReactElement<never>);

test("SheetTrigger keeps children passed as props when render is used", () => {
  const html = markup(sheet(React.createElement(SheetTrigger, {
    id: "mobile-navigation-trigger",
    "aria-label": "메뉴 열기",
    render: React.createElement("button", { className: "icon-button", type: "button" }),
  }, React.createElement("svg", { "data-icon": "menu" }))));

  assert.match(html, /<button[^>]*\bid="mobile-navigation-trigger"[^>]*>/);
  assert.match(html, /<button[^>]*\btype="button"/);
  assert.match(html, /aria-label="메뉴 열기"/);
  assert.match(html, /<svg data-icon="menu"><\/svg>/, "the trigger icon must stay inside the rendered button");
});

test("SheetTrigger keeps text children passed as props when render is used", () => {
  const html = markup(sheet(React.createElement(SheetTrigger, {
    render: React.createElement("button", { "data-testid": "excel-full-value-trigger", type: "button" }),
  }, "전체 값")));

  assert.match(html, />\s*전체 값\s*</, "the trigger label must render inside the cloned button");
});

test("SheetTrigger keeps the render element's own children when no children prop is given", () => {
  const html = markup(sheet(React.createElement(SheetTrigger, {
    render: React.createElement("button", { type: "button" }, "Open sheet"),
  })));

  assert.match(html, />Open sheet</);
});

test("SheetTrigger prefers children passed as props over the render element's children", () => {
  const html = markup(sheet(React.createElement(SheetTrigger, {
    render: React.createElement("button", { type: "button" }, "element text"),
  }, "prop text")));

  assert.match(html, />prop text</);
  assert.doesNotMatch(html, /element text/);
});

test("SheetClose keeps children passed as props when render is used", () => {
  const html = markup(sheet(React.createElement(SheetClose, {
    render: React.createElement("button", { "aria-label": "닫기", type: "button" }),
  }, React.createElement("svg", { "data-icon": "close" }))));

  assert.match(html, /data-slot="sheet-close"/);
  assert.match(html, /<svg data-icon="close"><\/svg>/, "the close icon must stay inside the rendered button");
});
