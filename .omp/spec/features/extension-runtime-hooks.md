# Extension runtime hooks

**Status:** implemented on branch `feature/api-session-automation` (`ObsaSiyo/oh-my-pi`), first commit `4b1ce3c`; gap fixes done (see [tasks](../../tasks/extension-runtime-hooks.md)). User doc: `docs/extensions.md` (subagent, spend, frames, jobs/todos/queue/scheduler/loop, model/agent messages/dialogs, automation requests).
**Target:** omp v19.4.11 source.

## Problem

Extensions could hook sessions, turns, tools and provider requests, but not the runtime activity the TUI and the automation endpoint show: subagents, spend, streamed frames, background jobs, todos, the prompt queue, the scheduler and loop, model changes, agent messages, dialogs and automation requests. Integrations had to poll or scrape.

## Requirements

- **H1. Single source.** Every hook is emitted from the internal source the TUI and the automation endpoint already read (task progress/agent registry, job manager, todo tracker, scheduler, cost gate, request monitor, extension UI context). No parallel store.
- **H2. Zero cost when unused.** Emitters check `hasHandlers` before building payloads; body/frame listeners attach only while a handler exists and detach as soon as none remain.
- **H3. Notification vs control.** Notifications cannot change anything and never block the emitting path. Control hooks have documented results:
  - `request_admission` can refuse a model request; the refusal travels the `session.maxCost` path and reports `cost_cap_refused`.
  - `automation_request` decides `allow` / `deny` / `ask` for `omp automation` confirmations. The first deny wins, and every decision is recorded in `approvals`.
- **H4. Coverage.** Hooks fire for the main session and its subagents, wherever they run (in-process or worker thread). Request hooks cover side requests (title, compaction, summaries, side turns, advisors), with a `purpose`. UI hooks fire in both the interactive and RPC hosts. Print mode has no dialogs or loops, so those hooks don't apply there.
- **H5. Correct pairing.** Start and end events pair up (`job_*`, `subagent_*`, `dialog_*`), even for work that starts and ends between two observations, or that already existed when the hooks attached. `todos_changed.previous` is the true prior list even for late-registered handlers.
- **H6. Safety.** Streamed frames and bodies are redacted with the existing credential redaction. Payloads are bounded.
- **H7. Remote consumers.** RPC clients can opt in to hook events (`set_hook_events`) and receive them as `hook_event` frames, through a runner observer API that gives `hasHandlers` the same semantics.

## Acceptance

- **H8.** Focused tests per hook group pass, along with the related suites (session, cost gate, scheduler, request trace, RPC wire, extension UI controller).
- **H9.** A live run with a probe extension shows each hook firing. Hooks that cannot fire in a cheap live run are listed with their unit-test evidence.
