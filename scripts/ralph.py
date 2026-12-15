"""Run repeatable, bounded implementation passes on an isolated branch."""
import argparse
import datetime
import fcntl
from pathlib import Path
import subprocess
import sys
import time
import os
os.umask(0o077)

root = Path(__file__).resolve().parents[1]
state = root / ".actorport" / "ralph"
state.mkdir(parents=True, exist_ok=True)
prompt = (root / "scripts/ralph-prompt.md").read_text()
lock = (state / "controller.lock").open("w")
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=root, text=True).strip()


def report(message):
    when = datetime.datetime.now(datetime.timezone.utc).isoformat()
    with (state / "controller.log").open("a") as log:
        print(when, message, file=log, flush=True)
    print(when, message, flush=True)


def run(cmd, out, timeout):
    with out.open("a") as log:
        return subprocess.run(cmd, cwd=root, stdin=subprocess.DEVNULL,
                              stdout=log, stderr=subprocess.STDOUT,
                              timeout=timeout).returncode


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--passes", type=int, required=True)
    parser.add_argument("worker", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if not args.worker or not 1 <= args.passes <= 100:
        parser.error("Use --passes 1..100 and a worker command accepting a final prompt.")
    branch = git("branch", "--show-current")
    if not branch.startswith("work/v1-") or git("status", "--porcelain"):
        sys.exit("Start with a clean work/v1-* branch.")
    unchanged = 0
    for _ in range(args.passes):
        if (state / "STOP").exists():
            report("Operator stop")
            return
        if git("branch", "--show-current") != branch:
            sys.exit("Branch changed")
        start = git("rev-parse", "HEAD")
        out = state / (str(time.time_ns()) + ".log")
        report(f"Starting {start} {out.name}")
        result = run([*args.worker, prompt], out, 3600)
        if result:
            report(f"Worker failed {result}. See {out.name}")
            return 1
        waiting = "WAITING_FOR_EVIDENCE" in out.read_text(errors="replace").splitlines()[-8:]
        if git("rev-parse","HEAD") != start or git("branch","--show-current") != branch:
            report("Unexpected Git change. Review before continuing.")
            return 1
        if not git("status","--porcelain"):
            unchanged += 1
        else:
            if run(["npm","test"],out,900) or run(["git","diff","--check"],out,60):
                unchanged += 1
                report("Validation failed. Preserve the diff for repair.")
            else:
                paths = git("ls-files","--modified","--deleted","--others","--exclude-standard").splitlines()
                allowed = ("src/","test/","docs/","examples/","spec/")
                files = {"package.json","package-lock.json","README.md","tsconfig.json"}
                if not paths or "docs/v1.md" in paths or any(p not in files and not p.startswith(allowed) for p in paths):
                    report("Review unexpected paths before committing.")
                    return 1
                git("add","--",*paths)
                git("diff","--cached","--check")
                git("commit","-m","Advance ActorPort release checks for " + ", ".join(paths[:3]))
                report(f"Verified {git('rev-parse','HEAD')}")
                unchanged=0
        if waiting or unchanged>=3:
            report("Waiting for evidence or stalled. Inspect progress and remaining gates.")
            return 1
    report("Pass budget reached. Check remaining release criteria.")


if __name__=="__main__":
    sys.exit(main())
