---------------------------- MODULE Decisions ----------------------------
EXTENDS Naturals, Sequences, FiniteSets

Clients == {"A", "B"}
VARIABLES revision, history, current, snapshot
vars == <<revision, history, current, snapshot>>

Init == /\ revision = 1
        /\ history = <<>>
        /\ current = "initial"
        /\ snapshot = [client \in Clients |-> 1]

Accepted == {history[i].request : i \in 1..Len(history)}

ReadCurrent ==
  \E client \in Clients \ Accepted :
    /\ snapshot[client] # revision
    /\ snapshot' = [snapshot EXCEPT ![client] = revision]
    /\ UNCHANGED <<revision, history, current>>

ApplyEvidence ==
  \E client \in Clients \ Accepted :
    /\ revision < 3
    /\ snapshot[client] = revision
    /\ revision' = revision + 1
    /\ history' = Append(history, [request |-> client,
                                   expected |-> snapshot[client], base |-> revision])
    /\ current' = client
    /\ UNCHANGED snapshot

RejectStale ==
  /\ \E client \in Clients \ Accepted : snapshot[client] # revision
  /\ UNCHANGED vars

ReplayRequest == /\ Accepted # {} /\ UNCHANGED vars
RejectRequestConflict == /\ Accepted # {} /\ UNCHANGED vars
Done == /\ Len(history) = 2 /\ UNCHANGED vars

Next == ReadCurrent \/ ApplyEvidence \/ RejectStale \/ ReplayRequest
        \/ RejectRequestConflict \/ Done

TypeOK ==
  /\ revision \in 1..3
  /\ history \in UNION {[1..n -> [request : Clients, expected : 1..2, base : 1..2]] : n \in 0..2}
  /\ current \in Clients \cup {"initial"}
  /\ snapshot \in [Clients -> 1..3]

DecisionWritesAreProtected ==
  /\ revision = 1 + Len(history)
  /\ Cardinality(Accepted) = Len(history)
  /\ \A i \in 1..Len(history) :
       /\ history[i].expected = history[i].base
       /\ history[i].base = i
  /\ current = IF Len(history) = 0 THEN "initial" ELSE history[Len(history)].request
=============================================================================
