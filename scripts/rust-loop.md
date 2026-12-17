# Rust development loop

Run on a clean dedicated work/v1-* branch with Rust stable, cargo-audit, rustfmt and Clippy plus the [verification prerequisites](verification.md). This is an opt-in Codex task. The general Ralph task keeps its own prompt. Neither belongs in the runtime.

```sh
npm ci
npm run build
cargo fetch --locked --manifest-path rust/Cargo.toml
python3 scripts/ralph.py --track rust --passes 12 codex exec --sandbox workspace-write --ephemeral
```

Ensure the controller can run java, tlc and cargo from its own PATH. On macOS a background session can resolve the system Java stub instead of the installed JDK. Set JAVA_HOME to the installed JDK and prepend its bin folder to PATH.

The controller passes the same [queue](rust-prompt.md) to each worker and validates an isolated copy before committing. Use `npm run verify:pstack` for a full manual run. Cargo checks require a lockfile. Set PSTACK_SKILLS or TLA2TOOLS as described in the verification guide when discovery is unavailable.

Only the Rust crate, protocol files and dedicated integration tests are eligible for automated commits. The preview evidence fixture is protected. The worker can report a blocked stage and stop. No automatic deployment or push occurs. Twelve passes bound one session. Three consecutive passes without a verified change also stop it. A worker error, an unexpected branch or a change to the controller stops the session for review.

Inspect .actorport/ralph/controller.log, progress.md, decisions.tsv and verification/*/report.json. Create .actorport/ralph/STOP to stop at a safe boundary. Review any uncommitted work and resolve failures before resuming. Local workers require the host and its login session to remain available.


## Migration through P7

The same Rust queue covers local work through P7. Each Codex worker starts
from the last verified change. Use the [DynamoDB rehearsal](../protocol/rollout/README.md)
for the limits of the recorded P5 and P6 run. A maintainer runs live trials
separately with an approved environment and budget. The loop does not inherit
deployment approval. The P7 language checks exercise developer examples
against the Rust worker. A passing example does not publish an SDK.

The full gate also requires Docker, a current stable Rust compiler, a C
toolchain, Go, JDK 21 and the tools in the [verification guide](verification.md).
The controller records evidence per tree. A pre-push check repeats the full
suite against the outgoing commit.
