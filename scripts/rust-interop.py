"""Use a clean Python verifier and fresh Node exports against the Rust binary."""

import json
import subprocess
import tempfile
from pathlib import Path

from actorport import verify_history

root = Path(__file__).resolve().parents[1]
binary = root / "rust/target/debug/actorport-verify"
cases = json.loads((root / "research/protocol/cases.json").read_text())
observed = json.loads(
    subprocess.check_output(
        ["node", root / "research/protocol/probe.cjs"],
        input=json.dumps(list(cases.values())).encode(),
        cwd=root,
    )
)
portable = {
    "ascii",
    "utf16-key-order",
    "nfc",
    "nfd",
    "null-vs-absent",
    "safe-integer",
    "large-id-string",
}


def expect(ok, *args):
    run = subprocess.run([binary, *args], capture_output=True, timeout=15, check=False)
    if run.returncode != (0 if ok else 1):
        raise RuntimeError(f"unexpected verdict for {args[0]}: {run.returncode}")
    return run.stdout.removesuffix(b"\n")


with tempfile.TemporaryDirectory() as tmp:
    raw, history, proof, key = [
        Path(tmp) / f for f in ("input", "history", "proof", "key")
    ]
    key.write_text(observed["key"])
    for name, result in zip(cases, observed["results"], strict=True):
        raw.write_bytes(cases[name].encode())
        data = expect(name in portable, "canonical", raw)
        if name not in portable:
            continue
        if data != result["encoded"].encode():
            raise RuntimeError(f"canonicalization mismatch in {name}")
        history.write_text(json.dumps(result["entries"]))
        proof.write_text(json.dumps(result["proof"]))
        head = verify_history(
            result["entries"], result["proof"], key.read_bytes(), actor="example"
        )
        if json.loads(expect(True, "verify", "example", history, proof, key)) != head:
            raise RuntimeError(f"checkpoint mismatch in {name}")
        expect(False, "verify", "unexpected", history, proof, key)
        result["entries"][0]["caller"] = "changed"
        history.write_text(json.dumps(result["entries"]))
        expect(False, "verify", "example", history, proof, key)
print(
    f"{len(cases)} raw inputs, {len(portable)} Node to Python/Rust signed exports, wrong actor and tamper controls passed"
)
