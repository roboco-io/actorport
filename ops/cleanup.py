"""Tear down only resources recorded by this synthetic trial."""

import sys
from rehearse import aws, state, stack, table

if sys.argv[1:] != ["--confirm", stack]:
    raise SystemExit("Supply --confirm and the exact trial stack name")
live = aws("cloudformation", "describe-stacks", "--stack-name", stack)["Stacks"][0]
if not any(
    o["OutputKey"] == "Table" and o["OutputValue"] == table for o in live["Outputs"]
):
    raise SystemExit("Trial table mismatch")
if (state / "restore-id").is_file():
    target = stack + "-IsolatedRestore"
    restored = aws("dynamodb", "describe-table", "--table-name", target)["Table"]
    if restored["TableId"] != (state / "restore-id").read_text().strip():
        raise SystemExit("Trial restore ID mismatch")
    aws("dynamodb", "delete-table", "--table-name", target)
    aws("dynamodb", "wait", "table-not-exists", "--table-name", target)
if (state / "backup-arn").is_file():
    backup = (state / "backup-arn").read_text().strip()
    if ":table/" + table + "/backup/" not in backup:
        raise SystemExit("Trial backup mismatch")
    aws("dynamodb", "delete-backup", "--backup-arn", backup)
aws("cloudformation", "delete-stack", "--stack-name", live["StackId"])
aws("cloudformation", "wait", "stack-delete-complete", "--stack-name", live["StackId"])
print("Trial teardown complete")
