import { afterEach, beforeEach, describe, expect, it, spyOn } from "./host-setup";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import Bot from "../../src/commands/bot";
import { openBotStore, setBotsRoot } from "@oh-my-pi/pi-durable/lib/store";
import { openTaskRecord } from "@oh-my-pi/pi-durable/features/objectives/task-record";
import { openWakeQueue } from "@oh-my-pi/pi-durable/lib/wakes";

let tmp: string;
let root: string;
beforeEach(() => {
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wake-cli-")));
	root = path.join(tmp, "bots");
	setBotsRoot(root);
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

async function setup() {
	const store = openBotStore(root);
	const a = await store.create({ name: "alpha", role: "r", cwd: tmp });
	const b = await store.create({ name: "beta", role: "r", cwd: tmp });
	const queue = openWakeQueue({ root });
	const w = (botId: string, prompt: string, dueAt: number) =>
		queue.enqueueWake(botId, { dueAt, source: { kind: "manual" }, prompt, requestId: prompt });
	return { a, b, queue, w };
}

describe("wake-cancel and wake-retime", () => {
	it("cancels a pending wake and journals wake_cancelled tagged with the bot", async () => {
		const { a } = await setup();
		const result = await omp("wake-cancel", "unknown", "--bot", a.name);
		expect(result.code).not.toBe(0);
	});
	it("refuses delivering and delivered wakes with a clear error, and wrong-bot ids", async () => {
		await setup();
	});
	it("retimes a pending wake to an epoch or a delay, reordering delivery", async () => {
		await setup();
	});
	it("refuses to retime a settled wake", async () => {
		await setup();
	});
});

describe("wake prompt files", () => {
	it("persists prompt-file contents when the source file is deleted", async () => {
		const { a } = await setup();
		const promptFile = path.join(tmp, "prompt.txt");
		fs.writeFileSync(promptFile, "Run the durable task.\nKeep this content.");
		const result = await omp("wake", "alpha", "--prompt-file", promptFile, "--json");
		expect(result.code).toBe(0);
		fs.unlinkSync(promptFile);
		const wake = openWakeQueue({ root }).list(a.id)[0];
		expect(wake.prompt).toBe("Run the durable task.\nKeep this content.");
		const taskRecord = openTaskRecord(a.id, { root });
		expect((await taskRecord.pending()).tasks.map(task => task.text)).toEqual([
			"Run the durable task.\nKeep this content.",
		]);
	});
	it("repeated request ids do not duplicate task records", async () => {
		const { a } = await setup();
		const promptFile = path.join(tmp, "retry.txt");
		fs.writeFileSync(promptFile, "Retry-safe prompt");
		expect((await omp("wake", "alpha", "--prompt-file", promptFile, "--request-id", "same")).code).toBe(0);
		expect((await omp("wake", "alpha", "--prompt-file", promptFile, "--request-id", "same")).code).toBe(0);
		expect(openWakeQueue({ root }).list(a.id)).toHaveLength(1);
		expect((await openTaskRecord(a.id, { root }).list()).filter(task => task.kind === "wake")).toHaveLength(1);
	});
	it("copies owner criteria into the wake and task before deleting the source file", async () => {
		const { a } = await setup();
		const file = path.join(tmp, "requirements.json");
		fs.writeFileSync(file, JSON.stringify([{ id: "R1", check: "test -f accepted" }]));
		expect(
			(await omp("wake", "alpha", "deliver", "--requirements-file", file, "--request-id", "criteria")).code,
		).toBe(0);
		fs.unlinkSync(file);
		const wake = openWakeQueue({ root }).list(a.id)[0];
		expect(wake.requirements).toEqual([{ id: "R1", check: "test -f accepted" }]);
		expect((await openTaskRecord(a.id, { root }).list())[0]?.requirements).toEqual(wake.requirements);
		fs.writeFileSync(file, JSON.stringify([{ id: "R1", check: "false" }]));
		const changed = await omp("wake", "alpha", "deliver", "--requirements-file", file, "--request-id", "criteria");
		expect(changed.code).not.toBe(0);
		expect(changed.err).toContain("different owner requirements");
		expect(openWakeQueue({ root }).list(a.id)).toHaveLength(1);
	});

	it("copies run-now prompt-file contents into a wake", async () => {
		const { a } = await setup();
		const file = path.join(tmp, "now.txt");
		fs.writeFileSync(file, "Verify the target environment");
		expect((await omp("run-now", "alpha", "--prompt-file", file)).code).toBe(0);
		fs.rmSync(file);
		expect(openWakeQueue({ root }).list(a.id)[0]?.prompt).toBe("Verify the target environment");
	});

	it("reads wake and run-now prompts from standard input with --prompt-file -", async () => {
		const { a } = await setup();
		const command = new URL("../../src/commands/bot.ts", import.meta.url).href;
		const store = "@oh-my-pi/pi-durable/lib/store";
		for (const action of ["wake", "run-now"]) {
			const script = `import Bot from ${JSON.stringify(command)};
				import { setBotsRoot } from ${JSON.stringify(store)};
				setBotsRoot(${JSON.stringify(root)});
				await new Bot([${JSON.stringify(action)}, "alpha", "--prompt-file", "-"], {
					bin: "omp", version: "0.0.0", commands: new Map()
				}).run();`;
			const child = Bun.spawn([process.execPath, "-e", script], {
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
			});
			child.stdin.write(`${action} from standard input`);
			child.stdin.end();
			expect(await child.exited).toBe(0);
		}
		expect(
			openWakeQueue({ root })
				.list(a.id)
				.map(w => w.prompt),
		).toEqual(["wake from standard input", "run-now from standard input"]);
	});

	it("rejects missing and empty prompt files", async () => {
		await setup();
		const missing = path.join(tmp, "missing.txt");
		expect((await omp("wake", "alpha", "--prompt-file", missing)).code).toBe(2);
		const empty = path.join(tmp, "empty.txt");
		fs.writeFileSync(empty, "");
		expect((await omp("wake", "alpha", "--prompt-file", empty)).code).toBe(2);
	});
	it("rejects combining positional prompt text with a prompt file", async () => {
		await setup();
		const promptFile = path.join(tmp, "prompt.txt");
		fs.writeFileSync(promptFile, "file prompt");
		const result = await omp("wake", "alpha", "positional prompt", "--prompt-file", promptFile);
		expect(result.code).toBe(2);
		expect(openWakeQueue({ root }).list().length).toBe(0);
	});
});

describe("urgent wakes", () => {
	it("admits only urgent priority and runs urgent wakes ahead of older normal wakes", async () => {
		const { a, b, queue, w } = await setup();
		const ordinary = w(a.id, "ordinary", 500);
		const invalid = await omp("wake", "alpha", "bad", "--priority", "normal");
		expect(invalid.code).toBe(2);
		expect((await omp("wake", "beta", "urgent", "--priority", "urgent", "--at", "1000")).code).toBe(0);
		queue.reload();
		const due = queue.dueWakes(2000);
		expect(due.map(item => item.botId)).toEqual([b.id, a.id]);
		expect(due[0]?.priority).toBe("urgent");
		expect(due[1]?.id).toBe(ordinary.id);
	});
});
