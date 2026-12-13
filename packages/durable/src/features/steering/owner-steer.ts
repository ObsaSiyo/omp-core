import { createHash, randomUUID } from "node:crypto";
import type { BotRecord, WakeRecord } from "@oh-my-pi/pi-durable/contracts/types";
import type { WakeQueue } from "@oh-my-pi/pi-durable/lib/wakes";

export interface OwnerSteerDeps {
	wakes: Pick<WakeQueue, "list" | "enqueueWake">;
	tasks: {
		add(
			text: string,
			kind: "steer",
			wakeId: string,
			requirements: undefined,
			reason: string,
		): Promise<{ id: string }>;
	};
}

/** Owner steers use a durable task and a named later wake, never a best-effort active child RPC. */
export async function queueOwnerSteer(
	bot: BotRecord,
	text: string,
	suppliedRequestId: string | undefined,
	deps: OwnerSteerDeps,
) {
	if (!text.trim()) throw new Error("Missing steering text");
	if (suppliedRequestId !== undefined && !suppliedRequestId.trim())
		throw new Error("Steer request ID must not be empty");
	const requestId = suppliedRequestId ?? randomUUID();
	const wakeId = `wake-${createHash("sha256")
		.update(JSON.stringify([bot.id, requestId]))
		.digest("hex")
		.slice(0, 32)}`;
	const queue = deps.wakes;
	const tasks = deps.tasks;
	const prior = queue.list(bot.id).find(wake => wake.requestId === requestId);
	// Fail closed before any durable write: a request ID names exactly one owner-steer wake with one text.
	if (prior) {
		if (!isOwnerSteer(prior) || prior.id !== wakeId)
			throw new Error(`Request ${requestId} already belongs to a different wake; use a new request ID`);
		if (prior.prompt !== text) throw new Error(`Request ${requestId} already has different prompt text`);
		if (prior.status === "cancelled")
			throw new Error(`Steer request ${requestId} was cancelled; use a new request ID`);
	}
	const reason =
		bot.state === "running"
			? "active run has no acknowledged steer boundary; deferred to the named next wake"
			: bot.state === "paused"
				? "bot paused; deferred to the named next wake"
				: "no active run; deferred to the named next wake";
	// The wake is not visible to the supervisor until its immutable task is durable.
	// Retrying the same request ID repairs a crash between these two writes.
	const task = await tasks.add(text, "steer", wakeId, undefined, reason);
	const wake = queue.enqueueWake(bot.id, {
		id: wakeId,
		dueAt: 0,
		source: { kind: "manual", ref: "owner-steer" },
		...(bot.state === "running" ? { priority: "resume" as const } : {}),
		prompt: text,
		requestId,
	});
	return { task, wake, reason, reused: !!prior, delivery: classifyOwnerSteerDelivery(wake) };
}

/**
 * What is known about an owner steer's effect on the child.
 * - `queued`: waiting for a delivery attempt; the endpoint refused any earlier attempt without effect.
 * - `unattempted`: delivering, but the durable pre-prompt intent was never written; no effect is possible.
 * - `uncertain`: the prompt may have reached the child (`attempted`), or the wake predates the intent
 *   protocol (`legacy`). Never replay automatically; only the owner may decide, with a new request ID.
 * - `rejected`: terminally failed before any prompt attempt.
 */
export type OwnerSteerDelivery =
	| { state: "queued" | "delivered" | "cancelled" | "rejected" | "unattempted" }
	| { state: "uncertain"; basis: "attempted" | "legacy" };

export function classifyOwnerSteerDelivery(wake: WakeRecord): OwnerSteerDelivery {
	if (!isOwnerSteer(wake)) throw new Error(`Wake ${wake.id} is not an owner steer`);
	switch (wake.status) {
		case "delivered":
		case "cancelled":
			return { state: wake.status };
		case "pending":
		case "missed":
			return { state: "queued" };
		case "delivering":
		case "failed": {
			if (wake.promptAttemptedAt !== undefined) return { state: "uncertain", basis: "attempted" };
			if (wake.intentTracked !== true) {
				// Never started: nothing to doubt. Started without the marker: the older protocol cannot prove no effect.
				return wake.attempts === 0 ? { state: "rejected" } : { state: "uncertain", basis: "legacy" };
			}
			return wake.status === "failed" ? { state: "rejected" } : { state: "unattempted" };
		}
	}
}

export function isOwnerSteer(wake: WakeRecord): boolean {
	return wake.source.kind === "manual" && wake.source.ref === "owner-steer";
}

export function ownerSteerTaskMatches(
	wake: WakeRecord,
	task?: { kind: string; text: string; status: string },
): boolean {
	return !!task && task.kind === "steer" && task.text === wake.prompt && task.status === "pending";
}

/** Older deliveries lack an intent protocol marker; their uncertain effects must not be replayed. */
export function canRetryOwnerSteer(wake: WakeRecord, maxAttempts: number): boolean {
	return (
		isOwnerSteer(wake) &&
		wake.status === "delivering" &&
		wake.attempts < maxAttempts &&
		classifyOwnerSteerDelivery(wake).state === "unattempted"
	);
}
