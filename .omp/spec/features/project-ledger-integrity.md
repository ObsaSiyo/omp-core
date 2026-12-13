# Project ledger integrity in omp (proposed)

**Status:** implemented; ledger commit cdf6fcf in omp-project-work (54 ledger tests pass, no tsc/oxlint available offline). Todo-authority and spec-lifecycle dependencies are separate specs.
**Owners:** ledger owns repository cards/spec consistency; todo-matrix is the sole writer of `todos.sqlite`; omp host owns trusted check execution and any closure effect.

## Observed baseline and gap

Prepared `ledger_db` already supplies `cards`, `ready`, `check`, `close`, idempotent `mark` and read-only `reconcile` suggestions. It reads native todo rows read-only, scans repository-root `tasks/` and `spec/`, and declares `CLOSE PASS` when each parsed requirement has a done card with `Evidence:` and a linked proven todo with evidence. This proves record consistency, not that the cited checks ran. `mark` currently writes a whole Markdown file without a revision precondition; `ready` treats unknown dependency IDs as blocked but does not explain them. The optional `project_close` adapter already locks cooperating writes, checks an input revision, executes host-approved checks and journals an effect; it is not automatically registered or a guarantee against direct external writers.

## Requirements

- **LI1** Bind `ledger_db` reads and writes to the same canonical root, project and todo database as `todo_db`. Resolve paths without traversal or symlink escape; a missing database, phase column, card folder or configured spec root is an explicit diagnostic, never a project success. Reuse native schemas and parsers instead of a second ledger.
- **LI2** Diagnose duplicate card IDs, missing/duplicate `Todo:` links, broken or cyclic card dependencies, mismatched card/item phases and duplicate requirement IDs with file/line references. Do not classify a legacy no-link skip as `CHECK PASS`; `ready` must explain why a card is blocked rather than implying work is available.
- **LI3** Make card `mark` compare-and-swap on a content revision or equivalent precondition. Lock cooperating writes across native todo/ledger changes and project closure; on conflicting direct file edits or cancellation return a conflict/uncertain result and require inspection. Preserve unrelated text and human edits; never write another item's phase through ledger.
- **LI4** Treat `Evidence:` and linked proven item evidence as claims until independent checks are observed. A project close requires both current `CHECK PASS` and `CLOSE PASS`, plus the host's nonempty fixed allowlist of real checks and authorization at the same revision. Never execute free-form `Verify:` text, turn `reconcile` suggestions into writes, or derive closure permission from a model-written checkbox.
- **LI5** Surface provenance: card ID, requirement ID, item ID, source path and revision, observed check receipt and missing evidence per failure. A stale or changed input invalidates readiness/closure; an interrupted closure with an intent but no receipt remains uncertain and cannot be retried with a fresh operation ID without explicit reconciliation.

## Acceptance

- **LI6** Focused temporary-project tests cover duplicate IDs and links, missing/cyclic dependencies, legacy skip, missing database, phase mismatch, stale revision, direct writer conflict, symlink escape and unchanged Markdown on denied writes. A valid native `mark` changes only its selected card.
- **LI7** Project-close tests verify that claimed evidence without host-run checks fails, check failure or changed inputs reject closure, and an existing completed operation ID returns its prior receipt. A crash after intent is reported uncertain; no duplicate effect occurs through the cooperative host path. No external effects or real database are used in tests.

**Dependency:** [todo authority](project-todo-management.md) provides project binding; [spec lifecycle](project-spec-management.md) defines which documents and requirements are active. Do not report a fully closed project until both are integrated.
