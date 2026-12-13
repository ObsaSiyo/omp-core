# Project specification lifecycle in omp (proposed)

**Status:** implemented; ledger commit 119c958 (59 ledger tests pass; migration is dry-run only, no files migrated).
**Owners:** repository spec files are the source of requirements; ledger interprets them; omp host binds the project and authorizes writes. Neither session `todo` nor the model's prose is a substitute.

## Observed baseline and gap

The prepared ledger scans repository-root `spec/**/*.md` and cards under `tasks/**/*.md`; this checkout's recent proposals are under `.omp/spec/features/` with cards under `.omp/tasks/`, so the native ledger does not see them. Its requirement parser expects a bold identifier ending before the description (`- **A1** Description`), while those proposals use `- **A1. Description**`; they cannot pass current requirement discovery even if the root is changed. `close` currently treats every discovered spec requirement as active, lacks draft/retired scope, and collapses duplicate identifiers. Do not call today's proposal set ledger-verified.

## Requirements

- **SM1** Select one explicit canonical spec/card root per project, with a documented resolution rule and approved migration from legacy `spec/`/`tasks/` or `.omp/spec/`/`.omp/tasks/`. Never scan both implicitly or duplicate cards. Missing or ambiguous root fails visibly; protect paths from traversal and symlink escape. Preserve original file links during an approved migration.
- **SM2** Define a machine-readable document lifecycle (`proposed`, `approved`, `implemented`, `retired`) and identity/version for each spec, with owner and approval provenance. Creation defaults to proposed; only explicitly approved active requirements count toward a close gate. Archived revisions stay readable. Changing acceptance or retiring a requirement invalidates affected coverage and requires an explicit decision; no silent deletion to make `CLOSE PASS`.
- **SM3** Parse both the currently documented bold-ID shape and the existing `- **A1. Description**` shape without swallowing description text; retain exact source span and normalized ID. Reject duplicate IDs across active documents, missing IDs, malformed acceptance tables and ambiguous references with actionable diagnostics. Preserve case names as stable identifiers or require an approved mapping before renaming them.
- **SM4** Establish a revision-bound requirement-to-card-to-todo coverage report, including uncovered and multiply covered requirements, blocked dependencies, claimed evidence and independently checked evidence. A proposed spec is visible but not counted as a completed feature. An empty active spec set cannot produce `CLOSE PASS`; an active spec with no valid cards must fail.
- **SM5** Spec/card writes use the project's current revision and host authorization; conflicting edits from another session require reread and reconciliation. Keep human formatting and unrelated content intact. Do not trigger todo transitions, model calls, scheduled work, publication or closure as a side effect of writing or approving a spec.
- **SM6** Migrating the five existing automation/resource proposals and their cards is a separately approved operation: show a source-to-target path and requirement-ID mapping, preserve links and proposal status, and verify native ledger discovery before disabling the old path. Existing `.omp` documents remain untouched until that migration is approved.

## Acceptance

- **SM7** Focused fixtures cover both directory conventions, explicit binding, ambiguous roots, existing bold-ID variants, duplicate/malformed IDs, acceptance tables, proposed/active/retired selection, stale revision, human edits and symlinks. Each case compares discovered requirement IDs and path/line diagnostics, not just a successful tool response.
- **SM8** An approved active requirement closes only with a matching evidenced card, linked proven todo, current ledger checks and independently observed project checks. Proposed-only and empty-active projects never show `CLOSE PASS`; the migration dry run reports all existing proposals and cards without modifying their files.

**Dependency:** [todo authority](project-todo-management.md) and [ledger integrity](project-ledger-integrity.md) establish the bound project and evidence rules. The canonical-root and grammar fixes are prerequisites for claiming these or the five prior proposals are managed by ledger.
