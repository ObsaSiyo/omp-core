/**
 * Bot notifications from the bot journal (no second channel): a supervisor event that ends a run,
 * pauses a bot or asks for approval becomes one notification per interactive session, once.
 *
 * Each session keeps a cursor (the journal sequence delivered, per bot) persisted by its host as a
 * custom session entry. A new session starts at the journal's current end (no replay); a reopened
 * one delivers whatever it missed while closed, collapsed per bot. Delivery happens before the cursor
 * is saved, so a crash between them redelivers (at-least-once); the in-process high-water mark
 * dedupes by sequence within a run.
 */
import { durableFeatureHost } from "../host";
import type { BotEvent, BotId, BotRecord } from "@oh-my-pi/pi-durable/contracts/types";

export const BOT_NOTIFICATIONS_ENTRY = "bot_notifications";
export const BOT_NOTIFICATION_MESSAGE = "bot-notification";
/** Journal events read per bot per poll. */
const SCAN = 2000;

export type NotificationKind = "finished" | "failed" | "interrupted" | "paused" | "approval";

export interface BotNotification {
	botId: BotId;
	/** The wake/run this notice reports; absent for bot-level approvals and pauses. */
	runId?: string;
	/** Journal event time, used to order notices across bots. */
	ts: number;
	name: string;
	kind: NotificationKind;
	/** The chat notice (also the panel badge's source). */
	text: string;
	/** The compact message for the agent. */
	agentText: string;
	/** Highest journal sequence covered. */
	seq: number;
	/** Short badge for the panel row. */
	badge: string;
}

export interface CursorData {
	/** Delivered journal sequence per bot. */
	seqs: Record<BotId, number>;
	/** Stable identities (`ts:type:wakeId`) of recently delivered events, per bot: survive a journal rewrite. */
	seen?: Record<BotId, string[]>;
}

const SEEN_KEEP = 50;
const identity = (e: BotEvent): string => `${e.ts}:${e.type}:${String(e.data.wakeId ?? "")}`;

export interface CursorStore {
	load(): CursorData | undefined;
	save(data: CursorData): void;
}

export interface NotifierDeps {
	root: string;
	anyBots(root: string): Promise<boolean>;
	listBots(): Promise<BotRecord[]>;
	readEvents(botId: BotId, limit: number): Promise<BotEvent[]>;
	/** Parsed run cost supplied by composition; notification delivery does not depend on observability. */
	usageCost(value: unknown): number | undefined;
	/** Commits since a run's start HEAD, for the run's notice. */
	commitsSince?(cwd: string, base: string, end?: string): Promise<number | undefined>;
	/** Show and send; resolve once handed over (the cursor is saved after). */
	deliver(batch: readonly BotNotification[]): void | Promise<void>;
	cursor: CursorStore;
}

const firstLine = (text: string): string =>
	text
		.split(/\r?\n/)
		.find(l => l.trim())
		?.trim()
		.slice(0, 120) ?? "";

/** A late end is history once a newer wake has started, even if that newer run already ended. */
function newerRunStarted(end: BotEvent, events: readonly BotEvent[]): boolean {
	let latest: BotEvent | undefined;
	for (const event of events) if (event.type === "run_start" && (event.seq ?? 0) > (latest?.seq ?? 0)) latest = event;
	return latest !== undefined && latest.data.wakeId !== end.data.wakeId;
}

function toNotification(
	bot: BotRecord,
	e: BotEvent,
	events: readonly BotEvent[],
	commits: number | undefined,
	usageCost: NotifierDeps["usageCost"],
): BotNotification | undefined {
	const earlier = e.type === "run_end" && newerRunStarted(e, events);
	const base = {
		botId: bot.id,
		name: bot.name,
		seq: e.seq ?? 0,
		ts: e.ts,
		...(typeof e.data.runId === "string"
			? { runId: e.data.runId }
			: typeof e.data.wakeId === "string"
				? { runId: e.data.wakeId }
				: {}),
	};
	const more = `/bots ${bot.name}`;
	const make = (kind: NotificationKind, text: string, badge: string, tail = ""): BotNotification => ({
		...base,
		kind,
		text,
		badge,
		agentText: `${text}${tail ? ` · ${tail}` : ""} · ${more}`,
	});
	if (e.type === "run_end") {
		const status = String(e.data.status ?? "completed");
		if (status === "retry") return undefined;
		const cost = usageCost(e.data.usage);
		const parts = [
			...(commits !== undefined && commits > 0 ? [`${commits} commit${commits === 1 ? "" : "s"}`] : []),
			...(cost !== undefined ? [durableFeatureHost().formatCost(cost)] : []),
		];
		if (earlier) {
			// A newer run is under way: this is history, not the bot's state.
			if (status === "paused" || status === "restarted" || status === "preempted") return undefined;
			if (status === "stopped")
				return make("finished", `Durable bot ${bot.name}: earlier run stopped by owner`, "stopped by owner");
			if (status === "completed") return undefined;
			const why = typeof e.data.error === "string" ? firstLine(e.data.error) : status;
			return make(
				"failed",
				`Durable bot ${bot.name}: earlier run ${status === "failed" ? "failed" : status}: ${why}`,
				"earlier run failed",
			);
		}
		const summary = typeof e.data.summary === "string" ? firstLine(e.data.summary) : "";
		const error = typeof e.data.error === "string" ? firstLine(e.data.error) : "";
		if (status === "stopped")
			return make(
				"finished",
				`Durable bot ${bot.name} stopped by owner${parts.length ? ` · ${parts.join(" · ")}` : ""}`,
				"stopped by owner",
			);
		if (status === "paused") {
			const by = String(e.data.reason ?? "owner").startsWith("budget:") ? "budget" : "owner";
			return make("finished", `Durable bot ${bot.name} paused by ${by}`, `paused by ${by}`);
		}
		if (status === "restarted")
			return make("finished", `Durable bot ${bot.name} restarting with updated settings`, "restarting");
		if (status === "preempted")
			return make("finished", `Durable bot ${bot.name} handling urgent work`, "preempted for urgent work");
		if (status === "completed")
			return make(
				"finished",
				`Durable bot ${bot.name} finished${parts.length ? ` · ${parts.join(" · ")}` : ""}`,
				"finished",
				summary ? `"${summary}"` : "",
			);
		return make(
			"failed",
			`Durable bot ${bot.name} ${status}${error ? `: ${error}` : ""}${parts.length ? ` · ${parts.join(" · ")}` : ""}`,
			status,
		);
	}
	if (e.type === "interrupted")
		return make(
			"interrupted",
			`Durable bot ${bot.name} interrupted: ${firstLine(String(e.data.reason ?? "run interrupted"))}`,
			"interrupted",
		);
	if ((e.type as string) === "budget_stop")
		return make("paused", `Durable bot ${bot.name} paused: budget`, "paused", firstLine(String(e.data.reason ?? "")));
	if (e.type === "approval_open")
		return make(
			"approval",
			`Durable bot ${bot.name} needs approval: ${firstLine(String(e.data.title ?? e.data.kind ?? "request"))}`,
			"needs approval",
		);
	void events;
	return undefined;
}

/** Fold several notifications of one bot into one. */
export function collapse(items: readonly BotNotification[]): BotNotification {
	if (items.length === 1) return items[0]!;
	const last = items[items.length - 1]!;
	const counts = new Map<NotificationKind, number>();
	for (const n of items) counts.set(n.kind, (counts.get(n.kind) ?? 0) + 1);
	const detail = [...counts].map(([k, n]) => `${n} ${k}`).join(", ");
	const text = `Durable bot ${last.name}: ${items.length} events while you were away (${detail}); latest: ${last.text.replace(`Durable bot ${last.name} `, "")}`;
	return { ...last, text, agentText: `${text} · /bots ${last.name}` };
}

export class BotNotifier {
	readonly #deps: NotifierDeps;
	#state: CursorData | undefined;
	#busy = false;

	constructor(deps: NotifierDeps) {
		this.#deps = deps;
	}

	/** Forget in-memory state (the session changed); the next poll reloads its cursor. */
	reset(): void {
		this.#state = undefined;
	}

	/** One poll: deliver what is new, then persist the cursor. Returns what was delivered. */
	async poll(): Promise<BotNotification[]> {
		if (this.#busy) return [];
		this.#busy = true;
		try {
			if (!(await this.#deps.anyBots(this.#deps.root))) return [];
			const bots = await this.#deps.listBots();
			const loaded = (this.#state ??= this.#deps.cursor.load());
			const fresh = loaded === undefined;
			// Work on a private snapshot. Do not publish it until delivery and cursor persistence succeed.
			const state: CursorData = { seqs: { ...loaded?.seqs }, seen: { ...loaded?.seen } };
			const out: BotNotification[] = [];
			let dirty = fresh;
			for (const bot of bots) {
				// Supervisor events only: the child's own session journal has its own sequence.
				const events = (await this.#deps.readEvents(bot.id, SCAN)).filter(
					e => e.sessionId === bot.id && e.seq !== undefined,
				);
				const end = events.reduce((m, e) => Math.max(m, e.seq ?? 0), 0);
				// A new session starts at now; a bot seen for the first time later starts at 0.
				if (fresh) {
					state.seqs[bot.id] = end;
					continue;
				}
				const since = state.seqs[bot.id] ?? 0;
				const made: BotNotification[] = [];
				const known = new Set(state.seen?.[bot.id] ?? []);
				for (const e of events) {
					if ((e.seq ?? 0) <= since || known.has(identity(e))) continue;
					let commits: number | undefined;
					if (e.type === "run_end" && this.#deps.commitsSince) {
						const start = [...events]
							.reverse()
							.find(s => s.type === "run_start" && s.data.wakeId === e.data.wakeId);
						// Upper bound: this run's own end HEAD, else the next run's start HEAD; never the live HEAD.
						const next = events.find(s => s.type === "run_start" && (s.seq ?? 0) > (e.seq ?? 0));
						const end = typeof e.data.head === "string" ? e.data.head : (next?.data.head as string | undefined);
						if (typeof start?.data.head === "string")
							commits = await this.#deps.commitsSince(
								bot.cwd,
								start.data.head,
								typeof end === "string" ? end : undefined,
							);
					}
					const n = toNotification(bot, e, events, commits, this.#deps.usageCost);
					if (n) made.push(n);
				}
				if (end > since) {
					state.seqs[bot.id] = end;
					if (made.length > 0) out.push({ ...collapse(made), seq: end });
					const ids = [...(state.seen?.[bot.id] ?? []), ...events.filter(e => (e.seq ?? 0) > since).map(identity)];
					state.seen = { ...state.seen, [bot.id]: ids.slice(-SEEN_KEEP) };
					dirty = true;
				}
			}
			// Listing and reading can race removal. Never return or deliver a deleted bot's notice.
			const currentBots = out.length > 0 ? new Set((await this.#deps.listBots()).map(bot => bot.id)) : undefined;
			const active = currentBots ? out.filter(n => currentBots.has(n.botId)) : out;
			active.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
			if (active.length > 0) await this.#deps.deliver(active);
			if (dirty) this.#deps.cursor.save({ seqs: { ...state.seqs }, seen: state.seen });
			this.#state = state;
			return active;
		} finally {
			this.#busy = false;
		}
	}
}
