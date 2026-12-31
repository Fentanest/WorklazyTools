import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import path from "node:path";
import { chunkFileToParts } from "./lib/chunk-asset.mjs";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const publicVendorRoot = path.join(projectRoot, "public", "vendor");

await copyPyodide();
await import("./vendor-bento-pymupdf.mjs");
await import("./vendor-markitdown.mjs");
await copyTesseract();
await copySharedAudioRuntime();
await fs.rm(path.join(publicVendorRoot, "video-studio"), { recursive: true, force: true });
await fs.rm(path.join(projectRoot, "public", "tools", "video-studio"), { recursive: true, force: true });

async function copyPyodide() {
  const source = path.join(projectRoot, "node_modules", "pyodide");
  const packageMetadata = JSON.parse(await fs.readFile(path.join(source, "package.json"), "utf8"));
  const declaredVersion = JSON.parse(await fs.readFile(path.join(projectRoot, "package.json"), "utf8")).dependencies?.pyodide;
  if (!packageMetadata.version || packageMetadata.version !== declaredVersion) {
    throw new Error(`Pyodide version mismatch: package.json=${declaredVersion ?? "missing"}, installed=${packageMetadata.version ?? "missing"}`);
  }
  const destination = path.join(publicVendorRoot, "pyodide", packageMetadata.version);
  await fs.rm(destination, { recursive: true, force: true });
  await fs.mkdir(destination, { recursive: true });
  await Promise.all([
    "pyodide-lock.json",
    "pyodide.asm.js",
    "pyodide.asm.wasm",
    "pyodide.mjs",
    "python_stdlib.zip",
  ].map((fileName) => fs.copyFile(path.join(source, fileName), path.join(destination, fileName))));
}

async function copyTesseract() {
  const destination = path.join(publicVendorRoot, "tesseract", "7.0.0");
  const coreSource = path.join(projectRoot, "node_modules", "tesseract.js-core");
  await fs.rm(destination, { recursive: true, force: true });
  await fs.mkdir(path.join(destination, "core"), { recursive: true });
  await fs.mkdir(path.join(destination, "lang"), { recursive: true });

  await fs.copyFile(
    path.join(projectRoot, "node_modules", "tesseract.js", "dist", "worker.min.js"),
    path.join(destination, "worker.min.js"),
  );
  const coreFiles = (await fs.readdir(coreSource)).filter((fileName) => /^tesseract-core.*\.wasm\.js$/.test(fileName));
  await Promise.all(coreFiles.map((fileName) => fs.copyFile(path.join(coreSource, fileName), path.join(destination, "core", fileName))));
  await Promise.all(["eng", "kor"].map((language) => fs.copyFile(
    path.join(projectRoot, "node_modules", "@tesseract.js-data", language, "4.0.0_best_int", `${language}.traineddata.gz`),
    path.join(destination, "lang", `${language}.traineddata.gz`),
  )));
}

async function copySharedAudioRuntime() {
  const destination = path.join(publicVendorRoot, "ffmpeg-audio");
  const workerSource = path.join(projectRoot, "node_modules", "@ffmpeg", "ffmpeg", "dist", "esm");
  const coreSource = path.join(projectRoot, "node_modules", "@ffmpeg", "core", "dist", "esm");
  const singleDirectory = path.join(destination, "single");
  await fs.rm(singleDirectory, { recursive: true, force: true });
  await fs.mkdir(singleDirectory, { recursive: true });
  await Promise.all([
    ["worker.js", "ffmpeg-worker.js"], ["const.js", "const.js"], ["errors.js", "errors.js"],
  ].map(([source, target]) => fs.copyFile(path.join(workerSource, source), path.join(destination, target))));
  await Promise.all(["ffmpeg-core.js", "ffmpeg-core.wasm"].map((name) => fs.copyFile(path.join(coreSource, name), path.join(singleDirectory, name))));
  await chunkFileToParts(path.join(singleDirectory, "ffmpeg-core.wasm"), { mimeType: "application/wasm" });
}

await copyPdfJsAssets();

async function copyPdfJsAssets() {
  const source = path.join(projectRoot, "node_modules", "pdfjs-dist");
  const packageMetadata = JSON.parse(await fs.readFile(path.join(source, "package.json"), "utf8"));
  const destination = path.join(publicVendorRoot, "pdfjs", packageMetadata.version);
  await fs.rm(destination, { recursive: true, force: true });
  
  await fs.cp(path.join(source, "cmaps"), path.join(destination, "cmaps"), { recursive: true });
  await fs.cp(path.join(source, "standard_fonts"), path.join(destination, "standard_fonts"), { recursive: true });
  await fs.cp(path.join(source, "wasm"), path.join(destination, "wasm"), { recursive: true });
  await fs.cp(path.join(source, "image_decoders"), path.join(destination, "image_decoders"), { recursive: true });
}

// Expected hashes were committed from lock-integrity-verified ORT 1.31.1, not learned here.
await copyBackgroundRemovalRuntimes();
async function copyBackgroundRemovalRuntimes() {
  const { createHash } = await import('node:crypto');
  const manifest = JSON.parse(await fs.readFile(path.join(projectRoot, 'src/features/image-studio/bgRemoval/model.manifest.json'), 'utf8'));
  const lock = JSON.parse(await fs.readFile(path.join(projectRoot, 'package-lock.json'), 'utf8'));
  const installed = JSON.parse(await fs.readFile(path.join(projectRoot, 'node_modules/onnxruntime-web/package.json'), 'utf8'));
  const selected = manifest.runtimes.filter(asset => process.env.BG_REMOVAL_MODELS !== 'person' || asset.id === 'wasm');
  const destination = path.join(projectRoot, 'public/vendor/onnxruntime-web', manifest.ortVersion);
  await fs.rm(destination, { recursive: true, force: true });
  await fs.mkdir(destination, { recursive: true });
  for (const asset of selected) {
    if (installed.version !== manifest.ortVersion || lock.packages['node_modules/onnxruntime-web'].integrity !== asset.packageIntegrity)
      throw new Error('ORT package version/integrity contract changed');
    const bytes = await fs.readFile(path.join(projectRoot, 'node_modules/onnxruntime-web/dist', asset.file));
    if (bytes.length !== asset.bytes || createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
      throw new Error(`Pinned ORT runtime mismatch: ${asset.file}`);
    const target = path.join(projectRoot, 'public', asset.url);
    await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes);
    if (asset.parts?.length) {
      const generated = await chunkFileToParts(target, { mimeType: 'application/wasm' });
      if (generated.parts.length !== asset.parts.length) throw new Error(`Pinned ORT chunk parts mismatch: ${asset.file}`);
      for (let index = 0; index < asset.parts.length; index += 1) {
        const expected = asset.parts[index];
        const actual = generated.parts[index];
        if (actual.file !== expected.file || actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256)
          throw new Error(`Pinned ORT chunk parts mismatch: ${asset.file}`);
      }
    }
  }
}
