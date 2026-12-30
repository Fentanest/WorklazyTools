import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "..");
const outputRoot = path.join(projectRoot, "public", "vendor", "fonts");
const destination = path.join(outputRoot, "nanumgothic");

const files = [
  {
    relative: "NanumGothic-Regular.ttf",
    bytes: 2054744,
    sha256: "76f45ef4a6bcff344c837c95a7dcc26e017e38b5846d5ae0cdcb5b86be2e2d31",
    url: "https://raw.githubusercontent.com/google/fonts/6a003b5eb672dc8bf5bff5937cf5863f8b175445/ofl/nanumgothic/NanumGothic-Regular.ttf",
  },
  {
    relative: "NanumGothic-OFL.txt",
    bytes: 4534,
    sha256: "eeacf16032901d0ed0456876ec77b8f0fda6b3fecec7d972f8543eb602e6c30f",
    url: "https://raw.githubusercontent.com/google/fonts/6a003b5eb672dc8bf5bff5937cf5863f8b175445/ofl/nanumgothic/OFL.txt",
  },
];

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function matches(bytes, expected) {
  return bytes.byteLength === expected.bytes && sha256(bytes) === expected.sha256;
}

async function readCandidate(candidate, expected) {
  const bytes = await fs.readFile(candidate).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  return bytes && matches(bytes, expected) ? bytes : undefined;
}

async function resolveBytes(file) {
  const candidates = [
    path.join(projectRoot, ".cache", "fonts", "nanumgothic", file.relative),
    path.join(projectRoot, ".cache", "zetaoffice", "2026-08-25", file.relative),
    path.join(projectRoot, "public", "vendor", "photocraft", "0.25.0", "fonts", file.relative),
    path.join(projectRoot, "public", "vendor", "zetaoffice", "2026-10-07", file.relative),
  ];
  for (const candidate of candidates) {
    const bytes = await readCandidate(candidate, file);
    if (bytes) return { bytes, source: path.relative(projectRoot, candidate) };
  }

  const response = await fetch(file.url, { headers: { "Accept-Encoding": "identity" } });
  if (!response.ok) throw new Error(`Unable to download pinned NanumGothic file ${file.relative}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!matches(bytes, file)) throw new Error(`Pinned NanumGothic verification failed: ${file.relative}`);
  const cachePath = path.join(projectRoot, ".cache", "fonts", "nanumgothic", file.relative);
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  await fs.writeFile(cachePath, bytes);
  return { bytes, source: `download:${file.url}` };
}

const resolved = new Map();
for (const file of files) {
  resolved.set(file.relative, await resolveBytes(file));
}

await fs.mkdir(outputRoot, { recursive: true });
const stage = await fs.mkdtemp(path.join(outputRoot, ".nanumgothic-stage-"));
try {
  const tree = path.join(stage, "tree");
  await fs.mkdir(tree);
  for (const file of files) {
    await fs.writeFile(path.join(tree, file.relative), resolved.get(file.relative).bytes);
  }

  for (const file of files) {
    const installed = await fs.readFile(path.join(tree, file.relative));
    if (!matches(installed, file)) throw new Error(`Staged NanumGothic verification failed: ${file.relative}`);
  }

  const backup = path.join(stage, "previous");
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

  let totalBytes = 0;
  for (const file of files) {
    const finalPath = path.join(destination, file.relative);
    const bytes = await fs.readFile(finalPath);
    if (!matches(bytes, file)) throw new Error(`Final NanumGothic verification failed: ${file.relative}`);
    totalBytes += bytes.byteLength;
    console.log(`NanumGothic ${file.relative}: ${bytes.byteLength} bytes sha256=${file.sha256} (${resolved.get(file.relative).source})`);
  }
  console.log(`NanumGothic verified and vendored (${files.length} files, ${totalBytes} bytes).`);
} finally {
  await fs.rm(stage, { recursive: true, force: true });
}
