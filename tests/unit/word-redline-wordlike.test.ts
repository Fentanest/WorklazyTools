import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { loadPyodide } from "pyodide";

import { compareDocumentModels, diffText } from "../../src/features/document-compare/documentComparison.ts";

// Synthetic documents reproducing the five Word-redline classes this task repairs. Every case is
// compared through the real bridge (TS manifest + Python tracked generator) and the produced
// package is reopened: Accept All must read exactly as the revised document, Reject All (the
// independent visible-text projection) exactly as the original, and the structural defect each
// test targets must be gone.
Object.assign(globalThis, {
  worklazyDiffJson: (before: string, after: string) => JSON.stringify(diffText(before, after)),
  worklazyComparisonManifestJson: (before: string, after: string, formatting: boolean, tables: boolean, metadata: boolean) =>
    JSON.stringify(compareDocumentModels("before", "after", JSON.parse(before), JSON.parse(after), { formatting, tables, metadata }, "en").manifest),
});

const py = await loadPyodide();
py.globals.set("WORKLAZY_FORMATTING_POLICY_JSON", fs.readFileSync("src/features/word-compare/formatting-policy.json", "utf8"));
for (const name of ["compare", "accept_revisions", "tracked_docx"]) py.runPython(fs.readFileSync(`src/features/word-compare/${name}.py`, "utf8"));

py.runPython(String.raw`
import json, zipfile
def make_package(path, body):
    with zipfile.ZipFile(path, 'w') as archive:
        archive.writestr('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        archive.writestr('word/document.xml', '<w:document xmlns:w="' + WORD_NS + '"><w:body>' + body + '</w:body></w:document>')

def visible(node, reject=False):
    if node.tag in PROPERTY_CHANGE_TAGS or node.tag == W + 'pPr':
        return ''
    if reject and node.tag in (W + 'ins', W + 'moveTo', W + 'moveToRangeStart', W + 'moveToRangeEnd'):
        return ''
    if not reject and node.tag in (W + 'del', W + 'moveFrom', W + 'moveFromRangeStart', W + 'moveFromRangeEnd'):
        return ''
    if node.tag in (W + 't', W + 'delText'):
        return node.text or ''
    if node.tag == W + 'tab': return '\t'
    if node.tag in (W + 'br', W + 'cr'): return '\n'
    return ''.join(visible(child, reject) for child in node)

def document_root(path):
    with zipfile.ZipFile(path) as archive:
        return ET.fromstring(archive.read('word/document.xml'))

def tag_counts(path):
    counts = {}
    for node in document_root(path).iter():
        name = node.tag.split('}')[-1]
        counts[name] = counts.get(name, 0) + 1
    return counts

def dual_paragraph_marks(path):
    total = 0
    for paragraph in document_root(path).iter(W + 'p'):
        marks = paragraph.find(W + 'pPr/' + W + 'rPr')
        if marks is not None and marks.find(W + 'ins') is not None and marks.find(W + 'del') is not None:
            total += 1
    return total

def generate_case(before_body, after_body, after_name='/tmp/rw-after.docx'):
    make_package('/tmp/rw-before.docx', before_body)
    make_package(after_name, after_body)
    generate_tracked_document('/tmp/rw-before.docx', after_name, '/tmp/rw-tracked.docx', 'Redline Test', True, True, True)
    accept_tracked_document('/tmp/rw-tracked.docx', '/tmp/rw-accepted.docx')
    with zipfile.ZipFile('/tmp/rw-tracked.docx') as archive:
        tracked = archive.read('word/document.xml').decode('utf-8')
    return json.dumps({
        'tags': tag_counts('/tmp/rw-tracked.docx'),
        'dualMarks': dual_paragraph_marks('/tmp/rw-tracked.docx'),
        'accept': visible(document_root('/tmp/rw-accepted.docx')),
        'reject': visible(document_root('/tmp/rw-tracked.docx'), True),
        'before': visible(document_root('/tmp/rw-before.docx')),
        'after': visible(document_root(after_name)),
        'tracked': tracked,
    })
`);

interface CaseResult {
  tags: Record<string, number>;
  dualMarks: number;
  accept: string;
  reject: string;
  before: string;
  after: string;
  tracked: string;
}

function paragraph(text: string) {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function generate(beforeBody: string, afterBody: string): CaseResult {
  return JSON.parse(py.runPython(`generate_case(${JSON.stringify(beforeBody)}, ${JSON.stringify(afterBody)})`) as string) as CaseResult;
}

function assertEndpoints(result: CaseResult) {
  assert.equal(result.accept, result.after, "Accept All reads as the revised document");
  assert.equal(result.reject, result.before, "Reject All reads as the original document");
}

test("a blank/vMerge/gridSpan cell table keeps one table and only marks the changed cell", () => {
  const table = (changed: string) => `<w:tbl>
    <w:tblPr/>
    <w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Header pair</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Right</w:t></w:r></w:p></w:tc></w:tr>
    <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Merged</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>${changed}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Beta</w:t></w:r></w:p></w:tc></w:tr>
    <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p/></w:tc><w:tc><w:p><w:r><w:t>Gamma</w:t></w:r></w:p></w:tc></w:tr>
  </w:tbl>`;
  const result = generate(table("Alpha"), table("Alpha revised"));
  assertEndpoints(result);
  assert.equal(result.tags.tbl, 1, "the table is kept once, not deleted and re-inserted");
  assert.equal(result.dualMarks, 0, "no pMark(ins+del) separator paragraph is invented");
  assert.ok((result.tags.del ?? 0) + (result.tags.ins ?? 0) >= 1, "the changed cell is an inline revision");
});

test("a real nested table still falls back to a whole-table replacement", () => {
  const nested = (text: string) => `<w:tbl>
    <w:tblPr/>
    <w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>
    <w:tr><w:tc><w:p><w:r><w:t>Outer</w:t></w:r></w:p><w:tbl>
      <w:tblPr/>
      <w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>
      <w:tr><w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Inner</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl></w:tc><w:tc><w:p><w:r><w:t>Tail</w:t></w:r></w:p></w:tc></w:tr>
  </w:tbl>`;
  const result = generate(nested("Inner old"), nested("Inner new"));
  assertEndpoints(result);
  assert.equal(result.tags.tbl, 4, "the outer table keeps two copies, each with its nested table");
  assert.equal(result.dualMarks, 1, "the replacement separator paragraph keeps the two tables apart");
});

test("decimal and comma-grouped amount edits stay one deletion and one insertion", () => {
  const before = paragraph("금액은 일억, ₩100,000,000 입니다.");
  const after = paragraph("금액은 이억, ₩200,500,000 입니다.");
  const result = generate(before, after);
  assertEndpoints(result);
  assert.equal(result.tags.del, 1, "one deletion run carries the whole original amount");
  assert.equal(result.tags.ins, 1, "one insertion run carries the whole revised amount");
  assert.ok(result.tracked.includes("일억, ₩100,000,000"), "the original decimal/comma token is not split");
  assert.ok(result.tracked.includes("이억, ₩200,500,000"), "the revised decimal/comma token is not split");
});

test("a short clause expanded many times still pairs as inline paragraph edits", () => {
  const beforeText = "제1조 회사는 투자자에게 매년 이익의 일부를 배당금으로 지급한다";
  const afterText = `${beforeText}. 다만, 이 조항의 세부 조건은 다음과 같다. ${"회사는 매년 결산일 기준으로 주주총회의 승인을 받아 지급 시기와 방법을 정하고, 그 내역을 주주에게 문서로 통지한다. ".repeat(3)}`;
  const result = generate(paragraph(beforeText), paragraph(afterText));
  assertEndpoints(result);
  assert.equal(result.tags.p, 1, "the expanded clause stays one paragraph instead of delete+insert");
  assert.ok((result.tags.ins ?? 0) >= 1, "the added detail is an inline insertion");
});

test("an unmatched deletion before an unmatched insertion in one gap is emitted delete first", () => {
  const before = paragraph("Keep one") + paragraph("Alpha block") + paragraph("Keep two");
  const after = paragraph("Keep one") + paragraph("Zulu phrase") + paragraph("Keep two");
  const result = generate(before, after);
  assertEndpoints(result);
  assert.ok(result.tracked.indexOf("Alpha block") >= 0 && result.tracked.indexOf("Zulu phrase") >= 0);
  assert.ok(result.tracked.indexOf("Alpha block") < result.tracked.indexOf("Zulu phrase"), "deletion is emitted before insertion");
});

test("a moved paragraph uses paired moveFrom/moveTo ranges and both endpoints stay exact", () => {
  const before = paragraph("Movable unique clause") + paragraph("Anchor first clause") + paragraph("Anchor second clause");
  const after = paragraph("Anchor first clause") + paragraph("Anchor second clause") + paragraph("Movable unique clause");
  const result = generate(before, after);
  assertEndpoints(result);
  assert.ok(result.tags.moveFrom >= 1 && result.tags.moveTo >= 1, "move tracking is emitted");
  assert.ok(result.tags.moveFromRangeStart === 1 && result.tags.moveFromRangeEnd === 1, "the moveFrom range is bracketed");
  assert.ok(result.tags.moveToRangeStart === 1 && result.tags.moveToRangeEnd === 1, "the moveTo range is bracketed");
  const names = [...result.tracked.matchAll(/w:name="([^"]*)"/g)].map((match) => match[1]);
  assert.equal(names.length, 2);
  assert.equal(names[0], names[1], "moveFrom and moveTo share one move name");
  assert.equal((result.tracked.match(/<w:del /g) ?? []).length, 0, "a move is not also emitted as a plain deletion");
  assert.equal((result.tracked.match(/<w:ins /g) ?? []).length, 0, "a move is not also emitted as a plain insertion");
  // ECMA-376 keeps `w:delText` for `w:del`; a `w:moveFrom` payload is live text in `w:t`.
  const moveFromContent = result.tracked.match(/<w:moveFrom(?![^>]*\/>)[^>]*>([\s\S]*?)<\/w:moveFrom>/);
  assert.ok(moveFromContent, "the moveFrom content wrapper is present");
  assert.ok(/<w:t\b/.test(moveFromContent![1]), "moveFrom wraps w:t");
  assert.ok(!/<w:delText\b/.test(moveFromContent![1]), "moveFrom does not use w:delText");

  // The opposite direction moves the paragraph to the end, so its moveFrom copy is the last body
  // paragraph and accepting must merge it away.
  const backward = generate(
    paragraph("Anchor first clause") + paragraph("Anchor second clause") + paragraph("Movable unique clause"),
    paragraph("Movable unique clause") + paragraph("Anchor first clause") + paragraph("Anchor second clause"),
  );
  assertEndpoints(backward);
  assert.ok(backward.tags.moveFrom >= 1 && backward.tags.moveTo >= 1, "the backward move also uses move tracking");
  assert.equal(backward.tags.moveFromRangeStart, 1);
  assert.equal(backward.tags.moveToRangeStart, 1);
});
