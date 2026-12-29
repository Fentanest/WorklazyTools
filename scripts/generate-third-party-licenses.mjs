import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import path from "node:path";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const lock = JSON.parse(await fs.readFile(path.join(projectRoot, "package-lock.json"), "utf8"));
const stickerManifest = JSON.parse(await fs.readFile(path.join(projectRoot, "src", "features", "image-studio", "stickers.manifest.json"), "utf8"));
const bgManifestPath = path.join(projectRoot, "src/features/image-studio/bgRemoval/model.manifest.json");
const bgManifest = JSON.parse(await fs.readFile(bgManifestPath, "utf8"));
const productionPackages = Object.entries(lock.packages || {})
  .filter(([packagePath, metadata]) => packagePath.startsWith("node_modules/") && metadata?.dev !== true)
  .sort(([left], [right]) => left.localeCompare(right));
const versionOf = (packageName) => {
  const version = lock.packages?.[`node_modules/${packageName}`]?.version;
  if (!version) throw new Error(`package-lock.json에 ${packageName} 버전이 없습니다.`);
  return version;
};

const sections = [
  "WORKLAZY TOOLS — THIRD-PARTY LICENSE BUNDLE",
  "",
  "Generated from package-lock.json and installed production packages.",
  "Worklazy-authored materials are NOT licensed by this file.",
  "",
  "RUNTIME-LOADED COMPONENTS",
  "Pyodide 0.29.4 — MPL-2.0 — https://github.com/pyodide/pyodide",
  "Microsoft MarkItDown 0.1.8 official converters — MIT — https://github.com/microsoft/markitdown",
  "Tesseract language data — see the model's upstream notice and https://github.com/tesseract-ocr/tessdata",
  "ZetaOffice / LibreOffice browser build snapshot 2026-08-25 — MPL-2.0 — https://git.libreoffice.org/core/+/refs/heads/distro/allotropia/zeta-24-2",
  "LibreOffice source and license information — https://www.libreoffice.org/about-us/licenses/",
  `rhwp Studio / @rhwp/core / @rhwp/editor ${versionOf("@rhwp/core")} — MIT; bundled component/font notices: /vendor/rhwp-studio/${versionOf("@rhwp/core")}/notices/THIRD_PARTY_LICENSES.md`,
  "Nanum Gothic — SIL Open Font License 1.1 — https://github.com/google/fonts/tree/main/ofl/nanumgothic",
  "Noto Sans KR label font Sans2.004 — SIL Open Font License 1.1 — https://github.com/notofonts/noto-cjk/tree/Sans2.004/Sans/SubsetOTF/KR",
  "PhotoCraft 0.25.0 — MIT OR Apache-2.0 — https://github.com/storytold/photocraft",
  "JSDoc legacy Word reader snapshot 821695a — 0BSD — https://github.com/Alpaq92/JSDoc",
  `Twemoji graphics ${stickerManifest.version} — CC BY 4.0 — https://github.com/jdecked/twemoji/tree/${stickerManifest.commit}/assets/svg`,
];

for (const model of bgManifest.models) {
  const license = await fs.readFile(path.join(path.dirname(bgManifestPath), model.license.file));
  const { createHash } = await import('node:crypto');
  if (license.length !== model.license.bytes || createHash('sha256').update(license).digest('hex') !== model.license.sha256) throw new Error('Background model license integrity mismatch');
  sections.push('', '='.repeat(78), `${model.repo} @ ${model.revision}`, `Declared license: ${model.license.identifier}`, `Conversion: ${model.license.conversion}`, `Upstream: ${model.license.upstream}`, `Source: ${model.license.sourceUrl}`, '', license.toString('utf8').trim());
}

const markdownNotices = await fs.readFile(path.join(projectRoot, "public/vendor/markitdown/0.1.8/THIRD_PARTY_LICENSES.txt"), "utf8");
sections.push("", "=".repeat(78), markdownNotices.trim().replace(/[ \t]+$/gm, ""));

const nanumLicense = await fs.readFile(path.join(projectRoot, "public", "vendor", "zetaoffice", "2026-10-07", "NanumGothic-OFL.txt"), "utf8");
sections.push("", "=".repeat(78), "Nanum Gothic", "Declared license: SIL Open Font License 1.1", "", "--- LICENSE ---", nanumLicense.trim().replace(/[ \t]+$/gm, ""));

const notoQrLicense = await fs.readFile(path.join(projectRoot, "public", "vendor", "qr-label-font", "noto-cjk-sans-2.004", "OFL.txt"), "utf8");
sections.push("", "=".repeat(78), "Noto Sans KR label font", "Declared license: SIL Open Font License 1.1", "", "--- LICENSE ---", notoQrLicense.trim().replace(/[ \t]+$/gm, ""));

const photoCraftDirectory = path.join(projectRoot, "public", "vendor", "photocraft", "0.25.0");
sections.push("", "=".repeat(78), "PhotoCraft 0.25.0", "Declared license: MIT OR Apache-2.0", "Source: https://github.com/storytold/photocraft");
for (const fileName of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE", "ATTRIBUTION.md"]) {
  const content = await fs.readFile(path.join(photoCraftDirectory, fileName), "utf8");
  sections.push("", `--- ${fileName} ---`, content.trim().replace(/[ \t]+$/gm, ""));
}

const stickerLicense = await fs.readFile(path.join(projectRoot, "public", "vendor", "emoji", stickerManifest.version, stickerManifest.license.file), "utf8");
sections.push("", "=".repeat(78), `Twemoji graphics ${stickerManifest.version}`, "Declared license: CC BY 4.0", "", `--- ${stickerManifest.license.sourcePath} ---`, stickerLicense.trim().replace(/[ \t]+$/gm, ""));

for (const [packagePath, lockMetadata] of productionPackages) {
  const directory = path.join(projectRoot, packagePath);
  let metadata;
  try {
    metadata = JSON.parse(await fs.readFile(path.join(directory, "package.json"), "utf8"));
  } catch {
    continue;
  }

  const files = await fs.readdir(directory).catch(() => []);
  const noticeFiles = files
    .filter((name) => /^(licen[cs]e|copying|notice)(\..*)?$/i.test(name))
    .sort((left, right) => left.localeCompare(right));
  sections.push("", "=".repeat(78), `${metadata.name || packagePath.slice(13)} ${metadata.version || lockMetadata.version || ""}`.trim());
  sections.push(`Declared license: ${formatLicense(metadata.license || lockMetadata.license || "Not declared")}`);
  if (metadata.name === "pizzip") sections.push("Worklazy Tools uses PizZip under its MIT license option.");
  if (metadata.homepage) sections.push(`Homepage: ${metadata.homepage}`);
  if (!noticeFiles.length) {
    sections.push("No top-level license/notice text was present in the installed package. Consult the package source and metadata above.");
    continue;
  }
  for (const fileName of noticeFiles) {
    const content = await fs.readFile(path.join(directory, fileName), "utf8").catch(() => "");
    const normalized = content.replaceAll("\r\n", "\n").split("\n").map((line) => line.trimEnd()).join("\n").trim();
    if (normalized) sections.push("", `--- ${fileName} ---`, normalized);
  }
}

const rhwpNotices = await fs.readFile(path.join(projectRoot, "node_modules/@rhwp/core/notices/THIRD_PARTY_LICENSES.md"), "utf8");
sections.push("", "=".repeat(78), "rhwp bundled WASM and font notices", rhwpNotices.trim());

const legalDirectory = path.join(projectRoot, "public", "legal");
await fs.mkdir(legalDirectory, { recursive: true });
await Promise.all([
  fs.writeFile(path.join(legalDirectory, "third-party-licenses.txt"), `${sections.join("\n")}\n`),
  fs.copyFile(path.join(projectRoot, "LICENSE"), path.join(legalDirectory, "worklazy-license.txt")),
  fs.writeFile(path.join(projectRoot, "THIRD_PARTY_NOTICES.md"), `${buildRootNotices().join("\n")}\n`),
]);

function buildRootNotices() {
  return [
    "# Worklazy Tools Third-Party Notices",
    "",
    "<!-- Generated by scripts/generate-third-party-licenses.mjs. Do not edit by hand. -->",
    "",
    "Worklazy Tools includes third-party components. Those components are not covered",
    "by the Worklazy Tools Proprietary License and remain available under their own",
    "licenses. Copyrights and trademarks belong to their respective owners.",
    "",
    "The production build generates `public/legal/third-party-licenses.txt` from the",
    "installed production dependency tree so the deployed site carries the available",
    "license and notice texts. The package lock is the source of truth for the exact",
    "resolved dependency versions.",
    "",
    "## Direct production dependencies",
    "",
    "| Component | Declared license | Purpose / source |",
    "| --- | --- | --- |",
    `| \`@ffmpeg/core\` ${versionOf("@ffmpeg/core")} | GPL-2.0-or-later | FFmpeg WebAssembly core · <https://github.com/ffmpegwasm/ffmpeg.wasm> |`,
    `| \`@ffmpeg/ffmpeg\` ${versionOf("@ffmpeg/ffmpeg")} | MIT | FFmpeg browser API · <https://github.com/ffmpegwasm/ffmpeg.wasm> |`,
    `| \`@rhwp/core\`, \`@rhwp/editor\` ${versionOf("@rhwp/core")} | MIT | HWP/HWPX parsing and editing · <https://github.com/edwardkim/rhwp> |`,
    `| \`buffer\` ${versionOf("buffer")} | MIT | Browser binary compatibility |`,
    `| \`crypto-browserify\` ${versionOf("crypto-browserify")} | MIT | Browser cryptographic compatibility |`,
    `| \`exceljs\` ${versionOf("exceljs")} | MIT | XLSX/CSV processing · <https://github.com/exceljs/exceljs> |`,
    `| \`fabric\` ${versionOf("fabric")} | MIT | Interactive canvas editing · <https://github.com/fabricjs/fabric.js> |`,
    `| \`gifenc\` ${versionOf("gifenc")} | MIT | GIF encoding · <https://github.com/mattdesl/gifenc> |`,
    `| \`docxtemplater\` ${versionOf("docxtemplater")} | MIT | Free Core DOCX scalar templating · <https://github.com/open-xml-templating/docxtemplater> |`,
    `| \`pizzip\` ${versionOf("pizzip")} | MIT option | DOCX ZIP preservation · <https://github.com/open-xml-templating/pizzip> |`,
    `| \`@xmldom/xmldom\` ${versionOf("@xmldom/xmldom")} | MIT | Template XML namespace validation · <https://github.com/xmldom/xmldom> |`,
    "| `change-case` | MIT | Text case conversion |",
    "| `sql-formatter`, `fast-xml-parser` | MIT | SQL and XML formatting/validation |",
    "| `date-fns`, `luxon` | MIT | Calendar and IANA timezone calculations |",
    "| `exifreader` | MPL-2.0 | EXIF metadata inspection · <https://github.com/mattiasw/ExifReader> |",
    "| `@zxcvbn-ts/core` | MIT | Password strength estimation · <https://github.com/zxcvbn-ts/zxcvbn> |",
    "| `qrcode`, `jsqr` | MIT / Apache-2.0 | QR generation and decoding |",
    "| `papaparse` | MIT | CSV parsing and serialization |",
    `| \`jszip\` ${versionOf("jszip")} | MIT option | ZIP creation · <https://github.com/Stuk/jszip> |`,
    "| `lucide-react` | ISC | Icons · <https://github.com/lucide-icons/lucide> |",
    "| `officecrypto-tool` | MIT | Office encryption/decryption |",
    `| \`pdf-lib\` ${versionOf("pdf-lib")} | MIT | PDF writing · <https://github.com/Hopding/pdf-lib> |`,
    `| \`pdfjs-dist\` ${versionOf("pdfjs-dist")} | Apache-2.0 | PDF parsing/rendering · <https://github.com/mozilla/pdf.js> |`,
    "| `react`, `react-dom` | MIT | User interface runtime · <https://github.com/facebook/react> |",
    "| `react-router-dom` | MIT | Client-side routing · <https://github.com/remix-run/react-router> |",
    `| \`sortablejs\` ${versionOf("sortablejs")} | MIT | Drag-and-drop ordering · <https://github.com/SortableJS/Sortable> |`,
    `| \`tesseract.js\` ${versionOf("tesseract.js")} | Apache-2.0 | Browser OCR · <https://github.com/naptha/tesseract.js> |`,
    "| `vite-plugin-node-polyfills` | MIT | Browser compatibility shims |",
    `| \`xlsx\` ${versionOf("xlsx")} | Apache-2.0 | Legacy and binary Excel input · <https://git.sheetjs.com/sheetjs/sheetjs> |`,
    "",
    "The production dependency tree also contains transitive packages. Their full",
    "notices are included in the generated deployed notice bundle rather than being",
    "repeated in this summary.",
    "",
    "## Runtime resources loaded on demand",
    ...bgManifest.models.map(model => `- ${model.repo} @ ${model.revision} — ${model.license.identifier}; ${model.license.sourceUrl}`),
    "",
    `- Pyodide ${versionOf("pyodide")} is copied into the Worklazy Tools GitHub Pages deployment and`,
    "  loaded from the same origin for Word comparison and Markdown extraction. It is distributed under",
    "  MPL-2.0. Source: <https://github.com/pyodide/pyodide>",
    "- Microsoft MarkItDown 0.1.8 official document converters (MIT) are hosted locally.",
    "  Only the package entry point is adapted to defer the Magika dispatcher import;",
    "  converter implementations remain unmodified. The browser chooses converters explicitly.",
    "  Auto-classification, remote/LLM conversion, PDF rendering and OCR are not included.",
    "  Exact Python wheels and SHA-256 values are pinned in scripts/markitdown-assets.json",
    "  and Pyodide's versioned lock. Their included license texts are in the deployed bundle.",
    "  Source: <https://github.com/microsoft/markitdown>. This is not all upstream extras.",
    "- Tesseract OCR engine resources and Korean/English trained data are copied into",
    "  the same GitHub Pages deployment and loaded on demand by Tesseract.js. Their",
    "  respective upstream licenses continue to apply.",
    "- PhotoCraft 0.25.0 is hosted locally and loaded on demand for the layered photo editor.",
    "  It is distributed under MIT OR Apache-2.0 with its LICENSE-MIT, LICENSE-APACHE,",
    "  NOTICE and ATTRIBUTION.md files. Source: <https://github.com/storytold/photocraft>",
    "- Google AdSense is an external service and is governed by Google's terms; it is",
    "  not part of the Worklazy source-code license.",
    "",
    "## FFmpeg source and copyleft boundary",
    "",
    "`@ffmpeg/core` is a separately distributed WebAssembly component under",
    "GPL-2.0-or-later. The Worklazy proprietary terms do not restrict that component.",
    "Its upstream source, build system, and license information are available from",
    "the ffmpeg.wasm project linked above. Users remain responsible for codec and",
    "media rights applicable to their jurisdiction and use.",
    "",
    "This file is an attribution summary, not a replacement for the complete license",
    "texts included in the deployed `third-party-licenses.txt` bundle.",
  ];
}

function formatLicense(license) {
  if (typeof license === "string") return license;
  if (Array.isArray(license)) return license.map(formatLicense).join(" OR ");
  return JSON.stringify(license);
}
