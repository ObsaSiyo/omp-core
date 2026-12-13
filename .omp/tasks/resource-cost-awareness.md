# Resource cost awareness tasks

Source: [specification](../spec/features/resource-cost-awareness.md) (C1–C7). Target: the worktree `/Users/obsasiyo/Documents/omp-cost-awareness`, branch `feature/cost-awareness`. It builds on the implemented [budget awareness](resource-budget-awareness.md) work.

**Existing code to reuse rather than duplicate:**
- `CostGate`/`CostGateApi` (`src/session/cost-gate.ts`): reactive `session.warnCost`/`session.maxCost`, `--max-cost`, RPC `cost_cap`. Its behavior must stay unchanged.
- `WorkflowGate` (`src/budget/workflow-gate.ts`): atomic reservations, `requestReservation`.
- `BudgetLedger` (`src/budget/ledger.ts`): append-only `reserve`/`settle`/`release` entries.
- `budgetSnapshot` (`src/budget/visibility.ts`): one snapshot for `/budget show`, the endpoint, RPC `get_budget` and the status line.
- `evaluateAdmission` (`src/budget/admission.ts`): fixed gate order; the `setPromptDropped` path for refused prompts.

**Decision used (safe default):** a catalog entry whose prices are all zero or missing counts as **unknown**, not free. Catalog-priced usage is labeled `catalog-estimate`. `provider-measured` is used only when the provider itself reports a charge.

## Open tasks

- [x] **resource-cost-awareness-01 Price identity on every charge**
  - Spec: C1, C4.
  - Change: add `src/budget/price-identity.ts`.
    - **`priceIdentity(model)`:** returns provider, model id, price-source revision (catalog version or hash), currency `USD`, input/output/cache-read/cache-write rates and a timestamp. A model with missing or all-zero prices returns `{ known: false }`.
    - **Settle entries:** carry `price` (the identity, or `unknown`) and a `provenance` of `provider-measured`, `catalog-estimate` or `unknown`. Old `estimate` and `provider-measured` rows still parse, and old rows are never re-priced.
    - **Cached input:** cost uses that model's own cache-read and cache-write rates.
  - Acceptance:
    - Unit tests: an unpriced model settles as `unknown` and is never counted as $0.
    - Cached input is priced at the model's cache rates, so two models give different amounts.
    - Changing the catalog price does not alter an already-written settle amount.
  - Evidence (2026-12-11, commit a6ffba8936): `src/budget/price-identity.ts` (`priceIdentity`, `priceTokens`); settle entries carry `price` + `catalog-estimate`/`unknown` provenance in `ledger.ts`/`workflow-gate.ts`, identity passed over the remote settle RPC (`runtime-remote.ts`, `runtime.ts`); `test/budget/price-identity.test.ts` (unpriced settles unknown not $0, per-model cache rates differ, catalog change leaves written amount, legacy rows parse) + budget/observe/status-line/durable surface tests: 47 pass; check:types clean; oxlint rc=0.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #93

- [x] **resource-cost-awareness-02 Operation ledger with attribution**
  - Spec: C2.
  - Change:
    - **Operation identities:** ledger `reserve`/`settle` entries gain `sessionId`, an optional `parentOperationId` and a `channel`: `main`, `subagent`, `side:compaction`, `side:advisor`, `side:background`, `retry`, `scheduled` or `loop`.
    - **Stable IDs:** operation IDs survive session resume and are passed to child processes through the existing remote gate.
    - **Tagging:** callers of `admitRequest`/`sendThroughGate` tag their channel.
    - **Unlinked sessions:** a session with no workflow link records into a per-root-session cost ledger, `<config root>/costs/<rootSessionId>.ledger.jsonl` (0600), using the same `BudgetLedger` format. This is not a second implementation.
    - **No double counting:** a parent's aggregate total sums each operation once, and a child's spend appears once, under the child's operation.
    - **Historical gaps:** on resume, assistant messages in the session file that have no ledger row are reported as a historical gap (with a count), never back-filled as charges.
  - Acceptance:
    - Tests: a subagent and a compaction side request are each counted exactly once in the root total.
    - A resumed session keeps its known entries and flags the gap for the pre-ledger messages.
  - Evidence (2026-12-11, commit 72c21dd442 + 9b43221ad6): `src/budget/operation.ts` (channels, `withOperationChannel`/`inOperationChannel` scope, `resolveOperationTag`, `costLedgerDir`, `operationTotals`, `historicalGap`); reserve/settle rows carry `sessionId`/`parentOperationId`/`channel` (`ledger.ts`, legacy rows parse as untagged); `WorkflowGate` records unlinked roots in `<config root>/costs/<rootSessionId>.ledger.jsonl` via `BudgetLedger` (`rootSessionId`/`costDir` options, `LedgerRef`, `admissionTarget`, `flush`, `historicalGap`); remote gate forwards the worker-minted operation id + tag (`runtime-remote.ts`, `runtime.ts`); channel tags at `guardStreamFn` (main/subagent, `sdk.ts`), advisor, compaction (`session-maintenance.ts`), and every `sendThroughGate`/`admitDirectRequest` caller (side:background); resume emits `budget_historical_gap` (`agent-session.ts`). `test/budget/operation-ledger.test.ts` 4 pass (subagent + compaction each once in root total, 0600 cost ledger, resume keeps entries + gap count, legacy rows); test/budget + test/thread 161 pass; cost-gate/skill-description/auto-repair/judgment 68 pass; check:types clean; oxlint rc=0.
  - Evidence (2026-12-11, commit efd1a6c9f8, follow-ups): auto and remote compaction metered as one `side:compaction` operation via `CostGateApi.recordOperation` (never admitted, so never refused; `session-maintenance.ts`, `WorkflowGate.recordOperation/recordPriced`, remote `recordOperation` RPC); `retry` channel on automatic/manual retry continuations (`#scheduleAgentContinue`), `scheduled`/`loop` set by `refuseAutomatedTurn(text, label, channel)` and claimed by the prompt that sends it (scheduled-prompt runner, interactive and RPC /loop replay; `AgentSession.operationChannel`); subagents record the spawning turn's operation as `parentOperationId` (`guardStreamFn` `onAdmitted` → `ToolSession.currentOperationId` → executor → `CreateAgentSessionOptions.parentOperationId`); cost-ledger settles emit `budget_settle` with `sessionId`; test preload `test/preload/isolate-config-root.ts` (bunfig) points `PI_CONFIG_DIR` at a temp config root, `~/.omp/costs` stays absent after the focused session tests. `test/budget/operation-ledger.test.ts` 8 pass; budget/thread/cost-gate/skill-description/auto-repair/judgment/collab-isolation 261 pass + 1 timeout in `thread/agents-bridge` under load (11/11 pass alone); check:types clean; oxlint rc=0.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #94

- [x] **resource-cost-awareness-03 Preflight estimate and lifecycle of refusals**
  - Spec: C3.
  - Change:
    - **`preflightEstimate(model, context, options)`:** wraps `requestReservation` and adds the open reservations of concurrent operations. Admission compares it with the approved workflow envelope.
    - **Reactive cap unchanged:** `CostGate` warn/cap behavior stays exactly as it is.
    - **Lifecycle reporting:** every refused queued prompt, due scheduled prompt or replay is reported with its real lifecycle (`pending`, `dropped` or `failed`). It is never reported as completed and never retried silently.
  - Acceptance:
    - Test: two concurrent requests may overshoot the reactive `session.maxCost` cap, but a third new request is refused.
    - Test: a refused queued prompt reports `dropped` or `pending`, not completed.
  - Evidence (2026-12-11, commit 47e320c5c9 + fd712bd96c): `WorkflowGate.preflightEstimate` + exported `envelopePreflight` (request estimate + open concurrent reservations + settled vs envelope less headroom), the single test used by `reserve` and `evaluateAdmission` (`workflow-gate.ts`, `admission.ts`); `CostGate` untouched; `DroppedPrompt.lifecycle` (`dropped`|`failed`, type `PromptLifecycle` incl. `pending`) on every hand-back (`agent-session.ts`, `skill-command.ts`); scheduler reports a throwing send as `dropped:failed`, never delivered or retried (`scheduled-prompts.ts`, docs/extensions.md). Tests: two concurrent requests overshoot `session.maxCost`, third refused (`workflow-gate.test.ts`); cap-refused prompt reports `dropped` (`cost-gate.test.ts`); refused/failed due prompts (`scheduled-prompts.test.ts`, `admission.test.ts`); 168 pass across budget/scheduler/cost-gate/queue/btw/loop/rpc/hooks tests; check:types clean; oxlint rc=0.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #95

- [x] **resource-cost-awareness-04 Reconcile late and partial settlements**
  - Spec: C4.
  - Change:
    - **Settlement values:** settle with the measured cost when available, an estimate otherwise, and `unknown` when neither can be defended.
    - **Late settlements:** a settlement that arrives after the task was stopped updates the totals, overrun included, but the task status stays `stopped`.
    - **Partial streams:** an aborted or partial stream settles with whatever usage was reported, labeled as partial.
    - **Exclusions:** a fixed list (external commands, unmetered providers, charges outside omp) is attached to every report.
  - Acceptance: tests for a late settlement after a stop (total updated, status `stopped`), a partial in-flight settlement, and exclusions being present.
  - Evidence (2026-12-11, commit 00c3095538): settle values unchanged (measured/`catalog-estimate`/`unknown`, card 01); `measuredUsage` labels an `aborted`/`error` stream's reported usage `partial` (`cost-gate.ts`), written as `partial: true` on the settle row (`workflow-gate.ts`, `ledger.ts` `partialOps`); late settle after the envelope stops is appended and counted, overrun included, status stays `stopped`; `COST_EXCLUSIONS` (`external-commands`, `unmetered-providers`, `charges-outside-omp`) on every `BudgetSnapshot` plus `partial`/`overrun` fields and `/budget show` text (`visibility.ts`), RPC wire regenerated (`state.ts`, `gen:rpc`). Tests: `test/budget/reconcile.test.ts` (late settle after stop, partial aborted stream, completed stream not partial, exclusions) + budget/durable surfaces/status-line/observe-budget/cost-gate: 60 pass; check:types clean; oxlint rc=0.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #96

- [x] **resource-cost-awareness-05 Cost presentation**
  - Spec: C5.
  - Change:
    - **Snapshot fields:** `BudgetSnapshot` gains per-operation and per-channel totals, period, provenance counts, exclusions, historical gaps, current warnings/stops and uncertainty (the unknown count).
    - **Remaining amount:** `remaining` is `null` (shown as unknown) whenever there are gaps or unknown charges. A precise balance is never shown when earlier charges are missing.
    - **Surfaces:** `/budget show`, RPC `get_budget` (run `gen:rpc` if the wire changes) and the status line. No secrets or account IDs appear.
  - Acceptance: one test where a snapshot with a historical gap shows no precise remaining amount on all three surfaces, and the per-channel totals sum to the aggregate.
  - Evidence (2026-12-11, commit db416a5b82): `BudgetSnapshot` gains `source` (`workflow`|`session`), `spent`, `byChannel`, `operations` (per-operation amount/state/channel/parent), `provenanceCounts`, `historicalGap`, `warnings` (`historical_gap`/`unknown_charges`/`partial_charges`/`overrun`); `remaining` (and `ceiling` for session ledgers) is `null` with a gap, unknown charges or no ceiling (`visibility.ts`); `sessionBudgetSnapshot` serves `/budget show` (`budget-command.ts`), RPC `get_budget` (`rpc-mode.ts`) and the status line (`status-line.ts`, segment `budget $x?/$c` or `cost $x?` for unlinked), linked workflow first, else the root-session cost ledger once it has rows; durable surfaces print `unknown`; RPC wire regenerated (`state.ts`, `gen:rpc`). No owner/approver/account ids. Tests: `test/budget/presentation.test.ts` (gap → no precise remaining on RPC data, `/budget show`, status segment; channels and operations sum to aggregate; complete ledger shows remaining; unlinked session ledger; empty → null) 4 pass; budget/status-line/durable/observe-budget suites 64 pass; check:types clean; oxlint rc=0.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #97

- [x] **resource-cost-awareness-06 Acceptance, compatibility, docs**
  - Spec: C6, C7.
  - Change:
    - **Acceptance tests:** `test/budget/acceptance-c6.test.ts` maps every C6 item, either to new tests or to existing ones.
    - **Compatibility tests:** existing TUI, print and RPC `cost_cap` behavior.
    - **Docs and changelog:** update `docs/budgets.md` and the CHANGELOG.
    - **Spec status:** set the spec to implemented, with evidence.
  - Acceptance: focused tests, `check:types` and oxlint all green. No provider invoice access is implied.
  - Evidence (2026-12-11, commit ca1a6dad88): `test/budget/acceptance-c6.test.ts` maps each C6 item to its test (children/side requests once: `operation-ledger.test.ts`; unpriced never free: `price-identity.test.ts` + new end-to-end test that an unknown charge stays out of `spent` and leaves `remaining` null, segment `cost $0.50?`; per-model cache rates: `price-identity.test.ts`; two concurrent overshoot, third refused: `workflow-gate.test.ts`; resume keeps entries + flags gap: `operation-ledger.test.ts`, `presentation.test.ts`; late settle stays stopped: `reconcile.test.ts`); test/budget 55 pass. C7 compatibility: `cost-gate.test.ts` (CostGate, `--warn-cost`/`--max-cost`, running interactive session, print mode exit code), `hooks-session.test.ts`/`hooks-request.test.ts` (`cost_warning`/`cost_cap_refused`), `rpc-prompt-result.test.ts` (RPC `cost_cap`), `task/subagent-cost-cap.test.ts`, `ui/status/status-line.test.ts` (TUI): 107 pass. `docs/budgets.md` Cost accounting section (not a billing cap, no provider invoice access); CHANGELOG Added/Changed + Breaking (`get_budget` `ceiling` nullable). Fixed a stale `ApprovalRegistry()` call in `presentation.test.ts` that failed check:types. check:types clean; oxlint rc=0.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #98
