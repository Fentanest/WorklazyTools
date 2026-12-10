import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { createTempOutputDir, createTempOutputFile, requireExistingInput } from "../helpers/temp-output.mjs";

const helperUrl = pathToFileURL(path.resolve("tests/helpers/temp-output.mjs")).href;

test("temporary output directory is removed on both success and failure, and failure prints the env-var hint", () => {
  for (const shouldFail of [false, true]) {
    const script = `
      import fs from "node:fs";
      import path from "node:path";
      import { createTempOutputDir } from ${JSON.stringify(helperUrl)};
      const out = createTempOutputDir({ envVar: "TEST_KEEP_OUT", prefix: "worklazy-helper-unit-" });
      fs.writeFileSync(path.join(out.path, "sample.txt"), "ok");
      console.log(out.path);
      if (${shouldFail}) process.exit(1);
    `;
    const env = { ...process.env };
    delete env.TEST_KEEP_OUT;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" });
    assert.equal(run.status, shouldFail ? 1 : 0);
    const createdDir = run.stdout.trim();
    assert.ok(createdDir.startsWith(os.tmpdir()), `unexpected dir: ${createdDir}`);
    assert.equal(fs.existsSync(createdDir), false, "temporary directory must be removed after exit");
    if (shouldFail) {
      assert.match(run.stderr, /Re-run with TEST_KEEP_OUT=<path> to keep artifacts\./);
    } else {
      assert.equal(run.stderr, "");
    }
  }
});

test("explicit env var keeps directory and file outputs across cleanup", async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "worklazy-helper-keep-"));
  const explicitDir = path.join(scratch, "kept-dir");
  const explicitFile = path.join(scratch, "nested", "report.json");
  try {
    process.env.TEST_HELPER_KEEP_DIR = explicitDir;
    process.env.TEST_HELPER_KEEP_FILE = explicitFile;
    const dirOut = createTempOutputDir({ envVar: "TEST_HELPER_KEEP_DIR", prefix: "unused-" });
    const fileOut = createTempOutputFile({ envVar: "TEST_HELPER_KEEP_FILE", prefix: "unused-", fileName: "fallback.json" });
    assert.equal(dirOut.keep, true);
    assert.equal(dirOut.path, explicitDir);
    assert.equal(fileOut.keep, true);
    assert.equal(fileOut.path, explicitFile);
    fs.writeFileSync(path.join(dirOut.path, "a.txt"), "kept");
    fs.writeFileSync(fileOut.path, "{}");
    await dirOut.cleanup();
    await fileOut.cleanup();
    assert.equal(fs.existsSync(path.join(explicitDir, "a.txt")), true);
    assert.equal(fs.existsSync(explicitFile), true);
  } finally {
    delete process.env.TEST_HELPER_KEEP_DIR;
    delete process.env.TEST_HELPER_KEEP_FILE;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("temporary output file removes its parent temp directory on exit", () => {
  const script = `
    import fs from "node:fs";
    import { createTempOutputFile } from ${JSON.stringify(helperUrl)};
    const report = createTempOutputFile({ envVar: "TEST_REPORT_PATH", prefix: "worklazy-file-unit-", fileName: "report.json" });
    fs.writeFileSync(report.path, "{}");
    console.log(JSON.stringify({ path: report.path, root: report.root }));
  `;
  const env = { ...process.env };
  delete env.TEST_REPORT_PATH;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" });
  assert.equal(run.status, 0);
  const { path: filePath, root } = JSON.parse(run.stdout.trim());
  assert.ok(filePath.endsWith("report.json"));
  assert.equal(fs.existsSync(root), false);
});

test("requireExistingInput fails clearly when env var or path is missing", () => {
  delete process.env.TEST_MISSING_INPUT;
  assert.throws(
    () => requireExistingInput({ envVar: "TEST_MISSING_INPUT", description: "synthetic fixtures", producer: "node scripts/gen.mjs --out <dir>" }),
    /Missing required environment variable TEST_MISSING_INPUT.*scripts\/gen\.mjs/,
  );
  process.env.TEST_MISSING_INPUT = path.join(os.tmpdir(), "nonexistent-worklazy-input-dir-xyz");
  try {
    assert.throws(
      () => requireExistingInput({ envVar: "TEST_MISSING_INPUT", description: "synthetic fixtures", requiredFile: "sample.pdf" }),
      /TEST_MISSING_INPUT path does not exist:.*sample\.pdf/,
    );
  } finally {
    delete process.env.TEST_MISSING_INPUT;
  }
});
