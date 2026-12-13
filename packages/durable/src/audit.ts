/**
 * Audit trail export for one bot (D16): wake → approval → run → tools → artifacts → spend, as redacted
 * JSONL ordered by time. Sources are the bot journal (events tagged with the bot), its inbox, the linked budget ledger and the
 * session/artifact files it references (by path, not content).
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isEnoent } from "@oh-my-pi/pi-utils";
import { getHostPorts, type LedgerEntry } from "./host-ports";
import { listInbox } from "./features/inbox/inbox";
import { openBotStore, readBotEvents } from "./lib/store";
import type { BotEvent, BotId } from "@oh-my-pi/pi-durable/contracts/types";

export interface AuditRecord {
	ts: number;
	botId: BotId;
	source: "journal" | "inbox" | "budget" | "session" | "artifact";
	type: string;
	data: unknown;
}

export interface AuditOptions {
	root?: string;
	budgetDir?: string;
}

export interface RetentionPolicy {
	/** Drop exports and decided inbox items older than this. */
	maxAgeMs: number;
	/** Keep the newest exports whose total size fits. */
	maxBytes: number;
	now?: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = { maxAgeMs: 90 * 24 * 60 * 60_000, maxBytes: 64 * 1024 * 1024 };

/** Attribute settled charges to the run whose session reserved them, including late settlements. */
function reconciledRuns(botId: BotId, events: BotEvent[], entries: LedgerEntry[]): AuditRecord[] {
	type RunCost = { wakeId: string; sessionId: string; start: number; end: number; reportedCost: number | null;
		settledCost: number; openReserved: number; unknownCharges: number; estimatedCharges: number };
	const starts = new Map<string, number>();
	const bySession = new Map<string, RunCost[]>();
	const runs: RunCost[] = [];
	for (const event of events) {
		const wakeId = event.data.wakeId;
		if (typeof wakeId !== "string") continue;
		if (event.type === "run_start") starts.set(wakeId, event.ts);
		if (event.type !== "run_end" || typeof event.data.sessionId !== "string") continue;
		const start = starts.get(wakeId);
		if (start === undefined) continue;
		const usage = event.data.usage;
		const reportedCost = usage && typeof usage === "object" && "cost" in usage &&
			typeof usage.cost === "number" ? usage.cost : null;
		const run: RunCost = { wakeId, sessionId: event.data.sessionId, start, end: event.ts, reportedCost,
			settledCost: 0, openReserved: 0, unknownCharges: 0, estimatedCharges: 0 };
		runs.push(run);
		const sessions = bySession.get(run.sessionId) ?? [];
		sessions.push(run);
		bySession.set(run.sessionId, sessions);
	}
	const owners = new Map<string, { run: RunCost; amount: number }>();
	const parentRuns = new Map<string, RunCost>();
	const attributed = new Set<string>();
	for (const entry of entries) {
		if (entry.kind === "reserve") {
			let run = entry.parentOperationId && parentRuns.get(entry.parentOperationId);
			if (!run && entry.sessionId) {
				const sessions = bySession.get(entry.sessionId) ?? [];
				const at = Date.parse(entry.at);
				let lo = 0;
				let hi = sessions.length;
				while (lo < hi) {
					const mid = (lo + hi) >>> 1;
					if (sessions[mid].start <= at) lo = mid + 1;
					else hi = mid;
				}
				const candidate = sessions[lo - 1];
				if (candidate && at <= candidate.end) run = candidate;
			}
			if (run) {
				owners.set(entry.operationId, { run, amount: entry.amount });
				attributed.add(entry.operationId);
				parentRuns.set(entry.operationId, run);
			}
			continue;
		}
		const owner = owners.get(entry.operationId);
		if (!owner) continue;
		owners.delete(entry.operationId);
		if (entry.kind !== "settle") continue;
		if (entry.provenance === "unknown") owner.run.unknownCharges++;
		else {
			owner.run.settledCost += entry.amount;
			if (entry.provenance !== "provider-measured") owner.run.estimatedCharges++;
		}
	}
	for (const owner of owners.values()) owner.run.openReserved += owner.amount;
	const records: AuditRecord[] = runs.map(run => ({
		ts: run.end,
		botId,
		source: "budget",
		type: "run_spend",
		data: { wakeId: run.wakeId, sessionId: run.sessionId, settledCost: run.settledCost,
			reportedCost: run.reportedCost, difference: run.reportedCost === null ? null : run.settledCost - run.reportedCost,
			openReserved: run.openReserved, unknownCharges: run.unknownCharges, estimatedCharges: run.estimatedCharges },
	}));
	let unassignedCost = 0;
	let unassignedCount = 0;
	for (const entry of entries) {
		if (entry.kind !== "settle" || attributed.has(entry.operationId)) continue;
		unassignedCount++;
		if (entry.provenance !== "unknown") unassignedCost += entry.amount;
	}
	if (unassignedCount) records.push({
		ts: Date.parse(entries.at(-1)!.at),
		botId,
		source: "budget",
		type: "workflow_unattributed",
		data: { settledCost: unassignedCost, operations: unassignedCount,
			reason: "No tagged run interval (legacy journal, late unparented work or another bot sharing the workflow)" },
	});
	return records;
}

/** Every linked record of a bot's trail, oldest first, redacted. */
export async function collectAudit(idOrName: string, opts?: AuditOptions): Promise<AuditRecord[]> {
	const store = openBotStore(opts?.root);
	const bot = await store.get(idOrName);
	if (!bot) throw new Error(`Unknown bot: ${idOrName}`);
	const records: AuditRecord[] = [];
	const sessions = new Set<string>();
	if (bot.sessionFile) sessions.add(bot.sessionFile);

	const journal = await readBotEvents(bot.id, { root: opts?.root });
	for (const e of journal) {
		records.push({ ts: e.ts, botId: bot.id, source: "journal", type: e.type, data: e.data });
		if (e.data && typeof e.data === "object" && "sessionFile" in e.data && typeof e.data.sessionFile === "string") {
			sessions.add(e.data.sessionFile);
		}
	}
	for (const item of await listInbox(bot.id, { root: opts?.root })) {
		records.push({ ts: item.createdAt, botId: bot.id, source: "inbox", type: `inbox_${item.status}`, data: item });
	}
	if (bot.workflowId) {
		const entries = await getHostPorts().readBudgetLedger(bot.workflowId, opts?.budgetDir ?? getHostPorts().budgetsDir());
		records.push(...reconciledRuns(bot.id, journal, entries));
		for (const entry of entries) {
			records.push({
				ts: Date.parse(entry.at),
				botId: bot.id,
				source: "budget",
				type: `spend_${entry.kind}`,
				data: { workflowId: bot.workflowId, ...entry },
			});
		}
	}
	for (const file of sessions) {
		const stat = await fs.stat(file).catch(() => undefined);
		records.push({
			ts: stat?.mtimeMs ?? bot.updatedAt,
			botId: bot.id,
			source: "session",
			type: "session_file",
			data: { path: file, exists: !!stat, bytes: stat?.size },
		});
	}
	const artifactsDir = store.paths(bot.id).artifacts;
	let names: string[] = [];
	try {
		names = await fs.readdir(artifactsDir);
	} catch (err) {
		if (!isEnoent(err)) throw err;
	}
	for (const name of names) {
		const file = path.join(artifactsDir, name);
		const stat = await fs.stat(file);
		if (!stat.isFile()) continue;
		records.push({
			ts: stat.mtimeMs,
			botId: bot.id,
			source: "artifact",
			type: "artifact_file",
			data: { path: file, bytes: stat.size },
		});
	}
	// Stable sort keeps same-timestamp records in source order (journal before its effects).
	return records.sort((a, b) => a.ts - b.ts).map(r => getHostPorts().redactAuditPayload(r));
}

/** Render a bot's trail as JSONL. */
export async function exportAudit(idOrName: string, opts?: AuditOptions): Promise<string> {
	const records = await collectAudit(idOrName, opts);
	return records.map(r => `${JSON.stringify(r)}\n`).join("");
}

/** Write an export under `<bot dir>/audit/` and apply retention; returns the file path. */
export async function saveAudit(
	idOrName: string,
	opts?: AuditOptions & { retention?: RetentionPolicy },
): Promise<string> {
	const store = openBotStore(opts?.root);
	const bot = await store.get(idOrName);
	if (!bot) throw new Error(`Unknown bot: ${idOrName}`);
	const dir = path.join(store.paths(bot.id).dir, "audit");
	await fs.mkdir(dir, { recursive: true, mode: 0o700 });
	const file = path.join(dir, `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jsonl`);
	await fs.writeFile(file, await exportAudit(bot.id, opts), { mode: 0o600 });
	await applyRetention(bot.id, opts?.retention ?? DEFAULT_RETENTION, opts);
	return file;
}

/**
 * Retention: delete audit exports older than `maxAgeMs` or beyond `maxBytes` (newest kept), and
 * decided inbox items older than `maxAgeMs`. Pending items are never pruned.
 */
export async function applyRetention(botId: BotId, policy: RetentionPolicy, opts?: AuditOptions): Promise<void> {
	const store = openBotStore(opts?.root);
	const paths = store.paths(botId);
	const now = policy.now ?? Date.now();
	const auditDir = path.join(paths.dir, "audit");
	let names: string[] = [];
	try {
		names = await fs.readdir(auditDir);
	} catch (err) {
		if (!isEnoent(err)) throw err;
	}
	const exports = await Promise.all(
		names
			.filter(n => n.endsWith(".jsonl"))
			.map(async n => {
				const file = path.join(auditDir, n);
				return { file, stat: await fs.stat(file) };
			}),
	);
	exports.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
	let total = 0;
	for (const { file, stat } of exports) {
		total += stat.size;
		if (now - stat.mtimeMs > policy.maxAgeMs || total > policy.maxBytes) await fs.rm(file, { force: true });
	}
	for (const item of await listInbox(botId, { root: opts?.root })) {
		if (item.status === "pending" || now - (item.decidedAt ?? item.createdAt) <= policy.maxAgeMs) continue;
		await fs.rm(path.join(paths.inbox, `${item.id}.json`), { force: true });
	}
}
