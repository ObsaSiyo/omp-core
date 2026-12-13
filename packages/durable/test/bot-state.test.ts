import { describe, expect, it } from "bun:test";
import { clockTime, deriveBotState } from "../src/utils/bot-state";

const NOW = 1_700_000_000_000;
const clear = { recorded: "idle", now: NOW, approvals: 0, askedOwner: false, ownerTodos: 0, jobs: 0 } as const;

describe("deriveBotState", () => {
	it("is idle only when nothing is pending", () => {
		expect(deriveBotState(clear)).toEqual({ state: "idle" });
	});

	it("keeps running, paused and failed as recorded whatever else is pending", () => {
		for (const recorded of ["running", "paused", "failed"] as const)
			expect(deriveBotState({ ...clear, recorded, approvals: 1, jobs: 2, nextWakeAt: NOW })).toEqual({
				state: recorded,
			});
	});

	it("names each waiting reason", () => {
		expect(deriveBotState({ ...clear, nextWakeAt: NOW + 60_000 })).toEqual({
			state: "waiting",
			waitingReason: `wake due ${clockTime(NOW + 60_000)}`,
		});
		expect(deriveBotState({ ...clear, hold: "retry backoff" }).waitingReason).toBe("retry backoff");
		expect(deriveBotState({ ...clear, approvals: 1 }).waitingReason).toBe("approval");
		expect(deriveBotState({ ...clear, recorded: "waiting_approval" }).waitingReason).toBe("approval");
		expect(deriveBotState({ ...clear, askedOwner: true }).waitingReason).toBe("owner question");
		expect(deriveBotState({ ...clear, ownerTodos: 1 }).waitingReason).toBe("owner todo");
		expect(deriveBotState({ ...clear, jobs: 1 }).waitingReason).toBe("1 background job");
		expect(deriveBotState({ ...clear, jobs: 3 }).waitingReason).toBe("3 background jobs");
	});

	it("shows the highest-priority reason when several apply", () => {
		const all = {
			...clear,
			nextWakeAt: NOW,
			hold: "budget gate",
			approvals: 1,
			askedOwner: true,
			ownerTodos: 1,
			jobs: 1,
		};
		expect(deriveBotState(all).waitingReason).toMatch(/^wake due/);
		const { nextWakeAt: _wake, ...noWake } = all;
		expect(deriveBotState(noWake).waitingReason).toBe("budget gate");
		const { hold: _hold, ...noHold } = noWake;
		expect(deriveBotState(noHold).waitingReason).toBe("approval");
		expect(deriveBotState({ ...noHold, approvals: 0 }).waitingReason).toBe("owner question");
		expect(deriveBotState({ ...noHold, approvals: 0, askedOwner: false }).waitingReason).toBe("owner todo");
		expect(deriveBotState({ ...noHold, approvals: 0, askedOwner: false, ownerTodos: 0 }).waitingReason).toBe(
			"1 background job",
		);
	});
});
