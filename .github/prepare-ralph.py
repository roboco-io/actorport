"""Prepare a reviewed local brief. Never import text from a public issue."""
import argparse
import fcntl
import json
from pathlib import Path
import subprocess

REPO = "roboco-io/actorport"


def validate(issue):
    labels = {label["name"] for label in issue["labels"]}
    if issue["state"] != "OPEN" or not {"confirmed", "ralph-ready"} <= labels:
        raise SystemExit("Expected an open, confirmed, ralph-ready issue.")
    if labels & {"needs-triage", "needs-reproduction"}:
        raise SystemExit("Finish triage before handing off work.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("number", type=int)
    parser.add_argument("brief", type=Path)
    args = parser.parse_args()
    if args.number < 1 or not Path("scripts/ralph.py").is_file():
        parser.error("Use a positive issue number in a Ralph development checkout.")
    branch = subprocess.check_output(["git", "branch", "--show-current"], text=True)
    if not branch.startswith("work/v1-") or subprocess.check_output(["git", "status", "--porcelain"]):
        parser.error("Use a clean work/v1-* branch.")
    brief = args.brief.read_text().strip()
    if not brief or len(brief) > 4000:
        parser.error("Provide a reviewed brief of 1 to 4,000 characters.")
    state = Path(".actorport/ralph")
    state.mkdir(parents=True, exist_ok=True)
    with (state / "controller.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.error("The controller is running. Wait for an idle checkout.")
        issue = json.loads(subprocess.check_output([
            "gh", "issue", "view", str(args.number), "--repo", REPO,
            "--json", "state,labels,url",
        ]))
        url = f"https://github.com/{REPO}/issues/{args.number}"
        if issue["url"] != url:
            parser.error("Expected an ActorPort issue.")
        validate(issue)
        section = f"\n## Reviewed task for the next iteration\n\n{url}\n\n{brief}\n"
        with (state / "progress.md").open("a+") as log:
            log.seek(0)
            if not log.read().endswith(section):
                log.write(section)
    print(f"Prepared {url} for local review. No worker started.")


if __name__ == "__main__":
    main()
