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
