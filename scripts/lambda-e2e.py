"""Exercise the Linux bootstrap in the Lambda base image without AWS access."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

BUILDER = "rust@sha256:b8769b1979dc43609b76fbdedeef1cf9eab05958d18dea18cf8a73e6f50a4ba8"
RUNTIME = "public.ecr.aws/lambda/provided@sha256:72684363e5a3c5476486be00b69c85bf14c56c3075bd8c7fc614b53cd3e3f1ac"


def docker(*args, timeout=120):
    return subprocess.check_output(["docker", *args], text=True, timeout=timeout).strip()


def exercise(name, output):
    digest = "a" * 64
    docker("run", "--rm", "-d", "--name", name, "-p", "127.0.0.1::8080",
           "-e", "ACTORPORT_ARTIFACT_HASH=" + digest,
           "-v", f"{output}/bootstrap:/var/runtime/bootstrap:ro", RUNTIME, "counter")
    addr = docker("port", name, "8080/tcp")
    url = f"http://{addr}/2015-03-31/functions/function/invocations"
    event = Path("protocol/counter-event.json").read_bytes()
    cases = [
        (event, "proposal"),
        (event.replace(b'"input": 3', b'"input": 9007199254740991'), "reject"),
        (event.replace(b'"state": 4', b'"state": 5'), "state_hash"),
        (event.replace(b'"input": 3', b'"input": 1,"input": 3'), "duplicate"),
        (event, "proposal"),
    ]
    for body, expected in cases:
        local = subprocess.run(
            ["rust/target/debug/actorport-counter", "--local"], input=body,
            env=dict(os.environ, ACTORPORT_ARTIFACT_HASH=digest),
            capture_output=True, timeout=10)
        reply = json.loads(subprocess.check_output(
            ["curl", "--noproxy", "*", "-fsS", "--retry", "3", "--retry-connrefused",
             "--max-time", "10", "--data-binary", "@-", url], input=body, timeout=45))
        if expected in ("proposal", "reject"):
            local.check_returncode()
            if reply != json.loads(local.stdout) or reply["kind"] != expected:
                raise RuntimeError(f"Lambda reply mismatch for {expected}")
        elif (not local.returncode or expected.encode() not in local.stderr
              or reply["errorMessage"] != expected):
            raise RuntimeError(f"Lambda error mismatch for {expected}")
        print("Passed", expected, flush=True)


with tempfile.TemporaryDirectory(prefix="actorport-bootstrap-") as output:
    name = "actorport-check-" + uuid.uuid4().hex
    try:
        docker("run", "--rm", "--name", name + "-build",
               "-v", f"{Path('rust').resolve()}:/source:ro", "-v", f"{output}:/out",
               "-w", "/source", BUILDER, "sh", "-ec",
               "apk add --no-cache musl-dev && "
               "CARGO_TARGET_DIR=/tmp/build cargo build --locked --release "
               "--features lambda --bin actorport-counter && "
               "cp /tmp/build/release/actorport-counter /out/bootstrap", timeout=600)
        exercise(name, output)
    finally:
        for container in (name, name + "-build"):
            subprocess.run(["docker", "rm", "-f", container], capture_output=True, timeout=15)
