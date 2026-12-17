---
name: verify-actor-commit
description: Check ActorPort commit safety when changing command deduplication, audit writes, recipient work registration, acknowledgements or crash recovery.
---

Run `python3 spec/check.py` from the repository root using Python 3.9+ and TLC 2.19 from TLA+ 1.7.4 on PATH as `tlc`. Read every result with pstack /statechart. See [the model and counterexamples](../../../spec/README.md) for regeneration.

Coverage reviewed through d3ea114. Compare changes since that commit to spec/ActorCommit.tla (Commit, Crash, Acknowledge, Consume), spec/ActorCommit.cfg, spec/check.py and the requirements in research/histrio/README.md. Commit maps to invoke in src/index.ts and insert in src/local.ts and src/aws.ts. The version record holds both state and audit data. Crash and Acknowledge correspond to losing or receiving the return after insert. Run npm test for the local process-exit check. WorkRecorded models a single pending message on a command that emits work. The runtime supports a plan of up to 16. Consume abstracts dispatch and acknowledgement. Also check spec/Delivery.tla against decide, cancel and drain in src/delivery.ts and run python3 spec/delivery.py. The model checks one ID and does not establish general correctness for the adapters.

The original must pass. Each deliberately broken copy must violate its named invariant. If the original fails, trace the shortest path and compare each atomic step with the proposed transaction boundary. If a control unexpectedly passes, check reachability and the mutation before trusting the model. Never relax an invariant to get a pass. For an intentional change, update the protocol, model, controls and charts together, rerun, and advance the reviewed commit only after confirming the mapping. When runtime code exists, map each step to concrete functions and replay failures against them.

Also run `python3 spec/concurrent.py` for intake, duplicate receipts and competing writes in the three-worker model. The model separates receipt reads from head reads. It does not cover real IAM or the deployment topology.
