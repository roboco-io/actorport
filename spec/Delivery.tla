--------------------------- MODULE Delivery ---------------------------
EXTENDS Naturals
VARIABLES decision, pending, due, effects, receipt, attempts
vars == <<decision,pending,due,effects,receipt,attempts>>
Init == /\ decision = "none" /\ pending = TRUE /\ due = FALSE
        /\ effects = 0 /\ receipt = FALSE /\ attempts = 0
Expire == /\ ~due /\ due' = TRUE
          /\ UNCHANGED <<decision,pending,effects,receipt,attempts>>
Cancel == /\ pending /\ decision = "none" /\ decision' = "cancel"
          /\ UNCHANGED <<pending,due,effects,receipt,attempts>>
Claim == /\ pending /\ due /\ decision = "none" /\ decision' = "deliver"
         /\ UNCHANGED <<pending,due,effects,receipt,attempts>>
Apply == /\ pending /\ decision = "deliver" /\ attempts < 2
         /\ effects' = IF receipt THEN effects ELSE effects + 1
         /\ receipt' = TRUE /\ attempts' = attempts + 1
         /\ UNCHANGED <<decision,pending,due>>
Dismiss == /\ pending /\ (decision = "cancel" \/ receipt)
           /\ pending' = FALSE
           /\ UNCHANGED <<decision,due,effects,receipt,attempts>>
Done == /\ ~pending /\ UNCHANGED vars
Next == Expire \/ Cancel \/ Claim \/ Apply \/ Dismiss \/ Done
OnlyOnce == effects <= 1
NoEarlyDelivery == effects > 0 => due
CancelWins == decision = "cancel" => effects = 0
DurableUntilDone == pending \/ receipt \/ decision = "cancel"
======================================================================
