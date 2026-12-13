import { describe, expect, test } from "./host-setup";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { BotPanelRow } from "@oh-my-pi/pi-durable/src/panel";
import { botGlanceLine, glanceSegmentText, statusOverviewLines } from "@oh-my-pi/pi-durable/features/observability/glance";
import { cfgDisplayBotsPanel } from "../../src/modes/settings";

const NOW = 1_700_000_000_000;
const ZERO = { runs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 };
const bot = (id: string, extra: Partial<BotPanelRow> = {}): BotPanelRow => ({
	id,
	name: id,
	state: "idle",
	totals: ZERO,
	pendingApprovals: 0,
	...extra,
});
const running = bot("Triage", {
	state: "running",
	runStartedAt: NOW - 1000,
	activity: "▸ bash ls",
	budget: { workflowId: "w", spent: 0.42, ceiling: 5, unit: "usd", status: "ok" },
	todos: { done: 3, total: 7 },
});

describe("D27 defaults", () => {
	test("display.botsPanel defaults to expanded and keeps a saved choice", () => {
		const settings = Settings.isolated();
		expect(cfgDisplayBotsPanel.get(settings)).toBe("expanded");
		cfgDisplayBotsPanel.set(settings, "compact");
		expect(cfgDisplayBotsPanel.get(settings)).toBe("compact");
	});
});

describe("botGlanceLine", () => {
	test("activity, spend against the cap, todos and the next wake", () => {
		const idle = bot("Mail", {
			activity: "last run: 2 commits",
			totals: { ...ZERO, runs: 1, cost: 1.5 },
			todos: { done: 1, total: 2 },
			nextWakeAt: NOW + 240_000,
		});
		expect(botGlanceLine(running, NOW)).toBe("▸ bash ls · $0.42 / $5.00 · todos 3/7");
		expect(botGlanceLine(idle, NOW)).toBe("last run: 2 commits · $1.50 total · todos 1/2 · wakes in 4m");
	});
	test("nothing known: no line", () => {
		expect(botGlanceLine(bot("x"), NOW)).toBeUndefined();
	});
});

describe("glanceSegmentText", () => {
	test("bots running, cost, open todos and approvals", () => {
		const rows = [running, bot("b", { pendingApprovals: 1 }), bot("c", { state: "running" })];
		expect(glanceSegmentText({ rows, cost: 1.2, openTodos: 3 })).toBe("bots 2▶ · $1.20 · 3 todos · 1 approval");
	});
	test("zero parts are skipped; all zero hides the segment", () => {
		expect(glanceSegmentText({ rows: [bot("a")], openTodos: 0 })).toBe("bots 1");
		expect(glanceSegmentText({ rows: [], openTodos: 1 })).toBe("1 todo");
		expect(glanceSegmentText({ rows: [], openTodos: 0 })).toBeUndefined();
		expect(glanceSegmentText({ rows: [bot("a"), bot("b", { pendingApprovals: 2 })], openTodos: 0 })).toBe(
			"bots 2 · 2 approvals",
		);
	});
});

describe("waiting bots (D28)", () => {
	test("the overview names the reason and the segment counts waiting bots", () => {
		const rows = [bot("Mail", { state: "waiting", waitingReason: "wake due 15:19" }), bot("Idle")];
		const text = statusOverviewLines({ now: NOW, openTodos: [], rows, notifications: [] }).join("\n");
		expect(text).toContain("1 waiting");
		expect(text).toContain("Mail · waiting · wake due 15:19");
		expect(text).toContain("Idle · idle");
		expect(glanceSegmentText({ rows, openTodos: 0 })).toBe("bots 2 1⏸");
	});
});

describe("statusOverviewLines", () => {
	test("session cost, todos, bots, approvals and notifications in one view", () => {
		const text = statusOverviewLines({
			now: NOW,
			session: "budget $1.20/$5.00",
			openTodos: ["ship D27", "write tests"],
			rows: [running, bot("Mail", { pendingApprovals: 1, state: "waiting_approval" })],
			notifications: ["Durable bot Triage finished · 3 commits · $4.12"],
		}).join("\n");
		expect(text).toContain("budget $1.20/$5.00");
		expect(text).toContain("2 open");
		expect(text).toContain("ship D27");
		expect(text).toContain("1 running · 1 waiting approval");
		expect(text).toContain("Triage");
		expect(text).toContain("$0.42 / $5.00");
		expect(text).toContain("1 pending approval (Mail 1)");
		expect(text).toContain("Durable bot Triage finished");
	});
	test("empty state says so", () => {
		const text = statusOverviewLines({ now: NOW, openTodos: [], rows: [], notifications: [] }).join("\n");
		expect(text).toContain("no bots");
		expect(text).toContain("no open todos");
		expect(text).toContain("no pending approvals");
	});
});
