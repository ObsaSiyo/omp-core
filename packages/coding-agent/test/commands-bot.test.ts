import { describe, expect, it } from "bun:test";
import { CliUsageError } from "@oh-my-pi/pi-utils/cli";
import { botRequest } from "../src/commands/bot";

describe("omp bot budget subcommands", () => {
	it("budget-show reads the linked budget, or a named workflow", () => {
		expect(botRequest("budget-show", {})).toEqual({ op: "budget_show" });
		expect(botRequest("budget-show", { workflow: "wf-1" })).toEqual({ op: "budget_show", workflowId: "wf-1" });
	});

	it("budget-raise sends sessionId, ceiling, workflow and the idempotency key", () => {
		expect(
			botRequest("budget-raise", { session: "s1", ceiling: "12.5", workflow: "wf-1", "request-id": "k" }),
		).toEqual({ op: "budget_raise", sessionId: "s1", ceiling: 12.5, workflowId: "wf-1", requestId: "k" });
	});

	it("budget-raise refuses a missing session or a non-positive ceiling before contacting the host", () => {
		expect(() => botRequest("budget-raise", { ceiling: "5" })).toThrow(CliUsageError);
		expect(() => botRequest("budget-raise", { session: "s1" })).toThrow(CliUsageError);
		for (const ceiling of ["0", "-1", "abc", "Infinity"]) {
			expect(() => botRequest("budget-raise", { session: "s1", ceiling })).toThrow(CliUsageError);
		}
	});
});
