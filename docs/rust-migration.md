# Rust core migration plan

Decision proposed on 2026-12-18. Keep the [TypeScript host at 3264960](https://github.com/roboco-io/actorport/tree/32649609eae6a0dfd23d83694f8139946aab4749) as the reference. The [protocol study](../research/protocol/README.md) and its raw inputs are the starting evidence. The current npm release, running AWS trials and persisted histories stay on their existing paths.

## Development evidence

The 2026-12-18 [P5 and P6 rehearsal](../protocol/rollout/README.md)
ran a Rust Lambda and a fenced Node.js 0.1.0 reference against DynamoDB
in Seoul. Both verified 80 warm commits. Rust used less peak memory and
had a higher p99 in this small sample. The driver exercised a client deadline,
a lost acknowledgement, concurrent writes, a read-only shadow, one synthetic
canary and a logical backup restore into a second table. The restored Node
writer continued from the Rust head. The disposable stack was deleted.

The existing Node.js host remains the default. A production switch needs
feature parity beyond the counter, sustained measurements, recovery tests
against a production-equivalent backup and operator approval.

The [P7 compatibility matrix](../protocol/compatibility.md) lists the native
counter and five process bindings. Run `node protocol/demo.cjs all` after
development setup. The Java bridge and WASI guest require Node. Only the
Rust and Node storage experiment ran on AWS. No additional SDK was published.

## Ownership

The host owns authenticated identity, authorization, admission, receipts, retry policy, commits, delivery, clock input and evidence. A reducer receives a snapshot and a command. It can propose state and an ordered plan of messages and timers. Only the host can make the proposal durable. An independent verifier consumes exports, a pinned public key and an expected actor and head. It never runs user code or needs database access.

Keep the public TypeScript and Python SDKs, deployment constructs in TypeScript and Inspector UI. Introduce Rust in isolated crates. Prefer a process boundary with a bounded frame over an in-process native addon for the first adapter. This separates language lifecycles and makes crash tests possible. Measure serialization, startup and IPC overhead before choosing bindings for deployment. Keep the existing CLI entry points stable until the replacement passes the same black-box journeys.

## Stages and exit evidence

| Stage | Increment | Required evidence before advancement |
| --- | --- | --- |
| P1 | Draft protocol, versioned canonical data profile, raw fixtures | Node.js, Python and Rust agree on accepted bytes and reject ambiguous inputs before parsing loses information. Document any exception as a separate legacy profile. |
| P2 | Rust offline verifier and CLI | Validate real TypeScript exports without Node or AWS. Detect wrong identity, signature, version, duplicate IDs, missing records and altered payloads. Cover Ed25519 and KMS RSA with explicit algorithm selection and independent trusted heads. |
| P3 | Rust transition engine | Implement a pure reference reducer, explicit state and command types, stable errors, idempotency and ordered effects. Cross-check against deterministic fixtures, including conflicting reuse and stale replies. |
| P4 | Lambda worker and language adapters | Use one Lambda-first reducer, event and reply contract. Exercise SQLite atomic commit and process loss only in tests. Run a Python reducer and a TypeScript reducer through the same execution boundary. Match state and ordered effects on replay without new external calls. |
| P5 | AWS adapter and benchmarks | Run synthetic DynamoDB conflicts, timeout recovery, cold starts and mixed payloads. Compare released and candidate paths on identical settings. Report p50/p95/p99, throughput, peak memory, error counts and cost per verified commit. |
| P6 | Controlled cutover | Shadow read-only traffic. Fence writers and compare pinned heads before switching one canary. Restore from backup, replay and reconcile in both directions. Expand only after operators approve the observed behavior. |
| P7 | SDK and CLI expansion | Publish a compatibility matrix by role. Add Go, JVM and WASM bindings only after their conformance drivers pass. Preserve independent verification across releases. |

## Validation and rollback

- Use safe Rust by default. Require formatting, Clippy with warnings denied, locked Cargo tests, cross-language fixtures and the existing pstack gate. Add generated tests for parsing and state transitions. Use Kani for bounded Rust properties or Verus for selected proofs when supported. Record tool versions, bounds, assumptions and failed controls. A compiler pass alone cannot establish a distributed guarantee.
- Keep TLC checks for concurrent commits, duplicate delivery and timers. Replay each new counterexample against the implementation. Keep old wire samples immutable and test negative raw inputs, stale checkpoints, archive domain separation and key rotation. Never rewrite historical digests or silently coerce numeric values.
- Keep local microbenchmarks separate from deployment results. Alternate at least five trials per configuration, report median and range, identify bottlenecks and confirm the work actually ran. Set rollout thresholds against measured baselines before the canary. A regression or an unverified safety property blocks migration.
- On rollback, stop admission, quiesce writers, preserve the new log, reconcile receipts and queued work, and verify the last trusted head. Resume the previous runtime only after it can read every committed record. Keep traffic fenced if new writes have no safe backward representation.

## Execution policy

The first [Codex Ralph Loop](../scripts/rust-loop.md) covers local work in P1–P4. Each iteration produces one reviewable change and records evidence. Track open work explicitly. P5–P7 require separate deployment, budget, compatibility and release decisions. No migration work may alter a currently running endurance trial, publish a package, change customer data or create AWS resources automatically.
