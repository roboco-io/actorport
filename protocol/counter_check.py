"""Check the Rust worker with raw assignments and fixed RFC 0001 replies."""
import json
from pathlib import Path
import subprocess
import sys

from counter_reducer import reduce_counter
from integer_check import check

sample = Path(__file__).with_name("counter-event.json").read_bytes()
vectors = json.loads(Path(__file__).with_name("counter-worker.json").read_bytes())
for vector in vectors:
    event = sample
    if "replace" in vector:
        before, after = (s.encode() for s in vector["replace"])
        if sample.count(before) != 1:
            raise SystemExit(f"Invalid replacement in {vector['id']}")
        event = sample.replace(before, after)
    child = subprocess.run([sys.argv[1], "--local"], input=event,
                           capture_output=True, timeout=5)
    if "error" in vector:
        expected = f'Error: "{vector["error"]}"'.encode()
        matches = (child.returncode == 1 and not child.stdout
                   and child.stderr.strip() == expected)
    else:
        reply = dict(vector["reply"], binding=json.loads(event)["binding"])
        expected = json.dumps(reply, sort_keys=True, separators=(",", ":")).encode()
        if child.returncode != 0 or check(child.stdout) != ("canonical", expected):
            raise SystemExit(f"Rust worker mismatch in {vector['id']}")
        proposal = reduce_counter(json.loads(event))
        matches = check(json.dumps(proposal).encode()) == ("canonical", expected)
    if not matches:
        raise SystemExit(f"Python worker mismatch in {vector['id']}")
