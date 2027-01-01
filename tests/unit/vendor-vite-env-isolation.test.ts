import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { sanitizedSubprocessEnv as sanitizeOfficeFastEnv } from "../../scripts/vendor-office-fast.mjs";
import { sanitizedSubprocessEnv as sanitizePptistEnv } from "../../scripts/vendor-pptist.mjs";

const sanitizers = [
  ["vendor-office-fast", sanitizeOfficeFastEnv],
  ["vendor-pptist", sanitizePptistEnv],
] as const;

test("sanitizedSubprocessEnv strips VITE_ keys while preserving system env and input immutability", () => {
  for (const [label, sanitize] of sanitizers) {
    const sourceEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: "/home/runner",
      NODE_ENV: "production",
      npm_config_cache: "/home/runner/.npm",
      INVITE_ORIGIN: "https://example.invalid",
      VITE_BASE_PATH: "/",
      VITE_SITE_URL: "https://worklazy.net/",
      VITE_EXTRA_LEAK: "1",
    };

    const sanitized = sanitize(sourceEnv);

    assert.deepEqual(
      sanitized,
      {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: "/home/runner",
        NODE_ENV: "production",
        npm_config_cache: "/home/runner/.npm",
        INVITE_ORIGIN: "https://example.invalid",
      },
      `${label} must strip only VITE_-prefixed keys`,
    );
    assert.equal(sourceEnv.VITE_BASE_PATH, "/");
    assert.equal(sourceEnv.VITE_SITE_URL, "https://worklazy.net/");
    assert.equal(sourceEnv.VITE_EXTRA_LEAK, "1");

    const hadProbe = Object.prototype.hasOwnProperty.call(process.env, "VITE_CI_ISOLATION_PROBE");
    const previousProbe = process.env.VITE_CI_ISOLATION_PROBE;
    process.env.VITE_CI_ISOLATION_PROBE = "leak";
    try {
      const fromLiveEnv = sanitize();
      assert.equal(
        Object.keys(fromLiveEnv).some((key) => key.startsWith("VITE_")),
        false,
        `${label} default process.env sanitization leaked VITE_ keys`,
      );
      assert.equal(fromLiveEnv.PATH, process.env.PATH);
    } finally {
      if (hadProbe) {
        process.env.VITE_CI_ISOLATION_PROBE = previousProbe;
      } else {
        delete process.env.VITE_CI_ISOLATION_PROBE;
      }
    }
  }
});

test("child process launched with sanitizedSubprocessEnv receives zero VITE_ variables", () => {
  for (const [label, sanitize] of sanitizers) {
    const rawOutput = execFileSync(
      process.execPath,
      [
        "-e",
        'process.stdout.write(JSON.stringify({ viteKeys: Object.keys(process.env).filter((k) => k.startsWith("VITE_")), marker: process.env.NON_VITE_MARKER }))',
      ],
      {
        encoding: "utf8",
        env: sanitize({
          ...process.env,
          NON_VITE_MARKER: label,
          VITE_BASE_PATH: "/",
          VITE_SITE_URL: "https://worklazy.net/",
          VITE_EXTRA_LEAK: "1",
        }),
      },
    );
    const parsed = JSON.parse(rawOutput) as { viteKeys: string[]; marker: string };
    assert.deepEqual(parsed.viteKeys, []);
    assert.equal(parsed.marker, label);
  }
});

test("vendor-office-fast and vendor-pptist pass sanitizedSubprocessEnv to every execFileSync call", () => {
  const projectRoot = path.resolve(import.meta.dirname, "../..");
  for (const relPath of ["scripts/vendor-office-fast.mjs", "scripts/vendor-pptist.mjs"]) {
    const source = fs.readFileSync(path.join(projectRoot, relPath), "utf8");
    const callMatches = [...source.matchAll(/\bexecFileSync\s*\([\s\S]*?\}\s*\);/g)];
    assert.equal(callMatches.length, 2, `${relPath} expected 2 execFileSync call sites`);
    for (const [callSite] of callMatches) {
      assert.match(callSite, /\benv:\s*sanitizedSubprocessEnv\(process\.env\)/);
    }
  }
});
