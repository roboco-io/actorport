---
name: verify-actor-commit
description: Check ActorPort commit safety when changing command deduplication, audit writes, recipient work registration, acknowledgements or crash recovery.
---

Run `python3 spec/check.py` from the repository root using Python 3.9+ and TLC 2.19 from TLA+ 1.7.4 on PATH as `tlc`. Read every result with pstack /statechart. See [the model and counterexamples](../../../spec/README.md) for regeneration.

Coverage reviewed at 35cd3a4d8740841ad8d2a11045e19e8d17172da7. Compare changes since that commit to spec/ActorCommit.tla (Commit, Crash, Acknowledge, Consume), spec/ActorCommit.cfg, spec/check.py and the requirements in research/histrio/README.md. This covers the proposed protocol only. No ActorPort runtime exists yet.

The original must pass. Each deliberately broken copy must violate its named invariant. If the original fails, trace the shortest path and compare each atomic step with the proposed transaction boundary. If a control unexpectedly passes, check reachability and the mutation before trusting the model. Never relax an invariant to get a pass. For an intentional change, update the protocol, model, controls and charts together, rerun, and advance the reviewed commit only after confirming the mapping. When runtime code exists, map each step to concrete functions and replay failures against them.
