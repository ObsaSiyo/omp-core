# Resource budget awareness tasks

Source: [specification](../spec/features/resource-budget-awareness.md) (B1–B7). Target: the omp v19.4.11 worktree `/Users/obsasiyo/Documents/oh-my-pi-automation-v19.4.11`, branch `feature/budget-awareness`, to be cut from `feature/api-session-automation` (the automation and observation work it builds on).

**Reviewed 2026-12-11.** These cards replace the first draft, which an omp session wrote through `omp automation queue`. Its file paths all exist, but its design broke the spec in four ways:
- It stored the budget as an ordinary setting, which the user can edit and which no owner approves.
- It kept the budget inside goal state, so replacing the goal would reset it.
- It retried a refused scheduled prompt automatically.
- It left out settlement, provider quota and the B6 tests.

**Existing code to reuse rather than duplicate:**
- `CostGateApi` (`src/session/cost-gate.ts`): one gate per session tree. Its `check`, `admit`, `record` and `meter` already cover the root session, its subagents (through the remote gate in `thread/services/runtime-remote.ts`) and side requests. It enforces `session.warnCost`/`session.maxCost`.
- The goal token budget in `goals/runtime.ts`.
- `assertEvalSpawnBudget` in `eval/budget-bridge.ts`.
- The automation journal (`src/automation/observation.ts`) for visibility.

## Open tasks

- [x] **resource-budget-awareness-01 Durable, owner-approved workflow envelope**
  - Evidence (2026-12-11): `src/budget/envelope-store.ts`, `workflow_link` entry + `SessionManager.getWorkflowId/linkWorkflow`; `test/budget/envelope-store.test.ts` + `test/session-manager/workflow-link.test.ts` 7 pass; check:types clean; oxlint rc=0.
  - Spec: B1.
  - Change: add `src/budget/envelope-store.ts`.
    - **Records:** one owner-only (0600) JSON record per workflow under `~/.omp/budgets/<workflowId>.json`, written atomically (tmp file, then rename). Fields: `workflowId`, `owner`, `scope` (session / workflow / child group), `unit` (USD or tokens), `horizon` (start/end), `ceiling`, `revision`, `allowedEffects`, `approvedAt`, `approvedBy` and `status` (active, exhausted or closed).
    - **Binding:** a session joins a workflow through a `workflow_link` entry in its session file. Resume, `/new` with a parent and branching inherit the link. Replacing the goal or starting a new session never creates a fresh envelope.
    - **No settings:** this is not a setting, and nothing in `settings.ts` can raise the ceiling.
  - Acceptance:
    - Unit tests: create/read/revise round-trip.
    - A resumed session gets the same `workflowId`.
    - A goal replacement keeps the envelope.
    - An unset, stale or unreadable record reads as `unknown`, never as unlimited.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #83

- [x] **resource-budget-awareness-02 Owner decisions: create, raise, close**
  - Evidence (2026-12-11, commit 4482f1dac7): `src/budget/decisions.ts`, `/budget` (`budget-command.ts`), endpoint ops in `src/automation/observe-budget.ts`, `ApprovalRegistry.consume/lastApproved`; `test/budget/decisions.test.ts` + `test/automation-observe-budget.test.ts` pass (unapproved raise refused, revision +1, close blocks admission); check:types clean; oxlint rc=0.
  - Spec: B1, B4.
  - Change:
    - **Slash command:** `/budget create|raise|close|show`. Create and raise open the host confirmation dialog, recorded as an `approvalId` through `ApprovalRegistry`, and bump `revision`.
    - **Endpoint ops:** `budget_show` (read) and `budget_raise` (approval required; the endpoint never raises silently).
    - **Approval required:** removing or raising a cap always needs a new approval.
  - Acceptance: tests show a raise without approval refused, revision increasing by one, and `close` blocking new admission.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #84

- [x] **resource-budget-awareness-03 Atomic reservations through the existing gate**
  - Evidence (2026-12-11, commits 5484af61fe, 057469d6d5): `src/budget/workflow-gate.ts` wraps CostGate (per-envelope mutex + revision re-check, headroom 0.05, `requestUpperBound`); stream guard, side requests, remote subagent gate and direct-admit callers use `admitRequest`/`sendThroughGate`; `test/budget/workflow-gate.test.ts` (concurrent last-amount, unpriced refused naming `workflow-envelope`, direct caller refused) + cost-gate/edit-auto-repair tests: 59 pass; check:types clean; oxlint rc=0.
  - Spec: B2.
  - Change:
    - **Composite gate:** wrap `CostGate` in a `CostGateApi` that checks the workflow envelope as well. `check()` becomes `reserve(operationId, upperBound)`, and admission is atomic per envelope: a single in-process mutex plus a revision check on the record for other processes. That way every caller already routed through `admit`/`meter` is covered automatically: subagents through the remote gate, side requests, compaction, scheduled and loop replays.
    - **Upper bound:** model price × the request's max output plus its prompt tokens.
    - **Hard-budget policy:** no reliable bound (unknown price or model) means no admission, and the refusal names the gate.
    - **Headroom:** keep a configurable share of the envelope back for verification and reporting.
  - Acceptance: a test where two concurrent reservations cannot both take the last remaining amount; a test where an unknown price refuses under the hard policy.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #85

- [x] **resource-budget-awareness-04 Settlement ledger**
  - Evidence (2026-12-11, commit bf9ef26466): `src/budget/ledger.ts` append-only 0600 jsonl, balance from file, `reconcileInterrupted`; `test/budget/ledger.test.ts` 4 pass (overrun unclipped, restart keeps reservation, shared ledger across instances); oxlint rc=0; check:types clean.
  - Spec: B3.
  - Change: an append-only `~/.omp/budgets/<workflowId>.ledger.jsonl` (0600).
    - **Entries:** `reserve`, `settle` (measured provider usage or a labeled estimate, keyed by operation ID) and `release` (only once no charge is possible).
    - **Overruns:** recorded as overruns, never clipped.
    - **Interrupted work:** stays reserved until it is reconciled on the next start. This uses the same open/closed pairing the automation journal uses to report work as `interrupted`.
    - **Balance:** computed from the ledger, never from a counter in memory.
  - Acceptance: tests for overrun recorded, an interrupted reservation surviving a restart, and replay or branching reusing the same ledger.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #86

- [x] **resource-budget-awareness-05 Independent gates, strictest wins**
  - Evidence (2026-12-11, commit 000834f67a): `src/budget/admission.ts` `evaluateAdmission` fixed order (provider-quota, session.maxCost, workflow-envelope, goal-budget, turn-cap, max-time); `budget_exhausted` in `automation/host.ts` before approval; due scheduled prompts + interactive/RPC loop replays refused → dropped, "Loop stopped, not completed"; `test/budget/admission.test.ts`, `test/rpc-automation.test.ts`, `test/rpc-loop-condition.test.ts`, loop/cost-gate/goals tests green (212 pass in combined focused run); check:types clean; oxlint rc=0.
  - Spec: B4.
  - Change:
    - **Gate order:** admission evaluates, in a fixed order, provider quota and reset (from `omp usage` data, where cached and fresh), `session.maxCost`, the workflow envelope, the goal token budget, turn and attempt caps, and `--max-time`. The first refusal wins and its reason names the gate.
    - **Automation ops:** `queue_prompt`, `loop_start`, `schedule_add`, `goal_set` and `goal_resume` refuse with a new error code, `budget_exhausted`, before the approval dialog opens.
    - **Scheduled prompts and loop replays:** a due prompt or replay that is refused is dropped through the existing `setPromptDropped` path and reported. It is never retried automatically and never marked completed.
  - Acceptance:
    - Existing cost-gate, goal-budget, scheduled-prompt and loop tests stay green.
    - New tests: an exhausted envelope refuses a due scheduled prompt and a loop replay, with no false completion.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #87

- [x] **resource-budget-awareness-06 Visibility by scope**
  - Evidence (2026-12-11, commit f5710d3f8d): `src/budget/visibility.ts` snapshot from envelope+ledger; `observation.budget`, journal events via `src/budget/events.ts`, RPC `get_budget` (+ `gen:rpc` SDK wire files), `budget` status-line segment, `/budget show`; `test/automation-observe-budget.test.ts` asserts endpoint == RPC == status line and stop labeled `stopped`; check:types clean; oxlint rc=0.
  - Spec: B5.
  - Change:
    - **What is exposed:** ceiling, reserved, measured, estimated, unknown and remaining amounts, plus period and provenance (`provider-measured`, `estimate` or `unknown`).
    - **Where:**
      - `omp automation status` under `observation.budget`;
      - new journal events `budget_reserve`, `budget_settle`, `budget_refused` and `budget_revised`;
      - an RPC command `get_budget` (then run `gen:rpc`);
      - a status-line segment;
      - `/budget show`.
    - **Wording:** a stop for cost reasons is labeled as stopped, not completed. No credentials or account IDs appear.
  - Acceptance: one test checks that the endpoint, RPC and status line all report the same numbers from the ledger.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #88

- [x] **resource-budget-awareness-07 Compatibility and acceptance suite**
  - Evidence (2026-12-11, commit d38c2c25bb): new `test/budget/acceptance-b6.test.ts` (stale envelope refusal, in-flight overrun visible + stopped, accounting survives resume); remaining B6 items mapped to cost-gate, goals, workflow-gate, ledger, envelope-store, admission, decisions, workflow-link, rpc-automation, rpc-loop-condition, automation-observe-budget tests; combined focused run 124 pass/0 fail (13 files); check:types clean; oxlint rc=0; `docs/budgets.md` + CHANGELOG. Live check not run (needs separate cost approval).
  - Spec: B6, B7.
  - Change: tests cover the full B6 list:
    - session warn/cap behavior unchanged;
    - goal token budget unchanged;
    - concurrent parent/child reservations cannot oversubscribe;
    - unknown price or a stale balance blocks hard admission;
    - in-flight overruns stay visible;
    - resume and goal replacement do not reset the envelope;
    - exhausted caps refuse scheduled and loop replays without completing them;
    - raising requires fresh approval.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #89

    Also update `docs/` (a new `docs/budgets.md`) and the CHANGELOG. Pi-durable's per-instance token budget (warning at 80%, sends refused once exceeded) is a design reference only.
  - Acceptance: focused tests, `check:types` and oxlint all green; a live check needs a separate cost approval.

## Update: minimum spend and the per-bot $10 cap (B8, B9)

- [x] **resource-budget-awareness-08 Bot runs charge the bot's envelope (bug), $10 cap and frugal policy for bots**
  - Spec: B8, B9.
  - Depends on: resource-budget-awareness-07
  - Done when: bot child sessions are linked to the bot's envelope; bot-create makes a frugal $10 envelope; the supervisor refuses runs that would cross the cap; bots carry a frugal or standard policy shown on the Durable bot row.
  - Verify: `bun test test/durable test/budget test/ui/dock`; `bun run check:types`; oxlint.
  - Evidence: commit e13ad5e9b6; check:types, oxlint, bun test test/durable test/ui/dock test/budget test/automation (348 pass)
  - Handoff: complete
  - Not in this card (recorded): cheapest-model/lowest-thinking selection per role, per-envelope call/subagent limits, `/budget create --policy`; they need the catalog KDL policy and the envelope schema (follow-up card 09).
  - Todo: #90

- [x] **resource-budget-awareness-09 Prove bot runs settle against the envelope (B10)**
  - Spec: B10.
  - Depends on: resource-budget-awareness-08
  - Done when: a test starts a session with `OMP_BOT_WORKFLOW_ID` and finds it linked (fresh and resumed); a settled call moves the bot's envelope snapshot; the live child must be restarted onto the fixed build (noted for the owner).
  - Verify: `bun test test/durable test/budget`; `bun run check:types`.
  - Evidence: commit 4a3aac85b8 (test) on top of e13ad5e9b6 (fix); check:types, oxlint, test/durable test/budget green
  - Handoff: complete
  - Todo: #91

- [x] **resource-budget-awareness-10 Finish B8: frugal selection wired, display rounding**
  - Spec: B8, B11, B12.
  - Depends on: resource-budget-awareness-09
  - Done when: frugal overlay reaches bot children via `--config` and linked sessions via runtime override (explicit model/roles/standard suppress it); `get_budget` wire carries policy and limits; budget amounts display as cents.
  - Verify: `bun test test/durable test/budget test/automation test/rpc-wire`; `bun run check:types`.
  - Evidence: commits 49992e8c6f, 23718803fd, 3caa344935, 28dd28a281; check:types, oxlint, tests green
  - Handoff: complete
  - Todo: #92
