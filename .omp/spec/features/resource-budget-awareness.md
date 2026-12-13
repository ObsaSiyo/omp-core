# Budget-aware omp execution (proposed)

**Status:** implemented. Evidence: omp-durable-agents commits cd93af9..d38c2c2, e13ad5e, ec0ff99, 28dd28a; all cards done. Target the installed runtime and its actual API host; the local source checkout (package v19.1.0) is older than the installed v19.4.11. No settings, limits, or provider accounts change by writing this spec.

## Boundary

A budget is an owner-approved allocation for a named scope and period, not provider quota, a token estimate, a model recommendation, or permission to execute. Installed omp already has `session.warnCost`, `session.maxCost`, `--max-cost`, `--max-time` and a goal token budget; these are scoped/reactive controls, not a durable cross-session or descendant-wide billing ceiling. Extend only the missing scoped admission and reconciliation contract. Use [token accounting](resource-token-awareness.md) and [cost accounting](resource-cost-awareness.md) for measurement; [context policy](resource-context-awareness.md) determines model-window fit.

- **B1. Scoped authority.** Record owner, scope (session/workflow/child group), currency or token units, horizon, approved ceiling, revision and allowed effects. Define a durable workflow envelope that survives resume and cannot be reset by replacing a goal or starting a new session. Unset, stale and unknown remaining balances are unknown, not unlimited; raising or removing a cap requires a new owner decision.
- **B2. Admission.** Add an atomic host-owned reservation before each chargeable operation (including descendants, side requests, compaction and scheduled/loop replay) against the workflow envelope, rather than reimplementing the existing session cap. Concurrent admissions cannot each claim the same remaining amount. The reservation is an estimate: the prompt cost plus an output allowance (the request's max output, capped at a documented default; an explicit lower max output is used as is). Overruns are settled in full, so one request can carry spend past the ceiling, and later admissions see the reduced balance. When the price or max output is unknown, stop admission under a hard-budget policy and request a budget decision. Never label an estimate a hard provider ceiling. Preserve headroom for required verification and reporting.
- **B3. Settlement.** Match each reservation to a stable operation ID and measured usage or a clearly labeled estimate; release only when no charge remains possible. Record overruns, never clip them. Interrupted/in-flight work remains charged or reserved until reconciled. Resuming, branching or replaying must reuse the applicable ledger and not reset its limit through a new session.
- **B4. Independent gates.** Provider quota/reset, session cost cap, workflow budget, turn/attempt cap, wall-time limit and approval of side effects all apply; the strictest applicable gate wins. A loop/schedule/queue admission requires the exact prompt, bounds and future effects to be approved. A stop blocks new admission but cannot retract in-flight charges, independent jobs or external effects.
- **B5. Visibility.** Expose approved ceiling, reserved, measured, estimated, unknown and remaining amounts by scope with provenance and period. Never expose credentials or private account IDs. Warn and stop reasons name the gate; a cost-cap stop is not a completed task.

## Acceptance

- **B6. Tests:** existing session warning/cap and goal token-budget behavior stays compatible; concurrent parent/child reservations cannot oversubscribe the new envelope; unknown price or stale balance blocks hard-budget admission; in-flight overrun remains visible; resume and goal replacement do not reset workflow accounting; exhausted caps refuse a scheduled due turn and loop replay without falsely completing them; raising a cap requires fresh approval.
- **B7. Integration:** reconcile installed source and host ownership before implementation. Link budget admission to [API-controlled automation](api-session-automation.md) without creating a second scheduler or new provider-account authority. Pi-durable's `createBudget` is a design reference only: its ledger is not an omp plugin or hard provider billing cap.

## Update: minimum-spend default (owner, 2026-12-11)

- **B8. Minimum-spend policy, on by default.** A budget means "spend the minimum needed"; its ceiling is a backstop, not a target. Every workflow envelope and every bot gets the `frugal` policy unless the owner picks `standard`.
  - **Models:** the cheapest capable model and the lowest supported thinking level for the main session and every role (task, plan, slow, advisor, smol and so on). An explicit model or role setting from the owner still wins.
  - **Directive:** a frugal-spending instruction is added to the session and its subagents: zero-cost checks first, minimal context, no exploration beyond the task, stop when done, report the spend.
  - **Limits:** optional per-envelope caps on live model calls per run and on subagent count. Subagents are disabled when the remaining balance is below a small threshold.
  - **Visibility:** the policy and the spend so far appear in `/budget show`, RPC `get_budget`, the status line and the Durable bot row (e.g. `frugal · $0.31 of $5`).
  - **Opt-out:** `--policy standard` on `/budget create` and `omp automation bot-create`/`bot-set`.
- **B11. Frugal selection is wired.** A bot under a frugal policy with no explicit `model` or owner `modelRoles` starts its child with `--config` of the cheapest-model overlay (prefer the owner's current provider); a session linked to a frugal envelope with no explicit model applies the same overlay as a runtime override. An explicit model, explicit roles or a standard policy always win.
- **B12. Budget amounts are rounded for display.** The bots column, `budget-show` and `/budget show` print `$2.48 / $10.00` (cents), tokens as whole numbers.
- **B9. Per-bot hard cap ($10 default).** No bot may ever cost more than $10 in total unless the owner explicitly raises it.
  - A bot without its own envelope gets a frugal envelope of $10 at creation. A requested `--budget` above $10 is refused without an explicit `--allow-over-cap`.
  - The cap covers the bot's whole lifetime: every run and every subagent.
  - The cap is a backstop: frugal policy (B8) keeps actual spend at the minimum the task needs, and the bot is never instructed or allowed to "use up" its remaining balance.
  - When the cap would be crossed, the gate refuses up front and the bot stops cleanly (`budget_stop`).
  - Existing bots without an envelope are migrated onto $10 envelopes.
- **B10. A bot's runs settle against its envelope.** A bot's supervisor-run child session is linked to the bot's `workflowId` when it starts (the supervisor passes `OMP_BOT_WORKFLOW_ID`; a fresh or resumed session gets a `workflow_link` entry), so its cost gate reserves and settles through the envelope ledger. The bot's envelope snapshot (`omp automation bots`, `budget_show`) therefore shows the spend, `budget_stop` can trigger, and each run's journaled usage agrees with what the envelope settled. Found live: test-driven-bot spent $0.60 yet showed `budget: 5/5 usd`.
