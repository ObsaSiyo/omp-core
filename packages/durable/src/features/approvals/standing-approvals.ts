import { createHash } from "node:crypto";
import * as path from "node:path";
import { botPaths, ensurePrivateDir, readJson, withBotLock, writeJsonAtomic } from "../../lib/store";
import type { BotId, InboxItem } from "@oh-my-pi/pi-durable/contracts/types";

const MAX_STANDING_GRANTS = 32;
const MAX_REVOCATIONS = 128;

/**
 * A standing grant is a synthetic omp decision: it only lets the runner auto-answer one exact
 * owner-confirmation frame (same title and effect text) for one bot. It grants no operating-system
 * authority; macOS TCC consent and SSH access are decided by the OS and the remote host, never here.
 */

export interface StandingApproval {
	id: string;
	kind: "confirm";
	title: string;
	effect: string;
	approvalId: string;
	approvedAt: number;
}

interface GrantRecord {
	version: 1;
	grants: StandingApproval[];
	/** Grant id -> revocation time. A decision made at or before it can never recreate the grant. */
	revoked?: Record<string, number>;
	/** Evicted per-scope revocations collapse into this watermark: no decision at or before it can grant. */
	revokedBefore?: number;
}

function isTimestamp(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function grantId(title: string, effect: string): string {
	return createHash("sha256")
		.update(JSON.stringify(["confirm", title, effect]))
		.digest("hex");
}

/** A persisted entry is trusted only if its id is the digest of its own exact scope. */
function isWellFormed(grant: unknown): grant is StandingApproval {
	if (typeof grant !== "object" || grant === null) return false;
	const g = grant as Partial<StandingApproval>;
	return (
		g.kind === "confirm" &&
		typeof g.title === "string" &&
		typeof g.effect === "string" &&
		typeof g.approvalId === "string" &&
		isTimestamp(g.approvedAt) &&
		g.id === grantId(g.title, g.effect)
	);
}

function grantFile(botId: BotId, root?: string): string {
	return path.join(botPaths(botId, root).dir, "standing-approvals.json");
}

async function readGrants(botId: BotId, root?: string): Promise<GrantRecord> {
	const record = await readJson<GrantRecord>(grantFile(botId, root));
	if (!record) return { version: 1, grants: [] };
	if (record.version !== 1 || !Array.isArray(record.grants)) throw new Error("Invalid standing approval record");
	// Revocation data is safety evidence: never discard it. Malformed data makes the whole record unusable,
	// so lookups fail (the runner then asks the owner) and no grant can be created.
	const revoked: Record<string, number> = {};
	if (record.revoked !== undefined) {
		if (typeof record.revoked !== "object" || record.revoked === null || Array.isArray(record.revoked))
			throw new Error("Invalid standing approval record");
		for (const [id, at] of Object.entries(record.revoked)) {
			if (!isTimestamp(at)) throw new Error("Invalid standing approval record");
			revoked[id] = at;
		}
	}
	if (record.revokedBefore !== undefined && !isTimestamp(record.revokedBefore))
		throw new Error("Invalid standing approval record");
	const revokedBefore = record.revokedBefore;
	return { version: 1, grants: record.grants.filter(isWellFormed), revoked, revokedBefore };
}

export async function listStandingApprovals(botId: BotId, root?: string): Promise<StandingApproval[]> {
	return (await readGrants(botId, root)).grants;
}

export async function findStandingApproval(
	botId: BotId,
	title: string,
	effect: string,
	root?: string,
): Promise<StandingApproval | undefined> {
	return (await readGrants(botId, root)).grants.find(
		grant => grant.kind === "confirm" && grant.title === title && grant.effect === effect,
	);
}

/** Only an exact owner-approved confirmation can become a standing decision. */
export async function rememberStandingApproval(item: InboxItem, by: string, root?: string): Promise<StandingApproval> {
	if (
		item.kind !== "confirm" ||
		item.grantable !== true ||
		item.status !== "approved" ||
		item.decidedBy !== by ||
		by !== "owner" ||
		typeof item.decidedAt !== "number"
	)
		throw new Error("Only an exact owner-approved confirmation can become a standing grant");
	const approvedAt = item.decidedAt;
	const id = grantId(item.title, item.effect);
	return withBotLock(
		item.botId,
		async () => {
			const file = grantFile(item.botId, root);
			const record = await readGrants(item.botId, root);
			const prior = record.grants.find(grant => grant.id === id);
			if (prior) return prior;
			const revokedAt = record.revoked?.[id];
			if (
				(revokedAt !== undefined && approvedAt <= revokedAt) ||
				(record.revokedBefore !== undefined && approvedAt <= record.revokedBefore)
			)
				throw new Error("Standing grant was revoked after this approval was decided");
			if (record.grants.length >= MAX_STANDING_GRANTS) throw new Error("Standing approval limit reached");
			const grant: StandingApproval = {
				id,
				kind: "confirm",
				title: item.title,
				effect: item.effect,
				approvalId: item.id,
				approvedAt,
			};
			await ensurePrivateDir(path.dirname(file));
			await writeJsonAtomic(file, { ...record, grants: [...record.grants, grant] });
			return grant;
		},
		root,
	);
}

export async function revokeStandingApproval(botId: BotId, id: string, root?: string): Promise<boolean> {
	return withBotLock(
		botId,
		async () => {
			const record = await readGrants(botId, root);
			if (!record.grants.some(grant => grant.id === id)) return false;
			const all = Object.entries({ ...record.revoked, [id]: Date.now() }).sort((a, b) => b[1] - a[1]);
			const revoked = all.slice(0, MAX_REVOCATIONS);
			// Eviction must stay fail-closed: fold every dropped tombstone into the watermark.
			const revokedBefore = Math.max(record.revokedBefore ?? 0, ...all.slice(MAX_REVOCATIONS).map(([, at]) => at));
			await writeJsonAtomic(grantFile(botId, root), {
				version: 1,
				grants: record.grants.filter(grant => grant.id !== id),
				revoked: Object.fromEntries(revoked),
				...(revokedBefore > 0 ? { revokedBefore } : {}),
			});
			return true;
		},
		root,
	);
}
