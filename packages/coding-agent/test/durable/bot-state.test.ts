import { afterEach, beforeEach, describe, expect, it } from "./host-setup";
import { Database } from "bun:sqlite";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { COST_EXCLUSIONS } from "../../src/budget/visibility";
import { clockTime } from "@oh-my-pi/pi-durable/utils/bot-state";
import { ownerBlockedTodos } from "@oh-my-pi/pi-durable/features/todo-matrix/owner-todos";
import { appendBotEvent, openBotStore, readBotEvents, setBotsRoot } from "@oh-my-pi/pi-durable/lib/store";
import { formatStatusRow, statusRows, type SurfaceDeps } from "@oh-my-pi/pi-durable/features/observability/surfaces";
import { openWakeQueue } from "@oh-my-pi/pi-durable/lib/wakes";

const NOW = 1_700_000_000_000;

describe("owner todos", () => {
	it("counts blocked items owned by you in the project at the bot's workspace only", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-todos-"));
		try {
			const file = path.join(dir, "todos.sqlite");
			const db = new Database(file);
			db.run("CREATE TABLE projects (id INTEGER PRIMARY KEY, slug TEXT, path TEXT)");
			db.run("CREATE TABLE items (id INTEGER PRIMARY KEY, project_id INTEGER, owner TEXT, status TEXT)");
			db.run("INSERT INTO projects VALUES (1,'a','/w/a'),(2,'b','/w/b')");
			db.run(
				"INSERT INTO items VALUES (1,1,'you','backlog'),(2,1,'bot','backlog'),(3,1,'you','done'),(4,2,'you','backlog'),(5,1,'You','backlog')",
			);
			db.close();
			expect(ownerBlockedTodos({ cwd: "/w/a" }, file)).toBe(2);
			expect(ownerBlockedTodos({ cwd: "/w/x", repo: "/w/b" }, file)).toBe(1);
			expect(ownerBlockedTodos({ cwd: "/w/a" }, path.join(dir, "missing.sqlite"))).toBe(0);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});

describe("status rows derive the truthful state from real data", () => {
	let tmp: string;
	let root: string;
	let deps: SurfaceDeps;
	let queue: ReturnType<typeof openWakeQueue>;
	let id: string;
	let budgetStatus: "active" | "stopped" = "active";
	const extra: Pick<SurfaceDeps, "approvals" | "ownerTodos" | "jobs"> = {};

	beforeEach(async () => {
		tmp = await fs.mkdtemp(path.join(os.tmpdir(), "omp-bot-state-"));
		root = path.join(tmp, "bots");
		setBotsRoot(root);
		budgetStatus = "active";
		for (const key of Object.keys(extra)) delete extra[key as keyof typeof extra];
		const store = openBotStore(root, () => 1);
		id = (await store.create({ name: "a", role: "r", cwd: tmp, workflowId: "wf" })).id;
		queue = openWakeQueue({ root, now: () => 1 });
		deps = {
			listBots: () => store.list(),
			pendingWakes: b => queue.list(b),
			readEvents: (b, limit) => readBotEvents(b, { root, limit }),
			approvals: b => extra.approvals?.(b) ?? 0,
			ownerTodos: bot => extra.ownerTodos?.(bot) ?? 0,
			jobs: b => extra.jobs?.(b) ?? 0,
			budget: async workflowId => ({
				workflowId,
				scope: "workflow",
				unit: "usd",
				period: null,
				ceiling: 10,
				reserved: 0,
				measured: 3,
				estimated: 0,
				unknown: 0,
				remaining: 7,
				provenance: "provider-measured",
				status: budgetStatus,
				partial: 0,
				overrun: 0,
				exclusions: [...COST_EXCLUSIONS],
				source: "workflow",
				spent: 3,
				byChannel: { main: 3 },
				bySession: {},
				byGroup: {},
				operations: [],
				provenanceCounts: { measured: 1, estimated: 0, unknown: 0 },
				historicalGap: 0,
				warnings: [],
			}),
		};
	});
	afterEach(async () => {
		setBotsRoot(undefined);
		await fs.rm(tmp, { recursive: true, force: true });
	});
	const row = async () => (await statusRows(deps))[0];

	it("is idle with nothing pending", async () => {
		expect(await row()).toMatchObject({ state: "idle", recordState: "idle" });
		expect((await row()).waitingReason).toBeUndefined();
	});

	it("waits on a queued wake", async () => {
		queue.enqueueWake(id, { dueAt: NOW, source: { kind: "manual" }, prompt: "p" });
		const r = await row();
		expect(r).toMatchObject({ state: "waiting", waitingReason: `wake due ${clockTime(NOW)}` });
		expect(formatStatusRow(r)).toContain(`waiting · wake due ${clockTime(NOW)}`);
	});

	it("holds a wake that failed and awaits its retry as retry backoff, not a plain wake", async () => {
		const w = queue.enqueueWake(id, { dueAt: 1, source: { kind: "manual" }, prompt: "p" });
		queue.markDelivering(w.id);
		queue.markFailed(w.id, "boom", false, NOW);
		expect(await row()).toMatchObject({ state: "waiting", waitingReason: "retry backoff" });
	});

	it("holds a bot whose budget envelope is stopped", async () => {
		budgetStatus = "stopped";
		expect(await row()).toMatchObject({ state: "waiting", waitingReason: "budget gate" });
	});

	it("waits on an open approval, an owner question and an owner todo", async () => {
		extra.approvals = () => 1;
		expect((await row()).waitingReason).toBe("approval");
		delete extra.approvals;
		await appendBotEvent(
			id,
			"run_end",
			{ status: "completed", summary: "Which repo should I use?" },
			{ root, now: () => 5 },
		);
		expect((await row()).waitingReason).toBe("owner question");
		await appendBotEvent(id, "run_start", {}, { root, now: () => 6 });
		expect((await row()).state).toBe("idle");
		extra.ownerTodos = () => 2;
		expect((await row()).waitingReason).toBe("owner todo");
	});

	it("waits on live background jobs", async () => {
		extra.jobs = () => 2;
		expect(await row()).toMatchObject({ state: "waiting", waitingReason: "2 background jobs" });
	});
});
