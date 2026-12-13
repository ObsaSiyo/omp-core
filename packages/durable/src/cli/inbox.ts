import { getHostPorts } from "../host-ports";
import { exportAudit, saveAudit } from "../audit";
import { getInboxItem } from "../features/inbox/inbox";
import {
	listStandingApprovals,
	rememberStandingApproval,
	revokeStandingApproval,
} from "../features/approvals/standing-approvals";
import { openBotStore } from "../lib/store";
import type { BotAction } from "@oh-my-pi/pi-durable/contracts/types";

function decideAction(approve: boolean): BotAction {
	const verb = approve ? "approve" : "deny";
	return {
		summary: `${approve ? "Approve" : "Deny"} a pending bot inbox item from \`approvals\`: ${verb} <id>${approve ? " [--remember]" : ""}`,
		async run(args, flags) {
			const [id] = args;
			if (!id) {
				process.stderr.write(`Usage: omp bot ${verb} <id>\n`);
				return 2;
			}
			const by = typeof flags.by === "string" ? flags.by : "owner";
			if (flags.remember && (!approve || by !== "owner"))
				throw new Error("Only an owner approval can be remembered");
			const candidate = flags.remember ? await getInboxItem(id) : undefined;
			if (
				flags.remember &&
				(candidate?.status !== "pending" || candidate.kind !== "confirm" || !candidate.grantable)
			)
				throw new Error("Only a pending, untruncated confirmation can be remembered");
			const record = await getHostPorts().decideBotApproval(id, approve, by);
			const decided = flags.remember && record.state === "approved" ? await getInboxItem(id) : undefined;
			const grant = decided?.decidedBy === "owner" ? await rememberStandingApproval(decided, by) : undefined;
			const output = grant ? { ...record, standingGrantId: grant.id } : record;
			if (flags.json) process.stdout.write(`${JSON.stringify(output)}\n`);
			else
				process.stdout.write(
					`${record.approvalId}: ${record.state}${grant ? ` (standing grant ${grant.id})` : ""}\n`,
				);
			return record.state === (approve ? "approved" : "denied") ? 0 : 1;
		},
	};
}

export const actions: Record<string, BotAction> = {
	approve: decideAction(true),
	deny: decideAction(false),
	grants: {
		summary: "List remembered exact-scope confirmations: grants <bot> [--json]",
		async run(args, flags) {
			const bot = await openBotStore().get(args[0] ?? "");
			if (!bot) throw new Error(`Unknown bot: ${args[0] ?? ""}`);
			const grants = await listStandingApprovals(bot.id);
			process.stdout.write(
				flags.json
					? `${JSON.stringify(grants)}\n`
					: grants.map(grant => `${grant.id} ${grant.title}: ${grant.effect}`).join("\n") +
							(grants.length ? "\n" : ""),
			);
			return 0;
		},
	},
	"grant-rm": {
		summary: "Revoke an exact-scope confirmation: grant-rm <bot> <grantId>",
		async run(args, flags) {
			const bot = await openBotStore().get(args[0] ?? "");
			if (!bot) throw new Error(`Unknown bot: ${args[0] ?? ""}`);
			const removed = await revokeStandingApproval(bot.id, args[1] ?? "");
			if (flags.json) process.stdout.write(`${JSON.stringify({ botId: bot.id, grantId: args[1], removed })}\n`);
			else process.stdout.write(removed ? `Revoked ${args[1]}\n` : `Unknown standing grant: ${args[1] ?? ""}\n`);
			return removed ? 0 : 1;
		},
	},
	audit: {
		summary: "Export a bot's audit trail as JSONL: audit <bot> [--save]",
		async run(args, flags) {
			const [bot] = args;
			if (!bot) {
				process.stderr.write("Usage: omp bot audit <bot> [--save]\n");
				return 2;
			}
			if (flags.save) process.stdout.write(`${await saveAudit(bot)}\n`);
			else process.stdout.write(await exportAudit(bot));
			return 0;
		},
	},
};
