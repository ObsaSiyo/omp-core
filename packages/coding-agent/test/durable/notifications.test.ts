import { afterEach, beforeEach, describe, expect, it } from "./host-setup";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	BotNotifier,
	type BotNotification,
	type CursorData,
	type NotifierDeps,
} from "@oh-my-pi/pi-durable/features/notifications/notifications";
import { readUsage } from "@oh-my-pi/pi-durable/features/observability/usage";
import { appendBotEvent, openBotStore, readBotEvents } from "@oh-my-pi/pi-durable/lib/store";

let tmp: string;
let root: string;
let botId: string;
let t = 0;

beforeEach(async () => {
	tmp = await fs.mkdtemp(path.join(os.tmpdir(), "omp-notify-"));
	root = path.join(tmp, "bots");
	t = 0;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const emit = (type: Parameters<typeof appendBotEvent>[1], data: Record<string, unknown> = {}) =>
	appendBotEvent(botId, type, data, { root, now: () => ++t });
const usage = (cost: number) => ({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2, cost });

/** A "session": a cursor saved in a map keyed by session file, like a custom session entry. */
function session(
	file: string,
	saved: Map<string, CursorData>,
	delivered: BotNotification[][],
	extra: Partial<NotifierDeps> = {},
) {
	const store = openBotStore(root);
	return new BotNotifier({
		root,
		anyBots: async () => (await store.list()).length > 0,
		listBots: () => store.list(),
		readEvents: (id, limit) => readBotEvents(id, { root, limit }),
		usageCost: value => readUsage(value)?.cost,
		deliver: batch => void delivered.push([...batch]),
		cursor: { load: () => saved.get(file), save: data => void saved.set(file, structuredClone(data)) },
		...extra,
	});
}

async function mkBot() {
	botId = (await openBotStore(root).create({ name: "costbot", role: "r", cwd: tmp })).id;
}

describe("bot notifications", () => {
	it("does no work with no bots", async () => {
		let reads = 0;
		const delivered: BotNotification[][] = [];
		const n = session("s", new Map(), delivered, {
			anyBots: async () => false,
			listBots: async () => {
				reads++;
				return [];
			},
		});
		expect(await n.poll()).toEqual([]);
		expect(reads).toBe(0);
	});

	it("a new session starts at now: old events are not replayed, a new run end notifies once", async () => {
		await mkBot();
		await emit("run_end", { status: "completed", usage: usage(1) });
		const saved = new Map<string, CursorData>();
		const delivered: BotNotification[][] = [];
		const n = session("s", saved, delivered);
		expect(await n.poll()).toEqual([]);
		await emit("run_end", { status: "completed", usage: usage(4.12), summary: "All six cards done.\nDetails" });
		const [got] = await n.poll();
		expect(got.text).toBe("Durable bot costbot finished · $4.12");
		expect(got.agentText).toBe('Durable bot costbot finished · $4.12 · "All six cards done." · /bots costbot');
		// Deduplicated across refresh.
		expect(await n.poll()).toEqual([]);
		expect(delivered).toHaveLength(1);
	});

	it("words a failure, an interruption, a budget pause and an approval; skips retry entries", async () => {
		await mkBot();
		const n = session("s", new Map(), []);
		await n.poll();
		await emit("run_end", { status: "retry", error: "busy" });
		expect(await n.poll()).toEqual([]);
		await emit("run_end", { status: "failed", error: "denied: no" });
		expect((await n.poll())[0].text).toBe("Durable bot costbot failed: denied: no");
		await emit("interrupted", { reason: "child exited" });
		expect((await n.poll())[0].text).toBe("Durable bot costbot interrupted: child exited");
		await emit("budget_stop" as never, { reason: "workflow-envelope: exhausted" });
		const paused = (await n.poll())[0];
		expect(paused.text).toBe("Durable bot costbot paused: budget");
		expect(paused.agentText).toContain("workflow-envelope: exhausted");
		await emit("approval_open", { title: "Push?", kind: "confirm" });
		expect((await n.poll())[0].text).toBe("Durable bot costbot needs approval: Push?");
		await emit("run_end", { status: "stopped" });
		expect((await n.poll())[0].text).toBe("Durable bot costbot stopped by owner");
	});

	it("delivers events missed while closed exactly once after a restart, nothing on a second restart", async () => {
		await mkBot();
		const saved = new Map<string, CursorData>();
		const first: BotNotification[][] = [];
		await session("file", saved, first).poll();
		// Closed: two runs end.
		await emit("run_end", { status: "completed", usage: usage(1) });
		await emit("run_end", { status: "completed", usage: usage(2) });
		const second: BotNotification[][] = [];
		const restarted = await session("file", saved, second).poll();
		expect(restarted).toHaveLength(1);
		expect(restarted[0].text).toContain("2 events while you were away (2 finished)");
		const third: BotNotification[][] = [];
		expect(await session("file", saved, third).poll()).toEqual([]);
		expect(third).toEqual([]);
	});

	it("a crash between delivery and the cursor save redelivers once, then dedupes by sequence", async () => {
		await mkBot();
		const saved = new Map<string, CursorData>();
		await session("f", saved, []).poll();
		await emit("run_end", { status: "completed" });
		const delivered: BotNotification[][] = [];
		let crash = true;
		const crashing = session("f", saved, delivered, {
			cursor: {
				load: () => saved.get("f"),
				save: data => {
					if (crash) throw new Error("crash before save");
					saved.set("f", data);
				},
			},
		});
		await expect(crashing.poll()).rejects.toThrow("crash");
		expect(delivered).toHaveLength(1);
		crash = false;
		// A failed save cannot mark the delivery complete: retry it, then persist the cursor.
		expect(await crashing.poll()).toHaveLength(1);
		expect(delivered).toHaveLength(2);
		expect(await session("f", saved, []).poll()).toEqual([]);
	});

	it("counts the run's commits in the finished notice", async () => {
		await mkBot();
		const saved = new Map<string, CursorData>();
		const n = session("s", saved, [], { commitsSince: async (_cwd, base) => (base === "abc" ? 3 : undefined) });
		await n.poll();
		await emit("run_start", { wakeId: "w1", head: "abc" });
		await emit("run_end", { wakeId: "w1", status: "completed", usage: usage(4.12) });
		expect((await n.poll())[0].text).toBe("Durable bot costbot finished · 3 commits · $4.12");
	});

	it("counts only commits made between the run's start and end, not later runs'", async () => {
		await mkBot();
		const saved = new Map<string, CursorData>();
		const ranges: Array<[string, string | undefined]> = [];
		const n = session("c", saved, [], {
			commitsSince: async (_cwd, base, end) => {
				ranges.push([base, end]);
				return end === undefined ? 1 : 0;
			},
		});
		await n.poll();
		await emit("run_start", { wakeId: "w1", head: "aaa" });
		await emit("run_end", { wakeId: "w1", status: "completed" });
		await emit("run_start", { wakeId: "w2", head: "bbb" });
		const out = await n.poll();
		expect(ranges).toEqual([["aaa", "bbb"]]);
		expect(out).toEqual([]);
	});

	it("does not present a late old run completion as the current result after a newer run ended", async () => {
		await mkBot();
		const n = session("late", new Map(), []);
		await n.poll();
		await emit("run_start", { wakeId: "old" });
		await emit("run_start", { wakeId: "new" });
		await emit("run_end", { wakeId: "new", status: "completed" });
		await emit("run_end", { wakeId: "old", status: "completed" });
		const notices = await n.poll();
		expect(notices).toHaveLength(1);
		expect(notices[0].runId).toBe("new");
		expect(notices[0].text).toBe("Durable bot costbot finished");
	});

	it("delivers notices from different bots in journal-time order", async () => {
		await mkBot();
		const first = botId;
		const second = (await openBotStore(root).create({ name: "secondbot", role: "r", cwd: tmp })).id;
		const n = session("ordered", new Map(), []);
		await n.poll();
		botId = second;
		await emit("run_end", { wakeId: "second-run", status: "completed" });
		botId = first;
		await emit("run_end", { wakeId: "first-run", status: "completed" });
		expect((await n.poll()).map(notice => notice.runId)).toEqual(["second-run", "first-run"]);
	});
	it("does not deliver an event when its bot is removed after listing", async () => {
		await mkBot();
		const store = openBotStore(root);
		const saved = new Map<string, CursorData>();
		const delivered: BotNotification[][] = [];
		let removeAfterRead = false;
		const n = session("removed", saved, delivered, {
			readEvents: async (id, limit) => {
				const events = await readBotEvents(id, { root, limit });
				if (removeAfterRead) await store.remove(botId);
				return events;
			},
		});
		await n.poll();
		await emit("run_end", { wakeId: "w1", status: "completed" });
		removeAfterRead = true;
		expect(await n.poll()).toEqual([]);
		expect(delivered).toEqual([]);
	});

	it("styles out-of-order run ends as earlier when a newer run is active", async () => {
		await mkBot();
		const saved = new Map<string, CursorData>();
		const n = session("ordered", saved, []);
		await n.poll();
		await emit("run_start", { wakeId: "newer" });
		await emit("run_end", { wakeId: "older", status: "failed", error: "late event" });
		const out = await n.poll();
		expect(out[0].text).toBe("Durable bot costbot: earlier run failed: late event");
	});

	it("never announces a failed run as current while a newer run is running; shows it as an earlier run", async () => {
		await mkBot();
		const saved = new Map<string, CursorData>();
		const n = session("st", saved, []);
		await n.poll();
		await emit("run_start", { wakeId: "w1" });
		await emit("run_end", { wakeId: "w1", status: "failed", error: "budget_exhausted" });
		await emit("run_start", { wakeId: "w2" });
		const out = await n.poll();
		expect(out).toHaveLength(1);
		expect(out[0].text).toBe("Durable bot costbot: earlier run failed: budget_exhausted");
	});

	it("reports an earlier owner stop without failure styling", async () => {
		await mkBot();
		const n = session("stopped", new Map(), []);
		await n.poll();
		await emit("run_start", { wakeId: "w1" });
		await emit("run_end", { wakeId: "w1", status: "stopped" });
		await emit("run_start", { wakeId: "w2" });
		const out = await n.poll();
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({
			kind: "finished",
			text: "Durable bot costbot: earlier run stopped by owner",
		});
	});

	it("reports a paused run without failure styling", async () => {
		await mkBot();
		const n = session("paused", new Map(), []);
		await n.poll();
		await emit("run_end", { wakeId: "w1", status: "paused" });
		expect((await n.poll())[0]).toMatchObject({
			kind: "finished",
			text: "Durable bot costbot paused by owner",
		});
		await emit("run_end", { wakeId: "w2", status: "paused", reason: "budget: exhausted" });
		expect((await n.poll())[0].text).toBe("Durable bot costbot paused by budget");
	});

	it("dedupes by event identity when the journal sequence restarts below the cursor", async () => {
		await mkBot();
		const saved = new Map<string, CursorData>();
		await session("r", saved, []).poll();
		await emit("run_end", { wakeId: "w1", status: "completed" });
		const first = await session("r", saved, []).poll();
		expect(first).toHaveLength(1);
		// The journal is rewritten (supervisor restart): same event, lower sequence than the cursor.
		const cursor = saved.get("r")!;
		saved.set("r", cursor);
		const events = await readBotEvents(botId, { root, limit: 2000 });
		const rewritten = events.map(e => ({ ...e, seq: 500 }));
		const replay = await session("r", saved, [], { readEvents: async () => rewritten }).poll();
		expect(replay).toEqual([]);
	});
});
