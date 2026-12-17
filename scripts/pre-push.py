#!/usr/bin/env python3
"""ActorPort managed pre-push hook. Install once per clone."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time


def git(*args, cwd=None):
    return subprocess.check_output(["git", *args], cwd=cwd, text=True).strip()


def install():
    if subprocess.run(["git", "config", "--get", "core.hooksPath"],
                      stdout=subprocess.DEVNULL).returncode != 1:
        sys.exit("Check core.hooksPath before installing the repository hook.")
    dest = Path(git("rev-parse", "--git-path", "hooks/pre-push"))
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_symlink() or (dest.exists() and not dest.read_bytes().startswith(
            b'#!/usr/bin/env python3\n"""ActorPort managed pre-push hook.')):
        sys.exit(f"Existing hook preserved at {dest}. Integrate manually.")
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
        tmp.write(Path(__file__).read_bytes())
    os.chmod(tmp.name, 0o755)
    os.replace(tmp.name, dest)
    print("Installed", dest.resolve())


def verify(commit):
    tree = git("rev-parse", commit + "^{tree}")
    evidence = Path(git("rev-parse", "--git-common-dir")).resolve() / "actorport-checks" / commit / str(time.time_ns())
    evidence.mkdir(parents=True)
    print(f"Checking {commit}. Evidence in {evidence}", file=sys.stderr, flush=True)
    with tempfile.TemporaryDirectory(prefix="actorport-push-") as folder:
        repo = Path(folder) / "candidate"
        git("clone", "--quiet", "--shared", "--no-checkout", ".", str(repo))
        git("checkout", "--quiet", "--detach", commit, cwd=repo)
        try:
            subprocess.run([sys.executable, "scripts/verify.py"], cwd=repo, check=True)
            report, = (repo / ".actorport/ralph/verification").glob("*/report.json")
            data = json.loads(report.read_text())
            passed = {c["name"] for c in data["checks"] if c["result"] == "passed"}
            required = {"tests", "interop", "ActorCommit", "Concurrent", "Delivery",
                        "commit-controls", "concurrent-controls", "delivery-controls",
                        "compatibility", "pack", "install-archive", "doctor", "cli"}
            if (repo / "rust/Cargo.toml").exists():
                required.update({"rust-audit", "rust-format", "rust-clippy", "rust-tests", "rust-interop"})
            if (repo / "rust/src/worker.rs").exists():
                required.update({"rust-lambda", "lambda-e2e", "push-controls"})
            if (repo / "rust/aws/Cargo.toml").exists():
                required.update({"dynamo-audit", "dynamo-build", "dynamo-e2e"})
            if (data["base"] != commit or data["tree"] != tree or not data["full"]
                    or data["result"] != "passed" or required - passed):
                sys.exit(f"Missing or mismatched full verification for {commit}. Missing {required - passed}")
        finally:
            logs = repo / ".actorport/ralph"
            if logs.exists():
                shutil.copytree(logs, evidence / "ralph", symlinks=True)


def main():
    if sys.argv[1:] == ["--install"]:
        install()
        return
    updates = [line.split() for line in sys.stdin.buffer]
    for name in git("rev-parse", "--local-env-vars").splitlines():
        os.environ.pop(name, None)
    commits = {}
    for _, oid, _, old in updates:
        if not oid.strip(b"0"):
            continue
        commit = git("rev-parse", "--verify", oid.decode() + "^{commit}")
        if old.strip(b"0") and subprocess.run(
                ["git", "cat-file", "-e", old.decode() + "^{commit}"],
                stderr=subprocess.DEVNULL).returncode == 0:
            git("diff", "--check", old.decode() + "^{commit}", commit)
        else:
            git("diff-tree", "--root", "-r", "--check", commit)
        commits[commit] = None
    for commit in commits:
        verify(commit)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        sys.exit(f"ActorPort blocked push. {exc}")
