import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { chunkFileToParts } from "./lib/chunk-asset.mjs";

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(import.meta.dirname, "..");
const packageJson = JSON.parse(await fs.readFile(path.join(projectRoot, "package.json"), "utf8"));
const coreVersion = packageJson.dependencies?.["@rhwp/core"];
const editorVersion = packageJson.dependencies?.["@rhwp/editor"];

if (!/^\d+\.\d+\.\d+$/.test(coreVersion) || coreVersion !== editorVersion) {
  throw new Error("@rhwp/core와 @rhwp/editor는 동일한 정확한 버전으로 고정되어야 합니다.");
}

const version = coreVersion;
const tag = `v${version}`;
const upstreamCommit = "c5208776a4d6c53eb228ad240a5253f79934eb19";
const upstreamUrl = "https://github.com/edwardkim/rhwp.git";
const withoutHwpCtrl = process.env.RHWP_WITHOUT_HWPCTRL !== "0";
const suppliedSource = process.env.RHWP_SOURCE_DIR ? path.resolve(process.env.RHWP_SOURCE_DIR) : undefined;
const temporaryRoot = suppliedSource ? undefined : await fs.mkdtemp(path.join(os.tmpdir(), `worklazy-rhwp-${version}-`));
const sourceRoot = suppliedSource ?? path.join(temporaryRoot, "source");

try {
  const [installedCoreVersion, installedEditorVersion] = await Promise.all([
    readInstalledPackageVersion("@rhwp/core"),
    readInstalledPackageVersion("@rhwp/editor"),
  ]);
  if (installedCoreVersion !== version || installedEditorVersion !== version) {
    throw new Error(`설치된 rhwp 패키지가 목표 버전과 다릅니다: core=${installedCoreVersion}, editor=${installedEditorVersion}, expected=${version}`);
  }

  if (!suppliedSource) {
    await run("git", ["clone", "--filter=blob:none", "--depth", "1", "--branch", tag, "--sparse", upstreamUrl, sourceRoot]);
    const sparsePaths = ["rhwp-studio", "rhwp-shared", "src/renderer", "npm/editor", "vendor/npm/ajv", "assets/fonts", "assets/logo"];
    if (!withoutHwpCtrl) sparsePaths.push("npm/hwpctrl-ocx");
    await run("git", ["-C", sourceRoot, "sparse-checkout", "set", ...sparsePaths]);
  }

  const studioRoot = path.join(sourceRoot, "rhwp-studio");
  const studioPackage = JSON.parse(await fs.readFile(path.join(studioRoot, "package.json"), "utf8"));
  if (studioPackage.version !== version) {
    throw new Error(`공식 Studio 버전(${studioPackage.version})과 프로젝트 버전(${version})이 다릅니다.`);
  }

  const { stdout: commitOutput } = await execFileAsync("git", ["-C", sourceRoot, "rev-parse", "HEAD"], { encoding: "utf8" });
  const commit = commitOutput.trim();
  const { stdout: tagCommitOutput } = await execFileAsync("git", ["-C", sourceRoot, "rev-list", "-n", "1", tag], { encoding: "utf8" });
  if (commit !== upstreamCommit || commit !== tagCommitOutput.trim()) throw new Error(`${tag}의 정확한 커밋이 checkout되지 않았습니다.`);

  // Build the pinned upstream with a reviewed local UI patch. Refuse unrelated
  // tracked edits in a supplied source checkout; never overwrite a reference.
  const patchPath = path.join(projectRoot, "scripts", "rhwp-worklazy.patch");
  const patch = await fs.readFile(patchPath);
  const { stdout: sourceDiff } = await execFileAsync("git", ["-C", sourceRoot, "diff", "HEAD", "--binary"], { encoding: "utf8" });
  if (sourceDiff && sourceDiff !== patch.toString("utf8")) throw new Error("rhwp source contains unrelated tracked edits; use a clean pinned source.");
  if (!sourceDiff) {
    await run("git", ["-C", sourceRoot, "apply", "--check", patchPath]);
    await run("git", ["-C", sourceRoot, "apply", patchPath]);
  }
  const localPatch = { path: "scripts/rhwp-worklazy.patch", sha256: createHash("sha256").update(patch).digest("hex") };

  const corePackageRoot = path.join(projectRoot, "node_modules", "@rhwp", "core");
  const wasmFiles = ["rhwp.js", "rhwp_bg.wasm", "rhwp.d.ts", "rhwp_bg.wasm.d.ts"];
  await fs.mkdir(path.join(sourceRoot, "pkg"), { recursive: true });
  for (const fileName of wasmFiles) {
    await fs.copyFile(path.join(corePackageRoot, fileName), path.join(sourceRoot, "pkg", fileName));
  }
  await patchStudioWasmLoader(path.join(sourceRoot, "pkg", "rhwp.js"));

  if (!(await exists(path.join(studioRoot, "node_modules")))) {
    await run("npm", ["ci", "--ignore-scripts"], { cwd: studioRoot });
  }
  await run("npx", ["vite", "build", "--base=./"], {
    cwd: studioRoot,
    env: {
      ...process.env,
      RHWP_DISABLE_EXTERNAL_WEBFONTS: "1",
      RHWP_WITHOUT_AI: "1",
      RHWP_WITHOUT_HWPCTRL: withoutHwpCtrl ? "1" : "0",
    },
  });

  const outputRoot = path.join(projectRoot, "public", "vendor", "rhwp-studio", version);
  await fs.rm(outputRoot, { recursive: true, force: true });
  await fs.mkdir(path.dirname(outputRoot), { recursive: true });
  await fs.cp(path.join(studioRoot, "dist"), outputRoot, { recursive: true, dereference: true });

  for (const fileName of ["rhwp.js", "rhwp_bg.wasm", "rhwp.d.ts", "rhwp_bg.wasm.d.ts"]) {
    await fs.rm(path.join(outputRoot, fileName), { force: true });
  }
  const singleWasmFiles = await findSingleWasmFiles(outputRoot);
  if (singleWasmFiles.length) {
    throw new Error(`rhwp Studio 출력에 단일 WASM 파일이 남아 있습니다: ${singleWasmFiles.join(", ")}`);
  }

  const removedPwaFiles = await removePwaArtifacts(outputRoot);
  const remainingPwaFiles = await findPwaArtifacts(outputRoot);
  if (remainingPwaFiles.length) {
    throw new Error(`rhwp Studio PWA 파일이 남아 있습니다: ${remainingPwaFiles.join(", ")}`);
  }

  const contentSecurityPolicy = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' blob:",
    "worker-src 'self' blob:",
    "frame-src 'self' blob:",
    "media-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

  const indexPath = path.join(outputRoot, "index.html");
  let indexHtml = await fs.readFile(indexPath, "utf8");
  indexHtml = indexHtml
    .replace(/<link rel="manifest"[^>]*>/g, "")
    .replace(/<script id="vite-plugin-pwa:register-sw"[^>]*><\/script>/g, "")
    .replace("<head>", `<head>\n  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy}">\n  <meta name="rhwp-version" content="${version}">`);
  await fs.writeFile(indexPath, indexHtml);

  const printPath = path.join(outputRoot, "print.html");
  let printHtml = await fs.readFile(printPath, "utf8");
  printHtml = printHtml.replace("<head>", `<head>\n  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:">`);
  await fs.writeFile(printPath, printHtml);

  await fs.copyFile(path.join(sourceRoot, "LICENSE"), path.join(outputRoot, "LICENSE.rhwp.txt"));
  await fs.copyFile(path.join(sourceRoot, "THIRD_PARTY_LICENSES.md"), path.join(outputRoot, "THIRD_PARTY_LICENSES.md"));

  // The WASM package ships additional font, PDF decoder and color-management
  // notices (including original PDFs). Preserve the full published directory.
  await fs.cp(path.join(corePackageRoot, "notices"), path.join(outputRoot, "notices"), { recursive: true });

  const wasmOutputDir = path.join(outputRoot, "wasm");
  await fs.mkdir(wasmOutputDir, { recursive: true });
  await fs.copyFile(path.join(corePackageRoot, "rhwp_bg.wasm"), path.join(wasmOutputDir, "rhwp_bg.wasm"));
  const chunkManifest = await chunkFileToParts(path.join(wasmOutputDir, "rhwp_bg.wasm"), { mimeType: "application/wasm" });
  const remainingSingleWasmFiles = await findSingleWasmFiles(outputRoot);
  if (remainingSingleWasmFiles.length) {
    throw new Error(`rhwp Studio 출력에 단일 WASM 파일이 남아 있습니다: ${remainingSingleWasmFiles.join(", ")}`);
  }

  const files = await describeFiles(outputRoot, new Set(["rhwp-vendor.json"]));
  const manifest = {
    name: "rhwp-studio",
    version,
    upstream: upstreamUrl.replace(/\.git$/, ""),
    tag,
    commit,
    localPatch,
    packages: { "@rhwp/core": coreVersion, "@rhwp/editor": editorVersion },
    externalWebFonts: false,
    withoutAi: true,
    withoutHwpCtrl,
    networkPolicy: "same-origin-only",
    files,
  };
  await fs.writeFile(path.join(outputRoot, "rhwp-vendor.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const totalBytes = Object.values(files).reduce((sum, file) => sum + file.bytes, 0);
  console.log(`Vendored rhwp Studio ${version} (${commit.slice(0, 12)}) → ${path.relative(projectRoot, outputRoot)}`);
  console.log(`Snapshot: ${Object.keys(files).length} files, ${totalBytes} bytes; removed ${removedPwaFiles.length} PWA files; withoutHwpCtrl=${withoutHwpCtrl}`);
  console.log(`Chunked WASM: ${chunkManifest.parts.length} parts, ${chunkManifest.totalBytes} bytes, sha256=${chunkManifest.sha256}`);
} finally {
  if (temporaryRoot) await fs.rm(temporaryRoot, { recursive: true, force: true });
}

async function patchStudioWasmLoader(pkgRhwpJsPath) {
  const source = await fs.readFile(pkgRhwpJsPath, "utf8");
  const defaultLoader = `    if (module_or_path === undefined) {
        module_or_path = new URL('rhwp_bg.wasm', import.meta.url);
    }`;
  const matches = source.split(defaultLoader).length - 1;
  if (matches !== 1) {
    throw new Error(`pkg/rhwp.js의 기본 WASM 로더 매칭이 ${matches}회입니다(정확히 1회 필요).`);
  }
  const chunkedLoader = `    const __worklazyLoadChunkedRhwpWasm = async () => {
        const manifestUrl = typeof document !== "undefined" && document.baseURI
            ? new URL("./wasm/rhwp_bg.wasm.parts.json", document.baseURI).href
            : new URL("../wasm/rhwp_bg.wasm.parts.json", self.location.href).href;
        const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
        const manifestResponse = await fetch(manifestUrl);
        if (!manifestResponse.ok) throw new Error("failed to fetch chunked Wasm manifest: " + manifestResponse.status);
        const manifest = await manifestResponse.json();
        if (!manifest || manifest.schemaVersion !== 1 || !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes <= 0 || !/^[0-9a-f]{64}$/.test(manifest.sha256 ?? "") || !Array.isArray(manifest.parts) || manifest.parts.length === 0) {
            throw new Error("invalid chunked Wasm manifest");
        }
        let declaredBytes = 0;
        for (const part of manifest.parts) {
            if (!part || typeof part.file !== "string" || !part.file || part.file.includes("/") || part.file.includes("\\\\") || part.file.includes("..") || !Number.isSafeInteger(part.bytes) || part.bytes <= 0 || !/^[0-9a-f]{64}$/.test(part.sha256 ?? "")) {
                throw new Error("invalid chunked Wasm manifest part");
            }
            declaredBytes += part.bytes;
        }
        if (declaredBytes !== manifest.totalBytes) throw new Error("chunked Wasm manifest byte sum mismatch");
        const bytes = new Uint8Array(manifest.totalBytes);
        let offset = 0;
        for (const part of manifest.parts) {
            const response = await fetch(new URL(part.file, manifestUrl).href);
            if (!response.ok) throw new Error("failed to fetch chunked Wasm part " + part.file + ": " + response.status);
            const reader = response.body.getReader();
            let loaded = 0;
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || value.byteLength === 0) continue;
                if (loaded + value.byteLength > part.bytes || offset + value.byteLength > manifest.totalBytes) {
                    throw new Error("chunked Wasm part " + part.file + " exceeds declared size");
                }
                bytes.set(value, offset);
                offset += value.byteLength;
                loaded += value.byteLength;
            }
            if (loaded !== part.bytes) throw new Error("chunked Wasm part " + part.file + " truncated");
            const partDigest = await crypto.subtle.digest("SHA-256", bytes.subarray(offset - loaded, offset));
            if (hex(partDigest) !== part.sha256) throw new Error("chunked Wasm part " + part.file + " SHA-256 mismatch");
        }
        if (offset !== manifest.totalBytes) throw new Error("chunked Wasm total byte mismatch");
        const totalDigest = await crypto.subtle.digest("SHA-256", bytes);
        if (hex(totalDigest) !== manifest.sha256) throw new Error("chunked Wasm SHA-256 mismatch");
        return bytes;
    };
    if (module_or_path === undefined) {
        module_or_path = __worklazyLoadChunkedRhwpWasm();
    }`;
  await fs.writeFile(pkgRhwpJsPath, source.replace(defaultLoader, chunkedLoader));
}

async function run(command, args, options = {}) {
  const result = await execFileAsync(command, args, { ...options, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readInstalledPackageVersion(packageName) {
  const packagePath = path.join(projectRoot, "node_modules", ...packageName.split("/"), "package.json");
  const installedPackage = JSON.parse(await fs.readFile(packagePath, "utf8"));
  return installedPackage.version;
}

function isPwaArtifact(fileName) {
  return fileName === "registerSW.js"
    || fileName === "sw.js"
    || fileName === "manifest.webmanifest"
    || /^workbox-.*\.js$/.test(fileName);
}

async function findPwaArtifacts(root) {
  const matches = [];
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      if (entry.isFile() && isPwaArtifact(entry.name)) {
        matches.push(path.relative(root, absolute).split(path.sep).join("/"));
      }
    }
  };
  await visit(root);
  return matches.sort((left, right) => left.localeCompare(right));
}

async function findSingleWasmFiles(root) {
  const matches = [];
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      if (entry.isFile() && /(^|\/)rhwp_bg[^/]*\.wasm$/i.test(entry.name)) {
        matches.push(path.relative(root, absolute).split(path.sep).join("/"));
      }
    }
  };
  await visit(root);
  return matches.sort((left, right) => left.localeCompare(right));
}

async function removePwaArtifacts(root) {
  const matches = await findPwaArtifacts(root);
  await Promise.all(matches.map((relative) => fs.rm(path.join(root, relative), { force: true })));
  return matches;
}

async function describeFiles(root, excludedNames) {
  const result = {};
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (excludedNames.has(relative)) continue;
      if (entry.isDirectory()) await visit(absolute);
      if (entry.isFile()) {
        const bytes = await fs.readFile(absolute);
        result[relative] = {
          bytes: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
      }
    }
  };
  await visit(root);
  return result;
}
