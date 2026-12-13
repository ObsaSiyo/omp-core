/**
 * Activity surfaces (D13): one status row per bot (state, next wake, budget, last result), the
 * last result read from the bot-tagged journal.
 */
import { durableFeatureHost, type DurableBudgetSnapshot } from "../host";
import { formatNumber } from "@oh-my-pi/pi-utils";
import { deriveBotState } from "@oh-my-pi/pi-durable/utils/bot-state";
import { endsWithQuestion } from "./diagnostics";
import type { BotEvent, BotId, BotRecord, BotState, RoutineRecord, WakeRecord } from "@oh-my-pi/pi-durable/contracts/types";
import { type BotUsageTotals, botUsageTotals } from "./usage";

export interface SurfaceDeps {
	listBots(): Promise<BotRecord[]>;
	/** Pending wakes of a bot. */
	pendingWakes(botId: BotId): WakeRecord[] | Promise<WakeRecord[]>;
	readEvents(botId: BotId, limit: number): Promise<BotEvent[]>;
	budget(workflowId: string): Promise<DurableBudgetSnapshot>;
	/** Next time-based routine fire of a bot, counted as its next wake. */
	nextRoutineFire?(botId: BotId): number | undefined | Promise<number | undefined>;
	/** Open approvals of a bot (D28); absent: none. */
	approvals?(botId: BotId): number | Promise<number>;
	/** Blocked todos owned by the owner in the bot's todo project (D28); absent: none. */
	ownerTodos?(bot: BotRecord): number | Promise<number>;
	/** Background jobs the bot started that are still alive (D28); absent: none. */
	jobs?(botId: BotId): number | Promise<number>;
	now?(): number;
}

export interface StatusRow {
	id: BotId;
	name: string;
	/** Truthful state (D28): `waiting` when not running but something is pending. */
	state: BotState;
	/** Why the bot is `waiting` (D28). */
	waitingReason?: string;
	/** The bot record's own state, before D28's derivation. */
	recordState: BotState;
	nextWakeAt?: number;
	budget?: {
		workflowId: string;
		unit: string | null;
		ceiling: number;
		remaining: number;
		status: string;
		spent: number;
		reserved: number;
		unknown: number;
		/** Settled charges attributed to session ids present in this scanned journal. */
		botSettled?: number;
		/** Tagged operations without a known price; excluded from botSettled. */
		botUnpriced?: number;
	};
	lastResult?: { ts: number; data: Record<string, unknown> };
	/** Cumulative tokens and cost of the bot's runs in the scanned journal. */
	usage: BotUsageTotals;
}

/** How far back each bot's journal is scanned for its last `run_end` and usage totals. */
const JOURNAL_SCAN = 2000;

export async function statusRows(deps: SurfaceDeps): Promise<StatusRow[]> {
	const bots = await deps.listBots();
	return Promise.all(
		bots.map(async bot => {
			const events = await deps.readEvents(bot.id, JOURNAL_SCAN);
			const row: StatusRow = {
				id: bot.id,
				name: bot.name,
				state: bot.state,
				recordState: bot.state,
				usage: botUsageTotals(events),
			};
			let next: number | undefined;
			let queued: number | undefined;
			let retrying = false;
			for (const w of await deps.pendingWakes(bot.id)) {
				if (w.status !== "pending") continue;
				if (next === undefined || w.dueAt < next) next = w.dueAt;
				if (w.attempts > 0 && w.lastError) retrying = true;
				else if (queued === undefined || w.dueAt < queued) queued = w.dueAt;
			}
			const fire = await deps.nextRoutineFire?.(bot.id);
			if (fire !== undefined && (next === undefined || fire < next)) next = fire;
			if (fire !== undefined && (queued === undefined || fire < queued)) queued = fire;
			if (next !== undefined) row.nextWakeAt = next;
			if (bot.workflowId) {
				const s = await deps.budget(bot.workflowId);
				row.budget = {
					workflowId: s.workflowId,
					unit: s.unit,
					ceiling: s.ceiling,
					remaining: s.remaining,
					status: s.status,
					spent: s.spent,
					reserved: s.reserved,
					unknown: s.unknown,
				};
				const sessionIds = new Set<string>();
				for (const event of events)
					if (event.type === "run_end" && typeof event.data.sessionId === "string")
						sessionIds.add(event.data.sessionId);
				if (sessionIds.size > 0) {
					row.budget.botSettled = [...sessionIds].reduce((total, sessionId) => total + (s.bySession[sessionId] ?? 0), 0);
					row.budget.botUnpriced = s.operations.filter(op => op.sessionId && sessionIds.has(op.sessionId) && op.state === "unknown").length;
				}
			}
			for (let i = events.length - 1; i >= 0; i--) {
				if (events[i].type === "interrupted" && events[i].data.safeRetry !== true) {
					row.lastResult = { ts: events[i].ts, data: { ...events[i].data, status: "interrupted" } };
					break;
				}
				if (events[i].type === "run_end" && events[i].data.status === "retry") continue;
				if (events[i].type === "run_end") {
					row.lastResult = { ts: events[i].ts, data: events[i].data };
					break;
				}
			}
			const last = lastRunOutcome(events);
			const derived = deriveBotState({
				recorded: bot.state,
				now: (deps.now ?? Date.now)(),
				...(queued !== undefined ? { nextWakeAt: queued } : {}),
				...(retrying ? { hold: "retry backoff" } : row.budget?.status === "stopped" ? { hold: "budget gate" } : {}),
				approvals: (await deps.approvals?.(bot.id)) ?? 0,
				askedOwner: last.askedOwner,
				ownerTodos: (await deps.ownerTodos?.(bot)) ?? 0,
				jobs: bot.state === "running" ? 0 : ((await deps.jobs?.(bot.id)) ?? 0),
			});
			row.state = derived.state;
			if (derived.waitingReason) row.waitingReason = derived.waitingReason;
			return row;
		}),
	);
}

/** Whether the newest run ended on a question to the owner and no run started since. */
function lastRunOutcome(events: readonly BotEvent[]): { askedOwner: boolean } {
	for (let i = events.length - 1; i >= 0; i--) {
		const e = events[i];
		if (e.type === "run_start") return { askedOwner: false };
		if (e.type === "run_end")
			return { askedOwner: typeof e.data.summary === "string" && endsWithQuestion(e.data.summary) };
	}
	return { askedOwner: false };
}

/** A status row's state word: `waiting · wake due 15:19`, else the state. */
export function stateLabel(row: { state: BotState; waitingReason?: string }): string {
	return row.state === "waiting" && row.waitingReason ? `waiting · ${row.waitingReason}` : row.state;
}

export function formatStatusRow(r: StatusRow): string {
	const parts = [r.name.padEnd(20), stateLabel(r).padEnd(16)];
	parts.push(`next: ${r.nextWakeAt ? new Date(r.nextWakeAt).toISOString() : "-"}`);
	parts.push(
		r.budget
			? `budget: ${durableFeatureHost().formatBudgetAmount(r.budget.spent, r.budget.unit)} settled + ${durableFeatureHost().formatBudgetAmount(r.budget.reserved, r.budget.unit)} reserved / ${durableFeatureHost().formatBudgetAmount(r.budget.ceiling, r.budget.unit)}`
			: "budget: -",
	);
	parts.push(`reported run stats: $${r.usage.cost.toFixed(2)}`, `tokens: ${formatNumber(r.usage.total)}`);
	if (r.budget?.botSettled !== undefined)
		parts.push(`settled for tagged sessions: ${durableFeatureHost().formatBudgetAmount(r.budget.botSettled, r.budget.unit)}` +
			(r.budget.botUnpriced ? ` (${r.budget.botUnpriced} unpriced)` : ""));
	if (r.budget?.unknown) parts.push(`unpriced charges: ${r.budget.unknown}`);
	if (r.lastResult) parts.push(`last: ${JSON.stringify(r.lastResult.data).slice(0, 80)}`);
	return parts.join("  ");
}

/**
 * Earliest upcoming fire of the enabled time-based routines, after `now`. A cron routine fires at
 * its next match; an interval routine `everyMs` after its last fire (its latest routine wake), or
 * is skipped until it has fired once.
 */
export function nextRoutineFire(
	routines: readonly RoutineRecord[],
	wakes: readonly Pick<WakeRecord, "dueAt" | "source">[],
	now: number,
	nextCronFire: (expr: string, after: number, tz?: string) => number | undefined,
	tz?: string,
): number | undefined {
	let next: number | undefined;
	for (const routine of routines) {
		if (!routine.enabled) continue;
		const s = routine.schedule;
		let fire: number | undefined;
		if (s.kind === "cron") fire = nextCronFire(s.expr, now, tz);
		else if (s.kind === "interval") {
			let last: number | undefined;
			for (const w of wakes)
				if (w.source.kind === "routine" && w.source.ref === routine.id && (last === undefined || w.dueAt > last))
					last = w.dueAt;
			if (last !== undefined) fire = last + s.everyMs * Math.max(1, Math.ceil((now - last) / s.everyMs));
		}
		if (fire !== undefined && (next === undefined || fire < next)) next = fire;
	}
	return next;
}
