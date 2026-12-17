"""Generate a reproducible summary without publishing random signatures or keys."""

import hashlib
import json
import subprocess
from pathlib import Path

import rfc8785
from actorport import loads, verify_history

base = Path(__file__).resolve().parent
cases = json.loads((base / "cases.json").read_text())
node = json.loads(
    subprocess.check_output(
        ["node", base / "probe.cjs"], input=json.dumps(list(cases.values())).encode()
    )
)
lines = [
    "case\tnode\tpython\tcanonical_bytes\tpython_verifies_node_export\tnode_sha256"
]
for (name, raw), result in zip(cases.items(), node["results"], strict=True):
    node_ok = "error" not in result
    match = verified = "n/a"
    try:
        encoded = rfc8785.dumps(loads(raw))
        py_status = "accept"
    except ValueError:
        py_status = "reject"
    if node_ok:
        if py_status == "accept":
            match = "equal" if result["encoded"].encode() == encoded else "different"
        assert hashlib.sha256(result["encoded"].encode()).hexdigest() == result["hash"]
        try:
            verify_history(
                result["entries"],
                result["proof"],
                node["key"].encode(),
                actor="example",
            )
            verified = "pass"
        except ValueError:
            verified = "reject"
    lines.append(
        "\t".join(
            [
                name,
                "accept" if node_ok else "reject",
                py_status,
                match,
                verified,
                result.get("hash", "-"),
            ]
        )
    )
print("\n".join(lines))
