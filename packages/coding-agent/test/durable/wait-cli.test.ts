import { afterEach, beforeEach, describe, expect, it, spyOn } from "./host-setup";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import Bot from "../../src/commands/bot";
import { appendBotEvent, openBotStore, setBotsRoot } from "@oh-my-pi/pi-durable/lib/store";

let tmp: string;
let root: string;
let botId: string;
beforeEach(async () => {
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bot-wait-cli-")));
	root = path.join(tmp, "bots");
	setBotsRoot(root);
	const bot = await openBotStore(root).create({ name: "alpha", role: "r", cwd: tmp });
	botId = bot.id;
});
afterEach(() => {
	setBotsRoot(undefined);
	fs.rmSync(tmp, { recursive: true, force: true });
});

async function omp(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
	const out: string[] = [];
	const err: string[] = [];
	const o = spyOn(process.stdout, "write").mockImplementation(c => (out.push(String(c)), true));
	const e = spyOn(process.stderr, "write").mockImplementation(c => (err.push(String(c)), true));
	try {
		process.exitCode = 0;
		await new Bot(argv, { bin: "omp", version: "0.0.0", commands: new Map() }).run();
		const code = Number(process.exitCode ?? 0);
		process.exitCode = 0;
		return { code, out: out.join(""), err: err.join("") };
	} finally {
		o.mockRestore();
		e.mockRestore();
	}
}

describe("omp bot wait", () => {
	it("wakes when the bot enters the requested state", async () => {
		const waiting = omp("wait", "alpha", "--until", "running", "--timeout", "2s");
		// A state reached before the first watch is still observed on the initial read.
		await openBotStore(root).update(botId, { state: "running" }, 1);
		const result = await waiting;
		expect(result.code).toBe(0);
		expect(result.out).toContain("running");
	});
	it("waits for a run_end after command start", async () => {
		await appendBotEvent(botId, "run_end", { wakeId: "old", status: "completed", summary: "old" }, { root });
		const waiting = omp("wait", "alpha", "--until", "done", "--timeout", "2s");
		// Integration: the CLI journal snapshot and OS watcher run asynchronously; emit until observed.
		const emitter = setInterval(() => {
			void appendBotEvent(botId, "run_end", { wakeId: "new", status: "completed", summary: "new" }, { root });
		}, 25);
		let result: Awaited<typeof waiting>;
		try {
			result = await waiting;
		} finally {
			clearInterval(emitter);
		}
		expect(result.code).toBe(0);
		expect(result.out).toContain("ended completed");
	});
	it("observes the exact wake even when its run ended before the wait command started", async () => {
		await appendBotEvent(botId, "run_end", { wakeId: "wake-1", status: "paused" }, { root });
		const completed = await omp(
			"wait",
			"alpha",
			"--until",
			"done",
			"--wake-id",
			"wake-1",
			"--timeout",
			"35ms",
			"--json",
		);
		expect(completed).toMatchObject({ code: 0 });
		expect(JSON.parse(completed.out)).toEqual({ name: "alpha", until: "done", wakeId: "wake-1", status: "paused" });
		const other = await omp("wait", "alpha", "--until", "done", "--wake-id", "wake-2", "--timeout", "35ms");
		expect(other.code).not.toBe(0);
		expect(other.err).toContain("Timed out");
	});
	it("does not confuse a retry with a terminal result and reports a failed run's reason", async () => {
		await appendBotEvent(botId, "run_end", { wakeId: "wake-3", status: "retry" }, { root });
		const retry = await omp("wait", "alpha", "--until", "done", "--wake-id", "wake-3", "--timeout", "35ms");
		expect(retry.code).not.toBe(0);
		await appendBotEvent(
			botId,
			"run_end",
			{ wakeId: "wake-3", status: "failed", error: "provider rejected request" },
			{ root },
		);
		const failed = await omp(
			"wait",
			"alpha",
			"--until",
			"done",
			"--wake-id",
			"wake-3",
			"--timeout",
			"35ms",
			"--json",
		);
		expect(failed.code).toBe(0);
		expect(JSON.parse(failed.out)).toEqual({
			name: "alpha",
			until: "done",
			wakeId: "wake-3",
			status: "failed",
			error: "provider rejected request",
		});
	});
	it("returns a final interruption for its own wake, including when the waiter starts late", async () => {
		await appendBotEvent(botId, "run_end", { wakeId: "wake-4", status: "completed" }, { root });
		await appendBotEvent(
			botId,
			"interrupted",
			{ wakeId: "wake-5", reason: "child exited (code 1, signal -)" },
			{ root },
		);
		const interrupted = await omp(
			"wait",
			"alpha",
			"--until",
			"done",
			"--wake-id",
			"wake-5",
			"--timeout",
			"35ms",
			"--json",
		);
		expect(interrupted.code).toBe(0);
		expect(JSON.parse(interrupted.out)).toEqual({
			name: "alpha",
			until: "done",
			wakeId: "wake-5",
			status: "interrupted",
			reason: "child exited (code 1, signal -)",
		});
		await appendBotEvent(
			botId,
			"interrupted",
			{ wakeId: "wake-6", reason: "supervisor lost child", uncertain: true },
			{ root },
		);
		const uncertain = await omp(
			"wait",
			"alpha",
			"--until",
			"done",
			"--wake-id",
			"wake-6",
			"--timeout",
			"35ms",
			"--json",
		);
		expect(JSON.parse(uncertain.out)).toMatchObject({ wakeId: "wake-6", status: "interrupted", uncertain: true });
		// Another wake's interruption never answers this wake.
		const other = await omp("wait", "alpha", "--until", "done", "--wake-id", "wake-7", "--timeout", "35ms");
		expect(other.code).not.toBe(0);
		expect(other.err).toContain("Timed out");
	});
	it("ignores a safe-retry interruption so the same wake can finish on retry", async () => {
		await appendBotEvent(
			botId,
			"interrupted",
			{ wakeId: "wake-8", reason: "child exited", safeRetry: true },
			{ root },
		);
		const pending = await omp("wait", "alpha", "--until", "done", "--wake-id", "wake-8", "--timeout", "35ms");
		expect(pending.code).not.toBe(0);
		expect(pending.err).toContain("Timed out");
		await appendBotEvent(botId, "run_end", { wakeId: "wake-8", status: "completed" }, { root });
		const done = await omp("wait", "alpha", "--until", "done", "--wake-id", "wake-8", "--timeout", "35ms", "--json");
		expect(JSON.parse(done.out)).toEqual({ name: "alpha", until: "done", wakeId: "wake-8", status: "completed" });
	});

	it("returns nonzero at timeout and errors clearly when the bot is removed", async () => {
		// Integration: exercise the real timer and filesystem watcher rather than a fake clock.
		const timeout = await omp("wait", "alpha", "--until", "running", "--timeout", "35ms");
		expect(timeout.code).not.toBe(0);
		expect(timeout.err).toContain("Timed out");
		const waiting = omp("wait", "alpha", "--until", "running", "--timeout", "2s");
		// Deletion is reported even if it wins the race with watcher startup.
		await openBotStore(root).remove(botId);
		const removed = await waiting;
		expect(removed.code).not.toBe(0);
		expect(removed.err).toMatch(/removed/i);
	});
});
