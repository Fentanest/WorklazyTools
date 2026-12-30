import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import initRhwp, { HwpDocument, DocumentExport } from "@rhwp/core";
import { convertHmlDocument, isPasswordErrorMessage } from "../../src/features/hwp-editor/hmlQuickConvert.ts";

const wasm = readFileSync(new URL("../../node_modules/@rhwp/core/rhwp_bg.wasm", import.meta.url));
(globalThis as unknown as { measureTextWidth: (font: string, text: string) => number }).measureTextWidth = (_font, text) => Array.from(String(text)).length * 8;
await initRhwp({ module_or_path: wasm });

const HWPML_291 = `<?xml version="1.0" encoding="UTF-8"?><HWPML Style="embed" SubVersion="10.0.0.0" Version="2.91"><HEAD SecCnt="1"><DOCSETTING><BEGINNUMBER Page="1"/></DOCSETTING><MAPPINGTABLE><FACENAMELIST><FONTFACE Count="1" Lang="Hangul"><FONT Id="0" Name="Noto Sans KR" Type="rep"/></FONTFACE></FACENAMELIST><CHARSHAPELIST Count="1"><CHARSHAPE Height="1000" Id="0" TextColor="0"><FONTID Hangul="0" Latin="0" Hanja="0" Japanese="0" Other="0" Symbol="0" User="0"/></CHARSHAPE></CHARSHAPELIST><PARASHAPELIST Count="1"><PARASHAPE Align="Justify" Id="0"/></PARASHAPELIST><STYLELIST Count="1"><STYLE CharShape="0" EngName="Normal" Id="0" Name="Body" NextStyle="0" ParaShape="0" Type="Para"/></STYLELIST></MAPPINGTABLE></HEAD><BODY><SECTION Id="0"><P ParaShape="0" Style="0"><TEXT CharShape="0"><CHAR>hello</CHAR></TEXT></P></SECTION></BODY><TAIL></TAIL></HWPML>`;
const HML_BYTES = new TextEncoder().encode(HWPML_291);
const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

type DocPrototype = {
  free(this: HwpDocument): void;
  exportHwpVerify(this: HwpDocument): string;
};

type ExportPrototype = {
  free(this: DocumentExport): void;
  takeBytes(this: DocumentExport): Uint8Array;
};

const docPrototype = HwpDocument.prototype as unknown as DocPrototype;
const exportPrototype = DocumentExport.prototype as unknown as ExportPrototype;

function patchFreeCounters() {
  const originalDocFree = docPrototype.free;
  const originalExportFree = exportPrototype.free;
  const counts = { doc: 0, export: 0 };
  docPrototype.free = function (this: HwpDocument) {
    counts.doc += 1;
    return originalDocFree.call(this);
  };
  exportPrototype.free = function (this: DocumentExport) {
    counts.export += 1;
    return originalExportFree.call(this);
  };
  return {
    counts,
    restore() {
      docPrototype.free = originalDocFree;
      exportPrototype.free = originalExportFree;
    },
  };
}

test("HWPML 2.91 to HWP conversion passes verification 20 times and frees WASM objects each time", () => {
  const patched = patchFreeCounters();
  try {
    for (let index = 0; index < 20; index += 1) {
      const result = convertHmlDocument(HML_BYTES, "hwp");
      assert.equal(result.ok, true, `conversion ${index + 1} failed: ${JSON.stringify(result)}`);
      if (!result.ok) continue;
      assert.deepEqual(Array.from(result.bytes.slice(0, 8)), CFB_MAGIC);
      assert.ok(result.bytes.byteLength > 0);
      assert.equal(result.verification?.recovered, true);
      assert.equal(result.verification?.pageCountBefore, result.verification?.pageCountAfter);
      assert.equal(result.contentLoss.schemaVersion, 1);
      assert.equal(result.contentLoss.outputFormat, "hwp");
      assert.equal(result.contentLoss.count, result.contentLoss.losses.length);
    }
    assert.equal(patched.counts.doc, 20);
    assert.equal(patched.counts.export, 20);
  } finally {
    patched.restore();
  }
});

test("HWPML 2.91 to HWPX conversion returns ZIP bytes and a content-loss report", () => {
  const patched = patchFreeCounters();
  try {
    const result = convertHmlDocument(HML_BYTES, "hwpx");
    assert.equal(result.ok, true, JSON.stringify(result));
    if (!result.ok) return;
    assert.deepEqual(Array.from(result.bytes.slice(0, 4)), ZIP_MAGIC);
    assert.ok(result.bytes.byteLength > 0);
    assert.equal(result.contentLoss.schemaVersion, 1);
    assert.equal(result.contentLoss.outputFormat, "hwpx");
    assert.equal(result.contentLoss.count, result.contentLoss.losses.length);
    assert.equal(patched.counts.doc, 1);
    assert.equal(patched.counts.export, 1);
  } finally {
    patched.restore();
  }
});

test("HWP export verification failure blocks bytes and reports the verification fields", async (t) => {
  const originalVerify = docPrototype.exportHwpVerify;
  const failures = [
    { bytesLen: 4096, pageCountBefore: 2, pageCountAfter: 2, recovered: false },
    { bytesLen: 4096, pageCountBefore: 2, pageCountAfter: 3, recovered: true },
  ];
  try {
    for (const failure of failures) {
      await t.test(`recovered=${String(failure.recovered)}, ${failure.pageCountBefore}->${failure.pageCountAfter}`, () => {
        const patched = patchFreeCounters();
        docPrototype.exportHwpVerify = function () {
          return JSON.stringify(failure);
        };
        try {
          const phases: string[] = [];
          const result = convertHmlDocument(HML_BYTES, "hwp", phase => phases.push(phase));
          assert.equal(result.ok, false, JSON.stringify(result));
          if (result.ok) return;
          assert.equal(result.code, "VERIFICATION_FAILED");
          assert.equal(result.verificationFailed, true);
          assert.equal(result.recovered, failure.recovered);
          assert.equal(result.pageCountBefore, failure.pageCountBefore);
          assert.equal(result.pageCountAfter, failure.pageCountAfter);
          assert.equal("bytes" in result, false);
          assert.deepEqual(phases, ["verifying"]);
          assert.equal(patched.counts.doc, 1);
          assert.equal(patched.counts.export, 0);
        } finally {
          patched.restore();
        }
      });
    }
  } finally {
    docPrototype.exportHwpVerify = originalVerify;
  }
});

test("corrupt HML input returns PARSE_FAILED without creating WASM objects", () => {
  const patched = patchFreeCounters();
  try {
    const corrupt = new TextEncoder().encode("<?xml version=\"1.0\"?><HWPML><BROKEN");
    const result = convertHmlDocument(corrupt, "hwp");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PARSE_FAILED");
    assert.equal(patched.counts.doc, 0);
    assert.equal(patched.counts.export, 0);
    assert.equal(isPasswordErrorMessage("invalid xml"), false);
    assert.equal(isPasswordErrorMessage("비밀번호가 일치하지 않습니다"), true);
    assert.equal(isPasswordErrorMessage("failed to decrypt document"), true);
  } finally {
    patched.restore();
  }
});

test("export failure after DocumentExport creation still frees both WASM objects", () => {
  const originalTakeBytes = exportPrototype.takeBytes;
  const patched = patchFreeCounters();
  exportPrototype.takeBytes = function () {
    throw new Error("export read failed");
  };
  try {
    const result = convertHmlDocument(HML_BYTES, "hwp");
    assert.equal(result.ok, false, JSON.stringify(result));
    if (result.ok) return;
    assert.equal(result.code, "EXPORT_FAILED");
    assert.equal("bytes" in result, false);
    assert.equal(patched.counts.doc, 1);
    assert.equal(patched.counts.export, 1);
  } finally {
    exportPrototype.takeBytes = originalTakeBytes;
    patched.restore();
  }
});
