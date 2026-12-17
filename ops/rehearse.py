"""Run only against a fresh synthetic stack created by drill-stack.cjs."""

import json
import os
import re
import subprocess
import time
from pathlib import Path

state = Path(".actorport")
stack = (state / "drill-id").read_text().strip()
if not re.fullmatch("ActorPortDrill[a-f0-9]{12}", stack):
    raise SystemExit("Expected a dedicated drill stack")
if (
    not __debug__
    or not os.environ.get("AWS_PROFILE")
    or os.environ.get("AWS_REGION") != "ap-northeast-2"
):
    raise SystemExit("Use a named profile, the Seoul region and enabled assertions")
config = json.loads((state / "output.json").read_text())[stack]
table = config["Table"]
if not table.startswith(stack + "-"):
    raise SystemExit("Check the table binding")


def aws(*args):
    return json.loads(
        subprocess.check_output(["aws", *args, "--output", "json"], timeout=600)
        or b"{}"
    )


def invoke(actor, fail=False):
    metadata = aws(
        "lambda",
        "invoke",
        "--function-name",
        config["Worker"],
        "--cli-binary-format",
        "raw-in-base64-out",
        "--payload",
        json.dumps(
            dict(op="call", actor=actor, caller="test", command={"add": 4}, id="one")
        ),
        str(state / "invoke.json"),
    )
    reply = json.loads((state / "invoke.json").read_text())
    if fail:
        assert (
            metadata.get("FunctionError")
            and reply.get("errorMessage") == "Receipt mismatch"
        ), reply
    else:
        assert (
            "FunctionError" not in metadata
            and reply["state"] == 4
            and reply["version"] == 1
        ), reply
    return reply


def wait_for_alarm():
    for _ in range(24):
        messages = aws(
            "sqs",
            "receive-message",
            "--queue-url",
            config["Queue"],
            "--wait-time-seconds",
            "10",
            "--max-number-of-messages",
            "10",
        ).get("Messages", [])
        for m in messages:
            item = json.loads(json.loads(m["Body"])["Message"])
            if (
                item["AlarmName"] == config["Alarm"]
                and item["NewStateValue"] == "ALARM"
            ):
                (state / "notified").write_text(item["StateChangeTime"])
                print("CloudWatch to SNS to SQS confirmed", flush=True)
                raise SystemExit(0)
    raise RuntimeError("No alarm received")


if __name__ == "__main__":
    if (state / "backup-arn").exists():
        raise SystemExit("An earlier rehearsal exists")
    live = aws("cloudformation", "describe-stacks", "--stack-name", stack)["Stacks"][0]
    if {o["OutputKey"]: o["OutputValue"] for o in live["Outputs"]} != config:
        raise SystemExit("Stack outputs changed")
    first = invoke("restore")
    assert first == invoke("restore")
    print("Original invocation and redelivery passed", flush=True)
    arn = aws(
        "dynamodb", "create-backup", "--table-name", table, "--backup-name", stack
    )["BackupDetails"]["BackupArn"]
    (state / "backup-arn").write_text(arn)
    for _ in range(40):
        if (
            aws("dynamodb", "describe-backup", "--backup-arn", arn)[
                "BackupDescription"
            ]["BackupDetails"]["BackupStatus"]
            == "AVAILABLE"
        ):
            break
        time.sleep(5)
    start = time.time()
    restored = stack + "-IsolatedRestore"
    (state / "restore-start").write_text(str(start))
    restore = aws(
        "dynamodb",
        "restore-table-from-backup",
        "--backup-arn",
        arn,
        "--target-table-name",
        restored,
    )
    (state / "restore-id").write_text(restore["TableDescription"]["TableId"])
    print("Restore requested", flush=True)
    # Alter only a new synthetic canary partition created after backup.
    assert invoke("canary")["actor"] == "canary"
    aws(
        "dynamodb",
        "update-item",
        "--table-name",
        table,
        "--key",
        json.dumps({"actor": {"S": "canary"}, "k": {"S": "v0000000000000001"}}),
        "--update-expression",
        "SET #d = :d",
        "--expression-attribute-names",
        '{"#d":"data"}',
        "--expression-attribute-values",
        '{":d":{"S":"{}"}}',
        "--condition-expression",
        "attribute_exists(k)",
    )
    invoke("canary", True)
    print("Synthetic integrity failure detected", flush=True)
    wait_for_alarm()
