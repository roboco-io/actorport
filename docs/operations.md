# Operability proposal for ActorPort 1.0

The retained stack in this branch defines a log group with one week of retention, a worker timeout, table deletion protection and point-in-time recovery. The following instrumentation, recurring reviews and operational controls are proposed. They are not part of the published 0.1.0 SDK.

## First investigation

A client times out after a successful commit and retries. An operator should be able to look up one command and see two attempts, one committed version, the returned receipt and whether independent storage has confirmed the audit record. If the client never acknowledged a response, report delivery as unknown.

Use the same event vocabulary in the SDK, Inspector and cloud dashboards. Record the deployment revision, operation, attempt, outcome, elapsed time and trace context. Correlate a command across retries while giving each attempt a separate span. Restrict searches by tenant. Keep identifiers in protected, access-controlled diagnostics. Never put actor IDs, command IDs, caller names or tenant IDs in metric dimensions. Exclude tokens, prompts, command bodies and state values from telemetry.

## What to measure

| Operator question | Signal | Decision or drill |
|---|---|---|
| Are commands finishing? | Distinct accepted commands with a terminal result within the target interval, divided by distinct accepted commands whose interval has elapsed | Count a retry once at command level. Show rejected requests, duplicates and failures separately. Report no traffic as unknown. |
| Where is time spent? | End-to-end p50, p95 and p99, with separate queue, state read, reducer and transaction spans | Inject contention on one actor and identify the slow stage. Compare warm and cold workers separately. |
| Is history independently verifiable? | Age of oldest unarchived commit, outstanding version count, signer heartbeat, rejected signatures and chain gaps | Stop the signer while commands succeed. Alert on the growing backlog. An idle actor alone should not trigger an alert. |
| Can work get stranded? | Age and count of unresolved attempts, undelivered messages and overdue timers | Interrupt a sender after commit. Verify recipient recovery, duplicate suppression and timer delivery. |
| Are resources under pressure? | Peak memory relative to allocation, throttles, transaction conflicts and cost per distinct commit | Test a hot actor and a distributed workload. Check that unrelated actors can still progress under backpressure. |

## Implementation sequence

1. **Start with the runtime.** Add structured events, OpenTelemetry spans and a bounded exporter. Ship a local console view and an AWS CloudWatch dashboard through CDK. Keep business state correct when the telemetry destination is offline. Verify this with a failing exporter.
2. **Connect Inspector.** Link a trace to a version diff, replay and independently verified checkpoint. Label sampled traces and missing evidence. Allow read-only access by default. Test cross-tenant denial and ensure historical replay cannot send live effects.
3. **Make alerts actionable.** Agree on latency, availability and archive-lag targets with pilot operators after measuring baseline workloads. Define an owner, notification destination, escalation and recovery check for each alarm. Page immediately on confirmed integrity violations. Use a separate warning for telemetry gaps.
4. **Exercise recovery.** Add project, environment, owner and cost allocation tags. Test a canary deployment and rollback, restore a backup into an isolated table and compare receipts and signed checkpoints before cutover. Record observed recovery time, lost versions, detection delay and corrective actions.

## Incident checklist

- **Timeout after commit.** Check the receipt and transition before retrying. Preserve the original command ID, caller and input. Confirm a single state change.
- **Audit lag.** Check signer health and storage permissions. Resume from the last trusted checkpoint and verify continuity. Preserve the unverified interval in the incident record.
- **Integrity mismatch.** Quarantine the affected export. Preserve original evidence and verify against an independently held checkpoint. Never re-sign suspect history to clear an alarm.
- **Overload.** Identify the saturated resource, bound retries and apply admission control. Verify backlog drain and recovery of unrelated actors.

Sampled telemetry can aid diagnosis. It cannot establish completeness of an audit history. The pilot must explicitly decide whether writes may continue while independent retention is unavailable and how long an unverified interval may persist.
