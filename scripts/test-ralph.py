"""Drive the real controller in a temporary repository, without an AI worker."""

import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

if not __debug__:
    raise SystemExit("Run without Python optimization so assertions stay enabled")

root = Path(__file__).resolve().parents[1]
evidence = root / ".actorport/ralph/rehearsals" / str(time.time_ns())
evidence.mkdir(parents=True)
print(evidence, flush=True)


def execute(*args):
    return subprocess.check_output(args, cwd=repo, text=True).strip()


def git(*args):
    return execute("git", *args)


def trial(name, worker, expect, change_during_tests=False):
    head = git("rev-parse", "HEAD")
    state = repo / ".actorport/ralph/verification"
    before = set(state.glob("*"))
    proc = subprocess.Popen(
        [
            sys.executable,
            "scripts/ralph.py",
            "--passes",
            "1",
            sys.executable,
            "-c",
            worker,
        ],
        cwd=repo,
    )
    if change_during_tests:
        while proc.poll() is None:
            if any((d / "tests.log").exists() for d in set(state.glob("*")) - before):
                (repo / "docs/drift.md").write_text("Unverified edit\n")
                break
            time.sleep(0.1)
    code = proc.wait(timeout=1800)
    assert (code == 0) == expect, (name, code)
    added = set(state.glob("*")) - before
    if added:
        (folder,) = added
        shutil.copytree(folder, evidence / name)
        report = json.loads((folder / "report.json").read_text())
        assert (report["result"] == "passed") == expect
    if expect:
        assert git("rev-parse", "HEAD") != head
        assert git("rev-parse", "HEAD^{tree}") == report["tree"]
        assert not git("status", "--porcelain")
    else:
        assert git("rev-parse", "HEAD") == head
        assert not git("diff", "--cached", "--name-only")
        assert git("status", "--porcelain")
    print(name, "OK", flush=True)
    return report if added else None


with tempfile.TemporaryDirectory(prefix="ap-verify-test-") as temp:
    repo = Path(temp)
    for f in (
        subprocess.check_output(["git", "ls-files", "-z"], cwd=root)
        .decode()
        .split("\0")
    ):
        if not f:
            continue
        (repo / f).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / f, repo / f, follow_symlinks=False)
    git("init", "-q", "-b", "work/v1-rehearsal")
    git("config", "user.name", "ActorPort test")
    git("config", "user.email", "local@example.invalid")
    git("config", "commit.gpgsign", "false")
    git("add", ".")
    git("commit", "-qm", "Baseline")
    assert (
        trial("docs", "open('docs/check.md','w').write('Evidence\\n')", True)["full"]
        is False
    )
    failed = trial("drift", "open('docs/check.md','a').write('More\\n')", False, True)
    assert "changed during verification" in failed["error"]
    (repo / "docs/drift.md").unlink()
    git("restore", "docs/check.md")
    model = repo / "spec/ActorCommit.tla"
    content = model.read_text()
    broken = content.replace("audit' = audit + 1", "audit' = audit")
    assert content != broken
    result = trial(
        "model", f"open('spec/ActorCommit.tla','w').write({broken!r})", False
    )
    assert "AuditMatches" in (evidence / "model/ActorCommit/report.md").read_text()
    git("restore", "spec/ActorCommit.tla")
    assert trial(
        "full", "open('src/index.ts','a').write('// Verification rehearsal.\\n')", True
    )["full"]
