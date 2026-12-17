# Ralph verification

Run `npm run verify:pstack` from a development checkout to check the current working tree. This command does not start a worker, create a commit, deploy a stack or publish a package.

Use Node.js 24, npm, uv with Python 3.12 available for interoperability checks, Python 3.9+, Bash, curl, Git, Java and TLC 2.19 on PATH as `tlc`. Provide the TLA+ 1.7.4 jar through `TLA2TOOLS` or install it at `~/.local/share/tlaplus/1.7.4/tla2tools.jar`. The gate discovers pstack in the Codex plugin cache. Set `PSTACK_SKILLS` to the absolute directory containing `statechart` and `show-me-your-work` to pin a different installation. Tested with pstack 0.15.51. The baseline archive and package dependencies require registry access.

The Rust tests require a trusted SQLite 3.x shell at version 3.54.0 or
later. See the [SQLite test setup](../protocol/README.md#sqlite-recovery-tests)
and the [Rust prerequisites](#rust-migration-branch). Fetch locked crates
before running standalone tests as described in the [contributor guide](../CONTRIBUTING.md#set-up-local-verification).

## Checks before push

Run `npm run hooks:install` once per clone and after changes to
`scripts/pre-push.py`. This installs a repository hook shared by linked
worktrees. The installer preserves other hooks and stops if a custom
hooks directory is configured. Only push trusted code. Git hooks execute
locally and can be bypassed. They cannot enforce server policy.

For each distinct outgoing commit tip, including annotated tags, Git runs
the full suite from a fresh local clone of that commit. Uncommitted files
stay outside the test. A deletion alone has no code to check. A failure,
a missing verifier or mismatched evidence blocks the entire push.
The hook never pushes on its own. Inspect reports under
`$(git rev-parse --git-common-dir)/actorport-checks/<commit>/`.
Use `python3 scripts/test-pre-push.py` to rehearse blocking and successful
pushes against a disposable local remote.

The [DynamoDB rehearsal](../protocol/rollout/README.md) adds a locked Rust
crate with a separate advisory check. The full suite runs that Lambda binary
against a pinned DynamoDB Local container and a loopback Runtime API.
It uses synthetic credentials and checks lost acknowledgements, duplicate
receipts, conflicts, stale writers and shadow replay. The live trial requires
a separate operator decision. Update installed hooks with `npm run hooks:install`.

The full suite needs a local Docker daemon with access to the temporary
directory, curl and registry access. It builds the Linux worker with a
pinned Rust Alpine image, then runs it in the Lambda AL2023 emulator on
loopback. It compares success, rejection, malformed input and warm retries
against the native worker. The installed npm CLI journey covers creation,
commands, recovery, replay and offline verification. No AWS deployment,
live endurance trial or publication is part of this gate.

## Checks before commit

The controller accepts changes from a dedicated work/v1-* branch. It snapshots the proposed files in a temporary Git index, including new files and deletions. It checks allowed paths before running candidate code. Tests run against a fresh copy without existing build output or local databases. Use a trusted checkout. The temporary directory separates files but does not sandbox code.

| Change | Required checks |
| --- | --- |
| README.md or Markdown under docs only | Whitespace, clean npm install, build and repository tests, pstack decision log |
| Any other allowed change or manual full run | All checks above, plus the following steps |

1. Install the Python client in a fresh environment and exercise it against the built TypeScript CLI. Run pstack statechart on ActorCommit, Concurrent and Delivery. Inspect the TLC result and the report. A model larger than the renderer budget can lack a diagram even when the check completes.
2. Run all three mutation suites. Require every deliberately broken model to fail its designated invariant.
3. Run the upgrade rehearsal against the pinned 0.1.0 npm archive. Check prior signatures, receipts, replay and append compatibility.
4. Pack and install the candidate in isolation. Verify its version and drive the installed CLI through the [project verification journeys](../.cursor/skills/verify-actorport/features/README.md).
5. Recompute the proposed tree. The controller verifies that the staged Git tree matches the tested tree before committing.

A failed check blocks the commit. The controller keeps the working diff for the next repair pass. A missing verifier or unavailable registry is a verification failure. Inspect the most recent controller log before resuming. The controller requires a clean checkout on a new invocation.

## Evidence and limits

Each run writes a private directory under `.actorport/ralph/verification/` containing report.json, command logs, model reports and available Mermaid charts. The report identifies the base commit, candidate tree, checks and archive digest for a packed candidate. The pstack show-me-your-work helper appends the decision to `.actorport/ralph/decisions.tsv`. Check the exact scope in the report before citing a result.

Run `python3 scripts/test-ralph.py` after changing the gate. It creates a temporary Git repository from the tracked files, uses scripted workers and saves evidence under `.actorport/ralph/rehearsals/`. It checks a documentation commit, a concurrent edit, a missing audit write and a successful code commit. No AI session is started.

The worker separately reviews affected behavior, regression tests, model fidelity and performance methodology. These judgments are not automatic approvals. Local verification cannot certify the AWS trial, a real pilot, security review or production release.

A full run preserves the packed npm archive as candidate.tgz beside report.json. Keep both files private and together. The [endurance preparation step](../soak/README.md) compares the checked-out Git tree and the archive SHA-256 with that report before assigning a fresh stack name. A trial does not publish a package.

## Rust migration branch

Full runs on this branch also require stable Rust (use the current stable release for the separate AWS SDK crate), cargo-audit, rustfmt and Clippy. They check the advisory database and the locked crate, build the independent CLI and compare the raw profile and signed exports via scripts/rust-interop.py. See the [Rust track](rust-loop.md) for the opt-in worker queue. The normal npm package does not include the prototype.
