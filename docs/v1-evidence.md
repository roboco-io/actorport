# ActorPort 1.0 evidence ledger

Snapshot on 2026-12-15 UTC. This is an engineering record for the development branch. Production release remains pending.

| Check | Revision and procedure | Observed result | Limits |
|---|---|---|---|
| Local load | Runtime 72cc19e, harness 4241439, Node 24.14.0 on macOS arm64. Build the runtime, then run the matching scripts/endurance.cjs in million mode. | 1,000,000 unique commands over 1,000 actors plus 10,310 duplicate retries. After reopening SQLite, all IDs, versions, chains and replayed counts matched. | One sequential writer. The runtime predates the intake change. Repeat on the candidate. |
| Memory | 44faa56, node scripts/memory.cjs | Successive processes wrote and replayed a 1,024 MiB buffer. Both SHA-256 values were 9cf787ae69be441104201d5d41b2377a982811b4b6f2d61974386bd1e7da0c65. Peak RSS was 1,099,776 and 1,098,016 KiB respectively. | One local actor with compact durable state. |
| Compatibility | 44faa56, node scripts/compatibility.cjs | Read 0.1.0 state, verified its signed export, returned the same result on retry and appended and replayed a second version. | SQLite only. |
| Identity and recovery | 44faa56, npm test | All 11 tests passed. Includes cross-tenant reads, key rotation with controlled transport and a local process exit after commit. | No production identity provider. |
| Protocol | b10b4d5, python3 spec/concurrent.py | TLC explored 1,196 states. All five mutations triggered their intended violations. | See [model bounds](../spec/README.md). |
| Cloud | Runtime 96b8b97, harness e037776, ap-northeast-2 | Injected an error after commit. A second invocation returned state 1, version 1, and two attempts. The [scheduled trial](../soak/README.md) started at 2026-12-15 04:56 UTC. | Only the fault probe is complete. The scheduled trial ends on 2026-12-18 at 04:57:59 UTC. |

The earlier runtime, synthesized deployments and partial cloud observations cannot certify the final release. Track outstanding requirements against the [release plan](v1.md).

## Parallel development checks, December 17

The [operations rehearsal](../ops/README.md) ran against 7c8b561, independently of the 72-hour trial. A synthetic receipt mismatch triggered an integrity notification in a test SQS queue via CloudWatch and SNS. A DynamoDB on-demand backup was restored to a separate table. The receipt and version matched and a redelivery returned the original value. The trial stack, backup and restored table were removed. No production traffic moved.

The integration branch adds a standalone Inspector server, verified exports, actor delivery, timers, S3 payload references, KMS signing, agent playback and Python interoperability. The archive and large payload tests use injected clients. The signer and compliance retention were not deployed. The desktop test used loopback HTTP, two state versions and one retry. It verified that changing the selected version did not mutate live state and reloading fetched a new command.

Open items include an independently operated archive, automated scheduling and safe payload reclamation, executable and schema pinning, live provider and retained-stack migration drills, production traffic and a full release candidate endurance run.

## December 17 release preparation

These observations belong to development worktrees. The scheduled endurance run continues on an earlier revision.

| Exercise | Result | Scope |
| --- | --- | --- |
| [Automatic polling](../ops/schedule/README.md) | A cancelled timer produced no effect. Two submissions of the same live command produced one recipient transition with value 7 and zero pending pointers. Observed delay after the deadline was 12,934 ms. | One synthetic sender and recipient on AWS in Seoul. This is a single observation, not a latency target. The disposable stack was deleted. |
| [Archive](../ops/archive/README.md) | Repeated the same submission and inspected a single retained S3 object version. Verified the signed checkpoint with a KMS public key and the original response. Compliance retention expires December 18 at 13:29:31 UTC. | One account and synthetic data. The expiry job returned retained during a preflight. The cleanup request is scheduled for 13:34:31 UTC and must be verified after execution. |
| [AI session](pilot.md) | An offline FLAN-T5-small run and a local classifier each recovered after an interrupted queue operation. Both recorded one model call and one tool call. A separate verifier accepted version 4. Replay invoked neither callback. | Local CPU and a file-backed queue. No external model service, customer data or production traffic. |
| [Managed payloads](payloads.md) | Local tests cover a competing writer, stale reviews, missing versions and guarded deletion. | Injected S3 responses and SQLite. Destructive cleanup has not been tested against live payload data. |

Before release, validate a real pilot, independent key custody, migration, automation under failure and the full candidate endurance run. Reconcile actual cloud charges after billing data is available.

## December 17 readiness review

- [Cognito rehearsal](identity-rehearsal.md) exercised real access tokens, tenant separation, six denied requests and an isolated one-actor migration. The destination had no new business writes before rollback. The rehearsal stack and log groups were removed.
- [Independent custody](custody.md) has local CDK policy and verification tests. Live evidence still comes from a single AWS account. A trusted independent operator must test grant revocation and verify an export in a second account.
- [History pagination](history-limits.md) bounds individual worker replies by pinning the terminal version and checking every continuation. Local tests cover a history larger than 6 MiB. The CLI still accumulates entries in local memory.
- The updated [dispatcher rehearsal](../ops/schedule/README.md) used a separate acknowledgement function in Seoul. Two distinct timer commands and one resubmission led to one cancelled timer, one delivered effect, zero pending pointers and a recipient value of 7. The observed delivery delay was 38,223 ms. No dedicated test resources remain for this run.
- The [six-pillar review](well-architected.md) describes the earlier revision. Subsequent controls narrow delete permissions, add signer failure routing, bound reads and exercise blocked-route recovery. Live monitoring outages, independent custody, long-term cost reconciliation and a release-candidate endurance result still need evidence.

The [support queue pilot](../ops/pilot/README.md) used the cached FLAN-T5-small model on the local CPU and a new FIFO queue, consumer Lambda and two isolated tables in Seoul. The client exited with code 37 after sending a synthetic damaged-order report. The replacement process reconciled the original claim with one durable consumer receipt. The restored history contained one model result and one review destination. Four transitions passed signature verification and replay without another model or queue callback. This was a synthetic integration run, with no production traffic, no external service-level objective and no classifier quality measurement.

The next [endurance trial](../soak/README.md) records the candidate Git tree and packed archive digest separately from the first trial. Its completion is a release gate. Passing local tests or starting a schedule does not satisfy it.
