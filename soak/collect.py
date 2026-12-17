"""Collect the dedicated trial on this host, then remove only its pinned stack."""

from pathlib import Path
import json
import os
import re
import subprocess
import time

os.chdir(Path(__file__).resolve().parents[1])
os.umask(0o077)
state = Path(".actorport")
start = int((state / "start").read_text())
stack = (state / "stack-id").read_text().strip()
manifest = state / "candidate.json"
candidate = json.loads(manifest.read_text()) if manifest.exists() else None
name = candidate["name"] if candidate else "ActorPortSoakV1"
if (
    not re.fullmatch("ActorPortSoakV1|ActorPortRC[a-f0-9]{12}", name)
    or f":stack/{name}/" not in stack
    or ":ap-northeast-2:" not in stack
):
    raise SystemExit("Unexpected stack ID")
os.environ.update(AWS_PROFILE="roboco", AWS_REGION="ap-northeast-2")
aws = ["aws", "cloudformation"]
end = start / 1000 + 4326 * 60
print("Collection deadline", end, flush=True)
while time.time() < end:
    time.sleep(min(900, max(1, end - time.time())))
for attempt in range(12):
    try:
        status = subprocess.run(["node", "soak/status.cjs"], timeout=240)
        if status.returncode not in (0, 2):
            raise ValueError("Collection failed")
        report = json.loads((state / "results.json").read_text())["report"]
        if (
            report.get("candidate") != candidate
            or report["start"] != start
            or report["result"] not in ("pass", "fail")
        ):
            raise ValueError("Mismatched report")
        if not (state / "STOP").exists():
            subprocess.run(aws + ["delete-stack", "--stack-name", stack], check=True)
            subprocess.run(
                aws + ["wait", "stack-delete-complete", "--stack-name", stack],
                check=True,
            )
            print("Trial stack deleted", flush=True)
        break
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(error, flush=True)
        time.sleep(300)
else:
    raise SystemExit("Check the trial stack manually")
