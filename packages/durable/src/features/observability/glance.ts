/**
 * Status at a glance (D27): a bot row's first sub-line, the status-line segment and the
 * one-key overview. Pure text from the panel rows; the callers supply session cost, todos and notices.
 */
import type { BotState } from "@oh-my-pi/pi-durable/contracts/types";
import { formatDuration } from "@oh-my-pi/pi-utils";
import { formatBudgetPair } from "./usage";
import { durableFeatureHost } from "../host";

/** Only the fields the glance consumes; the panel supplies the full row. */
export interface GlanceRow {
	name: string;
	state: BotState;
	waitingReason?: string;
	activity?: string;
	budget?: { spent: number; ceiling: number };
	totals: { runs: number; cost: number };
	todos?: { done: number; total: number };
	nextWakeAt?: number;
	pendingApprovals: number;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

function oneLine(text: string): string {
	return text.replace(/\s*[\r\n]+\s*/g, " ↵ ").trim();
}

/** Activity or last result · spend (against the cap) · todos x/y · next wake; undefined when none is known. */
export function botGlanceLine(row: GlanceRow, now: number): string | undefined {
	const parts: string[] = [];
	const activity = row.activity?.trim();
	if (activity) parts.push(oneLine(activity));
	if (row.budget) parts.push(formatBudgetPair(row.budget.spent, row.budget.ceiling));
	else if (row.totals.runs > 0 || row.totals.cost > 0) parts.push(`${durableFeatureHost().formatCost(row.totals.cost)} total`);
	if (row.todos && row.todos.total > 0) parts.push(`todos ${row.todos.done}/${row.todos.total}`);
	if (row.nextWakeAt !== undefined && row.state !== "running")
		parts.push(row.nextWakeAt > now ? `wakes in ${formatDuration(row.nextWakeAt - now)}` : "wake due");
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

export interface GlanceInput {
	readonly rows: readonly GlanceRow[];
	/** Session spend, dollars. */
	readonly cost?: number;
	readonly openTodos: number;
}

/** `bots 2▶ · $1.20 · 3 todos · 1 approval`; zero parts are skipped, undefined when all are. */
export function glanceSegmentText(input: GlanceInput): string | undefined {
	const parts: string[] = [];
	const running = input.rows.filter(row => row.state === "running").length;
	const waiting = input.rows.filter(row => row.state === "waiting").length;
	if (input.rows.length > 0)
		parts.push(
			`${running > 0 ? `bots ${running}▶` : `bots ${input.rows.length}`}${waiting > 0 ? ` ${waiting}⏸` : ""}`,
		);
	if (input.cost !== undefined && input.cost > 0) parts.push(`$${input.cost.toFixed(2)}`);
	if (input.openTodos > 0) parts.push(plural(input.openTodos, "todo"));
	const approvals = input.rows.reduce((sum, row) => sum + row.pendingApprovals, 0);
	if (approvals > 0) parts.push(plural(approvals, "approval"));
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

export interface OverviewInput {
	readonly now: number;
	/** The session's cost or budget line, e.g. `budget $1.20/$5.00`. */
	readonly session?: string;
	/** Titles of the session's open todos. */
	readonly openTodos: readonly string[];
	readonly rows: readonly GlanceRow[];
	/** Newest last. */
	readonly notifications: readonly string[];
}

/** How many open todos and notifications the overview names. */
const OVERVIEW_ITEMS = 5;

/** The overview's plain-text lines (see the module docs). */
export function statusOverviewLines(input: OverviewInput): string[] {
	const out: string[] = [];
	out.push(`Session   ${input.session ?? "no cost recorded"}`);
	if (input.openTodos.length === 0) out.push("Todos     no open todos");
	else {
		out.push(`Todos     ${input.openTodos.length} open`);
		for (const title of input.openTodos.slice(0, OVERVIEW_ITEMS)) out.push(`  ☐ ${oneLine(title)}`);
		if (input.openTodos.length > OVERVIEW_ITEMS) out.push(`  … ${input.openTodos.length - OVERVIEW_ITEMS} more`);
	}
	if (input.rows.length === 0) out.push("Bots      no bots");
	else {
		const count = (state: GlanceRow["state"]): number => input.rows.filter(row => row.state === state).length;
		const summary = [
			`${count("running")} running`,
			...(count("waiting") ? [`${count("waiting")} waiting`] : []),
			...(count("waiting_approval") ? [`${count("waiting_approval")} waiting approval`] : []),
			...(count("failed") ? [`${count("failed")} failed`] : []),
			...(count("paused") ? [`${count("paused")} paused`] : []),
			`${input.rows.length} total`,
		];
		out.push(`Bots      ${summary.join(" · ")}`);
		for (const row of input.rows) {
			const state =
				row.state === "waiting_approval"
					? "waiting approval"
					: row.state === "waiting"
						? `waiting · ${oneLine(row.waitingReason ?? "pending")}`
						: row.state;
			const glance = botGlanceLine(row, input.now);
			out.push(`  ${oneLine(row.name)} · ${state}${glance ? ` · ${glance}` : ""}`);
		}
	}
	const waiting = input.rows.filter(row => row.pendingApprovals > 0);
	const approvals = waiting.reduce((sum, row) => sum + row.pendingApprovals, 0);
	out.push(
		approvals === 0
			? "Approvals no pending approvals"
			: `Approvals ${plural(approvals, "pending approval")} (${waiting.map(r => `${oneLine(r.name)} ${r.pendingApprovals}`).join(", ")})`,
	);
	out.push("Notices   " + (input.notifications.length === 0 ? "none yet" : ""));
	for (const note of input.notifications.slice(-OVERVIEW_ITEMS)) out.push(`  ${oneLine(note)}`);
	return out.map(line => line.trimEnd());
}
