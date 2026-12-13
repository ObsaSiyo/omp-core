# API-controlled session automation

**Status:** implemented. Control (A1–A9) and observation, tracing and logging (A10–A18) are on branch `feature/api-session-automation` (`ObsaSiyo/oh-my-pi`, latest `6267335`) and in the installed build. Evidence per card is in [tasks](../../tasks/api-session-automation.md); the user doc is `docs/bots.md`. Known limits: `trace` keeps the live and most recent request per session; full bodies come from `trace-capture` (opt-in, approved, redacted, 64 KiB per record) for the session and all its subagents, including worker-thread subagents. Extension hooks for the same activity are documented in `docs/extensions.md`.
**Target:** omp v19.4.11 source. The installed binary is unchanged until a build from this branch ships.

**Scope:**
- **Local endpoint:**
  - `status`: loop, schedule and goal.
  - Queue: `queue_prompt`, `queue_remove`.
  - Goal: `goal_set`, `goal_pause`, `goal_resume`, `goal_clear`.
  - Loop: `loop_start`, bounded, with an optional `--while`/`--until` condition; `loop_stop`.
  - Schedule: `schedule_add`, `schedule_cancel`.
- **RPC parity:**
  - Existing `follow_up`, `remove_queued_message` and `goal`.
  - New `schedule_list`/`schedule_add`/`schedule_cancel`, with the scheduler running in RPC mode.
  - New `loop_start`/`loop_stop`/`loop_status`, bounded only.
- **Observation:** an event journal, an activity snapshot, run records, the subagent tree, jobs, todos, IRC, approvals, trace and logs, all read from omp's existing sources (A10–A18).

## Problem and scope

Installed v19.4.11 exposes stdio RPC `follow_up`, `remove_queued_message`, `get_state` and `goal` for an RPC-owned session. The interactive loop is TUI-owned, and `PromptScheduler.start()` is called by the interactive host. The implementation adds an authorized local-only attachment from an API host to the live interactive host. It reuses the native queue, loop, scheduler and goal runtime; it adds no second store, does not edit session files, inject keystrokes or launch an agent.

- **A1. Endpoint and ownership.** `bot.localEndpoint` is opt-in. The interactive host publishes an owner-only IPC endpoint whose discovery metadata (mode 0600) lives under `~/.omp/run/bot-hosts`. Requests carry a bearer token compared in constant time. The endpoint is not sent to Collab or any relay, and a lease probe is not attachment. Source changes do not upgrade the installed binary.
- **A2. Queue and goal reuse.** `queue_prompt` uses the live session's own admission (follow-up while a turn runs, else a new turn); `queue_remove` uses `removeQueuedMessage` and reports `not_found`. Goal ops route through the existing `/goal` handling: `unavailable` when `/goal` is blocked, `not_found` without a goal. RPC-owned sessions keep `follow_up`, `remove_queued_message` and `goal`. Queue drain is not task completion.
- **A3. Loop control.** `status`/`loop_status` report loop state. `loop_start` takes an explicit prompt and exactly one positive bound (`iterations` or `durationMs`). The local endpoint also accepts an optional `{command, until}` condition with the existing timeout and exit-status semantics, shown in the approval dialog. A count includes the first submitted prompt. A duration does not interrupt an in-flight turn. `loop_stop` clears pending replay without cancelling the running turn. In RPC, a replay waits behind a busy session, and `abort` also clears the loop.
- **A4. Scheduler control.** `schedule_add` (prompt plus `when`, resolved by `resolveScheduleWhen`) and `schedule_cancel` (by ID) operate on the native `PromptScheduler` snapshot, which is listed in `status`. Creation returns the actual ID and due time. Cancellation removes only pending delivery. RPC exposes `schedule_list`, `schedule_add` and `schedule_cancel` with the same resolver. A headless owner must start its scheduler explicitly; the scheduler runs in RPC mode. This is not a cron daemon.
- **A5. Authorization and spending.** Every local operation names a `sessionId`; a host whose session changed answers `stale_session` and acts on nothing. The person at the host terminal must approve operations that start model turns (`queue_prompt`, `loop_start`, `schedule_add`, `goal_set`, `goal_resume`) within 2 minutes; one approval may be pending at a time (`busy`), and a refusal returns `denied`. Operations that only reduce future work (`loop_stop`, `schedule_cancel`, `queue_remove`, `goal_pause`, `goal_clear`) need no approval. Failures are visible, with no automatic retry or fallback session. Nothing contacts buyers, spends externally, publishes, deploys or changes billing.
- **A6. Host integration.** The CLI `omp bot` and the API host reach the live session only through the authenticated local endpoint, served by `#runBotEndpoint()` in the interactive host. Existing stdio RPC commands do not make the endpoint callable. Discovery, authorization and approval stay in the owner process; no control URL, transcript or token goes to a relay. Scheduler state is read from the native snapshot, not copied into a second store.

## Observation, tracing and logging

An audit on 2026-12-11 compared pi-durable (`~/Documents/diva/harness`) with omp v19.4.11 source.

**Finding:** omp already holds richer data than pi-durable, but spread across three places:
- the stdio RPC protocol;
- the interactive TUI;
- files on disk.

The automation endpoint exposes almost none of it. pi-durable contributes the delivery model omp lacks: a sequenced event journal, cursor replay, a heartbeat, run records, and questions that can be answered by ID.

**Integration rule (binding):** the endpoint is a view over omp's existing sources, never a parallel store. It must agree with what the person at the terminal sees:
- **Subagent panel and task rows:** each shows agent and type, task, tool count, request count, context %, cost and current tool line, plus the "waiting on N jobs" line. The source is `AgentProgress` / the `AgentRegistry`, which also serve `agent://`, `history://` and the Agent Hub.
- **Background jobs:** `AsyncJobManager`, which also serves `proc://` and `wait`.
- **Todo list and HUD:** the session's native todo state, which also serves `set_todos` and the todo reminder and auto-clear events.
- **IRC between agents.**
- **Loop, schedule and goal:** their own runtimes.
- **Usage and cost:** `SessionStats` and `model_usage`.
- **Provider requests:** `RequestTrace`.
- **Retries and fallbacks:** the existing retry and fallback events.
- **Logs:** `~/.omp/logs`.

Wire shapes reuse the RPC types (`SubagentSnapshot`, `SessionStats`, `QueueUpdateEvent`, `RpcAgentEvent`, the todo phases) rather than defining new ones. Where possible the endpoint calls the same handler code as RPC, so the two cannot drift.

| Capability | pi-durable | omp today | Required here |
|---|---|---|---|
| Sequenced event journal, cursor replay, heartbeat, expiry | yes (`events.jsonl`, SSE, 15 s heartbeat, `CURSOR_EXPIRED`) | absent: RPC is a live stream with no sequence or replay | A10 |
| Durable events across restart; interrupted/uncertain marking | yes | session JSONL only; subagents revived on `--restore`; no `uncertain` | A10, A12 |
| Run records: id, status, error, per-run usage | yes | absent (only `agent_end`) | A12 |
| Idempotent control (`requestId`) | yes | absent: a retried `queue` can double-queue | A12 |
| Subagent tree: identity, parent, nesting, status, progress | inferred from tool args only | rich (`AgentRegistry`, `AgentProgress`, `inflightTaskDetails`); on RPC only, and only for running subagents the session owns | A13 |
| Per-subagent usage and cost, live and final | absent | live tokens and requests in progress; cost only in registry history and `history://` | A13 |
| Subagent transcripts, including finished ones | absent | RPC `get_subagent_messages` (running only), `history://`, artifacts JSONL | A13 |
| Background jobs: list, output, cancel | absent | `proc://`, `wait`, TUI; not on RPC or endpoint | A14 |
| Todos: read and change events | read-only SQLite view | `set_todos` and events on RPC; no read on RPC or endpoint | A14 |
| IRC and agent-to-agent messages | absent | `IrcMessageEvent` on RPC | A14 |
| Questions and approvals listed and answered by ID | yes (`HostRequest`) | `extension_ui_request` on RPC; endpoint approvals have no ID | A15 |
| Abort run, cancel subagent, kill job | run cancel only | RPC `abort`, `cancel_subagent`; jobs only through tools | A15 |
| Tool activity with bounded args and output | yes (2 KB / 8 KB) | RPC tool events; subagent `recentTools`/`recentOutput` | A11 |
| Context breakdown, notices, retries and fallbacks | yes | RPC events and `get_session_stats` | A11 |
| Provider request trace | opt-in capture, 32 MiB cap, tail; bodies unredacted | `RequestTrace` in memory, TUI only, no bodies | A16 |
| Logs | none (stdout only) | `~/.omp/logs`; no rotation in `src`, not exposed | A16 |
| Correlation IDs | conversation, run, request, tool, host request, sequence | `messageId`, `toolCallId`, subagent `id`/`parentToolCallId`, provider `requestId`; no run ID | A12 |
| Secrets redaction on exported data | headers only | config, advisor and export redaction | A17 |
| Retention limits | grows until delete | job retention of 5 min; RPC frame limits | A10, A17 |

- **A10. Event journal.**
  - **Content:** a monotonic `sequence` over every observable change in A11–A16, appended to a bounded ring plus a per-session journal file (owner-only, size-capped, rotated).
  - **Polling:** `events {after, limit, waitMs}` long-polls, returning on the first new event or at a capped `waitMs`. Each reply carries `sequence`, `floor` and a `heartbeatAt`.
  - **Expiry:** a cursor below the floor answers `cursor_expired` with the current `sequence`; the host re-reads `status`.
  - **Session switch:** `/new` and resume emit `session_switched`.
  - **Restart:** after a crash or restart, runs, tools and subagents still open in the journal are re-emitted as `interrupted` with `uncertain: true`, matching what `--restore` revives.
  - **CLI:** `omp bot events --follow`.
- **A11. Activity snapshot.** `status` returns, read from live sources and with `truncated` and full length on every bounded field:
  - **Turn and tool:** turn state (idle, streaming, compacting or retrying, with the attempt and delay); the active run; the active tool with bounded args and output tail.
  - **Queue:** steering and follow-up messages, as in `QueueUpdateEvent`.
  - **Last message:** the last assistant message, bounded.
  - **Context:** the breakdown (`ContextUsageBreakdown`).
  - **Usage:** `SessionStats`, including the subagent tree's cost.
  - **Pending items:** pending approvals and recent notices.
  - **Cursor:** `sequence`.
- **A12. Runs and correlation.**
  - **Run records:** every model turn is a run with `runId`, `requestId`, `status` (`running|completed|cancelled|failed|interrupted`), `uncertain`, error, start and end times, and a usage and cost delta.
  - **Idempotency:** control ops take an optional client `requestId`. A repeat with the same `requestId` returns the first result instead of acting twice.
  - **Returned IDs:** `queue_prompt` returns the `runId` it started, or the queue entry it will run as, so a host can wait for that exact run to end.
  - **Correlation:** every event carries the IDs that apply (`runId`, `toolCallId`, `subagentId`, `parentId`, `jobId`, `approvalId`).
  - **Completion:** a queue drain or `agent_end` is not task completion.
- **A13. Subagents, as the TUI shows them.**
  - **`subagents`:** returns the full tree, including nested children and finished subagents still in the registry or on disk. Each entry has the panel's fields:
    - id, `parentId`/`parentToolCallId`, agent and source, description, task and assignment;
    - status, stage and watch;
    - `toolCount`, `requests`, tokens, `contextTokens`/`contextWindow` (context %), cost/AIU and duration;
    - current tool and last intent, `recentTools`/`recentOutput`;
    - retry state or failure;
    - `sessionFile` and its `agent://` and `history://` addresses.
  - **`subagent_messages {subagentId, fromByte}`:** pages through any owned subagent's transcript, running or finished, using the same reader as `history://`.
  - **Event stream:** lifecycle and progress (150 ms coalescing, 5 s heartbeat) enter the A10 stream. Raw subagent events are opt-in per subagent.
- **A14. Jobs, todos and IRC.**
  - **`jobs`:** lists the `AsyncJobManager` rows (type, status, pid, owner, output tail), matching `proc://` and the "waiting on N jobs" line.
  - **`todos`:** returns the native todo phases and statuses, matching the HUD. Todo changes, reminders and auto-clear are events.
  - **IRC:** messages between agents are events with their sender and recipient IDs.
  - **Single source:** none of these keeps a copy. The todo-matrix and ledger stay separate authorities until [project todo management](project-todo-management.md) unifies them.
- **A15. Approvals and cancellation.**
  - **Approvals:** every confirmation the endpoint raises, and every extension or tool question pending in the session, is listed with an `approvalId`, kind, title, exact effect, `createdAt`, timeout and final state. They are answered only at the terminal.
  - **Reduce-only ops:** these need no approval: `abort` (the current run), `cancel_subagent` (an owned descendant, writing the existing tombstone) and `job_cancel`. Each reports what it stopped and what was already in flight.
- **A16. Trace and logs.**
  - **`trace`:** exposes the `RequestTrace` summaries of the session and its subagents: provider, model, retries, status, provider `requestId`, timings and frame counts.
  - **`trace_capture`:** opt-in, size-capped body capture that ends on cap or stop with its reason, after the pi-durable model. It needs approval because bodies may contain secrets.
  - **`logs {level, since, limit}`:** returns the session-correlated tail of `~/.omp/logs`. Rotation and size caps are defined.
- **A17. Redaction and limits.**
  - **Redaction:** event, trace and log payloads pass through the existing redaction (credentials, auth headers, blob URLs). Secrets never enter the journal.
  - **Limits:** every list and field has a documented cap and reports `truncated`. Request and response size limits match the endpoint's existing limits.

## Acceptance and verification

- **A7. Protocol.** RPC schema, generated types and client (`rpc-wire.generated.ts`) agree with the handlers and `docs/bots.md`; existing `follow_up` and `remove_queued_message` clients remain compatible. Unauthorized, foreign-session or malformed requests perform no effect.
- **A8. Lifecycle.** Focused tests (`test/bot-local-endpoint.test.ts`, `test/rpc-loop.test.ts`, the existing scheduled-prompts, loop and RPC suites) cover token and stale-session refusal, approval denial, bound validation, condition pass-through, queue add/remove, goal routing, schedule add/cancel/not-found, dead-host pruning, RPC loop-bound parsing and generated wire parity.
- **A9. End-to-end.** Authorized live Haiku runs on disposable sessions covered the interactive path (status, queue, a 1-iteration loop that disabled itself, schedule add/cancel, denial, a stale session after `/new`, cleanup on `/exit`). They also covered RPC parity: schedule add/list/cancel, delivery of a due prompt, and a 2-iteration loop that ran exactly 2 turns and stopped.
- **A18. Observation verification.** Tests cover:
  - Journal order, expiry and restart `interrupted` marking.
  - Long-poll wake-up and timeout, and `session_switched`.
  - Run records and `requestId` idempotency.
  - Subagent tree parity with the progress the TUI panel renders (same object), finished-subagent transcripts, and the job list matching `proc://`.
  - Todo parity with the HUD, approvals by ID, reduce-only cancels, and redaction.

  A live Haiku run followed one queued prompt, its two subagents and their jobs to `run_end` using only `queue`, `events`, `subagents`, `subagent-log`, `jobs` and `status`, matching the Subagents panel (task card 15).

Verification: task cards and evidence in [tasks](../../tasks/api-session-automation.md).

## Part 2: bots (unattended automation)

Bots are this feature running unattended: named, persistent automation targets whose wakes are delivered through the endpoint (`queue_prompt` with the wake's request id), recorded in the same event journal, and approved through the same approvals (persisted as an inbox when no one is at a terminal). One CLI: `omp bot`.

### Problem

omp bot controls a session only while its process runs. When `omp` exits, every loop, schedule, goal and endpoint stops, and nothing wakes them again. Session ids change on `/new`, so there's no stable agent to address. Everything is reachable only from this machine's terminal or socket.

Durable-agent products keep a **named agent** alive between chats:
- its identity, memory, tools and machine;
- routines that wake it even when nobody has a session open;
- collaboration between agents;
- approvals and takeover from other surfaces (apps, chat apps, phone).

omp needs the same capabilities. They must be built on the existing session, journal, approval and budget paths, not as a second runtime.

### Principles

- **One runtime.** A durable agent is an omp session tree plus a small persistent record. Every wake is an ordinary turn sent through the same admission path as `queue_prompt`: approvals, hooks, budget gates and the journal all apply. No parallel agent loop.
- **Owner-controlled.** Nothing runs unattended unless the owner approved that agent's routines, effects and budget. Every unattended action stays inside an approved envelope and is recorded.
- **Local first.** Agents, their state and the supervisor live on the owner's machine. Remote surfaces are opt-in adapters on top of the local endpoint and never bypass its approvals.
- **Crash-honest.** Anything in flight when a host dies is reported as `interrupted`/uncertain and never silently retried. Wakes are delivered at least once, and their effects at most once through request ids.

### Requirements

### Identity and state
- **D1. Named agents.** An agent has a stable id and name, a role/instructions, its working directory, its model and tool settings, its linked workflow budget, and a current session.
  - It's stored under `<config root>/agents/<id>/` (directory mode 0700, files 0600).
  - Endpoint and CLI ops address it by name, and it resolves to the current session. `/new` and compaction keep the agent and record the session change.
- **D2. Durable memory.** Each agent has a persistent memory store: key–value facts, notes, and links to artifacts.
  - It is loaded into the agent's context on every wake, size-bounded, and editable by the owner.
  - Reuse omp's existing memory system (mnemopi) where it fits. Memory writes are journaled.
- **D3. Artifacts.** Files, documents and code changes an agent produces are recorded as versioned artifacts with provenance (run, tool call), so a later wake or the owner can reopen the current version instead of trusting recalled text.

### Wake and routines
- **D4. Supervisor.** A per-user supervisor process runs agents whose owner enabled them.
  - It's installed as an opt-in launchd agent on macOS (systemd user unit on Linux).
  - It opens an agent's session headlessly (RPC or print host) when a wake is due and closes it when idle.
  - It survives logout/restart according to the launchd configuration.
  - There's one supervisor per user, guarded by a lock. Its health is visible in `omp agents status`.
- **D5. Durable wake queue.** Schedules, loops, routine fires and external triggers become persisted wake records: due time, agent, prompt or routine, and request id.
  - They're delivered at least once. Delivery is idempotent, because the request id is checked by the endpoint's dedupe and a per-agent delivered-wakes ledger.
  - A wake that comes due while the host is down is delivered on the next start, or marked missed according to the routine's catch-up policy (`run_once`, `skip`, `run_all` up to a bound).
- **D6. Routines.** Each agent can have up to N routines (default 50).
  - A routine is a cron-like or interval schedule, or an event trigger (file change, git push, webhook, inbound message), plus a prompt/goal template, an allowed-effects list, and a per-run budget.
  - Creating or changing a routine needs owner approval through the existing confirmation/`bot_request` path. Pause, resume and delete are ops.
- **D7. Long-running goals.** A goal can persist across process restarts: its state, budget usage and the last checkpoint are saved, and the supervisor resumes it on the next wake. Loop and goal state events are journaled (already implemented) and survive restarts.

### Machine and tools
- **D8. Agent workspace.** Each agent has an isolated workspace: its own working tree (a git worktree or a copy) and optionally a sandbox (container/VM adapter) with a declared tool allowlist. Credentials come only from omp's existing credential store, scoped per agent.
- **D9. Takeover.** The owner can attach to a running durable agent's live session in the TUI and take over: pause unattended work, type, then hand back. Leaving the session resumes routines. The journal records the takeover and handback.

### Collaboration
- **D10. Agent-to-agent work.** Agents can message each other (IRC between durable agents, not only subagents). A group can hold 2–6 agents with asynchronous handoffs that carry structured payloads (text plus artifact references). Every handoff is journaled on both sides.

### Surfaces and approvals
- **D11. Approval inbox.** Unattended approvals (routine changes, effects beyond the allowlist, budget raises) queue in a persistent inbox instead of a terminal dialog. They can be answered:
  - from the CLI (`omp agents approvals`, `approve`, `deny`);
  - from the TUI;
  - from remote adapters.

  Each approval has a timeout, after which it counts as denied, and every outcome is recorded. Auto-review policies are extensions on the `bot_request` hook.
- **D12. Remote adapters (opt-in).** Adapters that relay chat apps or a web/mobile client to the local endpoint, modelled on pi-durable-bot's Chat SDK use.
  - Authentication is per device or account, with tokens scoped per agent and op.
  - Every request goes through the endpoint's approval, request-id and redaction paths.
  - Adapters are disabled by default, and each one needs explicit owner enablement.
- **D13. Activity surfaces.** `omp agents` lists agents with their state (idle, running, waiting for approval, paused, failed), next wake, budget and last result. A live follow shows activity indicators and previews from the journal (the same events as `omp bot events`, keyed by agent).

### Safety and limits
- **D14. Budgets per agent and routine.** Every unattended run reserves against the agent's workflow envelope and the routine's per-run cap through the existing budget gates. When the envelope is exhausted, the agent pauses and a decision lands in the approval inbox.
- **D15. Persistence of mistakes.** Before a consequential action, an agent rereads the current records it depends on (artifacts, files, ledger) rather than relying on remembered memory. Memory entries record their source and time, and the owner can inspect and delete them.
- **D16. Audit.** Every unattended action is traceable from the agent's journal: wake → approval → run → tools → artifacts → spend. The journal is retained by policy (size and age) and exportable.

### Autonomy
- **D20. Autonomy.** Each agent has `autonomy: full | supervised`, default `full` (records without the field are full); set at `create --autonomy` or changed with `set <name> [--autonomy] [--role] [--model] [--workflow]`. `create --budget <usd>` creates a USD workflow envelope (`bot-<name>` unless `--workflow` given), approved by the owner at creation, and links it.
  - Every run appends an unattended directive (via `--append-system-prompt`, replacing the child's discovered `APPEND_SYSTEM.md`) plus the memory context: run unattended as the agent; the owner granted authority at creation for this role within the linked envelope; that envelope is the budget decision user rules such as `AGENTS.md` require, so proceed without asking; never end a run to ask the owner; pick the conservative/standard option, record decision and rationale in a memory note and the final summary, and continue; stop only when done, blocked by tools, or refused by the budget gate.
  - Full autonomy auto-reviews child UI requests: confirm → yes; select → recommended (initial index or option containing "recommended"), else first; ask → recommended, else first, per question. Each is journaled `approval_end` with `by: auto-review`, `auto: true`; no inbox item.
  - `routine-add` without `--approval` creates the routine directly, recording `approvedBy` `owner` (CLI by owner) or `auto-review` (from inside an agent, `OMP_BOT_ID` set).
  - Budget refusal: no run, journal `budget_stop` {workflowId, reason}, state `paused` with `pausedReason`, no inbox item; `handback` resumes and clears the reason.
  - `supervised` keeps the D14 inbox flows (approvals, `--approval`, `budget_pause` + budget item).
- **D21. Bot panel sub-lines.** Under each Durable bots row the TUI draws a tree of sub-lines, each section skipped when empty and shown in full in `/bots <name>`; past 6 lines the row folds to `… n more (/bots <name>)`. Order: current activity (`▸ tool args · elapsed`, latest message, or `starting…`, never a previous outcome); one warning line (old build, silent N min, long tool, asked a question, failing checks, tool errors/retries, required skill not loaded, waiting approval/budget/endpoint); todos (`☐ todos 3/7 · ⟳ item · next: item`, ⚠ when lagging cards or commits); specs (`§ name · Status · cards x/y`, from `BotRecord.specs` or `.omp/spec/features` files touched); ledgers (`$ ledger · reserved · settled · n unknown`, remaining "unknown" when unknown operations exist; `▤ ledger · project · cards open/closed`); subagents nested under their parent with live cost; background jobs; wake queue and routines; workspace (`⌂ branch · dirty · ↑ahead · last commit`); `✦ skills · model · ctx N%`; watchers (`👁`, from the endpoint `clients` read op, which lists follow/wait clients that sent `client: {pid, argv}`); pending approvals and unread handoffs. The row line shows elapsed, cost with `$/hr` and "budget out in Xm", cards, todos; idle rows show `last run: <status> <age> · $`. `BotRecord.skills` (`create/set --skills`) are required skills the directive tells the bot to read first; `--spec` sets `specs`. Sources are read-only and cached 5 s; no bots means no work.
- **D22. Bot notifications.** A bot's run end (`run_end`: completed, failed, retry exhausted; `interrupted`), pause (`budget_stop`) and a supervised bot's pending approval (`approval_open`) become notifications read from the bot journal events the supervisor already writes (no second channel). Every open interactive session shows each once as a chat notice (`Durable bot costbot finished · 3 commits · $4.12`, `Durable bot costbot paused: budget`) plus a short badge on the bot's panel row, and sends the agent a compact message (bot, status, cost, first line of the final text, `/bots <name>`) that wakes an idle agent; `bots.notifyAgent` (default true) turns the agent message off.
  - Dedupe: a per-session cursor (bot journal sequence per bot) persisted as a custom session entry `bot_notifications`; a new session starts at now (no replay); a resumed/restored/restarted session delivers each missed event once, collapsed per bot when many. A crash between delivery and the cursor save redelivers (at-least-once) but dedupes by event sequence.
  - No bots means no reads. Agents rely on this, not `events --follow` loops.
- **D23. Fresh session per task.** A wake from a new task (manual, run-now, wake, message, goal, trigger) starts a new bot session; only the memory block, the previous run's final text (at most 1.5 KB) and the unattended directive carry over. Routine, schedule and loop wakes reuse the bot's own session. `set --session fresh|reuse` (default fresh); each run journals a `session_file` event.
- **D25. Upgrades never cut a run.** The daemon declines an `upgrade` (`busy`) while any unit has work in flight (a supervised bot run, a held lock, a call); the newer client re-asks with backoff.
- **D24. Notification correctness.** Notifications dedupe by event identity (`ts:type:wakeId`) as well as sequence; a `run_end` older than a newer, still-running `run_start` shows only as "earlier run failed" (completed ones are dropped); a run's commit count spans its own `run_start` head to its own end head (`run_end.head`), never the live HEAD.
- **D26. Runs finish their work.** At a run's `agent_end` the supervisor reads the child's todos through the endpoint `todos` op. If any item is neither `completed`, `abandoned` nor `blocked` with a reason, and the run was not stopped by the budget gate, a stop request or a takeover (bot `paused`, closed session), it steers the same session (`queue_prompt`, mode `steer`) with "Your todo list still has open items: <list>. Continue until all are done, or mark one blocked with the exact reason." and does not end the run. At most `maxContinue` continuations per run (default 3; `set --max-continue <n>`); then the run ends as `incomplete` with the open items in the `run_end` journal event. Each decision is journaled (`continue`).
- **D27. Status at a glance.** The owner never clicks to see status.
  - *Expanded by default.* `display.botsPanel` (`expanded` | `compact` | `hidden`, default `expanded`) is the Durable bots panel's persisted state; Ctrl+O and the panel expander write it, so the choice survives refreshes and restarts. `expanded` lists every bot, up to 6, with no `… n more — expand` row (more than 6: `… n more (/bots)`); `compact` is the old three-row list that folds to the header when every bot is idle and quiet; `hidden` draws nothing. Nothing folds to the header while any bot is running, waiting approval or failed.
  - *Basics on the row.* A bot's first sub-line always reads `activity-or-last-result · spend / cap (or total spend) · todos x/y · next wake`, each part skipped when unknown. A running bot's other sub-lines fold at 10 instead of 6; the rest stays in `/bots <name>`.
  - *One key.* `/status` and Alt+S (`app.status.overview`) open one overview: session cost and budget, open todos of the session, every bot with state, spend and todos, pending approvals, and the last 5 bot notifications. A status-line segment `glance` (default preset, right side) reads `bots 2▶ · $1.20 · 3 todos · 1 approval`, each part skipped when zero, the segment hidden when all are.
  - *Clicks.* A click on a bot row opens that bot's drill-down at once (no list first); Esc closes it.
- **D28. Truthful bot state.** A bot's state tells the owner whether anything needs attention; `idle` means nothing is running and nothing is pending.
  - *States.* `running` (a turn or run is executing); `waiting` with a `waitingReason`; `idle`; `paused`, `failed` unchanged. The state is derived from the bot record, the wakes store (and routine fires), the bot's last run outcome, the inbox, the owner's blocked todos and the bot's live jobs; never from text.
  - *Waiting reasons, in priority order.* (1) a queued or scheduled wake (`wake due 15:19`); (2) a supervisor hold: retry backoff after a failed delivery, or a stopped budget envelope; (3) the owner: an open approval (`approval`), a last run that ended on a question (`owner question`), or a blocked todo owned by `you` in the bot's todo_db project (`owner todo`); (4) background jobs the bot started that are still alive (`2 background jobs`). The first that applies is shown.
  - *Everywhere.* The Durable bots panel and drill-down, the `/status` overview and `glance` segment, `omp bot bots` and `show` render `waiting · <reason>`; the `glance` segment counts waiting bots.
  - *Contract.* Non-breaking for JSON: `state` gains the value `waiting`, every row gains `waitingReason`, existing fields stay.

### Acceptance

- **D17. Unit tests (test-first).** For each requirement, with no real model calls:
  - a wake survives a supervisor restart and is delivered exactly once in effect;
  - catch-up policies;
  - routine approval and limits;
  - agent addressing across `/new`;
  - memory bounds;
  - the approval inbox timeout;
  - adapters unable to bypass approvals;
  - a budget pause;
  - autonomy defaults to full, including records without the field;
  - the run directive is injected, including the `AGENTS.md` budget-decision sentence and memory context;
  - a confirm is auto-reviewed under full autonomy but lands in the inbox when supervised;
  - an owner `routine-add` without `--approval` succeeds under full autonomy;
  - a budget refusal under full autonomy journals `budget_stop` and pauses with no inbox item;
  - `create --budget` creates and links an approved envelope.
- **D18. Live check** (Haiku, owner-approved cost):
  - create an agent with a 2-minute routine, quit `omp`, and confirm the supervisor wakes it, runs it, journals it and settles its budget;
  - restart the supervisor mid-run and see `interrupted`, with no double effect;
  - approve a routine change from the CLI inbox;
  - take over and hand back.
- **D19. Docs.** The bot guide (`docs/bots.md`) and budget guide (`docs/budgets.md`).


### D29–D36 owner follow-up requirements

Source: `/Users/obsasiyo/bots/ompbot/BRIEF.md`. Open items remain open until their tests and real-surface evidence pass.

- **D29.1, 28–29:** Owner abort suppresses continuation; pause holds wakes and finishes at a turn boundary; steers queue durably for idle, paused and waiting bots and run in order on resume, with acknowledgement and status.
- **D29.2–5, 25–26:** Model/thinking updates reach a reused running host at the next turn boundary (or `--restart`); stop aborts without continuation and settles as owner-stopped; wakes dispatch within 2 s of due; urgent wakes preempt at a turn boundary, checkpointing and later resuming prior work.
- **D30.6–8:** Every bot persists full wake and steer task history; unconsumed steers carry forward; prompt-file content is copied into the bot store at enqueue time; fresh runs receive all open tasks.
- **D31.9–12:** Bot-declared todo project grants permit cross-folder writes with an audit entry; changing cwd validates the directory and applies only when idle or at the next run; headless first-write grants use a recorded allowlist; single-file ledger checks resolve the right root, file and project in their errors.
- **D32.14–16, 27:** Last complete run report and git-derived commit count replace truncated or guessed summaries; notices carry run identity, order by run and disappear with removed bots; completing a todo/card needs evidence captured from tool output; show uses the live model/session when a run exists.
- **D33.17–21:** Autonomous todo drops need a categorized reason and owner-visible approval; owner-only file/card patterns are checked against declared authority; shell edits trigger a tool-choice nudge and tool-mix/cost report; unit vs real-environment evidence is distinct; standing owner policies persist and enter every run.
- **D34.22–24:** Wake/run-now/queue support prompt-file/stdin and never deliver half-created bots; `omp bot wait` blocks on run/state events with timeout; atomic installs allow running hosts to finish on the old binary and restart the supervisor when idle.
- **D35:** One name: `omp bot <action>` (no redundant `bot-` actions), `bot.localEndpoint`, `src/bot/` for the interactive/RPC endpoint and `src/durable/` for the unattended engine, `docs/bots.md`, `set_bot`, `bot_request`, regenerated RPC/SDK bindings and no old aliases. The owner installs before stored bot roles are updated by `omp bot set --role`.
- **D36.1–2:** Detect shell-based tracked-file edits and repeated `cat`/sleep polling; nudge toward edit, ranged read and event-driven waits; report tool mix, shell edits, blocked time and cost.
- **D36.3, 6–7:** Report per-run startup context tokens; use compact task history/reuse for short follow-up wakes; avoid bookkeeping runs and blocking polls.
- **D36.4:** Per-run recorded provider cost reconciles exactly with settled spend, including interrupted and SIGTERM runs; all reservations release.
- **D36.5:** Owner wakes/steers in full autonomy skip queue confirmations; outstanding approvals close on run end.
- **D36.8–9:** Completion evidence separates hypothesis from verified target runtime (including crash-free interval); owner stops have a recorded reason and never render as failure.

### Non-goals

- Hosted cloud computers run by us; sandboxes are local adapters.
- Replacing omp sessions, transcripts or the automation endpoint.
- Unapproved autonomous effects, or bypassing approvals on any surface.

### Open decisions (owner)

1. **Sandbox:** worktree-only, or container/VM adapters (Docker, Lima, macOS Virtualization)?
2. **First remote adapter:** none, chat app (which?), or a web client.
3. **Supervisor install:** launchd user agent, or a manual `omp agents serve`.
4. **Memory:** extend mnemopi, or a separate per-agent store.
5. **Default catch-up policy** for missed wakes.

### D37–D44: end-to-end bot reliability

Source: gamebot and permissionbot runs on 2026-12-12, plus the earlier D29–D36 findings. These requirements extend—not reopen—the completed historical cards. A run's terminal state, a session todo panel, and acceptance of the owner's objective are separate facts. The host owns acceptance; neither the bot's prose nor a self-edited todo list can certify it. Keep failed, blocked, budget-stopped, unverified, and completed outcomes distinct across the CLI, TUI, journal, notices, and durable task record.

- **D37. Host-owned objective and completion gate.** At admission, persist stable owner-authored requirement IDs and their acceptance criteria independently of the child session's todos. A child may propose progress and attach tool-result receipts, but cannot delete a requirement, mark a missing/blocked/abandoned requirement complete, or consume its wake by dropping todo rows. Only a host check of the declared evidence can close an objective. A missing todo endpoint or a run without a final answer cannot imply success. An owner-approved scope change is recorded with its old and new criteria; no silent rewrite.
- **D38. Budget stops are terminal admissions, not retries.** A workflow-envelope refusal with a deterministic reservation estimate never enters provider retry/backoff or spends a request. Report settled, reserved, headroom, admissible amount, proposed reservation, and exact shortfall. Pause the affected bot and preserve its objective and task history; raising a ceiling always needs owner approval. A budget stop is not a model failure, and an unchanged refused request is never resubmitted automatically. Settled usage includes late child charges once, releasing only reservations actually resolved.
- **D39. Target-specific proof.** A fix that claims to stop a crash requires an owner-declared crash-aware target probe, a baseline of prior crash reports, and a sustained window that detects a crash between samples, including a replacement process. Unit tests and synthetic probes cannot certify the real game. The runtime stores probe command identity, elapsed interval, results, target identity, and tool-result provenance; missing, failed, stale, or interrupted checks keep the objective unverified. Owner consent still gates remote install and real-machine control.
- **D40. Durable continuation across runs.** Incomplete accepted objectives survive fresh sessions, supervisor restarts, steers, commits, and the per-run continuation limit. A bounded, event-driven next run resumes them automatically when no approval, budget, owner stop, or external dependency blocks admission. A blocked task waits for a typed event or owner action; it does not spin. An aborted, uncertain deploy is reconciled from its receipt before any replay. Carry a compact checkpoint with requirement IDs, last verified artifacts, outstanding effects, and remaining budget; do not silently consume open work.
- **D41. Scoped permission diagnosis and consent.** Every denial names its actual gate (omp approval, macOS TCC, SSH authentication, host-key check, route, or owner policy), exact target, and evidence. Never infer a TCC or SSH failure from a bot's request for permission. Persist narrow standing owner decisions across fresh sessions only for their original target/action/arguments; changed effects require a new decision. Do not silently change `yolo`, disable host-key checks, grant TCC on the owner's behalf, or treat a Unix-user worktree as OS isolation.
- **D42. Live steering delivery and acknowledgement.** A running bot either acknowledges a steer on its current run at the next tool boundary, or durably records that it was queued for a named later run with a reason. One owner steer has one request ID, one effect, and an inspectable pending/delivered/consumed state; losing the endpoint cannot silently change its priority or duplicate it. A late steer does not rewrite an already-verified target result.
- **D43. Cost-efficient context.** Measure first-request startup context tokens, cached input, per-run cost, and progress per verified requirement. A fresh session reads a compact canonical checkpoint and the relevant source, not the full history; short same-objective follow-ups can reuse the session without resurrecting obsolete policy. Preserve every requirement and evidence link under compaction. Cost estimates are not provider invoices and cannot weaken the gate.
- **D44. One truthful operator state.** Each surface reads the same run/objective identity and host-derived state: active, awaiting approval, externally blocked, budget paused, incomplete, failed, or verified complete. Show the newest final report only for its own run; an older summary is labelled older, never presented as the current result. Notifications name the unresolved requirement and next permissible action, without implying that a committed patch or closed todo is a deployed fix. `omp bot wait` bound to a known wake ID must observe its recorded end even if the run ends before the waiter starts; a waiter for a different wake must not return stale success.

**Live acceptance per requirement:** after focused deterministic tests and an atomic installed-binary update, use real `omp bot create`, `wake`/`steer`, `wait`, `show`/`bots`, journal and budget observations on disposable isolated worktree bots. D37 exercises a deleted/blocked todo and a separate verified completion; D38 uses a ceiling below the next reservation; D39 uses a synthetic crash between probes and then the owner's actual game target for the game-specific claim; D40 interrupts and resumes an open objective without another owner wake; D41 tests a documented standing grant versus a genuinely sensitive changed action; D42 steers during a live tool and through an endpoint loss; D43 compares bounded equivalent objective progress and startup context; D44 checks the same outcome in CLI and TUI. Preserve one shared aggregate live-test spending decision and stop when it is unknown or exhausted; a new canary bot or session does not reset it. No real remote action, macOS grant, or broader auto-approval is implicit in a synthetic acceptance case.

**Pi Durable comparison:** adopt the invariants, not the experimental implementation: commit intent and checkpoint before showing progress; classify unsafe interrupted tool effects as uncertain instead of replay-safe; use idempotent request IDs, bounded restart loops, live task graph, and persisted signals for owner decisions. Omp's existing bot journal, ledger, endpoint and task store remain the source of truth; do not install a second scheduler or rewrite a user's historical run.

