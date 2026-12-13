/**
 * `omp bot` record actions: create, set, show, rm, rename, memory, artifacts.
 */
import * as fs from "node:fs/promises";
import { getHostPorts } from "../host-ports";
import { createBotEnvelope, DEFAULT_BOT_CAP_USD } from "../features/budget-control/cap";
import { listArtifacts, readArtifact } from "../features/artifacts/artifacts";
import {
	deleteMemory,
	editMemory,
	listMemory,
	type MemoryKind,
	memoryContext,
	writeMemory,
} from "../features/memory/memory";
import { appendBotEvent, type BotPatch, botBudgetsDir, openBotStore } from "../lib/store";
import {
	type BotAction,
	type BotAutonomy,
	type BotFlags,
	type BotPolicy,
	type BotRecord,
	botAutonomy,
} from "@oh-my-pi/pi-durable/contracts/types";
import { gitWorktreeAdapter } from "../features/workspace/workspace";
import { stateLabel } from "../features/observability/surfaces";
import { defaultBotPanelDeps, loadBotDetail } from "../panel";

const str = (flags: BotFlags, key: string): string | undefined =>
	typeof flags[key] === "string" ? (flags[key] as string) : undefined;

function emit(flags: BotFlags, value: unknown, human: string): void {
	process.stdout.write(flags.json ? `${JSON.stringify(value, null, 2)}\n` : `${human}\n`);
}

function fail(message: string, code = 1): number {
	process.stderr.write(`${message}\n`);
	return code;
}

async function resolve(name: string | undefined): Promise<BotRecord | number> {
	if (!name) return fail("Missing bot name", 2);
	const bot = await openBotStore().get(name);
	return bot ?? fail(`Unknown bot: ${name}`);
}

/** `a, b` → `["a","b"]`; undefined when the flag is absent or empty. */
function list(value: string | undefined): string[] | undefined {
	const items = value
		?.split(",")
		.map(v => v.trim())
		.filter(Boolean);
	return items && items.length > 0 ? items : undefined;
}

function autonomyFlag(flags: BotFlags): BotAutonomy | undefined | string {
	const value = str(flags, "autonomy");
	if (value === undefined || value === "full" || value === "supervised") return value;
	return `Invalid --autonomy: ${value} (use full or supervised)`;
}

function policyFlag(flags: BotFlags): BotPolicy | undefined | string {
	const value = str(flags, "policy");
	if (value === undefined || value === "frugal" || value === "standard") return value;
	return `Invalid --policy: ${value} (use frugal or standard)`;
}

function describeBot(b: BotRecord): string {
	return `${b.name.padEnd(20)} ${b.state.padEnd(16)} ${b.id}  ${b.cwd}`;
}

export const actions: Record<string, BotAction> = {
	"create": {
		summary:
			"Create a bot: omp bot create <name> --role <text> [--repo <git repo> | --cwd <dir>] [--todo-project slug] [--model m] [--thinking t] [--tools a,b] [--workflow id] [--budget <usd>] [--autonomy full|supervised] [--skills a,b] [--spec path,path] [--policy frugal|standard] [--allow-over-cap]",
		async run(args, flags) {
			const [name] = args;
			const role = str(flags, "role");
			if (!name || role === undefined)
				return fail("Usage: omp bot create <name> --role <text> [--repo <path>]", 2);
			const autonomy = autonomyFlag(flags);
			if (autonomy !== undefined && autonomy !== "full" && autonomy !== "supervised") return fail(autonomy, 2);
			const policy = policyFlag(flags);
			if (policy !== undefined && policy !== "frugal" && policy !== "standard") return fail(policy, 2);
			const budgetFlag = str(flags, "budget");
			let budget = budgetFlag === undefined ? undefined : Number(budgetFlag);
			if (budget !== undefined && !(Number.isFinite(budget) && budget > 0))
				return fail(`Invalid --budget: ${budgetFlag} (a positive USD amount)`, 2);
			// B9: no bot runs uncapped. Without its own envelope it gets the $10 default.
			if (budget !== undefined && budget > DEFAULT_BOT_CAP_USD && flags["allow-over-cap"] !== true)
				return fail(
					`--budget ${budget} is above the $${DEFAULT_BOT_CAP_USD} per-bot cap; add --allow-over-cap to raise it deliberately`,
					2,
				);
			if (budget === undefined && str(flags, "workflow") === undefined) budget = DEFAULT_BOT_CAP_USD;
			const repo = str(flags, "repo");
			const store = openBotStore();
			let bot: BotRecord;
			try {
				bot = await store.create({
					name,
					role,
					cwd: repo ? "" : (str(flags, "cwd") ?? process.cwd()),
					repo,
					todoProject: str(flags, "todo-project"),
					model: str(flags, "model"),
					thinking: str(flags, "thinking"),
					toolAllowlist: str(flags, "tools")
						?.split(",")
						.map(t => t.trim())
						.filter(Boolean),
					workflowId: str(flags, "workflow") ?? (budget !== undefined ? `bot-${name}` : undefined),
					policy,
					autonomy,
					skills: list(str(flags, "skills")),
					specs: list(str(flags, "spec")),
				});
			} catch (err) {
				return fail(err instanceof Error ? err.message : String(err));
			}
			if (repo) {
				try {
					const ws = await gitWorktreeAdapter.create({
						botId: bot.id,
						name,
						repo,
						dir: `${store.paths(bot.id).dir}/workspace`,
					});
					bot = await store.update(bot.id, { cwd: ws.cwd }, bot.revision);
				} catch (err) {
					await store.remove(bot.id);
					return fail(`Could not create the worktree: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
			if (budget !== undefined && bot.workflowId) {
				try {
					await createBotEnvelope(bot, bot.workflowId, budget, botBudgetsDir());
					bot = await store.update(bot.id, { ownedEnvelope: bot.workflowId }, bot.revision);
				} catch (err) {
					if (bot.repo) await gitWorktreeAdapter.remove({ cwd: bot.cwd, repo: bot.repo });
					await store.remove(bot.id);
					return fail(`Could not create the budget: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
			emit(flags, bot, `Created ${bot.name} (${bot.id}) in ${bot.cwd}`);
			return 0;
		},
	},
	"set": {
		summary:
			"Change a bot's settings: omp bot set <name> [--cwd path] [--todo-project slug|none] [--model m] [--thinking level] [--restart] [--policy-add text|--policy-rm text] [--autonomy full|supervised] [--role text] [--workflow id] [--skills a,b] [--spec path,path]",
		async run(args, flags) {
			const bot = await resolve(args[0]);
			if (typeof bot === "number") return bot;
			const cwd = str(flags, "cwd");
			if (cwd !== undefined) {
				if (bot.repo) return fail("Cannot change --cwd for a repo-managed bot worktree", 2);
				try {
					if (!(await fs.stat(cwd)).isDirectory()) return fail(`Invalid --cwd: not a directory: ${cwd}`, 2);
				} catch {
					return fail(`Invalid --cwd: directory does not exist: ${cwd}`, 2);
				}
				if (bot.state !== "idle")
					return fail(`Cannot change --cwd while bot is ${bot.state}; stop it and retry`, 1);
			}
			const todoProject = str(flags, "todo-project");
			if (todoProject !== undefined && bot.state !== "idle")
				return fail(`Cannot change --todo-project while bot is ${bot.state}; stop it and retry`, 1);
			const autonomy = autonomyFlag(flags);
			if (autonomy !== undefined && autonomy !== "full" && autonomy !== "supervised") return fail(autonomy, 2);
			const patch: BotPatch = {};
			if (cwd !== undefined) patch.cwd = cwd;
			if (todoProject !== undefined) patch.todoProject = todoProject === "none" ? undefined : todoProject;
			if (autonomy !== undefined) patch.autonomy = autonomy;
			const policy = policyFlag(flags);
			if (policy !== undefined && policy !== "frugal" && policy !== "standard") return fail(policy, 2);
			if (policy !== undefined) patch.policy = policy;
			const sess = str(flags, "session");
			if (sess !== undefined && sess !== "fresh" && sess !== "reuse")
				return fail(`Invalid --session: ${sess} (use fresh or reuse)`, 2);
			if (sess !== undefined) patch.session = sess;
			const cont = str(flags, "max-continue");
			if (cont !== undefined) {
				const n = Number(cont);
				if (!Number.isInteger(n) || n < 0) return fail(`Invalid --max-continue: ${cont} (use a whole number)`, 2);
				patch.maxContinue = n;
			}
			if (str(flags, "skills") !== undefined) patch.skills = list(str(flags, "skills")) ?? [];
			if (str(flags, "spec") !== undefined) patch.specs = list(str(flags, "spec")) ?? [];
			for (const key of ["role", "model", "thinking", "workflow"] as const) {
				const value = str(flags, key);
				if (value === undefined) continue;
				if (key === "workflow") patch.workflowId = value;
				else patch[key] = value;
			}
			if (flags.restart === true) patch.restartGeneration = (bot.restartGeneration ?? 0) + 1;
			const policyAdd = str(flags, "policy-add");
			const policyRm = str(flags, "policy-rm");
			if (policyAdd !== undefined && policyRm !== undefined)
				return fail("Use either --policy-add or --policy-rm, not both", 2);
			if (policyAdd !== undefined || policyRm !== undefined) {
				const text = (policyAdd ?? policyRm)!.trim();
				if (!text) return fail("Standing owner policy must not be empty", 2);
				const current = bot.ownerPolicies ?? [];
				if (policyAdd !== undefined) patch.ownerPolicies = current.includes(text) ? current : [...current, text];
				else {
					if (!current.includes(text)) return fail(`Unknown standing owner policy: ${text}`, 1);
					patch.ownerPolicies = current.filter(item => item !== text);
				}
			}
			if (Object.keys(patch).length === 0)
				return fail(
					"Usage: omp bot set <name> [--cwd path] [--todo-project slug|none] [--autonomy full|supervised] [--role t] [--model m] [--thinking level] [--restart] [--workflow id] [--skills a,b] [--spec path] [--policy frugal|standard] [--policy-add text|--policy-rm text] [--session fresh|reuse] [--max-continue n]",
					2,
				);
			try {
				const next = await openBotStore().update(bot.id, patch, bot.revision);
				emit(flags, next, `Updated ${next.name}: ${Object.keys(patch).join(", ")}`);
				return 0;
			} catch (err) {
				return fail(err instanceof Error ? err.message : String(err));
			}
		},
	},
	"show": {
		summary: "Show a bot with its memory and artifact counts: omp bot show <name> [--json]",
		async run(args, flags) {
			const bot = await resolve(args[0]);
			if (typeof bot === "number") return bot;
			const memory = await listMemory(bot.id);
			const artifacts = await listArtifacts(bot.id);
			const status = (await loadBotDetail(defaultBotPanelDeps(), bot.id))?.row;
			const state = status?.state ?? bot.state;
			const human = [
				describeBot(bot),
				`state: ${status ? stateLabel(status) : bot.state}`,
				`role: ${bot.role}`,
				`autonomy: ${botAutonomy(bot)}`,
				bot.pausedReason ? `paused: ${bot.pausedReason}` : undefined,
				bot.repo ? `repo: ${bot.repo}` : undefined,
				bot.model ? `configured model: ${bot.model}` : undefined,
				status?.runModel ? `run model: ${status.runModel}` : undefined,
				bot.workflowId ? `workflow: ${bot.workflowId}` : undefined,
				bot.sessionFile ? `saved session: ${bot.sessionFile}` : undefined,
				status?.runSessionId ? `run session: ${status.runSessionId}` : undefined,
				`memory: ${memory.length} entries, artifacts: ${artifacts.length}`,
			]
				.filter(Boolean)
				.join("\n");
			emit(
				flags,
				{
					bot,
					state,
					...(status?.waitingReason ? { waitingReason: status.waitingReason } : {}),
					...(status?.runSessionId ? { runSessionId: status.runSessionId } : {}),
					...(status?.runModel ? { runModel: status.runModel } : {}),
					memory: memory.length,
					artifacts: artifacts.length,
				},
				human,
			);
			return 0;
		},
	},
	"rm": {
		summary: "Delete a bot, its records and its worktree: omp bot rm <name> --yes",
		async run(args, flags) {
			const bot = await resolve(args[0]);
			if (typeof bot === "number") return bot;
			if (!flags.yes) {
				return fail(
					`This deletes ${bot.name}'s records${bot.repo ? " and its worktree" : ""}; rerun with --yes`,
					2,
				);
			}
			if (bot.repo) await gitWorktreeAdapter.remove({ cwd: bot.cwd, repo: bot.repo });
			// Only the envelope this bot's creation made: a shared --workflow envelope stays open.
			let closed: string | undefined;
			if (bot.ownedEnvelope && bot.ownedEnvelope === bot.workflowId) {
				try {
					await getHostPorts().closeEnvelope(bot.ownedEnvelope, botBudgetsDir());
					closed = bot.ownedEnvelope;
					await appendBotEvent(bot.id, "envelope_closed", { workflowId: closed, reason: "bot removed" });
				} catch (err) {
					process.stderr.write(
						`Could not close ${bot.ownedEnvelope}: ${err instanceof Error ? err.message : String(err)}\n`,
					);
				}
			}
			await openBotStore().remove(bot.id);
			emit(
				flags,
				{ removed: bot.id, ...(closed ? { closedEnvelope: closed } : {}) },
				`Removed ${bot.name}${closed ? ` and closed budget ${closed}` : ""}`,
			);
			return 0;
		},
	},
	"rename": {
		summary: "Rename a bot: omp bot rename <name> <new-name>",
		async run(args, flags) {
			const bot = await resolve(args[0]);
			if (typeof bot === "number") return bot;
			if (!args[1]) return fail("Usage: omp bot rename <name> <new-name>", 2);
			try {
				const next = await openBotStore().update(bot.id, { name: args[1] }, bot.revision);
				emit(flags, next, `Renamed ${bot.name} to ${next.name}`);
				return 0;
			} catch (err) {
				return fail(err instanceof Error ? err.message : String(err));
			}
		},
	},
	memory: {
		summary:
			"Inspect or edit a bot's memory: omp bot memory <name> [list | context | add --kind fact|note|link [--key k] --text t | edit <id> --text t | rm <id>]",
		async run(args, flags) {
			const bot = await resolve(args[0]);
			if (typeof bot === "number") return bot;
			const [, sub = "list", id] = args;
			try {
				switch (sub) {
					case "list": {
						const entries = await listMemory(bot.id);
						const human = entries
							.map(e => {
								const source = e.source.ref ? `${e.source.kind}:${e.source.ref}` : e.source.kind;
								const label = e.key ? `${e.kind} ${e.key}` : e.kind;
								return `${e.id}  [${label}] ${e.text}  (${source}, ${new Date(e.updatedAt).toISOString()})`;
							})
							.join("\n");
						emit(flags, entries, human || "No memory");
						return 0;
					}
					case "context": {
						const block = await memoryContext(bot.id);
						emit(flags, { context: block }, block || "No memory");
						return 0;
					}
					case "add": {
						const kind = (str(flags, "kind") ?? "note") as MemoryKind;
						const text = str(flags, "text");
						if (!["fact", "note", "link"].includes(kind) || text === undefined) {
							return fail("Usage: omp bot memory <name> add --kind fact|note|link [--key k] --text t", 2);
						}
						const entry = await writeMemory(bot.id, {
							kind,
							key: str(flags, "key"),
							text,
							source: { kind: "owner" },
						});
						emit(flags, entry, `Added ${entry.id}`);
						return 0;
					}
					case "edit": {
						const text = str(flags, "text");
						if (!id || text === undefined)
							return fail("Usage: omp bot memory <name> edit <id> --text t", 2);
						const entry = await editMemory(bot.id, id, text);
						emit(flags, entry, `Edited ${entry.id}`);
						return 0;
					}
					case "rm": {
						if (!id) return fail("Usage: omp bot memory <name> rm <id>", 2);
						await deleteMemory(bot.id, id);
						emit(flags, { removed: id }, `Removed ${id}`);
						return 0;
					}
					default:
						return fail(`Unknown memory action: ${sub}`, 2);
				}
			} catch (err) {
				return fail(err instanceof Error ? err.message : String(err));
			}
		},
	},
	artifacts: {
		summary: "List a bot's artifacts or print one: omp bot artifacts <name> [show <artifact> [--version n]]",
		async run(args, flags) {
			const bot = await resolve(args[0]);
			if (typeof bot === "number") return bot;
			if (args[1] === "show") {
				if (!args[2]) return fail("Usage: omp bot artifacts <name> show <artifact> [--version n]", 2);
				const v = str(flags, "version");
				try {
					const found = await readArtifact(bot.id, args[2], v === undefined ? undefined : Number(v));
					if (flags.json) emit(flags, { meta: found.meta, version: found.version }, "");
					else process.stdout.write(found.content);
					return 0;
				} catch (err) {
					return fail(err instanceof Error ? err.message : String(err));
				}
			}
			const list = await listArtifacts(bot.id);
			const human = list
				.map(a => {
					const cur = a.versions.find(v => v.version === a.current);
					const prov = cur?.provenance.runId ? ` run ${cur.provenance.runId}` : "";
					return `${a.name}  v${a.current} (${a.versions.length} versions)${prov}`;
				})
				.join("\n");
			emit(flags, list, human || "No artifacts");
			return 0;
		},
	},
};
