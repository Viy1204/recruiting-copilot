------------------------------ MODULE Events ------------------------------
EXTENDS Naturals

ArchiveStates == {"missing", "unlinked", "other_run", "linked", "invalid", "unavailable"}
Phases == {"ready", "observed", "checked", "staged", "completed"}
VARIABLES phase, archive, observed
vars == <<phase, archive, observed>>

Init == /\ phase = "ready"
        /\ archive = "missing"
        /\ observed = "not_read"

ArchiveChanges == /\ archive' \in ArchiveStates
                  /\ UNCHANGED <<phase, observed>>

ReadArchive == /\ phase = "ready"
               /\ observed' = archive
               /\ phase' = "observed"
               /\ UNCHANGED archive

RejectMissingEvent == /\ phase = "observed"
                      /\ observed # "linked"
                      /\ phase' = "ready"
                      /\ observed' = "not_read"
                      /\ UNCHANGED archive

ApproveArchive == /\ phase = "observed"
                  /\ observed = "linked"
                  /\ phase' = "checked"
                  /\ UNCHANGED <<archive, observed>>

StageCompletion == /\ phase = "checked"
                   /\ phase' = "staged"
                   /\ UNCHANGED <<archive, observed>>

PublishCompletion == /\ phase = "staged"
                     /\ phase' = "completed"
                     /\ UNCHANGED <<archive, observed>>

Done == /\ phase = "completed" /\ UNCHANGED vars
Next == ArchiveChanges \/ ReadArchive \/ RejectMissingEvent \/ ApproveArchive
        \/ StageCompletion \/ PublishCompletion \/ Done

TypeOK == /\ phase \in Phases
          /\ archive \in ArchiveStates
          /\ observed \in ArchiveStates \cup {"not_read"}

CalendarCompletionHasObservedEvent == phase = "completed" => observed = "linked"
=============================================================================
