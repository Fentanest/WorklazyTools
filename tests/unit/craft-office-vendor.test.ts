import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";

import { chunkFileToParts } from "../../scripts/lib/chunk-asset.mjs";
import { patchIndexHtml, readArchive } from "../../scripts/vendor-craft-office.mjs";
import {
  validateCraftLocalArchive,
  validateCraftOfficeManifest,
} from "../../scripts/validate-craft-office-vendor.mjs";

function makeApp(appKey: string, version: string) {
  const wasmName = `${appKey}_wasm_bg.wasm`;
  const sha8 = "0123abcd";
  return {
    version,
    displayName: appKey === "wordcraft" ? "WordCraft" : appKey === "gridcraft" ? "GridCraft" : "DeckCraft",
    outputDir: `public/vendor/${appKey}/${version}`,
    archive: {
      fileName: `${appKey}-web-${version}.zip`,
      url: `https://example.invalid/${appKey}-web-${version}.zip`,
      cachePath: `.cache/craft-office/${appKey}/${version}/${appKey}-web-${version}.zip`,
      prefix: `${appKey}-web-${version}/`,
      bytes: 1024,
      sha256: "b".repeat(64),
    },
    chunkedWasm: {
      originalName: wasmName,
      bytes: 512,
      sha256: "c".repeat(64),
      partCount: 1,
    },
    files: {
      "index.html": { bytes: 128, sha256: "d".repeat(64), source: "patched" },
      [`${wasmName}.parts.json`]: { bytes: 256, sha256: "e".repeat(64), source: "chunked" },
      [`${wasmName}.${sha8}.part-00`]: { bytes: 512, sha256: "c".repeat(64), source: "chunked" },
    },
  };
}

function makeManifest() {
  return {
    schema: 1,
    apps: {
      wordcraft: makeApp("wordcraft", "0.22.0"),
      gridcraft: makeApp("gridcraft", "0.20.0"),
      deckcraft: makeApp("deckcraft", "0.21.0"),
    },
  };
}

test("validateCraftOfficeManifest accepts a safe localPartsManifest path", () => {
  const manifest = makeManifest();
  manifest.apps.wordcraft.archive.localPartsManifest = "vendor/wordcraft/0.22.0-worklazy.1/wordcraft-web-0.22.0.zip.parts.json";
  assert.doesNotThrow(() => validateCraftOfficeManifest(manifest));
});

test("validateCraftOfficeManifest rejects traversal and non-.parts.json localPartsManifest", () => {
  const traversal = makeManifest();
  traversal.apps.wordcraft.archive.localPartsManifest = "../evil.parts.json";
  assert.throws(() => validateCraftOfficeManifest(traversal), /localPartsManifest path is unsafe/);

  const wrongExtension = makeManifest();
  wrongExtension.apps.wordcraft.archive.localPartsManifest = "vendor/wordcraft/archive.zip";
  assert.throws(() => validateCraftOfficeManifest(wrongExtension), /must end with \.parts\.json/);
});

test("validateCraftLocalArchive and readArchive assemble and verify local parts without network", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "craft-vendor-test-"));
  const originalFetch = globalThis.fetch;
  try {
    const zip = new JSZip();
    zip.file("payload.txt", "craft archive payload ".repeat(64));
    const zipBytes = Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
    const archiveDir = path.join(tmpRoot, "vendor", "wordcraft");
    await fs.mkdir(archiveDir, { recursive: true });
    const archivePath = path.join(archiveDir, "wordcraft-web-0.22.0.zip");
    await fs.writeFile(archivePath, zipBytes);
    const manifest = await chunkFileToParts(archivePath, {
      maxPartBytes: 512,
      mimeType: "application/zip",
    });
    assert.ok(manifest.parts.length > 1);

    const app = {
      archive: {
        fileName: "wordcraft-web-0.22.0.zip",
        localPartsManifest: "vendor/wordcraft/wordcraft-web-0.22.0.zip.parts.json",
        bytes: zipBytes.byteLength,
        sha256: createHash("sha256").update(zipBytes).digest("hex"),
      },
    };

    const verified = await validateCraftLocalArchive("wordcraft", app, tmpRoot);
    assert.ok(verified);
    assert.equal(verified.partFiles.length, manifest.parts.length);

    globalThis.fetch = (async () => {
      throw new Error("network fetch must not be used for local parts");
    }) as typeof fetch;
    const assembled = await readArchive("wordcraft", app, tmpRoot);
    assert.ok(assembled.equals(zipBytes));

    const firstPart = verified.partFiles[0];
    const tampered = Buffer.from(await fs.readFile(firstPart));
    tampered[0] ^= 0xff;
    await fs.writeFile(firstPart, tampered);
    await assert.rejects(() => readArchive("wordcraft", app, tmpRoot), /sha256 mismatch/);
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

function makeIndexHtml(appKey: string, displayName: string, wasmName: string): Buffer {
  return Buffer.from(
    [
      "<!DOCTYPE html>",
      "<html>",
      "<head>",
      "<style>body { margin: 0; }</style>",
      `<link rel="preload" href="./${wasmName}" as="fetch">`,
      "</head>",
      "<body>",
      `<div id="${appKey}_loading">Loading ${displayName}&hellip;</div>`,
      `<script type="module">`,
      `import init, * as bindings from './${appKey}_wasm.js';`,
      `const wasm = await init({ module_or_path: './${wasmName}' });`,
      `window.wasmBindings = bindings;`,
      `dispatchEvent(new CustomEvent("TrunkApplicationStarted", {detail: {wasm}}));`,
      `</script>`,
      "</body>",
      "</html>",
    ].join("\n"),
    "utf8",
  );
}

test("patchIndexHtml runs DeckCraft font.rescan before font fetch and again after font.add", () => {
  const app = {
    displayName: "DeckCraft",
    chunkedWasm: { originalName: "deckcraft_wasm_bg.wasm" },
  };
  const patched = patchIndexHtml(
    makeIndexHtml("deckcraft", "DeckCraft", "deckcraft_wasm_bg.wasm"),
    "deckcraft",
    app,
  ).toString("utf8");
  const rescanToken = 'await api.execute("font.rescan", {}).catch(() => null);';
  const firstRescan = patched.indexOf(rescanToken);
  const fetchIndex = patched.indexOf("const fontRes = await fetch(fontUrl);");
  const fontAddIndex = patched.indexOf('await api.execute("font.add", payload);');
  const secondRescan = patched.indexOf(rescanToken, firstRescan + rescanToken.length);
  assert.ok(firstRescan >= 0 && secondRescan > firstRescan);
  assert.ok(secondRescan !== -1);
  assert.ok(patched.indexOf(rescanToken, secondRescan + rescanToken.length) === -1);
  assert.ok(firstRescan < fetchIndex);
  assert.ok(fetchIndex < fontAddIndex);
  assert.ok(fontAddIndex < secondRescan);

  const wordcraftPatched = patchIndexHtml(
    makeIndexHtml("wordcraft", "WordCraft", "wordcraft_wasm_bg.wasm"),
    "wordcraft",
    { displayName: "WordCraft", chunkedWasm: { originalName: "wordcraft_wasm_bg.wasm" } },
  ).toString("utf8");
  assert.ok(wordcraftPatched.includes('name: "NanumGothic-Regular.ttf"'));

  const trunk022Html = Buffer.from(
    [
      "<!DOCTYPE html>",
      "<html>",
      "<head>",
      "<style>body { margin: 0; }</style>",
      `<link rel="preload" href="./wordcraft-web-9fd4b75a4e055104_bg.wasm" as="fetch">`,
      "</head>",
      "<body>",
      `<div id="wordcraft_loading">Loading WordCraft&hellip;</div>`,
      `<script type="module">`,
      `import init, * as bindings from './wordcraft-web-b70350333a4402ba.js';`,
      `window.wasmBindings = bindings;`,
      `let wasm;`,
      `try {`,
      `    wasm = await init({ module_or_path: './wordcraft-web-9fd4b75a4e055104_bg.wasm' });`,
      `} catch (error) {`,
      `    dispatchEvent(new CustomEvent("TrunkApplicationStartupFailed", {detail: {error}}));`,
      `    throw error;`,
      `}`,
      `dispatchEvent(new CustomEvent("TrunkApplicationStarted", {detail: {wasm}}));`,
      `</script>`,
      "</body>",
      "</html>",
    ].join("\n"),
    "utf8",
  );
  const patched022 = patchIndexHtml(trunk022Html, "wordcraft", {
    displayName: "WordCraft",
    chunkedWasm: { originalName: "wordcraft-web-9fd4b75a4e055104_bg.wasm" },
  }).toString("utf8");
  assert.ok(patched022.includes("import init, * as bindings from './wordcraft-web-b70350333a4402ba.js';"));
  assert.ok(patched022.includes('const wasmBase = "./wordcraft-web-9fd4b75a4e055104_bg.wasm";'));
});
