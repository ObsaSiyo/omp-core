import { describe, expect, it } from "bun:test";
import type { BotEvent } from "@oh-my-pi/pi-durable/contracts/types";
import {
	botEfficiency,
	botUsageTotals,
	formatBudgetPair,
	requirementEvidence,
	runHistory,
	usageDelta,
	usageFromStats,
} from "@oh-my-pi/pi-durable/features/observability/usage";

const ev = (type: BotEvent["type"], ts: number, data: Record<string, unknown>): BotEvent => ({
	ts,
	botId: "bot-a",
	type,
	data,
});
const usage = (cost: number) => ({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15, cost });

describe("bot usage", () => {
	it("formats spend against a USD ceiling to cents", () => {
		expect(formatBudgetPair(0.4199, 5)).toBe("$0.42 / $5.00");
		expect(formatBudgetPair(12.5, 10)).toBe("$12.50 / $10.00");
	});

	it("never yields negative spend when the session total drops (compaction, new session)", () => {
		expect(usageDelta(usage(0.1), usage(0.5)).cost).toBe(0);
	});

	it("adds the subagent tree's spend beyond the task results already in the session's stats", () => {
		const tokens = { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, total: 1100 };
		// $0.40 of the $0.671 is a finished blocking task; the tree (with a background subagent) spent $1.39.
		const usage = usageFromStats({
			tokens,
			cost: 0.671,
			taskResults: { cost: 0.4, tokens: 600 },
			subagentTree: { cost: 1.39, tokens: 9600 },
		});
		expect(usage?.cost).toBeCloseTo(1.661, 6);
		expect(usage?.total).toBe(1100 + 9000);
		// A tree no larger than the task results adds nothing: those children are already counted.
		const counted = usageFromStats({
			tokens,
			cost: 0.671,
			taskResults: { cost: 0.4, tokens: 600 },
			subagentTree: { cost: 0.4, tokens: 600 },
		});
		expect(counted).toMatchObject({ total: 1100, cost: 0.671 });
	});


	it("folds consecutive endpoint retries into one entry with a count", () => {
		const runs = runHistory([
			ev("run_end", 1, { wakeId: "w1", status: "retry", error: "busy: a" }),
			ev("run_end", 2, { wakeId: "w1", status: "retry", error: "busy: b" }),
			ev("run_end", 3, { wakeId: "w1", status: "retry", error: "busy: c" }),
			ev("run_end", 4, { wakeId: "w1", status: "completed" }),
		]);
		expect(runs).toEqual([
			{ wakeId: "w1", endedAt: 4, status: "completed" },
			{ wakeId: "w1", endedAt: 3, status: "retry", count: 3, error: "busy: c" },
		]);
	});

	it("pairs runs with their start, newest first, interrupted included", () => {
		const runs = runHistory([
			ev("run_start", 1, { wakeId: "w1" }),
			ev("run_end", 5, { wakeId: "w1", status: "completed", usage: usage(0.2) }),
			ev("run_start", 6, { wakeId: "w2" }),
			ev("interrupted", 9, { wakeId: "w2", reason: "child exited" }),
		]);
		expect(runs).toEqual([
			{ wakeId: "w2", startedAt: 6, endedAt: 9, status: "interrupted" },
			{ wakeId: "w1", startedAt: 1, endedAt: 5, status: "completed", usage: usage(0.2) },
		]);
	});

	it("keeps one final entry for a child crash and ignores untagged session ends", () => {
		const events = [
			ev("run_start", 1, { wakeId: "w1" }),
			ev("run_end", 2, { status: "completed" }),
			ev("interrupted", 3, { wakeId: "w1", reason: "child exited" }),
			ev("run_end", 4, { wakeId: "w1", status: "interrupted", reason: "child exited", usage: usage(0.2) }),
		];
		expect(runHistory(events)).toEqual([
			{ wakeId: "w1", startedAt: 1, endedAt: 4, status: "interrupted", usage: usage(0.2) },
		]);
		expect(botUsageTotals(events)).toMatchObject({ runs: 1, cost: 0.2 });
	});
});

describe("run efficiency", () => {
	const passed = (taskId: string, ...ids: string[]) => ids.map(id => ({ taskId, id, state: "passed" }));

	it("models missing metadata as unknown rather than zero", () => {
		const { runs, costComplete, requirementsDeclared, requirementsVerified } = botEfficiency([
			ev("run_end", 1, { wakeId: "w1", status: "completed" }),
			ev("run_end", 2, { wakeId: "w2", status: "completed", usage: {}, startupContextTokens: -1, objectiveStatus: "verified" }),
			ev("run_end", 3, { wakeId: "w3", status: "completed", usage: { cost: "x", cacheRead: null } }),
		]);
		expect(runs).toEqual([
			{ wakeId: "w1", endedAt: 1, status: "completed" },
			{ wakeId: "w2", endedAt: 2, status: "completed" },
			{ wakeId: "w3", endedAt: 3, status: "completed" },
		]);
		// `objectiveStatus: "verified"` without host evidence is not progress.
		expect(costComplete).toBe(false);
		expect(requirementsDeclared).toBeUndefined();
		expect(requirementsVerified).toBeUndefined();
	});

	it("reports startup context, cached input and measured cost per run", () => {
		const [run] = botEfficiency([
			ev("run_end", 1, {
				wakeId: "w1",
				status: "completed",
				startupContextTokens: 350,
				inclSubagents: true,
				usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 100, total: 520, cost: 0.5 },
			}),
		]).runs;
		expect(run).toEqual({
			wakeId: "w1",
			endedAt: 1,
			status: "completed",
			startupContextTokens: 350,
			cachedInputTokens: 300,
			cacheReadShare: 0.6,
			measuredCostUsd: 0.5,
			includesSubagents: true,
		});
		const partial = botEfficiency([ev("run_end", 2, { wakeId: "w2", status: "retry", usage: { cacheRead: 0, cost: 0.1 } })]).runs[0];
		expect(partial.cachedInputTokens).toBe(0);
		expect(partial.cacheReadShare).toBeUndefined();
	});

	it("ignores child session run ends lacking a durable wake identity", () => {
		const eff = botEfficiency([
			ev("run_end", 1, { status: "completed" }),
			ev("run_end", 2, { wakeId: "w1", status: "completed", usage: usage(0.2) }),
		]);
		expect(eff.runs).toEqual([{ wakeId: "w1", endedAt: 2, status: "completed", cachedInputTokens: 0, cacheReadShare: 0, measuredCostUsd: 0.2 }]);
		expect(eff.measuredCostUsd).toBe(0.2);
		expect(eff.costComplete).toBe(true);
	});

	it("counts a requirement once however many runs repeat its evidence", () => {
		const eff = botEfficiency([
			ev("run_end", 1, {
				wakeId: "w1",
				status: "incomplete",
				usage: usage(0.4),
				requirementEvidence: [...passed("t1", "r1", "r1"), { taskId: "t1", id: "r2", state: "failed" }],
			}),
			ev("run_end", 2, {
				wakeId: "w2",
				status: "completed",
				usage: usage(0.6),
				// r1 repeats (sticky pass); r2 now passes; the same id under another task is a different requirement.
				requirementEvidence: [...passed("t1", "r1", "r2"), { taskId: "t2", id: "r1", state: "unchecked" }],
			}),
			ev("run_end", 3, { wakeId: "w3", status: "completed", usage: usage(0.2), requirementEvidence: passed("t1", "r1", "r2") }),
		]);
		expect(eff.runs.map(r => r.requirements)).toEqual([
			{ declared: 2, newlyVerified: 1, verifiedToDate: 1 },
			{ declared: 3, newlyVerified: 1, verifiedToDate: 2 },
			{ declared: 2, newlyVerified: 0, verifiedToDate: 2 },
		]);
		expect(eff.runs[0].costPerNewlyVerifiedUsd).toBeCloseTo(0.4, 6);
		expect(eff.runs[2].costPerNewlyVerifiedUsd).toBeUndefined();
		expect(eff).toMatchObject({ requirementsDeclared: 3, requirementsVerified: 2, costComplete: true });
		expect(eff.costPerVerifiedRequirementUsd).toBeCloseTo(0.6, 6);
	});

	it("withholds cost per requirement when any run's cost is unknown", () => {
		const eff = botEfficiency([
			ev("run_end", 1, { wakeId: "w1", status: "incomplete" }),
			ev("run_end", 2, { wakeId: "w2", status: "completed", usage: usage(0.3), requirementEvidence: passed("t1", "r1") }),
		]);
		expect(eff.costComplete).toBe(false);
		expect(eff.costPerVerifiedRequirementUsd).toBeUndefined();
		expect(eff.requirementsVerified).toBe(1);
	});

	it("withholds progress when a journal evidence array is partly malformed", () => {
		const eff = botEfficiency([
			ev("run_end", 1, {
				wakeId: "w1", status: "completed", usage: usage(0.2),
				requirementEvidence: [...passed("t1", "r1"), { taskId: "t2", id: "r2", state: "unknown" }],
			}),
		]);
		expect(eff.runs[0]?.requirements).toBeUndefined();
		expect(eff.requirementsVerified).toBeUndefined();
		expect(eff.costPerVerifiedRequirementUsd).toBeUndefined();
	});

	it("derives evidence from host verification only, leaving unprobed requirements unchecked", () => {
		expect(
			requirementEvidence([
				{
					id: "t1",
					requirements: [{ id: "a" }, { id: "b" }, { id: "c" }],
					verification: { a: { passed: true }, b: { passed: false } },
				},
				{ id: "t2" },
			]),
		).toEqual([
			{ taskId: "t1", id: "a", state: "passed" },
			{ taskId: "t1", id: "b", state: "failed" },
			{ taskId: "t1", id: "c", state: "unchecked" },
		]);
	});
});
