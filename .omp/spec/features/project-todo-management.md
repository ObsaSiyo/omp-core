# Project todo authority in omp (proposed)

**Status:** implemented (todo-matrix commits 3efbfe6, cabdbda, c4f3684; todo_db in todo-sqlite.ts binds project from ctx.cwd and authorizes writes via ctx.ui.confirm; 56 tests and smoke pass; pnpm check not runnable, node_modules missing).
**Owners:** todo-matrix owns project task state; omp host owns authenticated project binding and permission decisions. Session `todo` remains ephemeral execution bookkeeping.

## Observed baseline and gap

The prepared todo-matrix extension already offers `todo_db`, SQLite transactions, phases, placement caps, history, request-ID replay protection, a read-only Markdown export and an omp `/matrix` panel. The external project adapter under `omp-harness-manager/extensions` already binds the native schema and can restrict operations to one project; importing it does not register a tool in a live host. The current API session does not thereby acquire persistent `todo_db` or access to a user's interactive session. GetReportly's `.agents/extensions/todo` is a separate Pi/workspace planning authority, not an alias for `todo_db`. Do not mirror tasks into pi-durable's optional project board or silently import GetReportly tasks.

## Requirements

- **TM1** Choose one explicit project-task authority per repository. Resolve project slug, canonical root, database and export paths at host startup; show which backend and project are active. Missing extension, unlinked folder and mismatched project return unsupported, not a fresh database or cross-project fallback. Session `todo` is never synchronized automatically.
- **TM2** Expose native `todo_db` and its current schema through an authorized project-scoped omp host tool, not a second store. Preserve native phase transitions, caps, duplicate handling, event history, `requestId` idempotency and read-only export. Restrict cross-project reads/writes and global `stage` demotions in a scoped session; ask for separate global authorization before any operation that can move another project's items.
- **TM3** Distinguish capture, plan, stage, execution and proof. A `ready` item or successful `stage` does not launch a model, queue a prompt, approve external effects, or satisfy a card's acceptance. Completion requires actual observed evidence; an extension's evidence string is a record, not an independently verified test.
- **TM4** For writes, require a stable request ID and current host authorization; use native SQLite transactions and the shared cooperative closure lock when the project-close adapter is enabled. An interrupted worker has an uncertain outcome until readback/history by request ID; never generate a new ID and retry blindly. Direct DB/filesystem writers outside that lock remain outside its guarantees.
- **TM5** Offer bounded project/status/phase reads, item detail and event history without flooding model context or leaking unrelated projects. A UI may show `/matrix` from the native extension; print/RPC/API callers get explicit scope and status, not an assumption that the interactive panel exists.
- **TM6** Migration from an existing Pi/workspace planner or another board is an explicit, separately approved mapping of IDs, owners, dependencies, evidence and source revisions. Until migration is verified, show both authorities as separate and never claim unified completion.

## Acceptance

- **TM7** Focused host tests use a temporary database and two bound projects: same-ID write replay creates one item; an out-of-scope ID, global stage/demotion, missing binding and stale/foreign owner cannot mutate state; valid changes retain phase/cap rules and history. A worker timeout is reported uncertain and reconciled by readback, not replayed under a new ID.
- **TM8** UI and headless tests show the same project records where each host is actually supported; session `todo` and GetReportly's Pi planner remain unchanged. No real-project migration, database import or model call is an acceptance-test side effect.

**Dependency:** establish the project binding before enabling [ledger evidence](project-ledger-integrity.md) and [spec lifecycle](project-spec-management.md). The latter two are proposals too; no install or rollout is implied.
