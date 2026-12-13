/**
 * Per-bot hard cap (B9): every bot has a frugal workflow envelope, $10 by default, covering all of its
 * runs and subagents (its sessions link to it). A bot without one is migrated onto a $10 envelope.
 */
import { durableFeatureHost } from "../host";
import type { BotStore } from "../../lib/store";
import type { BotRecord } from "@oh-my-pi/pi-durable/contracts/types";

export const DEFAULT_BOT_CAP_USD = 10;

function botEnvelopeApproval(bot: Pick<BotRecord, "id">): string {
	return `bot-envelope:${bot.id}`;
}

/** Create `workflowId`'s envelope as the owner's act of creating (or migrating) the bot. */
export async function createBotEnvelope(
	bot: Pick<BotRecord, "id">,
	workflowId: string,
	ceiling: number,
	budgetsDir: string,
): Promise<void> {
	const approvalId = botEnvelopeApproval(bot);
	let spent = false;
	await durableFeatureHost().createEnvelope(
		{ workflowId, owner: "owner", scope: "workflow", unit: "usd", ceiling },
		{ approvalId },
		{
			consume: (id, kind) => {
				if (spent || id !== approvalId || kind !== durableFeatureHost().budgetCreateKind) return false;
				spent = true;
				return true;
			},
		},
		{ linkWorkflow: () => {} },
		budgetsDir,
	);
}

/**
 * Put every bot without an envelope on a `bot-<name>` $10 one and link it. Idempotent and cheap:
 * bots already linked are skipped; an existing envelope of that name is linked, not recreated.
 * Returns the names migrated.
 */
export async function migrateBotEnvelopes(store: BotStore, budgetsDir: string): Promise<string[]> {
	const migrated: string[] = [];
	for (const bot of await store.list()) {
		if (bot.workflowId) continue;
		const workflowId = `bot-${bot.name}`;
		const existing = await durableFeatureHost().readEnvelope(workflowId, budgetsDir);
		const recreate = existing.state !== "known" || existing.envelope.status === "closed";
		if (recreate) await createBotEnvelope(bot, workflowId, DEFAULT_BOT_CAP_USD, budgetsDir);
		// Ours when we just made it, or when an earlier migration made it for this bot and was interrupted
		// before linking (its approval id names the bot); any other existing envelope is not ours to close.
		const made =
			recreate || (existing.state === "known" && existing.envelope.approvedBy === botEnvelopeApproval(bot));
		await store.update(bot.id, { workflowId, ...(made ? { ownedEnvelope: workflowId } : {}) }, bot.revision);
		migrated.push(bot.name);
	}
	return migrated;
}
