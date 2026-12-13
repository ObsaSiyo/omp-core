import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { MAX_TASK_RECORD_BYTES, openTaskRecord, parseObjectiveRequirements } from "@oh-my-pi/pi-durable/features/objectives/task-record";

let root: string;
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "task-record-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("durable task record", () => {
	it("persists wake and steer history and only consumes explicitly delivered tasks", async () => {
		let now = 100;
		let seq = 0;
		const store = openTaskRecord("bot-a", { root, now: () => now++, id: () => `task-${++seq}` });
		const wake = await store.add("initial brief", "wake");
		const steer = await store.add("clarify scope", "steer");
		expect((await openTaskRecord("bot-a", { root }).pending()).tasks.map(task => task.text)).toEqual([
			"initial brief",
			"clarify scope",
		]);
		await store.markDelivered([wake.id]);
		expect((await store.list()).map(task => task.status)).toEqual(["delivered", "pending"]);
		expect((await store.pending()).tasks).toHaveLength(2);
		await store.consume([wake.id]);
		expect((await store.pending()).tasks.map(task => task.id)).toEqual([steer.id]);
		expect((await store.list()).map(task => task.status)).toEqual(["consumed", "pending"]);
	});
	it("rejects changed steer text for an existing named wake", async () => {
		const store = openTaskRecord("bot-a", { root });
		const original = await store.add("write tests", "steer", "wake-1", undefined, "deferred to wake-1");
		expect(await store.add("write tests", "steer", "wake-1")).toEqual(original);
		await expect(store.add("deploy", "steer", "wake-1")).rejects.toThrow("different owner text");
		expect((await store.pending()).tasks).toEqual([original]);
	});


	it("retains unfinished child todos until the task is actually consumed", async () => {
		const store = openTaskRecord("bot-a", { root });
		const task = await store.add("build the feature", "wake");
		await store.rememberOpenTodos([task.id], ["ship the feature"]);
		expect((await openTaskRecord("bot-a", { root }).pending()).tasks[0]?.openTodos).toEqual(["ship the feature"]);
		await expect(store.rememberOpenTodos(["missing"], ["unowned"])).rejects.toThrow("Missing durable task");
		await store.consume([task.id]);
		expect((await store.list())[0]?.openTodos).toEqual([]);
	});

	it("keeps owner checks open when the child drops todos and accepts only a passing host probe", async () => {
		const store = openTaskRecord("bot-a", { root });
		const requirements = [{ id: "R1", check: "test -f accepted" }];
		const wake = await store.add("finish the task", "wake", "wake-1", requirements);
		await expect(store.consume([wake.id])).rejects.toThrow("R1 has no passing host check");
		expect(await store.verify([wake.id], async () => false)).toEqual({ required: true, unverified: ["R1"] });
		expect((await store.pending()).tasks).toHaveLength(1);
		expect(await store.verify([wake.id], async check => check === "test -f accepted")).toEqual({
			required: true,
			unverified: [],
		});
		await store.consume([wake.id]);
		expect((await openTaskRecord("bot-a", { root }).pending()).tasks).toHaveLength(0);
		expect((await store.list())[0]?.verification?.R1).toMatchObject({ passed: true });
		await expect(store.add("changed brief", "wake", "wake-1", [{ id: "R1", check: "false" }])).rejects.toThrow(
			"different owner requirements",
		);
	});

	it("rejects malformed or duplicate owner IDs before admission", () => {
		expect(() => parseObjectiveRequirements([])).toThrow("nonempty");
		expect(() =>
			parseObjectiveRequirements([
				{ id: "R1", check: "true" },
				{ id: "R1", check: "false" },
			]),
		).toThrow("duplicate");
		expect(() => parseObjectiveRequirements([{ id: "R2", check: "" }])).toThrow("bounded");
	});

	it("rejects additions that exceed the bounded durable record without losing prior tasks", async () => {
		const store = openTaskRecord("bot-a", { root, id: () => "fixed" });
		const prior = await store.add("kept");
		await expect(store.add("x".repeat(MAX_TASK_RECORD_BYTES))).rejects.toThrow("exceeds");
		expect((await store.list()).map(task => task.id)).toEqual([prior.id]);
	});
});
