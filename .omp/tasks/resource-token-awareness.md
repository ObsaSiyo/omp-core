# Resource token awareness tasks

Source: [specification](../spec/features/resource-token-awareness.md) (T1–T7). Target: `/Users/obsasiyo/Documents/omp-durable-agents`, branch `feature/durable-agents`, package `packages/coding-agent`. Builds on [budget](resource-budget-awareness.md) and [cost](resource-cost-awareness.md) awareness.

**Decision used (safe default):** the owner-approved token envelope ceiling is the hard admission (the workflow gate already enforces it); a session with no token envelope is always `allowed`. Todo links are `none`: `todo_db` refused every call from the worktree session (folder not linked to project omp), so no items could be created.

## Open tasks

- [x] **resource-token-awareness-01 Reported token usage on settle**
  - Spec: T1, T4.
  - Change: settle rows carry the provider-reported `tokens` (`input`, `output`, `reasoning`, `cacheRead`, `cacheWrite`); unreported fields stay absent (unknown); a settle with no report is an unknown operation; each operation counts once; the goal token budget is untouched.
  - Acceptance: Tests: reasoning/cache tokens visible; missing breakdown is unknown, not zero; a duplicate settle is refused and totals do not double; a restart reads the same ledger; two concurrent children share one token envelope.
  - Evidence: (2026-12-11, commit ee4e325556) `src/budget/token-awareness.ts` (`tokenReportOf`, `tokenUsageOf`, `sessionTokenUsage`), `ledger.ts` settle `tokens`, `cost-gate.ts` `MeasuredUsage.report`, `workflow-gate.ts` writes it; `test/budget/token-awareness.test.ts` (reported usage, unknown op, duplicate/resume, shared envelope): 8 pass; check:types clean; oxlint clean.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/rpc-wire`; `bun run check:types`; oxlint.
  - Todo: #118

- [x] **resource-token-awareness-02 Preflight estimate and admission decision**
  - Spec: T2, T3.
  - Change: `estimateRequestTokens` (never exact; images and opaque replay flagged; per-model, cached by content hash) and `decideTokenAdmission`/`sessionTokenDecision` (blocked/allowed with reason; hard only under the approved token envelope, advisory otherwise).
  - Acceptance: Tests: image/opaque not labeled exact; a model switch recalculates; a request over the remaining envelope is blocked, one that fits is allowed; no token envelope allows.
  - Evidence: (2026-12-11, commit ee4e325556) same module and tests as card 01 (`preflight estimate`, `admission decision` suites).
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/rpc-wire`; `bun run check:types`; oxlint.
  - Todo: #119

- [x] **resource-token-awareness-03 API, compatibility, docs**
  - Spec: T5, T6, T7.
  - Change: RPC `get_token_usage` (wire + SDKs regenerated), `docs/budgets.md` Token awareness section, CHANGELOG. No provider request, quota refresh, account identifier or model/account switch.
  - Acceptance: `get_token_usage` returns usage and, with `nextRequestTokens`, the decision; budget, durable and rpc-wire suites stay green; T7 limits are documented.
  - Evidence: (2026-12-11, commit ee4e325556) `get_token_usage` in `rpc-mode.ts`/`wire/commands.ts`/`state.ts`, `gen:rpc` outputs, docs and CHANGELOG; `bun test test/budget test/durable test/rpc-wire`: 239 pass; check:types clean.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/rpc-wire`; `bun run check:types`; oxlint.
  - Todo: #120

