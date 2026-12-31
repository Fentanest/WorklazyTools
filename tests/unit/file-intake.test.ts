import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import ts from "typescript";
import { intakeFiles, classifyFile } from "../../src/app/fileIntake.ts";

const officeModule = await build({
  entryPoints: [new URL("../../src/features/office-editor/openInOfficeEditor.ts", import.meta.url).pathname],
  bundle: true, write: false, format: "esm", platform: "node", logLevel: "silent",
});
const { OFFICE_EXTENSIONS } = await import(`data:text/javascript;base64,${Buffer.from(officeModule.outputFiles[0].contents).toString("base64")}`) as { OFFICE_EXTENSIONS: ReadonlySet<string> };
import { acceptsFile, fileAccepts, isolatedFileAccepts } from "../../src/app/fileAccepts.ts";
const file = (extension: string, body = "synthetic") => new File([body], `fixture.${extension}`);
const receivers = async (files: File[]) => (await intakeFiles(files)).groups[0]?.candidates.map(item => item.receiverId) ?? [];
test("(a)(b) complete rule rows: candidates belong to receiver table and every file satisfies its accept", async () => {
  assert.deepEqual([...OFFICE_EXTENSIONS].sort(), [...fileAccepts["office-editor"].extensions].sort());
  const odpIntake = await intakeFiles([file("odp")]);
  assert.equal(odpIntake.groups[0].kind, "other");
  assert.deepEqual(odpIntake.groups[0].candidates, []);

  const rows: [File[], string[]][] = [
    [[file("xlsx")], ["excel-cleaner", "office", "document-compressor"]],
    [[file("xlsm")], ["excel-cleaner"]], [[file("xlsb")], ["excel-cleaner", "office"]],
    [[file("xls")], ["excel-cleaner", "office"]], [[file("csv")], ["excel-cleaner", "excel-merger"]],
    [[file("xlsx"),file("xlsm")], ["excel-merger", "excel-cleaner", "excel-lookup"]],
    [[file("docx"),file("csv")], ["document-generator"]],
    [[file("pdf")], ["pdf-organize", "pdf-finish", "pdf-to-image", "pdf-to-document", "document-markdown", "document-compressor"]], [[file("pdf"),file("pdf")], ["pdf-organize", "pdf-finish", "pdf-compare"]],
    [[file("webp")], ["image-edit", "photo-editor", "image-privacy", "image-batch"]], [[file("psd")], ["photo-editor"]], [[file("png"),file("jpg")], ["image-batch", "image-privacy"]],
    ...[["docx", ["office", "pre-send-check", "table-extractor", "document-compressor"]], ["doc", ["office", "pre-send-check", "table-extractor"]], ["pptx", ["office", "document-compressor"]], ...["odt","rtf","ppt","potx","ppsx","ods"].map(ext => [ext, ["office"]])].map(([ext, expected]) => [[file(ext as string)], expected as string[]] as [File[], string[]]),
  ];
  for (const [files, expected] of rows) {
    const result = await intakeFiles(files); assert.deepEqual(result.groups[0].candidates.filter(item => !(item.receiverId in isolatedFileAccepts)).map(item => item.receiverId), expected);
    for (const group of result.groups) for (const item of group.candidates) {
      if (item.receiverId === "office") { assert.equal(item.files.length, 1);
        assert.ok(OFFICE_EXTENSIONS.has(item.files[0].name.split(".").pop()!.toLowerCase())); continue; }
      if (Object.hasOwn(isolatedFileAccepts, item.receiverId)) {
        const rule = isolatedFileAccepts[item.receiverId as keyof typeof isolatedFileAccepts];
        assert.equal(item.entryPath, rule.path); assert.ok(item.files.length <= rule.max);
        assert.ok(item.files.every(file => (rule.extensions as readonly string[]).includes(file.name.split(".").pop()!.toLowerCase()))); continue;
      }
      assert.ok(item.receiverId in fileAccepts);
      assert.ok(item.files.every(file => acceptsFile(item.receiverId as keyof typeof fileAccepts, file)));
      assert.ok(item.files.length <= fileAccepts[item.receiverId as keyof typeof fileAccepts].max);
      assert.ok((fileAccepts[item.receiverId as keyof typeof fileAccepts].paths as readonly string[]).includes(item.entryPath));
    }
  }
});
test("(c) count boundaries 0/1/2/49/50/51 and template+49/50 data; never truncate", async () => {
  for (const count of [0,1,2,49,50,51]) {
    const result = await intakeFiles(Array.from({length:count}, () => file("xlsx")));
    assert.equal(result.count,count); assert.equal(result.tooMany,count>50);
    assert.equal(result.groups.length,count===0||count>50?0:1);
    if (count>0&&count<=50) assert.equal(result.groups[0].candidates[0].files.length,count);
  }
  const mail = await intakeFiles([file("docx"), ...Array.from({length:49},()=>file("csv"))]);
  assert.equal(mail.groups[0].kind,"mailmerge"); assert.deepEqual(mail.groups[0].candidates[0].roles,["template",...Array(49).fill("data")]);
  assert.equal((await intakeFiles([file("docx"),...Array.from({length:50},()=>file("csv"))])).tooMany,true);
  assert.ok(!(await receivers([file("docx"),file("xlsm")])).includes("document-generator"));
  assert.ok(!(await receivers([file("docx"),file("docx"),file("xlsx")])).includes("document-generator"));
});
test("(c) case, WebP, PSD, extensionless magic: WAV/ZIP/CFB stay other; only no-extension or PSD sniffs bytes", async () => {
  assert.deepEqual(await receivers([file("XLSX")]),["excel-cleaner","office","document-compressor","document-to-pdf"]);
  for (const [body, kind, suffix] of [["%PDF-test","pdf","pdf"],["RIFF0000WEBP","image","webp"],["8BPS0000image","psd","psd"],["RIFF0000WAVE","other", ""],["PK\x03\x04","other", ""],["other","other", ""]]) {
    const result = await classifyFile(new File([body],"no-extension")); assert.equal(result.kind,kind);
    if(suffix) assert.ok(result.file.name.endsWith(`.${suffix}`));
  }
  for (const [bytes, suffix] of [[[255,216,255],"jpg"],[[137,80,78,71,13,10,26,10],"png"],[[208,207,17,224,161,177,26,225],""] ] as [number[],string][]) {
    const result = await classifyFile(new File([new Uint8Array(bytes)],"raw")); assert.equal(result.kind,suffix?"image":"other");
  }
  assert.deepEqual(await receivers([new File(["8BPS0000image"],"layered")]), ["photo-editor"]);
  const named=file("unknown","%PDF"); named.slice=()=>{throw Error("must not sniff named file")}; assert.equal((await classifyFile(named)).kind,"other");
  const raw=new File(["%PDF"],"raw"); const original=raw.slice.bind(raw); let sliceArgs: unknown[]=[];
  raw.slice=(...args)=>{sliceArgs=args; return original(...args)}; await classifyFile(raw); assert.deepEqual(sliceArgs,[0,12]);
});
test("mixed groups forward only their own files; supported video routes to video-studio", async () => {
  const files=[file("csv"),file("pdf"),file("png"),file("mp4"),file("bin")]; const result=await intakeFiles(files);
  assert.equal(result.mixed,true); assert.equal(result.groups.length,5);
  for (const group of result.groups) for (const candidate of group.candidates) assert.deepEqual(candidate.files,group.files);
  assert.deepEqual(result.groups.find(group=>group.kind==="video")!.candidates.map(item=>item.receiverId),["video-studio"]);
  assert.equal(result.groups.find(group=>group.kind==="other")!.candidates.length,0);
  for (const ext of fileAccepts["video-studio"].extensions) assert.deepEqual(await receivers([file(ext)]),["video-studio"]);
  assert.deepEqual((await intakeFiles(Array.from({length:50},()=>file("mp4")))).groups[0].candidates.map(item=>item.receiverId),["video-studio"]);
  for (const ext of ["mpeg","mpg","ogv"]) assert.deepEqual(await receivers([file(ext)]),[]);
  assert.deepEqual(await receivers([file("mp4"),file("mpeg")]),[]);
});
test("PSD stays a separate intake kind so PNG plus PSD keeps both recommendation groups", async () => {
  const png = file("png");
  const psd = file("psd");
  const mixed = await intakeFiles([png, psd]);
  assert.equal(mixed.mixed, true);
  assert.equal(mixed.groups.length, 2);
  const imageGroup = mixed.groups.find(group => group.kind === "image")!;
  const psdGroup = mixed.groups.find(group => group.kind === "psd")!;
  assert.deepEqual(imageGroup.files, [png]);
  assert.deepEqual(psdGroup.files, [psd]);
  assert.deepEqual(imageGroup.candidates.filter(item => !(item.receiverId in isolatedFileAccepts)).map(item => item.receiverId),
    ["image-edit", "photo-editor", "image-privacy", "image-batch"]);
  assert.deepEqual(psdGroup.candidates.map(item => item.receiverId), ["photo-editor"]);
  assert.equal(psdGroup.candidates[0].entryPath, "/tools/photo-editor/app");
  assert.equal(imageGroup.hint, "image");
  assert.equal(psdGroup.hint, "image");
  for (const input of [psd, new File(["8BPS0000image"], "layered")]) {
    const classified = await classifyFile(input);
    assert.equal(classified.kind, "psd");
    const result = await intakeFiles([input]);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].kind, "psd");
    assert.equal(result.groups[0].hint, "image");
    assert.deepEqual(result.groups[0].candidates.map(item => item.receiverId), ["photo-editor"]);
  }
});

test("text, code, audio, archive and PDF single intake rules route to the registered receivers", async () => {
  for (const ext of ["txt", "md", "log"]) {
    const single = await intakeFiles([file(ext)]);
    assert.equal(single.groups[0].kind, "text");
    assert.deepEqual(single.groups[0].candidates.map(item => item.receiverId), ["text-tools"]);
    const pair = await intakeFiles([file(ext), file(ext)]);
    assert.deepEqual(pair.groups[0].candidates.map(item => item.receiverId), ["text-compare", "text-merger"]);
    assert.deepEqual(pair.groups[0].candidates[0].roles, ["before", "after"]);
    for (const count of [3, 50]) {
      const batch = await intakeFiles(Array.from({ length: count }, () => file(ext)));
      assert.deepEqual(batch.groups[0].candidates.map(item => item.receiverId), ["text-merger"]);
      assert.equal(batch.groups[0].candidates[0].files.length, count);
    }
  }
  for (const ext of ["json", "sql", "xml"]) {
    const single = await intakeFiles([file(ext)]);
    assert.equal(single.groups[0].kind, "code");
    assert.deepEqual(single.groups[0].candidates.map(item => item.receiverId), ext === "json" ? ["text-formatter", "data-converter"] : ["text-formatter"]);
    const pair = await intakeFiles([file(ext), file(ext)]);
    assert.deepEqual(pair.groups[0].candidates.map(item => item.receiverId), ["text-compare"]);
    assert.deepEqual(pair.groups[0].candidates[0].roles, ["before", "after"]);
  }
  for (const ext of ["yaml", "yml"]) {
    assert.equal(acceptsFile("text-formatter", file(ext)), true);
    const single = await intakeFiles([file(ext)]);
    assert.equal(single.groups[0].kind, "code");
    assert.deepEqual(single.groups[0].candidates.map(item => item.receiverId), ["text-formatter"]);
    const pair = await intakeFiles([file(ext), file(ext)]);
    assert.deepEqual(pair.groups[0].candidates.map(item => item.receiverId), ["text-compare"]);
    assert.deepEqual(pair.groups[0].candidates[0].roles, ["before", "after"]);
  }
  for (const ext of ["mp3", "wav", "m4a", "flac", "ogg", "aac"]) {
    const single = await intakeFiles([file(ext)]);
    assert.equal(single.groups[0].kind, "audio");
    assert.deepEqual(single.groups[0].candidates.map(item => item.receiverId), ["audio-studio"]);
  }
  const zipPair = await intakeFiles([file("zip"), file("zip")]);
  assert.equal(zipPair.groups[0].kind, "archive");
  assert.deepEqual(zipPair.groups[0].candidates.map(item => item.receiverId), ["folder-compare"]);
  assert.deepEqual(zipPair.groups[0].candidates[0].roles, ["before", "after"]);
  assert.deepEqual((await intakeFiles([file("zip")])).groups[0].candidates, []);
  const pdf = await intakeFiles([file("pdf")]);
  assert.deepEqual(pdf.groups[0].candidates.filter(item => item.receiverId !== "document-redactor").map(item => item.receiverId),
    ["pdf-organize", "pdf-finish", "pdf-to-image", "pdf-to-document", "document-markdown", "document-compressor"]);
  assert.equal(pdf.groups[0].candidates.some(item => item.receiverId === "document-markdown"), true);
  assert.ok(pdf.groups[0].candidates.some(item => item.receiverId === "document-redactor"));
  assert.deepEqual((await intakeFiles([file("pdf"), file("pdf")])).groups[0].candidates.filter(item => item.receiverId !== "document-redactor").map(item => item.receiverId),
    ["pdf-organize", "pdf-finish", "pdf-compare"]);
});
test("(d) intake imports only fileAccepts, never a feature page or network/parser module", () => {
  const source=readFileSync(new URL("../../src/app/fileIntake.ts",import.meta.url),"utf8");
  const ast=ts.createSourceFile("fileIntake.ts",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const collectImports=(tree:ts.SourceFile)=>{
    const specifiers:string[]=[];
    const add=(node:ts.Expression|undefined)=>{
      specifiers.push(node&&ts.isStringLiteralLike(node)?node.text:`<non-literal:${node?.getText(tree)??"missing"}>`);
    };
    const visit=(node:ts.Node)=>{
      if(ts.isImportDeclaration(node))add(node.moduleSpecifier);
      else if(ts.isExportDeclaration(node)&&node.moduleSpecifier)add(node.moduleSpecifier);
      else if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword)add(node.arguments[0]);
      ts.forEachChild(node,visit);
    };
    visit(tree);
    return specifiers;
  };
  assert.deepEqual(collectImports(ast),["./fileAccepts.ts"]);
  const sample=ts.createSourceFile("sample.ts",'import a from "./static"; export { a } from "./reexport"; void import("./dynamic"); void import(`./template`); void import(target);',ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  assert.deepEqual(collectImports(sample),["./static","./reexport","./dynamic","./template","<non-literal:target>"]);
});

// Only a full, same-format pair is eligible; no subset/truncation or cross-family guesses.
test("U5 (a)(b)(c) comparison pairs map roles in input order and honor shared receiver definitions", async () => {
  for (const [kind, extensions, expected] of [
    ["spreadsheet", ["xlsx","xlsm","xlsb","xls","csv"], "excel-compare"],
    ["pdf", ["pdf"], "pdf-compare"], ["image", ["png","jpg","jpeg","webp"], "image-compare"],
    ["office", ["docx","doc","hwp","hwpx"], "document-compare"],
  ] as const) for (const ext of extensions) {
    for (const count of [1,2,3,49,50,51]) {
      const files = Array.from({length:count}, (_,i)=>new File([String(i)], `${i}.${ext.toUpperCase()}`));
      const groups = (await intakeFiles(files)).groups;
      const comparisons = groups.flatMap(group=>group.candidates).filter(item=>item.receiverId.endsWith("-compare"));
      assert.equal(comparisons.length,count===2?1:0,`${ext}:${count}`);
      if (count!==2) continue;
      const candidate = comparisons[0]; assert.equal(candidate.receiverId,expected);
      assert.equal(groups[0].kind,kind); assert.deepEqual(candidate.files,files);
      assert.deepEqual(candidate.roles,["before","after"]);
      assert.equal(candidate.entryPath,fileAccepts[expected].paths[0]);
      assert.equal(fileAccepts[expected].max,2); assert.equal(fileAccepts[expected].kind,"inspection");
      assert.ok(candidate.files.every(file=>acceptsFile(expected,file)));
      if (kind === "office") assert.equal(groups[0].candidates.indexOf(candidate), 0);
      else assert.ok(groups[0].candidates.indexOf(candidate) >= 1);
    }
  }
  for (const files of [[file("xlsx"),file("csv")],[file("png"),file("webp")],[file("docx"),file("doc")],[file("hwp"),file("hwpx")],[file("pptx"),file("pptx")]]) {
    assert.ok(!(await intakeFiles(files)).groups.flatMap(group=>group.candidates).some(item=>item.receiverId.endsWith("-compare")));
  }
  assert.ok((await receivers([file("jpg"),file("jpeg")])).includes("image-compare"));
  const mixed=await intakeFiles([file("pdf"),file("pdf"),file("png")]);
  const candidate=mixed.groups[0].candidates.find(item=>item.receiverId==="pdf-compare")!;
  assert.equal(candidate.files.length,2); assert.ok(candidate.files.every(file=>file.name.endsWith("pdf")));
});

test("H2 exact isolated recommendations and count limits preserve every input", async () => {
  for (const [ext, expected] of [["pdf", ["document-redactor"]], ["png", ["document-redactor"]],
    ["xls", ["document-to-pdf", "xls-preserve"]], ["xlsx", ["document-to-pdf"]],
    ["docx", ["document-to-pdf"]], ["hwp", ["document-to-pdf"]], ["hwpx", ["document-to-pdf"]], ["odt", []]] as [string,string[]][]) {
    const result = await intakeFiles([file(ext)]);
    assert.deepEqual(result.groups[0].candidates.filter(item => item.receiverId in isolatedFileAccepts).map(item => item.receiverId), expected);
  }
  for (const count of [20, 21, 50]) {
    const result = await intakeFiles(Array.from({length:count},()=>file("pdf")));
    const isolated=result.groups[0].candidates.find(item=>item.receiverId==="document-redactor");
    assert.equal(Boolean(isolated),count===20); if(isolated)assert.equal(isolated.files.length,count);
  }
  const mixed=await intakeFiles([file("xls"),file("xlsx")]);
  assert.equal(mixed.groups[0].candidates.find(item=>item.receiverId==="xls-preserve")!.files.length,2);
});

test("HWP (a)(b)(c) primary editor, PDF fallback, mixed groups and exact count/case boundaries", async () => {
  for (const ext of ["hwp", "hwpx", "hml", "HWP", "HwPx", "HML"]) {
    const input = file(ext);
    const result = await intakeFiles([input]);
    assert.equal(result.groups[0].kind, "office");
    const lowerExt = ext.toLowerCase();
    const expected = ["hwp-editor", ...(lowerExt === "hml" ? [] : ["pre-send-check", "document-markdown", "table-extractor", ...(lowerExt === "hwpx" ? ["document-compressor"] : []), "document-to-pdf"])];
    assert.deepEqual(result.groups[0].candidates.map(item => item.receiverId), expected);
    assert.equal(acceptsFile("document-markdown", input), ext.toLowerCase() !== "hml");
    for (const candidate of result.groups[0].candidates) assert.deepEqual(candidate.files, [input]);
    assert.ok(acceptsFile("hwp-editor", input));
    assert.deepEqual(fileAccepts["hwp-editor"].paths, ["/tools/hwp-editor"]);
    for (const count of [0, 2, 3, 20, 21, 49, 50, 51]) {
      const batch = await intakeFiles(Array.from({ length: count }, () => file(ext)));
      const candidates = batch.groups.flatMap(group => group.candidates);
      assert.ok(!candidates.some(item => item.receiverId === "hwp-editor"), `${ext}:${count}`);
      assert.equal(candidates.some(item => item.receiverId === "document-compare"), count === 2 && ext.toLowerCase() !== "hml");
      assert.equal(candidates.some(item => item.receiverId === "document-to-pdf"), count > 0 && count <= 20 && ext.toLowerCase() !== "hml");
      assert.equal(batch.tooMany, count > 50);
      for (const candidate of candidates) assert.equal(candidate.files.length, count);
    }
    const pdf = file("pdf");
    const mixed = await intakeFiles([input, pdf]);
    assert.equal(mixed.mixed, true);
    assert.deepEqual(mixed.groups[0].candidates[0].files, [input]);
    assert.deepEqual(mixed.groups[1].candidates[0].files, [pdf]);
  }
  assert.deepEqual(await receivers([new File([], "hwp")]), []);
  for (const name of ["hidden.hwp.exe", "document.hwpx "]) assert.equal(acceptsFile("hwp-editor", new File([], name)), false);
  const mixedFormats = await intakeFiles([file("hwp"), file("hwpx")]);
  assert.deepEqual(mixedFormats.groups[0].candidates.map(item => item.receiverId), ["pre-send-check", "document-to-pdf"]);
  const preSendPair = mixedFormats.groups[0].candidates.find(item => item.receiverId === "pre-send-check")!;
  assert.deepEqual(preSendPair.roles, ["before", "after"]);
});

test("Word and HWP cross pairs propose document-compare with before and after roles", async () => {
  for (const [word, hwp] of [["docx", "hwp"], ["doc", "hwpx"], ["hwpx", "docx"], ["doc", "hwp"]] as const) {
    const files = [file(word), file(hwp)];
    const result = await intakeFiles(files);
    const candidate = result.groups[0].candidates.find(item => item.receiverId === "document-compare");
    assert.ok(candidate, `${word} + ${hwp} must offer document-compare`);
    assert.deepEqual(candidate.files, files);
    assert.deepEqual(candidate.roles, ["before", "after"]);
    assert.equal(candidate.entryPath, "/tools/document-compare");
  }
});

test("HWPX templates pair with spreadsheet data for document-generator mailmerge intake", async () => {
  for (const dataExt of ["xlsx", "csv"]) {
    const result = await intakeFiles([file("hwpx"), file(dataExt)]);
    assert.equal(result.groups[0].kind, "mailmerge");
    const candidate = result.groups[0].candidates[0];
    assert.equal(candidate.receiverId, "document-generator");
    assert.equal(candidate.entryPath, "/tools/document-generator");
    assert.deepEqual(candidate.roles, ["template", "data"]);
    assert.equal(candidate.files.length, 2);
  }
  assert.equal(acceptsFile("document-generator", file("hwpx")), true);
  const single = await intakeFiles([file("hwpx")]);
  assert.deepEqual(single.groups[0].candidates.map(item => item.receiverId), ["hwp-editor", "pre-send-check", "document-markdown", "table-extractor", "document-compressor", "document-to-pdf"]);
  const twoTemplates = await intakeFiles([file("hwpx"), file("docx"), file("xlsx")]);
  assert.ok(!twoTemplates.groups.some(group => group.kind === "mailmerge"));
});

test("two spreadsheet files recommend excel-lookup only for a pair", async () => {
  assert.ok((await receivers([file("xlsx"), file("csv")])).includes("excel-lookup"));
  assert.ok(!(await receivers([file("xlsx"), file("xlsm"), file("csv")])).includes("excel-lookup"));
  assert.ok(!(await receivers([file("xlsx")])).includes("excel-lookup"));
});
