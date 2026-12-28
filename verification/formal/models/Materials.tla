----------------------------- MODULE Materials -----------------------------
EXTENDS Naturals, FiniteSets

Writers == {"set", "import"}
VARIABLES pc, owner, revision, captured, files, archived, committed, outcome
vars == <<pc, owner, revision, captured, files, archived, committed, outcome>>

Init ==
  /\ pc = [writer \in Writers |-> "waiting"]
  /\ owner = "none"
  /\ revision = 0
  /\ captured = [writer \in Writers |-> 0]
  /\ files = "old"
  /\ archived = FALSE
  /\ committed = {}
  /\ outcome = [writer \in Writers |-> "pending"]

Acquire(writer) ==
  /\ pc[writer] = "waiting" /\ owner = "none"
  /\ owner' = writer
  /\ pc' = [pc EXCEPT ![writer] = "check"]
  /\ UNCHANGED <<revision, captured, files, archived, committed, outcome>>

CheckRevision(writer) ==
  /\ owner = writer /\ pc[writer] = "check"
  /\ captured' = [captured EXCEPT ![writer] = revision]
  /\ pc' = [pc EXCEPT ![writer] = IF revision = 0 THEN "prepare" ELSE "release"]
  /\ outcome' = IF revision = 0 THEN outcome
                ELSE [outcome EXCEPT ![writer] = "conflict"]
  /\ UNCHANGED <<owner, revision, files, archived, committed>>

PublishImportedOriginal ==
  /\ owner = "import" /\ pc["import"] = "prepare"
  /\ archived' = TRUE
  /\ pc' = [pc EXCEPT !["import"] = "archived"]
  /\ UNCHANGED <<owner, revision, captured, files, committed, outcome>>

InterruptImport ==
  /\ owner = "import" /\ pc["import"] = "archived"
  /\ pc' = [pc EXCEPT !["import"] = "release"]
  /\ outcome' = [outcome EXCEPT !["import"] = "interrupted"]
  /\ UNCHANGED <<owner, revision, captured, files, archived, committed>>

RecheckMapping(writer) ==
  /\ owner = writer
  /\ pc[writer] = IF writer = "set" THEN "prepare" ELSE "archived"
  /\ pc' = [pc EXCEPT ![writer] = IF revision = captured[writer]
                                THEN "rename" ELSE "release"]
  /\ outcome' = IF revision = captured[writer] THEN outcome
                ELSE [outcome EXCEPT ![writer] = "conflict"]
  /\ UNCHANGED <<owner, revision, captured, files, archived, committed>>

RenameMapping(writer) ==
  /\ owner = writer /\ pc[writer] = "rename"
  /\ revision' = revision + 1
  /\ files' = IF writer = "set" THEN "selected" ELSE "imported"
  /\ committed' = committed \cup {writer}
  /\ outcome' = [outcome EXCEPT ![writer] = "saved"]
  /\ pc' = [pc EXCEPT ![writer] = "release"]
  /\ UNCHANGED <<owner, captured, archived>>

Release(writer) ==
  /\ owner = writer /\ pc[writer] = "release"
  /\ owner' = "none"
  /\ pc' = [pc EXCEPT ![writer] = "done"]
  /\ UNCHANGED <<revision, captured, files, archived, committed, outcome>>

SeeBusyLock(writer) ==
  /\ pc[writer] = "waiting" /\ owner # "none"
  /\ pc' = [pc EXCEPT ![writer] = "done"]
  /\ outcome' = [outcome EXCEPT ![writer] = "locked"]
  /\ UNCHANGED <<owner, revision, captured, files, archived, committed>>

AcquireSet == Acquire("set")
AcquireImport == Acquire("import")
CheckSetRevision == CheckRevision("set")
CheckImportRevision == CheckRevision("import")
RecheckSetMapping == RecheckMapping("set")
RecheckImportMapping == RecheckMapping("import")
RenameSetMapping == RenameMapping("set")
RenameImportMapping == RenameMapping("import")
ReleaseSet == Release("set")
ReleaseImport == Release("import")
SetSeesBusyLock == SeeBusyLock("set")
ImportSeesBusyLock == SeeBusyLock("import")
Done == (\A writer \in Writers : pc[writer] = "done") /\ UNCHANGED vars

Next == AcquireSet \/ AcquireImport \/ CheckSetRevision \/ CheckImportRevision
        \/ PublishImportedOriginal \/ InterruptImport
        \/ RecheckSetMapping \/ RecheckImportMapping
        \/ RenameSetMapping \/ RenameImportMapping
        \/ ReleaseSet \/ ReleaseImport \/ SetSeesBusyLock \/ ImportSeesBusyLock \/ Done
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ pc \in [Writers -> {"waiting", "check", "prepare", "archived", "rename", "release", "done"}]
  /\ owner \in Writers \cup {"none"}
  /\ revision \in 0..2
  /\ captured \in [Writers -> 0..2]
  /\ files \in {"old", "selected", "imported"}
  /\ archived \in BOOLEAN
  /\ committed \subseteq Writers
  /\ outcome \in [Writers -> {"pending", "saved", "conflict", "locked", "interrupted"}]

NoStaleMappingOverwrite ==
  /\ Cardinality(committed) <= 1
  /\ revision = Cardinality(committed)
  /\ files = IF committed = {} THEN "old"
              ELSE IF "set" \in committed THEN "selected" ELSE "imported"
  /\ (files = "imported" => archived)
=============================================================================
