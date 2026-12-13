import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadGoal } from "../src/features/objectives/goals";

describe("goal persistence", () => {
	let root: string | undefined;
	afterEach(() => {
		if (root) fs.rmSync(root, { recursive: true, force: true });
		root = undefined;
	});

	it("distinguishes an absent goal from a corrupt persisted goal", () => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "durable-goal-"));
		const botId = "bot" as Parameters<typeof loadGoal>[1];
		expect(loadGoal(root, botId)).toBeUndefined();
		const botDir = path.join(root, botId);
		fs.mkdirSync(botDir, { recursive: true });
		fs.writeFileSync(path.join(botDir, "goal.json"), "{");
		expect(() => loadGoal(root!, botId)).toThrow();
	});
});
