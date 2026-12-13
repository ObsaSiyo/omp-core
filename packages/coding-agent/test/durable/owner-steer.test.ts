import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	canRetryOwnerSteer,
	classifyOwnerSteerDelivery,
	queueOwnerSteer,
} from "@oh-my-pi/pi-durable/features/steering/owner-steer";
import { openTaskRecord } from "@oh-my-pi/pi-durable/features/objectives/task-record";
import { setBotsRoot } from "@oh-my-pi/pi-durable/lib/store";
import type { BotRecord, WakeRecord } from "@oh-my-pi/pi-durable/contracts/types";
import { openWakeQueue } from "@oh-my-pi/pi-durable/lib/wakes";

let root: string;
const bot = { id: "bot-a1", name: "a", state: "idle", cwd: "/tmp" } as unknown as BotRecord;
const steer = (text: string, requestId: string) =>
	queueOwnerSteer(bot, text, requestId, {
		wakes: openWakeQueue({ root }),
		tasks: openTaskRecord(bot.id, { root }),
	});

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "owner-steer-"));
	setBotsRoot(root);
});
afterEach(() => {
	setBotsRoot(undefined);
	fs.rmSync(root, { recursive: true, force: true });
});

const wakeOf = (over: Partial<WakeRecord>): WakeRecord => ({
	id: "wake-x",
	botId: "bot-a1",
	dueAt: 0,
	source: { kind: "manual", ref: "owner-steer" },
	prompt: "p",
	requestId: "r",
	status: "pending",
	attempts: 0,
	...over,
});

describe("owner steer delivery classification", () => {
	it("treats a tracked delivery with no durable intent as unattempted and retryable within the cap", () => {
		const w = wakeOf({ status: "delivering", attempts: 1, intentTracked: true });
		expect(classifyOwnerSteerDelivery(w)).toEqual({ state: "unattempted" });
		expect(canRetryOwnerSteer(w, 2)).toBe(true);
		expect(canRetryOwnerSteer(w, 1)).toBe(false);
	});

	it("treats a recorded prompt intent as uncertain and never auto-retries it", () => {
		const w = wakeOf({ status: "delivering", attempts: 1, intentTracked: true, promptAttemptedAt: 5 });
		expect(classifyOwnerSteerDelivery(w)).toEqual({ state: "uncertain", basis: "attempted" });
		expect(canRetryOwnerSteer(w, 6)).toBe(false);
		const failed = { ...w, status: "failed" as const };
		expect(classifyOwnerSteerDelivery(failed)).toEqual({ state: "uncertain", basis: "attempted" });
	});

	it("treats a legacy delivery without the intent marker as uncertain, in flight or interrupted", () => {
		const delivering = wakeOf({ status: "delivering", attempts: 1 });
		expect(classifyOwnerSteerDelivery(delivering)).toEqual({ state: "uncertain", basis: "legacy" });
		expect(canRetryOwnerSteer(delivering, 6)).toBe(false);
		expect(classifyOwnerSteerDelivery({ ...delivering, status: "failed" })).toEqual({
			state: "uncertain",
			basis: "legacy",
		});
	});

	it("reports never-started and refused-before-intent outcomes without doubt", () => {
		expect(classifyOwnerSteerDelivery(wakeOf({}))).toEqual({ state: "queued" });
		expect(classifyOwnerSteerDelivery(wakeOf({ status: "failed" }))).toEqual({ state: "rejected" });
		expect(classifyOwnerSteerDelivery(wakeOf({ status: "failed", attempts: 1, intentTracked: true }))).toEqual({
			state: "rejected",
		});
		expect(classifyOwnerSteerDelivery(wakeOf({ status: "delivered" }))).toEqual({ state: "delivered" });
	});

	it("never auto-retries non-steer wakes", () => {
		const w = wakeOf({ source: { kind: "manual" }, status: "delivering", attempts: 1, intentTracked: true });
		expect(canRetryOwnerSteer(w, 6)).toBe(false);
	});
});

describe("queueOwnerSteer request identity", () => {
	it("returns the same wake and task for a repeated request and reports its delivery state", async () => {
		const first = await steer("check X", "req-1");
		const again = await steer("check X", "req-1");
		expect(first.reused).toBe(false);
		expect(first.delivery).toEqual({ state: "queued" });
		expect(again.reused).toBe(true);
		expect(again.wake.id).toBe(first.wake.id);
		expect(again.task.id).toBe(first.task.id);
	});

	it("reports an attempted steer as uncertain on resubmission without touching it", async () => {
		const first = await steer("check X", "req-1");
		const q = openWakeQueue({ root });
		q.markDelivering(first.wake.id);
		q.markPromptIntent(first.wake.id);
		q.markFailed(first.wake.id, "interrupted: child died", true);
		const again = await steer("check X", "req-1");
		expect(again.delivery).toEqual({ state: "uncertain", basis: "attempted" });
		expect(openWakeQueue({ root }).get(first.wake.id)).toMatchObject({ status: "failed", attempts: 1 });
	});

	it("rejects changed text for an existing request before writing a task", async () => {
		const first = await steer("check X", "req-1");
		await expect(steer("check Y", "req-1")).rejects.toThrow("different prompt text");
		const tasks = await openTaskRecord(bot.id, { root }).list();
		expect(tasks).toHaveLength(1);
		expect(tasks[0]).toMatchObject({ id: first.task.id, text: "check X" });
	});

	it("rejects a request ID already owned by a different kind of wake without adding a task", async () => {
		openWakeQueue({ root }).enqueueWake(bot.id, {
			dueAt: 0,
			source: { kind: "message" },
			prompt: "check X",
			requestId: "req-2",
		});
		await expect(steer("check X", "req-2")).rejects.toThrow("different wake");
		expect(await openTaskRecord(bot.id, { root }).list()).toEqual([]);
	});
});
