/**
 * `omp bot` actions for agent-to-agent work, activity surfaces, bot waits and the HTTP adapter (D10, D12, D13).
 */
import * as path from "node:path";
import { getHostPorts } from "../host-ports";
import { type ArtifactRef, type CollabDeps, createGroup, groupSend, sendHandoff } from "../features/collaboration/collab";
import { botHost } from "../features/runtime/hosts";
import { pending } from "../features/inbox/inbox";
import { ownerBlockedTodos } from "../features/todo-matrix/owner-todos";
import { addToken, HTTP_OPS, removeToken, setAdapterEnabled } from "../features/transport/http-adapter";
import { appendBotEvent, botsRoot, openBotStore, readBotEvents } from "../lib/store";
import { nextCronFire, openRoutineStore } from "../features/scheduling/routines";
import { formatStatusRow, nextRoutineFire, type SurfaceDeps, statusRows } from "../features/observability/surfaces";
import { botEfficiency } from "../features/observability/usage";
import type { BotAction, BotFlags } from "@oh-my-pi/pi-durable/contracts/types";
import { shellCrashProbe, verifyCrashTarget } from "@oh-my-pi/pi-durable/features/target-verification/target-verification";
import { permissionDiagnoses } from "../features/approvals/permission-diagnosis";
import { parseWaitDuration, waitForBot } from "../features/wait/wait-for-bot";
import { openWakeQueue } from "@oh-my-pi/pi-durable/lib/wakes";

/** Collab dependencies against the real store and wake queue. */
export function defaultCollabDeps(root: string = botsRoot()): CollabDeps {
	const store = openBotStore(root);
	const queue = openWakeQueue({ root });
	return {
		getBot: id => store.get(id),
		enqueueWake: (botId, input) => queue.enqueueWake(botId, input),
		appendBotEvent: (botId, type, data) => appendBotEvent(botId, type, data, { root }),
		groupsFile: path.join(root, "groups.json"),
		now: Date.now,
		newId: () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
	};
}

/** Surface dependencies against the real store, wake queue, journal and budget envelopes. */
export function defaultSurfaceDeps(root: string = botsRoot()): SurfaceDeps {
	const store = openBotStore(root);
	const queue = openWakeQueue({ root });
	return {
		listBots: () => store.list(),
		pendingWakes: id => queue.list(id),
		readEvents: (id, limit) => readBotEvents(id, { root, limit }),
		budget: workflowId => getHostPorts().budgetSnapshot(workflowId),
		nextRoutineFire: id =>
			nextRoutineFire(openRoutineStore({ root, queue }).listRoutines(id), queue.list(id), Date.now(), nextCronFire),
		approvals: async id => (await pending(id, { root })).length,
		ownerTodos: bot => ownerBlockedTodos(bot),
		jobs: async id => {
			const host = await botHost(id, root);
			if (!host) return 0;
			try {
				const result = await getHostPorts().requestBot({ op: "jobs" }, { pid: host.pid });
				const jobs =
					result.ok && result.value && typeof result.value === "object"
						? (result.value as { jobs?: unknown }).jobs
						: undefined;
				return Array.isArray(jobs) ? jobs.filter(j => (j as { status?: unknown })?.status === "running").length : 0;
			} catch {
				return 0;
			}
		},
	};
}

function list(flag: BotFlags[string]): string[] {
	return typeof flag === "string"
		? flag
				.split(",")
				.map(s => s.trim())
				.filter(Boolean)
		: [];
}

function artifacts(flags: BotFlags): ArtifactRef[] {
	return list(flags.artifact).map(p => ({ path: p }));
}

function fail(message: string): number {
	process.stderr.write(`${message}\n`);
	return 1;
}

async function guarded(fn: () => Promise<number>): Promise<number> {
	try {
		return await fn();
	} catch (err) {
		return fail(err instanceof Error ? err.message : String(err));
	}
}

function print(flags: BotFlags, value: unknown, human: string): number {
	process.stdout.write(`${flags.json ? JSON.stringify(value, null, 2) : human}\n`);
	return 0;
}
async function waitForBotAction(args: string[], flags: BotFlags): Promise<number> {
	const [name] = args;
	const until = flags.until;
	const timeoutText = flags.timeout;
	const wakeId = flags["wake-id"];
	if (!name || (until !== "running" && until !== "idle" && until !== "done") || typeof timeoutText !== "string")
		return fail("Usage: omp bot wait <name> --until running|idle|done --timeout <duration> [--wake-id <id>]");
	if (wakeId !== undefined && (until !== "done" || typeof wakeId !== "string" || !wakeId.trim()))
		return fail("--wake-id requires --until done and a nonempty wake id");
	const timeoutMs = parseWaitDuration(timeoutText);
	if (!timeoutMs) return fail(`Invalid timeout duration: ${timeoutText}`);
	const root = botsRoot();
	const reached = await waitForBot(name, until, timeoutMs, wakeId, root, async id =>
		(await statusRows(defaultSurfaceDeps(root))).find(candidate => candidate.id === id)?.state);
	return print(
		flags,
		{ name, until, ...reached },
		until === "done"
			? `Bot ${name} run ${reached.wakeId ?? wakeId ?? "(unknown)"} ended ${reached.status}${reached.error || reached.reason ? `: ${reached.error ?? reached.reason}` : ""}`
			: `Bot ${name} reached ${until}`,
	);
}

export const actions: Record<string, BotAction> = {
	wait: {
		summary:
			"Wait for a bot state or completed run: omp bot wait <name> --until running|idle|done --timeout <duration> [--wake-id <id>]",
		run: (args, flags) => guarded(() => waitForBotAction(args, flags)),
	},
	"verify-target": {
		summary: "Probe the bot's owner-declared process generation and crash baseline: verify-target --bot <name> [--minutes 5]",
		run: (_args, flags) => guarded(async () => {
			const name = flags.bot;
			const minutes = flags.minutes === undefined ? 5 : Number(flags.minutes);
			if (typeof name !== "string" || !Number.isSafeInteger(minutes) || minutes < 3)
				return fail("Usage: omp bot verify-target --bot <name> [--minutes <integer >= 3>]");
			const bot = await openBotStore().get(name);
			if (!bot) return fail(`Unknown bot: ${name}`);
			const command = /^Target probe:\s*(.+)$/im.exec(bot.role)?.[1];
			if (!command) return fail(`Bot ${name} has no owner-declared Target probe: command in its role`);
			const result = await verifyCrashTarget(command, minutes * 60_000, {
				now: Date.now,
				wait: ms => Bun.sleep(ms),
				probe: shellCrashProbe,
			});
			await appendBotEvent(bot.id, "target_verified", { verified: true, ...result });
			return print(flags, { verified: true, ...result },
				`TARGET VERIFIED target=${result.target} checks=${result.checks} observedMs=${result.observedMs}`);
		}),
	},
	bots: {
		summary: "List bots with state, next wake, budget and last result",
		run: (_args, flags) =>
			guarded(async () => {
				const rows = await statusRows(defaultSurfaceDeps());
				return print(flags, rows, rows.length ? rows.map(formatStatusRow).join("\n") : "No bots.");
			}),
	},
	efficiency: {
		summary: "Report full-journal context, cache and host-verified requirement cost for one bot",
		run: (args, flags) =>
			guarded(async () => {
				const name = args[0];
				if (!name || args.length !== 1) return fail("Usage: omp bot efficiency <name> [--json]");
				const bot = await openBotStore().get(name);
				if (!bot) return fail(`Unknown bot: ${name}`);
				const report = botEfficiency(await readBotEvents(bot.id));
				const latest = report.runs.at(-1);
				const costPerRequirement = report.costPerVerifiedRequirementUsd;
				return print(
					flags,
					{ name: bot.name, ...report },
					[
						report.runs.length
							? `${bot.name}: reported run cost $${report.measuredCostUsd.toFixed(2)} (${report.costComplete ? "all recorded runs priced" : "partial; unpriced runs"})`
							: `${bot.name}: no recorded runs`,
						`host-verified requirements: ${report.requirementsVerified ?? "unknown"}${report.requirementsDeclared !== undefined ? `/${report.requirementsDeclared}` : ""}`,
						`cost per verified requirement: ${costPerRequirement === undefined ? "unknown" : `$${costPerRequirement.toFixed(2)}`}`,
						latest
							? `last run: startup context ${latest.startupContextTokens ?? "unknown"} tokens, cached input ${latest.cachedInputTokens ?? "unknown"} tokens${latest.cacheReadShare === undefined ? "" : ` (${(latest.cacheReadShare * 100).toFixed(1)}% cache read)`}`
							: "last run: none",
					].join("\n"),
				);
			}),
	},
	permissions: {
		summary:
			"Show observed access denials and the host-level probes needed to distinguish TCC, filesystem and SSH permissions",
		run: (args, flags) =>
			guarded(async () => {
				if (args.length !== 1) return fail("Usage: omp bot permissions <name> [--json]");
				const bot = await openBotStore().get(args[0]!);
				if (!bot) return fail(`Unknown bot: ${args[0]}`);
				const diagnoses = permissionDiagnoses(await readBotEvents(bot.id));
				return print(
					flags,
					{ name: bot.name, diagnoses },
					diagnoses.length
						? diagnoses.map(item => `${item.gate} (${item.tool}): ${item.evidence}. ${item.probe}`).join("\n")
						: `No observed OS/SSH access denials for ${bot.name}; absence of evidence is not permission.`,
				);
			}),
	},
	send: {
		summary: "Hand off a message to a bot: send <from> <to> <text> [--artifact a,b]",
		run: (args, flags) =>
			guarded(async () => {
				const [from, to, ...rest] = args;
				if (!from || !to || rest.length === 0)
					return fail("Usage: omp bot send <from> <to> <text> [--artifact a,b]");
				const { handoff, wake } = await sendHandoff(defaultCollabDeps(), {
					from,
					to,
					text: rest.join(" "),
					artifacts: artifacts(flags),
				});
				return print(
					flags,
					{ handoff, wakeId: wake.id },
					`Handoff ${handoff.id} → ${handoff.to} (wake ${wake.id})`,
				);
			}),
	},
	"group-create": {
		summary: "Create a group of 2–6 bots: group-create <name> <bot>...",
		run: (args, flags) =>
			guarded(async () => {
				const [name, ...members] = args;
				if (!name) return fail("Usage: omp bot group-create <name> <bot>...");
				const group = await createGroup(defaultCollabDeps(), name, members);
				return print(flags, group, `Group ${group.name} (${group.id}): ${group.members.join(", ")}`);
			}),
	},
	"group-send": {
		summary: "Hand off to every other group member: group-send <group> <from> <text> [--artifact a,b]",
		run: (args, flags) =>
			guarded(async () => {
				const [group, from, ...rest] = args;
				if (!group || !from || rest.length === 0)
					return fail("Usage: omp bot group-send <group> <from> <text> [--artifact a,b]");
				const sent = await groupSend(defaultCollabDeps(), {
					group,
					from,
					text: rest.join(" "),
					artifacts: artifacts(flags),
				});
				return print(flags, sent, `Handed off to ${sent.map(h => h.to).join(", ")}`);
			}),
	},
	"adapter-enable": {
		summary: "Enable the local HTTP adapter (127.0.0.1): adapter-enable [--port N]",
		run: (_args, flags) =>
			guarded(async () => {
				const port = typeof flags.port === "string" ? Number.parseInt(flags.port, 10) : undefined;
				const config = await setAdapterEnabled(botsRoot(), true, port);
				return print(flags, config, `HTTP adapter enabled on 127.0.0.1:${config.port}`);
			}),
	},
	"adapter-disable": {
		summary: "Disable the local HTTP adapter",
		run: (_args, flags) =>
			guarded(async () => {
				const config = await setAdapterEnabled(botsRoot(), false);
				return print(flags, config, "HTTP adapter disabled");
			}),
	},
	"token-add": {
		summary: `Add a device token: token-add <label> --bots a,b|* --ops ${HTTP_OPS.join(",")}`,
		run: (args, flags) =>
			guarded(async () => {
				const [label] = args;
				if (!label) return fail("Usage: omp bot token-add <label> --bots a,b|* --ops op,...");
				const store = openBotStore();
				const bots: string[] = [];
				for (const ref of list(flags.bots)) {
					if (ref === "*") {
						bots.push("*");
						continue;
					}
					const bot = await store.get(ref);
					if (!bot) return fail(`Unknown bot: ${ref}`);
					bots.push(bot.id);
				}
				const { token, record } = await addToken(botsRoot(), { label, bots, ops: list(flags.ops) });
				return print(
					flags,
					{ token, label: record.label, bots: record.bots, ops: record.ops },
					`Token ${record.label} (shown once): ${token}`,
				);
			}),
	},
	"token-rm": {
		summary: "Remove a device token: token-rm <label>",
		run: (args, flags) =>
			guarded(async () => {
				const [label] = args;
				if (!label) return fail("Usage: omp bot token-rm <label>");
				if (!(await removeToken(botsRoot(), label))) return fail(`No token "${label}".`);
				return print(flags, { removed: label }, `Removed token ${label}`);
			}),
	},
};
