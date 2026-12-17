# ActorPort release readiness across six AWS Well-Architected pillars

**Decision: hold the 1.0 release.** This engineering review covers revision `03487a29959cbb97f37d0105bfb8e2430c9826e2` on 2026-12-17. It uses the six-pillar checklist dated 2024-06-27. Evidence comes from source inspection, local CDK synthesis and local SQLite probes. No account settings were queried. This is not an AWS certification or a compliance attestation.

## Evidence and scope

After `npm ci && npm run build`, synthesize a stack using [ActorPort](../src/cdk.ts) with identity, observability and auditStream enabled, no SNS topic, [AuditArchive](../src/audit-cdk.ts) with 30 days of retention, and [DeliverySchedule](../src/schedule.ts) with one sender. Inspect the local template with `Template.fromStack`.

- The table uses on-demand billing, point-in-time recovery and deletion protection. The versioned archive has Object Lock and a retain policy. The signer has a separate role.
- Worker, signer and dispatcher memory and timeout settings are 2,048 MiB / 30 s, 512 MiB / 60 s and 512 MiB / 45 s respectively. None declares active tracing or an explicit architecture.
- The template contains seven alarms. All treat missing data as non-breaching and none has an action in this configuration. The [earlier SNS rehearsal](v1-evidence.md) exercised an explicitly configured worker notification path.

## Open release blockers

Each high finding below blocks the corresponding production guarantee. Owners are suggested roles. Close findings only with dated evidence tied to the candidate.

| Pillar and owner | Finding at the reviewed revision | Required evidence |
| --- | --- | --- |
| Operational excellence · operations | OPS-02 High. [Worker routing](../src/monitoring.ts#L82) is optional. [Stream lag](../src/audit-cdk.ts#L106) and [dispatcher errors](../src/schedule.ts#L95) have no default route. A stopped producer can leave no error datapoints. | Stop signing and dispatch separately while commits continue. Confirm an operator receives each alert within an agreed deadline. Restore service and demonstrate backlog recovery. Confirm an idle workload does not page. |
| Security · platform | SEC-01 High. [Dispatcher permissions](../src/schedule.ts#L82) include table-wide DeleteItem. The [adapter](../src/aws.ts) checks the outbox prefix in code. The route module runs with the same role. Archive signing and storage share an account in the reviewed construct. | Limit destructive operations to pending work through a separate storage or trusted execution boundary. Prove the dispatcher cannot remove versions, receipts or another tenant’s data. Independently verify an export after revoking the workload account’s archive access. |
| Reliability · evidence owner | REL-08 High. [Stream mapping](../src/audit-cdk.ts#L94) bisects failed batches but lacks a failed-record destination or a durable reconciliation process for a missing checkpoint. | Force an extended signer outage and one malformed record. Identify each missing version, preserve failed work, reconcile against trusted heads and prove complete continuity after restart. |
| Reliability · runtime | REL-07 High. A rejected destination stops the [ordered drain](../src/delivery.ts#L96). No bounded recovery time is established. | Reproduce the blocked queue below. Alert on oldest pending age, restore a valid route or use an audited quarantine policy, and prove ordered recovery without double delivery. Record recovery time and lost versions against agreed objectives. |
| Performance efficiency · runtime | PERF-05 High. [CloudStore.list](../src/aws.ts#L66) collects all pages for a full read. [Service history and attempts](../src/service.ts) can return an unbounded response. | Implement bounded, resumable export with a fixed terminal version. Test concurrent appends and restart mid-export. Require a bounded memory footprint and verify that the final signed chain has no omissions or duplicates. |

## Capacity and retention work

| Pillar and owner | Finding | Acceptance test |
| --- | --- | --- |
| Cost optimization · operations | COST-02 Medium. The [archive](../src/audit-cdk.ts) retains versions. No lifecycle policy follows expiration. [Usage estimates](../ops/usage.cjs) depend on operator input. | Inventory retained bytes and versions, including expired and noncurrent objects. Reconcile requests and storage per verified commit against billing and test a budget alert. Confirm legal holds and required evidence remain protected. |
| Sustainability · platform | SUS-02 Medium. Managed services avoid a permanent worker pool, but [fixed polling](../src/schedule.ts#L90) invokes the dispatcher even for idle senders. | Compare idle invocations, billed compute and reads per delivered message at several intervals under the same workload. Select the least resource-intensive setting meeting the timer latency objective. Report these as usage proxies. |

## Reproducing the two local findings

Use a fresh in-memory LocalStore for each case. These probes establish application behavior only.

1. Give one actor a reducer that returns a string of 280,000 ASCII characters. Invoke it 24 times with distinct string IDs and input 0. Measure `Buffer.byteLength(JSON.stringify(await history(db, actor)))`. The observed export was 6,727,742 bytes in one response. Exact bytes vary with identifiers.
2. Commit one command that emits two immediate messages, first to a denied recipient and then to an allowed counter. Call `drain` three times with a resolver returning undefined only for the first recipient. All three calls reported “Destination denied”. Both pointers remained and the allowed recipient had zero committed versions.

## Outstanding deployment evidence

The release owner should confirm approved recovery objectives, identity rotation, rollback, archival custody, account-level threat detection, resource tags and alert subscriptions. Recheck each finding on the release candidate. The [endurance trial](../soak/README.md) targets an earlier revision. A single maturity score would obscure the untested controls. No historical comparison is available.

## Follow-up after the initial review

| Finding | Engineering change | Remaining validation |
| --- | --- | --- |
| OPS-02 | Optional SNS routing for dispatcher errors, a three-period missing-tick alarm, archive lag and failed batches | Exercise a stopped stream, validate end-to-end alerts and agree on timing with operators. |
| SEC-01 | A separate acknowledger validates a pending key, decision and delivery receipt. IAM constrains deletes to configured senders. Separate-account policy synthesis tests cover the vault. | Keep route code trusted. IAM does not restrict sort keys. No live cross-account trust or revocation test was performed. |
| REL-08 | Bound stream retries and route failed batches to an encrypted queue. Document recovery from independently verified source data. | Reconcile omissions under a prolonged outage and verify complete coverage independently. |
| REL-07 | Reproduce rejected work, restore the authorized route, then drain and verify each effect. The Seoul timer test exercised the new acknowledgement path. | Set and test the recovery time goal for a stalled production sender. |
| PERF-05 | Limit composite reads. Pin each paged history export to a terminal version. | Measure latency and client memory under representative concurrency. Large attempt exports still require separate handling. |

The release decision remains on hold. Capacity and retention findings remain open. See the [evidence ledger](v1-evidence.md) for the limits of each run.
