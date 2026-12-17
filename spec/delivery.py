"""Mutation controls for a scheduled, durable outbox entry."""

import subprocess
import tempfile
from pathlib import Path

source = Path(__file__).with_name("Delivery.tla").read_text()
for old, new, rule in [
    ("IF receipt THEN effects ELSE effects + 1", "effects + 1", "OnlyOnce"),
    (r"pending /\ due /\ decision", r"pending /\ decision", "NoEarlyDelivery"),
    (
        'decision = "none" /\\ decision\' = "cancel"',
        'decision\' = "cancel"',
        "CancelWins",
    ),
    (r'(decision = "cancel" \/ receipt)', "TRUE", "DurableUntilDone"),
]:
    if source.count(old) != 1:
        raise SystemExit(f"Review the {rule} mutation")
    with tempfile.TemporaryDirectory() as scratch:
        Path(scratch, "Delivery.tla").write_text(source.replace(old, new))
        Path(scratch, "Delivery.cfg").write_text(
            f"INIT Init\nNEXT Next\nINVARIANT {rule}\n"
        )
        result = subprocess.run(
            ["tlc", "-workers", "1", "Delivery.tla"],
            cwd=scratch,
            check=False,
            timeout=60,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        if (
            not result.returncode
            or f"Invariant {rule} is violated" not in result.stdout
        ):
            raise SystemExit(result.stdout)
        print("Detected", rule)
