import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";

import { DEFAULT_MAX_PART_BYTES, chunkFileToParts } from "./lib/chunk-asset.mjs";
import {
  isForbiddenVendorArtifact,
  isSafeRelativePath,
  validateCraftAppDirectory,
  validateCraftOfficeManifest,
} from "./validate-craft-office-vendor.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const manifestPath = path.join(projectRoot, "scripts", "craft-office-manifest.json");

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function matches(bytes, expected) {
  return bytes.byteLength === expected.bytes && sha256(bytes) === expected.sha256;
}

function verifyBytes(bytes, expected, label) {
  if (!matches(bytes, expected)) throw new Error(`Pinned Craft office verification failed: ${label}`);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function readArchive(appKey, app) {
  const archive = app.archive;
  const cachePath = path.join(projectRoot, archive.cachePath);
  let bytes = await fs.readFile(cachePath).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!bytes || !matches(bytes, archive)) {
    const response = await fetch(archive.url, { headers: { "Accept-Encoding": "identity" } });
    if (!response.ok) throw new Error(`Unable to download pinned Craft office archive (${appKey}): HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    verifyBytes(bytes, archive, archive.fileName);
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(cachePath, bytes);
  }
  return bytes;
}

export async function extractArchive(appKey, app, archiveBytes) {
  const zip = await JSZip.loadAsync(archiveBytes, { checkCRC32: true });
  const prefix = app.archive.prefix;
  const expectedArchivePaths = new Set(
    Object.entries(app.files)
      .filter(([, entry]) => entry.source !== "chunked")
      .map(([relative]) => relative),
  );
  expectedArchivePaths.add(app.chunkedWasm.originalName);
  const extracted = new Map();
  for (const [zipPath, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    if (!zipPath.startsWith(prefix)) throw new Error(`Craft office archive entry is outside the pinned prefix (${appKey}): ${zipPath}`);
    const relative = zipPath.slice(prefix.length);
    if (!isSafeRelativePath(relative)) throw new Error(`Craft office archive entry path is unsafe (${appKey}): ${zipPath}`);
    if (isForbiddenVendorArtifact(relative)) throw new Error(`Craft office archive contains a forbidden service worker/manifest file (${appKey}): ${relative}`);
    const unixMode = file.unixPermissions;
    if (typeof unixMode === "number" && (unixMode & 0o170000) === 0o120000) {
      throw new Error(`Craft office archive contains a symbolic link (${appKey}): ${relative}`);
    }
    if (extracted.has(relative)) throw new Error(`Craft office archive contains a duplicate entry (${appKey}): ${relative}`);
    if (!expectedArchivePaths.has(relative)) throw new Error(`Craft office archive contains an unexpected entry (${appKey}): ${relative}`);
    const bytes = await file.async("nodebuffer");
    if (relative === app.chunkedWasm.originalName) {
      verifyBytes(bytes, { bytes: app.chunkedWasm.bytes, sha256: app.chunkedWasm.sha256 }, relative);
    } else {
      const expected = app.files[relative];
      if (!expected) throw new Error(`Craft office archive entry is not pinned in manifest (${appKey}): ${relative}`);
      if (expected.source === "archive") verifyBytes(bytes, expected, relative);
    }
    extracted.set(relative, bytes);
  }
  const missing = [...expectedArchivePaths].filter((relative) => !extracted.has(relative)).sort((left, right) => left.localeCompare(right));
  if (missing.length) throw new Error(`Craft office archive is missing manifest entries (${appKey}): [${missing.join(", ")}]`);
  return extracted;
}

export function patchIndexHtml(originalBytes, appKey, app) {
  let html = originalBytes.toString("utf8");
  if (!Buffer.from(html, "utf8").equals(originalBytes)) {
    throw new Error(`Craft office index.html is not valid UTF-8 (${appKey})`);
  }
  const wasmName = app.chunkedWasm.originalName;
  const scriptPattern = /<script type="module">\s*import init, \* as bindings from '\.\/([^']+\.js)';\s*const wasm = await init\(\{ module_or_path: '\.\/([^']+)' \}\);\s*window\.wasmBindings = bindings;\s*dispatchEvent\(new CustomEvent\("TrunkApplicationStarted", \{detail: \{wasm\}\}\)\);\s*<\/script>/;
  const scriptMatch = html.match(scriptPattern);
  if (!scriptMatch) throw new Error(`Craft office index.html module boot script was not found (${appKey})`);
  if (html.split(scriptMatch[0]).length !== 2) throw new Error(`Craft office index.html module boot script is not unique (${appKey})`);
  if (scriptMatch[2] !== wasmName) {
    throw new Error(`Craft office index.html wasm reference mismatch (${appKey}): expected ${wasmName}, found ${scriptMatch[2]}`);
  }
  const glueName = scriptMatch[1];
  const preloadPattern = new RegExp(`<link\\b[^>]*\\bhref="\\.\\/${escapeRegExp(wasmName)}"[^>]*>\\s*`, "g");
  const preloadMatches = html.match(preloadPattern) ?? [];
  if (preloadMatches.length !== 1) {
    throw new Error(`Craft office index.html wasm preload must appear once (${appKey}): found ${preloadMatches.length}`);
  }
  html = html.replace(preloadPattern, "");

  const styleClose = html.indexOf("</style>");
  if (styleClose === -1) throw new Error(`Craft office index.html style block was not found (${appKey})`);
  const stoppedCss = [
    "",
    `    #${appKey}_stopped { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 24px; text-align: center; color: #b00020; background: #ffffff; font: 14px system-ui, sans-serif; }`,
    `    #${appKey}_stopped[hidden] { display: none; }`,
    "  ",
  ].join("\n");
  html = `${html.slice(0, styleClose)}${stoppedCss}${html.slice(styleClose)}`;

  const loadingTag = `<div id="${appKey}_loading">Loading ${app.displayName}&hellip;</div>`;
  if (html.split(loadingTag).length !== 2) {
    throw new Error(`Craft office index.html loading element was not found (${appKey})`);
  }
  html = html.replace(loadingTag, `${loadingTag}\n  <div id="${appKey}_stopped" hidden></div>`);

  const appLiteral = JSON.stringify(appKey);
  const displayLiteral = JSON.stringify(app.displayName);
  const wasmLiteral = JSON.stringify(`./${wasmName}`);
  const loader = [
    `<script type="module">`,
    `import init, * as bindings from './${glueName}';`,
    ``,
    `const app = ${appLiteral};`,
    `const displayName = ${displayLiteral};`,
    `const wasmBase = ${wasmLiteral};`,
    `const requestedLang = new URLSearchParams(window.location.search).get("lang") === "en" ? "en" : "ko";`,
    `const loading = document.getElementById(${JSON.stringify(`${appKey}_loading`)});`,
    `const stopped = document.getElementById(${JSON.stringify(`${appKey}_stopped`)});`,
    `window.addEventListener("keydown", (event) => {`,
    `  if (`,
    `    (event.ctrlKey || event.metaKey)`,
    `    && !event.altKey`,
    `    && !event.shiftKey`,
    `    && (event.key === "s" || event.key === "S" || event.code === "KeyS")`,
    `  ) {`,
    `    event.preventDefault();`,
    `    event.stopImmediatePropagation();`,
    `    if (window.parent && window.parent !== window) {`,
    `      window.parent.postMessage({ type: "worklazy:craft-request-save", app }, window.location.origin);`,
    `    }`,
    `  }`,
    `}, true);`,
    `if (window.parent && window.parent !== window) {`,
    `  window.parent.postMessage(`,
    `    { type: "worklazy:craft-bridge-ready", app, supportsOpenVerify: true },`,
    `    window.location.origin,`,
    `  );`,
    `}`,
    `const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));`,
    `const gridcraftErrorPattern = /^(We can't open|Could not open|Failed to open|Cannot open|Unable to open|Error opening)/i;`,
    `const gridcraftImportNoticePattern = /Imported from|ODS data-only import|Save as \\.xlsx|not imported|not supported|web page \\(HTML\\)/i;`,
    `const fail = (error) => {`,
    `  if (loading) loading.style.display = "none";`,
    `  if (stopped) {`,
    `    stopped.hidden = false;`,
    `    stopped.textContent = \`Unable to load \${displayName}: \${error instanceof Error ? error.message : String(error)}\`;`,
    `  }`,
    `  console.error(error);`,
    `};`,
    `const waitForApi = async () => {`,
    `  const deadline = Date.now() + 15000;`,
    `  while (Date.now() < deadline) {`,
    `    if (window[app] && typeof window[app].execute === "function") return window[app];`,
    `    await new Promise((resolve) => setTimeout(resolve, 100));`,
    `  }`,
    `  return null;`,
    `};`,
    `const bytesToBase64 = (bytes) => {`,
    `  let binary = "";`,
    `  const step = 0x8000;`,
    `  for (let i = 0; i < bytes.length; i += step) {`,
    `    binary += String.fromCharCode(...bytes.subarray(i, i + step));`,
    `  }`,
    `  return btoa(binary);`,
    `};`,
    `const base64ToArrayBuffer = (b64) => {`,
    `  const binary = atob(b64);`,
    `  const bytes = new Uint8Array(binary.length);`,
    `  for (let i = 0; i < binary.length; i += 1) {`,
    `    bytes[i] = binary.charCodeAt(i);`,
    `  }`,
    `  return bytes.buffer;`,
    `};`,
    `const postCommandResult = (requestId, payload, transfer = []) => {`,
    `  if (!requestId || !window.parent || window.parent === window) return;`,
    `  window.parent.postMessage(`,
    `    { type: "worklazy:craft-command-result", app, requestId, ...payload },`,
    `    window.location.origin,`,
    `    transfer,`,
    `  );`,
    `};`,
    `const dismissGridCraftImportModal = async (api, forceFollowUp) => {`,
    `  const sendEscape = () => {`,
    `    const targets = [window, document, document.getElementById("gridcraft_canvas")].filter(Boolean);`,
    `    for (const type of ["keydown", "keyup"]) {`,
    `      for (const target of targets) {`,
    `        try {`,
    `          target.dispatchEvent(`,
    `            new KeyboardEvent(type, {`,
    `              key: "Escape",`,
    `              code: "Escape",`,
    `              keyCode: 27,`,
    `              which: 27,`,
    `              bubbles: true,`,
    `              cancelable: true,`,
    `            }),`,
    `          );`,
    `        } catch {}`,
    `      }`,
    `    }`,
    `  };`,
    `  let dismissed = false;`,
    `  for (let attempt = 0; attempt < 10; attempt += 1) {`,
    `    const ui = await api.uiInspect().catch(() => null);`,
    `    const text = typeof ui?.message?.text === "string" ? ui.message.text.trim() : "";`,
    `    if (!text) {`,
    `      if (!forceFollowUp || attempt > 0) break;`,
    `    } else {`,
    `      if (gridcraftErrorPattern.test(text)) break;`,
    `      if (!forceFollowUp && !gridcraftImportNoticePattern.test(text)) break;`,
    `      sendEscape();`,
    `      dismissed = true;`,
    `    }`,
    `    await sleep(100);`,
    `  }`,
    `  if (forceFollowUp || dismissed) {`,
    `    await sleep(300);`,
    `    for (let attempt = 0; attempt < 5; attempt += 1) {`,
    `      const ui = await api.uiInspect().catch(() => null);`,
    `      const text = typeof ui?.message?.text === "string" ? ui.message.text.trim() : "";`,
    `      if (!text || gridcraftErrorPattern.test(text)) break;`,
    `      if (!forceFollowUp && !gridcraftImportNoticePattern.test(text)) break;`,
    `      sendEscape();`,
    `      await sleep(100);`,
    `    }`,
    `  }`,
    `};`,
    `let postSaveWatcherActive = false;`,
    `let postSaveWatchTimer = null;`,
    `let postSaveDebounceTimer = null;`,
    `let postSaveCheckRunning = false;`,
    `let activeWatchApi = null;`,
    `let baselineHistory = null;`,
    `let baselineDoc = null;`,
    `let baselineSnap = null;`,
    `let editorBaselineCell = null;`,
    `let editorBaselineText = null;`,
    `let wrappedApi = null;`,
    `let rawApiExecute = null;`,
    `const callRawExecute = (api, cmd, params) => {`,
    `  if (wrappedApi === api && typeof rawApiExecute === "function") {`,
    `    return rawApiExecute(cmd, params);`,
    `  }`,
    `  return api.execute(cmd, params);`,
    `};`,
    `const isReadOnlyCommand = (cmd) => {`,
    `  if (typeof cmd !== "string") return true;`,
    `  if (app === "deckcraft") {`,
    `    return cmd === "file.info"`,
    `      || cmd === "file.list"`,
    `      || cmd === "file.saveBytes"`,
    `      || cmd === "file.render"`,
    `      || cmd === "file.templates"`,
    `      || cmd.startsWith("view.")`,
    `      || cmd.startsWith("show.")`,
    `      || cmd.startsWith("font.");`,
    `  }`,
    `  if (app === "gridcraft") {`,
    `    return cmd === "history.list"`,
    `      || cmd === "file.saveBytes"`,
    `      || cmd === "file.info"`,
    `      || cmd === "file.list"`,
    `      || cmd === "cell.get"`,
    `      || cmd === "range.get"`,
    `      || cmd.startsWith("app.language")`,
    `      || cmd.startsWith("view.");`,
    `  }`,
    `  return cmd === "file.saveAs"`,
    `    || cmd === "file.exportPdf"`,
    `    || cmd === "file.info"`,
    `    || cmd === "file.list"`,
    `    || cmd.startsWith("font.")`,
    `    || cmd.startsWith("view.");`,
    `};`,
    `const sanitizeGridDoc = (doc) => {`,
    `  if (!doc || typeof doc !== "object") return null;`,
    `  const sheets = Array.isArray(doc.sheets)`,
    `    ? doc.sheets.map((sheet) => {`,
    `        if (!sheet || typeof sheet !== "object") return sheet;`,
    `        const { zoom: _zoom, ...restSheet } = sheet;`,
    `        return restSheet;`,
    `      })`,
    `    : undefined;`,
    `  const {`,
    `    activeCell: _activeCell,`,
    `    activeSheet: _activeSheet,`,
    `    selection: _selection,`,
    `    mode: _mode,`,
    `    dirty: _dirty,`,
    `    ...rest`,
    `  } = doc;`,
    `  return { ...rest, sheets };`,
    `};`,
    `const sanitizeDeckDoc = (doc) => {`,
    `  if (!doc || typeof doc !== "object") return null;`,
    `  const {`,
    `    dirty: _dirty,`,
    `    activeSlide: _activeSlide,`,
    `    currentSlide: _currentSlide,`,
    `    selection: _selection,`,
    `    selected: _selected,`,
    `    ...rest`,
    `  } = doc;`,
    `  return rest;`,
    `};`,
    `const sanitizeDeckInfo = (info) => {`,
    `  if (!info || typeof info !== "object") return null;`,
    `  const { dirty: _dirty, ...rest } = info;`,
    `  return rest;`,
    `};`,
    `const sanitizeWordDoc = (doc) => {`,
    `  if (!doc || typeof doc !== "object") return null;`,
    `  const { selection: _selection, caret: _caret, cursor: _cursor, ...rest } = doc;`,
    `  return rest;`,
    `};`,
    `const disarmPostSaveDirtyWatcher = () => {`,
    `  postSaveWatcherActive = false;`,
    `  activeWatchApi = null;`,
    `  baselineHistory = null;`,
    `  baselineDoc = null;`,
    `  baselineSnap = null;`,
    `  editorBaselineCell = null;`,
    `  editorBaselineText = null;`,
    `  if (postSaveWatchTimer !== null) {`,
    `    clearInterval(postSaveWatchTimer);`,
    `    postSaveWatchTimer = null;`,
    `  }`,
    `  if (postSaveDebounceTimer !== null) {`,
    `    clearTimeout(postSaveDebounceTimer);`,
    `    postSaveDebounceTimer = null;`,
    `  }`,
    `};`,
    `const emitPostSaveDirty = () => {`,
    `  if (!postSaveWatcherActive) return;`,
    `  disarmPostSaveDirtyWatcher();`,
    `  if (window.parent && window.parent !== window) {`,
    `    window.parent.postMessage({ type: \`\${app}:dirty\`, dirty: true }, window.location.origin);`,
    `  }`,
    `};`,
    `const checkPostSaveDirtyNow = async () => {`,
    `  if (!postSaveWatcherActive || !activeWatchApi || postSaveCheckRunning) return;`,
    `  postSaveCheckRunning = true;`,
    `  const api = activeWatchApi;`,
    `  try {`,
    `    if (app === "gridcraft") {`,
    `      const [hist, doc, ui] = await Promise.all([`,
    `        callRawExecute(api, "history.list", {}).catch(() => null),`,
    `        api.docInspect().catch(() => null),`,
    `        api.uiInspect().catch(() => null),`,
    `      ]);`,
    `      if (!postSaveWatcherActive) return;`,
    `      let editorModified = false;`,
    `      const activeEditor = ui?.editor;`,
    `      if (activeEditor === null || activeEditor === undefined) {`,
    `        editorBaselineCell = null;`,
    `        editorBaselineText = null;`,
    `      } else if (ui?.mode === "Enter") {`,
    `        editorModified = true;`,
    `      } else {`,
    `        const currentCell = String(activeEditor.cell ?? "");`,
    `        const currentText = String(activeEditor.text ?? "");`,
    `        if (editorBaselineCell !== currentCell) {`,
    `          editorBaselineCell = currentCell;`,
    `          editorBaselineText = currentText;`,
    `        } else if (currentText !== editorBaselineText) {`,
    `          editorModified = true;`,
    `        }`,
    `      }`,
    `      if (`,
    `        editorModified`,
    `        || JSON.stringify(hist) !== baselineHistory`,
    `        || JSON.stringify(sanitizeGridDoc(doc)) !== baselineDoc`,
    `      ) {`,
    `        emitPostSaveDirty();`,
    `      }`,
    `      return;`,
    `    }`,
    `    if (app === "deckcraft") {`,
    `      const [doc, info] = await Promise.all([`,
    `        api.docInspect().catch(() => null),`,
    `        callRawExecute(api, "file.info", {}).catch(() => null),`,
    `      ]);`,
    `      if (!postSaveWatcherActive) return;`,
    `      const snap = JSON.stringify({ doc: sanitizeDeckDoc(doc), info: sanitizeDeckInfo(info) });`,
    `      if (snap !== baselineSnap) {`,
    `        emitPostSaveDirty();`,
    `      }`,
    `      return;`,
    `    }`,
    `    const doc = await api.docInspect().catch(() => null);`,
    `    if (!postSaveWatcherActive) return;`,
    `    if (JSON.stringify(sanitizeWordDoc(doc)) !== baselineDoc) {`,
    `      emitPostSaveDirty();`,
    `    }`,
    `  } finally {`,
    `    postSaveCheckRunning = false;`,
    `  }`,
    `};`,
    `const schedulePostSaveDirtyCheck = () => {`,
    `  if (!postSaveWatcherActive) return;`,
    `  if (postSaveDebounceTimer !== null) clearTimeout(postSaveDebounceTimer);`,
    `  postSaveDebounceTimer = setTimeout(() => {`,
    `    postSaveDebounceTimer = null;`,
    `    void checkPostSaveDirtyNow();`,
    `  }, 80);`,
    `};`,
    `const ensureApiExecuteWrapped = (api) => {`,
    `  if (!api || typeof api.execute !== "function" || wrappedApi === api) return;`,
    `  const original = api.execute.bind(api);`,
    `  rawApiExecute = original;`,
    `  wrappedApi = api;`,
    `  api.execute = async (cmd, params) => {`,
    `    const result = await original(cmd, params);`,
    `    if (postSaveWatcherActive && !isReadOnlyCommand(cmd)) {`,
    `      if (app === "deckcraft") {`,
    `        emitPostSaveDirty();`,
    `      } else {`,
    `        await checkPostSaveDirtyNow();`,
    `      }`,
    `    }`,
    `    return result;`,
    `  };`,
    `};`,
    `let postSaveListenersInstalled = false;`,
    `const ensurePostSaveDomListeners = () => {`,
    `  if (postSaveListenersInstalled) return;`,
    `  postSaveListenersInstalled = true;`,
    `  window.addEventListener("keydown", (event) => {`,
    `    if (!postSaveWatcherActive) return;`,
    `    const isSaveKey =`,
    `      (event.ctrlKey || event.metaKey)`,
    `      && !event.altKey`,
    `      && !event.shiftKey`,
    `      && (event.key === "s" || event.key === "S" || event.code === "KeyS");`,
    `    if (isSaveKey) return;`,
    `    if (app === "deckcraft") {`,
    `      if ((event.ctrlKey || event.metaKey) && !event.altKey) {`,
    `        const lower = typeof event.key === "string" ? event.key.toLowerCase() : "";`,
    `        if (lower === "v" || lower === "x" || lower === "z" || lower === "y" || lower === "d") {`,
    `          emitPostSaveDirty();`,
    `          return;`,
    `        }`,
    `      } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {`,
    `        if (`,
    `          event.key === "Backspace"`,
    `          || event.key === "Delete"`,
    `          || event.key === "Enter"`,
    `          || (typeof event.key === "string" && event.key.length === 1)`,
    `        ) {`,
    `          emitPostSaveDirty();`,
    `          return;`,
    `        }`,
    `      }`,
    `    }`,
    `    schedulePostSaveDirtyCheck();`,
    `  }, true);`,
    `  for (const evtName of ["paste", "cut", "input"]) {`,
    `    window.addEventListener(evtName, () => {`,
    `      if (!postSaveWatcherActive) return;`,
    `      if (app === "deckcraft") {`,
    `        emitPostSaveDirty();`,
    `      } else {`,
    `        schedulePostSaveDirtyCheck();`,
    `      }`,
    `    }, true);`,
    `  }`,
    `  window.addEventListener("pointerup", () => {`,
    `    if (!postSaveWatcherActive) return;`,
    `    schedulePostSaveDirtyCheck();`,
    `  }, true);`,
    `};`,
    `const armPostSaveDirtyWatcher = async (api) => {`,
    `  disarmPostSaveDirtyWatcher();`,
    `  ensureApiExecuteWrapped(api);`,
    `  ensurePostSaveDomListeners();`,
    `  activeWatchApi = api;`,
    `  if (app === "gridcraft") {`,
    `    const [hist, doc] = await Promise.all([`,
    `      callRawExecute(api, "history.list", {}).catch(() => null),`,
    `      api.docInspect().catch(() => null),`,
    `    ]);`,
    `    baselineHistory = JSON.stringify(hist);`,
    `    baselineDoc = JSON.stringify(sanitizeGridDoc(doc));`,
    `  } else if (app === "deckcraft") {`,
    `    const [doc, info] = await Promise.all([`,
    `      api.docInspect().catch(() => null),`,
    `      callRawExecute(api, "file.info", {}).catch(() => null),`,
    `    ]);`,
    `    baselineSnap = JSON.stringify({ doc: sanitizeDeckDoc(doc), info: sanitizeDeckInfo(info) });`,
    `  } else {`,
    `    const doc = await api.docInspect().catch(() => null);`,
    `    baselineDoc = JSON.stringify(sanitizeWordDoc(doc));`,
    `  }`,
    `  postSaveWatcherActive = true;`,
    `  postSaveWatchTimer = setInterval(() => {`,
    `    void checkPostSaveDirtyNow();`,
    `  }, 400);`,
    `};`,
    `const verifyAndOpenDocument = async (openName, openBytes) => {`,
    `  disarmPostSaveDirtyWatcher();`,
    `  const api = await waitForApi();`,
    `  if (!api) return { ok: false, error: "office-open-failed" };`,
    `  ensureApiExecuteWrapped(api);`,
    `  let beforeLayoutId;`,
    `  let beforeSlideId;`,
    `  let beforeTitle;`,
    `  let beforePath;`,
    `  let beforeSlideCount;`,
    `  let beforeInfoPath;`,
    `  let beforeInfoTitle;`,
    `  let beforeInfoFormat;`,
    `  if (app === "deckcraft") {`,
    `    const [beforeDoc, beforeUi, beforeInfo] = await Promise.all([`,
    `      api.docInspect().catch(() => null),`,
    `      api.uiInspect().catch(() => null),`,
    `      callRawExecute(api, "file.info", {}).catch(() => null),`,
    `    ]);`,
    `    beforeLayoutId = beforeDoc?.layouts?.[0]?.id;`,
    `    beforeSlideId = beforeDoc?.slides?.[0]?.id;`,
    `    beforeTitle = beforeUi?.documents?.[0]?.title;`,
    `    beforePath = beforeUi?.documents?.[0]?.path;`,
    `    beforeSlideCount = Array.isArray(beforeDoc?.slides) ? beforeDoc.slides.length : undefined;`,
    `    beforeInfoPath = beforeInfo?.path;`,
    `    beforeInfoTitle = beforeInfo?.title;`,
    `    beforeInfoFormat = beforeInfo?.format;`,
    `  }`,
    `  const eventSource = window.parent && window.parent !== window ? window.parent : window;`,
    `  window.dispatchEvent(`,
    `    new MessageEvent("message", {`,
    `      origin: window.location.origin,`,
    `      source: eventSource,`,
    `      data: { type: \`\${app}:open\`, name: openName, bytes: openBytes },`,
    `    }),`,
    `  );`,
    `  await sleep(50);`,
    `  const deadline = Date.now() + 12000;`,
    `  if (app === "wordcraft") {`,
    `    while (Date.now() < deadline) {`,
    `      const ui = await api.uiInspect().catch(() => null);`,
    `      if (ui?.status?.tone === "bad") return { ok: false, error: "office-open-failed" };`,
    `      const doc = await api.docInspect().catch(() => null);`,
    `      if (doc && typeof doc === "object" && ui?.status?.tone !== "bad") return { ok: true };`,
    `      await sleep(100);`,
    `    }`,
    `    return { ok: false, error: "office-open-failed" };`,
    `  }`,
    `  if (app === "gridcraft") {`,
    `    const ext = (typeof openName === "string" ? openName.split(".").pop() || "" : "").toLowerCase();`,
    `    const isCompatImport = ext === "xls" || ext === "ods" || ext === "xlsb";`,
    `    while (Date.now() < deadline) {`,
    `      const ui = await api.uiInspect().catch(() => null);`,
    `      const msgText = typeof ui?.message?.text === "string" ? ui.message.text.trim() : "";`,
    `      if (msgText && gridcraftErrorPattern.test(msgText)) return { ok: false, error: "office-open-failed" };`,
    `      const doc = await api.docInspect().catch(() => null);`,
    `      if (doc?.trust === "fromFile") {`,
    `        await dismissGridCraftImportModal(api, isCompatImport);`,
    `        return { ok: true };`,
    `      }`,
    `      await sleep(100);`,
    `    }`,
    `    return { ok: false, error: "office-open-failed" };`,
    `  }`,
    `  if (app === "deckcraft") {`,
    `    let idleSince = null;`,
    `    while (Date.now() < deadline) {`,
    `      const [doc, ui, info] = await Promise.all([`,
    `        api.docInspect().catch(() => null),`,
    `        api.uiInspect().catch(() => null),`,
    `        callRawExecute(api, "file.info", {}).catch(() => null),`,
    `      ]);`,
    `      if (ui?.status?.tone === "bad") return { ok: false, error: "office-open-failed" };`,
    `      if (ui && ui.opening !== null && ui.opening !== undefined) {`,
    `        idleSince = null;`,
    `        await sleep(100);`,
    `        continue;`,
    `      }`,
    `      const changed = Boolean(`,
    `        (doc?.layouts?.[0]?.id !== undefined && doc.layouts[0].id !== beforeLayoutId)`,
    `        || (doc?.slides?.[0]?.id !== undefined && doc.slides[0].id !== beforeSlideId)`,
    `        || (ui?.documents?.[0]?.title && ui.documents[0].title !== beforeTitle)`,
    `        || (ui?.documents?.[0]?.path && ui.documents[0].path !== beforePath)`,
    `        || (beforeSlideCount !== undefined && Array.isArray(doc?.slides) && doc.slides.length !== beforeSlideCount)`,
    `        || (info?.path && info.path !== beforeInfoPath)`,
    `        || (info?.title && info.title !== beforeInfoTitle)`,
    `        || (info?.format && info.format !== beforeInfoFormat),`,
    `      );`,
    `      if (changed && ui?.status?.tone !== "bad") return { ok: true };`,
    `      if (idleSince === null) idleSince = Date.now();`,
    `      else if (Date.now() - idleSince >= 2500) return { ok: false, error: "office-open-failed" };`,
    `      await sleep(100);`,
    `    }`,
    `    return { ok: false, error: "office-open-failed" };`,
    `  }`,
    `  return { ok: true };`,
    `};`,
    `window.addEventListener("message", (event) => {`,
    `  if (event.origin !== window.location.origin || event.source !== window.parent) return;`,
    `  const data = event.data;`,
    `  if (!data || typeof data !== "object" || typeof data.type !== "string") return;`,
    `  if (data.type === \`\${app}:open\`) {`,
    `    disarmPostSaveDirtyWatcher();`,
    `    return;`,
    `  }`,
    `  if (data.type === "worklazy:craft-open-verify") {`,
    `    const { requestId, name: openName, bytes: openBytes } = data;`,
    `    void (async () => {`,
    `      const outcome = await verifyAndOpenDocument(`,
    `        typeof openName === "string" && openName ? openName : "document",`,
    `        openBytes,`,
    `      );`,
    `      postCommandResult(requestId, outcome);`,
    `    })().catch((err) => {`,
    `      postCommandResult(requestId, {`,
    `        ok: false,`,
    `        error: err instanceof Error && err.message ? err.message : "office-open-failed",`,
    `      });`,
    `    });`,
    `    return;`,
    `  }`,
    `  if (data.type === "worklazy:craft-set-lang") {`,
    `    if (app !== "gridcraft") return;`,
    `    const nextLang = data.lang === "en" ? "en" : "ko";`,
    `    void (async () => {`,
    `      const api = await waitForApi();`,
    `      if (!api) return;`,
    `      await api.execute("app.language.set", { language: nextLang });`,
    `    })().catch((err) => {`,
    `      console.warn("Unable to update GridCraft interface language:", err);`,
    `    });`,
    `    return;`,
    `  }`,
    `  if (data.type === "worklazy:craft-save") {`,
    `    const { requestId, path: targetPath } = data;`,
    `    void (async () => {`,
    `      const api = await waitForApi();`,
    `      if (!api) throw new Error("Craft control API unavailable");`,
    `      ensureApiExecuteWrapped(api);`,
    `      if (app === "deckcraft") {`,
    `        disarmPostSaveDirtyWatcher();`,
    `        const saved = await callRawExecute(api, "file.saveBytes", { format: "pptx" });`,
    `        const b64 = typeof saved?.data === "string" ? saved.data : saved?.base64;`,
    `        if (typeof b64 !== "string" || b64.length === 0) throw new Error("Empty PPTX payload");`,
    `        const bytes = base64ToArrayBuffer(b64);`,
    `        await armPostSaveDirtyWatcher(api);`,
    `        postCommandResult(requestId, { ok: true, bytes }, [bytes]);`,
    `        return;`,
    `      }`,
    `      if (app === "gridcraft") {`,
    `        disarmPostSaveDirtyWatcher();`,
    `        const saved = await callRawExecute(api, "file.saveBytes", { format: "xlsx" });`,
    `        const b64 = typeof saved?.base64 === "string" ? saved.base64 : saved?.data;`,
    `        if (typeof b64 !== "string" || b64.length === 0) throw new Error("Empty XLSX payload");`,
    `        const bytes = base64ToArrayBuffer(b64);`,
    `        await armPostSaveDirtyWatcher(api);`,
    `        postCommandResult(requestId, { ok: true, bytes }, [bytes]);`,
    `        return;`,
    `      }`,
    `      if (app === "wordcraft") {`,
    `        const rawPath = typeof targetPath === "string" && targetPath.trim() ? targetPath.trim() : "document.docx";`,
    `        const savePath = rawPath.toLowerCase().endsWith(".docx")`,
    `          ? rawPath`,
    `          : \`\${rawPath.replace(/\\.[^.]+$/, "") || "document"}.docx\`;`,
    `        disarmPostSaveDirtyWatcher();`,
    `        try {`,
    `          await callRawExecute(api, "file.saveAs", { path: savePath });`,
    `        } catch (saveErr) {`,
    `          const errMsg = saveErr instanceof Error ? saveErr.message : String(saveErr);`,
    `          if (/radio|flattenRadioControls/i.test(errMsg)) {`,
    `            await callRawExecute(api, "file.saveAs", {`,
    `              path: savePath,`,
    `              copy: true,`,
    `              flattenRadioControls: true,`,
    `            });`,
    `            await armPostSaveDirtyWatcher(api);`,
    `          } else {`,
    `            throw saveErr;`,
    `          }`,
    `        }`,
    `        return;`,
    `      }`,
    `      await callRawExecute(api, "file.save", {});`,
    `    })().catch((err) => {`,
    `      postCommandResult(requestId, {`,
    `        ok: false,`,
    `        error: err instanceof Error ? err.message : String(err),`,
    `      });`,
    `    });`,
    `    return;`,
    `  }`,
    `  if (data.type === "worklazy:craft-export-pdf") {`,
    `    const { requestId } = data;`,
    `    void (async () => {`,
    `      const api = await waitForApi();`,
    `      if (!api) throw new Error("Craft control API unavailable");`,
    `      if (app === "deckcraft") {`,
    `        const exported = await callRawExecute(api, "file.saveBytes", { format: "pdf" });`,
    `        const b64 = typeof exported?.data === "string" ? exported.data : exported?.base64;`,
    `        if (typeof b64 !== "string" || b64.length === 0) throw new Error("Empty PDF payload");`,
    `        const bytes = base64ToArrayBuffer(b64);`,
    `        postCommandResult(requestId, { ok: true, bytes }, [bytes]);`,
    `        return;`,
    `      }`,
    `      await callRawExecute(api, "file.exportPdf", {});`,
    `    })().catch((err) => {`,
    `      postCommandResult(requestId, {`,
    `        ok: false,`,
    `        error: err instanceof Error ? err.message : String(err),`,
    `      });`,
    `    });`,
    `  }`,
    `});`,
    `try {`,
    `  const manifestResponse = await fetch(\`\${wasmBase}.parts.json\`);`,
    `  if (!manifestResponse.ok) throw new Error(\`parts manifest HTTP \${manifestResponse.status}\`);`,
    `  const partsManifest = await manifestResponse.json();`,
    `  const totalBytes = partsManifest.totalBytes;`,
    `  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) throw new Error("invalid parts manifest totalBytes");`,
    `  if (!Array.isArray(partsManifest.parts) || partsManifest.parts.length === 0) throw new Error("invalid parts manifest parts");`,
    `  const combined = new Uint8Array(totalBytes);`,
    `  let loadedBytes = 0;`,
    `  const reportProgress = () => {`,
    `    if (loading) loading.textContent = \`Loading \${displayName}… \${Math.floor((loadedBytes / totalBytes) * 100)}%\`;`,
    `    if (window.parent && window.parent !== window) {`,
    `      window.parent.postMessage({ type: "worklazy:craft-progress", app, loadedBytes, totalBytes }, "*");`,
    `    }`,
    `  };`,
    `  reportProgress();`,
    `  for (const part of partsManifest.parts) {`,
    `    if (typeof part.file !== "string" || part.file.includes("/") || part.file.includes("\\\\") || part.file.includes("..")) throw new Error("invalid part file");`,
    `    if (!Number.isSafeInteger(part.bytes) || part.bytes <= 0) throw new Error(\`invalid part size: \${part.file}\`);`,
    `    const response = await fetch(\`./\${part.file}\`);`,
    `    if (!response.ok) throw new Error(\`part \${part.file} HTTP \${response.status}\`);`,
    `    const bytes = new Uint8Array(await response.arrayBuffer());`,
    `    if (bytes.byteLength !== part.bytes) throw new Error(\`part \${part.file} size mismatch\`);`,
    `    if (loadedBytes + bytes.byteLength > totalBytes) throw new Error("chunks exceed totalBytes");`,
    `    combined.set(bytes, loadedBytes);`,
    `    loadedBytes += bytes.byteLength;`,
    `    reportProgress();`,
    `  }`,
    `  if (loadedBytes !== totalBytes) throw new Error("assembled size mismatch");`,
    `  const digest = await crypto.subtle.digest("SHA-256", combined);`,
    `  const actualSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");`,
    `  if (actualSha256 !== partsManifest.sha256) throw new Error("WASM SHA-256 mismatch");`,
    `  if (app === "wordcraft") {`,
    `    try {`,
    `      const existing = localStorage.getItem("wordcraft/config.toml");`,
    `      const entries = [`,
    `        ["language", JSON.stringify(requestedLang)],`,
    `        ["showDiscord", "false"],`,
    `        ["fontDownloadNotice", "false"],`,
    `      ];`,
    `      let updated;`,
    `      if (!existing || !existing.trim()) {`,
    `        updated = ["schema_version = 1", ...entries.map(([key, val]) => \`\${key} = \${val}\`), ""].join("\\n");`,
    `      } else {`,
    `        const lines = existing.split(/\\r?\\n/);`,
    `        const sectionIdx = lines.findIndex((line) => /^\\s*\\[/.test(line));`,
    `        const topEnd = sectionIdx === -1 ? lines.length : sectionIdx;`,
    `        const topLines = lines.slice(0, topEnd);`,
    `        const restLines = lines.slice(topEnd);`,
    `        const missing = [];`,
    `        for (const [key, val] of entries) {`,
    `          const re = new RegExp(\`^\\\\s*\${key}\\\\s*=\`);`,
    `          let foundIdx = -1;`,
    `          for (let i = 0; i < topLines.length; i += 1) {`,
    `            if (re.test(topLines[i])) {`,
    `              if (foundIdx === -1) {`,
    `                topLines[i] = \`\${key} = \${val}\`;`,
    `                foundIdx = i;`,
    `              } else {`,
    `                topLines.splice(i, 1);`,
    `                i -= 1;`,
    `              }`,
    `            }`,
    `          }`,
    `          if (foundIdx === -1) missing.push(\`\${key} = \${val}\`);`,
    `        }`,
    `        if (missing.length > 0) {`,
    `          const schemaIdx = topLines.findIndex((line) => /^\\s*schema_version\\s*=/.test(line));`,
    `          if (schemaIdx !== -1) {`,
    `            topLines.splice(schemaIdx + 1, 0, ...missing);`,
    `          } else {`,
    `            topLines.unshift("schema_version = 1", ...missing);`,
    `          }`,
    `        }`,
    `        updated = [...topLines, ...restLines].join("\\n");`,
    `      }`,
    `      localStorage.setItem("wordcraft/config.toml", updated);`,
    `    } catch {}`,
    `  }`,
    `  const compiled = await WebAssembly.compile(combined);`,
    `  const wasm = await init({ module_or_path: compiled });`,
    `  window.wasmBindings = bindings;`,
    `  if (loading) loading.style.display = "none";`,
    `  dispatchEvent(new CustomEvent("TrunkApplicationStarted", { detail: { wasm } }));`,
    `  const markFontsReady = () => {`,
    `    window.__worklazyFontsReady = true;`,
    `    if (window.parent && window.parent !== window) {`,
    `      window.parent.postMessage({ type: "worklazy:craft-fonts-ready", app }, window.location.origin);`,
    `    }`,
    `  };`,
    `  void (async () => {`,
    `    const api = await waitForApi();`,
    `    if (!api) {`,
    `      if (app === "wordcraft" || app === "deckcraft") markFontsReady();`,
    `      return;`,
    `    }`,
    `    if (app === "wordcraft" || app === "deckcraft") {`,
    `      try {`,
    `        let alreadyLoaded = false;`,
    `        if (app === "wordcraft") {`,
    `          const listed = await api.execute("font.list", {}).catch(() => null);`,
    `          const families = Array.isArray(listed?.fonts) ? listed.fonts : [];`,
    `          alreadyLoaded = families.some((entry) => JSON.stringify(entry).includes("NanumGothic"));`,
    `        }`,
    `        if (!alreadyLoaded) {`,
    `          const fontUrl = new URL("../../fonts/nanumgothic/NanumGothic-Regular.ttf", window.location.href);`,
    `          const fontRes = await fetch(fontUrl);`,
    `          if (fontRes.ok) {`,
    `            const fontBytes = new Uint8Array(await fontRes.arrayBuffer());`,
    `            const payload = app === "wordcraft"`,
    `              ? { data: bytesToBase64(fontBytes), name: "NanumGothic-Regular.ttf" }`,
    `              : { data: bytesToBase64(fontBytes) };`,
    `            await api.execute("font.add", payload);`,
    `          }`,
    `        }`,
    `      } catch (fontError) {`,
    `        console.warn("Unable to register bundled Korean font:", fontError);`,
    `      } finally {`,
    `        markFontsReady();`,
    `      }`,
    `    } else if (app === "gridcraft") {`,
    `      try {`,
    `        await api.execute("app.language.set", { language: requestedLang });`,
    `      } catch (langError) {`,
    `        console.warn("Unable to set GridCraft interface language:", langError);`,
    `      }`,
    `    }`,
    `  })();`,
    `} catch (error) {`,
    `  fail(error);`,
    `}`,
    `</script>`,
  ].join("\n");
  html = html.replace(scriptMatch[0], loader);
  return Buffer.from(html, "utf8");
}

export async function buildStagedTree(appKey, app, extracted, tree) {
  await fs.mkdir(tree, { recursive: true });
  for (const [relative, bytes] of extracted) {
    if (relative === "index.html") continue;
    const target = path.join(tree, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
  }
  const patchedIndex = patchIndexHtml(extracted.get("index.html"), appKey, app);
  await fs.writeFile(path.join(tree, "index.html"), patchedIndex);
  const chunked = await chunkFileToParts(path.join(tree, app.chunkedWasm.originalName), {
    maxPartBytes: DEFAULT_MAX_PART_BYTES,
    mimeType: "application/wasm",
  });
  if (chunked.totalBytes !== app.chunkedWasm.bytes || chunked.sha256 !== app.chunkedWasm.sha256) {
    throw new Error(`Craft office wasm verification failed after extraction (${appKey})`);
  }
  if (chunked.parts.length !== app.chunkedWasm.partCount) {
    throw new Error(`Craft office wasm chunk count mismatch (${appKey}): expected ${app.chunkedWasm.partCount}, actual ${chunked.parts.length}`);
  }
  return validateCraftAppDirectory(tree, appKey, app);
}

async function installApp(appKey, app) {
  const archiveBytes = await readArchive(appKey, app);
  const extracted = await extractArchive(appKey, app, archiveBytes);
  const outputRoot = path.join(projectRoot, "public", "vendor", appKey);
  const destination = path.join(projectRoot, app.outputDir);
  await fs.mkdir(outputRoot, { recursive: true });
  const stageRoot = await fs.mkdtemp(path.join(outputRoot, `.${appKey}-stage-`));
  try {
    const tree = path.join(stageRoot, "tree");
    const staged = await buildStagedTree(appKey, app, extracted, tree);
    const backup = path.join(stageRoot, "previous");
    const hadPrevious = await fs.stat(destination).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    try {
      if (hadPrevious) await fs.rename(destination, backup);
      await fs.rename(tree, destination);
    } catch (error) {
      if (hadPrevious) {
        await fs.rm(destination, { recursive: true, force: true });
        await fs.rename(backup, destination);
      }
      throw error;
    }
    console.log(
      `${app.displayName} ${app.version} verified and vendored (${staged.fileCount} files, ${staged.chunkCount} chunks, ${staged.totalBytes} bytes).`,
    );
  } finally {
    await fs.rm(stageRoot, { recursive: true, force: true });
  }
}

async function main() {
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  validateCraftOfficeManifest(manifest);
  for (const appKey of ["wordcraft", "gridcraft", "deckcraft"]) {
    await installApp(appKey, manifest.apps[appKey]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
