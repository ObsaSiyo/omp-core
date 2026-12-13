import { expect, it } from "bun:test";
import type { ProjectToolInvoker } from "@oh-my-pi/pi-durable/contracts/project-tools";
import { readProjectTodos } from "@oh-my-pi/pi-durable/features/todo-matrix";
import { readProjectLedgerReport } from "@oh-my-pi/pi-durable/features/ledger";
import { readProjectSpecReport } from "@oh-my-pi/pi-durable/features/spec";

it("refuses to expose todo items from a different project even when the native call succeeds", async () => {
	const invoke: ProjectToolInvoker = async () => ({
		content: [{ type: "text", text: "secret item\n(2 open · here: other)" }],
	});
	await expect(readProjectTodos(invoke, { root: "/projects/target", project: "target" })).rejects.toThrow(
		"different or unbound project",
	);
});

it("returns only a linked project's native todo report, without its status footer", async () => {
	const invoke: ProjectToolInvoker = async (_tool, params) => ({
		content: [
			{
				type: "text",
				text:
					params.project === "target" && params.path === "/projects/target"
						? "Review release\n(1 open · here: target)"
						: "different project\n(1 open · here: other)",
			},
		],
	});
	expect(await readProjectTodos(invoke, { root: "/projects/target", project: "target" }, "open")).toBe(
		"Review release",
	);
});

it("does not turn a failed native ledger check into successful evidence", async () => {
	const invoke: ProjectToolInvoker = async () => ({
		isError: true,
		content: [{ type: "text", text: "CHECK PASS cards=1 failures=0" }],
	});
	await expect(readProjectLedgerReport(invoke, "/projects/target", "check")).rejects.toThrow("ledger_db:");
});

it("rejects incomplete native spec coverage rather than reporting a pass", async () => {
	const invoke: ProjectToolInvoker = async () => ({ content: [{ type: "image" }] });
	await expect(readProjectSpecReport(invoke, "/projects/target", "coverage")).rejects.toThrow(
		"no complete text report",
	);
});
