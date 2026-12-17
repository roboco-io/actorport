"""Test Git push behavior against a throwaway local remote."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

hook = Path(__file__).with_name("pre-push.py")
fake = """
import json
from pathlib import Path
import subprocess
def rev(ref):
    return subprocess.check_output(["git", "rev-parse", ref], text=True).strip()
out = Path(".actorport/ralph/verification/1")
out.mkdir(parents=True)
names = "tests interop ActorCommit Concurrent Delivery commit-controls concurrent-controls delivery-controls compatibility pack install-archive doctor cli"
report = dict(base=rev("HEAD"), tree=rev("HEAD^{tree}"), result="passed", full=True,
              checks=[dict(name=n,result="passed") for n in names.split()])
(out / "report.json").write_text(json.dumps(report))
"""


def git(*args):
    return subprocess.check_output(["git", *args], cwd=repo, text=True).strip()


def push(allowed, *refs):
    p = subprocess.run(["git", "push", str(remote), *refs], cwd=repo,
                       capture_output=True, text=True)
    if (p.returncode == 0) != allowed:
        raise RuntimeError(p.stderr)
    return p.stderr


with tempfile.TemporaryDirectory() as tmp:
    repo = Path(tmp) / "client"
    repo.mkdir()
    remote = Path(tmp) / "remote.git"
    git("init", "--quiet", "--bare", str(remote))
    git("init", "--quiet", "-b", "candidate")
    git("config", "user.name", "Test")
    git("config", "user.email", "local@example.invalid")
    git("config", "commit.gpgsign", "false")
    scripts = repo / "scripts"
    scripts.mkdir()
    gate = scripts / "verify.py"
    shutil.copyfile(hook, scripts / hook.name)
    subprocess.run([sys.executable, "scripts/pre-push.py", "--install"], cwd=repo, check=True)
    gate.write_text(fake)
    git("add", ".")
    git("commit", "-qm", "Passing candidate")
    git("branch", "good")
    git("tag", "-a", "vtest", "-m", "Test")
    gate.write_text("raise SystemExit(1)")
    git("commit", "-qam", "Broken candidate")
    gate.write_text(fake)
    push(False, "good", "candidate")
    if git("ls-remote", str(remote)):
        raise RuntimeError("A partial push reached the remote")
    if push(True, "good", "vtest").count("Evidence in") != 1:
        raise RuntimeError("Expected one check for two refs at the same commit")
    for bad in ('report["tree"]="wrong"', 'report["full"]=False', 'report["checks"]=[]'):
        gate.write_text(fake.replace('(out /', bad + '\n(out /'))
        git("commit", "-qam", "Invalid evidence")
        push(False, "candidate")
    push(True, ":refs/heads/good")
    print("Push checks passed")
