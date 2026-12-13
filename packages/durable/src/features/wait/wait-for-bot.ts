import * as fs from "node:fs";
import { openBotStore, readBotEvents } from "../../lib/store";
import type { BotId, BotState } from "@oh-my-pi/pi-durable/contracts/types";

export type WaitUntil = "running" | "idle" | "done";
export interface WaitResult {
	wakeId?: string;
	status?: string;
	error?: string;
	reason?: string;
	/** The supervisor could not observe how the run died, so its effects are unknown. */
	uncertain?: true;
}

export function parseWaitDuration(value: string): number | undefined {
	const match = /^([0-9]+(?:\.[0-9]+)?)(ms|s|m)$/.exec(value);
	if (!match) return undefined;
	const milliseconds = Number(match[1]) * (match[2] === "ms" ? 1 : match[2] === "s" ? 1000 : 60_000);
	return Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds : undefined;
}

/** Watch one named run or a later run, without mistaking another bot's completion for success. */
export async function waitForBot(
	name: string,
	until: WaitUntil,
	timeoutMs: number,
	wakeId: string | undefined,
	root: string,
	currentState: (botId: BotId) => Promise<BotState | undefined>,
): Promise<WaitResult> {
	const store = openBotStore(root);
	const bot = await store.get(name);
	if (!bot) throw new Error(`Unknown or removed bot: ${name}`);
	const startedAt = Date.now();
	const afterSeq = until === "done" && !wakeId ? ((await readBotEvents(bot.id, { root })).at(-1)?.seq ?? 0) : 0;
	const targetReached = async (): Promise<WaitResult | undefined> => {
		const current = await store.get(bot.id);
		if (!current) throw new Error(`Bot "${name}" was removed while waiting.`);
		if (until !== "done") {
			const state = await currentState(bot.id);
			if (!state) throw new Error(`Bot "${name}" was removed while waiting.`);
			return state === until ? {} : undefined;
		}
		// A run_end other than "retry", or a final interruption (safeRetry replays the same wake), settles a wake.
		const event = (await readBotEvents(bot.id, { root })).findLast(
			event =>
				(event.type === "run_end"
					? event.data.status !== "retry"
					: event.type === "interrupted" && event.data.safeRetry !== true) &&
				(wakeId ? event.data.wakeId === wakeId : (event.seq ?? 0) > afterSeq && event.ts >= startedAt),
		);
		if (!event) return undefined;
		return {
			...(typeof event.data.wakeId === "string" ? { wakeId: event.data.wakeId } : {}),
			status:
				event.type === "interrupted"
					? "interrupted"
					: typeof event.data.status === "string"
						? event.data.status
						: "unknown",
			...(typeof event.data.error === "string" ? { error: event.data.error } : {}),
			...(typeof event.data.reason === "string" ? { reason: event.data.reason } : {}),
			...(event.type === "interrupted" && event.data.uncertain === true ? { uncertain: true as const } : {}),
		};
	};
	const deadline = startedAt + timeoutMs;
	let watcher: fs.FSWatcher | undefined;
	let fallback: NodeJS.Timeout | undefined;
	let wake: (() => void) | undefined;
	try {
		try {
			watcher = fs.watch(root, { recursive: true }, () => wake?.());
			watcher.on("error", () => {
				watcher?.close();
				watcher = undefined;
				wake?.();
			});
		} catch {
			// Poll every 100 ms when recursive watching is unavailable.
		}
		while (true) {
			const reached = await targetReached();
			if (reached) return reached;
			const remaining = deadline - Date.now();
			if (remaining <= 0) throw new Error(`Timed out waiting for bot "${name}" to reach ${until}.`);
			const next = Promise.withResolvers<void>();
			wake = next.resolve;
			fallback = setTimeout(next.resolve, Math.min(remaining, watcher ? 1000 : 100));
			await next.promise;
			wake = undefined;
			clearTimeout(fallback);
			fallback = undefined;
		}
	} finally {
		wake = undefined;
		watcher?.close();
		clearTimeout(fallback);
	}
}
