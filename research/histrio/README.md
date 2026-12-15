# Histrio and the design of ActorPort

2026-12-15 · [DEBS 2025 paper](https://doi.org/10.1145/3701717.3730541) · [Author manuscript, page 8](https://re.public.polimi.it/retrieve/9c679ba5-9be2-44d5-8967-90016c3afae9/3701717.3730541.pdf#page=8) · [arXiv v1](https://arxiv.org/pdf/2410.21793v1) · [Go implementation at 9ac5395](https://github.com/deib-polimi/histrio/tree/9ac5395576ad36450c12599c686993a6cececd73)

**Adopt Histrio’s per-message transaction and include a durable record of pending work for the recipient in that transaction.** The paper describes this guarantee. The request we captured from the public implementation omitted the task write. We need separate tests for safety (each command changes state at most once) and liveness (pending messages eventually run).

We reviewed sections IV–VI of arXiv v1 and checked the task registration claim against the DEBS manuscript. We could not verify that the published experiments used this exact commit. We tested the code locally and did not rerun the paper’s performance experiments.

## How a message moves through Histrio

| Stage | Behavior |
|---|---|
| Addressing | [ActorId](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/domain/actor.go#L14-L28) encodes the logical partition, physical shard and instance ID. Reassigning the worker preserves the address. Moving an actor to another shard would require a way to resolve old addresses. |
| Ingress | [ExternalHandler](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/domain/externalhandler.go#L37-L49) stores the message before registering work. The [storage key](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/dyndao/dynmessagestorerdao.go#L24-L53) includes the current time, so resubmitting a request later can generate a different key. |
| Ownership | [PullingStation](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/infrastructure/pulling-station.go#L25-L45) recovers a worker’s assignments or looks for unassigned tasks. The [task DAO](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/dyndao/dyntaskdao.go#L18-L131) uses conditional updates to claim shards. A worker can hold multiple shards. |
| Scheduling | The [shard manager](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/domain/phypartitionmanager.go#L59-L108) groups messages by actor and skips actors already running. Different actors can run concurrently in one shard. This does not establish invocation order across senders. |
| Preparation | [ActorManager](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/domain/actormanager.go#L103-L172) dequeues an input, calls `ReceiveMessage` and collects the new state, collection updates, actors to create and outbound messages. |
| Commit | [ExecuteTransaction](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/dyndao/dynamoactormanagerdao.go#L44-L129) deletes the consumed input and writes the new state, internal messages or external outbox entries, new actors and collection updates together. External effects such as sending email fall outside this transaction. |
| Passivation | [TryPassivate](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/domain/phypartitionmanager.go#L110-L137) seals the shard and checks the inbox again. It deletes the task if the inbox is empty and removes the seal if new messages arrived. |

### How reads affect the write budget

[QueryableCollection](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/domain/queryablecollection.go#L36-L98) loads and caches individual items. Both `Get` and `Find` mark items as dirty even when the caller only reads them. The [data access layer](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/dyndao/dynamoactormanagerdao.go#L91-L126) adds an update for each dirty item.

[DynamoDB limits a transaction](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_TransactWriteItems.html) to 100 actions and 4 MB in aggregate. Reading 99 distinct items can yield 101 actions after including the input deletion and state update, even before sending a message. ActorPort should track changes separately from reads and check action count and size before commit. Splitting a commit across transactions would break atomicity.

## Where the paper and code diverge

Section V-C of the preprint and page 8 of the DEBS manuscript place the recipient’s `ActorTask` update in the message transaction. In the reviewed code, [ProcessingStation](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/infrastructure/processing-station.go#L54-L143) logs recipients to a file before committing and handles notifications after draining the actor queue.

```mermaid
sequenceDiagram
    participant W as Sending worker
    participant F as Local notification file
    participant D as DynamoDB
    W->>F: Record recipient shard B
    W->>D: Enqueue for B, delete input for A, update A
    D-->>W: Commit succeeded
    Note over W,D: B may still have no task if W stops here
    W->>D: Check B and call AddTask if needed
```

Suppose B is passive and receives no further traffic. If W stops at the marked point, A’s input is gone. B’s message may remain in the inbox without an entry in the task index. Recovering tasks by worker ID cannot find a task that was never created. A later message or a separate scan could wake B, so this scenario alone does not prove permanent loss.

## Local checks

[Recorded output](observed.txt) · Go 1.27.2 on macOS arm64. We added only test files to a temporary clone. A replacement HTTP transport captured the SDK request in memory. These checks require no AWS credentials or live database.

| Check | Expected behavior | Observed behavior |
|---|---|---|
| [Happy](rollback.go.txt) | Increment once and empty the queue | Passed |
| [Transaction](transaction.go.txt) | Register work for another shard in the same transaction | Only ActorInbox Put, ActorInbox Delete and ActorState Update |
| [Activate](probe.go.txt) | Return true on successful registration and false on failure | Both results reversed |
| [Reopen](probe.go.txt) | Restore one pending notification from the same file | Zero restored |
| [ReceiveError](rollback.go.txt) | Requeue the original input ID `first` on handler failure | Empty ID |
| [RetryCommit](rollback.go.txt) | After a failed commit and successful retry, both states equal 1 and the queue is empty | Committed value 1, in-memory value 0, one queued input |

Run from the ActorPort repository root with Git, Go and network access to fetch the source and modules.

```sh
sh research/histrio/check.sh
```

The [script](check.sh) pins the source commit. Expect exit code 1 because five checks fail. Compare the six test names and observations above to distinguish these failures from build errors. We wrote these checks specifically for this review.

### Causes and limits of the evidence

- **Notification handling.** The [activation function](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/infrastructure/processing-station.go#L123-L174) returns `err != nil` after adding a task. The caller removes notifications when the result is true. It can discard failed notifications and retain successful ones. The [file store](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/storageimpl/storage.go#L33-L132) starts with an empty set and does not invoke its recovery method, `sync`. The [deployment](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/serverless.yml#L37-L47) uses `/tmp`.
- **Handler failure.** [Preparation](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/domain/actormanager.go#L113-L164) assigns the current input to `pendingTransaction` only after the handler succeeds. A prior error can cause [rollback](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/domain/actormanager.go#L209-L222) to reference an empty or previous input.
- **Retry boundary.** A [commit failure](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/domain/actormanager.go#L174-L221) restores in-memory state and requeues the input. With [retries enabled](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/infrastructure/worker.go#L170-L180), the worker can [repeat the commit](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/infrastructure/processing-station.go#L72-L86). The check called the methods in that order. It did not test whether a live database would apply a duplicate effect.
- **Static review.** The [state read and write path](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/dyndao/dynamoactormanagerdao.go#L26-L70) does not explicitly request strong reads, check input existence on deletion or verify an ownership generation on update. The [final inbox query](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/worker/dyndao/dynphypartitionmanagerdao.go#L32-L45) also omits strong reads. A worker handoff test should check stale reads and delayed writes.

## Interpreting the published benchmarks

These figures come from [arXiv v1, section VI, tables I, III and V and figures 4–7](https://arxiv.org/pdf/2410.21793v1#page=9). The authors used different workloads for throughput and latency.

| Workload | Published result | Interpretation |
|---|---|---|
| Banking, 60,000 requests across 30,000 accounts | DynamoDB became the bottleneck around four workers. Application infrastructure code fell from 125 lines to 17. | The runtime takes over concurrency control. The line counts exclude the cost of building and operating that runtime. |
| Hotels, 10,000 requests across 200 users and 100 hotels | Mean throughput reached 92.6, 133.3, 212.7 and 250.0 requests/s with 1, 2, 4 and 8 workers respectively. The baseline reached 909.1 requests/s. | Each actor interaction adds work. The baseline offered weaker failure guarantees, so the comparison does not isolate overhead at equal guarantees. |
| Latency, 5 requests/s for two minutes | Mean banking processing time was 22.3 ms versus 74 ms for the baseline. Overall latency was similar at 100 ms polling. | Adding an average wait of about 50 ms gives roughly 72 ms. Hotel reservations add two intermediate waits. These averages cannot establish p99. |

The study fixed the worker count. It leaves open the first-request latency after idle periods, recovery cost during scaling, memory headroom and the cost of retaining a verifiable history.

## Design implications for ActorPort

### Preserve the reason for each change

[Cloudflare Audit Logs](https://developers.cloudflare.com/fundamentals/account/account-security/audit-logs/) track account and resource changes. Tracing an application command to the person who changed an actor requires additional evidence. Histrio deletes the input and overwrites current state. Its external outbox can retain a response but cannot by itself reconstruct the caller and both sides of every transition.

### Separate working memory from persistent state

[Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/#memory) allow 128 MB per isolate. Multiple actors may share that allowance. The [Histrio worker configuration](https://github.com/deib-polimi/histrio/blob/9ac5395576ad36450c12599c686993a6cececd73/serverless.yml#L37-L47) allocates 3,008 MB per worker, which can also serve several actors. Neither figure is a dedicated per-actor allocation.

[Lambda](https://docs.aws.amazon.com/lambda/latest/dg/configuration-memory.html) supports up to 10,240 MB per function. Histrio serializes the actor as JSON into a single `current_state` attribute. [DynamoDB’s 400 KB item limit](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html) includes attribute names. Collections can span items, but a large working set cannot generally fit into one state record.

One candidate design separates temporary buffers, recoverable state and retained history. Give large workloads a dedicated execution slot. Write a large snapshot to a versioned S3 object and verify its hash. Then use a conditional DynamoDB transaction to commit the reference, command record and pending work. A crash between the two services can leave unreferenced objects. Check references after a grace period before cleanup. Measure the cost of rewriting full snapshots.

## Acceptance tests for ActorPort

All three audit capabilities are requirements. The mechanisms and workload sizes below are proposals.

| Requirement | Candidate design | Acceptance test |
|---|---|---|
| Command traceability | Record the authenticated caller, delegated identity, tenant, actor, command, attempt, cause, prior and new versions and hashes, outcome and code version. Record receipt and rejection. | Find every attempt by command ID, including retries and rejections. Each transition has exactly one success record committed with it. Identify and reconcile interrupted attempts. |
| Restoration and replay | Keep monotonic actor versions, snapshots and events. Preserve code, schema, clock values, random inputs and external responses. Restrict and encrypt sensitive inputs separately. | Restore a specified version from events and independently replay commands in isolation. Both hashes must match the original. Replay must cause zero external effects. Check causal dependencies across actors. |
| Tamper resistance and independent verification | Link canonical records by hash. Use a separate signing authority for checkpoints covering actor ID, latest version, digest and count. Preserve immutable copies independently. | Operators cannot overwrite or delete retained copies. A verifier without the original database detects edits, reordering, gaps and truncation through the latest checkpoint. Report the later interval as unverified. |

A hash chain alone cannot prevent wholesale replacement or tail deletion. Record state commit time separately from confirmation of independent retention. If the system acknowledges a command before archival, document the exposure window and bound its duration. The verifier must obtain the latest checkpoint independently of the service being checked.

### Proposed test sequence

1. Compare buffers of 64, 256 and 1,024 MiB. Write every page and compute a checksum. Vary concurrent actors per worker. Measure peak resident memory, failures, queue time and recovery time on a fresh worker.
2. Stop the worker immediately after A commits a message for passive B. Confirm that B runs without further input. Resubmit the command and verify exactly one committed transition and one matching success record.
3. Run commands that consume external responses and random values. Restore an intermediate version, replay the captured inputs and compare each state hash and the number of external calls.
4. In isolated copies, replace, remove, reorder and truncate records. Interrupt checkpoint collection and confirm that the verifier does not certify the uncovered interval.
5. Compare configurations that pass these checks under the same load. Report p50, p95 and p99 from receipt to commit and from receipt to independent retention, plus storage volume. Keep the counter as a correctness control.

## Recommendation

Use Histrio as a reference for worker sizing and separation of actor logic from persistence. Implement recovery and audit guarantees independently. We found no license file at the root of the reviewed commit.
