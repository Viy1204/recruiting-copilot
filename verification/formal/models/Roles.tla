------------------------------- MODULE Roles -------------------------------
EXTENDS Naturals, FiniteSets

Writers == {1, 2}
Kinds == {"alias", "status"}
InitialValues == [alias |-> "officialA", status |-> "active"]
Proposal(kind, writer) == IF kind = "alias"
                         THEN IF writer = 1 THEN "officialB" ELSE "unmapped"
                         ELSE IF writer = 1 THEN "paused" ELSE "closed"
VARIABLES kind, pc, owner, revisions, values, committed, outcome
vars == <<kind, pc, owner, revisions, values, committed, outcome>>

Init ==
  /\ kind \in Kinds
  /\ pc = [writer \in Writers |-> "waiting"]
  /\ owner = 0
  /\ revisions = [file \in Kinds |-> 0]
  /\ values = InitialValues
  /\ committed = {}
  /\ outcome = [writer \in Writers |-> "pending"]

Acquire(writer) ==
  /\ pc[writer] = "waiting" /\ owner = 0
  /\ owner' = writer
  /\ pc' = [pc EXCEPT ![writer] = "check"]
  /\ UNCHANGED <<kind, revisions, values, committed, outcome>>

FirstVersionCheck(writer) ==
  /\ owner = writer /\ pc[writer] = "check"
  /\ pc' = [pc EXCEPT ![writer] = IF revisions[kind] = 0 THEN "recheck" ELSE "release"]
  /\ outcome' = IF revisions[kind] = 0 THEN outcome
                ELSE [outcome EXCEPT ![writer] = "conflict"]
  /\ UNCHANGED <<kind, owner, revisions, values, committed>>

FinalVersionCheck(writer) ==
  /\ owner = writer /\ pc[writer] = "recheck"
  /\ pc' = [pc EXCEPT ![writer] = IF revisions[kind] = 0 THEN "rename" ELSE "release"]
  /\ outcome' = IF revisions[kind] = 0 THEN outcome
                ELSE [outcome EXCEPT ![writer] = "conflict"]
  /\ UNCHANGED <<kind, owner, revisions, values, committed>>

RenameConfiguration(writer) ==
  /\ owner = writer /\ pc[writer] = "rename"
  /\ revisions' = [revisions EXCEPT ![kind] = @ + 1]
  /\ values' = [values EXCEPT ![kind] = Proposal(kind, writer)]
  /\ committed' = committed \cup {writer}
  /\ outcome' = [outcome EXCEPT ![writer] = "saved"]
  /\ pc' = [pc EXCEPT ![writer] = "release"]
  /\ UNCHANGED <<kind, owner>>

Release(writer) ==
  /\ owner = writer /\ pc[writer] = "release"
  /\ owner' = 0
  /\ pc' = [pc EXCEPT ![writer] = "done"]
  /\ UNCHANGED <<kind, revisions, values, committed, outcome>>

SeeBusyLock(writer) ==
  /\ pc[writer] = "waiting" /\ owner # 0
  /\ pc' = [pc EXCEPT ![writer] = "done"]
  /\ outcome' = [outcome EXCEPT ![writer] = "locked"]
  /\ UNCHANGED <<kind, owner, revisions, values, committed>>

AcquireFirst == Acquire(1)
AcquireSecond == Acquire(2)
CheckFirstRequest == FirstVersionCheck(1)
CheckSecondRequest == FirstVersionCheck(2)
RecheckFirstRequest == FinalVersionCheck(1)
RecheckSecondRequest == FinalVersionCheck(2)
RenameFirstConfiguration == RenameConfiguration(1)
RenameSecondConfiguration == RenameConfiguration(2)
ReleaseFirst == Release(1)
ReleaseSecond == Release(2)
FirstSeesBusyLock == SeeBusyLock(1)
SecondSeesBusyLock == SeeBusyLock(2)
Done == (\A writer \in Writers : pc[writer] = "done") /\ UNCHANGED vars

Next == AcquireFirst \/ AcquireSecond \/ CheckFirstRequest \/ CheckSecondRequest
        \/ RecheckFirstRequest \/ RecheckSecondRequest
        \/ RenameFirstConfiguration \/ RenameSecondConfiguration
        \/ ReleaseFirst \/ ReleaseSecond \/ FirstSeesBusyLock \/ SecondSeesBusyLock \/ Done
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ kind \in Kinds
  /\ pc \in [Writers -> {"waiting", "check", "recheck", "rename", "release", "done"}]
  /\ owner \in {0, 1, 2}
  /\ revisions \in [Kinds -> 0..2]
  /\ values \in [alias : {"officialA", "officialB", "unmapped"},
                  status : {"active", "offShelf", "closed", "paused", "review"}]
  /\ committed \subseteq Writers
  /\ outcome \in [Writers -> {"pending", "saved", "conflict", "locked"}]

NoNewValueOverwrite ==
  /\ Cardinality(committed) <= 1
  /\ revisions[kind] = Cardinality(committed)
  /\ values[kind] = IF committed = {} THEN InitialValues[kind]
                    ELSE Proposal(kind, IF 1 \in committed THEN 1 ELSE 2)
  /\ \A file \in Kinds \ {kind} :
       (revisions[file] = 0 /\ values[file] = InitialValues[file])
=============================================================================
