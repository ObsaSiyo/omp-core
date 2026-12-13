# Extension runtime hooks tasks

Source: [specification](../spec/features/extension-runtime-hooks.md). Branch `feature/api-session-automation` in `/Users/obsasiyo/Documents/oh-my-pi-automation-v19.4.11`.

- [x] **extension-runtime-hooks-01 Contract and first wiring**
  - Spec: H1–H3.
  - Evidence: commit `4b1ce3c`.
    - `hook-events.ts` defines 11 hook groups, with `pi.on` overloads and the runner emitters `emitRequestAdmission`/`emitAutomationRequest`.
    - Emitters live in `runtime-hooks.ts`, `agent-session.ts`, `sdk.ts`, `interactive-mode.ts` and `extension-ui-controller.ts`.
    - Request bodies of worker-thread subagents are forwarded while observed.
    - Live probe run: every group fired except `irc_message` and a blocking `request_admission` (both unit-tested).
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #78
- [x] **extension-runtime-hooks-02 Pairing and late handlers**
  - Spec: H5, plus `cost_warning` coverage for subagents (H4).
  - Change:
    - `job_start` for jobs that finish between observations, and for jobs present at attach.
    - `todos_changed.previous` tracked without handlers.
    - `cost_warning` delivered to subagent sessions that share the root gate.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #79
- [x] **extension-runtime-hooks-03 Request scope and frame safety**
  - Spec: H2, H4, H6.
  - Change:
    - `provider_frame` redacted, and detached as soon as no handler remains.
    - `request_admission`/`provider_frame` cover subagent loops and side requests, with `purpose`.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #80
- [x] **extension-runtime-hooks-04 RPC parity and forwarding**
  - Spec: H4, H7.
  - Change:
    - A runner observer API.
    - RPC `set_hook_events` → `hook_event` frames.
    - RPC emits `loop_iteration` and `dialog_*`.
    - `automation_request` documented as interactive-only.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #81
- [x] **extension-runtime-hooks-05 Verification**
  - Spec: H8, H9.
  - Change: related suites; a live probe run covering `irc_message` and a blocking `request_admission`.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #82

### Evidence for 02–05

- **02 Pairing and late handlers:**
  - Jobs running at attach are announced, so their `job_end` pairs.
  - Each session reports only the jobs it owns. The live run had seen duplicate `job_*` from a subagent sharing the parent's job manager; after the fix each job fired once.
  - Subagent sessions report only their direct children; the root reports the whole tree.
  - `todos_changed.previous` is tracked without handlers.
  - `cost_warning` reaches subagent sessions, in-process and on workers (`watchWarning` over the thread protocol).
- **03 Request scope:**
  - **Shared helpers:** `src/session/request-hooks.ts`.
  - **Purposes covered by admission and frames:**
    - `main`, including subagent loops;
    - `side`, `title` (fork and direct, main and subagent spawn labels), `recap`, `btw`, `omfg`;
    - `advisor`, `advisor_summary`, `compaction`, `smolscan`;
    - `edit_repair`, `magic_edit`, `eval`, `skill_description`;
    - `image_question`, `vision_fallback`;
    - `judgment`: admission everywhere, frames for chat judges; native judges send a single JSON request with no stream.
  - **Not covered:** session-less CLI commands (`omp find`, `omp stats`, git TUI staging), which load no extension runner.
  - **Frame safety:** frames are redacted and detach at the first frame after the last handler goes.
- **04 RPC:**
  - `ExtensionRunner.addObserver`.
  - `set_hook_events` sends events as `hook_event` frames (client `setHookEvents`/`onHookEvent`).
  - RPC emits `loop_iteration` and `dialog_*`.
  - `automation_request` is documented as interactive-only.
- **05 Verification:**
  - `check:types` and oxlint clean.
  - Targeted suites: 3037 tests across 129 files, plus 469 across 43 judgment/auto/advisor/edit files. 0 fail.
  - Live (Haiku, probe extension):
    - `irc_message` fired with `from: CarefulDingo`, text `hello-from-child`.
    - A blocking `request_admission` on `title` refused the main and subagent title requests ("title-generator: fork failed … Request refused by probe") and emitted `cost_cap_refused` with `gate: "probe"`.
    - `request_admission` ran inside the subagent loop.
    - `job_start`/`job_end` fired once each.

### Evidence: remaining gaps closed

- **Native judges:** emit one redacted `provider_frame` (purpose `judgment`, `event: null`) per response.
- **Session-less commands** (`omp find`, `omp stats`, git TUI staging): build an `ExtensionRunner` only when an extension handles `request_admission`/`provider_frame`; refusal tested.
- **RPC:**
  - `set_automation` runs the shared automation host (`src/automation/host.ts`).
  - `automation_request` gates confirmations, falling back to a client `confirm`.
  - `loop_start` accepts `while`/`until` conditions (shared `evaluateSessionLoopCondition`).
  - The `goal` op `replace` and automation `goal_set` replace the active goal after confirmation.
- **Checks:** `check:types` and oxlint clean; 3658 tests across 186 related files, 0 fail.
