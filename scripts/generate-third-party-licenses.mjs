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
  "@docx-editor.dev/core, @docx-editor.dev/react, @docx-editor.dev/i18n 2.46.0 — Apache-2.0 — https://github.com/eigenpal/docx-editor",
  "@ironcalc/workbook, @ironcalc/wasm-xlsx 0.9.1 — MIT OR Apache-2.0 — https://github.com/ironcalc/IronCalc",
  "PPTist 2.0.0 (commit 34bc6cc4e485e10c986a09e1594daa784e25cd41) — AGPL-3.0 — Upstream: https://github.com/pipipi-pikachu/PPTist/tree/34bc6cc4e485e10c986a09e1594daa784e25cd41 — Corresponding overlay source: https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay",
  "WordCraft 0.22.0 — MIT OR Apache-2.0 — https://github.com/storytold/wordcraft",
  "GridCraft 0.20.0 — MIT OR Apache-2.0 — https://github.com/storytold/gridcraft",
  "DeckCraft 0.21.0 — MIT OR Apache-2.0 — https://github.com/storytold/deckcraft",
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

const nanumLicense = await fs.readFile(path.join(projectRoot, "public", "vendor", "fonts", "nanumgothic", "NanumGothic-OFL.txt"), "utf8");
sections.push("", "=".repeat(78), "Nanum Gothic", "Declared license: SIL Open Font License 1.1", "", "--- LICENSE ---", nanumLicense.trim().replace(/[ \t]+$/gm, ""));

sections.push(
  "",
  "=".repeat(78),
  "@docx-editor.dev/core, @docx-editor.dev/react, @docx-editor.dev/i18n 2.46.0",
  "Declared license: Apache-2.0",
  "Source: https://github.com/eigenpal/docx-editor",
  "",
  "Only the open-source Apache-2.0 packages (@docx-editor.dev/core, @docx-editor.dev/react, @docx-editor.dev/i18n) are bundled in the isolated vendor build under /vendor/office-fast/1.0.0/docx/.",
  "Licensed under the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0).",
);

sections.push(
  "",
  "=".repeat(78),
  "@ironcalc/workbook, @ironcalc/wasm-xlsx 0.9.1",
  "Declared license: MIT OR Apache-2.0",
  "Source: https://github.com/ironcalc/IronCalc",
  "",
  "Bundled in the isolated vendor build under /vendor/office-fast/1.0.0/sheet/ under its dual MIT OR Apache-2.0 license terms.",
);

sections.push(
  "",
  "=".repeat(78),
  "PPTist 2.0.0 (commit 34bc6cc4e485e10c986a09e1594daa784e25cd41)",
  "Declared license: AGPL-3.0",
  "Upstream: https://github.com/pipipi-pikachu/PPTist/tree/34bc6cc4e485e10c986a09e1594daa784e25cd41",
  "Corresponding overlay source: https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay",
  "",
  "--- AGPL-3.0 COPYLEFT BOUNDARY & CORRESPONDING SOURCE OFFER ---",
  "PPTist 2.0.0 runs as an isolated iframe web application served from /vendor/pptist/2.0.0/ and communicates with the host page solely through postMessage/MessageChannel document byte messages.",
  "The Worklazy proprietary license does not restrict PPTist. In accordance with GNU Affero General Public License v3.0 (AGPL-3.0) Section 13, the complete corresponding source code—consisting of the pinned upstream PPTist commit above together with Worklazy's overlay modifications and build script (scripts/pptist-overlay and scripts/vendor-pptist.mjs)—is publicly available at https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay and https://www.gnu.org/licenses/agpl-3.0.txt.",
);

const notoQrLicense = await fs.readFile(path.join(projectRoot, "public", "vendor", "qr-label-font", "noto-cjk-sans-2.004", "OFL.txt"), "utf8");
sections.push("", "=".repeat(78), "Noto Sans KR label font", "Declared license: SIL Open Font License 1.1", "", "--- LICENSE ---", notoQrLicense.trim().replace(/[ \t]+$/gm, ""));

const photoCraftDirectory = path.join(projectRoot, "public", "vendor", "photocraft", "0.25.0");
sections.push("", "=".repeat(78), "PhotoCraft 0.25.0", "Declared license: MIT OR Apache-2.0", "Source: https://github.com/storytold/photocraft");
for (const fileName of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE", "ATTRIBUTION.md"]) {
  const content = await fs.readFile(path.join(photoCraftDirectory, fileName), "utf8");
  sections.push("", `--- ${fileName} ---`, content.trim().replace(/[ \t]+$/gm, ""));
}

const craftOfficeComponents = [
  {
    title: "WordCraft 0.22.0",
    directory: path.join(projectRoot, "public", "vendor", "wordcraft", "0.22.0"),
    source: "https://github.com/storytold/wordcraft",
  },
  {
    title: "GridCraft 0.20.0",
    directory: path.join(projectRoot, "public", "vendor", "gridcraft", "0.20.0"),
    source: "https://github.com/storytold/gridcraft",
  },
  {
    title: "DeckCraft 0.21.0",
    directory: path.join(projectRoot, "public", "vendor", "deckcraft", "0.21.0"),
    source: "https://github.com/storytold/deckcraft",
  },
];
for (const component of craftOfficeComponents) {
  sections.push(
    "",
    "=".repeat(78),
    component.title,
    "Declared license: MIT OR Apache-2.0",
    `Source: ${component.source}`,
  );
  for (const fileName of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"]) {
    const content = await fs.readFile(path.join(component.directory, fileName), "utf8");
    sections.push("", `--- ${fileName} ---`, content.trim().replace(/[ \t]+$/gm, ""));
  }
  const attribution = await fs.readFile(path.join(component.directory, "ATTRIBUTION.md"), "utf8").catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (attribution) {
    sections.push("", "--- ATTRIBUTION.md ---", attribution.trim().replace(/[ \t]+$/gm, ""));
  }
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
    `- Pyodide ${versionOf("pyodide")} is copied into the Worklazy Tools static deployment and`,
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
    "  the same static deployment and loaded on demand by Tesseract.js. Their",
    "  respective upstream licenses continue to apply.",
    "- PhotoCraft 0.25.0 is hosted locally and loaded on demand for the layered photo editor.",
    "  It is distributed under MIT OR Apache-2.0 with its LICENSE-MIT, LICENSE-APACHE,",
    "  NOTICE and ATTRIBUTION.md files. Source: <https://github.com/storytold/photocraft>",
    "- `@docx-editor.dev/core, @docx-editor.dev/react, @docx-editor.dev/i18n 2.46.0 — Apache-2.0 — https://github.com/eigenpal/docx-editor`",
    "  is hosted locally under `/vendor/office-fast/1.0.0/docx/` and loaded on demand for DOCX editing.",
    "- `@ironcalc/workbook, @ironcalc/wasm-xlsx 0.9.1 — MIT OR Apache-2.0 — https://github.com/ironcalc/IronCalc`",
    "  is hosted locally under `/vendor/office-fast/1.0.0/sheet/` and loaded on demand for XLSX and CSV editing.",
    "- `PPTist 2.0.0 (commit 34bc6cc4e485e10c986a09e1594daa784e25cd41) — AGPL-3.0 — Upstream: https://github.com/pipipi-pikachu/PPTist/tree/34bc6cc4e485e10c986a09e1594daa784e25cd41 — Corresponding overlay source: https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay`",
    "  is hosted locally under `/vendor/pptist/2.0.0/` as an isolated iframe presentation editor.",
    "- WordCraft 0.22.0 is hosted locally under `/vendor/wordcraft/0.22.0/` and loaded on demand on desktop",
    "  for Word (DOCX, DOC, ODT, RTF) editing. It is distributed under MIT OR Apache-2.0 with its",
    "  LICENSE-MIT, LICENSE-APACHE, NOTICE and ATTRIBUTION.md files. Source: <https://github.com/storytold/wordcraft>",
    "- GridCraft 0.20.0 is hosted locally under `/vendor/gridcraft/0.20.0/` and loaded on demand on desktop",
    "  for spreadsheet (XLSX, XLS, XLSB, ODS, CSV) editing. It is distributed under MIT OR Apache-2.0 with its",
    "  LICENSE-MIT, LICENSE-APACHE, NOTICE and ATTRIBUTION.md files. Source: <https://github.com/storytold/gridcraft>",
    "- DeckCraft 0.21.0 is hosted locally under `/vendor/deckcraft/0.21.0/` and loaded on demand on desktop",
    "  for presentation (PPTX, PPT, POTX, PPSX) editing. It is distributed under MIT OR Apache-2.0 with its",
    "  LICENSE-MIT, LICENSE-APACHE and NOTICE files. Source: <https://github.com/storytold/deckcraft>",
    "- `@matbee/libreoffice-converter` 2.3.1 (MPL-2.0) is hosted locally under `/vendor/libreoffice-converter/2.3.1/`",
    "  and loaded on demand for XLS preservation, document-to-PDF conversion and comparison page view.",
    "  Source: <https://github.com/matbeedotcom/libreoffice-document-converter>",
    "- Nanum Gothic (`public/vendor/fonts/nanumgothic/NanumGothic-OFL.txt`, SIL Open Font License 1.1) is",
    "  hosted locally as the shared Korean display and fallback font. Source: <https://github.com/google/fonts/tree/main/ofl/nanumgothic>",
    "- Google AdSense is an external service and is governed by Google's terms; it is",
    "  not part of the Worklazy source-code license.",
    "",
    "## PPTist source and AGPL-3.0 copyleft boundary",
    "",
    "`PPTist` 2.0.0 (`pipipi-pikachu/PPTist` commit `34bc6cc4e485e10c986a09e1594daa784e25cd41`) is",
    "distributed under GNU AGPL-3.0 and served as a separate iframe application under",
    "`/vendor/pptist/2.0.0/`, communicating with the host workspace only over",
    "`postMessage`/`MessageChannel` document buffers. The Worklazy proprietary terms do",
    "not restrict `PPTist`. Complete corresponding source—the pinned upstream commit",
    "together with Worklazy's overlay source and reproducible build script—is publicly",
    "provided at <https://github.com/pipipi-pikachu/PPTist/tree/34bc6cc4e485e10c986a09e1594daa784e25cd41>",
    "and <https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay>.",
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
