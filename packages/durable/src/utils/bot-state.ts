/**
 * Truthful bot state (D28): `running`, `waiting` with a reason, or `idle`, derived from real data
 * (the record, wakes, holds, the inbox, the owner's blocked todos, live jobs); never from text.
 */
import type { BotState } from "../contracts/types";

export interface BotStateInput {
	/** The bot record's own state. */
	readonly recorded: BotState;
	readonly now: number;
	/** Earliest queued or scheduled wake (not a retry), epoch ms. */
	readonly nextWakeAt?: number;
	/** The supervisor holds the bot back: `retry backoff`, `budget`. */
	readonly hold?: string;
	/** Open approvals in the inbox. */
	readonly approvals: number;
	/** The last run ended on a question to the owner. */
	readonly askedOwner: boolean;
	/** Blocked todos owned by the owner in the bot's project. */
	readonly ownerTodos: number;
	/** Background jobs the bot started that are still alive. */
	readonly jobs: number;
}

export interface DerivedBotState {
	readonly state: BotState;
	readonly waitingReason?: string;
}

/** `15:19` in local time. */
export function clockTime(at: number): string {
	return new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** The state to show: running, paused and failed as recorded; otherwise the first pending thing, else idle. */
export function deriveBotState(input: BotStateInput): DerivedBotState {
	if (input.recorded === "running" || input.recorded === "paused" || input.recorded === "failed")
		return { state: input.recorded };
	const waiting = (waitingReason: string): DerivedBotState => ({ state: "waiting", waitingReason });
	if (input.nextWakeAt !== undefined) return waiting(`wake due ${clockTime(input.nextWakeAt)}`);
	if (input.hold) return waiting(input.hold);
	if (input.approvals > 0 || input.recorded === "waiting_approval") return waiting("approval");
	if (input.askedOwner) return waiting("owner question");
	if (input.ownerTodos > 0) return waiting("owner todo");
	if (input.jobs > 0) return waiting(`${input.jobs} background job${input.jobs === 1 ? "" : "s"}`);
	return { state: "idle" };
}
