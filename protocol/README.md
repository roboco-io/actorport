# Actor Protocol working area

[RFC 0001](RFC-0001.md) · [Research and observed behavior](../research/protocol/README.md) · [Migration stages](../docs/rust-migration.md) · [Counter compatibility](compatibility.md)

This is a development proposal. The original signed [counter export](preview.json) comes from the public ActorPort [preview demo](https://github.com/roboco-io/actorport/blob/9db2843/docs/sample.json). Its embedded public key supports a regression test only. Real verification needs an independent trusted key, expected actor ID and latest checkpoint.

The initial Rust experiment accepts UTF-8 JSON in a restricted integer profile. Reject duplicate decoded member names, unpaired surrogates, fraction and exponent tokens, negative zero and integers outside the inclusive range −9007199254740991 to 9007199254740991. Keep strings unchanged and compare object names as UTF-16 code units. Use compact JSON with no optional whitespace. Preserve absent fields, null and array order. The prototype limits each file to 16 MiB. It requires four-digit year timestamps with UTC millisecond precision. Other valid legacy exports can require a different profile. Do not convert their stored data.

From the repository root, run `cargo test --locked --manifest-path rust/Cargo.toml`. To inspect a signed export, run `cargo run --locked --manifest-path rust/Cargo.toml -- verify ACTOR HISTORY CHECKPOINT PUBLIC_KEY`. The command prints the verified head and exits zero on success. It does not establish freshness, authenticate the original caller or execute a reducer.

## Offline KMS RSA archive verification

Run `cargo run --offline --locked --manifest-path rust/Cargo.toml -- verify-kms-rsa HISTORY PROOF PUBLIC_KEY TRUSTED_HEAD`.
Use the history array and signed proof from the [archive profile](../src/audit.ts).
Supply a trusted RSA public key in SPKI PEM format and a separate JSON object
with exactly `actor`, `version` and `hash`. Obtain this latest head independently.
Copying it from the proof defeats truncation detection.

The prototype checks the same restricted history as `verify`. It requires
the computed head, proof head and trusted head to match. It verifies the
standard padded Base64 signature with RSA PKCS#1 v1.5 and SHA-256 over
the UTF-8 bytes of `ActorPort/checkpoint/v1`, one LF byte and the canonical
head. It accepts RSA keys from 2048 to 8192 bits with an rsaEncryption
identifier and NULL parameters. Neither command tries another algorithm.

With the TypeScript build available, run `node --test test/rust-archive.test.cjs`.
Generated local keys exercise signature compatibility. The check cannot
establish KMS provenance, retention or freshness of the supplied head.

## Draft integer-1 conformance

Run `node --test test/rust-integer.test.cjs` from the repository root with
Node 24, Python 3 and cached Cargo dependencies. The existing npm test glob
includes this driver. Each language checks the same [vectors](integer-1.json)
against fixed expectations. The Rust test uses `portable::preimage` and runs
independently with `cargo test --offline --locked --manifest-path rust/Cargo.toml --test integer`.

Each vector has a unique `id`. Decode `hex` as bytes or encode `raw` as UTF-8.
For `raw` and `canonical`, a string represents literal text. An array
concatenates text fragments in order. A fragment can be a string or a pair
`[text, count]` that repeats the text exactly count times. Add no delimiter
or newline. Compare accepted bytes with `canonical` or match the single
fault's `error` code from [RFC 0001](RFC-0001.md).

The corpus includes the original research inputs, underflow and boundary
cases. These checks cover the draft integer profile only. They do not
establish full JCS compliance or change legacy signed export verification.

## Legacy verifier coverage and limits

Both Rust signature profiles accept only the restricted integer syntax above.
A legacy JavaScript export can contain a valid signature over a fraction,
an exponent or an integer outside the safe range. Rust rejects those exports.
Even a passing export cannot recover an earlier rounding collision or
underflow to zero. Preserve the original export for a compatible verifier.
These checks do not establish full JCS compliance.

The Rust evidence tests probe both safe integer endpoints and the 16 MiB
input limit. Run `node --test test/rust-archive.test.cjs` after the TypeScript
build to compare generated RSA histories of 1, 2 and 5 entries. The test
recomputes hashes and signatures for malformed chains. It retains the
original signed head for edits to message order, destination, payload and
timer deadline. Verification checks the integrity of the recorded plan.
Only replay can compare that plan with the reducer's intended output.

## Local counter reference model

Run `node --test test/rust-counter.test.cjs` after the TypeScript build.
Rust and the TypeScript SQLite host each check [two histories](counter.json).
Each history starts at zero. Each row contains command ID, caller, integer
delta and expected outcome. A commit or duplicate also specifies the
original version, total and ordered pairs of destination and payload.

The unpublished Rust model fixes the operation and schema to integer addition.
It assumes trusted actor and caller identities and fresh attempt IDs. One
in-memory entry records the successful attempt, result and two messages.
A retry returns that entry without appending messages. The model checks
the actor, base version and exact counter value before appending a new entry.
Dropping a proposal simulates interruption before commit. This test does
not exercise process loss, durable transactions, worker fencing or delivery.

## Rust Lambda worker

Implement `worker::Reducer` and its `Policy` once. Pass the implementation to
`worker::run` as in [the counter](../rust/src/bin/counter.rs). The default
transport is the Lambda Runtime API. The explicit `--local` test switch reads
one raw event from stdin. Both call `worker::invoke` with an RFC 0001 assignment
and a monotonic deadline. Keep all actor state in the assignment. Lambda may
reuse the process. Local tests use a 30 second deadline.

From the repository root, run the fixture and the Runtime API parity test.

```sh
cargo build --locked --manifest-path rust/Cargo.toml --features lambda --bin actorport-counter
ACTORPORT_ARTIFACT_HASH=$(printf 'a%.0s' {1..64}) rust/target/debug/actorport-counter --local < protocol/counter-event.json
python3 scripts/rust-lambda.py rust/target/debug/actorport-counter protocol/counter-event.json
```

The fixture adds 3 to 4. Both paths return a proposal for 7 with ordered
`total` and `change` messages. Range overflow returns a bound rejection.
Invalid assignments fail the invocation. Compare the Lambda error message
with the local error code. Keep each input and output within 5,000,000 bytes
for this synchronous worker profile. Send the assignment directly without
a gateway wrapper or an intermediate JSON parser.

For Lambda, build the same binary in release mode for the matching Linux
architecture. Package the executable as `bootstrap` at the zip root for
`provided.al2023`. Pin `ACTORPORT_ARTIFACT_HASH` in the deployment and the
trusted host to the verified artifact digest. The repeated letter in the
fixture is for tests only. The worker checks equality with the configured
digest. It cannot attest its own deployment.

This worker only evaluates a proposal. A trusted host must authenticate the
caller, revalidate the binding, deadline and policy, and commit state, receipt
and outbox atomically with ownership checks. The existing Node command API
does not yet dispatch to this worker.

Run `node --test test/rust-worker.test.cjs` with Node 24, Python 3 and
cached Cargo dependencies. Python and TypeScript each send the original
event or a single raw text edit from [the cases](counter-worker.json) to
the same Rust binary through `--local`. Each client checks the complete
reply, including the request binding and ordered plan. Overflow must
produce a bound rejection. Invalid assignments must fail without a reply.

### Counter process adapters

The default counter evaluates in Rust. To run the same assignment through
the [TypeScript](counter_reducer.mts) or [Python](counter_reducer.py)
reducer, build the worker as above and run from the repository root.

```sh
export ACTORPORT_ARTIFACT_HASH=$(printf 'a%.0s' {1..64})
ACTORPORT_COUNTER_ENGINE=typescript ACTORPORT_INTERPRETER="$(node -p process.execPath)" \
  rust/target/debug/actorport-counter --local < protocol/counter-event.json
ACTORPORT_COUNTER_ENGINE=python ACTORPORT_INTERPRETER="$(python3 -c 'import sys; print(sys.executable)')" \
  rust/target/debug/actorport-counter --local < protocol/counter-event.json
```

The host chooses the engine and absolute interpreter path from trusted
configuration. It admits the raw assignment before starting any child.
Each process reads one four-byte big-endian length followed by one JSON
assignment and writes one reply with the same framing. Both frames have
a 5,000,000-byte payload limit. The host requires EOF and successful exit.
It checks the deadline, binding, arithmetic and ordered plan before
returning a reply. A failed evaluation produces no usable proposal.

The test replays the committed rows of two fixed histories in fresh
processes. It compares the complete replies against Rust without running
a dispatcher. The harness also exercises warm invocations over a loopback
Lambda Runtime API and a stalled reducer. Child processes receive an empty
environment. This does not restrict filesystem or network access. Use
trusted code only. These tests do not prove isolation of untrusted code.

A deployment needs the selected interpreter and reducer files under the
same relative paths in its trusted bundle. Pin the digest of that bundle
separately for each engine. The fixture digest is synthetic. The AL2023
container test covers the native worker only. Live AWS validation remains
part of P5.

## SQLite recovery tests

Run `cargo test --offline --locked --manifest-path rust/Cargo.toml --test local`.
The adapter requires a trusted SQLite 3.x shell at version 3.54.0 or later.
On macOS it prefers `/opt/homebrew/opt/sqlite/bin/sqlite3` when present.
Otherwise it resolves `sqlite3` on PATH. Each operation checks the version
before opening a separate shell with startup scripts disabled. This adds
process overhead. The offline verifier does not invoke SQLite.

Use a dedicated local database path. The test calls `sqlite::initialize` and supplies
validated actor tuples, commands and fresh attempt IDs to `sqlite::submit`.
SQLite serializes writers with BEGIN IMMEDIATE. One row records the command,
winning attempt, version, state and ordered pending messages. On an uncertain
commit, reopen the database and retry the same command with a fresh attempt.

This experiment assumes a trusted database and short histories.
Each submission rebuilds the actor under the write lock. Replay checks
versions, totals and ordered plans without dispatching messages. It cannot
detect a removed suffix.

In `recover_after_lost_ack`, the test host exits after commit and before
returning a receipt. A fresh process uses only the database path to discover
actors and recover ordered plans from one read snapshot. A subsequent retry
returns the winning receipt and leaves the plans unchanged. The fixture
treats every plan as pending. It does not send messages or track delivery.

## DynamoDB trial

The [isolated migration rehearsal](rollout/README.md) covers the Rust storage
adapter, comparison against the published counter path, writer fencing and a
logical restore. Production cutover remains a separate decision.

## Local Go counter

Build the Rust worker as above. From the repository root, run the Go
conformance driver against Rust before building the Go reducer.

```sh
export ACTORPORT_ARTIFACT_HASH=$(printf 'a%.0s' {1..64})
export GOTOOLCHAIN=local GOPROXY=off GOCACHE="$PWD/rust/target/go-cache"
worker="$PWD/rust/target/debug/actorport-counter"
ACTORPORT_COUNTER_ENGINE=rust go run protocol/go/check/main.go "$worker"
go build -o rust/target/go-counter protocol/go/main.go
ACTORPORT_COUNTER_ENGINE=go ACTORPORT_INTERPRETER="$PWD/rust/target/go-counter" \
  "$worker" --local < protocol/counter-event.json
```

The unpublished example uses only the Go standard library. The interpreter
setting points directly to the compiled executable. Rust admits integer-1
counter assignments and checks the returned binding and ordered messages.
Go handles one bounded frame per process. Its JSON decoder assumes prior
admission. Do not use it to validate raw assignments. The worker tests
require Go and build both programs locally.

## Local Java 21 counter

Build the Rust worker as above. From the repository root with Node 24 and
JDK 21, run the driver before compiling the example.

```sh
export ACTORPORT_ARTIFACT_HASH=$(printf 'a%.0s' {1..64})
worker="$PWD/rust/target/debug/actorport-counter"
node protocol/java/check.cjs "$worker"
export ACTORPORT_CLASSES="$PWD/rust/target/java-counter"
export ACTORPORT_JAVA="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.home = //p')/bin/java"
javac --release 21 -d "$ACTORPORT_CLASSES" protocol/java/Counter.java
ACTORPORT_COUNTER_ENGINE=java ACTORPORT_INTERPRETER="$(node -p process.execPath)" \
  "$worker" --local < protocol/counter-event.json
```

The driver uses Node to expand the fixed fixtures. Java runs Rust and checks
exit status and exact output bytes. The unpublished binding shares the
TypeScript frame reader. After Rust admission, Node sends Java two signed
big-endian 64-bit integers (state and delta). Java accepts only integer-1
operands. It emits null for overflow or ordered total and change pairs.
Node restores the binding and observer target. Rust checks the full reply.
Java has no general JSON input parser. The bridge limits the JVM call to
three seconds and 1024 output bytes. Run `node --test test/rust-worker.test.cjs`
for the mandatory local checks.

## Local WebAssembly counter

Build the Rust worker as above. Run the conformance driver first. Node 24
runs Rust because WASI preview 1 cannot spawn processes. The driver guest
compares status, stdout and stderr with the seven fixed expectations.

```sh
export ACTORPORT_ARTIFACT_HASH=$(printf 'a%.0s' {1..64})
export GOTOOLCHAIN=local GOPROXY=off GOCACHE="$PWD/rust/target/go-cache"
worker="$PWD/rust/target/debug/actorport-counter"
GOOS=wasip1 GOARCH=wasm go build -o rust/target/check.wasm protocol/wasm/check.go
node protocol/wasm/check.cjs "$worker" rust/target/check.wasm
GOOS=wasip1 GOARCH=wasm go build -o rust/target/counter.wasm protocol/go/main.go
ACTORPORT_COUNTER_ENGINE=wasm ACTORPORT_INTERPRETER="$(node -p process.execPath)" \
  ACTORPORT_WASM="$PWD/rust/target/counter.wasm" \
  "$worker" --local < protocol/counter-event.json
```

The unpublished guest runs the Go frame reader, reducer and writer inside
WebAssembly. Rust admits each integer-1 assignment and starts a fresh Node
process with a 128 MiB limit on guest linear memory. The limit excludes
Node and compiler memory. Use trusted modules only. Node WASI is experimental.
The worker tests build both guests from source without downloading modules.
