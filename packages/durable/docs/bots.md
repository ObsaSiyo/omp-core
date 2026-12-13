# Bots (unattended automation)

A bot is a named agent that outlives any terminal. It has a role, a working directory (usually its own git worktree), memory, versioned artifacts, a durable task record and a queue of wakes that start runs. A local supervisor delivers wakes while you are away; by default a bot has full autonomy within its budget, while a `supervised` bot leaves risky actions in an inbox for approval.

Everything lives on your machine under `~/.omp/bots`. Nothing is sent anywhere unless you turn on the HTTP adapter, and even that listens on `127.0.0.1` only.

Bot commands are `omp bot` actions; `omp bot help` lists them all. Most bot actions accept `--json` for machine-readable output. Session actions (`status`, `events`, `queue`, `todos`, `subagents`, `trace`, `logs`, …) accept `--bot <name>` to target a bot's running session: they resolve to the bot's host process and session, so `--pid` and `--session` are not needed.

### Create and manage bots

```
omp bot create reviewer --role 'Review open PRs in this repo and leave notes' --repo .
omp bot create notes --role 'Keep docs/notes.md tidy' --cwd ~/notes
omp bot bots
omp bot show reviewer
omp bot rename reviewer pr-reviewer
omp bot rm pr-reviewer --yes
```

`create <name> --role <text>` options:

| Flag | Meaning |
|---|---|
| `--repo <git repo>` | Create a git worktree for the bot (see [Workspace](#workspace)) |
| `--cwd <dir>` | Run in an existing directory instead (default: the current directory). Ignored with `--repo` |
| `--todo-project <slug>` | Grant this bot headless `todo_db` access to one linked todo project, even when its cwd is elsewhere |
| `--model <m>` | Model for the bot's runs |
| `--thinking <t>` | Thinking level |
| `--tools a,b` | Tool allowlist |
| `--workflow <id>` | Link a workflow budget envelope (see [Budgets](#budgets)) |
| `--autonomy full\|supervised` | Who decides during runs (default `full`; see [Autonomy](#autonomy)) |
| `--budget <usd>` | Create a USD workflow envelope (id `bot-<name>`, or `--workflow <id>`), approved by you at creation, and link it |

Names are 1–40 characters of `a-z`, `0-9` and `-`. Roles are at most 8 KiB. Commands accept a bot's name or its id.

`set <name> [--autonomy full|supervised] [--role <t>] [--model <m>] [--thinking <level>] [--restart] [--workflow <id>] [--cwd <dir>] [--todo-project <slug>|none] [--policy-add <text>|--policy-rm <text>]` changes those fields of an existing bot. `--cwd` requires an existing directory and an idle bot; repo-managed worktree bots cannot change it. `--todo-project` also requires an idle bot; `none` revokes the grant. The declared project must already have a linked folder. The grant permits this bot's headless writes to that project, records each granted operation in the todo event history, and does not permit cross-project items, linking folders or global staging without a separate dialog. Without a grant, headless writes still require the normal dialog. Standing owner policies are bounded, editable instructions injected into each new bot child within its role and budget. Changes to the model, thinking level, role or policies move open work to a new child at the next turn boundary; `--restart` requests that handoff even without changing a setting. An idle reused child restarts before its next run.

The role can declare advisory privacy/support authority on its own line, e.g. `Authority: privacy, support`. Without that declaration, edits and card completions detected as privacy/support work request a separate owner inbox approval even under full autonomy. These are **tool-level guardrails, not a security boundary**: bots run as your Unix user, can invoke other shell commands or write files and databases directly, and the checks depend on the todo and ledger extensions being loaded. Use OS isolation for enforceable owner-only files.

`show` prints the configured model and saved session separately from the live run's model and session when available, plus state, autonomy, role, repo, workflow, memory and artifact counts. A bot's state is one of `idle`, `running`, `waiting_approval`, `paused` or `failed`.

`efficiency <name> [--json]` reads the full bot journal to report each run's startup context, cached input, cache-read share and reported run cost, plus progress per requirement checked by the host. Missing provider usage or host verification stays unknown; repeated passes count once. Cost is a host-reported estimate, not a provider invoice or an account-wide spending cap.

`permissions <name> [--json]` reports access-denial signals observed in failed bot tools without copying raw errors or paths into the bot journal. An SSH authentication rejection is distinct from a local access denial; a macOS `Operation not permitted` or `EACCES` alone cannot establish TCC as the cause. Diagnose it under the bot's actual process identity against the owner-designated path or SSH host, checking OS consent and filesystem/remote permissions separately. An omp standing approval only answers an exact omp confirmation and never grants TCC or SSH access. A report with no observations does not prove permission.

`rm` refuses without `--yes`. It deletes the bot's records and, for a `--repo` bot, removes its worktree.

`pause <name>` holds due wakes and ends an active run at its next turn boundary; `resume <name>` releases them and resumes open task history. `stop <name>` aborts the active turn without restarting its todo continuation. `steer <name> <text>` (or `--prompt-file <path>`) durably binds the steer to a named later wake; a running bot's pending steer outranks normal wakes. `--request-id <id>` makes retry idempotent and rejects changed text. `steers <name>` shows the task and its wake's `queued`, `delivered`, `unattempted`, `rejected`, or `uncertain` delivery state. An uncertain attempt may have reached the child: reconcile effects before sending a new request ID.

`wake <name> <prompt> --priority urgent` puts an urgent wake before normal work. If a bot has open todos, its current turn finishes, its task stays in the durable record, the urgent wake runs in a fresh child without replaying the old task, then the old task resumes before other normal wakes. Urgent wakes do not abort in-flight tools.

`wait <name> --until running|idle|done --timeout 2m` blocks for a state change or a run ending after the command starts. `--until done --wake-id <id>` also reads an end that was recorded before the waiter started. The response includes the actual terminal `status` (and reason/error); a completed wait is **not** proof the run or objective succeeded. It fails on timeout or bot removal. Durations accept `ms`, `s` and `m`.

### Autonomy

A bot's `autonomy` is `full` (the default; bots created before the field existed are full) or `supervised`.

Every supervisor run appends an unattended directive to the child's system prompt (`--append-system-prompt`, which replaces any discovered `APPEND_SYSTEM.md` for that run), followed by the bot's memory. It tells the agent it runs unattended as that bot; that you granted it authority at creation for its role within the linked budget envelope; that this envelope **is** the budget decision rules such as `AGENTS.md` ask for, so it proceeds without asking; that it never ends a run to ask you, but picks the conservative or standard option, records the decision and its rationale in a memory note and in the final summary, and continues; and that it stops only when done, blocked by its tools, or refused by the budget gate.

With `full` autonomy, the supervisor answers the child's UI requests itself (auto-review): a confirm is answered yes; a select takes the recommended option (the initial selection, or the option containing "recommended"), else the first; an ask takes the recommended option of each question, else the first. Each decision is journaled as `approval_end` with `by: "auto-review"` and `auto: true`; no inbox item is created. With `supervised`, these go to the [inbox](#inbox) as before.

### Memory

Memory is a small store of entries the bot gets as context on each run. Entries are `fact` (a keyed value; adding the same `--key` replaces it), `note` or `link`, and record where they came from (owner, run, …).

```
omp bot memory reviewer                      # same as `list`
omp bot memory reviewer context              # the block injected into runs
omp bot memory reviewer add --kind fact --key ci --text 'CI runs on GitHub Actions'
omp bot memory reviewer add --kind note --text 'Skip draft PRs'
omp bot memory reviewer edit <id> --text 'Skip draft and WIP PRs'
omp bot memory reviewer rm <id>
```

Limits: 200 entries per bot (the oldest is evicted past that), 2000 characters per entry, and about 8000 characters of memory in the run context.

### Artifacts

Artifacts are named, versioned outputs a bot keeps (reports, plans, drafts). Every write adds a version with its provenance (the run that produced it).

```
omp bot artifacts reviewer
omp bot artifacts reviewer show weekly-report
omp bot artifacts reviewer show weekly-report --version 2
```

`show` prints the current version's content; `--json` prints its metadata instead.

### Workspace

With `--repo`, `create` runs `git worktree add` on a new branch `bot/<name>` in `~/.omp/bots/<id>/workspace`, and the bot works there, never in your checkout. If the worktree cannot be created, the bot is not created. `rm` removes the worktree again. Without `--repo` the bot works directly in `--cwd`.

### Wakes

A wake is a queued prompt with a due time. Each run of a bot is the delivery of one wake, resuming the bot's session.

```
omp bot wake reviewer 'check the new PRs'
omp bot wake reviewer 'post the summary' --in 2h
omp bot wake reviewer --prompt-file ./review-brief.md
omp bot wake reviewer 'finish the checked objective' --requirements-file ./acceptance.json --request-id checked-1
omp bot wake reviewer 'post the summary' --at 1797000000000 --request-id summary-1
omp bot run-now reviewer 'check the new PRs'
omp bot run-now reviewer --prompt-file ./review-brief.md
omp bot wakes            # pending and delivering wakes of every bot
omp bot wakes reviewer --all
omp bot wake-cancel <wakeId> [--bot reviewer]
omp bot wake-retime <wakeId> --in 10m      # or --at <epoch ms>; reorders delivery
```

- `--in` takes `30s`, `15m`, `2h`, `1d` or plain milliseconds; `--at` takes epoch milliseconds.
- `--request-id` makes the wake idempotent: queuing the same id again does not add a second wake.
- `wake-cancel` cancels a pending wake and journals `wake_cancelled` for the bot; a wake that is delivering or already delivered is refused with an error. `wake-retime` moves a pending wake (journals `wake_retimed`); `--bot` also checks the wake belongs to that bot.
- The queue stores `--prompt-file` contents when you enqueue, so the source file may be removed later. The durable task record keeps open wake and steering history for fresh runs and checkpoints unfinished child todos observed by the host; a fresh child cannot silently erase them. Completed legacy runs close delivered tasks but are reported as `objectiveStatus: unverified`. Paused or interrupted runs retain open tasks.
- `--requirements-file` reads a nonempty JSON array of `{ "id": "R1", "check": "test -f output.txt" }` at admission and copies the owner's exact checks into the durable wake and task record. IDs must be distinct. The host runs each check from the bot workspace after a complete final reply; an absent reply, a missing task record, or any failing check leaves the objective incomplete and the task open. `run_end.objectiveStatus` is `verified` only when every delivered task has passing host-owned criteria. An idempotent `--request-id` cannot replace previously declared criteria. Commands are executed locally by the host, so supply read-only checks; a bot workspace is not an OS security boundary.
- `wake`, `run-now` and `steer` also accept `--prompt-file -` to read a prompt from standard input.
- A fresh child publishes its endpoint a moment after it starts; the supervisor polls `status` for up to 60 s before the first delivery, and only then falls back to a `retry` run end.
- When an unfinished run hits its in-session continuation limit with unblocked todos, the supervisor queues a durable, idempotent resume wake (up to three automatic runs) and includes its `resumeWakeId` in `run_end`. A restart retains the chain depth. It will **not** automatically replay a run that used a potentially effectful tool, has blocked/abandoned or unreadable todos, was owner-stopped, awaits approval, or hit the budget gate; the open task remains for reconciliation or the named owner event. The shared workflow budget still gates every resumed model request.
  A resumed run that completes none of the todos carried from its preceding wake stops incomplete instead of scheduling another no-progress wake. A new todo alongside unchanged carried work does not count as progress.
- `run-now` queues a wake due now and tells you if no supervisor is running to deliver it.

### Routines

A routine creates wakes on a schedule or on an event. Under `full` autonomy `routine-add` creates the routine directly, without `--approval`; the routine records `approvedBy`: `owner` when you run the command, `auto-review` when a bot runs it (`OMP_BOT_ID` set). A `supervised` bot's routines need your approval before they exist:

```
omp bot routine-add reviewer triage --prompt 'triage new issues' --every 15m
```

The first call does not create anything: it opens a `routine` inbox item describing the routine, prints its id and exits with code **3**. Approve it, then rerun the same command with `--approval`:

```
omp bot approve <itemId>
omp bot routine-add reviewer triage --prompt 'triage new issues' --every 15m --approval <itemId>
```

The approval request expires after 24 hours.

Exactly one schedule:

| Flag | Fires |
|---|---|
| `--every 15m` | On an interval (`30s`, `15m`, `2h`, `1d` or milliseconds) |
| `--cron '<expr>'` | On a cron expression |
| `--file <path>` | When the file changes |
| `--git <repo> [--branch b]` | On a push to the repo (optionally one branch) |
| `--webhook <name>` | On `POST /hooks/<bot>/<name>` through the [HTTP adapter](#http-adapter) |
| `--message [from]` | When the bot receives a message (optionally only from one sender) |

Other options:

- `--catch-up run_once|skip|run_all` decides what happens to fire times missed while no supervisor ran. `run_once` (default) runs the latest and marks the rest missed; `skip` marks all missed; `run_all` runs them, at most `--catch-up-max n` (default 10) of the most recent.
- `--effects a,b` lists the effects the routine's runs are allowed.
- `--budget n` sets a per-run budget.
- `--goal` makes the routine drive a long-running goal (see below).

Manage routines:

```
omp bot routine-list [bot]
omp bot routine-pause reviewer triage
omp bot routine-resume reviewer triage
omp bot routine-rm reviewer triage
```

A bot can have at most 50 routines.

### Goals across restarts

A bot's long-running goal (its objective, status, budget used and last checkpoint) is stored in `~/.omp/bots/<id>/goal.json`. When the supervisor starts, every bot with an `active` goal gets a resume wake that carries the objective and the last checkpoint, so work continues after a reboot or a supervisor restart. Resume wakes are keyed by goal and checkpoint, so a restart never queues the same resume twice.

### The supervisor

Wakes are delivered only while a supervisor runs. It takes due wakes and, per bot, starts `omp --mode rpc` in the bot's workspace resuming its session with the bot endpoint on, then delivers each wake through that endpoint as a queued prompt keyed by the wake's request id, so a retry never runs it twice. Confirmations the run asks for are answered by auto-review (full autonomy) or from the bot's inbox (supervised). One run per bot at a time, at most 2 runs overall; an idle child is closed after 5 minutes.

```
omp bot serve                 # foreground, until Ctrl-C
omp bot serve --daemon        # as a persistent unit of the omp daemon
omp bot install               # macOS: launchd user agent that runs `omp bot serve`
omp bot uninstall
omp bot supervisor-status
```

- `install` writes a launchd user agent (`dev.ohmypi.omp.bot-supervisor`) that starts `omp bot serve` at login and logs to `~/.omp/bots/supervisor.log`. It is macOS-only; elsewhere run `omp bot serve` under your own service manager.
- `supervisor-status` shows whether a supervisor runs, its pid, mode, children and last heartbeat, and whether the launchd agent is installed.

#### Crashes

If a child exits or the supervisor restarts after a prompt might have reached the child, the run is recorded as interrupted and never automatically redelivered. An owner steer is retried under its existing wake ID only when a durable protocol marker proves the host had not yet attempted to send its prompt; older deliveries and post-attempt outcomes remain uncertain. Inspect `omp bot steers <name>` and the audit before deciding whether a new owner request is safe.

#### Takeover and handback

```
omp bot takeover reviewer
omp bot takeover reviewer --no-attach
omp bot handback reviewer
```

`takeover` pauses unattended work for the bot (the supervisor closes its child) and opens the bot's session in your terminal, in its workspace. When you quit, the bot is handed back automatically. With `--no-attach` it only pauses and prints the `omp --resume` command to use; run `handback` when you are done.

### Inbox

Anything that needs your decision lands in the bot's inbox: routine approvals, confirmations a run asks for, and budget pauses.

```
omp bot approvals                  # live session approvals plus pending inbox items of every bot
omp bot approvals --bot reviewer --all
omp bot approve <itemId>
omp bot deny <itemId>
omp bot approve <itemId> --remember  # only an exact, untruncated owner confirmation
omp bot grants reviewer --json        # inspect persisted scopes
omp bot grant-rm reviewer <grantId>    # revoke one scope
```

`approvals` is one list: approvals open in a reachable live session plus the persisted inbox items, which show with kind `bot:<kind>` (for example `bot:routine`, `bot:budget`). Without a live session it lists the inbox alone. Each decision is recorded once, in the inbox, and journaled.

- Every item has an expiry (24 hours for approvals from runs and routines, 7 days for budget items). An item that expires is recorded as `timeout` and treated as denied.
- The first decision wins; `approve`/`deny` exit 1 if the item was already decided otherwise. `--by <name>` records who decided (default `owner`).
- An extension's `bot_request` hook can decide an item as it opens (`allow` approves, `deny` denies); `ask` or no answer leaves it for you.

`--remember` is allowed only for a pending `confirm` inbox item approved by the owner, with an untruncated title and effect. It reuses only the same bot, exact confirmation title and complete effect string across fresh sessions; changed targets, actions or arguments need a new owner decision. Revoke via `grant-rm`. A matching confirmation records `approval_end` with its originating grant; a denied confirmation records `permission_denied` with `gate: omp_approval` and inbox evidence. These are omp confirmation scopes, **not** macOS TCC, SSH, owner-policy, or filesystem-isolation grants. Prompt equality alone cannot authenticate a tool's actual side effects; do not grant a broad or dynamic action based on a generic prompt.

### Budgets

Link a bot to a workflow budget envelope with `omp bot create … --workflow <id>` (see [Workflow budgets](../../../docs/budgets.md)). Before each run the supervisor checks the envelope. If admission refuses the run, no run starts. Under `full` autonomy the bot is set to `paused` with a `pausedReason`, its journal records `budget_stop` (`workflowId`, `reason`), and no inbox item is created; raise the envelope and run `omp bot handback <bot>` to resume (this clears the reason). A `supervised` bot is set to `paused`, its journal records `budget_pause`, and a `budget` inbox item asks to raise the envelope (by default to double the current ceiling) and resume. Approving it raises the envelope and resumes the bot.

### Working together

```
omp bot send reviewer writer 'PR #42 needs release notes' --artifact report.md
omp bot group-create release reviewer writer tester
omp bot group-send release reviewer 'release branch is green' --artifact a.md,b.md
```

- `send <from> <to> <text>` hands off a message (up to 16,000 characters, plus artifact references) by queuing one `message` wake for the recipient. The handoff is journaled on both sides.
- A group holds 2–6 distinct bots. `group-send` hands off to every member except the sender.
- From a live omp session, IRC reaches bots too: a message to `agent://<bot>` (name or id) becomes a handoff wake for that bot. Bot receivers are attached when the session starts, so a bot created later is reachable from sessions started after it.

### Watching bots

```
omp bot bots
omp bot events --bot reviewer
omp bot events --follow --bot reviewer
```

`bots` shows the workflow budget's **settled** and **reserved** amounts separately from the bot's reported run stats and tokens. `bots --json` exposes the session-stat totals under `usage`. Each `run_end` records its available session stats as `usage` and `sessionUsage`, and the first provider request's prompt tokens (including cache read/write) as `startupContextTokens` when the provider reports them. Interrupted runs without stats leave usage unknown, not zero. The bot's journal total need not equal settled charges; `audit` reconciles ledger operations to tagged runs. `events --bot` reads the running bot's session journal; bot-level events appear there with `botId` in their ids. A bot that is not running has no live session; use `audit` for its history.

#### Todo freshness

While a run is in flight the supervisor reads the bot's journal. When the bot finishes work — a `git commit`, a write that ticks a card under `.omp/tasks`, a subagent or background job ending — and its todos have not changed since the previous such signal (and no `todos` update follows in the same step), the supervisor steers the running turn with "Update your todo panel now: mark finished items done and the next one in progress, before continuing." It uses `queue_prompt` with `mode: "steer"`, delivered at the next tool boundary, and journals `todo_steer`. At most one steer per signal.

At run end, blocked or abandoned todos produce an `incomplete` result, not a completed wake. Todos observed unfinished during the run cannot be removed to manufacture completion: the supervisor asks the bot to restore missing items, then reports them as incomplete if they remain missing at the continuation limit. An unavailable todo endpoint likewise cannot certify completion.

#### Per-bot $10 cap and frugal policy

Every bot is capped at $10 for its lifetime by default: `create` without `--budget`/`--workflow` creates a `bot-<name>` envelope of $10, and `--budget` above $10 is refused unless you also pass `--allow-over-cap`. The cap covers every run and every subagent: the supervisor starts the bot's child with `OMP_BOT_WORKFLOW_ID`, so its session links to the envelope and its subagents inherit the link. (Before this, a bot's runs were not charged to its envelope.) When the cap would be crossed the supervisor stops the bot cleanly (`budget_stop`). Bots that had no envelope are migrated onto $10 envelopes when the supervisor next ticks. `rm` closes the envelope that `create` (or the migration) made for the bot, journaling `envelope_closed`, so the name can be created again; an envelope shared through `--workflow` is never closed. Bots are `frugal` unless you set `--policy standard` (`create`/`set`): the directive tells them to spend the minimum the task needs and never to use up the balance, and the row shows `frugal · $0.31 of $5`.

#### Bot notifications

You do not need a watcher. Every open interactive session shows each bot event once as a chat notice (`Durable bot costbot finished · 3 commits · $4.12`, `Durable bot costbot paused: budget`, `… interrupted: …`, `… needs approval: …`) and a short badge on the bot's row, and sends the agent a compact message (bot, status, cost, first line of the final text, `/bots <name>`) that wakes an idle agent. Turn the agent message off with `bots.notifyAgent` (default true); the notice stays. Events come from the bot journal the supervisor already writes. Each session keeps a cursor (journal sequence per bot) in a `bot_notifications` session entry: a new session starts at now, and a resumed, restored or restarted one delivers what it missed while closed exactly once, collapsed per bot; a crash between delivery and the cursor save redelivers (at-least-once). **Agents should rely on this, not on `events --follow` loops or background watcher jobs, which die on restart.** With no bots nothing is read.

An aborted bot turn does not restart because of open todos. Its wake is terminal, and its run, notice and panel say `stopped by owner`, not failed or completed.

#### Durable bots panel sub-lines

Under each bot row the panel draws a tree of sub-lines (each section skipped when empty): current activity (`▸ bash  bun test  · 42s`, the latest message, or `starting…`), one warning line (old build, silent N min, a long tool, a question asked, failing checks, tool errors/retries, a required skill not loaded, waiting approval/budget/endpoint), todos, specs (`§ name · status · cards x/y`), the cost ledger and project ledger, subagents nested under their parent, background jobs, wake queue and routines, workspace (`⌂ branch · dirty · ↑ahead · last commit`), `✦ skills · model · ctx N%`, watchers (`👁`, from the endpoint `clients` op: `events --follow` sends its pid and argv) and pending approvals/handoffs. Past 6 lines it folds to `… n more (/bots <name>)`; `/bots <name>` shows everything. `create`/`set` take `--skills a,b` (required skills the directive tells the bot to read first) and `--spec path` (specs shown in the panel). Git, ledgers and specs are read-only and cached for 5 seconds.

#### Durable bots panel

While any bot exists, the interactive TUI shows a **Durable bots** section under the Subagents one: `Durable bots · N running`, then one row per bot with its state icon, the current run's elapsed time, tokens and cost (its session tree's total now minus its total when the run started, subagents included; labelled `session` when no start total is recorded), its cumulative cost against its budget envelope (`$0.42 / $5.00`), todo progress (`3/7 todos`), task progress when the run has a `.omp/tasks` file (`cards 4/6 · 8 commits`: cards ticked in the file its prompt names or it last wrote, commits since the run started; ⚠ on the todos when they lag the cards), active subagents, pending approvals and next wake, with its current activity or last result on a second line. Running bots are read live from their bot endpoint (`status`). `Ctrl+O` (`app.tools.expand`, rebindable) shows or folds this panel and the Subagents panel together, from any focus, alongside its tool-output toggle: folded, each shows only its header line (`Durable bots · N running`); expanded, every row and sub-line. The panels' click expanders flip the same state. Until you press it or click, the list folds to its header when every bot is idle and quiet for 10 minutes; with no bots it draws nothing and costs one directory read every 5 seconds. Click a bot, or run `/bots <name>`, for its detail: recent journal events, todos, subagents, run history with cost and tokens, last result and pending approvals. `/bots` alone lists every bot.

The panel is expanded by default (`display.botsPanel`: `expanded` lists every bot, up to 6; `compact` shows three with an expander and folds when every bot is idle and quiet; `hidden` draws nothing). Ctrl+O and the expander save the choice. Each bot's first sub-line shows its activity or last result, spend against the cap, todos and next wake; a running bot's sub-lines fold at 10. `/status` or Alt+S opens one overview (session cost and budget, open todos, every bot, pending approvals, the last bot notices), and the `glance` status-line segment (default preset) reads `bots 2▶ · $1.20 · 3 todos · 1 approval`. A click on a bot row opens its drill-down; Esc closes it.

### HTTP adapter

An optional local HTTP API for chat relays and web or mobile clients. It is off by default.

```
omp bot adapter-enable [--port N]      # default port 47831
omp bot adapter-disable
omp bot token-add phone --bots reviewer,writer --ops status,send,inbox,decide
omp bot token-add relay --bots '*' --ops list,status
omp bot token-rm phone
```

- The adapter binds `127.0.0.1` only and runs with the supervisor.
- Every request needs `Authorization: Bearer <token>`. A token is shown once at creation and stored hashed. It is scoped to bots (`*` for all) and ops: `list`, `status`, `send`, `inbox`, `decide`, `webhook`.
- Each token is limited to 60 requests per minute (`429` past that). Bodies are JSON, at most 64 KiB. Responses are redacted.

| Endpoint | Op | Body |
|---|---|---|
| `GET /bots` | `list` | |
| `GET /bots/<bot>/status` | `status` | |
| `POST /bots/<bot>/messages` | `send` | `{"text": "...", "requestId": "..."}` |
| `GET /bots/<bot>/inbox` | `inbox` | |
| `POST /inbox/<itemId>` | `decide` | `{"approve": true}` |
| `POST /hooks/<bot>/<name>` | `webhook` | any JSON object; optional `X-Request-Id` header |

`messages` queues a wake (idempotent on `requestId`) and returns `202`. `decide` records the decision as made by `token:<label>`. `hooks` fires the bot's enabled `--webhook <name>` routine.

### Audit

```
omp bot audit reviewer > reviewer-audit.jsonl
omp bot audit reviewer --save
```

`audit` exports the bot's trail as redacted JSONL ordered by time: wakes, approvals, runs, tools, artifacts and spend, from the bot journal, inbox, budget ledger and referenced session/artifact paths (not their content). Each tagged run gets a `budget:run_spend` record with settled provider/catalog cost, session-stat cost, their difference, and open or unpriced operations. A later settlement updates the reconciled export for its original run. `budget:workflow_unattributed` reports charges that cannot safely be assigned to a run (older journals without session IDs, other bots sharing the workflow, or unparented work); it is **not** silently added to any bot's totals. `--save` writes under `~/.omp/bots/<id>/audit/` and applies 90-day/64-MiB retention.

### Files

Everything is under `~/.omp/bots` (inside your omp configuration root). Directories are created `0700` and files `0600`.

```
~/.omp/bots/
  supervisor.json         live supervisor status
  supervisor.log          launchd log
  groups.json
  http-adapter.json       adapter on/off and port
  http-tokens.json        hashed tokens
  <bot id>/
    bot.json              the record
    memory.json
    goal.json
    wakes.jsonl, delivered.jsonl
    routines/
    inbox/<itemId>.json
    artifacts/
    audit/
    workspace/            git worktree for --repo bots
```

Anyone who can read this directory can read your bots' memory and inbox; keep your configuration root private.

### Limits

| What | Limit |
|---|---|
| Bot name | 1–40 of `a-z0-9-` |
| Role | 8 KiB |
| Memory | 200 entries, 2000 characters each |
| Routines | 50 per bot |
| Catch-up (`run_all`) | 10 runs by default (`--catch-up-max`) |
| Concurrent runs | 1 per bot, 2 overall |
| Handoff text | 16,000 characters |
| Group size | 2–6 bots |
| Inbox item | title 200, effect 4000 characters |
| HTTP | 60 requests/minute per token, 64 KiB body |
| Audit retention | 90 days, 64 MiB of exports |

## Maintaining durable bots

The standalone implementation lives in `packages/durable/src/`. `features/<name>/` owns one capability and exposes its public symbols through `index.ts`; feature implementations must not import another feature. Put shared record contracts in `contracts/`, pure helpers in `utils/`, and persistent bot and wake stores in `lib/`. `src/worker.ts` owns the supervisor, `src/panel.ts` assembles the TUI view, and `src/cli/` composes command actions. `src/index.ts` is the public package entry point and action table. Keep cross-feature orchestration in `src/`, not in a feature barrel. Host-specific budget, daemon, IRC, settings, and UI services are bound through durable-owned ports in `packages/coding-agent/src/durable-host.ts`.

Portable unit tests live in `packages/durable/test/`; coding-agent integration and dock rendering tests remain in `packages/coding-agent/test/durable/` and `packages/coding-agent/test/ui/dock/`. Before changing behavior, run affected tests. For a structural change, run `bun run --cwd packages/durable check:types` and `bun run --cwd packages/coding-agent check:types`, then both durable test directories from the repository root.

## Upgrading omp while bots run

Replacing the omp executable is safe while bot runs are active: existing processes keep the old binary until they exit. With `omp bot serve --daemon`, a newer client requests a daemon re-exec; the daemon declines while any unit has work in flight and retries when idle. A launchd-installed supervisor watches the executable, stops accepting new runs when it changes, finishes active runs, exits, and lets launchd start the new build. Repeating `omp bot install` with unchanged settings leaves a loaded supervisor alone; changing launchd settings while it is loaded refuses to interrupt the service. Older installed launchd agents without `OMP_BOT_LAUNCHD=1` need a one-time idle reconfiguration to enable automatic upgrade.

For crash-fix proof, add a `Target probe: <command>` line to the bot's owner-managed role. Each execution must exit successfully **and** print one JSON sample with `"target"` (stable target name), `"generation"` (unique process start identity) and `"crashes"` (cumulative crash-report count). For example, `{"target":"game","generation":"start-123","crashes":7}`. Run `omp bot verify-target --bot <name> --minutes 5` (minimum 3 minutes). The host samples immediately, every 10 seconds and at the window's end, compares each process generation and crash count with the baseline, and journals successful receipts with the command SHA-256, target identity, baseline, sample count and observed times. A replacement process, newly recorded crash, missing structured output, failure or timeout never yields `TARGET VERIFIED`. The owner-supplied command must read crash records that survive a process restart; a healthy replacement by itself is not proof. Tests and synthetic probes cannot certify a real game. Reference the real command's successful receipt before completing a crash-fix todo or card. Without a real owner-approved target probe, keep the game claim unverified.
