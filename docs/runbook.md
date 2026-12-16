# ActorPort recovery and incident response

This development runbook covers one local SQLite actor. The cloud steps are a proposed rehearsal. A local pass cannot certify a deployed recovery objective.

## Rehearse a lost acknowledgement

From a trusted development checkout with Node.js 24, run the following.

```sh
npm ci
npm run build
node scripts/recovery.cjs
node --test test/recovery.test.cjs
```

The executable takes no database argument and makes no AWS calls. It creates a temporary counter, commits additions of 3 and 4, and exits the writer after the second successful insert and before returning the result. A separate process checks the expected history, signs the head with an ephemeral key, closes the database, copies it and removes the temporary source. It keeps the checkpoint and verification key outside the backup.

The drill rejects three isolated damaged copies. Editing state must break history verification. Removing the last transition must break the checkpoint match. Removing a command receipt must fail the receipt check even though the signed history still verifies. The clean copy must pass all checks before retrying the original command. The retry must return the original entry and leave the same signed head.

Expect exit code zero, version 2, replayed state 7, a duplicate retry, zero lost versions and all three rejected cases in stdout. Save that JSON, Git revision and environment in the incident record. Temporary databases are removed after each run. The elapsed time covers copying the clean backup and verifying it locally. It excludes detection, cutover and service recovery. No external signing service or immutable archive participates in this drill.

## Investigate a live incident

Assign an incident lead, record detection time in UTC and identify the affected deployment and tenants. Restrict diagnostics to authorized operators. Preserve the original evidence. Do not copy payloads, tokens or key material into tickets.

| Observation | Immediate action | Evidence to resume |
| --- | --- | --- |
| Timeout or repeated delivery | Locate the attempt and receipt by command. Keep the same command ID, caller and input. Pause retries if the receipt disagrees with history. | Exactly one committed transition and matching receipt. A committed result alone cannot prove the client received it. |
| Unresolved intake | Pause affected writes. Reconcile attempts against a trusted signed export. Check the independent ingress record for missing requests. | Resolve each uncertain command before allowing redelivery. Never invent an acknowledgement. |
| Commit volume continues while signed evidence falls behind | Check the last independently retained version, pending age, signer health and storage permissions. Notify the evidence owner. If no permitted lag is defined, pause writes until continuity is established. | Verify the missing interval against the previous trusted checkpoint. Track gaps separately from an idle actor or a failed telemetry exporter. |
| Invalid hash, signature, receipt or missing tail | Stop affected writes and exports. Escalate to the security owner. Preserve copies in separate restricted storage. | Independently validate the correct actor, trusted key, latest checkpoint and all receipts. Never re-sign suspect records to silence an alarm. |

For an isolated export in a protected directory, use the CLI from this checkout. The example actor ID is `drill`. Obtain both checkpoints and the verification key independently. A matching head does not authenticate every attempt.

```sh
actorport reconcile history.json latest.json witness.public.pem attempts.json
actorport check-source drill history.json latest.json witness.public.pem attempts.json previous.json
```

Treat a missing key, unknown checkpoint freshness, unresolved attempt or inconsistent receipt as a cutover blocker. These commands do not repair the source. Use the SDK's `checkReceipts(store, actor)` against each restored partition and compare the returned actor, version and hash with the verified head.

## Restore, cut over and roll back

1. Drain in-flight writes and record the last known good head and compatible code revision. Preserve the current store and deployment configuration. Make a consistent backup. Copy a SQLite file directly only when all connections are closed and no journal or WAL changes remain outstanding.
2. Restore to a separate destination. Block normal traffic and external effects. Verify the signed history, attempt links and receipt set for each affected actor. Replay with the original trusted code and captured inputs. Compare heads with independent evidence.
3. For AWS, rehearse restoration into a dedicated table and isolated worker first. Validate permissions, region, retention and the worker's table binding. Confirm a synthetic retry does not advance the version. Record recovery time and missing versions against the agreed objectives. This step requires separate deployment evidence.
4. Route a canary to the verified destination. Keep the old writer fenced. Stop if errors, lag or receipt conflicts exceed the incident's agreed thresholds. Roll back code and routing only after confirming schema compatibility and reconciling any writes accepted since cutover. Never point traffic at a stale copy.
5. Resume gradually. Close the incident after the backlog drains, the verifier confirms continuity and the incident lead records affected versions, detection delay, recovery duration, lost versions, residual uncertainty and a regression test owner.
