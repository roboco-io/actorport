# AWS restore and alarm rehearsal

Use a separate, disposable development checkout with Node.js 24, the AWS CLI, Python 3, an explicit AWS_PROFILE and AWS_REGION set to ap-northeast-2. Check the selected account and CDK bootstrap first. The trial incurs AWS charges. No human receives a notification. Never reuse an existing stack or the endurance trial.

The test creates a private worker, table, alarms, dashboard and an SNS topic with a dedicated SQS queue. It writes synthetic state, takes an on-demand backup, requests a restore into a separate table, then deliberately changes a new canary record in the disposable source. It checks that the worker detects the damaged record and the integrity alarm reaches the queue. The restored table must have the expected ID, matching receipt and no post-backup canary. A retry must reuse the receipt, leaving one version.

```sh
set -e
npm ci
npm run build
mkdir -p .actorport
node -e 'require("node:fs").writeFileSync(".actorport/drill-id","ActorPortDrill"+require("node:crypto").randomBytes(6).toString("hex"),{flag:"wx"})'
export ACTORPORT_DRILL=$(cat .actorport/drill-id)
npx --no-install cdk deploy --app 'node ops/drill-stack.cjs' --outputs-file .actorport/output.json
python3 -B ops/rehearse.py
node ops/restore.cjs
```

Retain .actorport/notified and .actorport/restored.json privately. Allow the restored table to become active before cleanup. Check the backup and restore IDs even after a partial failure. The cleanup command deletes the identified restored table, backup and test stack. Confirm removal in the test account. If a failed run stopped before persisting an identifier, reconcile the resources against that stack before retrying.

```sh
python3 -B ops/cleanup.py --confirm "$ACTORPORT_DRILL"
```

The December 17, 2026 Seoul trial used the monitoring implementation at 7c8b561. The canary caused a receipt mismatch. The alarm entered ALARM and the test queue received its SNS notification. The isolated restore returned version 1, state 4 and no lost versions after redelivery. The original test harness initially expected a different error message and a transient restore metadata field. The repeatable harness above checks the actual receipt error and pins the table ID instead. The trial verified the restored table through the SDK, without switching production traffic or testing a retained identity provider.

## Compare operating costs

Run `node ops/usage.cjs .actorport/private-usage.json` once per stack and time window. Input must contain a verified `commits` count, a `usage` object and a `rates` object. Use the following keys for both objects. Enter the quantity in usage and the effective unit rate in rates, in the same currency. Supply zero explicitly when a component does not apply.

- `workerGBSeconds` from billed execution duration and allocated memory
- `workerInvocations` including retries
- `readUnits` and `writeUnits` for database requests
- `signedCheckpoints` for signing operations
- `logGiB` ingested
- `storageGiBMonths` retained

Use billed quantities where possible. Keep the input file private. The estimate covers only these line items. Exclude duplicate attempts from the denominator and include their resource usage in the numerator. An empty period has no cost per commit. This tool does not query an account or enforce a budget.
