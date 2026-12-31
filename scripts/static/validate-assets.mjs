import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { verifyChunkedAssetManifest } from "../lib/chunk-asset.mjs";

export async function loadAndValidateRuntimeContracts() {
  const { VIDEO_STUDIO_PUBLIC, COMPARISON_PORT_PUBLIC, COMPARISON_TOOL_IDS } = await import("../../src/app/publicServiceConfig.mjs");

  const comparisonPublication=JSON.parse(await fs.readFile('dist/comparison-publication.json','utf8'));
  if(comparisonPublication.enabled!==COMPARISON_PORT_PUBLIC)throw new Error('Comparison publication flag differs from built artifact.');
  if(!COMPARISON_PORT_PUBLIC){const sitemap=await fs.readFile('dist/sitemap.xml','utf8');for(const id of COMPARISON_TOOL_IDS)if(sitemap.includes(`/tools/${id}/`))throw new Error('Unpublished comparison route in sitemap.');}
  const pyodideVersion = JSON.parse(await fs.readFile("node_modules/pyodide/package.json", "utf8")).version;
  const packageJson = JSON.parse(await fs.readFile("package.json", "utf8"));
  // The Markdown worker has no network fallback: every selected wheel must ship.
  const markdownRoot = path.join("dist", "vendor", "markitdown", "0.1.8");
  const markdownManifest = JSON.parse(await fs.readFile(path.join(markdownRoot, "manifest.json"), "utf8"));
  const markdownContract = JSON.parse(await fs.readFile("scripts/markitdown-assets.json", "utf8"));
  if (markdownManifest.version !== markdownContract.markitdownVersion || markdownManifest.pyodideVersion !== pyodideVersion) throw new Error("MarkItDown runtime version mismatch");
  const bundle = await fs.readFile(path.join(markdownRoot, "converters.zip"));
  if (bundle.length !== markdownManifest.bundle.bytes || createHash("sha256").update(bundle).digest("hex") !== markdownManifest.bundle.sha256) throw new Error("MarkItDown converter bundle integrity failure");
  for (const entry of markdownManifest.pyodideFiles) {
    const file = await fs.readFile(path.join("dist", "vendor", "pyodide", pyodideVersion, entry.file));
    if (file.length !== entry.bytes || createHash("sha256").update(file).digest("hex") !== entry.sha256) throw new Error(`Missing or damaged local Python dependency: ${entry.name}`);
  }
  for (const wheel of markdownContract.wheels) {
    if (!markdownManifest.upstream.some(entry => entry.name === wheel.name && entry.version === wheel.version && entry.sha256 === wheel.sha256)) throw new Error(`MarkItDown upstream pin mismatch: ${wheel.name}`);
  }
  const rhwpCoreVersion = packageJson.dependencies?.["@rhwp/core"];
  const rhwpEditorVersion = packageJson.dependencies?.["@rhwp/editor"];
  if (!rhwpCoreVersion || rhwpCoreVersion !== rhwpEditorVersion) throw new Error("Pinned rhwp core/editor versions do not match.");
  const stickerManifest = JSON.parse(await fs.readFile("src/features/image-studio/stickers.manifest.json", "utf8"));
  return { VIDEO_STUDIO_PUBLIC, COMPARISON_PORT_PUBLIC, COMPARISON_TOOL_IDS, pyodideVersion, rhwpCoreVersion, rhwpEditorVersion, stickerManifest };
}

export async function validatePinnedAssets({
  stickerManifest,
  rhwpCoreVersion,
  rhwpEditorVersion,
  pyodideVersion,
  VIDEO_STUDIO_PUBLIC,
  COMPARISON_PORT_PUBLIC,
  ads,
  appAds,
  robots,
  sitemap,
  notFound,
}) {
  const [cname, worklazyLicense, thirdPartyLicenses, favicon, logo, manifestText, serviceWorker, installIcon180, installIcon192, installIcon512, socialImage, koreanSocialImage] = await Promise.all([
    fs.readFile("dist/CNAME", "utf8"),
    fs.readFile("dist/legal/worklazy-license.txt", "utf8"),
    fs.readFile("dist/legal/third-party-licenses.txt", "utf8"),
    fs.readFile("dist/icon.svg", "utf8"),
    fs.readFile("dist/logo.svg", "utf8"),
    fs.readFile("dist/site.webmanifest", "utf8"),
    fs.readFile("dist/service-worker.js", "utf8"),
    fs.stat("dist/icon-180.png"),
    fs.stat("dist/icon-192.png"),
    fs.stat("dist/icon-512.png"),
    fs.readFile("dist/social/worklazy-tools-share.png"),
    fs.readFile("dist/social/worklazy-tools-share-ko.png"),
  ]);
  const [pyodideModule, pyodideWasm, ocrWorker, ocrEnglish, ocrKorean] = await Promise.all([
    fs.stat(`dist/vendor/pyodide/${pyodideVersion}/pyodide.mjs`),
    fs.stat(`dist/vendor/pyodide/${pyodideVersion}/pyodide.asm.wasm`),
    fs.stat("dist/vendor/tesseract/7.0.0/worker.min.js"),
    fs.stat("dist/vendor/tesseract/7.0.0/lang/eng.traineddata.gz"),
    fs.stat("dist/vendor/tesseract/7.0.0/lang/kor.traineddata.gz"),
  ]);
  const [audioCore, audioWorker] = await Promise.all([
    verifyChunkedAssetManifest("dist/vendor/ffmpeg-audio/single/ffmpeg-core.wasm.parts.json"),
    fs.stat("dist/vendor/ffmpeg-audio/ffmpeg-worker.js"),
  ]);
  if (audioCore.totalBytes < 30_000_000 || audioWorker.size < 1_000) throw new Error("Shared Audio Studio FFmpeg runtime is incomplete.");
  const officeAssets = [
    ["soffice.js", 858124, "5143e5354f470b87f86ba272bcfef857bd13e6f07b59666e48a7ccb89643cd77"],
    ["soffice.data.js.metadata", 215180, "5d9d909d0b9b38443c0f19704032d0fc12d654f6c9c24c2c3b237739c4848ae3"],
    ["NanumGothic-Regular.ttf", 2054744, "76f45ef4a6bcff344c837c95a7dcc26e017e38b5846d5ae0cdcb5b86be2e2d31"],
    ["NanumGothic-OFL.txt", 4534, "eeacf16032901d0ed0456876ec77b8f0fda6b3fecec7d972f8543eb602e6c30f"],
  ];
  for (const [name, expectedSize, expectedHash] of officeAssets) {
    const filePath = path.join("dist", "vendor", "zetaoffice", "2026-10-07", name);
    const bytes = await fs.readFile(filePath);
    if (bytes.length !== expectedSize || createHash("sha256").update(bytes).digest("hex") !== expectedHash) {
      throw new Error(`Pinned office asset verification failed in static output: ${name}`);
    }
  }
  const sharedNanumAssets = [
    ["NanumGothic-Regular.ttf", 2054744, "76f45ef4a6bcff344c837c95a7dcc26e017e38b5846d5ae0cdcb5b86be2e2d31"],
    ["NanumGothic-OFL.txt", 4534, "eeacf16032901d0ed0456876ec77b8f0fda6b3fecec7d972f8543eb602e6c30f"],
  ];
  for (const [name, expectedSize, expectedHash] of sharedNanumAssets) {
    const filePath = path.join("dist", "vendor", "fonts", "nanumgothic", name);
    const bytes = await fs.readFile(filePath);
    if (bytes.length !== expectedSize || createHash("sha256").update(bytes).digest("hex") !== expectedHash) {
      throw new Error(`Pinned shared NanumGothic font verification failed in static output: ${name}`);
    }
  }
  for (const [name, expectedSize, expectedHash] of [
    ["soffice.wasm.parts.json", 161667499, "9ebd9a487e849a24b9c69f843ebdb451709c27b7722c010e36846433474a5bd4"],
    ["soffice.data.parts.json", 99520604, "3dab0a5448e599dccc1b1e69f4f86ea9eb30777c3f1ed7b9c386a5f4163e361c"],
  ]) {
    await verifyChunkedAssetManifest(path.join("dist", "vendor", "zetaoffice", "2026-10-07", name), {
      expectedBytes: expectedSize,
      expectedSha256: expectedHash,
    });
  }
  const converterRoot = path.join("dist", "vendor", "libreoffice-converter", "2.3.1");
  for (const [name, expectedUncompressedSha256] of [
    ["soffice.wasm.gz.parts.json", "2d23fd5845e169e16e3979db37ba11aefa77e474c6db38815531800a63a3c5d5"],
    ["soffice.data.gz.parts.json", "c837ad74b017f5226eb5d027f7c2dcbff913eea2eb762e875f875ca992f57a3e"],
  ]) {
    const verified = await verifyChunkedAssetManifest(path.join(converterRoot, name), { verifyUncompressedSha256: true });
    if (!verified.manifest.uncompressedSha256) throw new Error(`LibreOffice chunked asset missing uncompressed hash: ${name}`);
    if (verified.manifest.uncompressedSha256 !== expectedUncompressedSha256) {
      throw new Error(`LibreOffice uncompressed asset hash mismatch: ${name}`);
    }
  }
  const backgroundManifest = JSON.parse(await fs.readFile("src/features/image-studio/bgRemoval/model.manifest.json", "utf8"));
  for (const asset of [...backgroundManifest.models, ...backgroundManifest.runtimes]) {
    if (!asset.parts?.length) continue;
    const verified = await verifyChunkedAssetManifest(path.join("dist", `${asset.url}.parts.json`), {
      expectedBytes: asset.bytes,
      expectedSha256: asset.sha256,
    });
    if (verified.manifest.parts.length !== asset.parts.length) throw new Error(`Chunked asset parts contract mismatch: ${asset.id}`);
    for (const [index, expected] of asset.parts.entries()) {
      const actual = verified.manifest.parts[index];
      if (actual.file !== expected.file || actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
        throw new Error(`Chunked asset part mismatch: ${asset.id}`);
      }
    }
  }
  const qrLabelAssets = [
    ["NotoSansKR-Regular.otf", 4644748, "69975a0ac8472717870aefeab0a4d52739308d90856b9955313b2ad5e0148d68"],
    ["OFL.txt", 4301, "6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2"],
  ];
  for (const [name, expectedSize, expectedHash] of qrLabelAssets) {
    const filePath = path.join("dist", "vendor", "qr-label-font", "noto-cjk-sans-2.004", name);
    const bytes = await fs.readFile(filePath);
    if (bytes.length !== expectedSize || createHash("sha256").update(bytes).digest("hex") !== expectedHash) {
      throw new Error(`Pinned QR label font verification failed in static output: ${name}`);
    }
  }
  if (stickerManifest.vendor !== "Twemoji" || stickerManifest.version !== "17.0.3" || stickerManifest.commit !== "b6b55fef1e8636b540a6d016a4729ca8cdf2e60b"
    || stickerManifest.curationLimit !== 120 || stickerManifest.assets.length !== 112 || stickerManifest.assets.length > stickerManifest.curationLimit) {
    throw new Error("The Image Studio sticker manifest version or curation limit is invalid.");
  }
  const stickerOutputRoot = path.join("dist", "vendor", "emoji", stickerManifest.version);
  for (const asset of [...stickerManifest.assets, stickerManifest.license]) {
    const bytes = await fs.readFile(path.join(stickerOutputRoot, asset.file));
    if (bytes.length !== asset.bytes || createHash("sha256").update(bytes).digest("hex") !== asset.sha256) {
      throw new Error(`Pinned Image Studio sticker verification failed in static output: ${asset.file}`);
    }
  }
  const [sourceStickerManifest, outputStickerManifest] = await Promise.all([
    fs.readFile("src/features/image-studio/stickers.manifest.json"),
    fs.readFile(path.join(stickerOutputRoot, "manifest.json")),
  ]);
  if (!sourceStickerManifest.equals(outputStickerManifest)) throw new Error("The emitted Image Studio sticker manifest does not match its source.");
  const [officeThread, officeThreadSource, officeAssetsSource] = await Promise.all([
    fs.readFile(path.join("dist", "vendor", "zetaoffice", "2026-10-07", "office_thread.js")),
    fs.readFile(path.join("src", "features", "office-editor", "office_thread.js")),
    fs.readFile(path.join("src", "features", "office-editor", "officeAssets.ts"), "utf8"),
  ]);
  const officeThreadSizeMatch = officeAssetsSource.match(/\{\s*name:\s*["']office_thread\.js["'],\s*size:\s*(\d+)\s*\}/);
  const expectedOfficeThreadSize = officeThreadSizeMatch ? Number(officeThreadSizeMatch[1]) : NaN;
  if (!Number.isSafeInteger(expectedOfficeThreadSize) || expectedOfficeThreadSize <= 0
    || officeThread.length !== expectedOfficeThreadSize
    || !officeThread.equals(officeThreadSource)) {
    throw new Error("The pinned office command bridge is missing or does not match officeAssets.ts and the current source.");
  }
  const isolatedWorkerRoutes = [
    ["tools", "office-editor", "app"],
    ["tools", "excel-merger", "xls-preserve"],
    ...(COMPARISON_PORT_PUBLIC ? [["tools", "document-compare", "page-view"]] : []),
  ];
  for (const language of ["ko", "en"]) {
    for (const isolatedRoute of isolatedWorkerRoutes) {
      const officeIsolationPath = path.join("dist", language, ...isolatedRoute, "coi-serviceworker.js");
      const [officeIsolationWorker, officeIsolationText] = await Promise.all([fs.stat(officeIsolationPath), fs.readFile(officeIsolationPath, "utf8")]);
      if (officeIsolationWorker.size < 1_000 || !officeIsolationText.includes("caches.match(request)")
        || !officeIsolationText.includes("vendor\\/libreoffice-converter") || !officeIsolationText.includes("vendor\\/zetaoffice")
        || !officeIsolationText.includes("worklazy_coi_reload:") || !officeIsolationText.includes("sessionStorage")) {
        throw new Error(`${language}/${isolatedRoute.join("/")} is missing its document-scoped preparation and asset-cache behavior.`);
      }
    }
  }
  if (VIDEO_STUDIO_PUBLIC) {
  const videoWorkerFiles = await fs.readdir("dist/tools/video-studio/workers");
  for (const requiredWorker of ["video.worker-", "video-probe.worker-", "video-zip.worker-", "videoStream.worker-", "videoHybridAudio.worker-"]) {
    if (!videoWorkerFiles.some((name) => name.startsWith(requiredWorker))) {
      throw new Error(`Video worker is missing from the shared workers path: ${requiredWorker}`);
    }
  }
  // One shared worker bundle and the single-core FFmpeg runtime are shared with Audio Studio. No
  // localized runtime/worker copies or COI worker may ship.
  for (const forbidden of [
    "dist/tools/video-studio/runtime",
    "dist/tools/video-studio/coi-serviceworker.js",
    "dist/vendor/video-studio",
  ]) {
    if (await fs.stat(forbidden).then(() => true, () => false)) throw new Error(`Retired video runtime duplicate remains: ${forbidden}`);
  }
  for (const language of ["ko", "en"]) {
    const localizedVideoRoot = path.join("dist", language, "tools", "video-studio");
    for (const forbidden of ["runtime", "workers", "coi-serviceworker.js"]) {
      if (await fs.stat(path.join(localizedVideoRoot, forbidden)).then(() => true, () => false)) {
        throw new Error(`${language} video page must not ship duplicated ${forbidden}.`);
      }
    }
    const localizedHtml = await fs.readFile(path.join(localizedVideoRoot, "index.html"), "utf8");
    if (!localizedHtml.includes('rel="canonical"') || !localizedHtml.includes('name="google-adsense-account"')) {
      throw new Error(`${language} video page is missing its standard public page metadata.`);
    }
  }
  const sharedAudioCore = await verifyChunkedAssetManifest("dist/vendor/ffmpeg-audio/single/ffmpeg-core.wasm.parts.json");
  if (sharedAudioCore.totalBytes < 30_000_000) throw new Error("Shared FFmpeg single-core runtime is incomplete for Video Studio.");
  } else {
    for (const root of ["dist/tools/video-studio", "dist/ko/tools/video-studio", "dist/en/tools/video-studio"]) {
      if (await fs.stat(root).then(() => true, () => false)) throw new Error(`Unpublished video output remains: ${root}`);
    }
  }
  const assetFiles = await fs.readdir("dist/assets");
  const applicationJavaScript = (await Promise.all(
    assetFiles.filter((name) => name.endsWith(".js")).map((name) => fs.readFile(path.join("dist/assets", name), "utf8")),
  )).join("\n");

  if (!ads.includes("pub-8940087269746960")) throw new Error("ads.txt publisher ID is missing.");
  if (!appAds.includes("pub-8940087269746960")) throw new Error("app-ads.txt publisher ID is missing.");
  if (cname.trim() !== "worklazy.net") throw new Error("CNAME does not point to worklazy.net.");
  if (!worklazyLicense.includes("All rights reserved")) throw new Error("Worklazy proprietary license is missing.");
  if (!thirdPartyLicenses.includes("@ffmpeg/core ") || !thirdPartyLicenses.includes("coi-serviceworker")
    || !thirdPartyLicenses.includes(`@rhwp/core ${rhwpCoreVersion}`) || !thirdPartyLicenses.includes(`@rhwp/editor ${rhwpEditorVersion}`)
    || !thirdPartyLicenses.includes("ZetaOffice / LibreOffice") || !thirdPartyLicenses.includes("zetajs") || !thirdPartyLicenses.includes("JSDoc legacy Word reader")
    || !thirdPartyLicenses.includes("@docx-editor.dev") || !thirdPartyLicenses.includes("@ironcalc")
    || !thirdPartyLicenses.includes("PPTist 2.0.0") || !thirdPartyLicenses.includes("AGPL-3.0")
    || !thirdPartyLicenses.includes("Twemoji graphics 17.0.3") || !thirdPartyLicenses.includes("Attribution 4.0 International")
    || !thirdPartyLicenses.includes("Noto Sans KR label font") || !thirdPartyLicenses.includes("PhotoCraft 0.25.0")) throw new Error("Third-party license bundle is incomplete.");
  if (!favicon.includes("facet-4") || !logo.includes("Worklazy")) throw new Error("Worklazy favicon or logo is missing from the build.");
  const manifest = JSON.parse(manifestText);
  if (manifest.display !== "standalone" || manifest.scope !== "./" || manifest.start_url !== "./"
    || !manifest.icons?.some((icon) => icon.sizes === "192x192") || !manifest.icons?.some((icon) => icon.sizes === "512x512")) {
    throw new Error("The installable web app manifest is incomplete.");
  }
  if (!serviceWorker.includes('addEventListener("install"') || !serviceWorker.includes('addEventListener("fetch"')
    || !serviceWorker.includes('Cross-Origin-Embedder-Policy') || !serviceWorker.includes('Cross-Origin-Opener-Policy')
    || !serviceWorker.includes('Cross-Origin-Resource-Policy') || !serviceWorker.includes('vendor\\/zetaoffice')
    || !serviceWorker.includes('tools\\/document-compare\\/page-view') || !serviceWorker.includes('vendor\\/libreoffice-converter')
    || serviceWorker.includes('document-compare\\/results')
    || !serviceWorker.includes('event.request.destination === "worker"') || !serviceWorker.includes('event.request.destination === "sharedworker"')
    || installIcon180.size < 5_000 || installIcon192.size < 5_000 || installIcon512.size < 10_000) {
    throw new Error("The mobile web app service worker or install icons are incomplete.");
  }
  if (socialImage.length < 10_000 || koreanSocialImage.length < 10_000) throw new Error("A localized social preview image is missing or unexpectedly small.");
  if (pyodideModule.size < 10_000 || pyodideWasm.size < 5_000_000) throw new Error("Self-hosted Pyodide runtime is incomplete.");
  if (ocrWorker.size < 50_000 || ocrEnglish.size < 1_000_000 || ocrKorean.size < 1_000_000) throw new Error("Self-hosted Tesseract runtime or language data is incomplete.");
  if (!assetFiles.some((name) => name.startsWith("audioProcessor.worker-"))) throw new Error("Audio processor worker is missing from the static build.");
  if (!applicationJavaScript.includes("G-CFSK50SX9R") || !applicationJavaScript.includes("1025dd835558ee0") || !applicationJavaScript.includes("wcs.pstatic.net/wcslog.js")) throw new Error("Google or Naver Analytics configuration is missing from the application bundle.");
  if (!robots.includes("Sitemap:")) throw new Error("robots.txt does not point to the sitemap.");
  if (!notFound.includes('name="robots" content="noindex, nofollow"') || !notFound.includes('id="root"')) throw new Error("GitHub Pages SPA 404 fallback is missing or indexable.");
  if (!robots.includes("https://worklazy.net/sitemap.xml")) throw new Error("robots.txt does not use the custom root domain.");
  if (sitemap.includes("/worklazytools/")) throw new Error("sitemap.xml still contains the repository subpath.");
  if (sitemap.includes("/tools/office-editor/app/") || sitemap.includes("/tools/photo-editor/app/") || sitemap.includes("/tools/excel-merger/xls-preserve/") || sitemap.includes("/tools/document-compare/page-view/") || sitemap.includes("/tools/word-compare/") || sitemap.includes("/tools/hwp-compare/") || sitemap.includes("/tools/text-merger/")) throw new Error("sitemap.xml contains a workspace or retired route.");
  if (!VIDEO_STUDIO_PUBLIC && sitemap.includes("/tools/video-studio/")) throw new Error("sitemap.xml contains unpublished Video Studio routes.");
  if (!sitemap.includes('xmlns:xhtml=') || !sitemap.includes('hreflang="x-default"')) throw new Error("sitemap.xml is missing multilingual alternate links.");
}
