# Commit safety under redelivery

Run `python3 spec/check.py` from the repository root. Use Python 3.9+ and TLC 2.19 (TLA+ tools 1.7.4, tested with Java 21) on PATH as `tlc`. The checker runs each case in a temporary directory. It requires the original to pass and each mutation to fail for the expected reason.

[ActorCommit.tla](ActorCommit.tla) models one sender, one recipient and one command ID. A single conditional write increments a counter, adds one audit record and registers work. The worker may stop after commit and before acknowledgement. The same command may return once in the original model. The recipient can consume work before or after the stop or acknowledgement. A terminal self-loop represents completion.

The model checks the [proposed acceptance criteria](../research/histrio/README.md#acceptance-tests-for-actorport) for duplicate effects, audit counts and pending work. It assumes atomic storage and durable state across worker failure. It does not prove eventual delivery, identity or contents of audit records, tamper resistance, replay fidelity, concurrent ownership or any deployed behavior.

## Results

TLC reached seven distinct states in the original proposal. Each mutation below changes one part of Commit in a scratch copy. These are counterexamples to the changed proposals.

| Rule | Shortest failing path | Consequence |
|---|---|---|
| AtMostOnce | 1. Commit 2. Crash 3. Commit | Allowing a second write applies the command twice. |
| AuditMatches | 1. Commit | Omitting the audit increment leaves an unexplained state change. |
| WorkRecorded | 1. Commit | Omitting the task leaves the recipient without work to consume. |
| NoDeadlock | 1. Commit 2. Acknowledge | With the task omitted, the sender finishes and the recipient cannot proceed. |

## Charts

To regenerate each Mermaid diagram, use the matching case in [check.py](check.py) to prepare the model and config in a scratch folder. From that folder run `"$STATECHART/scripts/statechart" ActorCommit.tla --out "$(mktemp -d)"` with STATECHART set to the installed pstack statechart skill directory. The diagrams omit self-loops. No custom view hides steps.

### safe

```mermaid
stateDiagram-v2
  s0: audit=0 task=FALSE phase="ready" count=0 delivered=FALSE
  s1: audit=1 task=TRUE phase="committed" count=1 delivered=FALSE
  s2: audit=1 task=FALSE phase="committed" count=1 delivered=TRUE
  s3: audit=1 task=TRUE phase="done" count=1 delivered=FALSE
  s4: audit=1 task=TRUE phase="retry" count=1 delivered=FALSE
  s5: audit=1 task=FALSE phase="done" count=1 delivered=TRUE
  s6: audit=1 task=FALSE phase="retry" count=1 delivered=TRUE
  [*] --> s0
  s0 --> s1: Commit
  s1 --> s2: Consume
  s1 --> s3: Acknowledge
  s1 --> s4: Crash
  s2 --> s5: Acknowledge
  s2 --> s6: Crash
  s3 --> s5: Consume
  s4 --> s3: Acknowledge
  s4 --> s6: Consume
  s6 --> s5: Acknowledge

```

### duplicate

```mermaid
stateDiagram-v2
  state "Legend" as legend {
    lg0: Breaks AtMostOnce
    lg1: Path to the AtMostOnce bug
  }
  class lg0 breaks
  class lg1 bugPath
  s0: audit=0 task=FALSE phase="ready" count=0 delivered=FALSE
  s1: audit=1 task=TRUE phase="committed" count=1 delivered=FALSE
  s2: audit=1 task=FALSE phase="committed" count=1 delivered=TRUE
  s3: audit=1 task=TRUE phase="done" count=1 delivered=FALSE
  s4: audit=1 task=TRUE phase="retry" count=1 delivered=FALSE
  s5: audit=1 task=FALSE phase="done" count=1 delivered=TRUE
  s6: audit=1 task=FALSE phase="retry" count=1 delivered=TRUE
  s7: audit=2 task=TRUE phase="committed" count=2 delivered=FALSE
  s8: audit=2 task=FALSE phase="committed" count=2 delivered=TRUE
  s9: audit=2 task=TRUE phase="committed" count=2 delivered=TRUE
  s10: audit=2 task=TRUE phase="done" count=2 delivered=FALSE
  s11: audit=2 task=TRUE phase="retry" count=2 delivered=FALSE
  s12: audit=2 task=FALSE phase="done" count=2 delivered=TRUE
  s13: audit=2 task=FALSE phase="retry" count=2 delivered=TRUE
  s14: audit=2 task=TRUE phase="done" count=2 delivered=TRUE
  s15: audit=2 task=TRUE phase="retry" count=2 delivered=TRUE
  [*] --> s0
  s0 --> s1: Commit
  s1 --> s2: Consume
  s1 --> s3: Acknowledge
  s1 --> s4: Crash
  s2 --> s5: Acknowledge
  s2 --> s6: Crash
  s3 --> s5: Consume
  s4 --> s3: Acknowledge
  s4 --> s6: Consume
  s4 --> s7: Commit
  s6 --> s5: Acknowledge
  s6 --> s9: Commit
  s7 --> s8: Consume
  s7 --> s10: Acknowledge
  s7 --> s11: Crash
  s8 --> s12: Acknowledge
  s8 --> s13: Crash
  s9 --> s8: Consume
  s9 --> s14: Acknowledge
  s9 --> s15: Crash
  s10 --> s12: Consume
  s11 --> s10: Acknowledge
  s11 --> s13: Consume
  s13 --> s12: Acknowledge
  s14 --> s12: Consume
  s15 --> s13: Consume
  s15 --> s14: Acknowledge
  classDef breaks fill:#ffecee,stroke:#e72e3b,stroke-width:2.5px,color:#cd2834
  class s0 bugPath
  class s1 bugPath
  class s4 bugPath
  class s7 breaks
  class s7 bugPath
  class s8 breaks
  class s9 breaks
  class s10 breaks
  class s11 breaks
  class s12 breaks
  class s13 breaks
  class s14 breaks
  class s15 breaks

```

### audit

```mermaid
stateDiagram-v2
  state "Legend" as legend {
    lg0: Breaks AuditMatches
    lg1: Path to the AuditMatches bug
  }
  class lg0 breaks
  class lg1 bugPath
  s0: audit=0 task=FALSE phase="ready" count=0 delivered=FALSE
  s1: audit=0 task=TRUE phase="committed" count=1 delivered=FALSE
  s2: audit=0 task=FALSE phase="committed" count=1 delivered=TRUE
  s3: audit=0 task=TRUE phase="done" count=1 delivered=FALSE
  s4: audit=0 task=TRUE phase="retry" count=1 delivered=FALSE
  s5: audit=0 task=FALSE phase="done" count=1 delivered=TRUE
  s6: audit=0 task=FALSE phase="retry" count=1 delivered=TRUE
  [*] --> s0
  s0 --> s1: Commit
  s1 --> s2: Consume
  s1 --> s3: Acknowledge
  s1 --> s4: Crash
  s2 --> s5: Acknowledge
  s2 --> s6: Crash
  s3 --> s5: Consume
  s4 --> s3: Acknowledge
  s4 --> s6: Consume
  s6 --> s5: Acknowledge
  classDef breaks fill:#ffecee,stroke:#e72e3b,stroke-width:2.5px,color:#cd2834
  class s0 bugPath
  class s1 breaks
  class s1 bugPath
  class s2 breaks
  class s3 breaks
  class s4 breaks
  class s5 breaks
  class s6 breaks

```

### task

```mermaid
stateDiagram-v2
  state "Legend" as legend {
    lg0: Breaks NoDeadlock or WorkRecorded
    lg1: Path to the NoDeadlock or WorkRecorded bug
  }
  class lg0 breaks
  class lg1 bugPath
  s0: audit=0 task=FALSE phase="ready" count=0 delivered=FALSE
  s1: audit=1 task=FALSE phase="committed" count=1 delivered=FALSE
  s2: audit=1 task=FALSE phase="done" count=1 delivered=FALSE
  s3: audit=1 task=FALSE phase="retry" count=1 delivered=FALSE
  [*] --> s0
  s0 --> s1: Commit
  s1 --> s2: Acknowledge
  s1 --> s3: Crash
  s3 --> s2: Acknowledge
  classDef breaks fill:#ffecee,stroke:#e72e3b,stroke-width:2.5px,color:#cd2834
  class s0 bugPath
  class s1 breaks
  class s1 bugPath
  class s2 breaks
  class s2 bugPath
  class s3 breaks

```

## Competing attempt model

Run `python3 spec/concurrent.py` with the same TLC setup. [Concurrent.tla](Concurrent.tla) models three submissions to one actor. Two have the same command ID and one is independent. Accept writes intake. Read checks the receipt. Head reads the latest version separately. The conditional write guards both keys, so a receipt created between reads can still prevent a duplicate. A worker can stop before commit or lose its acknowledgment. Retry rereads both values after a conflict.

TLC explored 1,196 states. The pstack statechart renderer skipped the graph because its budget is 500 states. The five invariants held and each mutation was detected. Removing the receipt check can commit a duplicate after another worker advances the head. Removing the head check can overwrite a concurrent update. Skipping intake loses the attempt. Writing a different receipt breaks command attribution. Allowing acknowledgment before commit reports false success.

This abstracts [invoke](../src/index.ts) and transactional insert in the [SQLite](../src/local.ts) and [DynamoDB](../src/aws.ts) adapters. It assumes an atomic write, successful reads, identical payloads on redelivery and no corruption. It does not establish liveness, payload integrity, authorization or correctness at arbitrary concurrency. The earlier recipient model remains a proposal.

## Timer and redelivery model

[Delivery.tla](Delivery.tla) starts with a single committed timer. Expire advances the clock to its deadline. In [delivery.ts](../src/delivery.ts), cancel and drain compete to record an immutable decision. Apply represents the recipient commit or a repeated delivery using the same receipt. Dismiss removes the pending pointer. A stop after Apply and before Dismiss leaves the pointer visible for retry.

The model explores 11 states with at most two deliveries. It checks for duplicate effects, early delivery, effects after cancellation and premature deletion. It assumes a trusted clock and a stable sender and recipient. It does not establish scheduling fairness, multiple timer ordering, or delivery in the absence of polling. Run `python3 spec/delivery.py` for the four mutation controls.

```mermaid
stateDiagram-v2
  s0: pending=TRUE effects=0 attempts=0 decision="none" due=FALSE receipt=FALSE
  s1: pending=TRUE effects=0 attempts=0 decision="cancel" due=FALSE receipt=FALSE
  s2: pending=TRUE effects=0 attempts=0 decision="none" due=TRUE receipt=FALSE
  s3: pending=FALSE effects=0 attempts=0 decision="cancel" due=FALSE receipt=FALSE
  s4: pending=TRUE effects=0 attempts=0 decision="cancel" due=TRUE receipt=FALSE
  s5: pending=TRUE effects=0 attempts=0 decision="deliver" due=TRUE receipt=FALSE
  s6: pending=FALSE effects=0 attempts=0 decision="cancel" due=TRUE receipt=FALSE
  s7: pending=TRUE effects=1 attempts=1 decision="deliver" due=TRUE receipt=TRUE
  s8: pending=FALSE effects=1 attempts=1 decision="deliver" due=TRUE receipt=TRUE
  s9: pending=TRUE effects=1 attempts=2 decision="deliver" due=TRUE receipt=TRUE
  s10: pending=FALSE effects=1 attempts=2 decision="deliver" due=TRUE receipt=TRUE
  [*] --> s0
  s0 --> s1: Cancel
  s0 --> s2: Expire
  s1 --> s3: Dismiss
  s1 --> s4: Expire
  s2 --> s4: Cancel
  s2 --> s5: Claim
  s3 --> s6: Expire
  s4 --> s6: Dismiss
  s5 --> s7: Apply
  s7 --> s8: Dismiss
  s7 --> s9: Apply
  s9 --> s10: Dismiss

```
