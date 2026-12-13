# API-controlled session automation tasks

Source: [specification](../spec/features/api-session-automation.md). Control cards 01–06 are done and pushed: branch `feature/api-session-automation` on `ObsaSiyo/oh-my-pi` (`b6e834e`, `2b690de`, `c2391253` for `/automation`). The installed binary is a build from this branch. Observation cards 07–15 are done (spec A10–A18).

- [x] **api-session-automation-01 Reconcile runtime and source**
  - Spec: A1.
  - Evidence: Worked from the matching v19.4.11 source. Owners: `InteractiveMode` owns the loop and `AgentSession.scheduledPrompts` owns the scheduler; RPC has `follow_up`/`goal`. Attachment is the opt-in owner-only IPC endpoint (`automation.localEndpoint`, `src/automation/local-endpoint.ts`). Live: `omp automation status` returned the host pid and sessionId; after `/new`, a request naming the old id returned `stale_session`.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #49

- [x] **api-session-automation-02 Reuse native queue and goal controls**
  - Spec: A2, A5, A6, A7.
  - Evidence: `queue_prompt` uses the session's own admission (`followUp` while streaming, else `prompt`) and reports `queued`/`started`. `status` reports the native `/goal` read-only; goals are set at the host or via RPC `goal`. RPC `follow_up`/`remove_queued_message`/`goal` are unchanged. No second queue or goal store. Live: approved `queue` → `admission: started`, reply observed. Tests: stale session and denial refused with no effect.
  - Added: `queue_remove` (via `removeQueuedMessage`, `not_found` on no match) and `goal_set`/`goal_pause`/`goal_resume`/`goal_clear` through the existing `/goal` handling; `goal_set` and `goal_resume` need approval. Tests cover queue removal and goal routing.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #50

- [x] **api-session-automation-03 Add bounded loop control**
  - Spec: A3, A5, A7, A8.
  - Evidence: `loop_start` requires exactly one positive `iterations` or `durationMs` and drives `#enableLoopMode`/`setLoopPrompt`/`armLoopAutoSubmit`. `loop_stop` drives `disableLoopMode`. `loop_active` refuses a second loop. Live: 1-iteration loop ran one turn, then "Loop limit reached. Loop mode disabled."
  - Added: an optional `--while`/`--until` condition on the local `loop_start`, shown in the approval dialog. RPC `loop_start`/`loop_stop`/`loop_status` (bounded, with replay after `agent_end`; `abort` clears the loop) and a `test/rpc-loop.test.ts` bound-parsing test.
  - Live (RPC loop): the first run showed only one turn, because the replay was dispatched without a prompt ticket and came back `cancelled`. After the fix, `loop_start` with 2 iterations ran exactly 2 turns, emitted 2 `prompt_result` frames, and `loop_status` then reported `active: false`.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #51

- [x] **api-session-automation-04 Add persisted scheduler control**
  - Spec: A4, A5, A7, A8.
  - Evidence: Local `schedule_add`/`schedule_cancel` (list via `status`) and RPC `schedule_list`/`schedule_add`/`schedule_cancel` use `resolveScheduleWhen` and the native `PromptScheduler`. RPC mode now starts the scheduler and stops it on shutdown. Schema and Python/Rust/Go SDKs regenerated; `test/rpc-wire/generated.test.ts` passes. Live (local): add → id 1, cancel → ok, repeat cancel → `not_found`. Live (RPC): add/list/cancel ok, repeat cancel and `when: "garbage"` refused.
  - Live (RPC delivery): a prompt scheduled for 1m was delivered as its own turn while the RPC process ran, and `schedule_list` was empty afterwards.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #52

- [x] **api-session-automation-05 Bind host tools and approvals to the live session**
  - Spec: A5, A6, A7.
  - Evidence: 0600 metadata and bearer token in a 0700 dir, constant-time token compare. Every change names the sessionId. `queue_prompt`, `loop_start` and `schedule_add` need confirmation at the host (2-minute timeout, one at a time → `busy`). No relay; no host means the CLI errors instead of opening a session. Tests cover a wrong token, stale session, denial and dead-host pruning. Live: denial → `denied`; `/exit` removed the endpoint files.
  - Scope: the approval covers prompt and bound; there is no per-request cost ceiling beyond loop bounds and the host's existing limits.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #53

- [x] **api-session-automation-06 Prove real-session lifecycle and document controls**
  - Spec: A7, A8, A9.
  - Evidence: Authorized live runs on Haiku 4.5 (two inert turns, about $0.04 each) covered queue, loop, schedule, stale, denial, session switch, exit cleanup and RPC schedule parity. Docs: `docs/automation.md`, a `docs/cli-reference.md` row, and a CHANGELOG entry under Unreleased.
  - Checks after the last edit: endpoint, rpc-loop, scheduled-prompts, interactive-mode-loop, RPC and rpc-wire tests: 493 run, 0 fail. oxlint is clean. `check:types` is clean after fixing the release's own `session-move-notice.ts` error (spread into `TemplateContext`).
  - Live (interactive):
    - `loop-start --until true` stopped before any turn.
    - Of two queued prompts, the second was removed with `queue-remove`, a repeat removal returned `not_found`, and the removed prompt never ran.
    - The goal commands went set → active, pause → paused, resume → active, clear → no goal.
    - Fixed a false `goal-resume` success when the goal completed while the confirmation was open (`2b690de`).
  - Delivered:
    - Commits `b6e834e` and `2b690de`, pushed to `ObsaSiyo/oh-my-pi` branch `feature/api-session-automation`.
    - Built binary installed into `/opt/homebrew/Cellar/omp/19.4.11/bin/omp`; the brew original is backed up at `~/.local/share/omp-backup/omp-19.4.11-brew`.
    - `/automation [status|on|off]` slash command added in `c2391253`, built and installed.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #54

## Open: observation, tracing and logging (A10–A18)

Rule for every card: read from omp's existing source and reuse the RPC wire types and handler code. Results must match what the TUI shows: the Subagents panel and task rows, the "waiting on N jobs" line, the todo HUD, `proc://`, `agent://` and `history://`. Keep no second store.

- [x] **api-session-automation-07 Shared observation core**
  - Spec: A10, A12.
  - Change: one module, used by both the endpoint and RPC.
    - A bounded ring plus a per-session, owner-only, size-capped and rotated journal with a monotonic `sequence`, a `floor` and a heartbeat.
    - Run records (`runId`, `requestId`, status, `uncertain`, error, times, usage and cost delta from `SessionStats`).
    - A correlation-ID set on every event.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #55

    The feeds are session events, `AgentRegistry`/`AgentProgress`, `AsyncJobManager`, the todo state, IRC, loop/schedule/goal, retry/fallback events and approvals. On restart, entries still open are re-emitted as `interrupted` with `uncertain: true`.
  - Acceptance: tests for order, expiry, restart marking and run usage deltas.
- [x] **api-session-automation-08 `events` long-poll and `status` snapshot**
  - Spec: A10, A11.
  - Change:
    - The op `events {after, limit, waitMs}`, returning `cursor_expired` below the floor and `session_switched` on a switch.
    - `status` adds turn and retry state, the active tool, the queue, the last message, the context breakdown, `SessionStats`, pending approvals, recent notices and `sequence`, each bounded field with `truncated` and its full length.
    - CLI: `omp automation events [--after] [--wait] [--follow]`.
  - Acceptance: tests for long-poll wake-up and timeout and for snapshot bounds.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #56
- [x] **api-session-automation-09 Idempotent control and run correlation**
  - Spec: A12.
  - Change: an optional `requestId` on every control op, de-duplicated within a bounded window. `queue_prompt` returns its `runId` or queue entry. Run end carries the outcome.
  - Acceptance: a repeated `requestId` acts once; a host can wait for one run's end by ID.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #57
- [x] **api-session-automation-10 Subagent tree matching the TUI panel**
  - Spec: A13.
  - Change:
    - The op `subagents` returns the full tree, nested and finished included, from the same `AgentProgress`/registry objects the panel renders: tool count, requests, context %, cost/AIU, current tool, recent output, retry state, `agent://` and `history://` addresses.
    - The op `subagent_messages` pages finished transcripts as well as running ones, using the `history://` reader.
    - Progress and lifecycle feed the journal.
    - RPC `get_subagents` and `get_subagent_messages` gain the same coverage (finished, nested, cost).
    - CLI: `subagents` and `subagent-log`.
  - Acceptance: a parity test against the panel's progress object; a nested child lists under its parent; a finished transcript is readable.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #58
- [x] **api-session-automation-11 Jobs, todos and IRC**
  - Spec: A14.
  - Change:
    - The op `jobs` returns the `AsyncJobManager` rows, matching `proc://` and the "waiting on N jobs" line.
    - The op `todos` returns the native phases, matching the HUD. Todo, reminder and auto-clear events are added, along with IRC events.
    - RPC gains `get_todos` and `get_jobs`.
    - CLI: `jobs` and `todos`.
  - Acceptance: parity tests against `proc://` and the HUD state.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #59
- [x] **api-session-automation-12 Approvals by ID and reduce-only cancels**
  - Spec: A15.
  - Change:
    - Endpoint approvals and pending extension or tool questions get an `approvalId` record and lifecycle events.
    - Ops without approval: `abort`, `cancel_subagent` (owned descendant; tombstone), `job_cancel`.
    - CLI: `abort`, `cancel-subagent --id`, `job-cancel --id`.
  - Acceptance: tests for an approval listed while open, its final state, a non-owned subagent refused, and the tombstone written.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #60
- [x] **api-session-automation-13 Trace and logs**
  - Spec: A16, A17.
  - Change:
    - The op `trace` returns `RequestTrace` summaries for the session and its subagents.
    - `trace_capture start|stop` (with approval) does opt-in, capped body capture with a stop reason.
    - The op `logs {level, since, limit}` returns the session-correlated log tail.
    - Define log rotation and caps.
    - Payloads go through the existing redaction.
  - Acceptance: tests for caps, stop reason and the redaction of a planted credential.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #61
- [x] **api-session-automation-14 Docs and protocol parity**
  - Spec: A7, A10–A17.
  - Change: `docs/automation.md` (ops, event types, cursor rules, polling recipe, caps), RPC docs, regenerated wire files and a CHANGELOG entry.
  - Acceptance: generated parity passes; the docs match the handlers.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #62
- [x] **api-session-automation-15 Live observation proof**
  - Spec: A18.
  - Change: one authorized Haiku run in which a queued prompt spawns nested subagents and a background job, followed to completion only through `status`, `events --follow`, `subagents`, `subagent-log`, `jobs` and `todos`, and compared against the TUI panel.
  - Done: authorized live Haiku run (see evidence below).
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #63

### Evidence for 07–14 (commit `8fe5c14`, pushed; installed build)

- **Core:**
  - `src/automation/observation.ts`: journal, long-poll, expiry, rotated owner-only per-session file, `interrupted`/`uncertain` after a switch, close or restart.
  - `redact.ts`.
  - `RequestDedupe` and observe-op routing in `local-endpoint.ts`.
  - `queue_prompt` returns `afterSequence`/`runId`.
- **Modules** under `src/automation/`:
  - `observe-runs.ts`: runs, tools, queue, retry, notice, compaction and the status snapshot.
  - `observe-subagents.ts`: registry plus the Subagents panel observers, via a new `AgentSession.subagentObservers` getter; nested and finished subagents; paged transcripts.
  - `observe-jobs-todos.ts`: the job manager, the todo state and IRC; RPC `get_todos`/`get_jobs`.
  - `observe-control.ts`: `ApprovalRegistry`, `abort`, `cancel_subagent`.
  - `observe-trace-logs.ts`: `RequestMonitor` summaries, header-only capture, log tail correlated by pid and session.
- **CLI:** `events --follow`, `subagents`, `subagent-log`, `jobs`, `todos`, `approvals`, `abort`, `cancel-subagent`, `job-cancel`, `trace`, `trace-capture`, `logs`, `--request-id`.
- **Docs:** `docs/automation.md` "Observe" section and a CHANGELOG entry.
- **Checks after the last edit:**
  - `check:types` clean, oxlint clean.
  - 518 tests run across 47 files (automation-*, rpc*, rpc-wire, scheduled-prompts, loops): 512 pass, 0 fail.
  - Live smoke on a real session, no model calls: `status`, `subagents`, `jobs`, `todos`, `approvals`, `trace`, `logs` and `events --wait` all answered.
- **Known limits (recorded, not hidden):**
  - `trace` covers the main session's live and most recent request only; subagents have their own monitors.
  - No request/response bodies: omp has no hook for them.
  - `approvals` lists endpoint confirmations, not extension or tool dialogs.
  - `abort` does not run the RPC-only goal-stop and builtin-command cleanup.
  - `waitingOn` uses the session's running-job snapshot (the same value as the "N background jobs still running" line).

### Evidence for 15 (live run on the installed build)

- One prompt was sent with `omp automation queue --request-id proof-15`. It returned `admission: started`, `afterSequence: 2` and a `runId`.
- The run was then followed using only `events --after/--wait`, with no screen scraping, until its matching `run_end`: `completed`, 36.4 s, 75,448 tokens, $0.036 for the main run.
- Journal events seen: `run_start`/`run_end`, 3 tool calls, 3 messages, `subagent_start`/`subagent_end` ×2 with 9 throttled `subagent_progress`, and `job_start`/`job_end` ×2. Each subagent's job is correlated to it by `subagentId`.
- `subagents` matched the Subagents panel for both scouts (`Scout1FileList`, `Scout2Headings`): agent, parent `Main`, `parentToolCallId`, description, assignment, last intent, tool count, requests, tokens, context %, cost, duration and `history://`/`agent://` links. `subagent-log` paged a finished transcript (4 messages, `nextByte` 48,640).
- `jobs` showed both task jobs completed and `waitingOn: 0`. `status` showed the turn as idle, no subagents running and no pending approvals.
- The journal file was 0600 and ended with the matching `run_end`. `/exit` removed the endpoint.
- **Not shown live:**
  - Nested subagents: a scout cannot start subagents ("delegation to nested scout not possible from scout agent"). Nesting is covered by `test/automation-observe-subagents.test.ts`.
  - A bash background job: the model ran the 25 s command in the foreground. Bash jobs come from the same job manager feed as the task jobs observed above.

### Follow-ups closing the recorded limits (commit `60d387b`, pushed; installed build)

- **`approvals`:** now also records every extension or tool dialog (`dialog:confirm`, `dialog:select`, `dialog:input`, `dialog:editor`). Each closes as `approved`, `answered`, `denied`, `timeout` or `cancelled`. Dialogs are still answered only at the terminal.
- **`trace`:** reads each live subagent's own request monitor. Finished subagents are counted in `subagentsWithoutLiveSession`.
- **`abort`:** runs the host interrupt (`ObservationContext.interrupt`). It stops goal continuation and loop replay before aborting the run, as the RPC abort does, and reports what it stopped.
- **Checks after the last code edit:**
  - `check:types` clean, oxlint clean.
  - 520 tests across 47 files (automation-*, rpc*, rpc-wire, scheduled-prompts, interactive loop): 514 pass, 0 fail, 6 not run.
  - New tests: the interrupt outcome, an `answered` dialog, and subagent trace monitors (one live, one finished).
- **Live, Haiku host with a disposable `--config` overlay setting `task.maxRecursionDepth: 2` (the default of 1 allows no nesting):**
  - A queued prompt spawned `SpectacularLoon` (task), which spawned `SpectacularLoon.AutomationLister` (scout).
  - While both ran, `subagents` returned the nested tree (`parentId: SpectacularLoon`), matching the Subagents panel tree and its "waiting on 1 job" line.
  - `trace` showed one request each for main, the task subagent (claude-opus-5-5) and the scout (claude-haiku-5-5).
  - Events showed both `subagent_start`/`subagent_end` pairs with parent ids, 11 progress events, 2 job pairs, and `run_end` completed. Final costs were $0.146 for the task subagent and $0.0007 for the scout.
- **Live `abort`:** during a foreground `sleep 30`, `status` showed `streaming` with the `bash` tool. `abort` returned `{aborted, wasStreaming: true, stopped: []}` (no goal or loop was active), and that run's `run_end` was `cancelled` after 8.1 s. Both endpoint confirmations appeared as `approval_open`/`approval_end` (`approved`).

### Body hook (commit `6267335`, pushed; installed build)

- **Hook:** `RequestMonitor.observeBodies(listener)` in `src/session/request-trace.ts`. It receives each request payload as actually sent (after `onPayload` replacement, recorded in `sdk.ts`) and each raw streamed frame, skipping keep-alives. Traces do no body work while no listener is attached. Mirrors of requests on other threads carry no bodies.
- **`trace_capture`:** now writes `body` records (redacted, cut to 64 KiB, with `truncated` and `length`) for the session and its in-process subagents. It attaches to a subagent's monitor on registry change, before that subagent's first request; a first version that polled every 2 s missed a short subagent's only request. The approval text now says the file holds the conversation.
- **Checks:**
  - `check:types` and oxlint clean.
  - automation-* tests: 40 pass. 27 request/sdk/onPayload test files: 611 pass, 0 fail.
- **Live (Haiku):**
  - The capture recorded 3 main request payloads and 111 main response frames.
  - Subagent `LovelyHamster` (scout): 2 request payloads and 27 frames.
  - File 312,146 bytes, mode 0600, no credential-shaped strings.
- **Config:** `task.maxRecursionDepth` set to 3 at the user's request (`omp config set`), so subagents can nest three levels.

### Extension hooks and worker-thread bodies (user request, 2026-12-11)

- **11 hook groups**, declared in `src/extensibility/hook-events.ts` and registered with `pi.on`:
  - `subagent_start`/`subagent_progress`/`subagent_end`
  - `cost_warning`, `cost_cap_refused`, `request_admission` (can block)
  - `provider_frame`
  - `job_start`/`job_end`
  - `todos_changed`
  - `queue_update`
  - `schedule_added`/`schedule_due`/`schedule_dropped` (new `refused` delivery), `loop_iteration`
  - `model_changed`, `thinking_level_changed`
  - `irc_message`
  - `dialog_opened`/`dialog_closed` (every extension/tool dialog through the UI context)
  - `automation_request` (first deny wins; allow skips the host dialog; recorded in `approvals`)

  Each is emitted from the source the TUI already uses and costs nothing without handlers. Docs: `docs/extensions.md`.
- **Worker-thread bodies:** the main monitor tells the worker to forward bodies only while someone observes. They arrive capped at 64 KiB per body and 8 MiB per trace, with a `truncated` marker past that.
- **Checks:**
  - `check:types` and oxlint clean.
  - 252 related test files: 4254 pass. The 5 failures from a test fake missing `trackDialog` were fixed and re-run: 47/47.
  - New hook tests (session, request, runtime, thread bodies, dialog tracking) pass.
- **Live (Haiku), with a probe extension** (`-e`) logging every hook:
  - **Seen:** `request_admission`, `provider_frame`, `automation_request` (one capture denied, then allowed without a dialog), `todos_changed`, `subagent_*`, `job_*`, `schedule_added`/`due`/`dropped`, `queue_update`, `loop_iteration`, `model_changed` (switching to another model), `thinking_level_changed` (`/effort high`), `dialog_opened`/`closed` (the ask tool's form), and `cost_warning` (a session overlay with `warnCost` 0.001).
  - **Worker-thread capture:** 9 parallel scouts; logs show `Scout4` on worker thread `w1`. All 9 had request and frame bodies captured.
- **Not seen live:**
  - `irc_message` (no agent-to-agent message happened); its mapping is unit-tested.
  - A blocking `request_admission`, and `cost_cap_refused`; both unit-tested.

## Part 2: bots (formerly durable-agents tasks)
- [x] **durable-agents-01 Bot store, memory, artifacts, workspace and the `omp bot` CLI.** Spec: D1, D2, D3, D8, D15.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #64
- [x] **durable-agents-02 Durable wake queue, routines, triggers and catch-up.** Spec: D5, D6, D7.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #65
- [x] **durable-agents-03 Supervisor daemon module, runner, takeover/handback and launchd install.** Spec: D4, D7, D9.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #66
- [x] **durable-agents-04 Approval inbox, budget pause and audit export.** Spec: D11, D14, D16.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #67
- [x] **durable-agents-05 Collaboration over the mesh, activity surfaces and the HTTP adapter.** Spec: D10, D12, D13.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #68
- [x] **durable-agents-06 Integration, live check and docs.** Spec: D17, D18, D19.
  - Evidence: delivered; see git history on feature/durable-agents and the Evidence section of this file
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Todo: #69

## Evidence

- **Commit:** `5798ca8` on `feature/durable-agents`, pushed to the fork.
- **Checks:** `check:types` and oxlint clean. 374 tests across 61 files (durable, daemon, budget, automation, hooks): 0 fail. One unexplained failure once in the first full run; 4 reruns clean.
- **Live (Haiku), with `omp bot serve` and no interactive session open:**
  - The 1-minute routine, approved through the inbox, fired twice. Each run went `run_start` → `run_end` → delivered, and the reply landed in the bot's session file.
  - Killing the supervisor mid-run left the wake `failed` with `interrupted` (`uncertain: true`) and exactly one `run_start`. It was not re-delivered. The first live run caught this bug, which is now fixed.
  - During a takeover, a queued wake stayed pending. After handback it was delivered.
  - A bot-to-bot handoff was journaled on both sides, and the recipient ran it.
- **Not run live:**
  - the launchd install (tested with a fake `launchctl`);
  - the HTTP adapter (unit tests only);
  - the daemon re-exec adoption (fake child only).
- [x] **durable-agents-07 Unify into one feature (D20)**: one CLI (`omp automation`), delivery through the endpoint, one journal, one approvals list, merged docs/spec. Evidence: `017c8ce` (feature/durable-agents); checks: types and lint clean, 397 tests 0 fail; live run: a routine wake was delivered through the bot session's endpoint (journal shows queue_prompt approval, run, message, run_end tagged with botId), `bots`/`approvals` merged, audit shows wake + run trail.
  - Done when: the Acceptance and Spec requirements above hold and their tests pass.
  - Verify: `bun test test/budget test/durable`; `bun run check:types`; oxlint.
  - Evidence: commit 017c8ce on feature/durable-agents; 397 tests 0 fail. D20 autonomy (full|supervised, default full; --autonomy on bot-create/bot-set): commit a06d65b35c; test/durable/store-cli.test.ts "bot autonomy" + runner.test.ts pass
  - Todo: #70

- [x] **durable-agents-08 Fresh session per task and notification correctness**
  - Spec: D23, D24.
  - Depends on: durable-agents-07
  - Done when: a manual wake spawns a new session (no `--session`) carrying only a bounded summary; `bot-set --session` works; notifications dedupe by identity, show superseded failures as earlier runs, and count commits within the run.
  - Verify: `bun test test/durable`; `bun run check:types`.
  - Evidence: commits 999a2dcf93, 55cf145e92, 0a539b090c; check:types, oxlint, test/durable green
  - Handoff: complete
  - Todo: #71

- [x] **durable-agents-09 Upgrades never cut a bot run**
  - Spec: D25.
  - Depends on: durable-agents-08
  - Done when: the daemon answers an `upgrade` with `busy` while any unit has work in flight and accepts it once idle.
  - Verify: `bun test test/daemon/reexec.test.ts`; `bun run check:types`.
  - Evidence: commit bdb8d519bd; test/daemon 137 pass, check:types clean
  - Handoff: complete
  - Todo: #99

- [x] **durable-agents-10 Runs finish their work**
  - Spec: D26.
  - Depends on: durable-agents-09
  - Done when: at `agent_end` open todos steer the same session (default 3 continuations, `bot-set --max-continue`), then the run ends `incomplete` with the open items journaled; none when all done/blocked or after a budget stop, takeover or stop.
  - Verify: `bun test test/durable/runner.test.ts`; `bun run check:types`.
  - Evidence: commit 3a72567122 (feature/durable-agents); test/durable 175 pass 0 fail (4 new D26 tests in runner.test.ts), check:types clean, oxlint clean
  - Handoff: complete
  - Todo: #121

- [x] **durable-agents-11 Status at a glance**
  - Spec: D27.
  - Depends on: durable-agents-10
  - Done when: `display.botsPanel` defaults expanded and persists the Ctrl+O/expander choice; rows show the basics on a first sub-line; `/status`, Alt+S and the `glance` segment show the overview; a bot click opens its drill-down and Esc closes it.
  - Verify: `bun test test/ui/dock test/durable`; `bun run check:types`; oxlint.
  - Handoff: complete
  - Evidence: tests added after the fact (a2e18088d3 shipped without): test/ui/dock/status-glance.test.tsx (bot click opens drill-down; Esc closes report; /status and Alt+S call showStatusOverview), test/durable/glance-persist.test.ts (expander choice survives re-render and restart), plus existing dock-expansion/durable-bots/glance tests for default, no auto-fold, first sub-line, segment format 'bots 2▶ · $1.20 · 3 todos · 1 approval'; all passed first run, no bug exposed. tmux 2026-12-11: Durable bots panel expanded with both bots + 'bots 2▶' segment; Alt+S Status overview (Session, Todos, Bots, Approvals, Notices). test/ui/dock test/durable 265 pass; check:types and oxlint clean.
  - Earlier evidence: tmux before: panel folded to 'Durable bots · 5 idle'; after: all 5 bots listed, 'bots 5' segment, Alt+S overview, bot click drill-down closed by Esc, Ctrl+O saved display.botsPanel compact and a restart kept it. test/ui/dock test/durable test/ui/status test/ui/keys 311 pass; check:types and oxlint clean
  - Todo: #573

- [x] **durable-agents-12 Truthful bot state**
  - Spec: D28.
  - Depends on: durable-agents-11
  - Done when: a bot is `waiting · <reason>` (wake, hold, approval/owner, jobs, in that priority) whenever it is not running but something is pending, `idle` only when nothing is; the panel, `/status`, glance segment, `omp automation bots` and `bot-show` JSON show it, JSON keeps its fields and adds `waitingReason`.
  - Verify: `bun test test/ui/dock test/durable`; `bun run check:types`; oxlint.
  - Handoff: complete
  - Evidence: commit 56f25f06b7; 278 tests pass; check:types, oxlint clean; tmux evidence
  - Todo: #574

## Owner follow-up cards (D29–D36)

- [ ] **D29 Instant bot control.** Spec: D29.1–5, 25–26, 28–29.
  - Done when: abort/stop suppress continuation and settle as owner-stopped; pause, durable steers and resume preserve order; live model updates, urgent preemption and event-driven wakes meet the brief.
  - Verify: focused CLI, runner and supervisor tests, including pause → multiple steers → resume.
  - Evidence: implementation requires post-rename checks and live-surface proof.
- [ ] **D30 Durable task record.** Spec: D30.6–8.
  - Done when: wake and steer histories persist across runs and prompt files are copied before delivery.
  - Verify: focused store, runner and wake CLI tests with fresh sessions.
  - Evidence: implementation requires post-rename checks and live-surface proof.
- [ ] **D31 Scoping and permissions.** Spec: D31.9–12.
  - Done when: declared todo projects authorize audited cross-folder writes, cwd changes validate and apply safely, headless grants are explicit and ledger single-file errors resolve their root.
  - Verify: cross-folder and headless permission tests, ledger single-file check.
- [ ] **D32 Truthful reports and notices.** Spec: D32.14–16, 27.
  - Done when: completed reports and git counts are accurate, notices order and disappear by run identity, evidence is captured from tools, and show reads live state.
  - Verify: runner, notifier, evidence and CLI tests.
- [ ] **D33 Bot behaviour guardrails.** Spec: D33.17–21.
  - Done when: dropping tasks and owner-only effects need visible approval, shell edits are nudged and counted, verification provenance is distinguished, standing policies enter each run.
  - Verify: todo, authority, tool telemetry, evidence and prompt tests.
- [ ] **D34 Operator tooling.** Spec: D34.22–24.
  - Done when: prompt files and stdin work without half-created delivery, wait blocks on events, and upgrade during a live run waits until idle.
  - Verify: wake/queue CLI, wait and upgrade tests.
- [ ] **D35 Clean bot rename.** Spec: D35.
  - Done when: CLI/settings/module, event and RPC schema/SDK names have no old aliases; docs, skills and owner-owned stored roles follow the shipped binary.
  - Verify: old command rejection, `omp bot --help`, focused endpoint and RPC tests, typecheck and lint; owner installs before role updates.
- [ ] **D36 Measured bot audit.** Spec: D36.1–9.
  - Done when: tool mix, startup context, blocked time and cost reconcile; confirmations do not pile up; real-target evidence and owner stop reports are truthful.
  - Verify: runner, cost, approval, evidence and target-runtime tests.


## D37–D44: end-to-end bot reliability plan

The [specification](../spec/features/api-session-automation.md#d37d44-end-to-end-bot-reliability) is the acceptance contract. The eight issue cards below stay open until their own focused checks **and** live bot checks pass. Do not infer completion from a model report, a commit, an `idle` bot, or a closed session todo. Keep the existing D29–D36 cards and evidence intact; these are new outcomes.

**Order and gates**
1. D37 (host-owned objective) and D38 (budget stop) are prerequisites for trustworthy verdicts and bounded live testing. Build/test each source slice, install atomically only after the bot supervisor can drain, then run its live canary. Record the exact installed build, run ID, status and receipts.
2. D40 (cross-run continuation) follows D37/D38. D39 (target proof) may use a synthetic crash fixture after D37; its *real game* case must wait for an owner-declared crash-aware command and authorized remote deployment.
3. D41 (consent diagnosis) and D42 (steering) follow D40. Use an already-running canary and a second isolated canary only when two bot identities are necessary. A named sensitive action requires its own owner approval; changing approval policy or macOS TCC is not a shortcut.
4. D43 (context cost) and D44 (truthful status) follow the verified goal/run identity. Compare bounded equivalent turns, then verify a stopped, incomplete and completed run through the CLI and TUI. Run one cross-feature canary after all eight, including restart with an uncertain side effect and budget refusal with open work.

**Live-test discipline:** reuse isolated disposable canary worktrees; do not create eight $10 envelopes merely to test eight features. Establish one owner-approved aggregate USD ceiling and measured remaining provider allowance before model-backed runs; record each bot envelope and session cost against that aggregate. Every case has a bounded number of turns/time, its own request ID, a failed-path control, and cleanup of only its own test resources. Synthetic checks prove harness behavior, never a live game's crash fix. An admission refused by budget is a valid live gate test without a model call. Do not raise or reset a ceiling to pass a case. After an install, the actual `omp` binary and launchd supervisor must be observed on the new build before the next live case. Report failed, skipped and unavailable cases separately.

- [x] **D37 Host-owned objective and completion gate.** Keep owner-authored requirement IDs and evidence in a durable host record; missing/deleted/blocked/abandoned child todos and missing final reply cannot consume the objective. A fresh independent verifier closes only the named accepted requirement.
  - Check: runner/task-record tests for missing todos and false completion; live canary deletes a required todo, is incomplete after restart, then closes only after valid tool-result evidence. Record bot/run IDs and verifier receipt.
  - Todo: #603
  - Evidence: Staged owner-criteria wake admission and host verifier installed. botfix-objective bot-mxkjf3d98jah5r: wake-mxkjfjnwv5dmpv dropped its child todo but remained incomplete; wake-mxkjg70ukgsmfs failed host R1-objective test; after supervisor restart pid 58807, wake-mxkjh7rqmkjt56 wrote receipt.ok, host recorded R1-objective passed at 1797087471996 and consumed only then. Legacy follow-up wakes remain labelled unverified. Post-edit 93 focused tests/359 assertions, typecheck 6332 files; independent canary verification 79 tests and todo #603 complete. Synthetic proof only, not real game.
- [x] **D38 Budget refusal and pause.** Classify a workflow gate refusal as nonretryable; preserve open work and show reservation, headroom and shortfall without ten identical admission retries.
  - Check: budget gate and runner tests; live canary with a ceiling below the next reservation refuses without provider spend, pauses, and retains its objective. Do not raise the ceiling for the test.
  - Todo: #596
  - Evidence: Installed omp live botfix-canary wake-mxki2rz3ago36q paused on workflow-envelope shortfall without retry or consuming its task; hold released, reserved=0 and $10 ceiling unchanged. Post-edit 158 focused tests, 6332-file typecheck; todo #596 completed with successful verification result.
- [ ] **D39 Target-specific crash proof.** Bind an owner-defined crash-aware probe and sustained interval to the objective; unit evidence stays a hypothesis for the real game.
  - Check: target verifier tests and synthetic live canary where a crash/replacement between samples fails; the separate authorized game case requires a 3+ minute run, crash-log baseline and visual proof. Without the real probe, leave the game case open.
  - Todo: #597
- [ ] **D40 Cross-run continuation and safe recovery.** Resume open work automatically after a normal run limit or supervisor restart; wait without spin on owner, external or budget blockers, and reconcile uncertain effects before retry.
  - Check: task-record/runner tests; live canary stops at `maxContinue=1`, restarts the supervisor, resumes exactly once without another owner wake and does not duplicate an unsafe effect.
  - Todo: #598
- [ ] **D41 Scoped permissions and standing decisions.** Record the actual denial tier and target, reuse exact owner-granted scope across fresh sessions, and require a new decision when target/action changes.
  - Check: permission/router tests; live canary tests one allowed prior decision and one changed sensitive effect across two sessions, without broad `yolo`, TCC automation, or SSH host-key bypass. A genuine OS/SSH denial needs its own observed fixture or remains unverified.
  - Todo: #599
- [ ] **D42 Live steering and acknowledgement.** Deliver on the active run at a tool boundary or explicitly bind to a later run with a durable reason and exactly one effect.
  - Check: steer endpoint and task-record tests; live canary receives a steer during a tool, then a forced endpoint loss queues once and acknowledges delivery after recovery.
  - Todo: #600
- [ ] **D43 Context cost and useful progress.** Persist compact canonical checkpoints without dropping goal/evidence links; report startup context, cache tokens, reserved and settled cost per verified requirement.
  - Check: context/usage tests; two bounded equivalent live canary continuations compare context and spend without declaring an optimization unless the same acceptance result holds.
  - Todo: #601
- [ ] **D44 Truthful CLI/TUI/notices.** Render one host-derived objective/run state and current-run summary in every surface; never label a blocked or budget-paused goal complete.
  - Check: status, notifier, dock and wait tests; live canary produces blocked, budget-stopped and verified outcomes, observed in `omp bot bots`/`show`, journal, notice and a PTY TUI view. Waiting on an already-ended known wake returns promptly; a different wake does not match.
  - Todo: #602

