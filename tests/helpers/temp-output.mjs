import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const trackedTemporary = new Set();
let exitHookInstalled = false;

function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", (code) => {
    for (const entry of [...trackedTemporary]) {
      entry.cleanupSync();
      if (code !== 0) entry.writeFailureHint();
    }
  });
}

function normalizeExplicit(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function createEntry({ root, target, keep, envVar, cliFlag, label }) {
  let cleaned = false;
  let hintWritten = false;
  const keepInstruction = envVar
    ? `${envVar}=<path>`
    : cliFlag
      ? `${cliFlag} <path>`
      : "an explicit output path";
  const failureHint = `Re-run with ${keepInstruction} to keep artifacts.`;

  const cleanupSync = () => {
    if (cleaned) return;
    cleaned = true;
    if (keep) return;
    fs.rmSync(root, { recursive: true, force: true });
  };

  const writeFailureHint = () => {
    if (keep || hintWritten) return;
    hintWritten = true;
    process.stderr.write(`[${label}] Temporary artifacts were removed. ${failureHint}\n`);
  };

  const entry = {
    path: target,
    dir: target,
    root,
    keep,
    envVar,
    cliFlag,
    failureHint,
    cleanupSync,
    writeFailureHint,
    async cleanup() {
      cleanupSync();
    },
  };

  if (!keep) {
    trackedTemporary.add(entry);
    installExitHook();
  }
  return entry;
}

/**
 * Resolves a test output directory.
 * - When the caller provides `explicitPath` or `process.env[envVar]`, uses and
 *   keeps that path.
 * - Otherwise creates a unique temporary directory under `os.tmpdir()` and
 *   removes it on `cleanup()` and process exit (both pass and fail).
 */
export function createTempOutputDir({ envVar, explicitPath, cliFlag, prefix = "worklazy-test-", subpath } = {}) {
  const configured = normalizeExplicit(explicitPath ?? (envVar ? process.env[envVar] : undefined));
  const label = prefix.replace(/-+$/, "") || "test-output";
  if (configured) {
    const root = path.resolve(configured);
    const target = subpath ? path.join(root, subpath) : root;
    fs.mkdirSync(target, { recursive: true });
    return createEntry({ root, target, keep: true, envVar, cliFlag, label });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const target = subpath ? path.join(root, subpath) : root;
  if (subpath) fs.mkdirSync(target, { recursive: true });
  return createEntry({ root, target, keep: false, envVar, cliFlag, label });
}

/**
 * Resolves a single output file path (for example, a JSON report).
 * - When `explicitPath` or `process.env[envVar]` is set, ensures its parent
 *   directory exists and keeps the file.
 * - Otherwise creates a unique temporary directory containing `fileName` and
 *   removes the directory on `cleanup()` and process exit.
 */
export function createTempOutputFile({ envVar, explicitPath, cliFlag, prefix = "worklazy-test-", fileName = "output.json" } = {}) {
  const configured = normalizeExplicit(explicitPath ?? (envVar ? process.env[envVar] : undefined));
  const label = prefix.replace(/-+$/, "") || "test-output";
  if (configured) {
    const target = path.resolve(configured);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    return createEntry({ root: path.dirname(target), target, keep: true, envVar, cliFlag, label });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const target = path.join(root, fileName);
  return createEntry({ root, target, keep: false, envVar, cliFlag, label });
}

/**
 * Validates an external input path supplied via environment variable instead of
 * silently reading a hardcoded `/tmp/...` location.
 */
export function requireExistingInput({ envVar, description, requiredFile, producer }) {
  const configured = normalizeExplicit(process.env[envVar]);
  const how = producer ? ` Generate or supply it via ${producer}.` : "";
  if (!configured) {
    throw new Error(`Missing required environment variable ${envVar} (${description}).${how}`);
  }
  const resolved = path.resolve(configured);
  const checkTarget = requiredFile ? path.join(resolved, requiredFile) : resolved;
  if (!fs.existsSync(checkTarget)) {
    throw new Error(`${envVar} path does not exist: ${checkTarget} (${description}).${how}`);
  }
  return resolved;
}
