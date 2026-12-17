"""Run repeatable, bounded implementation passes on an isolated branch."""

import argparse
import datetime
import fcntl
import os
import subprocess
import sys
import time
from pathlib import Path

os.umask(0o077)

root = Path(__file__).resolve().parents[1]
state = root / ".actorport" / "ralph"
state.mkdir(parents=True, exist_ok=True)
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
        return subprocess.run(
            cmd,
            cwd=root,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            timeout=timeout,
            check=False,
        ).returncode


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--track", choices=["default", "rust"], default="default")
    parser.add_argument("--passes", type=int, required=True)
    parser.add_argument("worker", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if not args.worker or not 1 <= args.passes <= 100:
        parser.error(
            "Use --passes 1..100 and a worker command accepting a final prompt."
        )
    prompt_file = "rust-prompt.md" if args.track == "rust" else "ralph-prompt.md"
    prompt = (root / "scripts" / prompt_file).read_text()
    branch = git("branch", "--show-current")
    if not branch.startswith("work/v1-") or git("status", "--porcelain"):
        sys.exit("Start with a clean work/v1-* branch.")
    unchanged = 0
    failed = False
    for _ in range(args.passes):
        if (state / "STOP").exists():
            report("Operator stop")
            return
        if git("branch", "--show-current") != branch:
            sys.exit("Branch changed")
        start = git("rev-parse", "HEAD")
        out = state / (str(time.time_ns()) + ".log")
        report(f"Starting {start} {out.name} track={args.track}")
        result = run([*args.worker, prompt], out, 3600)
        if result:
            report(f"Worker failed {result}. See {out.name}")
            return 1
        waiting = (
            "WAITING_FOR_EVIDENCE" in out.read_text(errors="replace").splitlines()[-8:]
        )
        if (
            git("rev-parse", "HEAD") != start
            or git("branch", "--show-current") != branch
        ):
            report("Unexpected Git change. Review before continuing.")
            return 1
        if not git("status", "--porcelain"):
            unchanged += 1
        else:
            if git("diff", "--cached", "--name-only") or git(
                "diff", "HEAD", "--name-only", "--", "scripts"
            ):
                report(
                    "Worker changed the index or controller files. Review before continuing."
                )
                return 1
            if run(
                [
                    sys.executable,
                    "scripts/verify.py",
                    "--iteration",
                    "--track",
                    args.track,
                ],
                out,
                1800,
            ):
                failed = True
                unchanged += 1
                report(
                    f"Verification failed. Preserve the diff for repair. See {out.name}"
                )
            else:
                marker = out.read_text(errors="replace").splitlines()[-1]
                if (
                    not marker.startswith("VERIFIED_TREE ")
                    or git("rev-parse", "HEAD") != start
                    or git("branch", "--show-current") != branch
                    or git("diff", "--cached", "--name-only")
                ):
                    report(
                        "Candidate changed or missing verification result. Review before continuing."
                    )
                    return 1
                tree = marker.split()[1]
                if (state / "STOP").exists():
                    report("Stop requested after verification.")
                    return 1
                paths = (
                    git("diff", "--name-only", "--no-renames", "-z", start, tree)
                    .rstrip("\0")
                    .split("\0")
                )
                git("add", "-A", "--", *paths)
                if git("write-tree") != tree:
                    report(
                        "Staged content differs from verified tree. Review the index."
                    )
                    return 1
                git(
                    "commit",
                    "-m",
                    (
                        "Advance Rust migration in "
                        if args.track == "rust"
                        else "Advance ActorPort release checks for "
                    )
                    + ", ".join(paths[:3]),
                )
                report(
                    f"Verified {git('rev-parse', 'HEAD')} tree {tree}. See {out.name}"
                )
                unchanged = 0
                failed = False
        if waiting or unchanged >= 3:
            report(
                "Waiting for evidence or stalled. Inspect progress and remaining gates."
            )
            return 1
    report("Pass budget reached. Check remaining release criteria.")
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
