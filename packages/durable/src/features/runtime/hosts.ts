/**
 * Where a running bot's endpoint lives: `<bots root>/<id>/host.json` holds the pid and
 * session id of the supervisor's child for that bot, so `omp bot --bot` can address it.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { botsRoot, readJson, writeJsonAtomic } from "../../lib/store";
import type { BotId } from "@oh-my-pi/pi-durable/contracts/types";

export interface BotHost {
	pid: number;
	sessionId: string;
}

function hostFile(botId: BotId, root: string): string {
	return path.join(root, botId, "host.json");
}

export async function writeBotHost(botId: BotId, host: BotHost, root: string = botsRoot()): Promise<void> {
	await writeJsonAtomic(hostFile(botId, root), host);
}

export async function clearBotHost(botId: BotId, root: string = botsRoot()): Promise<void> {
	await fs.rm(hostFile(botId, root), { force: true });
}

/** The running child for `botId`, or undefined when the bot has no live host. */
export async function botHost(botId: BotId, root: string = botsRoot()): Promise<BotHost | undefined> {
	const host = await readJson<BotHost>(hostFile(botId, root));
	if (!host || typeof host.pid !== "number" || typeof host.sessionId !== "string") return undefined;
	try {
		process.kill(host.pid, 0);
	} catch (error) {
		// EPERM means the process exists but this process cannot signal it.
		if (!(error instanceof Error && "code" in error && error.code === "EPERM")) return undefined;
	}
	return { pid: host.pid, sessionId: host.sessionId };
}
