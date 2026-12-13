# Cost-aware omp execution (implemented)

**Status:** implemented (2026-12-11). Branch `feature/cost-awareness` in the omp worktree; tasks in [resource-cost-awareness](../../tasks/resource-cost-awareness.md).

## Boundary

Cost is a priced estimate or measured provider charge associated with an operation, not tokens, quota, or a guaranteed invoice ceiling. Installed omp already has catalog-priced session spend, `--warn-cost`, `--max-cost`, `--max-time` and RPC `cost_cap` behavior. The gap is a durable scoped ledger with honest historical gaps, auxiliary attribution and admission under an approved workflow envelope—not another reactive session cap. [Token usage](resource-token-awareness.md) supplies units; [budget policy](resource-budget-awareness.md) decides admission; [context policy](resource-context-awareness.md) may add maintenance cost.

- **C1. Price identity.** Record provider/model, price-source revision, currency, input/output/cache/reasoning pricing where applicable, and timestamp. Unknown or unpriced services remain unknown; never silently price them at zero. Separate catalog-derived estimates from actual provider invoice/usage reports.
- **C2. Operation ledger.** Extend existing accounting with stable operation/parent identities across session resume and child processes; attribute model requests, subagents, side requests (including compaction, advisor and background work), retries and scheduled/loop turns. Include or explicitly exclude each channel and historical gaps; never double-count child spend in parent totals or claim that old session files contain missing auxiliary charges.
- **C3. Preflight/stop.** Compare an estimate and concurrent reservations against the separately approved workflow budget before admission; leave installed warn/cap behavior intact. A warning is not a stop; the reactive session cap cannot preempt in-flight work or guarantee an invoice. Report a refused due prompt or replay according to its actual lifecycle (pending, dropped or failed), never successful completion or a silent retry.
- **C4. Reconcile.** Record measured cost when available, estimate when not, and unknown when neither is defensible; preserve overspend and partial in-flight outcomes. A changed price catalog cannot rewrite historic charged values. External commands, unmetered providers and charges outside omp remain explicit exclusions unless integrated and independently observed.
- **C5. Presentation.** Expose per-operation and aggregate totals, period, provenance, exclusions, current warnings/stops and uncertainty without secrets. Never show a false precise remaining dollar balance when earlier session/subagent charges are absent.

## Acceptance

- **C6. Tests:** side requests and children are counted once; missing price cannot pass as free; cached input follows model-specific prices; two concurrent requests can overshoot a reactive cap but no new third request is admitted; resume retains known entries and flags historical gaps; an in-flight late settlement updates the total without turning a stopped task into a pass.
- **C7. Integration:** compatibility tests cover existing TUI, print and RPC `cost_cap` behavior. No new provider invoice access is implied; a durable budget ledger is only an optional host-owned accounting implementation, not proof of a billing cap.

## Evidence

Commits on `feature/cost-awareness` (package `packages/coding-agent`):

- C1 Price identity — `a6ffba8936`: `src/budget/price-identity.ts` (`priceIdentity`, `priceTokens`); settle rows carry `price` and provenance `provider-measured`/`catalog-estimate`/`unknown` (`ledger.ts`, `workflow-gate.ts`, remote settle in `runtime-remote.ts`). Tests: `test/budget/price-identity.test.ts`.
- C2 Operation ledger — `72c21dd442`, `9b43221ad6`, `efd1a6c9f8`: `src/budget/operation.ts` (channels, `operationTotals`, `historicalGap`, `costLedgerDir`); `sessionId`/`parentOperationId`/`channel` on ledger rows; unlinked sessions record to `<config root>/costs/<rootSessionId>.ledger.jsonl`; compaction metered as `side:compaction`, `retry`/`scheduled`/`loop` channels, subagent parent operations. Tests: `test/budget/operation-ledger.test.ts`.
- C3 Preflight/stop — `47e320c5c9`, `fd712bd96c`: `WorkflowGate.preflightEstimate`/`envelopePreflight` (`workflow-gate.ts`, `admission.ts`); `CostGate` unchanged; `DroppedPrompt.lifecycle` (`agent-session.ts`, `skill-command.ts`, scheduled prompts `dropped:failed`). Tests: `workflow-gate.test.ts` (two overshoot, third refused), `cost-gate.test.ts`, `admission.test.ts`, `scheduled-prompts.test.ts`.
- C4 Reconcile — `00c3095538`: partial stream settles (`cost-gate.ts` `measuredUsage`, `partial` rows), late settle after stop counted with status `stopped`, `COST_EXCLUSIONS` on every snapshot (`visibility.ts`). Tests: `test/budget/reconcile.test.ts`, `price-identity.test.ts` (catalog change does not rewrite).
- C5 Presentation — `db416a5b82`: `BudgetSnapshot` per-channel/per-operation totals, provenance counts, gap, warnings; `remaining`/`ceiling` null when uncertain; `/budget show`, RPC `get_budget`, status line (`visibility.ts`, `budget-command.ts`, `rpc-mode.ts`, `status-line.ts`). Tests: `test/budget/presentation.test.ts`.
- C6 Tests — `ca1a6dad88`: `test/budget/acceptance-c6.test.ts` maps each item to the tests above and adds an end-to-end unpriced-charge test; `test/budget` 55 pass.
- C7 Integration — `ca1a6dad88`: compatibility suites `cost-gate.test.ts` (TUI session, `--max-cost`, print mode), `hooks-session.test.ts`, `hooks-request.test.ts`, `rpc-prompt-result.test.ts` (RPC `cost_cap`), `task/subagent-cost-cap.test.ts`, `ui/status/status-line.test.ts`: 107 pass. `docs/budgets.md` "Cost accounting" states it is not a billing cap and reads no provider invoices; CHANGELOG notes the nullable `get_budget` `ceiling`.
