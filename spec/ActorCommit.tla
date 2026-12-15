-------------------------- MODULE ActorCommit --------------------------
EXTENDS Naturals
VARIABLES phase, count, audit, task, delivered
vars == <<phase, count, audit, task, delivered>>

Init == /\ phase = "ready" /\ count = 0 /\ audit = 0
        /\ task = FALSE /\ delivered = FALSE

\* A durable command ID has one conditional write. Both attempts use it.
Commit == /\ phase \in {"ready", "retry"}
          /\ count = 0
          /\ count' = count + 1
          /\ audit' = audit + 1
          /\ task' = TRUE
          /\ phase' = "committed"
          /\ UNCHANGED delivered

Crash == /\ phase = "committed"
         /\ phase' = "retry"
         /\ UNCHANGED <<count, audit, task, delivered>>

Acknowledge == /\ phase \in {"committed", "retry"}
               /\ phase' = "done"
               /\ UNCHANGED <<count, audit, task, delivered>>

Consume == /\ task
           /\ task' = FALSE /\ delivered' = TRUE
           /\ UNCHANGED <<phase, count, audit>>

Done == /\ phase = "done" /\ delivered /\ UNCHANGED vars
Next == Commit \/ Crash \/ Acknowledge \/ Consume \/ Done

AtMostOnce == count <= 1
AuditMatches == count = audit
WorkRecorded == count = 0 \/ task \/ delivered
=============================================================================
