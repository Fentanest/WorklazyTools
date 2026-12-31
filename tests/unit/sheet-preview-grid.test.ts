import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

import { columnIndexToLetter } from "../../src/components/spreadsheet/types.ts";

const require = createRequire(import.meta.url);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://example.test/",
  pretendToBeVisual: true,
});
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const injectedGlobals: Record<string, unknown> = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  Event: dom.window.Event,
  KeyboardEvent: dom.window.KeyboardEvent,
  DOMParser: dom.window.DOMParser,
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [key, value] of Object.entries(injectedGlobals)) {
  savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const React = require("react") as typeof import("react");
const { createRoot } = require("react-dom/client") as typeof import("react-dom/client");
const act = React.act;

const bundleResult = await build({
  entryPoints: [path.join(repositoryRoot, "src/components/spreadsheet/SheetPreviewGrid.tsx")],
  bundle: true,
  write: false,
  format: "cjs",
  platform: "node",
  target: "node20",
  jsx: "automatic",
  external: ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "react-i18next"],
});
const moduleShim: { exports: Record<string, unknown> } = { exports: {} };
new Function("require", "module", "exports", bundleResult.outputFiles[0].text)(require, moduleShim, moduleShim.exports);
const SheetPreviewGrid = moduleShim.exports.SheetPreviewGrid as (props: Record<string, unknown>) => unknown;
const DEFAULT_LABELS = moduleShim.exports.DEFAULT_SHEET_PREVIEW_GRID_LABELS as Record<string, string>;

after(() => {
  dom.window.close();
  for (const [key, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

function columns(count: number): Array<{ index: number; letter: string; label: string; width: number }> {
  return Array.from({ length: count }, (_, index) => ({
    index,
    letter: columnIndexToLetter(index),
    label: `Column ${index + 1}`,
    width: 120,
  }));
}

async function mount(props: Record<string, unknown>) {
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(SheetPreviewGrid, props));
  });
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function pressKey(target: Element, key: string, options: Record<string, unknown> = {}) {
  await act(async () => {
    target.dispatchEvent(new dom.window.KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...options,
    }));
  });
}

test("50,000 rows by 30 columns mount a bounded read-only window with accessible grid metadata", async () => {
  const view = await mount({
    columns: columns(30),
    rowCount: 50_000,
    getCellValue: (row: number, col: number) => `${row}:${col}`,
    ariaLabel: "Preview grid",
    dataTestId: "sheet-grid",
  });
  try {
    const grid = view.container.querySelector('[role="grid"]') as HTMLElement;
    assert.ok(grid);
    assert.equal(grid.getAttribute("aria-rowcount"), "50001");
    assert.equal(grid.getAttribute("aria-colcount"), "31");
    assert.equal(grid.getAttribute("aria-label"), "Preview grid");
    assert.ok(view.container.querySelector('[data-testid="sheet-grid"]'));

    const cells = view.container.querySelectorAll('[role="gridcell"]');
    assert.ok(cells.length > 0);
    assert.ok(cells.length < 1000, `expected fewer than 1000 mounted gridcells, got ${cells.length}`);
    assert.equal(view.container.querySelectorAll('[contenteditable], [contenteditable="true"]').length, 0);
    assert.equal(view.container.querySelectorAll('[role="gridcell"] input, [role="gridcell"] textarea, [role="gridcell"] select').length, 0);

    const firstCell = cells[0] as HTMLElement;
    assert.equal(firstCell.getAttribute("aria-rowindex"), "2");
    assert.equal(firstCell.getAttribute("aria-colindex"), "2");
    const tabbableCells = view.container.querySelectorAll('[role="gridcell"][tabindex="0"]');
    assert.equal(tabbableCells.length, 1);
    const negativeCells = view.container.querySelectorAll('[role="gridcell"][tabindex="-1"]');
    assert.equal(negativeCells.length, cells.length - 1);

    const outer = view.container.firstElementChild as HTMLElement;
    assert.ok(outer.className.includes("overflow-hidden"));
    assert.ok(grid.className.includes("overflow-auto"));
    const legend = view.container.textContent ?? "";
    assert.ok(legend.includes(DEFAULT_LABELS.legendFilled));
  } finally {
    await view.unmount();
  }
});

test("keyboard navigation moves one roving tab stop across rows and columns", async () => {
  const rows = Array.from({ length: 30 }, (_, row) => Array.from({ length: 3 }, (_, col) => `${row},${col}`));
  const view = await mount({
    columns: columns(3),
    rows,
    height: 420,
    rowHeight: 32,
    ariaLabel: "Keyboard grid",
  });
  try {
    const activeCell = () => view.container.querySelector('[role="gridcell"][tabindex="0"]') as HTMLElement;
    const activeLabel = () => activeCell().getAttribute("aria-label") ?? "";
    assert.ok(activeLabel().startsWith("A1"));
    assert.equal(activeCell().getAttribute("aria-colindex"), "2");
    await pressKey(activeCell(), "ArrowRight");
    assert.ok(activeLabel().startsWith("B1"));
    assert.equal(activeCell().getAttribute("aria-colindex"), "3");
    await pressKey(activeCell(), "ArrowDown");
    assert.ok(activeLabel().startsWith("B2"));
    assert.equal(activeCell().getAttribute("aria-rowindex"), "3");
    await pressKey(activeCell(), "End");
    assert.ok(activeLabel().startsWith("C2"));
    await pressKey(activeCell(), "Home");
    assert.ok(activeLabel().startsWith("A2"));
    await pressKey(activeCell(), "PageDown");
    assert.ok(activeLabel().startsWith("A11"));
    await pressKey(activeCell(), "PageUp");
    assert.ok(activeLabel().startsWith("A2"));
    await pressKey(activeCell(), "End", { ctrlKey: true });
    assert.ok(activeLabel().startsWith("C30"));
    await pressKey(activeCell(), "Home", { ctrlKey: true });
    assert.ok(activeLabel().startsWith("A1"));
    assert.equal(view.container.querySelectorAll('[role="gridcell"][tabindex="0"]').length, 1);
  } finally {
    await view.unmount();
  }
});

test("status bar and cell labels expose previous value, merge origin and note without default inline diff", async () => {
  const meta = (row: number, col: number) => (
    row === 0 && col === 0
      ? { status: "warning", previousValue: "old", note: "changed", mergedFrom: { row: 0, col: 1 } }
      : undefined
  );
  const view = await mount({
    columns: columns(2),
    rows: [["new", "wide"]],
    getCellMeta: meta,
  });
  try {
    const statusBar = view.container.querySelector('[aria-live="polite"]') as HTMLElement;
    assert.ok(statusBar);
    assert.ok(statusBar.textContent?.includes("A1"));
    assert.ok(statusBar.textContent?.includes("Previous: old → Current: new"));
    assert.ok(statusBar.textContent?.includes("changed"));
    assert.ok(statusBar.textContent?.includes("B1"));

    const firstCell = view.container.querySelector('[role="gridcell"]') as HTMLElement;
    assert.ok(firstCell.getAttribute("aria-label")?.includes("Previous: old → Current: new"));
    assert.ok(firstCell.getAttribute("aria-label")?.includes("changed"));
    assert.ok(firstCell.textContent?.includes("new"));
    assert.equal(firstCell.textContent?.includes("old"), false);
    assert.equal(view.container.querySelector("[data-inline-diff]"), null);

    const secondCell = view.container.querySelectorAll('[role="gridcell"]')[1] as HTMLElement;
    await act(async () => {
      secondCell.focus();
    });
    assert.ok(statusBar.textContent?.includes("B1"));
    assert.ok(statusBar.textContent?.includes("wide"));
    assert.equal(statusBar.textContent?.includes("Previous:"), false);
  } finally {
    await view.unmount();
  }

  const diffView = await mount({
    columns: columns(2),
    rows: [["new", "wide"]],
    getCellMeta: meta,
    showInlineDiff: true,
  });
  try {
    const inline = diffView.container.querySelector("[data-inline-diff]");
    assert.ok(inline);
    assert.ok(inline.textContent?.includes("old → new"));
  } finally {
    await diffView.unmount();
  }
});

test("header actions, column header clicks and paste area callbacks are wired", async () => {
  const clicked: number[] = [];
  const pasted: Array<Record<string, unknown>> = [];
  const view = await mount({
    columns: columns(2),
    rows: [["a", "b"], ["c", "d"]],
    onColumnHeaderClick: (index: number) => clicked.push(index),
    renderColumnHeaderAction: (column: { label: string }) => React.createElement(
      "button",
      { type: "button", "data-column-action": column.label },
      `Edit ${column.label}`,
    ),
    showPasteArea: true,
    onPasteTable: (parsed: Record<string, unknown>) => pasted.push(parsed),
  });
  try {
    const actionWrappers = view.container.querySelectorAll(".min-h-\\[40px\\]");
    assert.ok(actionWrappers.length > 0);
    const actionButtons = view.container.querySelectorAll("[data-column-action]");
    assert.equal(actionButtons.length, 2);
    assert.equal(actionButtons[0].getAttribute("tabindex"), null);
    await act(async () => {
      (actionButtons[0] as HTMLElement).focus();
    });
    assert.equal(dom.window.document.activeElement, actionButtons[0]);

    const headerButtons = Array.from(view.container.querySelectorAll('[role="columnheader"] button'))
      .filter((button) => (button.textContent ?? "").startsWith("Column")) as HTMLElement[];
    assert.equal(headerButtons.length, 2);
    await act(async () => {
      headerButtons[0].click();
    });
    assert.deepEqual(clicked, [0]);

    const textarea = view.container.querySelector("textarea") as HTMLTextAreaElement;
    assert.ok(textarea);
    const pasteEvent = new dom.window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: {
        getData: (type: string) => (type === "text/html"
          ? "<table><tr><td>one</td><td>two</td></tr></table>"
          : "one\ttwo"),
      },
    });
    await act(async () => {
      textarea.dispatchEvent(pasteEvent);
    });
    assert.equal(pasted.length, 1);
    assert.equal(pasted[0].source, "html-table");
    assert.deepEqual(pasted[0].rows, [["one", "two"]]);

    const valueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")?.set;
    assert.ok(valueSetter);
    await act(async () => {
      valueSetter.call(textarea, "x\ty\n1\t2");
      textarea.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    const applyButton = Array.from(view.container.querySelectorAll("button"))
      .find((button) => button.textContent === DEFAULT_LABELS.pasteApply) as HTMLElement;
    assert.ok(applyButton);
    await act(async () => {
      applyButton.click();
    });
    assert.equal(pasted.length, 2);
    assert.equal(pasted[1].source, "tsv");
    assert.deepEqual(pasted[1].rows, [["x", "y"], ["1", "2"]]);
  } finally {
    await view.unmount();
  }
});

test("header badges and highlight backgrounds render and text never uses the surface-colored muted token", async () => {
  const view = await mount({
    columns: [
      { index: 0, letter: "A", label: "Key", badgeText: "KEY", highlight: "key", width: 120 },
      { index: 1, letter: "B", label: "Value", badgeText: "VAL", highlight: "value", width: 120 },
      { index: 2, letter: "C", label: "Added", badgeText: "NEW", highlight: "added", width: 120 },
      { index: 3, letter: "D", label: "Plain", highlight: "none", width: 120 },
    ],
    rows: [["1", "2", "3", "4"]],
  });
  try {
    const headers = Array.from(view.container.querySelectorAll('[role="columnheader"]')).slice(1) as HTMLElement[];
    assert.equal(headers.length, 4);
    assert.ok(headers[0].textContent?.includes("KEY"));
    assert.ok(headers[1].textContent?.includes("VAL"));
    assert.ok(headers[2].textContent?.includes("NEW"));
    assert.equal(headers[3].querySelector("[data-column-badge]"), null);
    assert.equal(view.container.querySelectorAll("[data-column-badge]").length, 3);
    assert.equal(headers[0].style.background, "var(--blue-soft)");
    assert.equal(headers[1].style.background, "var(--green-soft)");
    assert.equal(headers[2].style.background, "var(--brand-soft)");
    assert.equal(headers[3].style.background, "transparent");
  } finally {
    await view.unmount();
  }

  const source = fs.readFileSync(
    path.join(repositoryRoot, "src/components/spreadsheet/SheetPreviewGrid.tsx"),
    "utf8",
  );
  assert.equal(source.includes("var(--wl-"), false);
  assert.equal(/color:\s*["']var\(--muted\)/u.test(source), false);
  assert.equal(/color:\s*["']var\(--wl-muted\)/u.test(source), false);
  assert.ok(source.includes('color: "var(--muted-foreground)"'));
});

test("rowNumbers override rowheader numbers and cell coordinates", async () => {
  const view = await mount({
    columns: columns(2),
    rows: [["a", "b"], ["c", "d"]],
    rowNumbers: [4, 9],
  });
  try {
    const rowHeaders = Array.from(view.container.querySelectorAll('[role="rowheader"]'))
      .map((node) => node.textContent?.trim());
    assert.deepEqual(rowHeaders, ["4", "9"]);
    const labels = Array.from(view.container.querySelectorAll('[role="gridcell"]'))
      .map((node) => node.getAttribute("aria-label") ?? "");
    assert.ok(labels[0].startsWith("A4"));
    assert.ok(labels[2].startsWith("A9"));
    assert.ok(labels[3].startsWith("B9"));
  } finally {
    await view.unmount();
  }
});

test("scrolling an active cell out of the window keeps exactly one mounted tab stop", async () => {
  const view = await mount({
    columns: columns(2),
    rowCount: 50_000,
    getCellValue: (row: number, col: number) => `${row}:${col}`,
    height: 420,
    rowHeight: 32,
  });
  try {
    const grid = view.container.querySelector('[role="grid"]') as HTMLElement;
    assert.ok(grid);
    await act(async () => {
      grid.scrollTop = 1_000_000;
      grid.dispatchEvent(new dom.window.Event("scroll", { bubbles: true }));
    });
    assert.equal(view.container.querySelector('[role="gridcell"][aria-rowindex="2"]'), null);
    const tabbable = view.container.querySelectorAll('[role="gridcell"][tabindex="0"]');
    assert.equal(tabbable.length, 1);
  } finally {
    await view.unmount();
  }
});

test("label overrides apply while English defaults work without an initialized i18next instance", async () => {
  const view = await mount({
    columns: columns(1),
    rows: [["value"]],
    labels: { legendWarning: "Custom warning", rowNumberHeader: "No." },
  });
  try {
    const text = view.container.textContent ?? "";
    assert.ok(text.includes("Custom warning"));
    assert.ok(text.includes("No."));
    assert.ok(text.includes(DEFAULT_LABELS.legendFilled));
    assert.equal(view.container.querySelector('[role="grid"]')?.getAttribute("aria-colcount"), "2");
  } finally {
    await view.unmount();
  }
});
