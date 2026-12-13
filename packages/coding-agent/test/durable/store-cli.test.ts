import { afterEach, beforeEach, describe, expect, it, spyOn } from "./host-setup";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { $ } from "bun";
import Bot, { mergeActionTables, parseBotArgv } from "../../src/commands/bot";
import { getInboxItem, openInboxItem } from "@oh-my-pi/pi-durable/features/inbox/inbox";
import { appendBotEvent, openBotStore, readBotEvents, setBotsRoot } from "@oh-my-pi/pi-durable/lib/store";
import { findStandingApproval } from "@oh-my-pi/pi-durable/features/approvals/standing-approvals";
import { openTaskRecord } from "@oh-my-pi/pi-durable/features/objectives/task-record";
import { openWakeQueue } from "@oh-my-pi/pi-durable/lib/wakes";

let tmp: string;
let root: string;
beforeEach(() => {
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bot-cli-")));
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
		let code: number;
		try {
			await new Bot(argv, { bin: "omp", version: "0.0.0", commands: new Map() }).run();
			code = Number(process.exitCode ?? 0);
		} catch (error) {
			err.push(String(error));
			code = 2;
		}
		process.exitCode = 0;
		return { code, out: out.join(""), err: err.join("") };
	} finally {
		o.mockRestore();
		e.mockRestore();
	}
}

describe("omp bot argv parsing", () => {
	it("separates positionals, valued flags and boolean flags", () => {
		expect(parseBotArgv(["rm", "--yes", "alpha", "--role=x y", "--model", "m"])).toEqual({
			action: "rm",
			args: ["alpha"],
			flags: { yes: true, role: "x y", model: "m" },
		});
	});
});

describe("omp bot store actions", () => {
	it("creates, lists, shows, renames and removes a bot", async () => {
		const created = await omp("create", "alpha", "--role", "be helpful", "--cwd", tmp, "--json");
		expect(created.code).toBe(0);
		const bot = JSON.parse(created.out);
		expect(bot).toMatchObject({ name: "alpha", role: "be helpful", cwd: tmp, state: "idle", autonomy: "full" });

		expect((await omp("create", "alpha", "--role", "r", "--cwd", tmp)).code).toBe(1);
		expect(JSON.parse((await omp("bots", "--json")).out).map((b: { name: string }) => b.name)).toEqual(["alpha"]);
		expect((await omp("bots")).out).toContain("alpha");
		const shown = JSON.parse((await omp("show", "alpha", "--json")).out);
		expect(shown.bot.id).toBe(bot.id);

		expect((await omp("rename", "alpha", "beta")).code).toBe(0);
		expect((await omp("show", "alpha")).code).toBe(1);

		const refused = await omp("rm", "beta");
		expect(refused.code).toBe(2);
		expect(refused.err).toMatch(/--yes/);
		expect((await omp("rm", "beta", "--yes")).code).toBe(0);
		expect(await openBotStore().list()).toEqual([]);
	});

	it("reports observed permission signals without turning omp approvals into OS grants", async () => {
		const created = await openBotStore().create({ name: "alpha", role: "r", cwd: tmp });
		expect((await omp("permissions", "alpha")).out).toContain("absence of evidence is not permission");
		await appendBotEvent(
			created.id,
			"permission_denied",
			{
				gate: "omp_approval",
				title: "Owner approval",
				evidence: "inbox decision not approved",
			},
			{ root },
		);
		await appendBotEvent(
			created.id,
			"permission_denied",
			{
				gate: "local_access_unresolved",
				tool: "read",
				evidence: "tool reported an access denial; TCC versus filesystem policy is unresolved",
			},
			{ root },
		);
		const report = await omp("permissions", "alpha", "--json");
		expect(report.code).toBe(0);
		expect(JSON.parse(report.out).diagnoses).toMatchObject([{ gate: "local_access_unresolved", tool: "read" }]);
		expect(JSON.parse(report.out).diagnoses).toHaveLength(1);
	});

	it("does not queue a wake or run-now while a worktree bot is still being created", async () => {
		const creating = await openBotStore().create({ name: "creating", role: "r", repo: tmp, cwd: "" });
		expect((await omp("wake", "creating", "do work")).err).toContain("still creating its worktree");
		expect((await omp("run-now", "creating", "do work")).err).toContain("still creating its worktree");
		expect(openWakeQueue({ root }).list(creating.id)).toEqual([]);
	});

	it("pauses a bot without deleting its wake history and resumes it for delivery", async () => {
		await omp("create", "alpha", "--role", "r", "--cwd", tmp);
		const paused = await omp("pause", "alpha", "--json");
		expect(paused.code).toBe(0);
		expect(JSON.parse(paused.out)).toMatchObject({ state: "paused", pausedReason: "owner" });
		expect((await openBotStore().get("alpha"))?.state).toBe("paused");
		const resumed = await omp("resume", "alpha", "--json");
		expect(resumed.code).toBe(0);
		expect(JSON.parse(resumed.out)).toMatchObject({ state: "idle" });
		expect((await openBotStore().get("alpha"))?.pausedReason).toBeUndefined();
		const events = await readBotEvents(JSON.parse(paused.out).id, { root });
		expect(events.map(event => event.type)).toContain("bot_paused");
		expect(events.map(event => event.type)).toContain("bot_resumed");
	});

	it("queues paused steers in order and retains a prompt-file snapshot through resume", async () => {
		const bot = JSON.parse((await omp("create", "alpha", "--role", "r", "--cwd", tmp, "--json")).out);
		await omp("pause", "alpha");
		const file = path.join(tmp, "steer.txt");
		fs.writeFileSync(file, "keep the first task open");
		expect((await omp("steer", "alpha", "--prompt-file", file)).code).toBe(0);
		fs.rmSync(file);
		expect((await omp("steer", "alpha", "then check the tests")).code).toBe(0);
		const listed = JSON.parse((await omp("steers", "alpha", "--json")).out);
		expect(listed.map((task: { text: string; status: string }) => [task.text, task.status])).toEqual([
			["keep the first task open", "pending"],
			["then check the tests", "pending"],
		]);
		const wakes = openWakeQueue({ root }).dueWakes(Date.now());
		expect(wakes.map(w => w.prompt)).toEqual(["keep the first task open", "then check the tests"]);
		expect((await openTaskRecord(bot.id, { root }).pending()).tasks).toHaveLength(2);
		expect((await omp("resume", "alpha")).code).toBe(0);
		expect((await openBotStore().get("alpha"))?.state).toBe("idle");
	});
	it("binds a running bot steer to one named later wake and rejects changed retry text", async () => {
		const bot = await openBotStore().create({ name: "alpha", role: "r", cwd: tmp });
		await openBotStore().update(bot.id, { state: "running" }, bot.revision);
		const first = await omp("steer", "alpha", "inspect fixture", "--request-id", "owner-steer-1", "--json");
		expect(first.code).toBe(0);
		const { task, wake, reason } = JSON.parse(first.out);
		expect(task).toMatchObject({ sourceId: wake.id, status: "pending", deferredReason: reason });
		expect(wake).toMatchObject({
			priority: "resume", requestId: "owner-steer-1", status: "pending",
		});
		expect(reason).toContain("active run has no acknowledged steer boundary");
		const duplicate = await omp("steer", "alpha", "inspect fixture", "--request-id", "owner-steer-1", "--json");
		expect(JSON.parse(duplicate.out).task.id).toBe(task.id);
		expect((await omp("steer", "alpha", "different effect", "--request-id", "owner-steer-1")).code).not.toBe(0);
		expect(openWakeQueue({ root }).list(bot.id)).toHaveLength(1);
		expect((await openTaskRecord(bot.id, { root }).pending()).tasks).toHaveLength(1);
		expect((await omp("steers", "alpha")).out).toContain(`-> ${wake.id} (${reason})`);
	});

	it("reports interrupted owner steer delivery as uncertain without creating another wake", async () => {
		const bot = await openBotStore().create({ name: "alpha", role: "r", cwd: tmp });
		const first = JSON.parse((await omp("steer", "alpha", "inspect fixture", "--request-id", "steer-uncertain", "--json")).out);
		const queue = openWakeQueue({ root });
		queue.markDelivering(first.wake.id);
		queue.markPromptIntent(first.wake.id);
		queue.markFailed(first.wake.id, "supervisor restarted", true);
		const retry = await omp("steer", "alpha", "inspect fixture", "--request-id", "steer-uncertain", "--json");
		expect(retry.code).toBe(0);
		expect(JSON.parse(retry.out).delivery).toEqual({ state: "uncertain", basis: "attempted" });
		expect(queue.list(bot.id)).toHaveLength(1);
		const steers = JSON.parse((await omp("steers", "alpha", "--json")).out);
		expect(steers).toEqual([expect.objectContaining({
			status: "pending", delivery: { state: "uncertain", basis: "attempted" },
		})]);
		expect((await omp("steer", "alpha", "inspect fixture", "--request-id", "steer-uncertain")).out)
			.toContain("delivery uncertain");
	});


	it("changes cwd for idle bots and rejects invalid directories without changing persisted cwd", async () => {
		const nextCwd = path.join(tmp, "next");
		fs.mkdirSync(nextCwd);
		await omp("create", "alpha", "--role", "r", "--cwd", tmp);
		const changed = await omp("set", "alpha", "--cwd", nextCwd, "--json");
		expect(changed.code).toBe(0);
		expect(JSON.parse(changed.out).cwd).toBe(nextCwd);
		for (const invalid of [path.join(tmp, "missing"), path.join(tmp, "file")]) {
			if (invalid.endsWith("file")) fs.writeFileSync(invalid, "not a directory");
			expect((await omp("set", "alpha", "--cwd", invalid)).code).not.toBe(0);
			expect((await openBotStore().get("alpha"))?.cwd).toBe(nextCwd);
		}
	});

	it("persists an owner-declared todo project, permits revocation, and rejects changes while active", async () => {
		const created = await omp("create", "alpha", "--role", "r", "--cwd", tmp, "--todo-project", "omp", "--json");
		expect(JSON.parse(created.out).todoProject).toBe("omp");
		expect((await omp("set", "alpha", "--todo-project", "bad project")).code).not.toBe(0);
		expect((await openBotStore().get("alpha"))?.todoProject).toBe("omp");
		const current = (await openBotStore().get("alpha"))!;
		await openBotStore().update(current.id, { state: "running" }, current.revision);
		expect((await omp("set", "alpha", "--todo-project", "other")).code).not.toBe(0);
		const active = (await openBotStore().get("alpha"))!;
		await openBotStore().update(active.id, { state: "idle" }, active.revision);
		expect((await omp("set", "alpha", "--todo-project", "none")).code).toBe(0);
		expect((await openBotStore().get("alpha"))?.todoProject).toBeUndefined();
	});

	it("refuses cwd changes while a bot is running, waiting, or paused", async () => {
		const nextCwd = path.join(tmp, "next");
		fs.mkdirSync(nextCwd);
		const bot = JSON.parse((await omp("create", "alpha", "--role", "r", "--cwd", tmp, "--json")).out);
		for (const state of ["running", "waiting", "paused"] as const) {
			const current = (await openBotStore().get(bot.id))!;
			await openBotStore().update(bot.id, { state }, current.revision);
			expect((await omp("set", "alpha", "--cwd", nextCwd)).code).not.toBe(0);
			expect((await openBotStore().get("alpha"))?.cwd).toBe(tmp);
		}
	});

	it("refuses to change cwd for repo-managed worktrees", async () => {
		const repo = path.join(tmp, "repo");
		fs.mkdirSync(repo);
		await $`git init -q -b main && git -c user.email=a@b -c user.name=t commit -q --allow-empty -m init`.cwd(repo);
		const bot = JSON.parse((await omp("create", "alpha", "--role", "r", "--repo", repo, "--json")).out);
		const other = path.join(tmp, "other");
		fs.mkdirSync(other);
		expect((await omp("set", "alpha", "--cwd", other)).code).not.toBe(0);
		expect((await openBotStore().get("alpha"))?.cwd).toBe(bot.cwd);
	});

	it("creates a worktree workspace from --repo and removes it on rm --yes", async () => {
		const repo = path.join(tmp, "repo");
		fs.mkdirSync(repo);
		await $`git init -q -b main && git -c user.email=a@b -c user.name=t commit -q --allow-empty -m init`.cwd(repo);
		const bot = JSON.parse((await omp("create", "alpha", "--role", "r", "--repo", repo, "--json")).out);
		expect(bot.repo).toBe(repo);
		expect(fs.existsSync(path.join(bot.cwd, ".git"))).toBe(true);
		expect((await $`git branch --show-current`.cwd(bot.cwd).text()).trim()).toBe("bot/alpha");
		expect((await omp("rm", "alpha", "--yes")).code).toBe(0);
		expect(fs.existsSync(bot.cwd)).toBe(false);
		expect(await $`git worktree list`.cwd(repo).text()).not.toContain(bot.cwd);
	});

	it("manages memory and lists artifacts", async () => {
		await omp("create", "alpha", "--role", "r", "--cwd", tmp);
		const added = await omp("memory", "alpha", "add", "--kind", "fact", "--key", "lang", "--text", "ts", "--json");
		expect(added.code).toBe(0);
		const entry = JSON.parse(added.out);
		expect(entry.source).toEqual({ kind: "owner" });
		expect((await omp("memory", "alpha")).out).toContain("lang");
		expect((await omp("memory", "alpha", "context")).out).toContain("[fact lang] ts");
		expect((await omp("memory", "alpha", "edit", entry.id, "--text", "rust")).code).toBe(0);
		expect((await omp("memory", "alpha", "rm", entry.id)).code).toBe(0);
		expect(JSON.parse((await omp("memory", "alpha", "--json")).out)).toEqual([]);
		expect(JSON.parse((await omp("artifacts", "alpha", "--json")).out)).toEqual([]);
	});

	it("reports full-journal context, cache and host-proven cost without treating absent evidence as zero", async () => {
		const bot = await openBotStore().create({ name: "alpha", role: "r", cwd: tmp });
		expect((await omp("efficiency", "alpha")).out).toContain("host-verified requirements: unknown");
		await appendBotEvent(
			bot.id,
			"run_end",
			{
				wakeId: "w1",
				status: "incomplete",
				usage: { input: 100, output: 10, cacheRead: 50, cacheWrite: 50, total: 210, cost: 0.2 },
				requirementEvidence: [{ taskId: "t1", id: "R1", state: "failed" }],
			},
			{ root },
		);
		await appendBotEvent(
			bot.id,
			"run_end",
			{
				wakeId: "w2",
				status: "completed",
				startupContextTokens: 420,
				usage: { input: 100, output: 10, cacheRead: 300, cacheWrite: 100, total: 510, cost: 0.3 },
				requirementEvidence: [{ taskId: "t1", id: "R1", state: "passed" }],
			},
			{ root },
		);
		const result = await omp("efficiency", "alpha", "--json");
		expect(result.code).toBe(0);
		expect(JSON.parse(result.out)).toMatchObject({
			name: "alpha",
			costComplete: true,
			requirementsDeclared: 1,
			requirementsVerified: 1,
			measuredCostUsd: 0.5,
			costPerVerifiedRequirementUsd: 0.5,
			runs: [
				{ wakeId: "w1", requirements: { newlyVerified: 0 } },
				{
					wakeId: "w2",
					startupContextTokens: 420,
					cachedInputTokens: 300,
					cacheReadShare: 0.6,
					requirements: { newlyVerified: 1 },
				},
			],
		});
		expect((await omp("efficiency", "alpha")).out).toContain("host-verified requirements: 1/1");
	});

	it("reports unknown actions", async () => {
		const r = await omp("frobnicate");
		expect(r.code).toBe(2);
		expect(r.err).toContain("Unknown bot action: frobnicate");
	});
});

describe("omp bot autonomy", () => {
	const savedBotId = process.env.OMP_BOT_ID;
	beforeEach(() => {
		delete process.env.OMP_BOT_ID;
	});
	afterEach(() => {
		if (savedBotId === undefined) delete process.env.OMP_BOT_ID;
		else process.env.OMP_BOT_ID = savedBotId;
	});

	it("adds an owner's routine without --approval under full autonomy, but not when supervised", async () => {
		expect((await omp("create", "alpha", "--role", "r", "--cwd", tmp)).code).toBe(0);
		const added = await omp("routine-add", "alpha", "hourly", "--prompt", "check", "--every", "1h", "--json");
		expect(added.code).toBe(0);
		expect(JSON.parse(added.out)).toMatchObject({ name: "hourly", approvedBy: "owner", enabled: true });

		expect((await omp("set", "alpha", "--autonomy", "supervised")).code).toBe(0);
		const held = await omp("routine-add", "alpha", "daily", "--prompt", "check", "--every", "1d", "--json");
		expect(held.code).toBe(3);
		expect(JSON.parse(held.out)).toMatchObject({ kind: "routine", status: "pending" });
		expect((await omp("set", "alpha", "--autonomy", "sometimes")).code).toBe(2);
	});

	it("caps every new bot at a frugal $10 envelope unless the owner raises it deliberately", async () => {
		const env = (name: string) => JSON.parse(fs.readFileSync(path.join(root, "budgets", `bot-${name}.json`), "utf8"));
		const plain = JSON.parse((await omp("create", "plain", "--role", "r", "--cwd", tmp, "--json")).out);
		expect(plain.workflowId).toBe("bot-plain");
		expect(env("plain")).toMatchObject({ unit: "usd", ceiling: 10, status: "active" });
		const refused = await omp("create", "big", "--role", "r", "--cwd", tmp, "--budget", "25");
		expect(refused.code).toBe(2);
		expect(refused.err).toMatch(/--allow-over-cap/);
		expect(await openBotStore().get("big")).toBeUndefined();
		expect(
			(await omp("create", "big", "--role", "r", "--cwd", tmp, "--budget", "25", "--allow-over-cap")).code,
		).toBe(0);
		expect(env("big").ceiling).toBe(25);
		expect((await omp("set", "plain", "--policy", "standard")).code).toBe(0);
		expect((await openBotStore().get("plain"))?.policy).toBe("standard");
		expect((await omp("set", "plain", "--policy", "wild")).code).toBe(2);
	});

	it("rm closes the envelope its creation made, so the name can be created again, but never a shared one", async () => {
		const status = (id: string) =>
			JSON.parse(fs.readFileSync(path.join(root, "budgets", `${id}.json`), "utf8")).status;
		expect((await omp("create", "again", "--role", "r", "--cwd", tmp, "--budget", "5")).code).toBe(0);
		const bot = await openBotStore().get("again");
		const removed = await omp("rm", "again", "--yes", "--json");
		expect(JSON.parse(removed.out)).toMatchObject({ closedEnvelope: "bot-again" });
		expect(status("bot-again")).toBe("closed");
		expect((await readBotEvents(bot!.id, { root })).some(e => (e.type as string) === "envelope_closed")).toBe(true);
		expect((await omp("create", "again", "--role", "r", "--cwd", tmp, "--budget", "7")).code).toBe(0);
		expect(JSON.parse(fs.readFileSync(path.join(root, "budgets", "bot-again.json"), "utf8"))).toMatchObject({
			status: "active",
			ceiling: 7,
		});

		// A shared envelope, created by another bot, survives its user's removal.
		expect((await omp("create", "owner", "--role", "r", "--cwd", tmp, "--budget", "5")).code).toBe(0);
		expect((await omp("create", "guest", "--role", "r", "--cwd", tmp, "--workflow", "bot-owner")).code).toBe(0);
		expect((await omp("rm", "guest", "--yes")).code).toBe(0);
		expect(status("bot-owner")).toBe("active");
	});

	it("set changes a bot's thinking level, which the supervisor passes to its child", async () => {
		expect((await omp("create", "think", "--role", "r", "--cwd", tmp, "--thinking", "low")).code).toBe(0);
		expect((await omp("set", "think", "--thinking", "high")).code).toBe(0);
		expect((await openBotStore().get("think"))?.thinking).toBe("high");
	});

	it("records an explicit restart with a model change for the next turn", async () => {
		await omp("create", "alpha", "--role", "r", "--cwd", tmp, "--model", "p/old");
		expect((await omp("set", "alpha", "--model", "p/new", "--restart")).code).toBe(0);
		expect(await openBotStore().get("alpha")).toMatchObject({ model: "p/new", restartGeneration: 1 });
		expect((await omp("set", "alpha", "--restart")).code).toBe(0);
		expect((await openBotStore().get("alpha"))?.restartGeneration).toBe(2);
		expect((await omp("set", "--restart", "alpha")).code).toBe(0);
		expect((await openBotStore().get("alpha"))?.restartGeneration).toBe(3);
	});

	it("persists editable standing owner policies without duplicating them", async () => {
		await omp("create", "alpha", "--role", "r", "--cwd", tmp);
		const policy = "May restart the game server with rollback";
		expect((await omp("set", "alpha", "--policy-add", policy)).code).toBe(0);
		expect((await omp("set", "alpha", "--policy-add", policy)).code).toBe(0);
		expect((await openBotStore().get("alpha"))?.ownerPolicies).toEqual([policy]);
		expect((await omp("set", "alpha", "--policy-rm", policy)).code).toBe(0);
		expect((await openBotStore().get("alpha"))?.ownerPolicies).toEqual([]);
		expect((await omp("set", "alpha", "--policy-add", "  ")).code).toBe(2);
	});

	it("creates and links an approved budget envelope with --budget", async () => {
		const created = await omp("create", "alpha", "--role", "r", "--cwd", tmp, "--budget", "5", "--json");
		expect(created.code).toBe(0);
		expect(JSON.parse(created.out).workflowId).toBe("bot-alpha");
		const envelope = JSON.parse(fs.readFileSync(path.join(root, "budgets", "bot-alpha.json"), "utf8"));
		expect(envelope).toMatchObject({ workflowId: "bot-alpha", unit: "usd", ceiling: 5, status: "active" });
		expect((await omp("create", "beta", "--role", "r", "--cwd", tmp, "--budget", "-1")).code).toBe(2);
	});
});

describe("omp bot standing owner confirmations", () => {
	it("remembers only the pending exact confirmation, lists it, and revokes it", async () => {
		const bot = await openBotStore().create({ name: "alpha", role: "r", cwd: tmp });
		const item = await openInboxItem(bot.id, {
			kind: "confirm", title: "Owner approval: fixture", effect: "touch fixture-a", grantable: true, ttlMs: 60_000,
		});
		expect((await omp("deny", item.id, "--remember")).code).not.toBe(0);
		expect((await getInboxItem(item.id))?.status).toBe("pending");
		const approved = await omp("approve", item.id, "--remember", "--json");
		expect(approved.code).toBe(0);
		const grantId = JSON.parse(approved.out).standingGrantId as string;
		expect(grantId).toHaveLength(64);
		expect(await findStandingApproval(bot.id, item.title, item.effect)).toMatchObject({ id: grantId });
		expect(JSON.parse((await omp("grants", "alpha", "--json")).out)).toHaveLength(1);
		expect((await omp("grant-rm", "alpha", grantId)).code).toBe(0);
		expect(await findStandingApproval(bot.id, item.title, item.effect)).toBeUndefined();
	});

	it("refuses to remember a truncated confirmation without consuming the approval", async () => {
		const bot = await openBotStore().create({ name: "alpha", role: "r", cwd: tmp });
		const item = await openInboxItem(bot.id, {
			kind: "confirm", title: "Owner approval: fixture", effect: "x".repeat(4001), grantable: true, ttlMs: 60_000,
		});
		expect((await omp("approve", item.id, "--remember")).code).not.toBe(0);
		expect((await getInboxItem(item.id))?.status).toBe("pending");
	});
});

describe("omp bot action tables", () => {
	it("refuses two slices defining the same action", () => {
		const action = { summary: "s", run: async () => 0 };
		expect(() => mergeActionTables({ store: { status: action }, surfaces: { status: action } })).toThrow(
			/"status" is defined by both store and surfaces/,
		);
		expect(Object.keys(mergeActionTables({ a: { x: action }, b: { y: action } }))).toEqual(["x", "y"]);
	});
});
