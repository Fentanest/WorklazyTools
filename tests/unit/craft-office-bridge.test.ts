import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import JSZip from "jszip";

import {
  CRAFT_META_CSP,
  CRAFT_OFFICE_APPS,
  craftAppForExtension,
  craftIframeUrl,
  injectCraftMetaCsp,
  installCraftFrameGuards,
  isAllowedCraftPath,
  isCraftDesktopSupported,
  isUnsupportedLegacyOfficeExtension,
  patchWordCraftConfigToml,
  purgeLegacyOfficeCaches,
  type CraftSavePayload,
} from "../../src/features/office-editor/craftOfficeBridge.ts";
import {
  isSupportedOfficeFile,
  unsupportedOdpMessage,
  unsupportedOfficeFileMessage,
} from "../../src/features/office-editor/officeEditorHelpers.ts";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const sampleDocBytes = fs.readFileSync(path.join(repositoryRoot, "tests/fixtures/document-converters/sample.doc"));
const samplePptBytes = fs.readFileSync(path.join(repositoryRoot, "tests/fixtures/document-converters/sample.ppt"));

async function buildMinimalOoxmlSaveBuffer(kind: "docx" | "xlsx" | "pptx", marker: string): Promise<ArrayBuffer> {
  const zip = new JSZip();
  if (kind === "docx") {
    zip.file(
      "_rels/.rels",
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    );
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${marker}</w:t></w:r></w:p></w:body></w:document>`,
    );
  } else if (kind === "xlsx") {
    zip.file(
      "_rels/.rels",
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    );
    zip.file(
      "xl/workbook.xml",
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="${marker}" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></sheets></workbook>`,
    );
  } else {
    zip.file(
      "_rels/.rels",
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    );
    zip.file(
      "ppt/presentation.xml",
      `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><!-- ${marker} --></p:presentation>`,
    );
  }
  const u8 = await zip.generateAsync({ type: "uint8array" });
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

async function buildDeckcraftArchiveBuffer(): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file("mimetype", "application/vnd.deckcraft");
  zip.file("presentation.json", JSON.stringify({ format: "deckcraft", slides: [] }));
  const u8 = await zip.generateAsync({ type: "uint8array" });
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

async function readAllXmlFromZip(buffer: ArrayBuffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const parts: string[] = [];
  for (const entry of Object.values(zip.files)) {
    if (!entry.dir && entry.name.endsWith(".xml")) {
      parts.push(await entry.async("string"));
    }
  }
  return parts.join("\n");
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function setGlobal(name: string, value: unknown): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  return () => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  };
}

async function loadCraftBridgeWithCoiSpy(coiHook: (baseUrl: string, probeUrl?: string) => Promise<void>) {
  const result = await build({
    entryPoints: [path.join(repositoryRoot, "src/features/office-editor/craftOfficeBridge.ts")],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    logLevel: "silent",
    define: {
      "import.meta.env.BASE_URL": '"/"',
    },
    plugins: [
      {
        name: "coi-spy",
        setup(builder) {
          builder.onResolve({ filter: /vendorCoiServiceWorker(?:\.ts)?$/ }, () => ({
            path: "coi-spy",
            namespace: "coi-spy",
          }));
          builder.onLoad({ filter: /.*/, namespace: "coi-spy" }, () => ({
            contents: "export async function ensureVendorCoiServiceWorker(b, p) { return globalThis.__wlCraftCoiSpy(b, p); }",
            loader: "ts",
          }));
        },
      },
    ],
  });
  (globalThis as Record<string, unknown>).__wlCraftCoiSpy = coiHook;
  const mod = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", result.outputFiles[0].text)(require, mod, mod.exports);
  return mod.exports as typeof import("../../src/features/office-editor/craftOfficeBridge.ts");
}

test("extension routing maps Word, Spreadsheet, and Presentation formats to Craft apps and rejects .odp", () => {
  for (const ext of ["docx", ".DOCX", "doc", "report.doc", "odt", "rtf"]) {
    assert.equal(craftAppForExtension(ext), "wordcraft", ext);
  }
  for (const ext of ["xlsx", "xls", "xlsb", "ods", "csv", "sheet.XLSB"]) {
    assert.equal(craftAppForExtension(ext), "gridcraft", ext);
  }
  for (const ext of ["pptx", "ppt", "potx", "ppsx", "slides.POTX"]) {
    assert.equal(craftAppForExtension(ext), "deckcraft", ext);
  }

  assert.equal(craftAppForExtension("odp"), undefined);
  assert.equal(craftAppForExtension("deck.ODP"), undefined);
  assert.equal(isUnsupportedLegacyOfficeExtension("odp"), true);
  assert.equal(isUnsupportedLegacyOfficeExtension(".ODP"), true);
  assert.equal(isUnsupportedLegacyOfficeExtension("pptx"), false);
  assert.equal(isSupportedOfficeFile(new File(["x"], "slides.odp")), false);
  assert.equal(isSupportedOfficeFile(new File(["x"], "notes.rtf")), true);
  assert.equal(isSupportedOfficeFile(new File(["x"], "book.xlsb")), true);
  assert.equal(isSupportedOfficeFile(new File(["x"], "template.potx")), true);
  assert.equal(isSupportedOfficeFile(new File(["x"], "show.ppsx")), true);

  assert.equal(CRAFT_OFFICE_APPS.wordcraft.version, "0.22.0");
  assert.equal(CRAFT_OFFICE_APPS.wordcraft.approxDownloadMb, 46);
  assert.equal(CRAFT_OFFICE_APPS.gridcraft.version, "0.20.0");
  assert.equal(CRAFT_OFFICE_APPS.gridcraft.approxDownloadMb, 14);
  assert.equal(CRAFT_OFFICE_APPS.deckcraft.version, "0.21.0");
  assert.equal(CRAFT_OFFICE_APPS.deckcraft.approxDownloadMb, 26);
  assert.equal(CRAFT_OFFICE_APPS.deckcraft.betaEnglishMenu, true);

  assert.equal(
    unsupportedOfficeFileMessage(new File(["x"], "legacy.odp"), "ko"),
    unsupportedOdpMessage("ko"),
  );
  assert.equal(
    unsupportedOfficeFileMessage(new File(["x"], "legacy.odp"), "en"),
    unsupportedOdpMessage("en"),
  );
});

test("craftIframeUrl builds pinned ?host=parent&lang=ko|en URLs and disables presenter popup on deckcraft", () => {
  assert.equal(
    craftIframeUrl("wordcraft", "/", "ko"),
    "/vendor/wordcraft/0.22.0/?host=parent&lang=ko",
  );
  assert.equal(
    craftIframeUrl("wordcraft", "/worklazytools/", "en"),
    "/worklazytools/vendor/wordcraft/0.22.0/?host=parent&lang=en",
  );
  assert.equal(
    craftIframeUrl("gridcraft", "/", "ko"),
    "/vendor/gridcraft/0.20.0/?host=parent&lang=ko",
  );
  assert.equal(
    craftIframeUrl("gridcraft", "/", "en"),
    "/vendor/gridcraft/0.20.0/?host=parent&lang=en",
  );
  assert.equal(
    craftIframeUrl("deckcraft", "/", "ko"),
    "/vendor/deckcraft/0.21.0/?host=parent&lang=ko&presenter=false",
  );
  assert.equal(
    craftIframeUrl("deckcraft", "/sub/", "en"),
    "/sub/vendor/deckcraft/0.21.0/?host=parent&lang=en&presenter=false",
  );

  assert.equal(
    isAllowedCraftPath("/vendor/wordcraft/0.22.0/", "/vendor/wordcraft/0.22.0/?host=parent&lang=ko"),
    true,
  );
  assert.equal(
    isAllowedCraftPath("/vendor/wordcraft/0.22.0/index.html", "/vendor/wordcraft/0.22.0/?host=parent&lang=ko"),
    true,
  );
  assert.equal(
    isAllowedCraftPath("/vendor/wordcraft/0.23.0/", "/vendor/wordcraft/0.22.0/?host=parent&lang=ko"),
    false,
  );
});

test("isCraftDesktopSupported gates out mobile/coarse pointer viewports and requires WebGPU or WebGL2", () => {
  const restoreMobile = setGlobal("window", {
    matchMedia: (q: string) => ({ matches: q === "(max-width: 820px)" }),
  });
  const restoreNavGpu = setGlobal("navigator", { gpu: {} });
  try {
    assert.equal(isCraftDesktopSupported(), false);
  } finally {
    restoreMobile();
    restoreNavGpu();
  }

  const restoreCoarse = setGlobal("window", {
    matchMedia: (q: string) => ({ matches: q === "(pointer: coarse)" }),
  });
  const restoreNavGpu2 = setGlobal("navigator", { gpu: {} });
  try {
    assert.equal(isCraftDesktopSupported(), false);
  } finally {
    restoreCoarse();
    restoreNavGpu2();
  }

  const restoreDesktop = setGlobal("window", { matchMedia: () => ({ matches: false }) });
  const restoreGpu = setGlobal("navigator", { gpu: {} });
  try {
    assert.equal(isCraftDesktopSupported(), true);
  } finally {
    restoreGpu();
    restoreDesktop();
  }

  const restoreDesktopWebgl = setGlobal("window", { matchMedia: () => ({ matches: false }) });
  const restoreNoGpu = setGlobal("navigator", { userAgent: "Mozilla/5.0 Chrome" });
  const restoreDocWebgl = setGlobal("document", {
    createElement: (tag: string) => ({
      getContext: (kind: string) => (tag === "canvas" && kind === "webgl2" ? {} : null),
    }),
  });
  try {
    assert.equal(isCraftDesktopSupported(), true);
  } finally {
    restoreDocWebgl();
    restoreNoGpu();
    restoreDesktopWebgl();
  }

  const restoreDesktopNone = setGlobal("window", { matchMedia: () => ({ matches: false }) });
  const restoreNoGpu2 = setGlobal("navigator", { userAgent: "Mozilla/5.0 Chrome" });
  const restoreDocNone = setGlobal("document", {
    createElement: () => ({ getContext: () => null }),
  });
  try {
    assert.equal(isCraftDesktopSupported(), false);
  } finally {
    restoreDocNone();
    restoreNoGpu2();
    restoreDesktopNone();
  }
});

test("patchWordCraftConfigToml updates top-level language, showDiscord, and fontDownloadNotice while preserving user sections", () => {
  const created = patchWordCraftConfigToml(null, "en");
  assert.equal(
    created,
    'schema_version = 1\nlanguage = "en"\nshowDiscord = false\nfontDownloadNotice = false\n',
  );

  const existing = [
    "schema_version = 1",
    'language = "en"',
    "showDiscord = true",
    'tab = "Insert"',
    "",
    "[general]",
    'theme = "light"',
  ].join("\n");
  const patched = patchWordCraftConfigToml(existing, "ko");
  assert.match(patched, /^schema_version = 1\nfontDownloadNotice = false\nlanguage = "ko"\nshowDiscord = false\ntab = "Insert"/);
  assert.match(patched, /\[general\]\ntheme = "light"$/);
});

test("installCraftFrameGuards blocks external window.open and external target=_blank clicks, injects CSP, and forwards focus escape keys", () => {
  const hostDom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://worklazy.test/ko/tools/office-editor/app/",
  });
  const frameDom = new JSDOM(
    '<!doctype html><html><head></head><body><a id="ext" target="_blank" href="https://discord.gg/storytold">Discord</a><a id="same" href="/ko/tools/office-editor">Guide</a></body></html>',
    { url: "https://worklazy.test/vendor/wordcraft/0.22.0/?host=parent&lang=ko" },
  );

  const openedCalls: Array<[string, string | undefined, string | undefined]> = [];
  frameDom.window.open = ((url?: string | URL, target?: string, features?: string) => {
    openedCalls.push([String(url ?? ""), target, features]);
    return null;
  }) as typeof frameDom.window.open;

  const restoreWindow = setGlobal("window", hostDom.window);
  try {
    let escapeCount = 0;
    const loadListeners = new Set<() => void>();
    const iframe = {
      src: "/vendor/wordcraft/0.22.0/?host=parent&lang=ko",
      contentWindow: frameDom.window,
      contentDocument: frameDom.window.document,
      addEventListener(type: string, fn: () => void) {
        if (type === "load") loadListeners.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        if (type === "load") loadListeners.delete(fn);
      },
    } as unknown as HTMLIFrameElement;

    const cleanup = installCraftFrameGuards(
      iframe,
      "/vendor/wordcraft/0.22.0/?host=parent&lang=ko",
      () => {
        escapeCount += 1;
      },
    );

    const metas = frameDom.window.document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]');
    assert.equal(metas.length, 1);
    assert.equal(metas[0].getAttribute("content"), CRAFT_META_CSP);
    injectCraftMetaCsp(frameDom.window.document);
    assert.equal(frameDom.window.document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]').length, 1);

    const discordResult = frameDom.window.open("https://discord.gg/invite", "_blank");
    assert.equal(discordResult, null);
    assert.equal(openedCalls.length, 0, "external window.open must be blocked before calling underlying open");

    frameDom.window.open("blob:https://worklazy.test/1234-5678", "_blank");
    assert.equal(openedCalls.length, 1);
    assert.match(openedCalls[0][2] ?? "", /noopener/);
    assert.match(openedCalls[0][2] ?? "", /noreferrer/);

    const extAnchor = frameDom.window.document.getElementById("ext") as HTMLAnchorElement;
    const extClick = new frameDom.window.MouseEvent("click", { bubbles: true, cancelable: true });
    extAnchor.dispatchEvent(extClick);
    assert.equal(extClick.defaultPrevented, true, "external anchor click must be prevented in capture phase");

    const sameAnchor = frameDom.window.document.getElementById("same") as HTMLAnchorElement;
    const sameClick = new frameDom.window.MouseEvent("click", { bubbles: true, cancelable: true });
    sameAnchor.dispatchEvent(sameClick);
    assert.equal(sameClick.defaultPrevented, false, "same-origin anchor click must not be blocked");

    const altShiftH = new frameDom.window.KeyboardEvent("keydown", {
      key: "H",
      code: "KeyH",
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    frameDom.window.document.dispatchEvent(altShiftH);
    assert.equal(altShiftH.defaultPrevented, true);
    assert.equal(escapeCount, 1);

    const ctrlF6 = new frameDom.window.KeyboardEvent("keydown", {
      key: "F6",
      code: "F6",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    frameDom.window.document.dispatchEvent(ctrlF6);
    assert.equal(ctrlF6.defaultPrevented, true);
    assert.equal(escapeCount, 2);

    cleanup();
    assert.equal(loadListeners.size, 0);
  } finally {
    restoreWindow();
    frameDom.window.close();
    hostDom.window.close();
  }
});

test("purgeLegacyOfficeCaches removes only worklazy-office-* caches and preserves unrelated caches", async () => {
  const existing = new Set([
    "worklazy-office-2026-10-07",
    "worklazy-office-legacy",
    "docx-editor-fonts",
    "worklazy-models-v1",
  ]);
  const restoreCaches = setGlobal("caches", {
    keys: async () => [...existing],
    delete: async (key: string) => existing.delete(key),
  });
  try {
    const deleted = await purgeLegacyOfficeCaches();
    assert.deepEqual(deleted, ["worklazy-office-2026-10-07", "worklazy-office-legacy"]);
    assert.deepEqual([...existing], ["docx-editor-fonts", "worklazy-models-v1"]);
  } finally {
    restoreCaches();
  }
});

test("connectCraftOfficeFrame awaits ensureVendorCoiServiceWorker before assigning frame.src and completes ?host=parent round-trip", async () => {
  let releaseCoi!: () => void;
  const coiCalls: Array<[string, string | undefined]> = [];
  const { connectCraftOfficeFrame } = await loadCraftBridgeWithCoiSpy(
    (baseUrl, probeUrl) =>
      new Promise<void>((resolve) => {
        coiCalls.push([baseUrl, probeUrl]);
        releaseCoi = resolve;
      }),
  );

  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://worklazy.test/ko/tools/office-editor/app/",
  });
  const restoreWindow = setGlobal("window", dom.window);
  const storedLocal = new Map<string, string>();
  const restoreLocal = setGlobal("localStorage", {
    getItem: (k: string) => storedLocal.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storedLocal.set(k, v);
    },
  });

  try {
    const sentToFrame: Array<{ payload: Record<string, unknown>; transferCount: number }> = [];
    const progressEvents: Array<{ loadedBytes: number; totalBytes: number }> = [];
    const dirtyEvents: boolean[] = [];
    const externalSaves: Array<{ name: string; byteLength: number; saveAs: boolean }> = [];
    const failedEvents: string[] = [];
    let currentSrc = "";

    const frameWindow = {
      postMessage(payload: Record<string, unknown>, _origin?: string, transfer?: Transferable[]) {
        sentToFrame.push({ payload, transferCount: transfer?.length ?? 0 });
      },
    };

    const frame = {
      get src() {
        return currentSrc;
      },
      set src(value: string) {
        currentSrc = value;
      },
      contentWindow: frameWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement;

    const connectPromise = connectCraftOfficeFrame(frame, {
      app: "wordcraft",
      baseUrl: "/",
      language: "ko",
      onDirty: (dirty) => dirtyEvents.push(dirty),
      onProgress: (info) => progressEvents.push(info),
      onExternalSave: (saved) =>
        externalSaves.push({ name: saved.name, byteLength: saved.bytes.byteLength, saveAs: saved.saveAs }),
      onFailed: (detail) => failedEvents.push(detail),
    });

    assert.deepEqual(coiCalls, [["/", "/vendor/wordcraft/0.22.0/?host=parent&lang=ko"]]);
    assert.equal(frame.src, "", "frame.src must not be assigned before ensureVendorCoiServiceWorker resolves");
    assert.match(storedLocal.get("wordcraft/config.toml") ?? "", /language = "ko"/);

    releaseCoi();
    await waitForCondition(() => frame.src !== "");
    assert.equal(frame.src, "/vendor/wordcraft/0.22.0/?host=parent&lang=ko");

    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameWindow as unknown as Window,
        data: { type: "worklazy:craft-progress", app: "wordcraft", loadedBytes: 16_777_216, totalBytes: 133_267_928 },
      }),
    );
    assert.deepEqual(progressEvents, [{ loadedBytes: 16_777_216, totalBytes: 133_267_928 }]);

    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameWindow as unknown as Window,
        data: { type: "wordcraft:ready", version: "1", appVersion: "0.22.0" },
      }),
    );
    const session = await connectPromise;
    try {
      await session.openFile(new File([sampleDocBytes], "proposal.doc"));
      assert.equal(sentToFrame[0].payload.type, "wordcraft:open");
      assert.equal(sentToFrame[0].payload.name, "proposal.doc");
      assert.equal((sentToFrame[0].payload.bytes as ArrayBuffer).byteLength, sampleDocBytes.byteLength);
      assert.equal(sentToFrame[0].transferCount, 1);

      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: true },
        }),
      );
      assert.deepEqual(dirtyEvents, [true]);

      const savePromise = session.saveBytes();
      const saveCommand = sentToFrame.at(-1)!.payload;
      assert.equal(saveCommand.type, "worklazy:craft-save");
      assert.equal(saveCommand.format, "docx");
      assert.equal(saveCommand.path, "proposal.docx");
      assert.equal(typeof saveCommand.requestId, "string");

      const savedBytes = await buildMinimalOoxmlSaveBuffer("docx", "DOCX_SAVED");
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:save", name: "proposal.docx", saveAs: true, bytes: savedBytes },
        }),
      );
      const saveResult = await savePromise;
      assert.equal(saveResult.name, "proposal.docx");
      assert.equal(saveResult.saveAs, true);
      assert.ok((await readAllXmlFromZip(saveResult.bytes)).includes("DOCX_SAVED"));
      assert.equal(sentToFrame.at(-1)!.payload.type, "wordcraft:saved", "host must acknowledge wordcraft:save with wordcraft:saved");

      const externalBytes = await buildMinimalOoxmlSaveBuffer("docx", "CTRL_S_INSIDE");
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:save", name: "proposal.docx", saveAs: false, bytes: externalBytes },
        }),
      );
      await waitForCondition(() => externalSaves.length === 1);
      assert.deepEqual(externalSaves, [{ name: "proposal.docx", byteLength: externalBytes.byteLength, saveAs: false }]);
      assert.equal(sentToFrame.at(-1)!.payload.type, "wordcraft:saved");

      const invalidRtfSave = session.saveBytes();
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: {
            type: "wordcraft:save",
            name: "proposal.docx",
            saveAs: true,
            bytes: new TextEncoder().encode("{\\rtf1\\ansi leaked rtf}").buffer,
          },
        }),
      );
      await assert.rejects(invalidRtfSave, /office-save-verification-failed/);

      const pdfPromise = session.exportPdf("proposal.pdf");
      const pdfCommand = sentToFrame.at(-1)!.payload;
      assert.equal(pdfCommand.type, "worklazy:craft-export-pdf");
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: {
            type: "wordcraft:save",
            name: "proposal.pdf",
            saveAs: false,
            bytes: Uint8Array.from(new TextEncoder().encode("%PDF-1.7")).buffer,
          },
        }),
      );
      const pdfResult = await pdfPromise;
      assert.equal(pdfResult.name, "proposal.pdf");
      assert.equal(new TextDecoder().decode(pdfResult.bytes), "%PDF-1.7");

      const failingSave = session.saveBytes();
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:failed", error: "save-failed" },
        }),
      );
      await assert.rejects(failingSave, /save-failed/);
      assert.deepEqual(failedEvents, ["save-failed"]);

      const langResult = session.setLanguage("en");
      assert.deepEqual(langResult, { appliedLive: false, requiresReload: true });
      assert.match(storedLocal.get("wordcraft/config.toml") ?? "", /language = "en"/);
    } finally {
      session.close();
    }
  } finally {
    delete (globalThis as Record<string, unknown>).__wlCraftCoiSpy;
    restoreLocal();
    restoreWindow();
    dom.window.close();
  }
});

test("connectCraftOfficeFrame supports DeckCraft command-result transferable saveBytes/exportPdf and GridCraft live language switch", async () => {
  const { connectCraftOfficeFrame } = await loadCraftBridgeWithCoiSpy(async () => {});
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://worklazy.test/ko/tools/office-editor/app/",
  });
  const restoreWindow = setGlobal("window", dom.window);
  try {
    const sentToDeck: Array<Record<string, unknown>> = [];
    const deckWindow = {
      postMessage(payload: Record<string, unknown>) {
        sentToDeck.push(payload);
      },
    };
    const deckFrame = {
      src: "",
      contentWindow: deckWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement;

    const deckPromise = connectCraftOfficeFrame(deckFrame, {
      app: "deckcraft",
      baseUrl: "/",
      language: "ko",
      onDirty: () => {},
    });
    await waitForCondition(() => deckFrame.src !== "");
    assert.equal(deckFrame.src, "/vendor/deckcraft/0.21.0/?host=parent&lang=ko&presenter=false");

    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: deckWindow as unknown as Window,
        data: { type: "deckcraft:ready", version: "1", appVersion: "0.21.0" },
      }),
    );
    const deckSession = await deckPromise;
    await deckSession.openFile(new File([samplePptBytes], "slides.ppt"));

    const pptxSave = deckSession.saveBytes({ format: "pptx", fileName: "slides.ppt" });
    const reqId = sentToDeck.at(-1)!.requestId as string;
    assert.equal(sentToDeck.at(-1)!.format, "pptx");
    assert.equal(sentToDeck.at(-1)!.path, "slides.pptx");
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: deckWindow as unknown as Window,
        data: {
          type: "worklazy:craft-command-result",
          app: "deckcraft",
          requestId: reqId,
          ok: true,
          bytes: await buildMinimalOoxmlSaveBuffer("pptx", "PPTX_OUT_1"),
        },
      }),
    );
    const pptxOut = await pptxSave;
    assert.equal(pptxOut.name, "slides.pptx");
    assert.ok((await readAllXmlFromZip(pptxOut.bytes)).includes("PPTX_OUT_1"));

    // Second consecutive save without explicit format still sends format: "pptx" and rejects .deckcraft ZIP payload.
    const secondSave = deckSession.saveBytes({ fileName: "slides.pptx" });
    const secondCmd = sentToDeck.at(-1)!;
    assert.equal(secondCmd.format, "pptx");
    assert.equal(secondCmd.path, "slides.pptx");
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: deckWindow as unknown as Window,
        data: {
          type: "worklazy:craft-command-result",
          app: "deckcraft",
          requestId: secondCmd.requestId,
          ok: true,
          bytes: await buildDeckcraftArchiveBuffer(),
        },
      }),
    );
    await assert.rejects(secondSave, /office-save-verification-failed/);
    deckSession.close();

    const sentToGrid: Array<Record<string, unknown>> = [];
    const gridWindow = {
      postMessage(payload: Record<string, unknown>) {
        sentToGrid.push(payload);
      },
    };
    const gridFrame = {
      src: "",
      contentWindow: gridWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement;
    const gridPromise = connectCraftOfficeFrame(gridFrame, {
      app: "gridcraft",
      baseUrl: "/",
      language: "ko",
      onDirty: () => {},
    });
    await waitForCondition(() => gridFrame.src !== "");
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: gridWindow as unknown as Window,
        data: { type: "gridcraft:ready", version: "1", appVersion: "0.20.0" },
      }),
    );
    const gridSession = await gridPromise;
    assert.deepEqual(gridSession.setLanguage("en"), { appliedLive: true, requiresReload: false });
    assert.deepEqual(sentToGrid.at(-1), { type: "worklazy:craft-set-lang", lang: "en" });
    gridSession.close();
  } finally {
    delete (globalThis as Record<string, unknown>).__wlCraftCoiSpy;
    restoreWindow();
    dom.window.close();
  }
});

test("connectCraftOfficeFrame forwards Ctrl+S save requests with deduplication and normalizes unsolicited .deckcraft saves to .pptx", async () => {
  const { connectCraftOfficeFrame } = await loadCraftBridgeWithCoiSpy(async () => {});
  const hostDom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://worklazy.test/ko/tools/office-editor/app/",
  });
  const frameDom = new JSDOM("<!doctype html><html><head></head><body><canvas id='deckcraft_canvas'></canvas></body></html>", {
    url: "https://worklazy.test/vendor/deckcraft/0.21.0/?host=parent&lang=ko&presenter=false",
  });
  const restoreWindow = setGlobal("window", hostDom.window);
  try {
    const sentToDeck: Array<Record<string, unknown>> = [];
    const externalSaves: Array<{ name: string; text: string; saveAs: boolean }> = [];
    const failedEvents: string[] = [];
    let saveRequests = 0;

    (frameDom.window as unknown as { postMessage: (payload: Record<string, unknown>) => void }).postMessage = (payload) => {
      sentToDeck.push(payload);
    };

    const loadListeners = new Set<() => void>();
    const deckFrame = {
      src: "",
      contentWindow: frameDom.window,
      contentDocument: frameDom.window.document,
      addEventListener(type: string, fn: () => void) {
        if (type === "load") loadListeners.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        if (type === "load") loadListeners.delete(fn);
      },
    } as unknown as HTMLIFrameElement;

    const connectPromise = connectCraftOfficeFrame(deckFrame, {
      app: "deckcraft",
      baseUrl: "/",
      language: "ko",
      onDirty: () => {},
      onRequestSave: () => {
        saveRequests += 1;
      },
      onExternalSave: (payload) => {
        externalSaves.push({
          name: payload.name,
          text: String(payload.bytes.byteLength),
          saveAs: payload.saveAs,
        });
      },
      onFailed: (detail) => failedEvents.push(detail),
    });

    await waitForCondition(() => deckFrame.src !== "");
    for (const listener of loadListeners) listener();

    hostDom.window.dispatchEvent(
      new hostDom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameDom.window as unknown as Window,
        data: { type: "deckcraft:ready", version: "1", appVersion: "0.21.0" },
      }),
    );
    const session = await connectPromise;

    const ctrlSEvent = new frameDom.window.KeyboardEvent("keydown", {
      key: "s",
      code: "KeyS",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    frameDom.window.document.dispatchEvent(ctrlSEvent);
    assert.equal(ctrlSEvent.defaultPrevented, true);
    assert.equal(saveRequests, 1);

    // Immediate postMessage within 120ms debounce window does not double-fire.
    hostDom.window.dispatchEvent(
      new hostDom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameDom.window as unknown as Window,
        data: { type: "worklazy:craft-request-save", app: "deckcraft" },
      }),
    );
    assert.equal(saveRequests, 1);

    await new Promise((resolve) => setTimeout(resolve, 140));
    hostDom.window.dispatchEvent(
      new hostDom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameDom.window as unknown as Window,
        data: { type: "worklazy:craft-request-save", app: "deckcraft" },
      }),
    );
    assert.equal(saveRequests, 2);

    await session.openFile(new File([samplePptBytes], "legacy-deck.ppt"));

    // Unsolicited .deckcraft ZIP save from internal File > Save menu must NOT leak .deckcraft bytes.
    const deckcraftZipBytes = await buildDeckcraftArchiveBuffer();
    hostDom.window.dispatchEvent(
      new hostDom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameDom.window as unknown as Window,
        data: {
          type: "deckcraft:save",
          name: "Presentation1.deckcraft",
          saveAs: true,
          bytes: deckcraftZipBytes,
        },
      }),
    );
    assert.equal(externalSaves.length, 0, ".deckcraft payload must never reach onExternalSave");
    const normalizeCmd = sentToDeck.at(-1)!;
    assert.equal(normalizeCmd.type, "worklazy:craft-save");
    assert.equal(normalizeCmd.format, "pptx");

    const normalizedPptxBytes = await buildMinimalOoxmlSaveBuffer("pptx", "NORMALIZED_PPTX");
    hostDom.window.dispatchEvent(
      new hostDom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameDom.window as unknown as Window,
        data: {
          type: "worklazy:craft-command-result",
          app: "deckcraft",
          requestId: normalizeCmd.requestId,
          ok: true,
          bytes: normalizedPptxBytes,
        },
      }),
    );
    await waitForCondition(() => externalSaves.length === 1);
    assert.deepEqual(externalSaves, [
      { name: "legacy-deck.pptx", text: String(normalizedPptxBytes.byteLength), saveAs: true },
    ]);

    const sentBeforeDisguisedSave = sentToDeck.length;
    hostDom.window.dispatchEvent(
      new hostDom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameDom.window as unknown as Window,
        data: {
          type: "deckcraft:save",
          name: "legacy-deck.pptx",
          saveAs: false,
          bytes: deckcraftZipBytes,
        },
      }),
    );
    await waitForCondition(
      () => sentToDeck.length > sentBeforeDisguisedSave && sentToDeck.at(-1)?.type === "worklazy:craft-save",
    );
    assert.equal(externalSaves.length, 1, "disguised .deckcraft ZIP must never pass verification");
    const verifyFailCmd = sentToDeck.at(-1)!;
    assert.equal(verifyFailCmd.type, "worklazy:craft-save");
    assert.equal(verifyFailCmd.format, "pptx");
    hostDom.window.dispatchEvent(
      new hostDom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameDom.window as unknown as Window,
        data: {
          type: "worklazy:craft-command-result",
          app: "deckcraft",
          requestId: verifyFailCmd.requestId,
          ok: true,
          bytes: deckcraftZipBytes,
        },
      }),
    );
    await waitForCondition(() => failedEvents.length === 1);
    assert.equal(externalSaves.length, 1);
    assert.deepEqual(failedEvents, ["office-save-verification-failed"]);
    failedEvents.length = 0;

    // When normalization command fails, onFailed("save-failed") is reported without calling onExternalSave.
    const sentBeforeFailNormalize = sentToDeck.length;
    hostDom.window.dispatchEvent(
      new hostDom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameDom.window as unknown as Window,
        data: {
          type: "deckcraft:save",
          name: "Presentation1.deckcraft",
          saveAs: true,
          bytes: new TextEncoder().encode("{}").buffer,
        },
      }),
    );
    await waitForCondition(
      () => sentToDeck.length > sentBeforeFailNormalize && sentToDeck.at(-1)?.type === "worklazy:craft-save",
    );
    const failCmd = sentToDeck.at(-1)!;
    hostDom.window.dispatchEvent(
      new hostDom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameDom.window as unknown as Window,
        data: {
          type: "worklazy:craft-command-result",
          app: "deckcraft",
          requestId: failCmd.requestId,
          ok: false,
          error: "Empty PPTX payload",
        },
      }),
    );
    await waitForCondition(() => failedEvents.length === 1);
    assert.equal(externalSaves.length, 1);
    assert.deepEqual(failedEvents, ["save-failed"]);

    session.close();
  } finally {
    delete (globalThis as Record<string, unknown>).__wlCraftCoiSpy;
    restoreWindow();
    frameDom.window.close();
    hostDom.window.close();
  }
});

test("connectCraftOfficeFrame waits for worklazy:craft-fonts-ready and enforces pre-open and post-open verification", async () => {
  const { connectCraftOfficeFrame } = await loadCraftBridgeWithCoiSpy(async () => {});
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://worklazy.test/ko/tools/office-editor/app/",
  });
  const restoreWindow = setGlobal("window", dom.window);
  try {
    const sent: Array<Record<string, unknown>> = [];
    const frameWindow = {
      postMessage(payload: Record<string, unknown>) {
        sent.push(payload);
      },
    };
    const frame = {
      src: "",
      contentWindow: frameWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement;

    const connectPromise = connectCraftOfficeFrame(frame, {
      app: "deckcraft",
      baseUrl: "/",
      language: "ko",
      onDirty: () => {},
      fontsReadyTimeoutMs: 2_000,
    });
    await waitForCondition(() => frame.src !== "");

    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameWindow as unknown as Window,
        data: { type: "worklazy:craft-bridge-ready", app: "deckcraft", supportsOpenVerify: true },
      }),
    );
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameWindow as unknown as Window,
        data: { type: "deckcraft:ready", version: "1", appVersion: "0.21.0" },
      }),
    );
    const session = await connectPromise;

    // Stage 1 rejection happens before posting anything to the iframe.
    await assert.rejects(
      () => session.openFile(new File(["corrupted-bytes"], "corrupted.ppt")),
      /office-open-failed/,
    );
    assert.equal(sent.length, 0);

    // Valid container waits for worklazy:craft-fonts-ready before sending worklazy:craft-open-verify.
    let openSettled = false;
    const openPromise = session.openFile(new File([samplePptBytes], "deck.ppt")).then(() => {
      openSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(sent.length, 0, "open-verify must wait until Korean font registration finishes");

    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameWindow as unknown as Window,
        data: { type: "worklazy:craft-fonts-ready", app: "deckcraft" },
      }),
    );
    await waitForCondition(() => sent.length === 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, "worklazy:craft-open-verify");
    assert.equal(sent[0].name, "deck.ppt");
    assert.equal(openSettled, false);

    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameWindow as unknown as Window,
        data: {
          type: "worklazy:craft-command-result",
          app: "deckcraft",
          requestId: sent[0].requestId,
          ok: true,
        },
      }),
    );
    await openPromise;
    assert.equal(openSettled, true);

    // Stage 2 engine rejection surfaces office-open-failed instead of false success.
    const sentBeforeFailOpen = sent.length;
    const failingOpen = session.openFile(new File([samplePptBytes], "engine-fail.ppt"));
    await waitForCondition(() => sent.length > sentBeforeFailOpen);
    const failVerifyCmd = sent.at(-1)!;
    assert.equal(failVerifyCmd.type, "worklazy:craft-open-verify");
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameWindow as unknown as Window,
        data: {
          type: "worklazy:craft-command-result",
          app: "deckcraft",
          requestId: failVerifyCmd.requestId,
          ok: false,
          error: "office-open-failed",
        },
      }),
    );
    await assert.rejects(failingOpen, /office-open-failed/);

    session.close();
  } finally {
    delete (globalThis as Record<string, unknown>).__wlCraftCoiSpy;
    restoreWindow();
    dom.window.close();
  }
});

test("connectCraftOfficeFrame preserves post-snapshot dirty state across async OOXML verification for saveBytes and onExternalSave", async () => {
  const { connectCraftOfficeFrame } = await loadCraftBridgeWithCoiSpy(async () => {});
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://worklazy.test/ko/tools/office-editor/app/",
  });
  const restoreWindow = setGlobal("window", dom.window);
  const restoreLocal = setGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {},
  });

  try {
    const sentToFrame: Array<Record<string, unknown>> = [];
    const externalSaves: Array<{
      name: string;
      verified?: boolean;
      dirtyAfterSnapshot?: boolean;
    }> = [];
    let currentDirty = false;
    const dirtyTransitions: boolean[] = [];

    const frameWindow = {
      postMessage(payload: Record<string, unknown>) {
        sentToFrame.push(payload);
      },
    };
    const frame = {
      src: "",
      contentWindow: frameWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement;

    const connectPromise = connectCraftOfficeFrame(frame, {
      app: "wordcraft",
      baseUrl: "/",
      language: "ko",
      onDirty: (dirty) => {
        currentDirty = dirty;
        dirtyTransitions.push(dirty);
      },
      onExternalSave: (payload) => {
        externalSaves.push({
          name: payload.name,
          verified: payload.verified,
          dirtyAfterSnapshot: payload.dirtyAfterSnapshot,
        });
      },
    });
    await waitForCondition(() => frame.src !== "");
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameWindow as unknown as Window,
        data: { type: "wordcraft:ready", version: "1", appVersion: "0.22.0" },
      }),
    );
    const session = await connectPromise;

    try {
      await session.openFile(new File([sampleDocBytes], "draft.doc"));
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: true },
        }),
      );
      assert.equal(currentDirty, true);

      const cleanSavePromise = session.saveBytes();
      const cleanBytes = await buildMinimalOoxmlSaveBuffer("docx", "CLEAN_SAVE");
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:save", name: "draft.docx", saveAs: true, bytes: cleanBytes },
        }),
      );
      assert.notEqual(
        sentToFrame.at(-1)?.type,
        "wordcraft:saved",
        "wordcraft:saved must not be sent before async OOXML verification completes",
      );
      const cleanSaved = await cleanSavePromise;
      assert.equal(cleanSaved.verified, true);
      assert.equal(cleanSaved.dirtyAfterSnapshot, false);
      assert.equal(sentToFrame.at(-1)?.type, "wordcraft:saved");

      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: false },
        }),
      );
      assert.equal(currentDirty, false);

      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: true },
        }),
      );
      assert.equal(currentDirty, true);

      const saveWithDirtyMsg = session.saveBytes();
      const raceBytes1 = await buildMinimalOoxmlSaveBuffer("docx", "RACE_SAVE_1");
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:save", name: "draft.docx", saveAs: true, bytes: raceBytes1 },
        }),
      );
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: true },
        }),
      );
      const raceSaved1 = await saveWithDirtyMsg;
      assert.equal(raceSaved1.verified, true);
      assert.equal(raceSaved1.dirtyAfterSnapshot, true);
      assert.deepEqual(sentToFrame.at(-1), { type: "wordcraft:saved", dirtyAfterSnapshot: true });

      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: false },
        }),
      );
      assert.equal(currentDirty, true, "delayed stale dirty:false after saved ACK must not clear post-snapshot dirty state");

      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: false },
        }),
      );
      assert.equal(currentDirty, false, "subsequent normal dirty:false (e.g. undo) must pass through once saved ACK guard is consumed");

      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: true },
        }),
      );
      assert.equal(currentDirty, true);

      const saveWithEditActivity = session.saveBytes();
      const raceBytes2 = await buildMinimalOoxmlSaveBuffer("docx", "RACE_SAVE_2");
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:save", name: "draft.docx", saveAs: true, bytes: raceBytes2 },
        }),
      );
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "worklazy:craft-edit-activity", app: "wordcraft" },
        }),
      );
      const raceSaved2 = await saveWithEditActivity;
      assert.equal(raceSaved2.verified, true);
      assert.equal(raceSaved2.dirtyAfterSnapshot, true);
      assert.deepEqual(sentToFrame.at(-1), { type: "wordcraft:saved", dirtyAfterSnapshot: true });

      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: false },
        }),
      );
      assert.equal(currentDirty, true, "edit activity during saveBytes must block stale dirty:false from saved ACK");

      const extBytes1 = await buildMinimalOoxmlSaveBuffer("docx", "EXT_RACE_1");
      const ackCountBeforeExt1 = sentToFrame.filter((m) => m.type === "wordcraft:saved").length;
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:save", name: "draft.docx", saveAs: false, bytes: extBytes1 },
        }),
      );
      assert.equal(
        sentToFrame.filter((m) => m.type === "wordcraft:saved").length,
        ackCountBeforeExt1,
        "unsolicited wordcraft:save must not be acknowledged before verification",
      );
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: true },
        }),
      );
      await waitForCondition(() => externalSaves.length === 1);
      assert.deepEqual(externalSaves[0], {
        name: "draft.docx",
        verified: true,
        dirtyAfterSnapshot: true,
      });
      assert.deepEqual(sentToFrame.at(-1), { type: "wordcraft:saved", dirtyAfterSnapshot: true });
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: false },
        }),
      );
      assert.equal(currentDirty, true);

      const extBytes2 = await buildMinimalOoxmlSaveBuffer("docx", "EXT_RACE_2");
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:save", name: "draft.docx", saveAs: false, bytes: extBytes2 },
        }),
      );
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "worklazy:craft-edit-activity", app: "wordcraft" },
        }),
      );
      await waitForCondition(() => externalSaves.length === 2);
      assert.deepEqual(externalSaves[1], {
        name: "draft.docx",
        verified: true,
        dirtyAfterSnapshot: true,
      });
      assert.deepEqual(sentToFrame.at(-1), { type: "wordcraft:saved", dirtyAfterSnapshot: true });
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: false },
        }),
      );
      assert.equal(currentDirty, true);
      assert.ok(dirtyTransitions.length >= 4);
    } finally {
      session.close();
    }
  } finally {
    delete (globalThis as Record<string, unknown>).__wlCraftCoiSpy;
    restoreLocal();
    restoreWindow();
    dom.window.close();
  }
});

test("connectCraftOfficeFrame withholds saved acknowledgement and preserves dirty state when OOXML verification fails", async () => {
  const { connectCraftOfficeFrame } = await loadCraftBridgeWithCoiSpy(async () => {});
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://worklazy.test/ko/tools/office-editor/app/",
  });
  const restoreWindow = setGlobal("window", dom.window);
  const restoreLocal = setGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {},
  });

  try {
    const sentToFrame: Array<Record<string, unknown>> = [];
    const externalSaves: CraftSavePayload[] = [];
    const failedEvents: string[] = [];
    let currentDirty = false;

    const frameWindow = {
      postMessage(payload: Record<string, unknown>) {
        sentToFrame.push(payload);
      },
    };
    const frame = {
      src: "",
      contentWindow: frameWindow,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as HTMLIFrameElement;

    const connectPromise = connectCraftOfficeFrame(frame, {
      app: "wordcraft",
      baseUrl: "/",
      language: "ko",
      onDirty: (dirty) => {
        currentDirty = dirty;
      },
      onExternalSave: (payload) => {
        externalSaves.push(payload);
      },
      onFailed: (detail) => {
        failedEvents.push(detail);
      },
    });
    await waitForCondition(() => frame.src !== "");
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        origin: "https://worklazy.test",
        source: frameWindow as unknown as Window,
        data: { type: "wordcraft:ready", version: "1", appVersion: "0.22.0" },
      }),
    );
    const session = await connectPromise;

    try {
      await session.openFile(new File([sampleDocBytes], "verify-fail.doc"));
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: { type: "wordcraft:dirty", dirty: true },
        }),
      );
      assert.equal(currentDirty, true);

      const invalidZipBytes = await buildDeckcraftArchiveBuffer();
      const badSaveBytes = session.saveBytes();
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: {
            type: "wordcraft:save",
            name: "verify-fail.docx",
            saveAs: true,
            bytes: invalidZipBytes,
          },
        }),
      );
      await assert.rejects(badSaveBytes, /office-save-verification-failed/);
      assert.equal(
        sentToFrame.some((m) => m.type === "wordcraft:saved"),
        false,
        "failed saveBytes verification must never send wordcraft:saved",
      );
      assert.equal(currentDirty, true);

      const sentCountBeforeExt = sentToFrame.length;
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: {
            type: "wordcraft:save",
            name: "verify-fail.docx",
            saveAs: false,
            bytes: invalidZipBytes,
          },
        }),
      );
      await waitForCondition(
        () => sentToFrame.length > sentCountBeforeExt && sentToFrame.at(-1)?.type === "worklazy:craft-save",
      );
      assert.equal(
        sentToFrame.some((m) => m.type === "wordcraft:saved"),
        false,
        "failed initial external save verification must not send wordcraft:saved",
      );
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          origin: "https://worklazy.test",
          source: frameWindow as unknown as Window,
          data: {
            type: "wordcraft:save",
            name: "verify-fail.docx",
            saveAs: true,
            bytes: invalidZipBytes,
          },
        }),
      );
      await waitForCondition(() => failedEvents.length === 1);
      assert.deepEqual(failedEvents, ["office-save-verification-failed"]);
      assert.equal(externalSaves.length, 0);
      assert.equal(
        sentToFrame.some((m) => m.type === "wordcraft:saved"),
        false,
        "failed normalized external save verification must never send wordcraft:saved",
      );
      assert.equal(currentDirty, true);
    } finally {
      session.close();
    }
  } finally {
    delete (globalThis as Record<string, unknown>).__wlCraftCoiSpy;
    restoreLocal();
    restoreWindow();
    dom.window.close();
  }
});
