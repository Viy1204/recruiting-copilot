------------------------------ MODULE Runs ------------------------------
EXTENDS Naturals, Sequences

Steps == 1..2
RunStates == {"running", "waiting", "completed", "failed", "cancelled"}
StepStates == {"pending", "running", "completed", "skipped", "failed"}
TerminalStates == {"completed", "failed", "cancelled"}
VARIABLES status, steps, sealed
vars == <<status, steps, sealed>>

Init == /\ status = "running"
        /\ steps = [i \in Steps |-> "pending"]
        /\ sealed = [ended |-> FALSE, status |-> "running", steps |-> steps]

Live == status \in {"running", "waiting"}
Settled(value) == \A i \in Steps : value[i] \in {"completed", "skipped"}

Seal(nextStatus, nextSteps) ==
  /\ status' = nextStatus
  /\ steps' = nextSteps
  /\ sealed' = IF ~sealed.ended
               THEN [ended |-> TRUE, status |-> nextStatus, steps |-> nextSteps]
               ELSE sealed

StartStep ==
  /\ Live
  /\ \E i \in Steps :
       /\ steps[i] \in {"pending", "running"}
       /\ \A j \in Steps \ {i} : steps[j] # "running"
       /\ steps' = [steps EXCEPT ![i] = "running"]
       /\ status' = "running"
       /\ UNCHANGED sealed

CompleteStep ==
  /\ Live
  /\ \E i \in Steps :
       /\ steps[i] = "running"
       /\ steps' = [steps EXCEPT ![i] = "completed"]
       /\ status' = "running"
       /\ UNCHANGED sealed

SkipStep ==
  /\ Live
  /\ \E i \in Steps :
       /\ steps[i] \in {"pending", "running"}
       /\ steps' = [steps EXCEPT ![i] = "skipped"]
       /\ status' = "running"
       /\ UNCHANGED sealed

Wait == /\ Live
        /\ status' = "waiting"
        /\ UNCHANGED <<steps, sealed>>

CompleteRun == /\ Live
               /\ Settled(steps)
               /\ Seal("completed", steps)

FailStep ==
  /\ Live
  /\ \E i \in Steps :
       /\ steps[i] \in {"pending", "running"}
       /\ Seal("failed", [steps EXCEPT ![i] = "failed"])

FailRun ==
  /\ Live
  /\ LET active == {i \in Steps : steps[i] = "running"}
     IN IF active = {} THEN Seal("failed", steps)
        ELSE \E i \in active : Seal("failed", [steps EXCEPT ![i] = "failed"])

CancelRun == /\ Live /\ Seal("cancelled", steps)
Done == /\ status \in TerminalStates /\ UNCHANGED vars

Next == StartStep \/ CompleteStep \/ SkipStep \/ Wait \/ CompleteRun
        \/ FailStep \/ FailRun \/ CancelRun \/ Done

TypeOK == /\ status \in RunStates
          /\ steps \in [Steps -> StepStates]
          /\ sealed \in [ended : BOOLEAN, status : RunStates, steps : [Steps -> StepStates]]

RunFinalizationIsTrustworthy ==
  /\ (status = "completed" => Settled(steps))
  /\ (sealed.ended => <<status, steps>> = <<sealed.status, sealed.steps>>)
=============================================================================
