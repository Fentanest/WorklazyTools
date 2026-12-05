#!/usr/bin/env python3
"""Shared local helpers for the agent-ops evidence tools.

No model API calls, no daemon, no global settings. The Codex companion
dispatch path was removed on 2026-12-05 when the Codex subscription ended.
"""
from __future__ import annotations
import contextlib
import hashlib
import json
import os
from pathlib import Path
import subprocess
from typing import Any

if os.name == "nt":
    import msvcrt
else:
    import fcntl


class OpsError(RuntimeError):
    pass


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def run(argv: list[str], cwd: Path, *, env: dict | None = None, timeout: float = 30) -> str:
    try:
        result = subprocess.run(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise OpsError("PROCESS_START_OR_TIMEOUT; inspect the recorded launch before retrying") from None
    if result.returncode:
        # Provider and tool stderr may contain the task. Do not echo it.
        raise OpsError("COMMAND_FAILED_EXIT_" + str(result.returncode))
    return result.stdout.decode("utf-8", errors="replace")


def git(root: Path, *args: str) -> str:
    return run(["git", *args], root).strip()


def repo_root(path: str | Path) -> Path:
    p = Path(path).expanduser().resolve()
    top = Path(git(p, "rev-parse", "--show-toplevel")).resolve()
    if top != p:
        raise OpsError("WORKSPACE_MUST_BE_WORKTREE_ROOT")
    return top


def state_home(root: Path) -> Path:
    common = Path(git(root, "rev-parse", "--git-common-dir"))
    if not common.is_absolute():
        common = root / common
    home = common.resolve() / "agent-ops"
    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    return home


def atomic_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False)
        fp.write("\n"); fp.flush(); os.fsync(fp.fileno())
    os.replace(tmp, path)


@contextlib.contextmanager
def locked(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with path.open("a+") as fp:
        if os.name == "nt":
            # msvcrt.LK_LOCK gives up after ~10 s; keep waiting like flock does.
            fp.seek(0)
            while True:
                try:
                    msvcrt.locking(fp.fileno(), msvcrt.LK_LOCK, 1)
                    break
                except OSError:
                    continue
            try:
                yield
            finally:
                fp.seek(0)
                msvcrt.locking(fp.fileno(), msvcrt.LK_UNLCK, 1)
            return
        fcntl.flock(fp, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fp, fcntl.LOCK_UN)


def read_json(path: Path, default=None):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        raise OpsError("INVALID_STATE_FILE: " + path.name) from None
