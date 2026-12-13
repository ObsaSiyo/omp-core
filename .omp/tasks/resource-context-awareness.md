# Resource context awareness tasks

Source: [specification](../spec/features/resource-context-awareness.md) (X1–X7). Target: `/Users/obsasiyo/Documents/omp-durable-agents`, branch `feature/durable-agents`, package `packages/coding-agent`. Adds no compactor: the plan only chooses among the installed `compaction.methodOrder` methods and runs nothing.

**Decision used (safe default):** estimated or image/opaque occupancy over 80% of the window reports `fits: null`, not a fit; `handoff` needs tools, `remote` needs a replay-compatible model; only `shake` and `snapcompact` are marked as not sending transcript data. Todo links are `none` (see the token tasks).

## Open tasks

- [x] **resource-context-awareness-01 Projected fit and uncertainty**
  - Spec: X1, X4.
  - Change: `projectNextTurn` (measured/estimated/unknown occupancy, headroom, images and opaque replay uncertainty) and `continuityAfterSwitch` (native, summary-only, unreadable).
  - Acceptance: Tests: a short context proceeds without maintenance; image/opaque state is uncertain; unknown occupancy invents no fit; an opaque native payload is explicitly unreadable by an incompatible target.
  - Evidence: (2026-12-11, commit be93435cde) `src/session/context-awareness.ts`; `test/session/context-awareness.test.ts`: 8 pass.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/session/context-awareness.test.ts test/rpc-wire`; `bun run check:types`; oxlint.
  - Todo: #115

- [x] **resource-context-awareness-02 Safe action choice, authorization and disclosure**
  - Spec: X2, X3.
  - Change: `planMaintenance`/`decideContext`: first usable method of the installed order not yet tried, with disclosure (transcript sent, journal change, detail dropped, recoverable) and `requiresApproval`; none when it fits; a recoverable `stop` (never a reset) when nothing is left.
  - Acceptance: Tests: order and disclosure; handoff without tools and remote without replay compatibility are never chosen; exhausted methods stop recoverably; a due scheduled turn re-decides from current facts.
  - Evidence: (2026-12-11, commit be93435cde) same module and tests (`planMaintenance` suite).
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/session/context-awareness.test.ts test/rpc-wire`; `bun run check:types`; oxlint.
  - Todo: #116

- [x] **resource-context-awareness-03 API, compatibility, docs**
  - Spec: X5, X6, X7.
  - Change: RPC `get_context_status` (fit, plan, last maintenance; wire + SDKs regenerated), `docs/compaction.md` section, CHANGELOG. Existing `compaction.*`, `snapcompact.*`, `branchSummary.*`, `contextPromotion.enabled` untouched.
  - Acceptance: Read-only status; types, rpc-wire and budget suites green; summaries never claimed to restore bytes and pruned history is only recoverable with a spill/archive reference.
  - Evidence: (2026-12-11, commit be93435cde) `get_context_status` in `rpc-mode.ts`/`wire`; docs/CHANGELOG; `bun test test/budget test/rpc-wire`: 68 pass; check:types clean.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/session/context-awareness.test.ts test/rpc-wire`; `bun run check:types`; oxlint.
  - Todo: #117

