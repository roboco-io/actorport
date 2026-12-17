"""Verify one Git tree in a disposable checkout. Keep evidence outside it."""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / ".actorport" / "ralph"


def git(*args, index=None):
    env = os.environ.copy()
    if index:
        env["GIT_INDEX_FILE"] = str(index)
    return subprocess.check_output(["git", *args], cwd=ROOT, env=env, text=True)


def snapshot(index):
    git("read-tree", "HEAD", index=index)
    git("add", "-A", "--", ".", index=index)
    return git("write-tree", index=index).strip()


def skills_root():
    override = os.environ.get("PSTACK_SKILLS")
    if override:
        return Path(override).expanduser().resolve()
    cache = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))
    candidates = list(cache.glob("plugins/cache/*/pstack/*/skills"))
    if not candidates:
        raise RuntimeError("Set PSTACK_SKILLS to the installed pstack skills directory")
    return max(
        candidates,
        key=lambda x: tuple(
            int(v) if v.isdigit() else 0 for v in x.parent.name.split(".")
        ),
    )


def run_gate(source, evidence, tree, paths, full, index):
    manifest = {
        "base": git("rev-parse", "HEAD").strip(),
        "tree": tree,
        "paths": paths,
        "full": full,
        "checks": [],
        "result": "failed",
    }
    env = os.environ.copy()
    env.pop("ACTORPORT_BIN", None)
    env.pop("PYTHONOPTIMIZE", None)
    env.update(
        npm_config_audit="false",
        npm_config_fund="false",
        npm_config_prefer_offline="true",
    )
    jar = Path.home() / ".local/share/tlaplus/1.7.4/tla2tools.jar"
    if jar.is_file():
        env.setdefault("TLA2TOOLS", str(jar))

    def check(name, *cmd, extra=None, timeout=300):
        record = {"name": name, "log": name + ".log", "result": "failed"}
        manifest["checks"].append(record)
        print("Checking", name, flush=True)
        log = evidence / record["log"]
        with log.open("w") as output:
            result = subprocess.run(
                cmd,
                cwd=source,
                stdout=output,
                stderr=subprocess.STDOUT,
                env={**env, **(extra or {})},
                timeout=timeout,
                check=False,
            )
        record["exit"] = result.returncode
        if result.returncode:
            raise RuntimeError(f"{name} failed. See {log}")
        record["result"] = "passed"
        return log.read_text(errors="replace").strip()

    try:
        skills = skills_root()
        manifest["pstack"] = str(skills)
        logger = skills / "show-me-your-work/scripts/log.sh"
        if not logger.is_file():
            raise RuntimeError(f"Missing pstack helper {logger}")
        check(
            "whitespace",
            "git",
            "-C",
            ROOT,
            "diff",
            "--cached",
            "--check",
            extra={"GIT_INDEX_FILE": str(index)},
        )
        check("install", "npm", "ci", "--ignore-scripts")
        if (source / "rust/Cargo.toml").is_file():
            check("rust-fetch", "cargo", "fetch", "--locked", "--manifest-path", "rust/Cargo.toml")
        check("tests", "npm", "test", timeout=900)
        if full:
            check("push-controls", sys.executable, "scripts/test-pre-push.py")
            python = source.parent / "interop" / "bin" / "python"
            check("python-env", "uv", "venv", "--python", "3.12", python.parent.parent)
            check(
                "python-install", "uv", "pip", "install", "--python", python, "./python"
            )
            check(
                "interop",
                python,
                "-m",
                "unittest",
                "discover",
                "-s",
                "python/tests",
                "-v",
            )
            cargo = ["--manifest-path", "rust/Cargo.toml"]
            check("rust-audit", "cargo", "audit", "--file", "rust/Cargo.lock")
            check("rust-format", "cargo", "fmt", *cargo, "--all", "--", "--check")
            check(
                "rust-clippy",
                "cargo",
                "clippy",
                *cargo,
                "--locked",
                "--all-targets",
                "--all-features",
                "--",
                "-D",
                "warnings",
            )
            check("rust-tests", "cargo", "test", *cargo, "--locked", "--all-targets")
            check(
                "rust-cli",
                "cargo",
                "build",
                *cargo,
                "--locked",
                "--bin",
                "actorport-verify",
            )
            check("rust-interop", python, "scripts/rust-interop.py")
            check("rust-worker", "cargo", "build", *cargo, "--locked",
                  "--features", "lambda", "--bin", "actorport-counter")
            check("rust-lambda", python, "scripts/rust-lambda.py",
                  "rust/target/debug/actorport-counter", "protocol/counter-event.json")
            check("lambda-e2e", python, "scripts/lambda-e2e.py", timeout=900)
            trial = ["--manifest-path", "rust/aws/Cargo.toml"]
            check("dynamo-audit", "cargo", "audit", "--file", "rust/aws/Cargo.lock")
            check("dynamo-build", "cargo", "build", *trial, "--locked",
                  extra={"CARGO_TARGET_DIR": str(source / "rust/target/aws")},
                  timeout=600)
            check("dynamo-e2e", "node", "protocol/rollout/local.cjs",
                  source / "rust/target/aws/debug/actorport-dynamo-trial", timeout=360)
            for model in ("ActorCommit", "Concurrent", "Delivery"):
                folder = evidence / model
                check(
                    model,
                    skills / "statechart/scripts/statechart",
                    f"spec/{model}.tla",
                    "--config",
                    f"spec/{model}.cfg",
                    "--out",
                    folder,
                )
                if (
                    "No error has been found" not in (folder / "tlc.out").read_text()
                    or not (folder / "report.md").stat().st_size
                ):
                    raise RuntimeError(f"Inspect {folder}/report.md")
            check("commit-controls", sys.executable, "spec/check.py")
            check("concurrent-controls", sys.executable, "spec/concurrent.py")
            check("delivery-controls", sys.executable, "spec/delivery.py")
            check("compatibility", "node", "scripts/compatibility.cjs")
            package = json.loads((source / "package.json").read_text())
            install = source.parent / "installed"
            check("pack", "npm", "pack", "--pack-destination", source.parent)
            (archive,) = source.parent.glob("*.tgz")
            manifest["archive_sha256"] = hashlib.sha256(
                archive.read_bytes()
            ).hexdigest()
            (evidence / "candidate.tgz").write_bytes(archive.read_bytes())
            check(
                "install-archive",
                "npm",
                "install",
                "--prefix",
                install,
                "--ignore-scripts",
                archive,
            )
            binary = install / "node_modules/.bin/actorport"
            if check("doctor", binary, "--version") != package["version"]:
                raise RuntimeError("Installed CLI version mismatch")
            check(
                "cli",
                "node",
                "--test",
                "test/cli.test.cjs",
                extra={"ACTORPORT_BIN": str(binary)},
            )
        if (
            snapshot(index) != tree
            or git("rev-parse", "HEAD").strip() != manifest["base"]
        ):
            raise RuntimeError("Working tree changed during verification")
        manifest["result"] = "passed"
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        manifest["error"] = str(error)
        print(error, file=sys.stderr)
    finally:
        report = evidence / "report.json"
        if "pstack" in manifest and logger.is_file():
            try:
                subprocess.run(
                    [
                        "bash",
                        logger,
                        STATE / "decisions.tsv",
                        "verification",
                        f"Check tree {tree}",
                        "Validate the candidate before committing",
                        report.relative_to(ROOT),
                        manifest["result"],
                    ],
                    check=True,
                    timeout=15,
                )
            except (OSError, subprocess.SubprocessError) as error:
                manifest.update(result="failed", error=str(error))
        report.write_text(json.dumps(manifest, indent=2) + "\n")
        print(report, flush=True)
    return manifest["result"] == "passed"


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--iteration",
        action="store_true",
        help="Restrict a worker diff and select checks by changed paths",
    )
    parser.add_argument("--track", choices=["default", "rust"], default="default")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="actorport-gate-") as tmp:
        index = Path(tmp) / "index"
        tree = snapshot(index)
        paths = [
            p
            for p in git(
                "diff", "--cached", "--name-only", "--no-renames", "-z", index=index
            ).split("\0")
            if p
        ]
        if args.iteration:
            allowed = ("src/", "test/", "docs/", "examples/", "spec/", "python/")
            files = {"package.json", "package-lock.json", "README.md", "tsconfig.json"}
            if args.track == "rust":
                allowed = ("rust/", "protocol/")
                files = {
                    p
                    for p in paths
                    if p.startswith("test/rust-") and p.endswith(".test.cjs")
                }
            if (
                "protocol/preview.json" in paths
                or not paths
                or "docs/v1.md" in paths
                or any(p not in files and not p.startswith(allowed) for p in paths)
            ):
                sys.exit("Review unexpected paths before committing.")
        full = not args.iteration or any(
            not (p == "README.md" or (p.startswith("docs/") and p.endswith(".md")))
            for p in paths
        )
        source = Path(tmp) / "source"
        source.mkdir()
        git("checkout-index", "--all", f"--prefix={source}/", index=index)
        evidence = STATE / "verification" / str(time.time_ns())
        evidence.mkdir(parents=True)
        print("Evidence", evidence, flush=True)
        if not run_gate(source, evidence, tree, paths, full, index):
            return 1
        print("VERIFIED_TREE", tree)


if __name__ == "__main__":
    sys.exit(main())
