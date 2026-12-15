"""Check the two copies of one command and one competing command."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parent
model = (root / "Concurrent.tla").read_text()
cases = [
    (None, None, None),
    (r"Command(w) \notin receipts", "TRUE", "NoDoubleEffect"),
    ("seen[w] = version", "TRUE", "NoLostUpdate"),
    (r"intake' = intake \cup {w}", "intake' = intake", "IntakeFirst"),
    (r"receipts' = receipts \cup {Command(w)}", 'receipts\' = receipts \\cup {"bad"}', "ReceiptMatches"),
    ('stage[w] = "unacknowledged"', 'stage[w] = "read"', "NoFalseAck"),
]
for old, new, invariant in cases:
    with tempfile.TemporaryDirectory() as folder:
        text = model
        if old:
            assert text.count(old) == 1
            text = text.replace(old, new)
        Path(folder, "Concurrent.tla").write_text(text)
        cfg = (root / "Concurrent.cfg").read_text()
        if invariant:
            cfg = "INIT Init\nNEXT Next\nINVARIANT " + invariant + "\n"
        Path(folder, "Concurrent.cfg").write_text(cfg)
        result = subprocess.run(["tlc", "-workers", "1", "Concurrent.tla"],
            cwd=folder, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=120)
        expected = (f"Invariant {invariant} is violated" if invariant
                    else "Model checking completed. No error has been found.")
        if expected not in result.stdout or bool(result.returncode) != bool(invariant):
            raise SystemExit(result.stdout)
        print(expected)
