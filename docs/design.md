# Developer Preview architecture

## One write path

A project supplies one trusted TypeScript reducer. Each actor ID belongs to one database or stack. The engine reads the latest version using an ordered key and proposes the next version. The stored transition is both the snapshot and the success record. Each commit inserts three new keys in one transaction.

| Key prefix | Role |
|---|---|
| v | Zero-padded version, complete resulting state and hash-linked command |
| c | Caller and payload fingerprint plus a pointer to the original result |
| a | Attempt ID, caller, request digest, start time and outcome |

SQLite serializes writers with BEGIN IMMEDIATE. DynamoDB uses strongly consistent reads and conditional puts. A competing insert at the same version or command ID aborts the whole transaction. The engine reads again on conflict and retries up to 16 total iterations. Command ordering follows commit order. Callers must preserve the command ID across timeouts. Identical retries return the original snapshot. Changing the caller or payload fails.

A handler may run multiple times. Use only synchronous JSON transformations with explicit inputs, including recorded time, random choices and external results. ActorPort executes trusted application code with process privileges. Replay has no sandbox. Keep side effects outside the reducer. The declared version is a compatibility label, not a source digest. Archive the code separately. Changing the version blocks new commands against an existing history until a migration exists.

## Audit boundary

Each record hashes its fields including the prior digest with SHA-256. Canonical JSON sorts object keys using JavaScript string order, preserves array order and uses JSON.stringify for scalar values. Use finite JSON values and safe integers for exact counts. A signed Ed25519 checkpoint commits to one actor ID, exact version and terminal digest. Verify a complete export against an independently retained checkpoint and trusted public key. Check the actor ID and checkpoint freshness separately. Missing or modified records through that checkpoint invalidate verification.

Signing is manual. A signer must trust the initial export. Anyone controlling the database could rewrite it before signing. Protect the private key separately and retain the latest proof outside the application. Attempt records are outside the signed chain. The preview records completed attempts, including reducer rejections, conflicts and duplicate submissions. Malformed requests, transport failures and crashes before commit can leave no attempt record. This release does not implement immutable storage, automatic reconciliation, actor-to-actor delivery or tenant isolation.

The CLI uses an asserted caller label. Lambda invocation requires IAM permission, but that permission does not authenticate the label. Restrict invocation to trusted clients. Any invoker can read any actor on that stack. Commands and snapshots are stored in plaintext at the application layer. Use synthetic data.

## Resource and recovery boundaries

The combined canonical state and command must occupy fewer than 300,000 bytes. The example's working buffer is temporary and can be much larger. Each history read loads all matching records. Keep responses below Lambda's synchronous response limit. Pause writers during export for a stable view. Replay returns a historical state without rewinding live data. A fresh worker reads the last snapshot on its next invocation.

## Design review

Two pstack arena candidates converged on a single typed package, a shared engine and transactional adapters. Candidate 1 supplied the base because it specified signed checkpoints and a recovery test. Candidate 2 supplied the caller conflict rule and explicit trust boundary. Both keep deployment simple. We omitted a separate mutable head because the latest version already holds the state. Both candidates used the available model family. No independent cross-vendor judge was available.

The CLI test drives separate processes and verifies an export after taking the database offline. A disposable 2,048 MiB Lambda in ap-northeast-2 ran a 256 MiB working buffer, an identical retry and four concurrent increments. Six attempts produced five transitions and replay returned 9. The exported history passed offline signature verification. This smoke test establishes behavior for a small workload. It does not establish throughput, peak memory or crash recovery for every failure mode.
