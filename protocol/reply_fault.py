"""Test-only interpreter proxy. Alter a real counter response before Rust sees it."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time


def frame(body):
    return len(body).to_bytes(4, "big") + body


def inject(raw, fault):
    if len(raw) < 4 or int.from_bytes(raw[:4], "big") != len(raw) - 4:
        raise ValueError("invalid source frame")
    reply = json.loads(raw[4:])
    if fault == "truncate":
        return raw[:-1]
    if fault == "repeat":
        return raw + raw
    if fault == "duplicate":
        return frame(b'{"kind":"proposal",' + raw[5:])
    if fault == "reverse":
        reply["plan"].reverse()
    elif fault == "reject":
        reply = dict(binding=reply["binding"], kind="reject", reason="range")
    elif fault == "delay":
        time.sleep(3)
        return raw
    elif fault == "previous":
        return raw
    else:
        raise ValueError(fault)
    return frame(json.dumps(reply).encode())


if "ACTORPORT_ARTIFACT_HASH" in os.environ:
    raise RuntimeError("host configuration leaked")
program, fault = json.loads(Path(__file__).with_suffix(".json").read_text())
request = sys.stdin.buffer.read()
if fault == "previous":
    # Complete the original assignment after the host replaced its execution.
    event = json.loads(request[4:])
    if event["binding"]["executionId"] != "e2":
        raise ValueError("expected replacement execution")
    event["binding"]["executionId"] = "e1"
    request = frame(json.dumps(event).encode())
raw = subprocess.check_output([program, *sys.argv[1:]], input=request, timeout=5)
sys.stdout.buffer.write(inject(raw, fault))
