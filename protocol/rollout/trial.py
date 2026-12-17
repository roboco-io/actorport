"""Run only against a fresh, isolated ActorPort Rust trial stack."""

import base64
import hashlib
import json
import math
import os
import re
import statistics
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import boto3
from botocore.config import Config

if not __debug__:
    raise SystemExit("Assertions must be enabled")
name = os.environ["TRIAL_NAME"]
assert re.fullmatch("ActorPortRustTrial[a-f0-9]{12}", name)
session = boto3.Session(
    profile_name=os.environ["AWS_PROFILE"], region_name="ap-northeast-2"
)
cfn = session.client("cloudformation")
(stack,) = cfn.describe_stacks(StackName=name)["Stacks"]
assert stack["StackStatus"] == "CREATE_COMPLETE"
assert {"Key": "Project", "Value": "ActorPortRustTrial"} in stack["Tags"]
outputs = {e["OutputKey"]: e["OutputValue"] for e in stack["Outputs"]}
assert all(v.startswith(name + "-") for v in outputs.values())
db = session.client("dynamodb")
client = session.client(
    "lambda", config=Config(retries={"total_max_attempts": 1}, read_timeout=18)
)
control = {"actor": {"S": "_control"}, "k": {"S": "writer"}}
folder = Path(os.environ["TRIAL_ASSETS"]).parent
calls = []
deadline = time.monotonic() + 900


def fence(role, old, new):
    params = (
        {"ConditionExpression": "attribute_not_exists(k)"}
        if old is None
        else {
            "ConditionExpression": "#d = :old",
            "ExpressionAttributeNames": {"#d": "data"},
            "ExpressionAttributeValues": {":old": {"S": old}},
        }
    )
    db.put_item(
        TableName=outputs[role + "Table"],
        Item={**control, "data": {"S": new}},
        **params,
    )


def rows(role, actor):
    page = db.query(
        TableName=outputs[role + "Table"],
        ConsistentRead=True,
        KeyConditionExpression="actor = :a",
        ExpressionAttributeValues={":a": {"S": actor}},
    )
    assert "LastEvaluatedKey" not in page
    return page["Items"]


def call(
    engine, actor, cmd, epoch, delta=1, size=0, role="Primary", expected=None, **extra
):
    assert len(calls) < 300 and time.monotonic() < deadline
    event = dict(actor=actor, id=cmd, epoch=epoch, add=delta, pad="x" * size, **extra)
    start = time.monotonic()
    result = client.invoke(
        FunctionName=outputs[role + engine + "Function"],
        LogType="Tail",
        Payload=json.dumps(event).encode(),
    )
    payload = json.load(result["Payload"])
    elapsed = (time.monotonic() - start) * 1000
    log = base64.b64decode(result["LogResult"]).decode(errors="replace")

    def metric(key):
        match = re.search(key + r":\s*([0-9.]+)", log)
        return float(match[1]) if match else None

    stats = dict(
        engine=engine,
        ms=elapsed,
        billed=metric("Billed Duration"),
        memory=metric("Max Memory Used"),
        init=metric("Init Duration"),
        size=size,
    )
    calls.append(stats)
    if expected:
        assert result.get("FunctionError") and payload["errorMessage"] == expected, (
            engine,
            expected,
            payload.get("errorMessage"),
        )
    elif result.get("FunctionError"):
        raise RuntimeError((engine, actor, payload.get("errorMessage")))
    return payload, stats


def verify(role, actor):
    raw = rows(role, actor)
    data = {i["k"]["S"]: json.loads(i["data"]["S"]) for i in raw}
    history = [v for k, v in data.items() if k.startswith("v")]
    state, prev = 0, ""
    for version, entry in enumerate(history, 1):
        body = dict(entry)
        digest = body.pop("hash")
        assert (
            hashlib.sha256(
                json.dumps(body, sort_keys=True, separators=(",", ":")).encode()
            ).hexdigest()
            == digest
        )
        assert (
            entry["actor"] == actor
            and entry["previous"] == prev
            and entry["version"] == version
        )
        state += entry["command"]["add"]
        assert state == entry["state"]
        receipt = data["c" + entry["id"]]
        assert receipt["hash"] == digest and receipt["version"] == version
        attempt = data["a" + entry["attempt"]]
        assert attempt["outcome"] == "committed" and attempt["version"] == version
        prev = digest
    assert len(history) == sum(k.startswith("c") for k in data)
    assert len(history) == sum(
        k.startswith("a") and v["outcome"] == "committed" for k, v in data.items()
    )
    return dict(version=len(history), state=state, hash=prev)


def shadow(role, actor):
    pin = verify(role, actor)
    before = rows(role, actor)
    for engine in ("Node", "Rust"):
        assert call(engine, actor, "read", "none", role=role, op="shadow")[0] == pin
    assert before == rows(role, actor)
    return pin


def summarize(samples):
    ordered = sorted(s["ms"] for s in samples)
    assert all(s["billed"] and s["memory"] for s in samples)
    n = len(ordered)
    return dict(
        n=n,
        **{
            f"p{p}": round(ordered[math.ceil(p * n / 100) - 1], 3) for p in (50, 95, 99)
        },
        perSecond=round(1000 * n / sum(ordered), 2),
        peakMiB=max(s["memory"] for s in samples),
        billedMs=sum(s["billed"] for s in samples),
        errors=0,
    )


def benchmark():
    last = None
    data = {"Node": [], "Rust": []}
    cold = {}
    for run in range(5):
        for engine in ("Node", "Rust") if run % 2 == 0 else ("Rust", "Node"):
            epoch = str(run)
            writer = engine.lower() + "-" + epoch
            fence("Primary", last, writer)
            last = writer
            if not run:
                entry, stats = call(engine, "cold-" + engine, "cold", epoch)
                assert verify("Primary", "cold-" + engine)["hash"] == entry["hash"]
                cold[engine] = stats
            batch = []
            actor = f"bench-{engine}-{run}"
            for i, size in enumerate([0, 256, 4096, 16384] * 4):
                entry, stats = call(engine, actor, str(i), epoch, size=size)
                assert entry["state"] == i + 1
                batch.append(stats)
            assert verify("Primary", actor) == dict(
                version=16, state=16, hash=entry["hash"]
            )
            data[engine].append(batch)
            print("Verified", engine, run, flush=True)
    report = {}
    for engine, batches in data.items():
        flat = sum(batches, [])
        summary = summarize(flat)
        summary["batches"] = [summarize(b) for b in batches]
        summary["cold"] = cold[engine]
        report[engine] = summary
    (folder / "bench.json").write_text(json.dumps(report, indent=2))
    return last, report


def controls(last):
    # A synthetic client deadline expires while a real invocation remains in flight.
    fence("Primary", last, "rust-controls")
    actor = "recover"
    with ThreadPoolExecutor(max_workers=4) as pool:
        future = pool.submit(call, "Rust", actor, "timeout", "controls")
        try:
            future.result(timeout=0.001)
        except TimeoutError:
            pass
        else:
            raise AssertionError("missed timeout")
        recovered = call("Rust", actor, "timeout", "controls")[0]
        assert recovered == future.result()[0]
        entries = list(
            pool.map(
                lambda i: call("Rust", actor, "parallel" + str(i), "controls")[0],
                range(4),
            )
        )
        assert sorted(e["version"] for e in entries) == [2, 3, 4, 5]
    call("Rust", actor, "ambiguous", "controls", loseAck=True, expected="lost_ack")
    recovered = call("Rust", actor, "ambiguous", "controls")[0]
    assert recovered["version"] == 6
    call("Rust", actor, "ambiguous", "controls", delta=2, expected="conflict")
    assert shadow("Primary", actor)["state"] == 6
    print(
        "Verified timeout, collision, lost acknowledgement, conflict and shadow",
        flush=True,
    )


def cutover():
    a = "canary"
    fence("Primary", "rust-controls", "node-start")
    first = call("Node", a, "origin", "start", delta=4)[0]
    pin = shadow("Primary", a)
    assert pin["hash"] == first["hash"]
    fence("Primary", "node-start", "paused")
    call("Node", a, "stale", "start", expected="fenced")
    assert shadow("Primary", a) == pin
    fence("Primary", "paused", "rust-live")
    assert call("Rust", a, "origin", "live", delta=4)[0] == first
    second = call("Rust", a, "next", "live", delta=-2)[0]
    assert second["previous"] == pin["hash"]
    fence("Primary", "rust-live", "paused")
    call("Rust", a, "stale", "live", expected="fenced")
    pin = shadow("Primary", a)
    assert pin["version"] == 2 and pin["state"] == 2
    backup = folder / "snapshot.json"
    raw = json.dumps(rows("Primary", a), sort_keys=True).encode()
    checksum = hashlib.sha256(raw).digest()
    backup.write_bytes(raw)
    assert not rows("Restore", a)
    fence("Restore", None, "paused")
    assert hashlib.sha256(backup.read_bytes()).digest() == checksum
    for item in json.loads(backup.read_bytes()):
        db.put_item(
            TableName=outputs["RestoreTable"],
            Item=item,
            ConditionExpression="attribute_not_exists(k)",
        )
    assert rows("Restore", a) == rows("Primary", a)
    assert shadow("Restore", a) == pin
    fence("Restore", "paused", "node-rollback")
    assert call("Node", a, "next", "rollback", delta=-2, role="Restore")[0] == second
    third = call("Node", a, "resume", "rollback", delta=5, role="Restore")[0]
    assert third["previous"] == pin["hash"]
    final = shadow("Restore", a)
    assert final["version"] == 3 and final["state"] == 7
    assert shadow("Primary", a) == pin
    fence("Restore", "node-rollback", "paused")
    print(
        "Verified fenced canary, logical restore, rollback, pinned heads and both replays",
        flush=True,
    )


if __name__ == "__main__":
    last, metrics = benchmark()
    print("Metrics", json.dumps(metrics), flush=True)
    controls(last)
    # Safety checks always apply. This is an isolated rehearsal, never a traffic promotion.
    candidate, baseline = metrics["Rust"], metrics["Node"]
    assert candidate["p95"] <= 1.5 * baseline["p95"]
    assert candidate["peakMiB"] <= 1.2 * baseline["peakMiB"]
    assert candidate["billedMs"] <= 1.2 * baseline["billedMs"]
    cutover()
    print("Completed", len(calls), "invocations")
