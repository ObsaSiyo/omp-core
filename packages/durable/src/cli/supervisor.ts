/**
 * `omp bot` actions for the supervisor (D4), long-running goals (D7) and takeover (D9).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { getHostPorts } from "../host-ports";
import {
	installLaunchAgent,
	LAUNCHD_LABEL,
	launchAgentPath,
	uninstallLaunchAgent,
} from "../features/runtime/launchd";
import { botHost } from "../features/runtime/hosts";
import { classifyOwnerSteerDelivery, isOwnerSteer, queueOwnerSteer } from "../features/steering/owner-steer";
import {
	handback,
	hostSupervisor,
	ompCommand,
	pauseBot,
	readSupervisorStatus,
	requestTakeover,
	resumeBot,
} from "../worker";
import { botsRoot, openBotStore } from "../lib/store";
import { openTaskRecord } from "../features/objectives/task-record";
import type { BotAction, BotFlags } from "@oh-my-pi/pi-durable/contracts/types";
import { openWakeQueue } from "@oh-my-pi/pi-durable/lib/wakes";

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

/** Foreground, daemon-less supervisor until SIGINT/SIGTERM (`omp bot serve`, the launchd entry). */
async function serveForeground(): Promise<number> {
	const hosted = await hostSupervisor({ mode: "serve", host: { spawn: getHostPorts().spawnManagedChild } });
	process.stderr.write(`bot supervisor running (pid ${process.pid})\n`);
	const { promise, resolve } = Promise.withResolvers<string>();
	process.once("SIGINT", () => resolve("SIGINT"));
	process.once("SIGTERM", () => resolve("SIGTERM"));
	let watch: ReturnType<typeof setInterval> | undefined;
	if (process.env.OMP_BOT_LAUNCHD === "1") {
		const command = ompCommand();
		const binary = command.args[0]?.endsWith(".js") ? command.args[0] : command.application;
		const original = fs.statSync(binary);
		watch = setInterval(() => {
			try {
				const current = fs.statSync(binary);
				if (current.dev !== original.dev || current.ino !== original.ino || current.mtimeMs !== original.mtimeMs)
					resolve("binary upgraded");
			} catch {
				// An atomic replacement may leave the path briefly absent.
			}
		}, 5000);
	}
	const reason = await promise;
	if (watch) clearInterval(watch);
	if (reason === "binary upgraded") await hosted.supervisor.drain(reason);
	else await hosted.supervisor.stop(reason);
	hosted.release();
	return 0;
}

/** Start the supervisor as the omp daemon's persistent `bots` unit. */
async function serveInDaemon(flags: BotFlags): Promise<number> {
	const client = await getHostPorts().daemonClient();
	const result = await client.open({
		kind: getHostPorts().botsModuleKind,
		scope: { kind: "global" },
		key: getHostPorts().botsSupervisorKey,
		lease: false,
	});
	return print(
		flags,
		result.unit,
		`bot supervisor unit ${result.unit.id} (${result.created ? "started" : "running"})`,
	);
}

export const actions: Record<string, BotAction> = {
	serve: {
		summary: "Run the bot supervisor in the foreground (--daemon: as an omp daemon unit)",
		run: (_args, flags) => guarded(() => (flags.daemon ? serveInDaemon(flags) : serveForeground())),
	},
	"supervisor-status": {
		summary: "Show the supervisor's health and launchd install state",
		run: (_args, flags) =>
			guarded(async () => {
				const status = await readSupervisorStatus();
				const installed = fs.existsSync(launchAgentPath());
				const value = { running: status !== undefined, ...status, launchd: { label: LAUNCHD_LABEL, installed } };
				const human = status
					? `supervisor running: pid ${status.pid} (${status.mode}), ${status.children.length} child(ren), heartbeat ${new Date(status.heartbeatAt).toISOString()}`
					: "supervisor not running";
				return print(flags, value, `${human}\nlaunchd agent: ${installed ? "installed" : "not installed"}`);
			}),
	},
	install: {
		summary: "Install the supervisor as a launchd user agent (macOS)",
		run: (_args, flags) =>
			guarded(async () => {
				if (process.platform !== "darwin")
					return fail(
						"`omp bot install` is macOS-only; run `omp bot serve` under your service manager instead.",
					);
				const omp = ompCommand();
				const env: Record<string, string> = {};
				for (const key of ["PATH", "HOME", "PI_CODING_AGENT_DIR"]) {
					const value = process.env[key];
					if (value) env[key] = value;
				}
				env.OMP_BOT_LAUNCHD = "1";
				const file = await installLaunchAgent({
					program: [omp.application, ...omp.args, "bot", "serve"],
					logFile: path.join(botsRoot(), "supervisor.log"),
					env,
				});
				return print(flags, { file, label: LAUNCHD_LABEL }, `installed ${file}`);
			}),
	},
	uninstall: {
		summary: "Remove the supervisor's launchd user agent",
		run: (_args, flags) =>
			guarded(async () => {
				const removed = await uninstallLaunchAgent({});
				return print(flags, { removed }, removed ? "uninstalled" : "not installed");
			}),
	},
	"run-now": {
		summary: "Queue a manual wake due now: run-now <bot> <prompt…> | --prompt-file <path|->",
		run: (args, flags) =>
			guarded(async () => {
				const [idOrName, ...words] = args;
				if (!idOrName) return fail("usage: omp bot run-now <bot> <prompt> | --prompt-file <path|->");
				const bot = await openBotStore().get(idOrName);
				if (!bot) return fail(`Unknown bot: ${idOrName}`);
				if (!bot.cwd) return fail(`Bot ${bot.name} is still creating its worktree; retry when ready`);
				const file = typeof flags["prompt-file"] === "string" ? flags["prompt-file"] : undefined;
				if (file !== undefined && (words.length > 0 || flags.prompt !== undefined))
					return fail("Use either prompt text or --prompt-file, not both");
				const prompt =
					file !== undefined
						? fs.readFileSync(file === "-" ? 0 : file, "utf8")
						: typeof flags.prompt === "string"
							? flags.prompt
							: words.join(" ");
				if (!prompt.trim()) return fail("Missing prompt");
				const wake = openWakeQueue({ root: botsRoot() }).enqueueWake(bot.id, {
					dueAt: Date.now(),
					source: { kind: "manual" },
					prompt,
				});
				const live = await readSupervisorStatus();
				return print(
					flags,
					wake,
					`queued wake ${wake.id} for ${bot.name}${live ? "" : " (no supervisor running: start `omp bot serve`)"}`,
				);
			}),
	},
	"pause": {
		summary: "Pause after the current turn; hold due wakes until resumed",
		run: (args, flags) =>
			guarded(async () => {
				if (!args[0]) return fail("usage: omp bot pause <bot>");
				const bot = await pauseBot(args[0]);
				return print(flags, bot, `${bot.name} paused`);
			}),
	},
	"resume": {
		summary: "Resume a paused bot and deliver its held wakes",
		run: (args, flags) =>
			guarded(async () => {
				if (!args[0]) return fail("usage: omp bot resume <bot>");
				const bot = await resumeBot(args[0]);
				return print(flags, bot, `${bot.name} resumed`);
			}),
	},
	"stop": {
		summary: "Abort the current bot turn and suppress its todo continuation",
		run: (args, flags) =>
			guarded(async () => {
				const name = args[0];
				if (!name) return fail("usage: omp bot stop <bot>");
				const bot = await openBotStore().get(name);
				if (!bot) return fail(`Unknown bot: ${name}`);
				const host = await botHost(bot.id);
				if (!host) return fail(`Bot ${name} is not running`);
				const result = await getHostPorts().requestBot({ op: "abort", sessionId: host.sessionId }, { pid: host.pid });
				if (!result.ok) return fail(`${result.error}: ${result.message}`);
				const aborted =
					result.value !== null &&
					typeof result.value === "object" &&
					"aborted" in result.value &&
					result.value.aborted === true;
				return print(
					flags,
					result.value,
					aborted ? `stop requested for ${bot.name}` : `${bot.name} has no active turn`,
				);
			}),
	},
	"steer": {
		summary: "Queue owner steering: omp bot steer <bot> <text...> | --prompt-file <path>",
		run: (args, flags) =>
			guarded(async () => {
				const name = args[0];
				if (!name) return fail("usage: omp bot steer <bot> <text...> | --prompt-file <path>");
				const bot = await openBotStore().get(name);
				if (!bot) return fail(`Unknown bot: ${name}`);
				const file = typeof flags["prompt-file"] === "string" ? flags["prompt-file"] : undefined;
				if (file && args.length > 1) return fail("Use either steering text or --prompt-file, not both");
				const text = file ? fs.readFileSync(file === "-" ? 0 : file, "utf8") : args.slice(1).join(" ");
				if (!text.trim()) return fail("Missing steering text");
				const suppliedRequestId = typeof flags["request-id"] === "string" ? flags["request-id"] : undefined;
				const root = botsRoot();
				const { task, wake, reason, reused, delivery } = await queueOwnerSteer(bot, text, suppliedRequestId, {
					wakes: openWakeQueue({ root }),
					tasks: openTaskRecord(bot.id, { root }),
				});
				return print(
					flags,
					{ task, wake, reason, delivery },
					reused && delivery.state === "uncertain"
						? `steer ${wake.id} delivery uncertain (${delivery.basis}); effect may have occurred; reconcile before requesting a new steer`
						: reused
							? `steer ${wake.id} ${delivery.state} for ${bot.name}`
							: `steer bound to ${wake.id} of ${bot.name}: ${reason}`,
				);
			}),
	},
	"steers": {
		summary: "List owner steers and delivery status: omp bot steers <bot>",
		run: (args, flags) =>
			guarded(async () => {
				const bot = args[0] ? await openBotStore().get(args[0]) : undefined;
				if (!bot) return fail(args[0] ? `Unknown bot: ${args[0]}` : "usage: omp bot steers <bot>");
				const queue = openWakeQueue({ root: botsRoot() });
				const steers = (await openTaskRecord(bot.id).list())
					.filter(task => task.kind === "steer")
					.map(task => {
						const wake = task.sourceId ? queue.get(task.sourceId) : undefined;
						return {
							...task,
							...(wake && isOwnerSteer(wake) ? { delivery: classifyOwnerSteerDelivery(wake) } : {}),
						};
					});
				return print(
					flags,
					steers,
					steers.length
						? steers
								.map(
									task =>
										`${task.status} ${task.id} -> ${task.sourceId ?? "unbound"}${task.deferredReason ? ` (${task.deferredReason})` : ""} [${task.delivery?.state ?? "unbound"}]: ${task.text}`,
								)
								.join("\n")
						: "No steers.",
				);
			}),
	},
	takeover: {
		summary: "Pause unattended work and open the bot's session; leaving hands it back (--no-attach: just pause)",
		run: (args, flags) =>
			guarded(async () => {
				const idOrName = args[0];
				if (!idOrName) return fail("usage: omp bot takeover <bot>");
				const taken = await requestTakeover(idOrName);
				if (flags.attach === false || flags["no-attach"]) {
					const resume = taken.sessionFile
						? `cd ${taken.cwd} && omp --resume ${taken.sessionFile}`
						: `cd ${taken.cwd} && omp`;
					return print(
						flags,
						taken,
						`taken over; resume with: ${resume}\nhand back with: omp bot handback ${idOrName}`,
					);
				}
				const omp = ompCommand();
				const child = Bun.spawn(
					[omp.application, ...omp.args, ...(taken.sessionFile ? ["--resume", taken.sessionFile] : [])],
					{ cwd: taken.cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" },
				);
				const code = await child.exited;
				await handback(idOrName);
				process.stderr.write(`handed ${idOrName} back to the supervisor\n`);
				return code;
			}),
	},
	handback: {
		summary: "Resume unattended work after a takeover",
		run: (args, flags) =>
			guarded(async () => {
				const idOrName = args[0];
				if (!idOrName) return fail("usage: omp bot handback <bot>");
				const bot = await handback(idOrName);
				return print(flags, bot, `${bot.name} handed back`);
			}),
	},
};
