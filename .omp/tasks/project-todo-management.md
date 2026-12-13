# Project todo management tasks

Source: [specification](../spec/features/project-todo-management.md) (TM1–TM8). Code: `~/.local/share/omp-project-work/todo-matrix/todo-authority.ts`, commit 3efbfe6.
Session `todo` is never synchronized; no migration (TM6) is performed here, so the native store and any Pi/workspace planner stay separate authorities.

## Open tasks

- [x] **todo-management-01 Project binding and bounded reads**
  - Spec: TM1, TM5 (unlinked or mismatched project is unsupported, no fresh DB; reads bounded and in scope).
  - Depends on: none
  - Done when: bindProject names backend/project/root/db/export; boundedList/boundedHistory cap output and hide other projects.
  - Verify: `node --no-warnings --test todo-matrix/tests/todo-authority.test.ts`
  - Evidence: commit 3efbfe6; binding and bounded-read tests pass.
  - Handoff: complete
  - Todo: #104
- [x] **todo-management-02 Scoped authorization**
  - Spec: TM2, TM3, TM7 (stage never launches work; out-of-scope ids, global stage, missing requestId denied).
  - Depends on: todo-management-01
  - Done when: authorize denies cross-project mutation and global stage without global authorization.
  - Verify: `node --no-warnings --test todo-matrix/tests/todo-authority.test.ts`
  - Evidence: commit 3efbfe6; authorize() test passes.
  - Handoff: complete
  - Todo: #105
- [x] **todo-management-03 Request-id readback**
  - Spec: TM4, TM7 (same id replays to one item; uncertain outcome read back, never re-issued under a new id).
  - Depends on: todo-management-01
  - Done when: readback reports applied/absent by request id; replay creates one item.
  - Verify: `node --no-warnings --test todo-matrix/tests/todo-authority.test.ts`
  - Evidence: commit 3efbfe6; replay and readback test passes.
  - Handoff: complete
  - Todo: #106
- [x] **todo-management-04 Host registration and UI/headless parity**
  - Spec: TM2 (host tool registration), TM6, TM8 (host-side parity tests).
  - Depends on: todo-management-02
  - Evidence: extbot commits cabdbda and c4f3684; todo-sqlite.ts (the single global todo_db) calls guardCall: project bound from ctx.cwd, reads/writes scoped, writes and global stage authorized via ctx.ui.confirm (host routes to automation approvals when headless); unlinked folder unsupported, no fallback DB. 56 node tests + smoke pass.
  - Done when: the extension's todo_db is project-scoped over todo-authority.ts and UI/headless share the same dialog-based authorization.
  - Verify: `node --no-warnings --test todo-matrix/tests/todo-authority.test.ts` (fake ctx, two-project temp DB)
  - Owner: extbot (moved from omp core; no host duplicate tool)
  - Todo: #107
