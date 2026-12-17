# Counter compatibility

All P7 bindings and drivers are local, unpublished development examples.
The Developer Preview SDK, default CLI and verifier retain their existing
entry points. No binding has live deployment or SDK release evidence.

| Role | Tested implementation | Scope and limits | Commands and evidence |
| --- | --- | --- | --- |
| Reference host and CLI | TypeScript on Node 24.14.0 | Preview SQLite history, retry and conflict behavior | `node --test test/rust-counter.test.cjs` after the TypeScript build |
| Independent verifier | Rust 1.99.1 and TypeScript reference | Offline integer-1 history, trusted key and head required | [Signature checks](README.md#offline-kms-rsa-archive-verification), `node --test test/rust-archive.test.cjs` |
| Admission and native reducer | Rust 1.99.1 | Prototype worker, one assignment per local call | [Worker](README.md#rust-lambda-worker), native baseline below |
| Driver and process reducer | TypeScript on Node 24.14.0 | Native type stripping | `node protocol/counter_check.mts "$worker"`, [binding](README.md#counter-process-adapters) |
| Driver and process reducer | Python 3.14.4 | Standard library | `python3 -B protocol/counter_check.py "$worker"`, [binding](README.md#counter-process-adapters) |
| Driver and process reducer | Go 1.27.2 | Standard library, compiled executable | [Go driver and binding](README.md#local-go-counter) |
| Driver and bridged reducer | Corretto 21.0.4 and Node 24.14.0 | Node handles JSON. Java reads two signed big-endian 64-bit integers. The bridge allows 3 seconds and 1024 output bytes. | [JVM driver and binding](README.md#local-java-21-counter) |
| Driver and guest reducer | Go 1.27.2 wasip1 and Node 24.14.0 | Experimental WASI preview 1. Node launches Rust for the driver. The reducer guest has 128 MiB of linear memory. | [WASM driver and binding](README.md#local-webassembly-counter) |

## Run the same assignment

For a single command, follow the [development setup](../CONTRIBUTING.md#set-up-local-verification)
and run `node protocol/demo.cjs all`. The development CLI checks all six
responses against the fixed assignment and prints one verified reply.

Run this Bash example from the repository root with cached Cargo dependencies.
Run each engine line independently after setup. The test digest is synthetic.
Each command must return state and result 7, then messages `total(7)` and
`change(3)` in that order.

```bash
set -e
cargo build --offline --locked --manifest-path rust/Cargo.toml --features lambda --bin actorport-counter
worker="$PWD/rust/target/debug/actorport-counter"
export ACTORPORT_ARTIFACT_HASH=$(printf 'a%.0s' {1..64})
export GOTOOLCHAIN=local GOPROXY=off GOCACHE="$PWD/rust/target/go-cache"
node_bin=$(node -p process.execPath)
python_bin=$(python3 -c 'import sys; print(sys.executable)')
export ACTORPORT_CLASSES="$PWD/rust/target/java-counter"
export ACTORPORT_JAVA="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.home = //p')/bin/java"
export ACTORPORT_WASM="$PWD/rust/target/counter.wasm"
go build -o rust/target/go-counter protocol/go/main.go
javac --release 21 -d "$ACTORPORT_CLASSES" protocol/java/Counter.java
GOOS=wasip1 GOARCH=wasm go build -o "$ACTORPORT_WASM" protocol/go/main.go

ACTORPORT_COUNTER_ENGINE=rust "$worker" --local < protocol/counter-event.json
ACTORPORT_COUNTER_ENGINE=typescript ACTORPORT_INTERPRETER="$node_bin" "$worker" --local < protocol/counter-event.json
ACTORPORT_COUNTER_ENGINE=python ACTORPORT_INTERPRETER="$python_bin" "$worker" --local < protocol/counter-event.json
ACTORPORT_COUNTER_ENGINE=go ACTORPORT_INTERPRETER="$PWD/rust/target/go-counter" "$worker" --local < protocol/counter-event.json
ACTORPORT_COUNTER_ENGINE=java ACTORPORT_INTERPRETER="$node_bin" "$worker" --local < protocol/counter-event.json
ACTORPORT_COUNTER_ENGINE=wasm ACTORPORT_INTERPRETER="$node_bin" "$worker" --local < protocol/counter-event.json
```

## Evidence and limits

Run `node --test test/rust-worker.test.cjs` on a POSIX host with all tools
above and loopback access. The npm test suite includes this file. It builds
the guests from source and requires all five bindings.

- [Seven vectors](counter-worker.json) cover addition, negative input,
  overflow and four admission errors. Both safe integer endpoints and
  overflow in each direction are checked against Rust.
- Replay runs the committed rows of [two histories](counter.json) twice
  per binding and compares complete output bytes with Rust. The worker
  never dispatches the plan. The reference host handles duplicates and conflicts.
- A [test proxy](reply_fault.py) forwards the real child output for a
  previous execution or alters framing, keys, ordering or rejection.
  Rust must fail without a proposal. Loopback tests cover warm calls and
  delayed replies through a simulated Lambda Runtime API.

Rust admits only the counter contract in this example. State and delta are
integers from −9007199254740991 through 9007199254740991. Each RFC 0001
process frame has a four-byte big-endian length and at most 5,000,000
payload bytes. Local calls have a 30-second deadline. Use trusted reducers.
The host owns authentication, durable commits, retries and delivery.
