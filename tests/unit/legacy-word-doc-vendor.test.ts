import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import docToText from "legacy-word-doc-reader";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SPEC = "file:vendor/legacy-word-doc-reader/legacy-word-doc-reader-821695a.tgz";

// 외부 git 원본(Alpaq92/JSDoc)이 사라져 저장소 안 벤더 tarball로 설치한다.
// 설치 선언·실물이 어긋나면 npm ci가 깨지므로 여기서 함께 고정한다.
test("legacy-word-doc-reader는 벤더 tarball에서 설치된다", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(manifest.dependencies["legacy-word-doc-reader"], SPEC);
  const tgz = path.join(ROOT, "vendor/legacy-word-doc-reader/legacy-word-doc-reader-821695a.tgz");
  assert.ok(fs.existsSync(tgz), "vendor tarball이 저장소에 있어야 한다");
});

// docModel.ts가 실제로 부르는 경로(docToText.model)를 진짜 .doc으로 확인한다.
test("벤더 패키지의 model()이 실제 DOC를 읽는다", () => {
  const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, "tests/fixtures/document-converters/sample.doc")));
  const model = docToText.model(bytes);
  assert.ok(model, "sample.doc의 모델이 null이 아니어야 한다");
  assert.ok(Array.isArray(model.body) && model.body.length > 0, "본문 단락이 있어야 한다");
  const text = docToText(bytes);
  assert.ok(typeof text === "string" && text.includes("한글 문서 PDF 확인"));
});
