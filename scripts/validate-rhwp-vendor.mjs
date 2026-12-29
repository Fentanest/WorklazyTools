import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "..");
const packageJson = JSON.parse(await fs.readFile(path.join(projectRoot, "package.json"), "utf8"));
const version = packageJson.dependencies?.["@rhwp/core"];
if (!version || version !== packageJson.dependencies?.["@rhwp/editor"]) {
  throw new Error("rhwp core/editor 버전 고정이 일치하지 않습니다.");
}
const clientConfig = await fs.readFile(path.join(projectRoot, "src", "config", "rhwp.ts"), "utf8");
if (!clientConfig.includes(`RHWP_VERSION = "${version}"`)) throw new Error("화면의 rhwp 버전 표기와 패키지 버전이 일치하지 않습니다.");

const vendorRoot = path.join(projectRoot, "public", "vendor", "rhwp-studio", version);
const manifest = JSON.parse(await fs.readFile(path.join(vendorRoot, "rhwp-vendor.json"), "utf8"));
if (manifest.version !== version || manifest.tag !== `v${version}`) throw new Error("rhwp vendor 버전 메타데이터가 일치하지 않습니다.");
if (manifest.commit !== "c5208776a4d6c53eb228ad240a5253f79934eb19") throw new Error("rhwp vendor 커밋 메타데이터가 올바르지 않습니다.");
if (manifest.packages?.["@rhwp/core"] !== version || manifest.packages?.["@rhwp/editor"] !== version) throw new Error("rhwp vendor 패키지 버전이 일치하지 않습니다.");
if (manifest.externalWebFonts !== false || manifest.withoutHwpCtrl !== true || manifest.withoutAi !== true || manifest.networkPolicy !== "same-origin-only") throw new Error("rhwp vendor 네트워크/플러그인 격리 설정이 누락되었습니다.");

const localPatchPath = "scripts/rhwp-worklazy.patch";
const localPatchHash = createHash("sha256").update(await fs.readFile(path.join(projectRoot, localPatchPath))).digest("hex");
if (manifest.localPatch?.path !== localPatchPath || manifest.localPatch?.sha256 !== localPatchHash) throw new Error("rhwp local UI patch provenance is missing or out of date.");

const indexHtml = await fs.readFile(path.join(vendorRoot, "index.html"), "utf8");
if (!indexHtml.includes("Content-Security-Policy") || !indexHtml.includes(`name="rhwp-version" content="${version}"`)) throw new Error("rhwp Studio CSP 또는 버전 표기가 누락되었습니다.");
if (/vite-plugin-pwa:register-sw|rel="manifest"|edwardkim\.github\.io/i.test(indexHtml)) throw new Error("rhwp Studio에 외부/PWA 런타임 의존이 남아 있습니다.");

const expectedFiles = manifest.files;
if (!expectedFiles || Array.isArray(expectedFiles) || typeof expectedFiles !== "object") {
  throw new Error("rhwp vendor manifest 파일 목록이 올바르지 않습니다.");
}
const actualFiles = await listFiles(vendorRoot, new Set(["rhwp-vendor.json"]));
const expectedPaths = Object.keys(expectedFiles).sort((left, right) => left.localeCompare(right));
const actualPaths = actualFiles.sort((left, right) => left.localeCompare(right));
const missing = expectedPaths.filter((relative) => !actualPaths.includes(relative));
const unexpected = actualPaths.filter((relative) => !expectedPaths.includes(relative));
if (missing.length || unexpected.length) {
  throw new Error(`rhwp vendor 파일 집합이 manifest와 다릅니다: missing=[${missing.join(", ")}], unexpected=[${unexpected.join(", ")}]`);
}

const rawWasmFiles = actualPaths.filter((relative) => /(^|\/)rhwp_bg[^/]*\.wasm$/i.test(relative));
if (rawWasmFiles.length) throw new Error(`rhwp vendor에 원시 WASM 파일이 남아 있습니다: ${rawWasmFiles.join(", ")}`);
if (expectedPaths.includes("wasm/rhwp_bg.wasm.parts.json")) {
  await validateChunkedWasm(vendorRoot, path.join(vendorRoot, "wasm", "rhwp_bg.wasm.parts.json"), projectRoot);
}

const pwaFiles = actualPaths.filter((relative) => isPwaArtifact(path.posix.basename(relative)));
if (pwaFiles.length) throw new Error(`rhwp Studio PWA 파일이 남아 있습니다: ${pwaFiles.join(", ")}`);
const studioPluginFiles = actualPaths.filter((relative) => /(^|\/)studio-plugin-[^/]+\.js$/.test(relative));
if (studioPluginFiles.length) throw new Error(`rhwp Studio에 HwpCtrl 플러그인 청크가 남아 있습니다: ${studioPluginFiles.join(", ")}`);

const aiFiles = actualPaths.filter((relative) => /(^|\/)(?:ai[-/]|(?:anthropic|claude|openai|gemini|transform-json-schema)[-./])/i.test(relative));
if (aiFiles.length) throw new Error(`rhwp Studio에 AI 플러그인/SDK 청크가 남아 있습니다: ${aiFiles.join(", ")}`);
let scannedRuntimeFiles = 0;

for (const relative of expectedPaths) {
  if (path.posix.isAbsolute(relative) || relative.split("/").includes("..")) {
    throw new Error(`rhwp vendor manifest에 안전하지 않은 경로가 있습니다: ${relative}`);
  }
  const expected = expectedFiles[relative];
  if (!expected || !Number.isSafeInteger(expected.bytes) || expected.bytes < 0 || !/^[0-9a-f]{64}$/.test(expected.sha256 ?? "")) {
    throw new Error(`rhwp vendor manifest 파일 메타데이터가 올바르지 않습니다: ${relative}`);
  }
  const bytes = await fs.readFile(path.join(vendorRoot, relative));
  // Inspect output bytes, independently of build flags and manifest hashes.
  // These are implementation/provider markers, not translated catalog labels.
  if (/\.(?:[cm]?js|css|html|json|map)$/i.test(relative)) {
    scannedRuntimeFiles += 1;
    if (/@anthropic-ai\/sdk|api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com|anthropic-version|x-stainless-|ai-panel|ai-settings-dialog|ai-unlock-dialog/i.test(bytes.toString("utf8"))) {
      throw new Error(`rhwp Studio에 AI 플러그인/SDK 또는 외부 AI API가 남아 있습니다: ${relative}`);
    }
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (bytes.byteLength !== expected.bytes) throw new Error(`rhwp vendor 파일 크기가 다릅니다: ${relative}`);
  if (actual !== expected.sha256) throw new Error(`rhwp vendor 파일 해시가 다릅니다: ${relative}`);
}

const totalBytes = Object.values(expectedFiles).reduce((sum, file) => sum + file.bytes, 0);
console.log(`rhwp Studio ${version} vendor validation passed (${expectedPaths.length} files, ${totalBytes} bytes; ${scannedRuntimeFiles} runtime files scanned, AI artifacts=0).`);

function isPwaArtifact(fileName) {
  return fileName === "registerSW.js"
    || fileName === "sw.js"
    || fileName === "manifest.webmanifest"
    || /^workbox-.*\.js$/.test(fileName);
}

async function validateChunkedWasm(vendorRoot, manifestPath, projectRoot) {
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("rhwp WASM 조각 manifest가 올바르지 않습니다.");
  }
  if (manifest.schemaVersion !== 1 || manifest.originalName !== "rhwp_bg.wasm") {
    throw new Error("rhwp WASM 조각 manifest 스키마가 올바르지 않습니다.");
  }
  if (!Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes <= 0 || !/^[0-9a-f]{64}$/.test(manifest.sha256 ?? "")) {
    throw new Error("rhwp WASM 조각 manifest 크기 또는 해시가 올바르지 않습니다.");
  }
  if (!Array.isArray(manifest.parts) || manifest.parts.length === 0) {
    throw new Error("rhwp WASM 조각 manifest에 조각이 없습니다.");
  }

  const maxPartBytes = 24 * 1024 * 1024;
  const totalHash = createHash("sha256");
  let assembledBytes = 0;
  for (const [index, part] of manifest.parts.entries()) {
    if (!part || typeof part.file !== "string" || !part.file || part.file.includes("/") || part.file.includes("\\") || part.file.includes("..") || !Number.isSafeInteger(part.bytes) || part.bytes <= 0 || !/^[0-9a-f]{64}$/.test(part.sha256 ?? "")) {
      throw new Error(`rhwp WASM 조각 manifest의 ${index}번 조각 메타데이터가 올바르지 않습니다.`);
    }
    if (part.bytes > maxPartBytes) throw new Error(`rhwp WASM 조각이 24 MiB를 초과합니다: ${part.file}`);
    const bytes = await fs.readFile(path.join(vendorRoot, "wasm", part.file));
    if (bytes.byteLength !== part.bytes) throw new Error(`rhwp WASM 조각 크기가 다릅니다: ${part.file}`);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== part.sha256) throw new Error(`rhwp WASM 조각 해시가 다릅니다: ${part.file}`);
    totalHash.update(bytes);
    assembledBytes += bytes.byteLength;
  }
  if (assembledBytes !== manifest.totalBytes || totalHash.digest("hex") !== manifest.sha256) {
    throw new Error("rhwp WASM 조각을 연결한 전체 크기 또는 해시가 manifest와 다릅니다.");
  }

  const coreWasmPath = path.join(projectRoot, "node_modules", "@rhwp", "core", "rhwp_bg.wasm");
  let coreWasmBytes;
  try {
    coreWasmBytes = await fs.readFile(coreWasmPath);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (coreWasmBytes.byteLength !== manifest.totalBytes || createHash("sha256").update(coreWasmBytes).digest("hex") !== manifest.sha256) {
    throw new Error("설치된 @rhwp/core WASM과 rhwp WASM 조각 manifest가 일치하지 않습니다.");
  }
}

async function listFiles(root, excludedNames) {
  const result = [];
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (excludedNames.has(relative)) continue;
      if (entry.isDirectory()) await visit(absolute);
      if (entry.isFile()) result.push(relative);
    }
  };
  await visit(root);
  return result;
}
