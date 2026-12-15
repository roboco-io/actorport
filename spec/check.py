"""Run TLC against the proposal and three deliberately broken copies."""
import shutil
import subprocess
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parent
source = (root / "ActorCommit.tla").read_text()
cases = {
    "safe": (None, None, None),
    "duplicate": ("          /\\ count = 0", "          /\\ count < 2", "AtMostOnce"),
    "audit": ("audit' = audit + 1", "audit' = audit", "AuditMatches"),
    "task": ("task' = TRUE", "task' = FALSE", "WorkRecorded"),
}
for name, (before, after, rule) in cases.items():
    with tempfile.TemporaryDirectory() as tmp:
        model = source
        if before:
            if source.count(before) != 1:
                raise SystemExit(f"Review the {name} mutation after the model change")
            model = source.replace(before, after)
        Path(tmp, "ActorCommit.tla").write_text(model)
        shutil.copy(root / "ActorCommit.cfg", tmp)
        run = subprocess.run(
            ["tlc", "-workers", "1", "ActorCommit.tla"], cwd=tmp,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=60,
        )
        expected = (f"Invariant {rule} is violated" if rule else
                    "Model checking completed. No error has been found.")
        if expected not in run.stdout or bool(run.returncode) != bool(rule):
            raise SystemExit(run.stdout)
        print(name, expected)
