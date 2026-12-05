#!/usr/bin/env python3
"""Deterministic evidence checks and review-boundary records.

Python 3.10+ / Linux / git. No third-party Python dependencies and no model
API calls: requirement evidence is pinned by hash for the implementer's report
and the formal review, not judged here. Formal review is dispatched through
Paseo (Neon, or Opus for Neon's own fixes); the Codex companion dispatch path
was removed on 2026-12-05 when the Codex subscription ended. No daemon or
automatic Stop hook is installed.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import time
from fnmatch import fnmatchcase
from typing import Any

from secret_scan import SensitiveContentError, reject_secrets
from ops_common import (OpsError, atomic_json, digest, git, locked, read_json,
                        repo_root, run, state_home)

VERSION = 1
MAX_FILE_BYTES = 5 * 1024 * 1024
BLOCKED_PARTS = {".git", "node_modules", ".ssh", ".aws", ".gnupg", "secrets", "credentials"}
BLOCKED_ROOTS = {"data", "logs", "backups"}
WITHDRAWN_REVIEW_ERROR = (
    "CODEX_REVIEW_DISPATCH_WITHDRAWN: Codex 구독 해지로 dispatch-review 는 사용할 수 "
    "없습니다. Paseo Neon/Opus 검수를 사용하세요."
)


def canonical(data: Any) -> bytes:
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def safe_id(value: Any) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}", value):
        raise OpsError("INVALID_IDENTIFIER")
    return value


def source_path(root: Path, relative: str) -> Path:
    if not isinstance(relative, str) or "\\" in relative or "\x00" in relative:
        raise OpsError("INVALID_SOURCE_PATH")
    p = PurePosixPath(relative)
    if p.is_absolute() or not p.parts or any(x in {".", ".."} for x in p.parts):
        raise OpsError("PATH_OUTSIDE_REPOSITORY")
    if any(x in BLOCKED_PARTS or x.lower().startswith(".env") for x in p.parts) or p.parts[0] in BLOCKED_ROOTS:
        raise OpsError("SENSITIVE_PATH_BLOCKED: " + relative)
    if p.suffix.lower() in {".pem", ".key", ".p12", ".pfx", ".jks", ".sqlite", ".db"}:
        raise OpsError("SENSITIVE_OR_RUNTIME_FILE_BLOCKED")
    target = root.joinpath(*p.parts)
    # No symlink escape, including a symlinked parent folder.
    cursor = root
    for part in p.parts:
        cursor = cursor / part
        if cursor.is_symlink():
            raise OpsError("SYMLINK_EVIDENCE_REFUSED: " + relative)
    if not target.resolve().is_relative_to(root.resolve()):
        raise OpsError("PATH_OUTSIDE_REPOSITORY")
    return target


def read_source(root: Path, relative: str) -> bytes:
    file = source_path(root, relative)
    if not file.is_file():
        raise OpsError("EVIDENCE_FILE_MISSING: " + relative)
    if file.stat().st_size > MAX_FILE_BYTES:
        raise OpsError("SOURCE_FILE_TOO_LARGE: " + relative)
    return file.read_bytes()


def excerpt(root: Path, spec: dict) -> dict:
    data = read_source(root, spec["path"])
    try:
        lines = data.decode("utf-8").splitlines()
    except UnicodeDecodeError:
        raise OpsError("NON_TEXT_EVIDENCE; use the established visual or binary verification procedure") from None
    start, end = spec.get("start_line", 1), spec.get("end_line", len(lines))
    if (isinstance(start, bool) or isinstance(end, bool) or not isinstance(start, int) or not isinstance(end, int)
            or start < 1 or end < start or end > len(lines) or end - start >= 500):
        raise OpsError("INVALID_OR_TOO_WIDE_EVIDENCE_RANGE")
    content = "\n".join(f"{i + 1}: {lines[i]}" for i in range(start - 1, end))
    reject_secrets(content)
    return {"path": spec["path"], "start_line": start, "end_line": end,
            "sha256": digest(data), "source": content}


def git_names(root: Path, *args: str) -> list[str]:
    result = subprocess.run(["git", *args], cwd=root, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    if result.returncode:
        raise OpsError("GIT_QUERY_FAILED")
    return [x.decode("utf-8") for x in result.stdout.split(b"\0") if x]


def resolve_commit(root: Path, value: str) -> str:
    if not isinstance(value, str) or value.startswith("-") or len(value) > 200:
        raise OpsError("INVALID_BASE_COMMIT")
    return git(root, "rev-parse", "--verify", value + "^{commit}")


def changed_paths(root: Path, base: str) -> list[str]:
    return sorted(set(git_names(root, "diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", base, "--")
                      + git_names(root, "ls-files", "--others", "--exclude-standard", "-z")))


def identity(root: Path, base: str, extra_paths: list[str] = ()) -> dict:
    changed = changed_paths(root, base)
    all_paths = sorted(set(changed) | set(extra_paths))
    hashes: dict[str, Any] = {}
    for relative in all_paths:
        path = source_path(root, relative)
        if path.exists():
            if not path.is_file() or path.stat().st_size > MAX_FILE_BYTES:
                raise OpsError("UNSUPPORTED_CHANGED_FILE: " + relative)
            hashes[relative] = {"sha256": digest(path.read_bytes()), "executable": bool(path.stat().st_mode & 0o111)}
        else:
            hashes[relative] = None
    # HEAD is metadata, not the content key: committing identical bytes doesn't invalidate a check.
    return {"base": base, "head": git(root, "rev-parse", "HEAD"), "paths": hashes, "changed": changed,
            "digest": digest(canonical({"base": base, "paths": hashes}))}


def substantive_lines(root: Path, base: str, config: dict) -> tuple[int, list[str]]:
    total = 0; excluded: list[str] = []
    for path in changed_paths(root, base):
        source_path(root, path)  # Block sensitive names before git reads a diff.
        if any(fnmatchcase(path, pat) for pat in config.get("line_count_exclude_globs", [])):
            excluded.append(path); continue
        raw = run(["git", "diff", "--no-ext-diff", "--no-textconv", "--numstat", base, "--", path], root)
        if raw.strip():
            for row in raw.splitlines():
                pieces = row.split("\t", 2)
                if len(pieces) < 3 or not pieces[0].isdigit() or not pieces[1].isdigit():
                    # A binary/unknown change cannot silently look small.
                    total += config["review"]["max_lines"]
                else:
                    total += int(pieces[0]) + int(pieces[1])
        elif (root / path).is_file():
            data = read_source(root, path)
            total += len(data.splitlines()) or 1
    return total, excluded


def load_config(root: Path) -> dict:
    config = read_json(root / "docs/agent-ops-config.json")
    if not isinstance(config, dict) or config.get("schema_version") != VERSION:
        raise OpsError("MISSING_OR_INVALID_AGENT_OPS_CONFIG")
    gemini = config["models"].get("gemini")
    if gemini is not None and (not isinstance(gemini, str) or not gemini.strip()):
        raise OpsError("INVALID_GEMINI_MODEL")
    for key in ("max_tasks", "max_lines"):
        value = config["review"][key]
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            raise OpsError("INVALID_REVIEW_LIMIT")
    return config


def validate_task(root: Path, task: dict) -> tuple[dict, dict, list[str]]:
    if task.get("schema_version") != VERSION:
        raise OpsError("INVALID_TASK_SCHEMA")
    for key in ("task_id", "batch_id"):
        safe_id(task.get(key))
    if task.get("request_mode") != "plan-and-implement" or task.get("implementation_authorized") is not True:
        raise OpsError("THIS_COMMAND_RECORDS_IMPLEMENTATION; plan-only is not implementation approval")
    if not isinstance(task.get("area"), str) or not task["area"].strip():
        raise OpsError("MISSING_AREA")
    plan = task.get("approved_plan")
    if not isinstance(plan, dict) or not re.fullmatch(r"[a-f0-9]{64}", str(plan.get("sha256", ""))):
        raise OpsError("APPROVED_PLAN_HASH_REQUIRED")
    original = excerpt(root, plan)
    if original["sha256"] != plan["sha256"]:
        raise OpsError("APPROVED_PLAN_CHANGED; reconcile the authoritative requirements first")
    reqs = task.get("requirements")
    if not isinstance(reqs, list) or not 1 <= len(reqs) <= 16:
        raise OpsError("REQUIRE_1_TO_16_BOUNDED_REQUIREMENTS")
    ids = [safe_id(r.get("id")) for r in reqs]
    if any(i in {"impact", "coverage", "boundary"} for i in ids):
        raise OpsError("RESERVED_REQUIREMENT_ID")
    if len(set(ids)) != len(ids):
        raise OpsError("DUPLICATE_REQUIREMENT_IDS")
    paths = [plan["path"]]
    for req in reqs:
        if not isinstance(req.get("text"), str) or not req["text"].strip() or len(req["text"]) > 3000:
            raise OpsError("INVALID_REQUIREMENT_TEXT")
        if not isinstance(req.get("evidence"), list) or not 1 <= len(req["evidence"]) <= 8:
            raise OpsError("EVIDENCE_SELECTORS_REQUIRED")
        paths += [s["path"] for s in req["evidence"]]
    if not isinstance(task.get("tests"), list):
        raise OpsError("TESTS_LIST_REQUIRED")
    if not task["tests"] and not task.get("no_tests_reason"):
        raise OpsError("EMPTY_TEST_LIST_REQUIRES_EXPLICIT_REASON")
    for test in task["tests"]:
        safe_id(test["id"])
        if test.get("kind", "unit") not in {"unit", "browser", "build", "static"}:
            raise OpsError("INVALID_DECLARED_TEST_KIND")
        paths += test.get("input_paths", [])
    contract = {"task_id": task["task_id"], "approved_plan": plan,
                "requirements": [{"id": r["id"], "text": r["text"]} for r in reqs],
                "tests": task["tests"], "no_tests_reason": task.get("no_tests_reason")}
    return contract, original, sorted(set(paths))


def task_inputs(root: Path, task: dict) -> list[str]:
    _, _, extra = validate_task(root, task)
    return extra


def load_ledger(root: Path) -> dict:
    data = read_json(state_home(root) / "reviews.json", {"schema_version": VERSION, "batches": {}})
    if data.get("schema_version") != VERSION or not isinstance(data.get("batches"), dict):
        raise OpsError("INVALID_REVIEW_LEDGER")
    return data


def save_ledger(root: Path, data: dict):
    atomic_json(state_home(root) / "reviews.json", data)


def evidence_hashes(root: Path, paths: list[str]) -> dict:
    return {p: digest(read_source(root, p)) for p in sorted(set(paths))}


def test_environment(argv: list[str]) -> dict:
    exe = shutil.which(argv[0]) if argv else None
    stat = Path(exe).resolve().stat() if exe else None
    env = {"platform": sys.platform, "python": sys.version.split()[0],
           "executable": str(Path(exe).resolve()) if exe else None,
           "executable_size": stat.st_size if stat else None,
           "executable_mtime_ns": stat.st_mtime_ns if stat else None,
           "variables": {k: os.environ.get(k) for k in ("TZ", "LANG", "LC_ALL", "NODE_ENV", "PYTHONHASHSEED")}}
    reject_secrets(json.dumps(env))
    return env


def test_count(text: str, argv: list[str]) -> int | None:
    rust = re.findall(r"(?m)^test result:\s*(?:ok|FAILED)\.\s*(\d+) passed;\s*(\d+) failed;", text)
    if rust:
        return sum(int(passed) + int(failed) for passed, failed in rust)
    vitest = re.findall(r"(?m)^\s*Tests\s+(\d+) passed", text)
    if vitest:
        return int(vitest[-1])
    matches = re.findall(r"(?m)^# tests\s+(\d+)\s*$", text)
    if not matches:
        matches = re.findall(r"\bRan\s+(\d+)\s+tests?\b", text)
    if not matches:
        matches = re.findall(r"\b(\d+) passed\b", text)
    if matches:
        return int(matches[-1])
    # go test -json emits one pass/fail/skip action per named test.
    count = 0
    for line in text.splitlines():
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if isinstance(item, dict) and item.get("Action") in {"pass", "fail", "skip"} and item.get("Test"):
            count += 1
    return count or None


def run_test(root: Path, task: dict, test_id: str, argv: list[str], kind: str, timeout: float) -> dict:
    validate_task(root, task)
    safe_id(test_id)
    specs = [t for t in task["tests"] if t["id"] == test_id]
    if len(specs) != 1 or not specs[0].get("input_paths"):
        raise OpsError("TEST_MUST_BE_DECLARED_WITH_RELEVANT_INPUT_PATHS")
    if not argv or not all(isinstance(x, str) and "\x00" not in x for x in argv):
        raise OpsError("TEST_COMMAND_REQUIRED")
    if kind != specs[0].get("kind", "unit"):
        raise OpsError("TEST_KIND_CONFLICT_WITH_APPROVED_MANIFEST")
    reject_secrets(json.dumps(argv))
    environment = test_environment(argv)
    before = evidence_hashes(root, specs[0]["input_paths"])
    start = time.time()
    try:
        proc = subprocess.run(argv, cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, timeout=timeout, check=False)
        output, code = proc.stdout.decode("utf-8", errors="replace"), proc.returncode
    except subprocess.TimeoutExpired:
        output, code = "TIMEOUT; partial output is not proof of completion", None
    except OSError:
        output, code = "EXECUTION_UNAVAILABLE", None
    try:
        reject_secrets(output)
    except SensitiveContentError:
        output, code = "OUTPUT_WITH_SENSITIVE_CONTENT_REDACTED", None
    unchanged = before == evidence_hashes(root, specs[0]["input_paths"])
    selected = test_count(output, argv)
    passed = code == 0 and unchanged and (kind in {"build", "static"} or selected is not None and selected > 0)
    record = {"id": test_id, "task_id": task["task_id"], "batch_id": task["batch_id"],
              "argv": argv, "kind": kind, "cwd": str(root), "input_hashes": before,
              "exit_code": code, "selected_count": selected, "passed": passed,
              "source_unchanged": unchanged, "timestamp": start, "duration_seconds": time.time() - start,
              "environment": environment}
    folder = state_home(root) / "test-receipts" / task["batch_id"] / task["task_id"]
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    log = folder / (test_id + ".log")
    log.write_text(output, encoding="utf-8"); os.chmod(log, 0o600)
    record["log_sha256"], record["log_path"] = digest(log.read_bytes()), str(log)
    atomic_json(folder / (test_id + ".json"), record)
    return record


def valid_tests(root: Path, task: dict) -> tuple[list[dict], list[str]]:
    valid, invalid = [], []
    for spec in task["tests"]:
        path = state_home(root) / "test-receipts" / task["batch_id"] / task["task_id"] / (spec["id"] + ".json")
        receipt = read_json(path)
        if not isinstance(receipt, dict) or receipt.get("passed") is not True:
            invalid.append(spec["id"]); continue
        log = Path(receipt.get("log_path", ""))
        if (set(receipt.get("input_hashes", {})) != set(spec.get("input_paths", []))
                or receipt["input_hashes"] != evidence_hashes(root, spec["input_paths"])
                or not log.is_file() or digest(log.read_bytes()) != receipt.get("log_sha256")
                or receipt.get("kind") != spec.get("kind", "unit")
                or receipt.get("environment") != test_environment(receipt.get("argv", []))):
            invalid.append(spec["id"]); continue
        valid.append({"id": spec["id"], "exit_code": receipt["exit_code"], "selected_count": receipt["selected_count"],
                      "kind": receipt["kind"], "evidence": str(path), "reused": True})
    return valid, invalid


def known_high_risk(paths: list[str], task: dict, config: dict) -> list[str]:
    reasons = []
    for path in paths:
        for rule in config.get("high_risk_paths", []):
            if fnmatchcase(path, rule["glob"]):
                reasons.append(rule["reason"])
    # Model-reported risk can ESCALATE only; it cannot erase a deterministic flag.
    reasons += [str(x) for x in task.get("high_risk_reasons", [])]
    return sorted(set(reasons))


def check_task(root: Path, task: dict) -> dict:
    config = load_config(root)
    contract, original, extras = validate_task(root, task)
    base = resolve_commit(root, task["base_commit"])
    contract_hash = digest(canonical(contract))
    snap = identity(root, base, extras)
    key = digest(canonical({"contract": contract_hash, "source": snap["digest"],
                            "evidence": [r["evidence"] for r in task["requirements"]],
                            "policy": digest(canonical(config))}))
    home = state_home(root)
    with locked(home / "reviews.lock"):
        ledger = load_ledger(root)
        batch = ledger["batches"].setdefault(task["batch_id"], {"base_commit": base, "last_review_commit": base,
            "area": task["area"], "tasks": {}, "reviews": {}, "status": "collecting"})
        if batch["base_commit"] != base:
            raise OpsError("BATCH_BASE_CHANGED; keep the existing evidence or open a new batch")
        previous = batch["tasks"].get(task["task_id"])
        if previous and previous["contract_hash"] != contract_hash:
            raise OpsError("TASK_CONTRACT_CHANGED; do not weaken requirements in place; use a new explicitly approved version")
        if previous and previous.get("assessment_key") == key and previous.get("assessment_status") == "complete":
            # Revalidate test evidence even when the assessment is cached.
            _, bad = valid_tests(root, task)
            if not bad:
                cached = dict(previous["summary"])
                pending_now = [t for t in batch["tasks"].values() if t.get("reviewed_assessment_key") != t.get("assessment_key")]
                lines_now, excluded_now = substantive_lines(root, batch["last_review_commit"], config)
                cached.update(pending_tasks=len(pending_now), substantive_lines=lines_now,
                              count_excluded_paths=excluded_now, deduplicated=True)
                if previous.get("reviewed_assessment_key") == key:
                    cached.update(action="no_new_changes", status="review_passed_for_recorded_candidate")
                elif cached.get("action") in {"continue_accumulating", "review_required"} and (
                        batch.get("force_review") or len(pending_now) >= config["review"]["max_tasks"] or lines_now >= config["review"]["max_lines"]):
                    cached["action"] = "review_required"
                return cached
        if previous and previous.get("assessment_key") == key and previous.get("assessment_status") == "assessing":
            raise OpsError("ASSESSMENT_ALREADY_RESERVED; inspect the existing process before retrying")
        batch["tasks"][task["task_id"]] = {"contract_hash": contract_hash, "assessment_key": key,
            "assessment_status": "assessing", "task": task, "source_digest": snap["digest"],
            "reviewed_assessment_key": (previous or {}).get("reviewed_assessment_key"), "started_at": time.time()}
        save_ledger(root, ledger)
    tests, bad_tests = valid_tests(root, task)
    answers = []
    risk = known_high_risk(snap["changed"], task, config)
    errors = []
    try:
        if bad_tests:
            errors.append("required_test_evidence_missing_or_stale")
        # Evidence is pinned (path, range, hash) for the implementer report and the formal review.
        # No model judges support here: "not_assessed" is never a pass.
        for req in task["requirements"]:
            evidence = [excerpt(root, s) for s in req["evidence"]]
            answers.append({"id": req["id"], "verdict": "not_assessed",
                            "evidence": [{k: e[k] for k in ("path", "start_line", "end_line", "sha256")} for e in evidence]})
    except OpsError as error:
        errors.append(str(error))
    if identity(root, base, extras)["digest"] != snap["digest"]:
        errors.append("source_changed_during_assessment")
    incomplete = len(answers) != len(task["requirements"])
    with locked(home / "reviews.lock"):
        ledger = load_ledger(root); batch = ledger["batches"][task["batch_id"]]
        entry = batch["tasks"][task["task_id"]]
        if entry["assessment_key"] != key:
            raise OpsError("ASSESSMENT_SUPERSEDED; result not applied")
        baseline = batch["last_review_commit"]
        lines, excluded = substantive_lines(root, baseline, config)
        pending = [t for t in batch["tasks"].values() if t.get("reviewed_assessment_key") != t.get("assessment_key")]
        reasons = list(risk)
        if len(pending) >= config["review"]["max_tasks"]: reasons.append("task_limit")
        if lines >= config["review"]["max_lines"]: reasons.append("line_limit")
        if task.get("completion_requested"): reasons.append("final_completion_requested")
        if task["area"] != batch["area"]:
            # Explicitly changed approved area closes a batch. For semantic comparisons use boundary.
            reasons.append("approved_area_changed")
        if bad_tests:
            action = "repair_or_run_required_tests"
        elif errors or incomplete:
            action = "collect_evidence"
        elif reasons or batch.get("force_review"):
            action = "review_required"
        else:
            action = "continue_accumulating"
        summary = {"task_id": task["task_id"], "batch_id": task["batch_id"], "action": action,
                   "status": "implementation_done_review_pending" if action in {"continue_accumulating", "review_required"} else "unverified",
                   "source_digest": snap["digest"], "assessment_key": key, "requirements": answers,
                   "required_tests_missing": bad_tests, "tests": tests, "review_reasons": sorted(set(reasons)),
                   "pending_tasks": len(pending), "substantive_lines": lines, "count_excluded_paths": excluded,
                   "errors": errors,
                   "approved_plan": {k: original[k] for k in ("path", "start_line", "end_line", "sha256")},
                   "not_a_formal_review": True}
        entry.update({"assessment_status": "complete" if not errors else "unverified", "summary": summary,
                      "requirements": contract["requirements"], "input_paths": extras})
        if reasons: batch["force_review"] = True
        batch["status"] = "review_pending" if action == "review_required" else "collecting"
        save_ledger(root, ledger)
    return summary


def boundary(root: Path, batch_id: str, event: str, next_description: str = "") -> dict:
    safe_id(batch_id)
    with locked(state_home(root) / "reviews.lock"):
        ledger = load_ledger(root); batch = ledger["batches"].get(batch_id)
        if not batch: raise OpsError("BATCH_NOT_FOUND")
        pending = [t for t in batch["tasks"].values() if t.get("assessment_key") != t.get("reviewed_assessment_key")]
        if not pending: return {"action": "nothing_pending", "batch_id": batch_id}
    if event == "area":
        # No model decides "same area": an announced area change closes the batch conservatively.
        if not next_description.strip(): raise OpsError("NEXT_AREA_DESCRIPTION_REQUIRED")
        needs, reason = True, "area_change_announced"
    elif event in {"final", "integrate", "deploy", "high-risk", "manual"}:
        needs, reason = True, event
    else: raise OpsError("INVALID_BOUNDARY_EVENT")
    if needs:
        with locked(state_home(root) / "reviews.lock"):
            ledger = load_ledger(root); batch = ledger["batches"][batch_id]
            batch["force_review"] = True; batch["boundary_reason"] = reason; batch["status"] = "review_pending"
            save_ledger(root, ledger)
    return {"batch_id": batch_id, "action": "review_required" if needs else "continue_accumulating", "reason": reason}


def dispatch_review(root: Path, batch_id: str, review_workspace: str, plugin_arg: str | None = None) -> dict:
    """Codex companion review dispatch was removed on 2026-12-05.

    Formal review now runs as a Paseo agent (Neon, or Opus for Neon's own
    fixes). Keeping this command as a clear failure prevents anyone from
    believing a Codex job was launched after the subscription ended.
    """
    safe_id(batch_id)
    raise OpsError(WITHDRAWN_REVIEW_ERROR)


def summary_status(root: Path) -> dict:
    ledger = load_ledger(root)
    return {"batches": {bid: {"area": b["area"], "status": b["status"], "base": b["last_review_commit"],
        "pending_tasks": [tid for tid, t in b["tasks"].items() if t.get("assessment_key") != t.get("reviewed_assessment_key")],
        "reviews": [{k: r.get(k) for k in ("key", "status", "job_id", "candidate", "workspace")} for r in b["reviews"].values()]}
        for bid, b in ledger["batches"].items()}}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("doctor")
    p = sub.add_parser("check"); p.add_argument("--task", required=True)
    p = sub.add_parser("run-test"); p.add_argument("--task", required=True); p.add_argument("--id", required=True); p.add_argument("--kind", choices=["unit", "browser", "build", "static"], default="unit"); p.add_argument("--timeout", type=float, default=600); p.add_argument("command", nargs=argparse.REMAINDER)
    p = sub.add_parser("boundary"); p.add_argument("--batch", required=True); p.add_argument("--event", choices=["area", "final", "integrate", "deploy", "high-risk", "manual"], required=True); p.add_argument("--next-description", default="")
    p = sub.add_parser("dispatch-review", help="removed: Codex subscription ended; use Paseo Neon/Opus review"); p.add_argument("--batch", required=True); p.add_argument("--review-worktree")
    sub.add_parser("status")
    args = parser.parse_args()
    try:
        root = repo_root(args.repo); config = load_config(root)
        if args.cmd == "doctor":
            result = {"python": sys.version.split()[0], "gemini_model": config["models"]["gemini"],
                      "implementation_model": config["models"]["implementation"], "review_model": config["models"]["review"]}
        elif args.cmd == "run-test":
            cmd = args.command[1:] if args.command and args.command[0] == "--" else args.command
            result = run_test(root, read_json(Path(args.task)), args.id, cmd, args.kind, args.timeout)
        elif args.cmd == "check":
            task = read_json(Path(args.task)); result = check_task(root, task)
        elif args.cmd == "boundary": result = boundary(root, args.batch, args.event, args.next_description)
        elif args.cmd == "dispatch-review": result = dispatch_review(root, args.batch, args.review_worktree or "")
        else: result = summary_status(root)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 2 if result.get("action") in {"collect_evidence", "repair_or_run_required_tests"} or result.get("passed") is False else 0
    except (OpsError, SensitiveContentError, KeyError, TypeError, ValueError, OSError) as error:
        message = str(error) if isinstance(error, (OpsError, SensitiveContentError)) else "INVALID_INPUT_OR_LOCAL_IO; inspect the supplied paths and schema"
        print(json.dumps({"status": "blocked_or_unverified", "error": message}, ensure_ascii=False)); return 2


if __name__ == "__main__":
    raise SystemExit(main())
